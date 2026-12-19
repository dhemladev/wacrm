// ============================================================
// Telesure R7: business dashboard for Telesure staff (/admin).
//
// Pure maths (MRR, status counts, renewals, attention list) plus the
// loader that reads everything with the service role. The cron keeps
// one snapshot per day (platform_daily_stats) and pushes a 09:00 IST
// alert to staff when new items need attention.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import type { EffectiveStatus } from './access';
import { listClients, listPlans, type ClientSummary, type PlanRow } from './admin-data';

const DAY = 24 * 3600 * 1000;
export const IST_OFFSET_MS = 330 * 60 * 1000;

/** What one client pays per month, in paise (0 unless the plan is paid and live). */
export function monthlyValuePaise(client: Pick<ClientSummary, 'subscription' | 'effective_status'>, plans: Map<string, PlanRow>): number {
  const sub = client.subscription;
  if (!sub?.plan_code) return 0;
  if (client.effective_status !== 'active' && client.effective_status !== 'past_due') return 0;
  const plan = plans.get(sub.plan_code);
  if (!plan) return 0;
  if (sub.billing_cycle === 'yearly') return Math.round(Number(plan.price_yearly_paise) / 12);
  return Number(plan.price_monthly_paise);
}

export type StatusCounts = Record<EffectiveStatus, number>;

export function statusCounts(clients: Pick<ClientSummary, 'effective_status'>[]): StatusCounts {
  const out: StatusCounts = { pending: 0, trialing: 0, active: 0, past_due: 0, suspended: 0, cancelled: 0, expired: 0 };
  for (const c of clients) out[c.effective_status] = (out[c.effective_status] ?? 0) + 1;
  return out;
}

/** Start of the current month in IST, as a UTC instant. */
export function istMonthStart(now: number, monthsBack = 0): Date {
  const ist = new Date(now + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - monthsBack, 1) - IST_OFFSET_MS);
}

