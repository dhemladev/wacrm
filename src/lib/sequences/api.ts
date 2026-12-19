// Telesure R7: shared plumbing for /api/sequences routes (server-only).
import { NextResponse } from 'next/server';
import { getCurrentAccount, requirePermission, type AccountContext } from '@/lib/auth/account';
import { accountHasFeature } from '@/lib/platform/features';
import { SequenceError } from './run';

const NOT_IN_PLAN = 'Drip sequences are not included in your plan. Ask Telesure to upgrade to Growth or Enterprise.';

/** Anyone in the workspace can look (RLS also applies). */
export async function sequencesViewer(): Promise<{ ctx: AccountContext; denied: NextResponse | null }> {
  const ctx = await getCurrentAccount();
  if (!(await accountHasFeature(ctx.accountId, 'sequences'))) return { ctx, denied: NextResponse.json({ error: NOT_IN_PLAN }, { status: 403 }) };
  return { ctx, denied: null };
}

/** Changing sequences needs admin or the "manage automations" switch. */
export async function sequencesEditor(): Promise<{ ctx: AccountContext; denied: NextResponse | null }> {
  const ctx = await requirePermission('automations_manage');
  if (!(await accountHasFeature(ctx.accountId, 'sequences'))) return { ctx, denied: NextResponse.json({ error: NOT_IN_PLAN }, { status: 403 }) };
  return { ctx, denied: null };
}

export function sequenceErrorResponse(err: unknown): NextResponse | null {
  if (err instanceof SequenceError) return NextResponse.json({ error: err.message }, { status: err.status });
  return null;
}

export function sequenceDbError(message: string | undefined): NextResponse {
  if (message && /sequences_account_name/.test(message)) return NextResponse.json({ error: 'A sequence with that name already exists.' }, { status: 409 });
  console.error('[sequences]', message);
  return NextResponse.json({ error: 'Could not save the sequence.' }, { status: 500 });
}
