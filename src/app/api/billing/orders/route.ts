import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { rupeesToPaise } from '@/lib/platform/money';
import {
  RazorpayError,
  createRazorpayOrder,
  gstFor,
  parseOrderRequest,
  razorpayKeys,
} from '@/lib/platform/razorpay';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';

/**
 * Start a payment: wallet recharge or plan renewal. Creates our
 * payment_orders row and a Razorpay order, and returns what Checkout
 * needs. Account owners and admins only.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId, account } = await requireRole('admin');
    const limit = checkRateLimit(`billing-order:${userId}`, RATE_LIMITS.broadcast);
    if (!limit.success) return rateLimitResponse(limit);

    const keys = razorpayKeys();
    if (!keys) {
      return NextResponse.json(
        { error: 'Online payments are not set up yet. Please contact Telesure.' },
        { status: 503 },
      );
    }

    const parsed = parseOrderRequest(await request.json().catch(() => null), rupeesToPaise);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const req = parsed.value;

    const db = supabaseAdmin();
    const { data: sub } = await db
      .from('account_subscriptions')
      .select('billing_mode, plan_code')
      .eq('account_id', accountId)
      .maybeSingle();

    let basePaise: number;
    let description: string;
    let planCode: string | null = null;
    let cycle: 'monthly' | 'yearly' | null = null;

    if (req.purpose === 'wallet_topup') {
      if (sub?.billing_mode !== 'wallet') {
        return NextResponse.json({ error: 'This account is not on wallet billing.' }, { status: 400 });
      }
      basePaise = req.base_paise;
      description = 'Wallet recharge';
    } else {
      const { data: plan } = await db
        .from('plans')
        .select('code, name, is_active, price_monthly_paise, price_yearly_paise')
        .eq('code', req.plan_code)
        .maybeSingle();
      if (!plan || (!plan.is_active && plan.code !== sub?.plan_code)) {
        return NextResponse.json({ error: 'That plan is not available.' }, { status: 400 });
      }
      basePaise = Number(req.cycle === 'yearly' ? plan.price_yearly_paise : plan.price_monthly_paise);
      if (!basePaise || basePaise <= 0) {
        return NextResponse.json({ error: 'This plan has no price set. Please contact Telesure.' }, { status: 400 });
      }
      planCode = plan.code;
      cycle = req.cycle;
      description = `${plan.name} plan, ${req.cycle === 'yearly' ? '1 year' : '1 month'}`;
    }

    const gstPaise = gstFor(basePaise);
    const totalPaise = basePaise + gstPaise;

    const { data: order, error: insErr } = await db
      .from('payment_orders')
      .insert({
        account_id: accountId,
        purpose: req.purpose,
        provider: 'razorpay',
        base_paise: basePaise,
        gst_paise: gstPaise,
        total_paise: totalPaise,
        plan_code: planCode,
        billing_cycle: cycle,
        created_by: userId,
      })
      .select('id')
      .single();
    if (insErr || !order) {
      console.error('[billing] order insert failed:', insErr?.message);
      return NextResponse.json({ error: 'Could not start the payment. Try again.' }, { status: 500 });
    }

    const rz = await createRazorpayOrder({
      amountPaise: totalPaise,
      receipt: order.id,
      notes: { account_id: accountId, payment_order_id: order.id, purpose: req.purpose },
    });
    await db.from('payment_orders').update({ razorpay_order_id: rz.id }).eq('id', order.id);

    return NextResponse.json({
      key_id: keys.keyId,
      order_id: rz.id,
      amount: rz.amount,
      currency: rz.currency,
      name: 'Telesure WACRM',
      description,
      account_name: account.name,
      breakdown: { base_paise: basePaise, gst_paise: gstPaise, total_paise: totalPaise },
    });
  } catch (err) {
    if (err instanceof RazorpayError) {
      console.error('[billing]', err.message);
      return NextResponse.json({ error: 'The payment provider is unavailable. Try again shortly.' }, { status: 502 });
    }
    return toErrorResponse(err);
  }
}