/** YYYY-MM-DD of `now` in IST. */
export function istDay(now: number): string {
  return new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export interface AttentionItem {
  key: string;
  accountId: string;
  client: string;
  kind: 'low_wallet' | 'expiring' | 'past_due' | 'trial_ending' | 'number_down' | 'pending';
  detail: string;
  severity: 'high' | 'medium';
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;

export function attentionItems(
  clients: ClientSummary[],
  wallets: Map<string, number>,
  lowWalletPaise: number,
  now: number,
): AttentionItem[] {
  const out: AttentionItem[] = [];
  for (const c of clients) {
    const sub = c.subscription;
    const end = sub?.period_end ? new Date(sub.period_end).getTime() : null;
    const daysLeft = end === null ? null : Math.ceil((end - now) / DAY);
    const live = c.effective_status === 'active' || c.effective_status === 'trialing' || c.effective_status === 'past_due';
    const base = { accountId: c.account_id, client: c.name };
    if (c.effective_status === 'pending') {
      out.push({ ...base, key: `pending:${c.account_id}`, kind: 'pending', detail: 'Waiting for activation', severity: 'medium' });
    }
    if (c.effective_status === 'past_due') {
      out.push({ ...base, key: `past_due:${c.account_id}:${sub?.period_end}`, kind: 'past_due', detail: 'Plan ended, in the 3-day grace period', severity: 'high' });
    } else if (c.effective_status === 'active' && daysLeft !== null && daysLeft <= 3) {
      out.push({ ...base, key: `expiring:${c.account_id}:${sub?.period_end}`, kind: 'expiring', detail: daysLeft <= 0 ? 'Plan ends today' : `Plan ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`, severity: 'medium' });
    } else if (c.effective_status === 'trialing' && daysLeft !== null && daysLeft <= 3) {
      out.push({ ...base, key: `trial:${c.account_id}:${sub?.period_end}`, kind: 'trial_ending', detail: daysLeft <= 0 ? 'Trial ends today' : `Trial ends in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`, severity: 'medium' });
    }
    if (live && sub?.billing_mode === 'wallet') {
      const bal = wallets.get(c.account_id) ?? 0;
      if (bal < lowWalletPaise) {
        out.push({ ...base, key: `wallet:${c.account_id}`, kind: 'low_wallet', detail: `Wallet ${rupees(bal)}`, severity: bal <= 0 ? 'high' : 'medium' });
      }
    }
    if (live && c.whatsapp_numbers.some((n) => n.status && n.status !== 'connected')) {
      out.push({ ...base, key: `number:${c.account_id}`, kind: 'number_down', detail: 'A WhatsApp number is disconnected', severity: 'high' });
    }
  }
  return out.sort((a, b) => (a.severity === b.severity ? a.client.localeCompare(b.client) : a.severity === 'high' ? -1 : 1));
}

export function renewalsDue(clients: ClientSummary[], plans: Map<string, PlanRow>, now: number, days: number): { count: number; paise: number } {
  let count = 0;
  let paise = 0;
  for (const c of clients) {
    if (c.effective_status !== 'active' || !c.subscription?.period_end) continue;
    const end = new Date(c.subscription.period_end).getTime();
    if (end < now || end > now + days * DAY) continue;
    count += 1;
    const plan = c.subscription.plan_code ? plans.get(c.subscription.plan_code) : undefined;
    if (plan) paise += Number(c.subscription.billing_cycle === 'yearly' ? plan.price_yearly_paise : plan.price_monthly_paise);
  }
  return { count, paise };
}

export interface UsageRow {
  account_id: string;
  sent: number;
  received: number;
  billable: number;
  charges_paise: number;
}

export interface Dashboard {
  generatedAt: string;
  mrrPaise: number;
  counts: StatusCounts;
  clients: number;
  newThisMonth: number;
  churnedThisMonth: number;
  trial: { started90d: number; converted90d: number };
  renewals7: { count: number; paise: number };
  renewals30: { count: number; paise: number };
  walletTotalPaise: number;
  lowWalletPaise: number;
  usage: { sent: number; received: number; billable: number; chargesPaise: number };
  topClients: { accountId: string; name: string; sent: number; chargesPaise: number }[];
  collected: { month: string; plansPaise: number; walletPaise: number }[];
  trend: { day: string; mrrPaise: number; clients: number }[];
  attention: AttentionItem[];
}

export function buildDashboard(input: {
  clients: ClientSummary[];
  plans: PlanRow[];
  wallets: Map<string, number>;
  usage: UsageRow[];
  payments: { purpose: string; base_paise: number; paid_at: string }[];
  trend: { day: string; mrr_paise: number; clients: number }[];
  lowWalletPaise: number;
  now: number;
}): Dashboard {
  const { clients, wallets, usage, now } = input;
  const plans = new Map(input.plans.map((p) => [p.code, p]));
  const monthStart = istMonthStart(now).getTime();
  const since90 = now - 90 * DAY;
  const names = new Map(clients.map((c) => [c.account_id, c.name]));

  let mrr = 0;
  let newThisMonth = 0;
  let churned = 0;
  let started90d = 0;
  let converted90d = 0;
  for (const c of clients) {
    mrr += monthlyValuePaise(c, plans);
    if (new Date(c.created_at).getTime() >= monthStart) newThisMonth += 1;
    const sub = c.subscription as (ClientSummary['subscription'] & { trial_started_at?: string | null; converted_at?: string | null; updated_at?: string | null }) | null;
    if (sub) {
      const end = sub.period_end ? new Date(sub.period_end).getTime() : null;
      const lostAt = sub.status === 'cancelled' ? (sub.updated_at ? new Date(sub.updated_at).getTime() : null) : c.effective_status === 'expired' && sub.status !== 'trialing' && end !== null ? end : null;
      if (lostAt !== null && lostAt >= monthStart && lostAt <= now) churned += 1;
      if (sub.trial_started_at && new Date(sub.trial_started_at).getTime() >= since90) {
        started90d += 1;
        if (sub.converted_at) converted90d += 1;
      }
    }
  }

  const clientIds = new Set(clients.map((c) => c.account_id));
  const usageRows = usage.filter((u) => clientIds.has(u.account_id));
  const totals = usageRows.reduce(
    (t, u) => ({ sent: t.sent + Number(u.sent), received: t.received + Number(u.received), billable: t.billable + Number(u.billable), chargesPaise: t.chargesPaise + Number(u.charges_paise) }),
    { sent: 0, received: 0, billable: 0, chargesPaise: 0 },
  );
  const topClients = [...usageRows]
    .sort((a, b) => Number(b.sent) - Number(a.sent) || Number(b.charges_paise) - Number(a.charges_paise))
    .slice(0, 10)
    .map((u) => ({ accountId: u.account_id, name: names.get(u.account_id) ?? '—', sent: Number(u.sent), chargesPaise: Number(u.charges_paise) }));

  const collected: Dashboard['collected'] = [];
  for (let i = 5; i >= 0; i--) {
    const from = istMonthStart(now, i).getTime();
    const to = i === 0 ? Infinity : istMonthStart(now, i - 1).getTime();
    const month = new Date(from + IST_OFFSET_MS).toISOString().slice(0, 7);
    let plansPaise = 0;
    let walletPaise = 0;
    for (const p of input.payments) {
      const t = new Date(p.paid_at).getTime();
      if (t < from || t >= to) continue;
      if (p.purpose === 'plan_renewal') plansPaise += Number(p.base_paise);
      else walletPaise += Number(p.base_paise);
    }
    collected.push({ month, plansPaise, walletPaise });
  }

  let walletTotal = 0;
  for (const c of clients) walletTotal += wallets.get(c.account_id) ?? 0;

  return {
    generatedAt: new Date(now).toISOString(),
    mrrPaise: mrr,
    counts: statusCounts(clients),
    clients: clients.length,
    newThisMonth,
    churnedThisMonth: churned,
    trial: { started90d, converted90d },
    renewals7: renewalsDue(clients, plans, now, 7),
    renewals30: renewalsDue(clients, plans, now, 30),
    walletTotalPaise: walletTotal,
    lowWalletPaise: input.lowWalletPaise,
    usage: totals,
    topClients,
    collected,
    trend: input.trend.map((r) => ({ day: r.day, mrrPaise: Number(r.mrr_paise), clients: r.clients })),
    attention: attentionItems(clients, wallets, input.lowWalletPaise, now),
  };
}

async function loadInputs(db: SupabaseClient, now: number) {
  const [clients, plans, wallets, usage, payments, trend, settings] = await Promise.all([
    listClients(),
    listPlans(),
    db.from('account_wallets').select('account_id, balance_paise'),
    db.rpc('platform_usage_since', { p_since: istMonthStart(now).toISOString() }),
    db.from('payment_orders').select('purpose, base_paise, paid_at').eq('status', 'paid').gte('paid_at', istMonthStart(now, 5).toISOString()),
    db.from('platform_daily_stats').select('day, mrr_paise, clients').gte('day', istDay(now - 180 * DAY)).order('day'),
    db.from('platform_settings').select('low_wallet_paise').eq('id', 1).maybeSingle(),
  ]);
  return {
    clients,
    plans,
    wallets: new Map(((wallets.data ?? []) as { account_id: string; balance_paise: number }[]).map((w) => [w.account_id, Number(w.balance_paise)])),
    usage: (usage.data ?? []) as UsageRow[],
    payments: (payments.data ?? []) as { purpose: string; base_paise: number; paid_at: string }[],
    trend: (trend.data ?? []) as { day: string; mrr_paise: number; clients: number }[],
    lowWalletPaise: Number((settings.data as { low_wallet_paise?: number } | null)?.low_wallet_paise ?? 50000),
    now,
  };
}

export async function loadDashboard(now = Date.now()): Promise<Dashboard> {
  return buildDashboard(await loadInputs(supabaseAdmin(), now));
}

/** New attention keys since the last alert (only these trigger a push). */
export function newAttentionKeys(items: AttentionItem[], previous: string[]): AttentionItem[] {
  const seen = new Set(previous);
  return items.filter((i) => !seen.has(i.key));
}

/**
 * Cron: one snapshot per IST day, then at 09:00 IST a push to staff if
 * anything new needs attention. Returns what it did.
 */
export async function runPlatformDaily(db: SupabaseClient = supabaseAdmin(), now = Date.now()): Promise<{ snapshot: boolean; alerted: number }> {
  const today = istDay(now);
  const { data: s } = await db.from('platform_settings').select('last_stats_day, last_alert_day, last_alert_keys').eq('id', 1).maybeSingle();
  const settings = (s ?? {}) as { last_stats_day?: string | null; last_alert_day?: string | null; last_alert_keys?: string[] | null };
  const needSnapshot = settings.last_stats_day !== today;
  const istHour = new Date(now + IST_OFFSET_MS).getUTCHours();
  const needAlert = settings.last_alert_day !== today && istHour >= 9;
  if (!needSnapshot && !needAlert) return { snapshot: false, alerted: 0 };

  const dash = buildDashboard(await loadInputs(db, now));
  let snapshot = false;
  if (needSnapshot) {
    // Claim the day first so two cron ticks don't both write.
    const { data: claimed } = await db
      .from('platform_settings')
      .update({ last_stats_day: today })
      .eq('id', 1)
      .or(`last_stats_day.is.null,last_stats_day.neq.${today}`)
      .select('id');
    if (claimed && claimed.length > 0) {
      await db.from('platform_daily_stats').upsert({
        day: today,
        mrr_paise: dash.mrrPaise,
        clients: dash.clients,
        active: dash.counts.active,
        trialing: dash.counts.trialing,
        past_due: dash.counts.past_due,
        expired: dash.counts.expired,
        wallet_paise: Math.round(dash.walletTotalPaise),
      });
      snapshot = true;
      // Telesure R7: WhatsApp link clicks are kept 180 days.
      const { error: pruneErr } = await db.rpc('prune_wa_link_clicks');
      if (pruneErr) console.warn('[platform-daily] prune link clicks failed:', pruneErr.message);
      await db.rpc('prune_coexistence_events');
    }
  }

  let alerted = 0;
  if (needAlert) {
    const { data: claimed } = await db
      .from('platform_settings')
      .update({ last_alert_day: today, last_alert_keys: dash.attention.map((i) => i.key) })
      .eq('id', 1)
      .or(`last_alert_day.is.null,last_alert_day.neq.${today}`)
      .select('id');
    const fresh = newAttentionKeys(dash.attention, settings.last_alert_keys ?? []);
    if (claimed && claimed.length > 0 && fresh.length > 0) {
      const { data: staff } = await db.from('platform_admins').select('user_id').eq('daily_alert', true);
      const ids = ((staff ?? []) as { user_id: string }[]).map((r) => r.user_id);
      if (ids.length > 0) {
        const { sendPushToUsers } = await import('@/lib/push/send');
        const first = fresh.slice(0, 3).map((i) => `${i.client}: ${i.detail}`).join(' · ');
        alerted = await sendPushToUsers(
          ids,
          'platform_alert',
          {
            title: `${fresh.length} client${fresh.length === 1 ? '' : 's'} need attention`,
            body: fresh.length > 3 ? `${first} · and ${fresh.length - 3} more` : first,
            url: '/admin',
            tag: `platform-${today}`,
          },
          db,
        );
      }
    }
  }
  return { snapshot, alerted };
}
