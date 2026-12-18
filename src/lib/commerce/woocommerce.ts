/**
 * WooCommerce (Telesure R3): webhook verification, order mapping and the
 * REST calls to check keys and manage webhooks. The store address is
 * typed by the client, so every call goes through pinnedFetch, which
 * refuses private and internal addresses.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import { pinnedFetch, isBlockedDestinationError } from '@/lib/webhooks/pinned-fetch';
import { firstPhone, itemsSummary, looksLikeCod, type NormalizedOrder } from './events';

/** "shop.example.com" or "https://shop.example.com/" → "https://shop.example.com". */
export function normaliseStoreUrl(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  if (!/^[a-z]+:\/\//i.test(value)) value = `https://${value}`;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  // Plain IPs and single-label hosts are never a public shop.
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':')) return null;
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  const path = url.pathname.replace(/\/+$/, '').replace(/\/wp-admin.*$/, '');
  return `https://${host}${url.port ? `:${url.port}` : ''}${path}`;
}

/** X-WC-Webhook-Signature: base64 HMAC-SHA256 of the raw body. */
export function verifyWooSignature(rawBody: string, header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  let given: Buffer;
  try {
    given = Buffer.from(header, 'base64');
  } catch {
    return false;
  }
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** WooCommerce's ping when a webhook is created: "webhook_id=12". */
export function isWooPing(rawBody: string): boolean {
  return /^webhook_id=\d+$/.test(rawBody.trim());
}

/* eslint-disable @typescript-eslint/no-explicit-any -- WooCommerce webhook JSON */
type Json = Record<string, any>;

/** Tracking from the common "Shipment Tracking" plugin meta, if present. */
function wooTracking(o: Json): { url: string | null; number: string | null } {
  const meta: Json[] = Array.isArray(o.meta_data) ? o.meta_data : [];
  const items = meta.find((m) => m?.key === '_wc_shipment_tracking_items')?.value;
  const first: Json | undefined = Array.isArray(items) ? items[items.length - 1] : undefined;
  if (!first) return { url: null, number: null };
  return {
    url: first.custom_tracking_link ? String(first.custom_tracking_link) : null,
    number: first.tracking_number ? String(first.tracking_number) : null,
  };
}

/**
 * order.created / order.updated → one order shape.
 *   processing, on-hold → placed (COD lands in processing)
 *   completed           → shipped
 *   cancelled           → cancelled
 *   pending, failed     → not yet an order (awaiting online payment)
 */
export function mapWooOrder(o: Json): NormalizedOrder {
  const status = String(o.status ?? '');
  const billing = o.billing ?? {};
  const shipping = o.shipping ?? {};
  const method = o.payment_method ? String(o.payment_method) : null;
  const methodTitle = o.payment_method_title ? String(o.payment_method_title) : null;
  const tracking = wooTracking(o);
  const items: Json[] = Array.isArray(o.line_items) ? o.line_items : [];
  const name = [billing.first_name, billing.last_name].filter(Boolean).join(' ').trim();
  return {
    externalId: String(o.id),
    number: `#${o.number ?? o.id}`,
    phone: firstPhone(billing.phone, shipping.phone),
    customerName: name || [shipping.first_name, shipping.last_name].filter(Boolean).join(' ').trim() || null,
    currency: String(o.currency ?? 'INR'),
    total: Number(o.total) || 0,
    paymentMethod: methodTitle ?? method,
    isCod: method === 'cod' || looksLikeCod(methodTitle),
    financialStatus: o.date_paid ? 'paid' : status,
    fulfillmentStatus: status,
    placed: ['processing', 'on-hold', 'completed'].includes(status),
    shipped: status === 'completed',
    delivered: false,
    cancelled: status === 'cancelled',
    trackingUrl: tracking.url,
    trackingNumber: tracking.number,
    statusUrl: null,
    items: itemsSummary(items.map((i) => ({ name: i.name, quantity: Number(i.quantity ?? 1) }))),
    checkoutToken: null,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export class WooError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
  }
}

interface WooKeys {
  consumerKey: string;
  consumerSecret: string;
}

async function wooRequest<T>(
  storeUrl: string,
  keys: WooKeys,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const auth = Buffer.from(`${keys.consumerKey}:${keys.consumerSecret}`).toString('base64');
  let res: Response;
  try {
    res = await pinnedFetch(`${storeUrl}/wp-json/wc/v3${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    if (isBlockedDestinationError(err)) {
      throw new WooError('That store address points to a private network. Use the public address of your shop.');
    }
    throw new WooError(`Could not reach ${storeUrl}. Check the address and that the site is online.`, 502);
  }
  if (res.status >= 300 && res.status < 400) {
    throw new WooError(
      `${storeUrl} redirects to another address. Enter the final shop address (for example with or without "www").`,
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new WooError(
      'WooCommerce refused the keys. Create a REST API key with Read/Write permission (WooCommerce → Settings → Advanced → REST API) and paste both the consumer key and secret.',
    );
  }
  if (res.status === 404) {
    throw new WooError(
      `No WooCommerce REST API at ${storeUrl}. Check the address, that WooCommerce is active, and that permalinks are not set to "Plain".`,
    );
  }
  if (!res.ok) throw new WooError(`The store answered with HTTP ${res.status}. Try again in a minute.`, 502);
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new WooError(`${storeUrl} did not answer like a WooCommerce store. Check the address.`, 502);
  }
}

/** Check the keys work; returns the store's name when available. */
export async function checkWooStore(storeUrl: string, keys: WooKeys): Promise<{ name: string }> {
  await wooRequest<unknown[]>(storeUrl, keys, '/orders?per_page=1');
  return { name: new URL(storeUrl).hostname.replace(/^www\./, '') };
}

export const WOO_TOPICS = ['order.created', 'order.updated'] as const;

export async function registerWooWebhooks(
  storeUrl: string,
  keys: WooKeys,
  deliveryUrl: string,
  secret: string,
): Promise<string[]> {
  const ids: string[] = [];
  for (const topic of WOO_TOPICS) {
    const hook = await wooRequest<{ id: number }>(storeUrl, keys, '/webhooks', {
      method: 'POST',
      body: { name: `Telesure WACRM ${topic}`, topic, delivery_url: deliveryUrl, secret, status: 'active' },
    });
    if (hook?.id) ids.push(String(hook.id));
  }
  return ids;
}

export async function deleteWooWebhooks(storeUrl: string, keys: WooKeys, ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await wooRequest(storeUrl, keys, `/webhooks/${encodeURIComponent(id)}?force=true`, { method: 'DELETE' });
    } catch (err) {
      console.warn('[woocommerce] webhook delete failed', id, err);
    }
  }
}
