import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { gstFor, parseOrderRequest, verifyPaymentSignature, verifyWebhookSignature } from './razorpay';
import { rupeesToPaise } from './money';
import { parseOfflineRenewalInput } from './admin-validation';
import { effectiveStatus, GRACE_MS } from './admin-data';

describe('gstFor', () => {
  it('adds 18%, rounded to the paisa', () => {
    expect(gstFor(100000)).toBe(18000);
    expect(gstFor(149900)).toBe(26982);
    expect(gstFor(1)).toBe(0);
  });
});

describe('signatures', () => {
  const secret = 'test_secret';
  it('accepts the Checkout signature Razorpay computes', () => {
    const sig = createHmac('sha256', secret).update('order_1|pay_1').digest('hex');
    expect(verifyPaymentSignature('order_1', 'pay_1', sig, secret)).toBe(true);
  });
  it('rejects tampered ids, wrong secrets and empty values', () => {
    const sig = createHmac('sha256', secret).update('order_1|pay_1').digest('hex');
    expect(verifyPaymentSignature('order_2', 'pay_1', sig, secret)).toBe(false);
    expect(verifyPaymentSignature('order_1', 'pay_1', sig, 'other')).toBe(false);
    expect(verifyPaymentSignature('', 'pay_1', sig, secret)).toBe(false);
    expect(verifyPaymentSignature('order_1', 'pay_1', 'short', secret)).toBe(false);
  });
  it('verifies webhook bodies byte for byte', () => {
    const body = '{"event":"payment.captured"}';
    const sig = createHmac('sha256', 'wh').update(body).digest('hex');
    expect(verifyWebhookSignature(body, sig, 'wh')).toBe(true);
    expect(verifyWebhookSignature(body + ' ', sig, 'wh')).toBe(false);
    expect(verifyWebhookSignature(body, null, 'wh')).toBe(false);
    expect(verifyWebhookSignature(body, sig, '')).toBe(false);
  });
});

describe('parseOrderRequest', () => {
  it('accepts recharges between ₹100 and ₹5,00,000', () => {
    expect(parseOrderRequest({ purpose: 'wallet_topup', amount: '1000' }, rupeesToPaise)).toEqual({
      ok: true,
      value: { purpose: 'wallet_topup', base_paise: 100000 },
    });
    expect(parseOrderRequest({ purpose: 'wallet_topup', amount: '99' }, rupeesToPaise).ok).toBe(false);
    expect(parseOrderRequest({ purpose: 'wallet_topup', amount: '500001' }, rupeesToPaise).ok).toBe(false);
  });
  it('accepts renewals with a plan and cycle', () => {
    expect(parseOrderRequest({ purpose: 'plan_renewal', plan_code: 'growth', cycle: 'yearly' }, rupeesToPaise)).toEqual({
      ok: true,
      value: { purpose: 'plan_renewal', plan_code: 'growth', cycle: 'yearly' },
    });
    expect(parseOrderRequest({ purpose: 'plan_renewal', plan_code: 'growth', cycle: 'weekly' }, rupeesToPaise).ok).toBe(false);
    expect(parseOrderRequest({ purpose: 'refund' }, rupeesToPaise).ok).toBe(false);
  });
});

describe('parseOfflineRenewalInput', () => {
  it('adds GST by default and can skip it', () => {
    const r = parseOfflineRenewalInput({ plan_code: 'starter', cycle: 'monthly', amount: '1499', reference: 'UTR123' });
    expect(r.ok && r.value).toEqual({
      plan_code: 'starter',
      cycle: 'monthly',
      base_paise: 149900,
      gst_paise: 26982,
      reference: 'UTR123',
    });
    const noGst = parseOfflineRenewalInput({ plan_code: 'starter', cycle: 'monthly', amount: '1499', reference: 'UTR123', gst: false });
    expect(noGst.ok && noGst.value.gst_paise).toBe(0);
  });
  it('requires a reference and amount', () => {
    expect(parseOfflineRenewalInput({ plan_code: 'starter', cycle: 'monthly', amount: '1499', reference: '' }).ok).toBe(false);
    expect(parseOfflineRenewalInput({ plan_code: 'starter', cycle: 'monthly', amount: '', reference: 'UTR123' }).ok).toBe(false);
  });
});

describe('effectiveStatus (grace period)', () => {
  const now = Date.UTC(2026, 11, 15);
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();
  it('keeps a running plan as is', () => {
    expect(effectiveStatus({ status: 'active', period_end: iso(1000) }, now)).toBe('active');
    expect(effectiveStatus({ status: 'active', period_end: null }, now)).toBe('active');
  });
  it('gives paid plans 3 days of grace, trials none', () => {
    expect(effectiveStatus({ status: 'active', period_end: iso(-1000) }, now)).toBe('past_due');
    expect(effectiveStatus({ status: 'active', period_end: iso(-GRACE_MS - 1000) }, now)).toBe('expired');
    expect(effectiveStatus({ status: 'trialing', period_end: iso(-1000) }, now)).toBe('expired');
  });
  it('leaves suspended and pending alone', () => {
    expect(effectiveStatus({ status: 'suspended', period_end: iso(-1000) }, now)).toBe('suspended');
    expect(effectiveStatus(null, now)).toBe('pending');
  });
});
