// Telesure R6: admin + plan check for knowledge source routes (server-only).
import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/account';
import { accountHasFeature } from '@/lib/platform/features';

export async function sourcesAdmin() {
  const ctx = await requireRole('admin');
  if (!(await accountHasFeature(ctx.accountId, 'ai'))) {
    return { ctx, denied: NextResponse.json({ error: 'The AI agent is not included in your plan.' }, { status: 403 }) };
  }
  return { ctx, denied: null };
}
