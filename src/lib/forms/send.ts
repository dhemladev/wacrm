// ============================================================
// Sending a WhatsApp Form (Telesure R4 M1). Server only.
//
// Used by the inbox ("Send form") and the automation `send_form` step.
// A form goes out as an interactive flow message, so it needs an open
// 24-hour window; outside it, send a template with a Form button.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { decrypt } from '@/lib/whatsapp/encryption';
import { loadSendConfig } from '@/lib/whatsapp/numbers';
import { sendFlowMessage } from '@/lib/whatsapp/meta-api';
import {
  persistBotMessage,
  resolveEngineRecipient,
  sendWithPhoneVariants,
} from '@/lib/whatsapp/engine-send';
import { makeFlowToken } from './form-schema';

export class FormSendError extends Error {}

export interface SendFormArgs {
  accountId: string;
  conversationId: string;
  contactId: string;
  formId: string;
  bodyText?: string;
  cta?: string;
  /** Inbox sends are recorded as the agent; automation sends as the bot. */
  senderUserId?: string | null;
}

export async function sendForm(args: SendFormArgs): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin();
  const { data: form } = await db
    .from('whatsapp_forms')
    .select('id, name, status, meta_flow_id')
    .eq('id', args.formId)
    .eq('account_id', args.accountId)
    .maybeSingle();
  if (!form) throw new FormSendError('That form was not found.');
  if (form.status !== 'published' || !form.meta_flow_id) {
    throw new FormSendError(`"${form.name}" is not published yet. Publish it on the Forms page first.`);
  }

  const recipient = await resolveEngineRecipient(db, args);
  // Telesure R5: send from the number this chat belongs to.
  const config = await loadSendConfig(db, args.accountId, { conversationId: args.conversationId }, 'phone_number_id, access_token');
  if (!config?.phone_number_id || !config.access_token) {
    throw new FormSendError('WhatsApp is not connected for this account.');
  }
  const accessToken = decrypt(config.access_token);

  const bodyText = (args.bodyText?.trim() || `Please fill in: ${form.name}`).slice(0, 1024);
  const cta = (args.cta?.trim() || 'Open form').slice(0, 30);
  const token = makeFlowToken(form.id);

  const waMessageId = await sendWithPhoneVariants(db, recipient, async (phone) => {
    const r = await sendFlowMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to: phone,
      flowId: form.meta_flow_id!,
      flowToken: token,
      bodyText,
      cta,
    });
    return r.messageId;
  });

  const text = `${bodyText}\n[📋 ${form.name}: ${cta}]`;
  await persistBotMessage(db, {
    accountId: args.accountId,
    conversationId: args.conversationId,
    row: {
      ...(args.senderUserId ? { sender_type: 'agent', sender_id: args.senderUserId } : {}),
      content_type: 'interactive',
      content_text: text,
      message_id: waMessageId,
      status: 'sent',
    },
    lastMessageText: `📋 ${form.name}`,
  });
  return { whatsapp_message_id: waMessageId };
}
