import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { toErrorResponse } from '@/lib/auth/account';
import { FormInputError, FORM_COLUMNS, type FormRow } from './manage';
import { FormSendError } from './send';

/** The account's form, or null (service role, scoped by account). */
export async function loadForm(accountId: string, id: string): Promise<FormRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data } = await supabaseAdmin()
    .from('whatsapp_forms')
    .select(`${FORM_COLUMNS}, account_id`)
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle();
  return (data as FormRow | null) ?? null;
}

export function formErrorResponse(err: unknown): NextResponse {
  if (err instanceof FormInputError) {
    return NextResponse.json({ error: err.message, issues: err.issues }, { status: err.status });
  }
  if (err instanceof FormSendError) {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  const pg = err as { code?: string; message?: string };
  if (pg?.code === '23505') {
    return NextResponse.json({ error: 'You already have a form with this name.' }, { status: 409 });
  }
  if (pg?.message && /not included in your plan|plan/i.test(pg.message) && pg.code === 'P0001') {
    return NextResponse.json({ error: pg.message }, { status: 403 });
  }
  return toErrorResponse(err);
}

export const notFound = () => NextResponse.json({ error: 'Form not found' }, { status: 404 });
