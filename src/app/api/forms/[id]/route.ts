import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { FORM_COLUMNS, publishForm, readFormInput, removeFlowOnMeta } from '@/lib/forms/manage';
import { formErrorResponse, loadForm, notFound } from '@/lib/forms/route-helpers';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

/**
 * PATCH /api/forms/:id  (owner/admin)
 * Save changes. A published form is sent to Meta and published again,
 * so customers get the new version.
 */
export async function PATCH(request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const form = await loadForm(accountId, id);
    if (!form) return notFound();
    const input = readFormInput(await request.json().catch(() => null));
    const { error } = await supabaseAdmin()
      .from('whatsapp_forms')
      .update(input)
      .eq('id', form.id)
      .eq('account_id', accountId);
    if (error) throw error;
    if (form.status === 'published') {
      await publishForm({ ...form, ...input });
    }
    const { data } = await supabaseAdmin().from('whatsapp_forms').select(FORM_COLUMNS).eq('id', form.id).single();
    return NextResponse.json({ form: data });
  } catch (err) {
    return formErrorResponse(err);
  }
}

/**
 * DELETE /api/forms/:id  (owner/admin)
 * Removes the form and its responses. On Meta a draft flow is deleted
 * and a published one deprecated, so old messages show it as closed.
 */
export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin');
    const { id } = await context.params;
    const form = await loadForm(accountId, id);
    if (!form) return notFound();
    await removeFlowOnMeta(form);
    const { error } = await supabaseAdmin()
      .from('whatsapp_forms')
      .delete()
      .eq('id', form.id)
      .eq('account_id', accountId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return formErrorResponse(err);
  }
}
