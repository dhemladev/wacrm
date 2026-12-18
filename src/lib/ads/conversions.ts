// ============================================================
// Meta Conversions API for Click-to-WhatsApp ads (Telesure R4 M2).
//
// Database triggers queue `conversion_events` (lead from an ad, deal in
// a chosen stage, deal won, store order). The 5-minute cron sends them:
//   POST /{DATASET_ID}/events  with action_source "business_messaging",
//   messaging_channel "whatsapp", user_data {whatsapp_business_account_id,
//   ctwa_clid}. The dataset comes from POST /{WABA_ID}/dataset.
// Needs the whatsapp_business_manage_events permission on the token.
// ============================================================

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { decrypt } from '@/lib/whatsapp/encryption';
import { metaApiBase } from '@/lib/whatsapp/meta-version';

export const MAX_ATTEMPTS = 5;
/** Meta refuses events older than 7 days. */
export const MAX_EVENT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PARTNER_AGENT = 'telesure_wacrm';

export interface QueuedEvent {
  id: string;
  account_id: string;
  event_name: 'LeadSubmitted' | 'QualifiedLead' | 'Purchase';
  event_id: string;
  ctwa_clid: string;
  value: number | string | null;
  currency: string | null;
  attempts: number;
  created_at: string;
}

/** The request body for one account's batch. */
export function buildCapiPayload(events: QueuedEvent[], wabaId: string): Record<string, unknown> {
  return {
    data: events.map((e) => {
      const item: Record<string, unknown> = {
        event_name: e.event_name,
        event_time: Math.floor(new Date(e.created_at).getTime() / 1000),
        event_id: e.event_id,
        action_source: 'business_messaging',
        messaging_channel: 'whatsapp',
        user_data: { whatsapp_business_account_id: wabaId, ctwa_clid: e.ctwa_clid },
      };
      const value = e.value === null || e.value === undefined ? null : Number(e.value);
      if (e.event_name === 'Purchase') {
        item.custom_data = { currency: e.currency || 'INR', value: Number.isFinite(value) ? value : 0 };
      } else if (value !== null && Number.isFinite(value)) {
        item.custom_data = { currency: e.currency || 'INR', value };
      }
      return item;
    }),
    partner_agent: PARTNER_AGENT,
  };
}

/** 5, 10, 20, 40 minutes between tries. */
export function retryDelayMs(attempts: number): number {
  return 5 * 60_000 * 2 ** Math.max(0, attempts - 1);
}

export function tooOld(e: Pick<QueuedEvent, 'created_at'>, now = new Date()): boolean {
  return now.getTime() - new Date(e.created_at).getTime() > MAX_EVENT_AGE_MS;
}

interface GraphError {
  error?: { message?: string; code?: number; error_user_msg?: string; error_data?: { details?: string } };
}

/** Plain-words reason for a refused Conversions API call. */
export function explainCapiError(body: GraphError, status: number): string {
  const e = body.error ?? {};
  const text = [e.error_user_msg, e.error_data?.details, e.message].filter(Boolean).join(' ') || `HTTP ${status}`;
  if (e.code === 10 || e.code === 200 || /permission/i.test(text)) {
    return `Meta refused: the WhatsApp access token needs the whatsapp_business_manage_events permission. ${text}`;
  }
  if (e.code === 190) return `Meta refused: the WhatsApp access token has expired or was revoked. ${text}`;
  return `Meta refused: ${text}`;
}

async function accountCredentials(accountId: string): Promise<{ wabaId: string; accessToken: string } | null> {
  const { data } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('waba_id, access_token')
    .eq('account_id', accountId)
    .eq('is_default', true)
    .maybeSingle();
  if (!data?.waba_id || !data.access_token) return null;
  return { wabaId: data.waba_id, accessToken: decrypt(data.access_token) };
}

