import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { updateClient } from '@/lib/platform/admin-data';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { parseSubscriptionInput } from '@/lib/platform/admin-validation';

type Params = { params: Promise<{ id: string }> };

/** Update a client's name and subscription (plan, status, billing). */
export async function PATCH(request: Request, { params }: Params) {
  try {
    await requirePlatformAdmin();
    const { id } = await params;
    const body = await readJson(request);
    const sub = parseSubscriptionInput(body);
    if (!sub.ok) return NextResponse.json({ error: sub.error }, { status: 400 });
    await updateClient(id, {
      name: typeof body.name === 'string' ? body.name : undefined,
      subscription: sub.value,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
