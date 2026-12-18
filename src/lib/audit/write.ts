import type { SupabaseClient } from '@supabase/supabase-js'

/** Telesure R5: record a server-side action in the audit log (never throws). */
export async function writeAudit(
  db: SupabaseClient,
  entry: { accountId: string; actorId: string | null; action: string; targetType?: string; targetId?: string | null; summary?: string | null; details?: Record<string, unknown>; ip?: string | null },
): Promise<void> {
  const { error } = await db.rpc('write_audit', {
    p_account: entry.accountId,
    p_actor: entry.actorId,
    p_action: entry.action,
    p_target_type: entry.targetType ?? null,
    p_target_id: entry.targetId ?? null,
    p_summary: entry.summary ?? null,
    p_details: entry.details ?? {},
    p_ip: entry.ip ?? null,
  })
  if (error) console.warn('[audit] write failed:', error.message)
}
