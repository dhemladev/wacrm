/**
 * Store integrations (Telesure R3): what happens when a store tells us
 * about an order or checkout. Server only (service-role client).
 *
 * Every update is sent at most once per order (store_orders.last_notified),
 * so Shopify/WooCommerce retries and repeated "order updated" webhooks
 * never message a customer twice.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { runAutomationsForTrigger } from '@/lib/automations/engine';
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver';
import { findExistingContact } from '@/lib/contacts/dedupe';
import { accountHasFeature } from '@/lib/platform/features';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  abandonedMinutes,
  checkoutVars,
  eventsToFire,
  isAbandoned,
  orderVars,
  triggerForEvent,
  type NormalizedCheckout,
  type NormalizedOrder,
  type NotifiedMap,
  type StoreProvider,
} from './events';

export interface StoreConnection {
  id: string;
  account_id: string;
  provider: StoreProvider;
  store_url: string;
  display_name: string;
  settings: Record<string, unknown>;
  status: string;
}

export interface StoreSecrets {
  accessToken: string;
  apiSecret: string | null;
  webhookSecret: string;
}

const CONNECTION_COLUMNS = 'id, account_id, provider, store_url, display_name, settings, status';

/** Connection + decrypted secrets, or null when unknown/disconnected. */
export async function loadConnectionWithSecrets(
  connectionId: string,
  provider: StoreProvider,
  db: SupabaseClient = supabaseAdmin(),
): Promise<{ connection: StoreConnection; secrets: StoreSecrets } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return null;
  const { data: connection } = await db
    .from('store_connections')
    .select(CONNECTION_COLUMNS)
    .eq('id', connectionId)
    .eq('provider', provider)
    .maybeSingle<StoreConnection>();
  if (!connection || connection.status === 'disconnected') return null;
  const { data: secret } = await db
    .from('store_connection_secrets')
    .select('access_token_enc, api_secret_enc, webhook_secret_enc')
    .eq('connection_id', connectionId)
    .maybeSingle<{ access_token_enc: string; api_secret_enc: string | null; webhook_secret_enc: string }>();
  if (!secret) return null;
  try {
    return {
      connection,
      secrets: {
        accessToken: decrypt(secret.access_token_enc),
        apiSecret: secret.api_secret_enc ? decrypt(secret.api_secret_enc) : null,
        webhookSecret: decrypt(secret.webhook_secret_enc),
      },
    };
  } catch (err) {
    console.error('[commerce] could not decrypt store secrets', connectionId, err);
    return null;
  }
}

/**
 * Record a webhook delivery id. Returns false when it was already
 * handled (a retry), so the caller can stop.
 */
export async function firstDelivery(
  connectionId: string,
  eventId: string | null,
  db: SupabaseClient = supabaseAdmin(),
): Promise<boolean> {
  if (!eventId) return true;
  const { error } = await db
    .from('store_webhook_events')
    .insert({ connection_id: connectionId, event_id: eventId.slice(0, 200) });
  if (!error) return true;
  if ((error as { code?: string }).code === '23505') return false;
  console.error('[commerce] webhook event insert failed', error);
  return true;
}

async function accountOwner(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data } = await db.from('accounts').select('owner_user_id').eq('id', accountId).maybeSingle();
  return (data as { owner_user_id?: string } | null)?.owner_user_id ?? null;
}

/** Existing contact for the phone, or a new one named after the customer. */
export async function findOrCreateContact(
  db: SupabaseClient,
  accountId: string,
  phone: string,
  name: string | null,
): Promise<string | null> {
  const existing = await findExistingContact(db, accountId, phone);
  if (existing) return existing.id;
  const owner = await accountOwner(db, accountId);
  if (!owner) return null;
  const { data, error } = await db
    .from('contacts')
    .insert({ account_id: accountId, user_id: owner, phone, name: name?.trim() || phone })
    .select('id')
    .single();
  if (!error && data) return (data as { id: string }).id;
  // A webhook racing an inbound message for the same number.
  if ((error as { code?: string } | null)?.code === '23505') {
    return (await findExistingContact(db, accountId, phone))?.id ?? null;
  }
  console.error('[commerce] contact insert failed', error);
  return null;
}

async function touchConnection(db: SupabaseClient, connectionId: string, error: string | null = null) {
  await db
    .from('store_connections')
    .update({ last_event_at: new Date().toISOString(), last_error: error })
    .eq('id', connectionId);
}

/**
 * Save an order and send whichever updates are new for it. `patch`
 * lets a fulfilment event update an order we already know.
 */
