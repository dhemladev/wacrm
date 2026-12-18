// ============================================================
// Telesure R6: Monday weekly summary (server-only, from the cron).
// From Monday 09:00 in the workspace's time zone, owners and admins get
// a `weekly_report` notification (pushed to phones by the 914 trigger)
// covering the previous Monday–Sunday.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays, formatSeconds, weeklyReportDue, zonedMidnight } from './range';
import { workspaceTimeZone, type AgentRow } from './data';

interface ConvReport {
  totals: { started: number; closed: number; messages_in: number; unanswered: number };
  first_reply: { count: number; median_s: number | null };
}
interface BroadcastLite {
  sent: number;
  read: number;
  replied: number;
}

export function weeklySummaryText(conv: ConvReport, agents: AgentRow[], broadcasts: BroadcastLite[]): string {
  const parts: string[] = [];
  parts.push(`${conv.totals.started} chats, ${conv.totals.messages_in} customer messages`);
  if (conv.first_reply.count > 0) parts.push(`median reply ${formatSeconds(conv.first_reply.median_s)}`);
  const ratings = agents.reduce((n, a) => n + a.csat_count, 0);
  const happy = agents.reduce((n, a) => n + a.csat_happy, 0);
  if (ratings > 0) parts.push(`${Math.round((happy / ratings) * 100)}% happy`);
  if (broadcasts.length > 0) {
    const sent = broadcasts.reduce((n, b) => n + b.sent, 0);
    const read = broadcasts.reduce((n, b) => n + b.read, 0);
    parts.push(`${broadcasts.length} broadcast${broadcasts.length === 1 ? '' : 's'}${sent ? `, ${Math.round((read / sent) * 100)}% read` : ''}`);
  }
  const top = [...agents].sort((a, b) => b.messages - a.messages)[0];
  if (top && top.messages > 0 && top.name) parts.push(`top agent ${top.name}`);
  if (conv.totals.unanswered > 0) parts.push(`${conv.totals.unanswered} still unanswered`);
  return parts.join(' · ') + '.';
}

/** Send due weekly summaries. Returns how many workspaces got one. */
export async function runWeeklyReports(db: SupabaseClient, now: Date = new Date(), limit = 50): Promise<number> {
  const { data: subs } = await db
    .from('account_subscriptions')
    .select('account_id, status')
    .in('status', ['active', 'trialing'])
    .limit(1000);
  let sent = 0;
  for (const s of (subs ?? []) as { account_id: string }[]) {
    if (sent >= limit) break;
    try {
      const { data: acct } = await db.from('accounts').select('weekly_report_week').eq('id', s.account_id).maybeSingle();
      const timeZone = await workspaceTimeZone(db, s.account_id);
      const week = weeklyReportDue(now, timeZone, (acct as { weekly_report_week?: string | null } | null)?.weekly_report_week ?? null);
      if (!week) continue;
      // Claim first so overlapping cron ticks send once.
      const { data: claimed } = await db
        .from('accounts')
        .update({ weekly_report_week: week })
        .eq('id', s.account_id)
        .or(`weekly_report_week.is.null,weekly_report_week.lt.${week}`)
        .select('id');
      if (!claimed || claimed.length === 0) continue;

      const { accountHasFeature } = await import('@/lib/platform/features');
      if (!(await accountHasFeature(s.account_id, 'reports'))) continue;

      const from = zonedMidnight(addDays(week, -7), timeZone).toISOString();
      const to = zonedMidnight(week, timeZone).toISOString();
      const base = { p_account: s.account_id, p_from: from, p_to: to };
      const [conv, agents, broadcasts] = await Promise.all([
        db.rpc('report_conversations', { ...base, p_tz: timeZone, p_config: null, p_team: null }),
        db.rpc('report_agents', { ...base, p_tz: timeZone, p_config: null, p_team: null }),
        db.rpc('report_broadcasts', { ...base, p_config: null }),
      ]);
      if (conv.error || !conv.data) continue;
      const c = conv.data as ConvReport;
      // Nothing happened: skip the notification (the week is still claimed).
      if (c.totals.started === 0 && c.totals.messages_in === 0 && ((broadcasts.data as unknown[]) ?? []).length === 0) continue;

      const { data: admins } = await db
        .from('profiles')
        .select('user_id')
        .eq('account_id', s.account_id)
        .in('account_role', ['owner', 'admin']);
      const body = weeklySummaryText(c, (agents.data as AgentRow[]) ?? [], (broadcasts.data as BroadcastLite[]) ?? []);
      const rows = ((admins ?? []) as { user_id: string }[]).map((a) => ({
        account_id: s.account_id,
        user_id: a.user_id,
        type: 'weekly_report',
        title: 'Your week on WhatsApp',
        body,
      }));
      if (rows.length === 0) continue;
      const { error } = await db.from('notifications').insert(rows);
      if (error) console.warn('[reports] weekly notification failed', error.message);
      else sent++;
    } catch (err) {
      console.error('[reports] weekly summary failed', s.account_id, err);
    }
  }
  return sent;
}
