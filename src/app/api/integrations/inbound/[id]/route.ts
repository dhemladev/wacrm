import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/integrations/inbound/:id  (owner/admin): { is_active }. */
export async function PATCH(request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof body.is_active !== 'boolean') return NextResponse.json({ error: 'Nothing to change' }, { status: 400 });
    const { error } = await supabaseAdmin()
      .from('inbound_webhooks')
      .update({ is_active: body.is_active })
      .eq('id', id)
      .eq('account_id', accountId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** DELETE /api/integrations/inbound/:id  (owner/admin): the URL stops working at once. */
export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const { error } = await supabaseAdmin().from('inbound_webhooks').delete().eq('id', id).eq('account_id', accountId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
