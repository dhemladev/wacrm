// ============================================================
// Form save / publish / remove against Meta (Telesure R4 M1). Server only.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { decrypt } from '@/lib/whatsapp/encryption';
import {
  buildFlowJson,
  coerceFields,
  FORM_CATEGORIES,
  type FormCategory,
  type FormDefinition,
  type FormIssue,
  validateForm,
} from './form-schema';
import {
  createFlow,
  deleteFlow,
  deprecateFlow,
  describeValidationErrors,
  explainFlowError,
  publishFlow,
  renameFlow,
  updateFlowJson,
} from './meta-flows';

export const FORM_COLUMNS =
  'id, name, category, title, intro, submit_label, fields, meta_flow_id, status, validation_errors, last_error, published_at, created_at, updated_at';

export interface FormRow extends FormDefinition {
  id: string;
  account_id: string;
  category: FormCategory;
  meta_flow_id: string | null;
  status: 'draft' | 'published' | 'deprecated';
}

export class FormInputError extends Error {
  constructor(
    message: string,
    readonly issues: FormIssue[] = [],
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Read the builder's JSON body into a checked form definition. */
export function readFormInput(body: unknown): FormDefinition & { category: FormCategory } {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max * 2) : '');
  const category = (FORM_CATEGORIES as readonly string[]).includes(String(b.category))
    ? (b.category as FormCategory)
    : 'LEAD_GENERATION';
  const form = {
    name: str(b.name, 100).trim(),
    title: str(b.title, 30).trim(),
    intro: str(b.intro, 1000),
    submit_label: str(b.submit_label, 35).trim() || 'Submit',
    fields: coerceFields(b.fields),
    category,
  };
  const issues = validateForm(form);
  if (issues.length > 0) throw new FormInputError('The form has problems to fix.', issues);
  return form;
}

export async function wabaCredentials(accountId: string): Promise<{ wabaId: string; accessToken: string }> {
  const { data } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('waba_id, access_token')
    .eq('account_id', accountId)
    .eq('is_default', true)
    .maybeSingle();
  if (!data?.waba_id || !data.access_token) {
    throw new FormInputError('Connect WhatsApp in Settings first: publishing a form needs your WhatsApp Business Account.');
  }
  return { wabaId: data.waba_id, accessToken: decrypt(data.access_token) };
}

/** Meta wants flow names unique per WABA; ours are unique per account. */
export function metaFlowName(form: { id: string; name: string }): string {
  return `${form.name.slice(0, 80)} · ${form.id.slice(0, 6)}`;
}

async function recordError(formId: string, message: string, validation: string[] = []) {
  await supabaseAdmin()
    .from('whatsapp_forms')
    .update({ last_error: message, validation_errors: validation })
    .eq('id', formId);
}

/**
 * Send the form to Meta and publish it. Creates the flow on first
 * publish; afterwards uploads the new Flow JSON and publishes again
 * (Meta keeps published flows editable).
 */
export async function publishForm(form: FormRow): Promise<{ meta_flow_id: string }> {
  const { wabaId, accessToken } = await wabaCredentials(form.account_id);
  const flowJson = buildFlowJson({ ...form, fields: coerceFields(form.fields) });
  let flowId = form.meta_flow_id;
  try {
    let errors;
    if (!flowId) {
      const created = await createFlow({
        wabaId,
        accessToken,
        name: metaFlowName(form),
        category: form.category,
        flowJson,
      });
      flowId = created.id;
      errors = created.validationErrors;
      await supabaseAdmin().from('whatsapp_forms').update({ meta_flow_id: flowId }).eq('id', form.id);
    } else {
      await renameFlow({ flowId, accessToken, name: metaFlowName(form), category: form.category });
      errors = await updateFlowJson({ flowId, accessToken, flowJson });
    }
    const lines = describeValidationErrors(errors);
    if (lines.length > 0) {
      await recordError(form.id, 'Meta found problems in the form.', lines);
      throw new FormInputError(`Meta found problems in the form: ${lines.join('; ')}`);
    }
    await publishFlow({ flowId, accessToken });
  } catch (err) {
    if (err instanceof FormInputError) throw err;
    const message = explainFlowError(err);
    await recordError(form.id, message);
    throw new FormInputError(message, [], 502);
  }
  const { error } = await supabaseAdmin()
    .from('whatsapp_forms')
    .update({
      status: 'published',
      published_at: new Date().toISOString(),
      validation_errors: [],
      last_error: null,
    })
    .eq('id', form.id);
  if (error) throw new FormInputError(error.message, [], /plan/i.test(error.message) ? 403 : 500);
  return { meta_flow_id: flowId };
}

/** Best-effort removal on Meta: drafts are deleted, published flows deprecated. */
export async function removeFlowOnMeta(form: FormRow): Promise<void> {
  if (!form.meta_flow_id) return;
  try {
    const { accessToken } = await wabaCredentials(form.account_id);
    if (form.status === 'published') await deprecateFlow({ flowId: form.meta_flow_id, accessToken });
    else await deleteFlow({ flowId: form.meta_flow_id, accessToken });
  } catch (err) {
    console.warn('[forms] Meta cleanup failed:', explainFlowError(err));
  }
}

/** CSV with one column per question (Excel-friendly, UTF-8 BOM). */
export function responsesCsv(
  fields: { id: string; label: string }[],
  rows: { created_at: string; answers: Record<string, unknown>; contact?: { name?: string | null; phone?: string | null } | null }[],
): string {
  const cell = (v: unknown) => {
    const s = Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? '');
    // Neutralise spreadsheet formulas.
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = ['Submitted at', 'Contact name', 'Phone', ...fields.map((f) => f.label)].map(cell).join(',');
  const lines = rows.map((r) =>
    [r.created_at, r.contact?.name ?? '', r.contact?.phone ?? '', ...fields.map((f) => r.answers?.[f.id])]
      .map(cell)
      .join(','),
  );
  return '\uFEFF' + [header, ...lines].join('\r\n');
}