/** Get (or create) the account's Meta dataset for WhatsApp events. */
export async function ensureDataset(accountId: string): Promise<string> {
  const creds = await accountCredentials(accountId);
  if (!creds) throw new Error('Connect WhatsApp in Settings first.');
  const res = await fetch(`${metaApiBase()}/${creds.wabaId}/dataset`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${creds.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataset_name: 'WACRM WhatsApp conversions' }),
  });
  const body = (await res.json().catch(() => ({}))) as GraphError & { id?: string };
  if (!res.ok || !body.id) throw new Error(explainCapiError(body, res.status));
  return String(body.id);
}

/** Cron: send due events, one batch per account. Never throws. */
export async function sendPendingConversions(now = new Date()): Promise<{ sent: number; failed: number; skipped: number }> {
  const db = supabaseAdmin();
  const tally = { sent: 0, failed: 0, skipped: 0 };
  const { data: due, error } = await db
    .from('conversion_events')
    .select('id, account_id, event_name, event_id, ctwa_clid, value, currency, attempts, created_at')
    .eq('status', 'pending')
    .lte('next_attempt_at', now.toISOString())
    .order('created_at', { ascending: true })
    .limit(500);
  if (error || !due?.length) return tally;

  const byAccount = new Map<string, QueuedEvent[]>();
  for (const e of due as QueuedEvent[]) {
    const list = byAccount.get(e.account_id) ?? [];
    list.push(e);
    byAccount.set(e.account_id, list);
  }

  for (const [accountId, all] of byAccount) {
    const skip = async (ids: string[], reason: string) => {
      if (ids.length === 0) return;
      await db.from('conversion_events').update({ status: 'skipped', last_error: reason }).in('id', ids);
      tally.skipped += ids.length;
    };
    const old = all.filter((e) => tooOld(e, now));
    await skip(old.map((e) => e.id), 'Older than 7 days: Meta no longer accepts it.');
    const events = all.filter((e) => !tooOld(e, now));
    if (events.length === 0) continue;

    const { data: settings } = await db.rpc('ad_conversion_settings_for', { p_account: accountId });
    const s = (Array.isArray(settings) ? settings[0] : settings) as { account_id?: string; dataset_id?: string } | null;
    if (!s?.account_id || !s.dataset_id) {
      await skip(events.map((e) => e.id), 'Conversion tracking is off.');
      continue;
    }
    const creds = await accountCredentials(accountId);
    if (!creds) {
      await skip(events.map((e) => e.id), 'WhatsApp is not connected.');
      continue;
    }

    let ok = false;
    let reason = '';
    try {
      const res = await fetch(`${metaApiBase()}/${s.dataset_id}/events`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${creds.accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(buildCapiPayload(events, creds.wabaId)),
      });
      const body = (await res.json().catch(() => ({}))) as GraphError;
      ok = res.ok && !body.error;
      if (!ok) reason = explainCapiError(body, res.status);
    } catch (err) {
      reason = err instanceof Error ? err.message : 'Network error';
    }

    const ids = events.map((e) => e.id);
    if (ok) {
      await db.from('conversion_events').update({ status: 'sent', sent_at: now.toISOString(), last_error: null }).in('id', ids);
      await db.from('ad_conversion_settings').update({ last_sent_at: now.toISOString(), last_error: null }).eq('account_id', accountId);
      tally.sent += ids.length;
      continue;
    }
    for (const e of events) {
      const attempts = e.attempts + 1;
      const done = attempts >= MAX_ATTEMPTS;
      await db
        .from('conversion_events')
        .update({
          attempts,
          status: done ? 'failed' : 'pending',
          next_attempt_at: new Date(now.getTime() + retryDelayMs(attempts)).toISOString(),
          last_error: reason.slice(0, 1000),
        })
        .eq('id', e.id);
      if (done) tally.failed += 1;
    }
    await db.from('ad_conversion_settings').update({ last_error: reason.slice(0, 1000) }).eq('account_id', accountId);
  }
  return tally;
}
