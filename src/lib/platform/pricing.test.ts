import { describe, expect, it } from 'vitest';
import { isChargeableStatus, normaliseMetaPricing, regionForRecipient } from './pricing';
import { parseWalletAdjustInput } from './admin-validation';

describe('normaliseMetaPricing', () => {
  it('maps Meta categories onto the rate card', () => {
    expect(normaliseMetaPricing({ billable: true, category: 'marketing', type: 'regular' })).toEqual({
      category: 'marketing',
      billable: true,
      pricingType: 'regular',
    });
    expect(normaliseMetaPricing({ billable: true, category: 'marketing_lite' })?.category).toBe('marketing');
    expect(normaliseMetaPricing({ billable: true, category: 'authentication_international' })?.category).toBe(
      'authentication',
    );
    expect(normaliseMetaPricing({ billable: true, category: 'utility' })?.category).toBe('utility');
  });

  it('never bills free messages', () => {
    expect(normaliseMetaPricing({ billable: true, category: 'service', type: 'free_customer_service' })?.billable).toBe(
      false,
    );
    expect(normaliseMetaPricing({ billable: true, category: 'marketing', type: 'free_entry_point' })?.billable).toBe(false);
    expect(normaliseMetaPricing({ billable: false, category: 'utility' })?.billable).toBe(false);
    const referral = normaliseMetaPricing({ billable: true, category: 'referral_conversion' });
    expect(referral).toEqual({ category: 'free', billable: false, pricingType: null });
  });

  it('ignores statuses without pricing', () => {
    expect(normaliseMetaPricing(undefined)).toBeNull();
    expect(normaliseMetaPricing({ billable: true })).toBeNull();
  });
});

describe('charging rules', () => {
  it('charges on delivered or read only', () => {
    expect(isChargeableStatus('delivered')).toBe(true);
    expect(isChargeableStatus('read')).toBe(true);
    expect(isChargeableStatus('sent')).toBe(false);
    expect(isChargeableStatus('failed')).toBe(false);
  });
  it('prices Indian numbers at the India rate', () => {
    expect(regionForRecipient('919876543210')).toBe('IN');
    expect(regionForRecipient('15558478686')).toBe('default');
    expect(regionForRecipient('91123')).toBe('default');
    expect(regionForRecipient('IN.ab12cd34')).toBe('default');
    expect(regionForRecipient(null)).toBe('default');
  });
});

describe('parseWalletAdjustInput', () => {
  it('accepts top-ups and signed adjustments', () => {
    expect(parseWalletAdjustInput({ kind: 'topup', amount: '5,000', note: 'NEFT 123' })).toEqual({
      ok: true,
      value: { kind: 'topup', amount_paise: 500000, note: 'NEFT 123' },
    });
    expect(parseWalletAdjustInput({ kind: 'adjustment', amount: '-150.50', note: 'correction' })).toEqual({
      ok: true,
      value: { kind: 'adjustment', amount_paise: -15050, note: 'correction' },
    });
  });
  it('rejects negative top-ups, zero, missing notes and unknown kinds', () => {
    expect(parseWalletAdjustInput({ kind: 'topup', amount: '-5', note: 'oops' }).ok).toBe(false);
    expect(parseWalletAdjustInput({ kind: 'topup', amount: '0', note: 'zero' }).ok).toBe(false);
    expect(parseWalletAdjustInput({ kind: 'topup', amount: '10', note: '' }).ok).toBe(false);
    expect(parseWalletAdjustInput({ kind: 'gift', amount: '10', note: 'free money' }).ok).toBe(false);
  });
});
