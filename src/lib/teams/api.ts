// Telesure R6: shared plumbing for /api/teams routes (server-only).
import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/account';
import { accountHasFeature } from '@/lib/platform/features';

/** Admin + plan check. Returns the context, or a response to send. */
export async function teamsAdmin() {
  const ctx = await requireRole('admin');
  if (!(await accountHasFeature(ctx.accountId, 'teams'))) {
    return { ctx, denied: NextResponse.json({ error: 'Teams are not included in your plan. Ask Telesure to upgrade.' }, { status: 403 }) };
  }
  return { ctx, denied: null };
}

export function dbError(message: string | undefined): NextResponse {
  if (message && /teams_name/.test(message)) return NextResponse.json({ error: 'A team with that name already exists.' }, { status: 409 });
  if (message && /not a member of this workspace/.test(message)) return NextResponse.json({ error: 'Someone in the list is no longer in this workspace.' }, { status: 400 });
  console.error('[teams]', message);
  return NextResponse.json({ error: 'Could not save the team.' }, { status: 500 });
}
