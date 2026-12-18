// ============================================================
// Telesure R5: several WhatsApp numbers per workspace (same WABA).
//
// Every workspace has one main number (whatsapp_config.is_default).
// A chat thread belongs to the number the customer wrote to
// (conversations.whatsapp_config_id), and replies go out from that
// number. WABA-level work (templates, forms, ads dataset, Marketing
// Messages status) uses the main number's row.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

/** The workspace's main number (null when WhatsApp is not connected). */
export async function loadDefaultConfig(
  db: SupabaseClient,
  accountId: string,
  columns = '*',
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any | null> {
  const { data } = await db
    .from('whatsapp_config')
    .select(columns)
    .eq('account_id', accountId)
    .eq('is_default', true)
    .maybeSingle();
  return data ?? null;
}

/**
 * The number to send from: the given number, else the conversation's
 * number, else the main number. Always scoped to the account, so a
 * number id from another workspace never resolves.
 */
export async function loadSendConfig(
  db: SupabaseClient,
  accountId: string,
  opts: { configId?: string | null; conversationId?: string | null } = {},
  columns = '*',
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any | null> {
  let configId = opts.configId ?? null;
  if (!configId && opts.conversationId) {
    const { data: conv } = await db
      .from('conversations')
      .select('whatsapp_config_id')
      .eq('id', opts.conversationId)
      .eq('account_id', accountId)
      .maybeSingle();
    configId = (conv as { whatsapp_config_id?: string | null } | null)?.whatsapp_config_id ?? null;
  }
  if (configId) {
    const { data } = await db
      .from('whatsapp_config')
      .select(columns)
      .eq('id', configId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (data) return data;
  }
  return loadDefaultConfig(db, accountId, columns);
}

/** Short label for a number in lists: "Sales · +91 98…" style. */
export function numberLabel(n: { label?: string | null; display_phone?: string | null; phone_number_id?: string | null }): string {
  const phone = n.display_phone || n.phone_number_id || '';
  return n.label ? (phone ? `${n.label} · ${phone}` : n.label) : phone;
}

/**
 * The number a new chat should use: the requested one when it belongs
 * to the account, else the main number. Null when nothing is connected.
 */
export async function resolveNumberId(
  db: SupabaseClient,
  accountId: string,
  requested?: string | null,
): Promise<string | null> {
  const row = await loadSendConfig(db, accountId, { configId: requested ?? null }, 'id');
  return (row as { id?: string } | null)?.id ?? null;
}
