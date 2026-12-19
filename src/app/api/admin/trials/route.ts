import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { parseTrialSettings } from '@/lib/platform/trials';

/** Telesure R7: save the free-trial settings. */
export async function PUT(request: Request) {
  try {
    await requirePlatformAdmin();
    const db = supabaseAdmin();
    const { data: plans } = await db.from('plans').select('code');
    const parsed = parseTrialSettings(await readJson(request), ((plans ?? []) as { code: string }[]).map((p) => p.code));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const { error } = await db.from('platform_settings').update({ ...parsed.value, updated_at: new Date().toISOString() }).eq('id', 1);
    if (error) return NextResponse.json({ error: 'Could not save.' }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
