import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';

// Read on each request (cached 60 s at the edge) so switching trials on shows quickly.
export const dynamic = 'force-dynamic';
const HEADERS = { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=60' };

/** Telesure R7: public, for the sign-up page ("14-day free trial"). No secrets. */
export async function GET() {
  const { data } = await supabaseAdmin().from('platform_settings').select('trial_enabled, trial_plan_code, trial_days').eq('id', 1).maybeSingle();
  const s = data as { trial_enabled?: boolean; trial_plan_code?: string | null; trial_days?: number } | null;
  const enabled = Boolean(s?.trial_enabled && s.trial_plan_code);
  return NextResponse.json(enabled ? { enabled: true, days: s!.trial_days ?? 14 } : { enabled: false }, { headers: HEADERS });
}
