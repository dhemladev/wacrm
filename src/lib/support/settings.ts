// Account support settings loader (Telesure R5 M3). Server only.
import type { SupabaseClient } from '@supabase/supabase-js';
import type { BusinessHours } from './hours';

export interface SupportSettings extends BusinessHours {
  account_id: string;
  away_enabled: boolean;
  away_message: string;
  away_cooldown_hours: number;
  sla_enabled: boolean;
  sla_notify_admins: boolean;
  csat_enabled: boolean;
  csat_question: string;
}

export const SUPPORT_COLUMNS =
  'account_id, timezone, hours_enabled, weekly, holidays, away_enabled, away_message, away_cooldown_hours, sla_enabled, sla_notify_admins, csat_enabled, csat_question';

export async function loadSupportSettings(db: SupabaseClient, accountId: string): Promise<SupportSettings | null> {
  const { data } = await db.from('account_support_settings').select(SUPPORT_COLUMNS).eq('account_id', accountId).maybeSingle();
  return (data as SupportSettings | null) ?? null;
}