export async function processOrder(
  connection: StoreConnection,
  order: NormalizedOrder,
  db: SupabaseClient = supabaseAdmin(),
): Promise<{ fired: string[] }> {
  if (!(await accountHasFeature(connection.account_id, 'store_integrations'))) return { fired: [] };

  const { data: prev } = await db
    .from('store_orders')
    .select('contact_id')
    .eq('connection_id', connection.id)
    .eq('external_id', order.externalId)
    .maybeSingle<{ contact_id: string | null }>();

  let contactId = prev?.contact_id ?? null;
  if (!contactId && order.phone) {
    contactId = await findOrCreateContact(db, connection.account_id, order.phone, order.customerName);
  }
  const now = new Date().toISOString();

  const row = {
    account_id: connection.account_id,
    connection_id: connection.id,
    external_id: order.externalId,
    number: order.number,
    contact_id: contactId,
    phone: order.phone,
    customer_name: order.customerName,
    currency: order.currency,
    total: order.total,
    payment_method: order.paymentMethod,
    is_cod: order.isCod,
    financial_status: order.financialStatus,
    fulfillment_status: order.fulfillmentStatus,
    tracking_url: order.trackingUrl,
    tracking_number: order.trackingNumber,
    status_url: order.statusUrl,
    items: order.items,
    delivered: order.delivered,
    cancelled: order.cancelled,
    updated_at: now,
  };
  // last_notified is never written here: only claim_store_order_event
  // changes it, atomically, so racing webhooks can't both send.
  const { data: saved, error } = await db
    .from('store_orders')
    .upsert(row, { onConflict: 'connection_id,external_id' })
    .select('id, last_notified')
    .single<{ id: string; last_notified: NotifiedMap | null }>();
  if (error || !saved) {
    console.error('[commerce] order upsert failed', error);
    await touchConnection(db, connection.id, 'Could not save an order from the store.');
    return { fired: [] };
  }

  if (order.checkoutToken) {
    await db
      .from('store_checkouts')
      .update({ completed_at: now })
      .eq('connection_id', connection.id)
      .eq('token', order.checkoutToken)
      .is('completed_at', null);
  }
  await touchConnection(db, connection.id);

  const events = contactId ? eventsToFire(order, saved.last_notified ?? {}) : [];
  const vars = orderVars(order, connection.display_name);
  const fired: string[] = [];
  for (const e of events) {
    const { data: claimed, error: claimErr } = await db.rpc('claim_store_order_event', {
      p_order_id: saved.id,
      p_event: e,
    });
    if (claimErr) console.error('[commerce] claim failed', claimErr);
    if (claimed !== true) continue;
    const triggerType = triggerForEvent(e, order);
    fired.push(triggerType);
    await runAutomationsForTrigger({
      accountId: connection.account_id,
      triggerType,
      contactId,
      context: { vars },
    });
    // Telesure R4: outgoing webhook (Zapier / Pabbly / Sheets).
    if (e === 'placed') {
      await dispatchWebhookEvent(db, connection.account_id, 'order.placed', {
        store: connection.display_name,
        provider: connection.provider,
        order_number: order.number,
        total: order.total,
        currency: order.currency,
        payment_method: order.paymentMethod,
        cash_on_delivery: order.isCod,
        items: order.items,
        customer_name: order.customerName,
        phone: order.phone,
        contact_id: contactId,
      });
    }
  }
  return { fired };
}

interface StoredOrder {
  external_id: string;
  number: string;
  phone: string | null;
  customer_name: string | null;
  currency: string;
  total: number;
  payment_method: string | null;
  is_cod: boolean;
  financial_status: string | null;
  fulfillment_status: string | null;
  tracking_url: string | null;
  tracking_number: string | null;
  status_url: string | null;
  items: string | null;
  delivered: boolean;
  cancelled: boolean;
}

/**
 * Shopify fulfilment events carry tracking but not the order: rebuild
 * the order from what we stored and mark it shipped (or delivered).
 * Unknown orders are skipped; their orders/updated webhook covers them.
 */
export async function processFulfillment(
  connection: StoreConnection,
  orderExternalId: string,
  tracking: { url: string | null; number: string | null; delivered: boolean },
  db: SupabaseClient = supabaseAdmin(),
): Promise<{ fired: string[] }> {
  const { data: row } = await db
    .from('store_orders')
    .select(
      'external_id, number, phone, customer_name, currency, total, payment_method, is_cod, financial_status, fulfillment_status, tracking_url, tracking_number, status_url, items, delivered, cancelled',
    )
    .eq('connection_id', connection.id)
    .eq('external_id', orderExternalId)
    .maybeSingle<StoredOrder>();
  if (!row) return { fired: [] };
  return processOrder(
    connection,
    {
      externalId: row.external_id,
      number: row.number,
      phone: row.phone,
      customerName: row.customer_name,
      currency: row.currency,
      total: Number(row.total),
      paymentMethod: row.payment_method,
      isCod: row.is_cod,
      financialStatus: row.financial_status,
      fulfillmentStatus: row.fulfillment_status ?? 'fulfilled',
      placed: true,
      shipped: true,
      delivered: row.delivered || tracking.delivered,
      cancelled: row.cancelled,
      trackingUrl: tracking.url ?? row.tracking_url,
      trackingNumber: tracking.number ?? row.tracking_number,
      statusUrl: row.status_url,
      items: row.items ?? '',
      checkoutToken: null,
    },
    db,
  );
}

