// Telesure R7: hide customer numbers from agents (migration 927).
// maskPhone matches public.mask_phone() in SQL: first 4 and last 3
// digits stay, the rest become dots (+9198•••••321).
import type { SupabaseClient } from '@supabase/supabase-js';

export function maskPhone(phone: string | null | undefined): string | null {
  if (phone == null) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 0) return phone;
  if (digits.length < 8) return '•••' + digits.slice(-2);
  const plus = phone.trim().startsWith('+') ? '+' : '';
  return plus + digits.slice(0, 4) + '•'.repeat(digits.length - 7) + digits.slice(-3);
}

/** Whether the signed-in user may see full numbers in this workspace. Fails closed. */
export async function viewerCanSeePhones(userDb: SupabaseClient, accountId: string): Promise<boolean> {
  const { data, error } = await userDb.rpc('can_view_phone', { p_account: accountId });
  if (error) {
    console.warn('[phone-mask] can_view_phone failed:', error.message);
    return false;
  }
  return data === true;
}
