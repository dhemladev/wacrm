// ============================================================
// A customer submitted a WhatsApp Form (Telesure R4 M1). Server only.
//
// Called from the WhatsApp webhook AFTER the inbound message row was
// inserted (that insert is the idempotency boundary), so this runs once
// per real submission. The unique (form_id, message_id) index is a
// second guard.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client';
import {
  coerceFields,
  formVars,
  parseNfmReply,
  readAnswers,
  replySummary,
  type FormAnswer,
  type FormField,
} from './form-schema';

export interface FormReplyResult {
  formId: string;
  formName: string;
  answers: Record<string, FormAnswer>;
  vars: Record<string, string>;
  summary: string;
}

export interface HandleFormReplyArgs {
  accountId: string;
  contactId: string;
  conversationId: string;
  /** Meta's id of the inbound message. */
  messageId: string;
  /** `interactive.nfm_reply.response_json` (a JSON string). */
  responseJson: unknown;
}

export async function handleFormReply(args: HandleFormReplyArgs): Promise<FormReplyResult | null> {
  const parsed = parseNfmReply(args.responseJson);
  if (!parsed?.formId) return null;
  const db = supabaseAdmin();

  const { data: form } = await db
    .from('whatsapp_forms')
    .select('id, name, fields')
    .eq('id', parsed.formId)
    .eq('account_id', args.accountId)
    .maybeSingle();
  if (!form) return null;

  const fields = coerceFields(form.fields);
  const answers = readAnswers(fields, parsed.raw);
  const summary = replySummary(form.name, fields, answers);

  const { error: insertError } = await db.from('form_responses').upsert(
    {
      account_id: args.accountId,
      form_id: form.id,
      contact_id: args.contactId,
      conversation_id: args.conversationId,
      message_id: args.messageId,
      answers,
    },
    { onConflict: 'form_id,message_id', ignoreDuplicates: true },
  );
  if (insertError) console.error('[forms] response insert failed:', insertError.message);

  await saveToContact(args.accountId, args.contactId, fields, answers);

  // Show what was answered instead of Meta's fixed "Sent".
  await db
    .from('messages')
    .update({ content_text: summary })
    .eq('conversation_id', args.conversationId)
    .eq('message_id', args.messageId);
  await db
    .from('conversations')
    .update({ last_message_text: `📋 ${form.name}` })
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId);

  return {
    formId: form.id,
    formName: form.name,
    answers,
    vars: formVars({ name: form.name, fields }, answers),
    summary,
  };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function saveToContact(
  accountId: string,
  contactId: string,
  fields: FormField[],
  answers: Record<string, FormAnswer>,
): Promise<void> {
  const db = supabaseAdmin();
  const patch: Record<string, string> = {};
  const custom: { id: string; value: string }[] = [];
  for (const f of fields) {
    const a = answers[f.id];
    if (!f.saveTo || a === undefined) continue;
    const value = Array.isArray(a) ? a.join(', ') : String(a);
    if (!value.trim()) continue;
    if (f.saveTo === 'name') patch.name = value.trim().slice(0, 200);
    else if (f.saveTo === 'email' && EMAIL.test(value.trim())) patch.email = value.trim().slice(0, 320);
    else if (f.saveTo.startsWith('custom:')) custom.push({ id: f.saveTo.slice(7), value: value.slice(0, 2000) });
  }
  if (Object.keys(patch).length > 0) {
    await db.from('contacts').update(patch).eq('id', contactId).eq('account_id', accountId);
  }
  if (custom.length > 0) {
    // Only this account's custom fields (the ids came from the form JSON).
    const { data: owned } = await db
      .from('custom_fields')
      .select('id')
      .eq('account_id', accountId)
      .in('id', custom.map((c) => c.id));
    const ok = new Set((owned ?? []).map((r: { id: string }) => r.id));
    for (const c of custom) {
      if (!ok.has(c.id)) continue;
      await db
        .from('contact_custom_values')
        .upsert(
          { contact_id: contactId, custom_field_id: c.id, value: c.value },
          { onConflict: 'contact_id,custom_field_id' },
        );
    }
  }
}
