import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';

export const revalidate = 300;

/** Telesure R7: public, for the sign-up page ("14-day free trial"). No secrets. */
export async function GET() {
  const { data } = await supabaseAdmin().from('platform_settings').select('trial_enabled, trial_plan_code, trial_days').eq('id', 1).maybeSingle();
  const s = data as { trial_enabled?: boolean; trial_plan_code?: string | null; trial_days?: number } | null;
  const enabled = Boolean(s?.trial_enabled && s.trial_plan_code);
  return NextResponse.json(enabled ? { enabled: true, days: s!.trial_days ?? 14 } : { enabled: false });
}
