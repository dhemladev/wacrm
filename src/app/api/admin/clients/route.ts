import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { createClientAccount } from '@/lib/platform/admin-data';
import { adminErrorResponse, publicOrigin, readJson } from '@/lib/platform/admin-route';
import { parseNewClientInput } from '@/lib/platform/admin-validation';

/** Create a client account and return the owner's set-password link. */
export async function POST(request: Request) {
  try {
    await requirePlatformAdmin();
    const parsed = parseNewClientInput(await readJson(request));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const result = await createClientAccount(parsed.value, publicOrigin(request));
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
