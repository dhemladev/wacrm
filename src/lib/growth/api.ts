// Telesure R7: shared plumbing for /api/growth routes (server-only).
import { NextResponse } from 'next/server';
import { getCurrentAccount, requirePermission, type AccountContext } from '@/lib/auth/account';
import { accountHasFeature } from '@/lib/platform/features';

const NOT_IN_PLAN = 'WhatsApp links are not included in your plan. Ask Telesure to upgrade.';
export const WIDGET_NOT_IN_PLAN = 'The website chat widget is not included in your plan. Ask Telesure to upgrade to Growth or Enterprise.';

export async function growthViewer(): Promise<{ ctx: AccountContext; denied: NextResponse | null }> {
  const ctx = await getCurrentAccount();
  if (!(await accountHasFeature(ctx.accountId, 'growth_tools'))) return { ctx, denied: NextResponse.json({ error: NOT_IN_PLAN }, { status: 403 }) };
  return { ctx, denied: null };
}

/** Creating and changing links needs admin or the "send broadcasts" switch (marketing work). */
export async function growthEditor(): Promise<{ ctx: AccountContext; denied: NextResponse | null }> {
  const ctx = await requirePermission('broadcasts_send');
  if (!(await accountHasFeature(ctx.accountId, 'growth_tools'))) return { ctx, denied: NextResponse.json({ error: NOT_IN_PLAN }, { status: 403 }) };
  return { ctx, denied: null };
}

/** The number, tag and so on must belong to this workspace. */
export async function checkLinkRefs(
  ctx: AccountContext,
  db: { from: (t: string) => any }, // eslint-disable-line @typescript-eslint/no-explicit-any
  v: { whatsapp_config_id: string | null; tag_id: string | null },
): Promise<string | null> {
  if (v.whatsapp_config_id) {
    const { data } = await db.from('whatsapp_config').select('id').eq('id', v.whatsapp_config_id).eq('account_id', ctx.accountId).maybeSingle();
    if (!data) return 'That WhatsApp number is not in this workspace.';
  }
  if (v.tag_id) {
    const { data } = await db.from('tags').select('id').eq('id', v.tag_id).eq('account_id', ctx.accountId).maybeSingle();
    if (!data) return 'That tag is not in this workspace.';
  }
  return null;
}
