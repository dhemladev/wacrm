import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { clearSendGateCache } from '@/lib/platform/send-gate';

const DAY = 24 * 3600 * 1000;

/** Telesure R7: POST { action: 'extend', days } or { action: 'end' } for a client on trial. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requirePlatformAdmin();
    const { id } = await params;
    const body = await readJson(request);
    const db = supabaseAdmin();
    const { data: sub } = await db.from('account_subscriptions').select('status, period_end').eq('account_id', id).maybeSingle();
    const row = sub as { status: string; period_end: string | null } | null;
    if (!row || row.status !== 'trialing') return NextResponse.json({ error: 'This client is not on a trial.' }, { status: 400 });
    let periodEnd: string;
    if (body.action === 'extend') {
      const days = Number(body.days);
      if (!Number.isInteger(days) || days < 1 || days > 90) return NextResponse.json({ error: 'Extend by 1 to 90 days.' }, { status: 400 });
      const from = Math.max(Date.now(), row.period_end ? new Date(row.period_end).getTime() : Date.now());
      periodEnd = new Date(from + days * DAY).toISOString();
    } else if (body.action === 'end') {
      periodEnd = new Date(Date.now() - 1000).toISOString();
    } else {
      return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
    }
    // Reminders start again for an extended trial.
    const { error } = await db.from('account_subscriptions').update({ period_end: periodEnd, trial_reminders: [] }).eq('account_id', id);
    if (error) return NextResponse.json({ error: 'Could not save.' }, { status: 500 });
    clearSendGateCache();
    return NextResponse.json({ ok: true, period_end: periodEnd });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
