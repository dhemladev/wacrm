import { requireRole } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { coerceFields } from '@/lib/forms/form-schema';
import { responsesCsv } from '@/lib/forms/manage';
import { formErrorResponse, loadForm, notFound } from '@/lib/forms/route-helpers';

export const dynamic = 'force-dynamic';

/** GET /api/forms/:id/responses  (any member): all responses as CSV. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('viewer');
    const { id } = await context.params;
    const form = await loadForm(accountId, id);
    if (!form) return notFound();
    const { data, error } = await supabaseAdmin()
      .from('form_responses')
      .select('created_at, answers, contact:contacts(name, phone)')
      .eq('form_id', form.id)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(10000);
    if (error) throw error;
    const csv = responsesCsv(
      coerceFields(form.fields).map((f) => ({ id: f.id, label: f.label })),
      (data ?? []) as unknown as Parameters<typeof responsesCsv>[1],
    );
    const safeName = form.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'form';
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${safeName}-responses.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return formErrorResponse(err);
  }
}
