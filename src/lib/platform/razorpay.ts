// Razorpay (server-only). Orders API + signature checks.
// Docs: https://razorpay.com/docs/payments/server-integration/
//
// Env: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET.

import { createHmac, timingSafeEqual } from 'node:crypto';

/** GST on Telesure's services (plans, wallet recharge). */
export const GST_RATE = 0.18;

export const TOPUP_MIN_PAISE = 100_00; // ₹100
export const TOPUP_MAX_PAISE = 5_00_000_00; // ₹5,00,000

export function gstFor(basePaise: number): number {
  return Math.round(basePaise * GST_RATE);
}

export function razorpayKeys(): { keyId: string; keySecret: string } | null {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  return keyId && keySecret ? { keyId, keySecret } : null;
}

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Checkout success handler signature: HMAC-SHA256(order_id|payment_id, key_secret). */
export function verifyPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  if (!orderId || !paymentId || !signature) return false;
  const expected = createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqualHex(expected, signature);
}

/** Webhook signature: HMAC-SHA256(raw body, webhook secret) in X-Razorpay-Signature. */
export function verifyWebhookSignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  return safeEqualHex(expected, signature);
}

export class RazorpayError extends Error {}

export async function createRazorpayOrder(input: {
  amountPaise: number;
  receipt: string;
  notes: Record<string, string>;
}): Promise<{ id: string; amount: number; currency: string }> {
  const keys = razorpayKeys();
  if (!keys) throw new RazorpayError('Online payments are not set up yet.');
  const res = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString('base64')}`,
    },
    body: JSON.stringify({
      amount: input.amountPaise,
      currency: 'INR',
      receipt: input.receipt.slice(0, 40),
      notes: input.notes,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    amount?: number;
    currency?: string;
    error?: { description?: string };
  };
  if (!res.ok || !data.id) {
    throw new RazorpayError(`Razorpay order failed: ${data.error?.description ?? res.status}`);
  }
  return { id: data.id, amount: data.amount ?? input.amountPaise, currency: data.currency ?? 'INR' };
}

export type OrderRequest =
  | { purpose: 'wallet_topup'; base_paise: number }
  | { purpose: 'plan_renewal'; plan_code: string; cycle: 'monthly' | 'yearly' };

/** Validate the client's checkout request body. */
export function parseOrderRequest(
  body: unknown,
  rupeesToPaise: (v: unknown) => number | null,
): { ok: true; value: OrderRequest } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;
  if (b.purpose === 'wallet_topup') {
    const paise = rupeesToPaise(b.amount);
    if (paise === null || paise < TOPUP_MIN_PAISE) return { ok: false, error: 'The minimum recharge is ₹100' };
    if (paise > TOPUP_MAX_PAISE) return { ok: false, error: 'The maximum recharge is ₹5,00,000' };
    return { ok: true, value: { purpose: 'wallet_topup', base_paise: paise } };
  }
  if (b.purpose === 'plan_renewal') {
    const code = typeof b.plan_code === 'string' ? b.plan_code.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(code)) return { ok: false, error: 'Choose a plan' };
    if (b.cycle !== 'monthly' && b.cycle !== 'yearly') return { ok: false, error: 'Choose monthly or yearly' };
    return { ok: true, value: { purpose: 'plan_renewal', plan_code: code, cycle: b.cycle } };
  }
  return { ok: false, error: 'Unknown payment type' };
}
