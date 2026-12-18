/**
 * Shopify (Telesure R3): webhook verification, payload mapping and the
 * few Admin API calls a custom-app token needs (check the shop,
 * register and remove webhooks).
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  firstPhone,
  itemsSummary,
  looksLikeCod,
  type NormalizedCheckout,
  type NormalizedOrder,
} from './events';

export const SHOPIFY_API_VERSION = '2026-10';

/**
 * How WACRM authenticates to a store.
 *  - client_credentials: an app made in Shopify's Dev Dashboard by the
 *    merchant for their own store (the only option for apps created
 *    since 2026). We exchange its Client ID + secret for a 24-hour
 *    token whenever we need the Admin API (connect / disconnect only;
 *    webhooks need no token).
 *  - legacy_token: an older app created in the Shopify admin, whose
 *    Admin API access token never expires.
 * Either way the app's client / API secret signs the webhooks.
 */
export type ShopifyCredentials =
  | { mode: 'client_credentials'; clientId: string; clientSecret: string }
  | { mode: 'legacy_token'; accessToken: string; apiSecret: string };

export function webhookSecretOf(creds: ShopifyCredentials): string {
  return creds.mode === 'client_credentials' ? creds.clientSecret : creds.apiSecret;
}

/** A token for Admin API calls right now. */
export async function shopifyAdminToken(shop: string, creds: ShopifyCredentials): Promise<string> {
  if (creds.mode === 'legacy_token') return creds.accessToken;
  let res: Response;
  try {
    res = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
      }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ShopifyError(`Could not reach ${shop}. Check the store address.`, 502);
  }
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
  if (res.ok && body.access_token) return body.access_token;
  const reason = body.error_description || body.error || `HTTP ${res.status}`;
  if (/shop_not_permitted/i.test(reason)) {
    throw new ShopifyError(
      'Shopify only lets an app get tokens for stores in the same Shopify organization. Create the app in the Dev Dashboard while logged in as the store owner, install it on this store, then paste its Client ID and secret.',
    );
  }
  if (res.status === 400 || res.status === 401 || /invalid_client|unauthorized/i.test(reason)) {
    throw new ShopifyError(
      `Shopify refused the Client ID or secret (${reason}). Copy both from the app's Settings page in the Dev Dashboard, and make sure the app is installed on this store.`,
    );
  }
  throw new ShopifyError(`Shopify could not issue a token: ${reason}`, 502);
}

export const SHOPIFY_TOPICS = [
  'ORDERS_CREATE',
  'ORDERS_UPDATED',
  'ORDERS_CANCELLED',
  'FULFILLMENTS_CREATE',
  'FULFILLMENTS_UPDATE',
  'CHECKOUTS_CREATE',
  'CHECKOUTS_UPDATE',
] as const;

