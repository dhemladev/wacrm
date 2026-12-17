/**
 * Server side of click tracking (R2 M2): mint a short-link code per
 * tracked button for each template send, then record the WhatsApp
 * message id once Meta accepts the send. Imported lazily from
 * meta-api.ts so the browser bundle never pulls in the service client.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import type { MessageTemplate } from '@/types';
import { generateLinkCode, trackedButtons } from './short-links';

const MAX_ATTEMPTS = 4;

export interface CreatedLinks {
  /** Button index → code, ready for `buttonParams`. */
  codes: Record<number, string>;
  ids: string[];
}

/**
 * Create one tracked link per tracked button of `template` that the
 * caller hasn't already given a value. Returns no codes when the
 * template tracks nothing.
 */
export async function createTrackedLinks(
  args: {
    accountId: string;
    template: Pick<MessageTemplate, 'name' | 'buttons' | 'link_destinations'>;
    phone: string;
    skipIndexes?: readonly number[];
  },
  db: SupabaseClient = supabaseAdmin(),
  makeCode: () => string = generateLinkCode,
): Promise<CreatedLinks> {
  const wanted = trackedButtons(args.template).filter(
    (b) => !args.skipIndexes?.includes(b.index),
  );
  const result: CreatedLinks = { codes: {}, ids: [] };
  if (wanted.length === 0) return result;

  for (let attempt = 1; ; attempt++) {
    const rows = wanted.map((b) => ({
      code: makeCode(),
      account_id: args.accountId,
      template_name: args.template.name,
      button_index: b.index,
      destination: b.destination,
      phone: args.phone.replace(/\D/g, ''),
    }));
    const { data, error } = await db.from('tracked_links').insert(rows).select('id, code, button_index');
    if (!error) {
      for (const row of data ?? []) {
        result.codes[row.button_index as number] = row.code as string;
        result.ids.push(row.id as string);
      }
      return result;
    }
    // A code collision (unique violation) is astronomically rare; mint
    // fresh codes and retry. Anything else is a real failure.
    if (error.code !== '23505' || attempt >= MAX_ATTEMPTS) {
      throw new Error(`Could not create tracked links: ${error.message}`);
    }
  }
}

/** Remember which WhatsApp message carried these links (best effort). */
export async function attachMessageId(
  ids: readonly string[],
  messageId: string,
  db: SupabaseClient = supabaseAdmin(),
): Promise<void> {
  if (ids.length === 0 || !messageId) return;
  const { error } = await db
    .from('tracked_links')
    .update({ whatsapp_message_id: messageId })
    .in('id', [...ids]);
  if (error) console.error('[tracked-links] attach message id failed:', error.message);
}
