import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { adjustClientWallet } from '@/lib/platform/admin-data';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { parseWalletAdjustInput } from '@/lib/platform/admin-validation';

type Params = { params: Promise<{ id: string }> };

/** Record a manual top-up or adjustment on a client's wallet. */
export async function POST(request: Request, { params }: Params) {
  try {
    const admin = await requirePlatformAdmin();
    const { id } = await params;
    const parsed = parseWalletAdjustInput(await readJson(request));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    await adjustClientWallet(id, parsed.value, admin.userId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