/** "my-store", "my-store.myshopify.com" or its admin URL → "my-store.myshopify.com". */
export function normaliseShopDomain(raw: string): string | null {
  let host = raw.trim().toLowerCase();
  host = host.replace(/^https?:\/\//, '').split(/[/?#]/)[0] ?? '';
  const adminStore = raw.match(/admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/i);
  if (adminStore) host = `${adminStore[1].toLowerCase()}.myshopify.com`;
  if (/^[a-z0-9][a-z0-9-]*$/.test(host)) host = `${host}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(host) ? host : null;
}

/** X-Shopify-Hmac-Sha256: base64 HMAC-SHA256 of the raw body with the app's API secret. */
export function verifyShopifyHmac(rawBody: string, header: string | null, apiSecret: string): boolean {
  if (!header || !apiSecret) return false;
  const expected = createHmac('sha256', apiSecret).update(rawBody, 'utf8').digest();
  let given: Buffer;
  try {
    given = Buffer.from(header, 'base64');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/* eslint-disable @typescript-eslint/no-explicit-any -- Shopify webhook JSON */
type Json = Record<string, any>;

function name(...parts: (string | null | undefined)[]): string | null {
  const joined = parts.filter(Boolean).join(' ').trim();
  return joined || null;
}

function money(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function lineItems(o: Json): { name: string; quantity: number }[] {
  return Array.isArray(o.line_items)
    ? o.line_items.map((li: Json) => ({ name: String(li.title ?? li.name ?? ''), quantity: Number(li.quantity ?? 1) }))
    : [];
}

/** Latest fulfilment with its tracking details. */
function latestFulfillment(o: Json): Json | null {
  const list: Json[] = Array.isArray(o.fulfillments) ? o.fulfillments : [];
  const live = list.filter((f) => f && f.status !== 'cancelled' && f.status !== 'failure');
  return live.length ? live[live.length - 1] : null;
}

export function trackingOf(f: Json | null): { url: string | null; number: string | null; delivered: boolean } {
  if (!f) return { url: null, number: null, delivered: false };
  const url = f.tracking_url ?? (Array.isArray(f.tracking_urls) ? f.tracking_urls[0] : null) ?? null;
  const number = f.tracking_number ?? (Array.isArray(f.tracking_numbers) ? f.tracking_numbers[0] : null) ?? null;
  return { url: url ? String(url) : null, number: number ? String(number) : null, delivered: f.shipment_status === 'delivered' };
}

/** orders/create, orders/updated, orders/cancelled → one order shape. */
export function mapShopifyOrder(o: Json): NormalizedOrder {
  const shipping = o.shipping_address ?? {};
  const billing = o.billing_address ?? {};
  const customer = o.customer ?? {};
  const gateways: string[] = Array.isArray(o.payment_gateway_names) ? o.payment_gateway_names.map(String) : [];
  const fulfillment = latestFulfillment(o);
  const tracking = trackingOf(fulfillment);
  const fulfillmentStatus = o.fulfillment_status ? String(o.fulfillment_status) : null;
  return {
    externalId: String(o.id),
    number: String(o.name ?? o.order_number ?? o.id),
    phone: firstPhone(o.phone, shipping.phone, billing.phone, customer.phone, customer.default_address?.phone),
    customerName:
      name(customer.first_name, customer.last_name) ??
      name(shipping.first_name, shipping.last_name) ??
      (shipping.name || billing.name || null),
    currency: String(o.currency ?? o.presentment_currency ?? 'INR'),
    total: money(o.total_price ?? o.current_total_price),
    paymentMethod: gateways.join(', ') || null,
    isCod: looksLikeCod(...gateways),
    financialStatus: o.financial_status ? String(o.financial_status) : null,
    fulfillmentStatus,
    placed: !o.cancelled_at && o.financial_status !== 'voided',
    shipped: fulfillmentStatus === 'fulfilled' || fulfillmentStatus === 'partial' || !!fulfillment,
    delivered: tracking.delivered,
    cancelled: !!o.cancelled_at,
    trackingUrl: tracking.url,
    trackingNumber: tracking.number,
    statusUrl: o.order_status_url ? String(o.order_status_url) : null,
    items: itemsSummary(lineItems(o)),
    checkoutToken: o.checkout_token ? String(o.checkout_token) : null,
  };
}

/** checkouts/create and checkouts/update. */
export function mapShopifyCheckout(c: Json): NormalizedCheckout | null {
  const token = c.token ?? c.cart_token;
  if (!token) return null;
  const shipping = c.shipping_address ?? {};
  const billing = c.billing_address ?? {};
  const customer = c.customer ?? {};
  return {
    token: String(token),
    phone: firstPhone(c.phone, shipping.phone, billing.phone, customer.phone, c.sms_marketing_phone),
    customerName: name(customer.first_name, customer.last_name) ?? (shipping.name || billing.name || null),
    currency: String(c.currency ?? c.presentment_currency ?? 'INR'),
    total: money(c.total_price ?? c.subtotal_price),
    items: itemsSummary(lineItems(c)),
    checkoutUrl: c.abandoned_checkout_url ? String(c.abandoned_checkout_url) : null,
    completed: !!c.completed_at,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export class ShopifyError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
  }
}

async function graphql<T>(shop: string, token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ShopifyError(`Could not reach ${shop}. Check the store address.`, 502);
  }
  if (res.status === 401 || res.status === 403) {
    throw new ShopifyError(
      'Shopify refused the app\'s access. Check that the app is installed on this store with the read_orders and read_customers scopes, then connect again.',
    );
  }
  if (res.status === 404) throw new ShopifyError(`No Shopify store found at ${shop}.`);
  if (!res.ok) throw new ShopifyError(`Shopify answered with HTTP ${res.status}. Try again in a minute.`, 502);
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] | string };
  if (body.errors) {
    const msg = Array.isArray(body.errors) ? body.errors.map((e) => e.message).join('; ') : String(body.errors);
    if (/access denied|scope/i.test(msg)) {
      throw new ShopifyError(
        `The app is missing a permission (${msg}). Give it the read_orders and read_customers scopes and access to protected customer data (name, phone, address), release a new version, reinstall it, then connect again.`,
      );
    }
    throw new ShopifyError(`Shopify error: ${msg}`, 502);
  }
  return body.data as T;
}

export async function fetchShop(shop: string, token: string): Promise<{ name: string; currency: string }> {
  const data = await graphql<{ shop: { name: string; currencyCode: string } }>(
    shop,
    token,
    '{ shop { name currencyCode } }',
  );
  return { name: data.shop.name, currency: data.shop.currencyCode };
}

/** Register every topic to `callbackUrl`. Returns the subscription ids. */
export async function registerShopifyWebhooks(shop: string, token: string, callbackUrl: string): Promise<string[]> {
  const ids: string[] = [];
  for (const topic of SHOPIFY_TOPICS) {
    const data = await graphql<{
      webhookSubscriptionCreate: {
        webhookSubscription: { id: string } | null;
        userErrors: { field: string[] | null; message: string }[];
      };
    }>(
      shop,
      token,
      `mutation create($topic: WebhookSubscriptionTopic!, $uri: String!) {
        webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) {
          webhookSubscription { id }
          userErrors { field message }
        }
      }`,
      { topic, uri: callbackUrl },
    );
    const result = data.webhookSubscriptionCreate;
    const err = result.userErrors[0]?.message;
    if (err && !/already been taken|already exists/i.test(err)) {
      if (/access denied|scope|permission/i.test(err)) {
        throw new ShopifyError(
          `The custom app can't subscribe to ${topic.toLowerCase().replace('_', '/')}: ${err}. Give it the read_orders and read_customers scopes and reinstall it.`,
        );
      }
      throw new ShopifyError(`Shopify could not add the ${topic} webhook: ${err}`, 502);
    }
    if (result.webhookSubscription?.id) ids.push(result.webhookSubscription.id);
  }
  return ids;
}

/** Best-effort removal on disconnect. */
export async function deleteShopifyWebhooks(shop: string, token: string, ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await graphql(
        shop,
        token,
        'mutation del($id: ID!) { webhookSubscriptionDelete(id: $id) { deletedWebhookSubscriptionId } }',
        { id },
      );
    } catch (err) {
      console.warn('[shopify] webhook delete failed', id, err);
    }
  }
}
