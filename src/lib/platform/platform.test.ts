import { describe, expect, it } from 'vitest';
import { canUseAccount, hasFeature, limitOf } from './access';
import { formatInrPaise, rupeesToPaise } from './money';
import { parseNewClientInput, parsePlanInput, parseSubscriptionInput } from './admin-validation';

describe('money', () => {
  it('parses rupee amounts into paise', () => {
    expect(rupeesToPaise('1499')).toBe(149900);
    expect(rupeesToPaise('1,499.5')).toBe(149950);
    expect(rupeesToPaise('₹ 99.99')).toBe(9999);
    expect(rupeesToPaise(12.34)).toBe(1234);
    expect(rupeesToPaise('0')).toBe(0);
  });
  it('rejects bad amounts', () => {
    for (const bad of ['-1', '1.234', 'abc', '', null, undefined, -5, Number.NaN]) {
      expect(rupeesToPaise(bad), String(bad)).toBeNull();
    }
  });
  it('formats paise as INR', () => {
    expect(formatInrPaise(149900)).toContain('1,499.00');
  });
});

describe('access', () => {
  it('lets active, trial and grace-period accounts in', () => {
    expect(canUseAccount('active')).toBe(true);
    expect(canUseAccount('trialing')).toBe(true);
    expect(canUseAccount('past_due')).toBe(true);
  });
  it('keeps pending, suspended, cancelled and expired accounts out', () => {
    for (const s of ['pending', 'suspended', 'cancelled', 'expired'] as const) {
      expect(canUseAccount(s), s).toBe(false);
    }
    expect(canUseAccount(null)).toBe(false);
  });
  it('treats missing features as off and missing limits as unlimited', () => {
    const access = { features: { broadcasts: true, ai: 'yes' }, limits: { max_agents: 5, max_contacts: -1 } };
    expect(hasFeature(access, 'broadcasts')).toBe(true);
    expect(hasFeature(access, 'ai')).toBe(false);
    expect(hasFeature(access, 'flows')).toBe(false);
    expect(limitOf(access, 'max_agents')).toBe(5);
    expect(limitOf(access, 'max_contacts')).toBeNull();
    expect(limitOf(access, 'other')).toBeNull();
  });
});

describe('parseSubscriptionInput', () => {
  const base = { plan_code: 'starter', status: 'active', billing_mode: 'wallet', billing_cycle: 'yearly' };
  it('accepts a valid subscription', () => {
    const r = parseSubscriptionInput({ ...base, period_end: '2027-01-31T18:29:59.000Z', credit_limit: '500', notes: ' vip ' });
    expect(r).toEqual({
      ok: true,
      value: {
        plan_code: 'starter',
        status: 'active',
        billing_mode: 'wallet',
        billing_cycle: 'yearly',
        period_end: '2027-01-31T18:29:59.000Z',
        credit_limit_paise: 50000,
        notes: 'vip',
      },
    });
  });
  it('requires a plan to activate', () => {
    const r = parseSubscriptionInput({ ...base, plan_code: '' });
    expect(r.ok).toBe(false);
  });
  it('allows pending without a plan', () => {
    const r = parseSubscriptionInput({ ...base, plan_code: '', status: 'pending' });
    expect(r.ok).toBe(true);
  });
  it('rejects unknown status, mode, date and credit', () => {
    expect(parseSubscriptionInput({ ...base, status: 'gold' }).ok).toBe(false);
    expect(parseSubscriptionInput({ ...base, billing_mode: 'cash' }).ok).toBe(false);
    expect(parseSubscriptionInput({ ...base, period_end: 'not a date' }).ok).toBe(false);
    expect(parseSubscriptionInput({ ...base, credit_limit: '-5' }).ok).toBe(false);
  });
});

describe('parseNewClientInput', () => {
  const ok = {
    company_name: 'Acme Pvt Ltd',
    owner_name: 'Asha',
    owner_email: ' Asha@Acme.in ',
    plan_code: 'starter',
    status: 'trialing',
    billing_mode: 'byo_meta',
  };
  it('normalises the email', () => {
    const r = parseNewClientInput(ok);
    expect(r.ok && r.value.owner_email).toBe('asha@acme.in');
  });
  it('requires a company and a valid email', () => {
    expect(parseNewClientInput({ ...ok, company_name: ' ' }).ok).toBe(false);
    expect(parseNewClientInput({ ...ok, owner_email: 'nope' }).ok).toBe(false);
    expect(parseNewClientInput(null).ok).toBe(false);
  });
});

describe('parsePlanInput', () => {
  const ok = {
    code: 'Pro',
    name: 'Pro',
    price_monthly: '2999',
    price_yearly: '29990',
    features: { broadcasts: true, ai: 'true', bogus: true },
    limits: { max_agents: '10', max_contacts: '' },
    rate_card: { IN: { marketing: '0.95', utility: '0.13' } },
  };
  it('normalises a plan', () => {
    const r = parsePlanInput(ok);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.code).toBe('pro');
    expect(r.value.price_monthly_paise).toBe(299900);
    expect(r.value.features).toEqual({
      broadcasts: true,
      scheduling: false,
      retargeting: false,
      click_tracking: false,
      carousel: false,
      store_integrations: false,
      whatsapp_forms: false,
      ad_conversions: false,
      crm_integrations: false,
      automations: false,
      flows: false,
      ai: false,
      api: false,
      teams: false,
      reports: false,
      ai_actions: false,
      embedded_signup: false,
      sequences: false,
      growth_tools: false,
      website_widget: false,
      coexistence: false,
    });
    expect(r.value.limits).toEqual({ max_agents: 10 });
    expect(r.value.rate_card.IN).toEqual({ marketing: 0.95, utility: 0.13, authentication: 0, service: 0 });
    expect(r.value.rate_card.default.marketing).toBe(0);
  });
  it('rejects bad codes, prices, limits and rates', () => {
    expect(parsePlanInput({ ...ok, code: 'a b' }).ok).toBe(false);
    expect(parsePlanInput({ ...ok, price_monthly: 'free' }).ok).toBe(false);
    expect(parsePlanInput({ ...ok, limits: { max_agents: '2.5' } }).ok).toBe(false);
    expect(parsePlanInput({ ...ok, rate_card: { IN: { marketing: '-1' } } }).ok).toBe(false);
  });
});
