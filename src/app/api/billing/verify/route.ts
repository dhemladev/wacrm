import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { clearSendGateCache } from '@/lib/platform/send-gate';
import { clearFeatureCache } from '@/lib/platform/features';
import { razorpayKeys, verifyPaymentSignature } from '@/lib/platform/razorpay';

/**
 * Called by the browser after Razorpay Checkout succeeds. Applies the
 * payment only when the signature proves Razorpay issued it for this
 * order; the webhook applies it too if this call never arrives, and the
 * database makes the two idempotent.
 */
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin');
    const keys = razorpayKeys();
    if (!keys) return NextResponse.json({ error: 'Payments are not set up.' }, { status: 503 });

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const orderId = typeof body.razorpay_order_id === 'string' ? body.razorpay_order_id : '';
    const paymentId = typeof body.razorpay_payment_id === 'string' ? body.razorpay_payment_id : '';
    const signature = typeof body.razorpay_signature === 'string' ? body.razorpay_signature : '';
    if (!verifyPaymentSignature(orderId, paymentId, signature, keys.keySecret)) {
      return NextResponse.json({ error: 'Payment could not be verified.' }, { status: 400 });
    }

    const db = supabaseAdmin();
    const { data: order } = await db
      .from('payment_orders')
      .select('account_id')
      .eq('razorpay_order_id', orderId)
      .maybeSingle();
    if (!order || order.account_id !== accountId) {
      return NextResponse.json({ error: 'Payment not found.' }, { status: 404 });
    }

    const { data, error } = await db.rpc('fulfil_payment_order', {
      p_razorpay_order_id: orderId,
      p_razorpay_payment_id: paymentId,
    });
    if (error) {
      console.error('[billing] fulfil failed:', error.message);
      return NextResponse.json(
        { error: 'Payment received but not applied yet. It will update automatically shortly.' },
        { status: 500 },
      );
    }
    clearSendGateCache();
    clearFeatureCache();
    return NextResponse.json({ ok: true, result: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
