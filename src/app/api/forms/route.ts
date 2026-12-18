import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { FORM_COLUMNS, readFormInput } from '@/lib/forms/manage';
import { formErrorResponse } from '@/lib/forms/route-helpers';

export const dynamic = 'force-dynamic';

const PLAN_ERROR = 'WhatsApp Forms are not included in your plan. Contact Telesure to upgrade.';

/**
 * POST /api/forms  (owner/admin)
 * Save a new form as a draft. Publishing to Meta is a separate step.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    if (!(await accountHasFeature(accountId, 'whatsapp_forms'))) {
      return NextResponse.json({ error: PLAN_ERROR }, { status: 403 });
    }
    const input = readFormInput(await request.json().catch(() => null));
    const { data, error } = await supabaseAdmin()
      .from('whatsapp_forms')
      .insert({ ...input, account_id: accountId, created_by: userId })
      .select(FORM_COLUMNS)
      .single();
    if (error) throw error;
    return NextResponse.json({ form: data });
  } catch (err) {
    return formErrorResponse(err);
  }
}
