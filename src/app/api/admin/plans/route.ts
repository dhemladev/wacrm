import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { upsertPlan } from '@/lib/platform/admin-data';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { parsePlanInput } from '@/lib/platform/admin-validation';

/** Create or update a plan (keyed by its code). */
export async function PUT(request: Request) {
  try {
    await requirePlatformAdmin();
    const parsed = parsePlanInput(await readJson(request));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    await upsertPlan(parsed.value);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
