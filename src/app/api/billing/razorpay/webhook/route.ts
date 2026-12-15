import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { clearSendGateCache } from '@/lib/platform/send-gate';
import { clearFeatureCache } from '@/lib/platform/features';
import { verifyWebhookSignature } from '@/lib/platform/razorpay';

/**
 * Razorpay webhook (payment.captured, order.paid). The backstop for a
 * Checkout whose browser closed before /api/billing/verify ran.
 * Configure in Razorpay Dashboard → Settings → Webhooks with
 * RAZORPAY_WEBHOOK_SECRET.
 */
export async function POST(request: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!secret) return NextResponse.json({ error: 'not configured' }, { status: 503 });

  const raw = await request.text();
  if (!verifyWebhookSignature(raw, request.headers.get('x-razorpay-signature'), secret)) {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  }

  let event: {
    event?: string;
    payload?: {
      payment?: { entity?: { id?: string; order_id?: string; status?: string } };
      order?: { entity?: { id?: string } };
    };
  };
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'bad json' }, { status: 400 });
  }

  if (event.event !== 'payment.captured' && event.event !== 'order.paid') {
    return NextResponse.json({ ok: true, ignored: event.event ?? null });
  }
  const payment = event.payload?.payment?.entity;
  const orderId = payment?.order_id ?? event.payload?.order?.entity?.id;
  if (!payment?.id || !orderId) return NextResponse.json({ ok: true, ignored: 'no order' });

  const { data, error } = await supabaseAdmin().rpc('fulfil_payment_order', {
    p_razorpay_order_id: orderId,
    p_razorpay_payment_id: payment.id,
  });
  if (error) {
    console.error('[razorpay-webhook] fulfil failed:', error.message);
    // 500 → Razorpay retries later.
    return NextResponse.json({ error: 'fulfil failed' }, { status: 500 });
  }
  clearSendGateCache();
  clearFeatureCache();
  return NextResponse.json({ ok: true, result: data });
}
