import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: vi.fn() }));
import { attentionItems, buildDashboard, istDay, istMonthStart, monthlyValuePaise, newAttentionKeys, renewalsDue } from './dashboard';
import type { ClientSummary, PlanRow } from './admin-data';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 19, 6, 0); // 19 Dec 2026, 11:30 IST

const plan = (code: string, monthly: number, yearly: number) =>
  ({ code, name: code, description: null, price_monthly_paise: monthly, price_yearly_paise: yearly, features: {}, limits: {}, rate_card: {}, is_active: true, sort_order: 0 }) as PlanRow;
const plans = [plan('growth', 299900, 2999000), plan('starter', 99900, 999000)];

function client(id: string, over: Partial<ClientSummary> & { sub?: Partial<NonNullable<ClientSummary['subscription']>> | null } = {}): ClientSummary {
  const { sub, ...rest } = over;
  return {
    account_id: id,
    name: `Client ${id}`,
    created_at: new Date(NOW - 60 * DAY).toISOString(),
    owner_email: null,
    owner_name: null,
    members: 1,
    whatsapp_number_id: '1',
    whatsapp_status: 'connected',
    whatsapp_numbers: [{ label: null, phone: '+91', status: 'connected', is_default: true }],
    effective_status: 'active',
    subscription:
      sub === null
        ? null
        : ({ account_id: id, plan_code: 'growth', status: 'active', billing_mode: 'byo_meta', billing_cycle: 'monthly', period_start: null, period_end: new Date(NOW + 20 * DAY).toISOString(), credit_limit_paise: 0, notes: null, activated_at: null, created_at: '', ...sub } as ClientSummary['subscription']),
    ...rest,
  };
}

describe('dashboard maths', () => {
  it('counts monthly value for paid, live plans only', () => {
    const map = new Map(plans.map((p) => [p.code, p]));
    expect(monthlyValuePaise(client('a'), map)).toBe(299900);
    expect(monthlyValuePaise(client('b', { sub: { billing_cycle: 'yearly' } }), map)).toBe(249917);
    expect(monthlyValuePaise(client('c', { effective_status: 'past_due' }), map)).toBe(299900);
    expect(monthlyValuePaise(client('d', { effective_status: 'trialing', sub: { status: 'trialing' } }), map)).toBe(0);
    expect(monthlyValuePaise(client('e', { effective_status: 'expired' }), map)).toBe(0);
    expect(monthlyValuePaise(client('f', { sub: { plan_code: null } }), map)).toBe(0);
  });

  it('uses IST for month and day boundaries', () => {
    expect(istMonthStart(NOW).toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(istMonthStart(NOW, 1).toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(istDay(Date.UTC(2026, 11, 19, 19, 0))).toBe('2026-12-20');
  });

  it('lists what needs attention, most urgent first', () => {
    const clients = [
      client('w', { sub: { billing_mode: 'wallet' } }),
      client('x', { sub: { period_end: new Date(NOW + 2 * DAY).toISOString() } }),
      client('y', { effective_status: 'past_due' }),
      client('z', { effective_status: 'trialing', sub: { status: 'trialing', period_end: new Date(NOW + 0.5 * DAY).toISOString() } }),
      client('n', { whatsapp_numbers: [{ label: null, phone: '+91', status: 'disconnected', is_default: true }] }),
      client('p', { effective_status: 'pending', sub: null }),
      client('ok'),
      client('dead', { effective_status: 'expired', sub: { billing_mode: 'wallet' }, whatsapp_numbers: [{ label: null, phone: '+91', status: 'disconnected', is_default: true }] }),
    ];
    const items = attentionItems(clients, new Map([['w', -500]]), 50000, NOW);
    expect(items.map((i) => `${i.kind}:${i.accountId}`)).toEqual([
      'number_down:n',
      'low_wallet:w',
      'past_due:y',
      'pending:p',
      'expiring:x',
      'trial_ending:z',
    ]);
    expect(items.find((i) => i.kind === 'expiring')!.detail).toBe('Plan ends in 2 days');
    expect(items.find((i) => i.kind === 'trial_ending')!.detail).toBe('Trial ends in 1 day');
    expect(items.find((i) => i.kind === 'low_wallet')!.detail).toBe('Wallet ₹-5');
  });

  it('only alerts on new items', () => {
    const items = attentionItems([client('w', { sub: { billing_mode: 'wallet' } }), client('y', { effective_status: 'past_due' })], new Map(), 50000, NOW);
    expect(newAttentionKeys(items, [items[0].key]).map((i) => i.accountId)).toEqual([items[1].accountId]);
  });

  it('sums renewals in a window', () => {
    const map = new Map(plans.map((p) => [p.code, p]));
    const clients = [
      client('a', { sub: { period_end: new Date(NOW + 3 * DAY).toISOString() } }),
      client('b', { sub: { period_end: new Date(NOW + 10 * DAY).toISOString(), billing_cycle: 'yearly' } }),
      client('c', { sub: { period_end: new Date(NOW - DAY).toISOString() } }),
    ];
    expect(renewalsDue(clients, map, NOW, 7)).toEqual({ count: 1, paise: 299900 });
    expect(renewalsDue(clients, map, NOW, 30)).toEqual({ count: 2, paise: 299900 + 2999000 });
  });

  it('builds the whole dashboard', () => {
    const d = buildDashboard({
      clients: [
        client('a', { created_at: new Date(NOW - 2 * DAY).toISOString(), sub: { trial_started_at: new Date(NOW - 20 * DAY).toISOString(), converted_at: new Date(NOW - 5 * DAY).toISOString() } as never }),
        client('b', { effective_status: 'trialing', sub: { status: 'trialing', trial_started_at: new Date(NOW - 3 * DAY).toISOString() } as never }),
        client('c', { effective_status: 'expired', sub: { period_end: new Date(NOW - 10 * DAY).toISOString() } }),
      ],
      plans,
      wallets: new Map([['a', 10000], ['zz', 999999]]),
      usage: [
        { account_id: 'a', sent: 40, received: 10, billable: 5, charges_paise: 450 },
        { account_id: 'b', sent: 90, received: 1, billable: 0, charges_paise: 0 },
        { account_id: 'not-a-client', sent: 1000, received: 0, billable: 0, charges_paise: 0 },
      ],
      payments: [
        { purpose: 'plan_renewal', base_paise: 299900, paid_at: new Date(NOW - DAY).toISOString() },
        { purpose: 'wallet_topup', base_paise: 100000, paid_at: '2026-10-15T00:00:00Z' },
        { purpose: 'plan_renewal', base_paise: 5, paid_at: '2026-01-01T00:00:00Z' },
      ],
      trend: [],
      lowWalletPaise: 50000,
      now: NOW,
    });
    expect(d.mrrPaise).toBe(299900);
    expect(d.counts).toMatchObject({ active: 1, trialing: 1, expired: 1 });
    expect(d.newThisMonth).toBe(1);
    expect(d.churnedThisMonth).toBe(1);
    expect(d.trial).toEqual({ started90d: 2, converted90d: 1 });
    expect(d.walletTotalPaise).toBe(10000);
    expect(d.usage).toEqual({ sent: 130, received: 11, billable: 5, chargesPaise: 450 });
    expect(d.topClients.map((t) => t.accountId)).toEqual(['b', 'a']);
    expect(d.collected.map((c) => c.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
    expect(d.collected[3].walletPaise).toBe(100000);
    expect(d.collected[5].plansPaise).toBe(299900);
  });
});
