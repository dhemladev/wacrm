import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { sendTestDelivery } from '@/lib/webhooks/deliver';

export const dynamic = 'force-dynamic';

/** POST /api/integrations/webhooks/:id/test  (owner/admin): one signed test delivery. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('admin');
    const limit = checkRateLimit(`webhook-test:${accountId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);
    const { id } = await context.params;
    const ok = await sendTestDelivery(supabaseAdmin(), accountId, id);
    return NextResponse.json({ ok });
  } catch (err) {
    return toErrorResponse(err);
  }
}
