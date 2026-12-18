// ============================================================
// Telesure R6: Reports data (server-only, service-role client).
// The caller's access is checked by the route; every function here is
// scoped to the account it is given.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ReportRange } from './range';

export const REPORT_TABS = ['conversations', 'agents', 'broadcasts', 'teams'] as const;
export type ReportTab = (typeof REPORT_TABS)[number];

export interface ReportFilters {
  configId: string | null;
  teamId: string | null;
}

export interface AgentRow {
  user_id: string;
  name: string;
  chats: number;
  messages: number;
  first_reply: { count: number; median_s: number | null; p90_s: number | null };
  closed: number;
  open_now: number;
  csat_count: number;
  csat_happy: number;
  online_seconds: number;
}

export interface BroadcastRow {
  id: string;
  name: string;
  template_name: string;
  status: string;
  created_at: string;
  whatsapp_config_id: string | null;
  total: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  clicked: number;
  charged_paise: number | null;
  /** Telesure R6: rate-card estimate when the workspace is not wallet-billed. */
  estimated_paise: number | null;
}

export async function workspaceTimeZone(db: SupabaseClient, accountId: string): Promise<string> {
  const { data } = await db.from('account_support_settings').select('timezone').eq('account_id', accountId).maybeSingle();
  return (data as { timezone?: string } | null)?.timezone || 'Asia/Kolkata';
}

async function rpc<T>(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as T;
}

/** Estimated cost: delivered × the plan's rate for the template's category (India rate). */
export function estimateBroadcastPaise(
  delivered: number,
  category: string | null | undefined,
  rateCard: Record<string, Record<string, number | string>> | null | undefined,
): number | null {
  if (!category || !rateCard) return null;
  const key = category.toLowerCase();
  const rate = Number(rateCard.IN?.[key] ?? rateCard.default?.[key]);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  return Math.round(delivered * rate * 100);
}

export async function loadReport(
  db: SupabaseClient,
  accountId: string,
  tab: ReportTab,
  range: ReportRange,
  timeZone: string,
  filters: ReportFilters,
): Promise<unknown> {
  const base = { p_account: accountId, p_from: range.from.toISOString(), p_to: range.to.toISOString() };
  switch (tab) {
    case 'conversations':
      return rpc(db, 'report_conversations', { ...base, p_tz: timeZone, p_config: filters.configId, p_team: filters.teamId });
    case 'agents':
      return rpc<AgentRow[]>(db, 'report_agents', { ...base, p_tz: timeZone, p_config: filters.configId, p_team: filters.teamId });
    case 'teams':
      return rpc(db, 'report_teams', base);
    case 'broadcasts': {
      const rows = await rpc<Omit<BroadcastRow, 'estimated_paise'>[]>(db, 'report_broadcasts', { ...base, p_config: filters.configId });
      if (rows.length === 0) return [];
      const [{ data: sub }, { data: templates }] = await Promise.all([
        db.from('account_subscriptions').select('plan_code').eq('account_id', accountId).maybeSingle(),
        db
          .from('message_templates')
          .select('name, category')
          .eq('account_id', accountId)
          .in('name', [...new Set(rows.map((r) => r.template_name))]),
      ]);
      const planCode = (sub as { plan_code?: string } | null)?.plan_code;
      const { data: plan } = planCode
        ? await db.from('plans').select('rate_card').eq('code', planCode).maybeSingle()
        : { data: null };
      const rateCard = (plan as { rate_card?: Record<string, Record<string, number>> } | null)?.rate_card ?? null;
      const category = new Map(((templates ?? []) as { name: string; category: string }[]).map((t) => [t.name, t.category]));
      return rows.map((r) => ({
        ...r,
        estimated_paise: r.charged_paise ? null : estimateBroadcastPaise(r.delivered, category.get(r.template_name), rateCard),
      }));
    }
  }
}