/** Save a Shopify checkout for the abandoned-cart sweep. */
export async function processCheckout(
  connection: StoreConnection,
  checkout: NormalizedCheckout,
  db: SupabaseClient = supabaseAdmin(),
): Promise<void> {
  if (!checkout.phone) return;
  const now = new Date().toISOString();
  const { error } = await db.from('store_checkouts').upsert(
    {
      account_id: connection.account_id,
      connection_id: connection.id,
      token: checkout.token,
      phone: checkout.phone,
      customer_name: checkout.customerName,
      total: checkout.total,
      currency: checkout.currency,
      items: checkout.items,
      checkout_url: checkout.checkoutUrl,
      ...(checkout.completed ? { completed_at: now } : {}),
      updated_at: now,
    },
    { onConflict: 'connection_id,token' },
  );
  if (error) console.error('[commerce] checkout upsert failed', error);
  await touchConnection(db, connection.id);
}

interface PendingCheckout {
  id: string;
  account_id: string;
  connection_id: string;
  phone: string;
  customer_name: string | null;
  contact_id: string | null;
  total: number;
  currency: string;
  items: string | null;
  checkout_url: string | null;
  updated_at: string;
  completed_at: string | null;
  notified_at: string | null;
}

/**
 * Cron: remind customers about checkouts left open longer than the
 * store's delay. Each checkout is claimed (notified_at set) before the
 * automation runs, so overlapping cron runs never send twice.
 */
export async function sweepAbandonedCarts(
  now: Date = new Date(),
  db: SupabaseClient = supabaseAdmin(),
): Promise<{ reminded: number }> {
  const oldest = new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString();
  const newest = new Date(now.getTime() - 15 * 60_000).toISOString();
  const { data: rows } = await db
    .from('store_checkouts')
    .select(
      'id, account_id, connection_id, phone, customer_name, contact_id, total, currency, items, checkout_url, updated_at, completed_at, notified_at',
    )
    .is('completed_at', null)
    .is('notified_at', null)
    .gte('updated_at', oldest)
    .lte('updated_at', newest)
    .order('updated_at', { ascending: true })
    .limit(200);
  const pending = (rows ?? []) as PendingCheckout[];
  if (pending.length === 0) return { reminded: 0 };

  const ids = [...new Set(pending.map((c) => c.connection_id))];
  const { data: conns } = await db.from('store_connections').select(CONNECTION_COLUMNS).in('id', ids);
  const byId = new Map(((conns ?? []) as StoreConnection[]).map((c) => [c.id, c]));

  let reminded = 0;
  for (const c of pending) {
    const connection = byId.get(c.connection_id);
    if (!connection || connection.status === 'disconnected') continue;
    if (!isAbandoned(c, abandonedMinutes(connection.settings), now)) continue;
    if (!(await accountHasFeature(connection.account_id, 'store_integrations'))) continue;

    // Claim it first: a second cron run sees notified_at and skips.
    const { data: claimed } = await db
      .from('store_checkouts')
      .update({ notified_at: now.toISOString() })
      .eq('id', c.id)
      .is('notified_at', null)
      .is('completed_at', null)
      .select('id');
    if (!claimed || claimed.length === 0) continue;

    const contactId = c.contact_id ?? (await findOrCreateContact(db, c.account_id, c.phone, c.customer_name));
    if (!contactId) continue;
    if (!c.contact_id) await db.from('store_checkouts').update({ contact_id: contactId }).eq('id', c.id);

    const vars = checkoutVars(
      {
        token: '',
        phone: c.phone,
        customerName: c.customer_name,
        currency: c.currency,
        total: Number(c.total),
        items: c.items ?? '',
        checkoutUrl: c.checkout_url,
        completed: false,
      },
      connection.display_name,
    );
    await runAutomationsForTrigger({
      accountId: c.account_id,
      triggerType: 'cart_abandoned',
      contactId,
      context: { vars },
    });
    reminded++;
  }

  // Housekeeping: webhook ids older than a week are no longer needed.
  await db.from('store_webhook_events').delete().lt('received_at', oldest);
  return { reminded };
}

/** Where a store sends its webhooks for this connection. */
export function commerceCallbackUrl(provider: StoreProvider, connectionId: string): string {
  const site = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || 'https://wacrm.telesure.in').replace(/\/+$/, '');
  return `${site}/api/commerce/${provider}/${connectionId}`;
}
