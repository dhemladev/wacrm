'use client';

// Browser side of a Razorpay payment: create the order on our server,
// open Checkout, then have our server verify and apply it.

interface OrderResponse {
  key_id: string;
  order_id: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  account_name: string;
}

interface RazorpaySuccess {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (e: string, cb: (r: unknown) => void) => void };
  }
}

const SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

function loadScript(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_SRC}"]`);
    const s = existing ?? document.createElement('script');
    s.src = SCRIPT_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load Razorpay. Check your connection and try again.'));
    if (!existing) document.body.appendChild(s);
  });
}

export type CheckoutResult =
  | { status: 'paid' }
  | { status: 'cancelled' }
  | { status: 'failed'; message: string };

/**
 * Run one payment end to end. `request` is the body for
 * POST /api/billing/orders. Resolves when the payment is applied (or
 * cancelled / failed); never throws.
 */
export async function payWithRazorpay(
  request: Record<string, unknown>,
  prefill: { email?: string | null; name?: string | null },
): Promise<CheckoutResult> {
  try {
    const res = await fetch('/api/billing/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
    const order = (await res.json().catch(() => ({}))) as OrderResponse & { error?: string };
    if (!res.ok) return { status: 'failed', message: order.error ?? `Request failed (${res.status})` };

    await loadScript();
    const Razorpay = window.Razorpay;
    if (!Razorpay) return { status: 'failed', message: 'Razorpay did not load.' };

    const success = await new Promise<RazorpaySuccess | null>((resolve) => {
      const rz = new Razorpay({
        key: order.key_id,
        order_id: order.order_id,
        amount: order.amount,
        currency: order.currency,
        name: order.name,
        description: order.description,
        prefill: { email: prefill.email ?? undefined, name: prefill.name ?? undefined },
        notes: { account: order.account_name },
        theme: { color: '#1554d6' },
        handler: (r: RazorpaySuccess) => resolve(r),
        modal: { ondismiss: () => resolve(null) },
      });
      rz.on('payment.failed', () => {
        // Checkout shows the failure and lets the user retry inside the
        // same modal; dismissing it resolves null.
      });
      rz.open();
    });
    if (!success) return { status: 'cancelled' };

    const verify = await fetch('/api/billing/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(success),
    });
    const v = (await verify.json().catch(() => ({}))) as { error?: string };
    if (!verify.ok) return { status: 'failed', message: v.error ?? 'Payment could not be confirmed.' };
    return { status: 'paid' };
  } catch (err) {
    return { status: 'failed', message: err instanceof Error ? err.message : 'Payment failed.' };
  }
}
