// ============================================================
// Telesure R4 M3: deliver queued webhook events (migration 911).
//
// Database triggers queue events for changes made straight from the
// browser (contacts, tags, deals) — only when an active endpoint
// subscribes. The 5-minute cron claims a batch atomically and sends
// each through the normal signed, SSRF-guarded delivery.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { dispatchWebhookEvent } from './deliver';
import { isWebhookEvent } from './events';

export async function drainWebhookOutbox(limit = 500): Promise<number> {
  const db = supabaseAdmin();
  const { data, error } = await db.rpc('claim_webhook_outbox', { p_limit: limit });
  if (error || !Array.isArray(data)) return 0;
  let sent = 0;
  for (const row of data as { account_id: string; event: string; data: unknown }[]) {
    if (!isWebhookEvent(row.event)) continue;
    await dispatchWebhookEvent(db, row.account_id, row.event, row.data);
    sent += 1;
  }
  return sent;
}
