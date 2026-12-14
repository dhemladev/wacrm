import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { addStaff, removeStaff } from '@/lib/platform/admin-data';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { parseEmail } from '@/lib/platform/admin-validation';

/** Give an existing WACRM user access to /admin. */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdmin();
    const email = parseEmail((await readJson(request)).email);
    if (!email.ok) return NextResponse.json({ error: email.error }, { status: 400 });
    await addStaff(email.value, admin.userId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

/** Remove a staff member's /admin access. */
export async function DELETE(request: Request) {
  try {
    const admin = await requirePlatformAdmin();
    const userId = (await readJson(request)).user_id;
    if (typeof userId !== 'string' || !userId) {
      return NextResponse.json({ error: 'user_id required' }, { status: 400 });
    }
    await removeStaff(userId, admin.userId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return adminErrorResponse(err);
  }
}
