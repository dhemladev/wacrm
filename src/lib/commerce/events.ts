/**
 * Store integrations (Telesure R3): pure helpers shared by Shopify and
 * WooCommerce. No I/O, so they are easy to test.
 */

import type { AutomationTriggerType } from '@/types';

export type StoreProvider = 'shopify' | 'woocommerce';

/** A store order in one shape, whatever the store. */
export interface NormalizedOrder {
  externalId: string;
  number: string;
  phone: string | null;
  customerName: string | null;
  currency: string;
  total: number;
  paymentMethod: string | null;
  isCod: boolean;
  financialStatus: string | null;
  fulfillmentStatus: string | null;
  /** Placed and live (paid, COD or awaiting payment that the store treats as an order). */
  placed: boolean;
  shipped: boolean;
  delivered: boolean;
  cancelled: boolean;
  trackingUrl: string | null;
  trackingNumber: string | null;
  statusUrl: string | null;
  items: string;
  /** Shopify checkout this order completes, for abandoned-cart cleanup. */
  checkoutToken: string | null;
}

export interface NormalizedCheckout {
  token: string;
  phone: string | null;
  customerName: string | null;
  currency: string;
  total: number;
  items: string;
  checkoutUrl: string | null;
  completed: boolean;
}

/** Which order updates were already sent, stored on store_orders.last_notified. */
export type NotifiedMap = Partial<Record<'placed' | 'shipped' | 'delivered' | 'cancelled', string>>;

/**
 * Turn a store phone into WhatsApp digits. Indian 10-digit mobiles (and
 * 0-prefixed ones) get 91; numbers that already carry a country code
 * keep it. Returns null when there's no usable number.
 */
export function toWhatsAppPhone(raw: string | null | undefined, defaultCountry = '91'): string | null {
  if (!raw) return null;
  const hasPlus = raw.trim().startsWith('+');
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;
  if (!hasPlus) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (digits.length === 11 && digits.startsWith('0')) digits = defaultCountry + digits.slice(1);
    else if (digits.length === 10) digits = defaultCountry + digits;
  }
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

/** First usable phone among candidates. */
export function firstPhone(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    const phone = toWhatsAppPhone(c);
    if (phone) return phone;
  }
  return null;
}

/** "Silk saree ×2, Dupatta" — short enough for a template variable. */
export function itemsSummary(items: { name?: string | null; quantity?: number | null }[], max = 120): string {
  const parts = items
    .filter((i) => i.name)
    .map((i) => (i.quantity && i.quantity > 1 ? `${i.name} ×${i.quantity}` : String(i.name)));
  let out = '';
  for (const [n, p] of parts.entries()) {
    const next = out ? `${out}, ${p}` : p;
    if (next.length > max) {
      const rest = parts.length - n;
      return out ? `${out} +${rest} more` : p.slice(0, max);
    }
    out = next;
  }
  return out;
}

/** COD by gateway or method name. */
export function looksLikeCod(...names: (string | null | undefined)[]): boolean {
  return names.some((n) => !!n && /(^|\W)(cod|cash[\s_-]*on[\s_-]*delivery)(\W|$)/i.test(n));
}

export type OrderEvent = 'placed' | 'shipped' | 'delivered' | 'cancelled';

/**
 * Order updates to send now: each at most once per order. A cancelled
 * order only ever gets the cancellation. An order created already
 * fulfilled gets the confirmation first, then shipping.
 */
export function eventsToFire(order: NormalizedOrder, notified: NotifiedMap): OrderEvent[] {
  if (order.cancelled) return notified.cancelled ? [] : ['cancelled'];
  const out: OrderEvent[] = [];
  if (order.placed && !notified.placed) out.push('placed');
  // Delivered news replaces a "shipped" message that was never sent.
  if (order.shipped && !order.delivered && !notified.shipped && !notified.delivered) out.push('shipped');
  if (order.delivered && !notified.delivered) out.push('delivered');
  return out;
}

export function triggerForEvent(event: OrderEvent, order: NormalizedOrder): AutomationTriggerType {
  switch (event) {
    case 'placed':
      return order.isCod ? 'cod_order_placed' : 'order_placed';
    case 'shipped':
      return 'order_shipped';
    case 'delivered':
      return 'order_delivered';
    case 'cancelled':
      return 'order_cancelled';
  }
}

export function formatAmount(total: number, currency: string): string {
  const value = Number.isFinite(total) ? total : 0;
  const fixed = Number.isInteger(value) ? String(value) : value.toFixed(2);
  return currency === 'INR' ? `₹${fixed}` : `${fixed} ${currency}`;
}

/** {{vars.*}} for order triggers. Empty strings, never undefined. */
export function orderVars(order: NormalizedOrder, storeName: string): Record<string, string> {
  return {
    customer_name: firstName(order.customerName),
    order_number: order.number,
    total: formatAmount(order.total, order.currency),
    currency: order.currency,
    items: order.items,
    tracking_url: order.trackingUrl ?? '',
    tracking_number: order.trackingNumber ?? '',
    order_status_url: order.statusUrl ?? '',
    checkout_url: '',
    store_name: storeName,
  };
}

export function checkoutVars(checkout: NormalizedCheckout, storeName: string): Record<string, string> {
  return {
    customer_name: firstName(checkout.customerName),
    order_number: '',
    total: formatAmount(checkout.total, checkout.currency),
    currency: checkout.currency,
    items: checkout.items,
    tracking_url: '',
    tracking_number: '',
    order_status_url: '',
    checkout_url: checkout.checkoutUrl ?? '',
    store_name: storeName,
  };
}

function firstName(name: string | null): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return first || 'there';
}

export const DEFAULT_ABANDONED_MINUTES = 60;
export const MIN_ABANDONED_MINUTES = 15;
export const MAX_ABANDONED_MINUTES = 72 * 60;

export function abandonedMinutes(settings: unknown): number {
  const raw = (settings as { abandoned_cart_minutes?: unknown } | null)?.abandoned_cart_minutes;
  const n = typeof raw === 'number' ? Math.round(raw) : DEFAULT_ABANDONED_MINUTES;
  return Math.min(MAX_ABANDONED_MINUTES, Math.max(MIN_ABANDONED_MINUTES, n));
}

/** True when an open checkout has been idle long enough for a reminder. */
export function isAbandoned(
  checkout: { updated_at: string; completed_at: string | null; notified_at: string | null },
  minutes: number,
  now: Date,
): boolean {
  if (checkout.completed_at || checkout.notified_at) return false;
  const idle = now.getTime() - new Date(checkout.updated_at).getTime();
  // Older than a week: too late to remind.
  return idle >= minutes * 60_000 && idle <= 7 * 24 * 60 * 60_000;
}
