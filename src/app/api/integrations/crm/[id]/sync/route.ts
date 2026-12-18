import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/** POST /api/integrations/crm/:id/sync  (owner/admin): queue every contact (up to 20,000). */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('admin');
    if (!(await accountHasFeature(accountId, 'crm_integrations'))) {
      return NextResponse.json({ error: 'CRM sync is not included in your plan.' }, { status: 403 });
    }
    const limit = checkRateLimit(`crm-sync:${accountId}`, RATE_LIMITS.storeConnect);
    if (!limit.success) return rateLimitResponse(limit);
    const { id } = await context.params;
    const db = supabaseAdmin();
    const { data: conn } = await db.from('crm_connections').select('id').eq('id', id).eq('account_id', accountId).maybeSingle();
    if (!conn) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const { data, error } = await db.rpc('queue_crm_full_sync', { p_connection: id });
    if (error) throw error;
    return NextResponse.json({ queued: typeof data === 'number' ? data : 0 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
