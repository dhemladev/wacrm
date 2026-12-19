import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt } from './encryption';
import { verifyPhoneNumber } from './meta-api';

/**
 * Numbers connected by pasting credentials (before this was saved)
 * have no display_phone. Links, QR codes and number pickers need it,
 * so fetch it from Meta once and store it. Returns null if Meta can't
 * be reached; callers keep their own fallback.
 */
export async function ensureDisplayPhone(
  db: SupabaseClient,
  row: { id: string; phone_number_id: string | null; access_token: string | null; display_phone: string | null },
  deps: { verify?: typeof verifyPhoneNumber } = {},
): Promise<string | null> {
  if (row.display_phone) return row.display_phone;
  if (!row.phone_number_id || !row.access_token) return null;
  try {
    const info = await (deps.verify ?? verifyPhoneNumber)({ phoneNumberId: row.phone_number_id, accessToken: decrypt(row.access_token) });
    const phone = info.display_phone_number?.slice(0, 32) || null;
    if (phone) await db.from('whatsapp_config').update({ display_phone: phone }).eq('id', row.id).is('display_phone', null);
    return phone;
  } catch (err) {
    console.warn('[whatsapp] display phone lookup failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
