import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/integrations/crm/:id  (owner/admin): { zoho_module }. */
export async function PATCH(request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.zoho_module !== 'Leads' && body.zoho_module !== 'Contacts') {
      return NextResponse.json({ error: 'Nothing to change' }, { status: 400 });
    }
    const db = supabaseAdmin();
    const { data: conn } = await db
      .from('crm_connections')
      .select('settings, provider')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!conn || conn.provider !== 'zoho') return NextResponse.json({ error: 'Not found' }, { status: 404 });
    await db.from('crm_connections').update({ settings: { ...(conn.settings ?? {}), zoho_module: body.zoho_module } }).eq('id', id);
    // Records live in a different module now: link again.
    await db.from('crm_links').delete().eq('connection_id', id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** DELETE /api/integrations/crm/:id  (owner/admin): disconnect; keys, links and the queue are removed. */
export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const { error } = await supabaseAdmin().from('crm_connections').delete().eq('id', id).eq('account_id', accountId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
