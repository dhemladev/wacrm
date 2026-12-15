import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { recordOfflineRenewal } from '@/lib/platform/admin-data';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { parseOfflineRenewalInput } from '@/lib/platform/admin-validation';

type Params = { params: Promise<{ id: string }> };

/** Record a renewal paid offline and extend the client's plan by one cycle. */
export async function POST(request: Request, { params }: Params) {
  try {
    const admin = await requirePlatformAdmin();
    const { id } = await params;
    const parsed = parseOfflineRenewalInput(await readJson(request));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const result = await recordOfflineRenewal(id, parsed.value, admin.userId);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
