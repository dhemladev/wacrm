import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { serializeWebhookEndpoint, WEBHOOK_PUBLIC_COLUMNS } from '@/lib/webhooks/endpoints';
import { normalizeEvents } from '@/lib/webhooks/events';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/integrations/webhooks/:id  (owner/admin): { is_active?, events? }. */
export async function PATCH(request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    if (typeof body.is_active === 'boolean') {
      patch.is_active = body.is_active;
      // Turning back on after an auto-disable starts a fresh failure streak.
      if (body.is_active) patch.failure_count = 0;
    }
    if (body.events !== undefined) {
      const events = normalizeEvents(body.events);
      if (!events) return NextResponse.json({ error: 'Pick at least one event.' }, { status: 400 });
      patch.events = events;
    }
    const { data, error } = await supabaseAdmin()
      .from('webhook_endpoints')
      .update(patch)
      .eq('id', id)
      .eq('account_id', accountId)
      .select(WEBHOOK_PUBLIC_COLUMNS)
      .maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: 'Webhook not found' }, { status: 404 });
    return NextResponse.json({ webhook: serializeWebhookEndpoint(data as Record<string, unknown>) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** DELETE /api/integrations/webhooks/:id  (owner/admin). */
export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const { error } = await supabaseAdmin().from('webhook_endpoints').delete().eq('id', id).eq('account_id', accountId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
