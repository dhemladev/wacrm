import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { ownerAccessLink } from '@/lib/platform/admin-data';
import { adminErrorResponse, publicOrigin } from '@/lib/platform/admin-route';

type Params = { params: Promise<{ id: string }> };

/** New one-time link for the client's owner to set a password and sign in. */
export async function POST(request: Request, { params }: Params) {
  try {
    await requirePlatformAdmin();
    const { id } = await params;
    const url = await ownerAccessLink(id, publicOrigin(request));
    return NextResponse.json({ url });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
