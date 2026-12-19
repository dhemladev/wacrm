// ============================================================
// Telesure R7: Coexistence — the client keeps the WhatsApp Business app
// on their phone while the same number is connected here (Meta's
// "onboarding WhatsApp Business app users"). Built switched off: needs
// Tech Provider approval, EMBEDDED_SIGNUP_ENABLED, COEXISTENCE_ENABLED
// and the plan feature `coexistence`.
//
// Flow (Meta docs, checked 2026-12):
//   Embedded Signup with featureType whatsapp_business_app_onboarding →
//   exchange code, subscribe the app, NO /register (number already
//   registered) → within 24 hours POST /<phone_number_id>/smb_app_data
//   with sync_type smb_app_state_sync (contacts) and history (past
//   chats, up to 180 days; the business may decline). Both only once.
// Webhook fields: smb_message_echoes (sent from the phone app),
//   history (past chats, chunked by phase with progress 0–100; error
//   2593109 = declined) and smb_app_state_sync (contact add/remove).
// Those webhooks are captured to coexistence_events and processed by
// the cron, so a huge history chunk never times out the webhook.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { metaApiBase } from './meta-version';
import { resolveConversationByPhone } from './resolve-conversation';

export const COEXISTENCE_FIELDS = ['smb_message_echoes', 'history', 'smb_app_state_sync'] as const;
export type CoexistenceField = (typeof COEXISTENCE_FIELDS)[number];
export const HISTORY_DECLINED_CODE = 2593109;

export function isCoexistenceField(field: unknown): field is CoexistenceField {
  return typeof field === 'string' && (COEXISTENCE_FIELDS as readonly string[]).includes(field);
}

// ---------- sync requests ----------
export async function requestSmbSync(
  args: { phoneNumberId: string; accessToken: string; syncType: 'smb_app_state_sync' | 'history' },
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const res = await fetcher(`${metaApiBase()}/${args.phoneNumberId}/smb_app_data`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${args.accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: args.syncType }),
  });
  const body = (await res.json().catch(() => ({}))) as { request_id?: string; error?: { message?: string } };
  if (!res.ok) throw new Error(body.error?.message || `Meta refused the ${args.syncType} sync (${res.status}).`);
  return body.request_id ?? '';
}

/** Start both one-time syncs; errors are recorded, never thrown. */
export async function startCoexistenceSync(
  args: { phoneNumberId: string; accessToken: string },
  fetcher: typeof fetch = fetch,
): Promise<{ contactsRequestId: string | null; historyRequestId: string | null; error: string | null }> {
  const errors: string[] = [];
  let contactsRequestId: string | null = null;
  let historyRequestId: string | null = null;
  try {
    contactsRequestId = await requestSmbSync({ ...args, syncType: 'smb_app_state_sync' }, fetcher);
  } catch (err) {
    errors.push(`Contacts: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    historyRequestId = await requestSmbSync({ ...args, syncType: 'history' }, fetcher);
  } catch (err) {
    errors.push(`History: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { contactsRequestId, historyRequestId, error: errors.length ? errors.join(' ').slice(0, 500) : null };
}

// ---------- parsing ----------
export interface CoexMessage {
  id: string;
  /** Customer's number (digits) or null when Meta withholds it. */
  customer: string | null;
  customerUserId: string | null;
  fromBusiness: boolean;
  timestamp: string | null;
  contentType: 'text' | 'image' | 'document' | 'audio' | 'video' | 'location';
  text: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
}

const MEDIA_LABEL: Record<string, string> = {
  image: '[Photo]',
  video: '[Video]',
  audio: '[Voice message]',
  document: '[Document]',
  sticker: '[Sticker]',
  location: '[Location]',
  contacts: '[Contact card]',
  media_placeholder: '[Media]',
};

function toIso(ts: unknown): string | null {
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

function readContent(m: Record<string, unknown>): { contentType: CoexMessage['contentType']; text: string } {
  const type = String(m.type ?? 'text');
  const obj = (m[type] ?? {}) as Record<string, unknown>;
  if (type === 'text') return { contentType: 'text', text: String(obj.body ?? '') };
  const caption = typeof obj.caption === 'string' && obj.caption ? ` ${obj.caption}` : '';
  const label = MEDIA_LABEL[type] ?? `[${type}]`;
  // Media files are not downloaded for synced messages; the label keeps the thread readable.
  return { contentType: 'text', text: `${label}${caption}`.slice(0, 4096) };
}

function mapStatus(s: unknown): CoexMessage['status'] {
  if (s === 'read' || s === 'played') return 'read';
  if (s === 'delivered') return 'delivered';
  if (s === 'error') return 'failed';
  return 'sent';
}

const digits = (v: unknown) => (typeof v === 'string' && v.replace(/\D/g, '').length >= 6 ? v.replace(/\D/g, '') : null);

/** smb_message_echoes: messages the business sent from the phone app. */
export function parseEchoes(value: unknown): CoexMessage[] {
  const v = (value ?? {}) as { message_echoes?: Record<string, unknown>[] };
  return (v.message_echoes ?? [])
    .filter((m) => typeof m.id === 'string')
    .map((m) => ({
      id: m.id as string,
      customer: digits(m.to),
      customerUserId: typeof m.to_user_id === 'string' ? m.to_user_id : null,
      fromBusiness: true,
      timestamp: toIso(m.timestamp),
      ...readContent(m),
      status: 'sent' as const,
    }));
}

export interface HistoryChunk {
  declined: boolean;
  errorMessage: string | null;
  progress: number | null;
  threads: { customer: string | null; customerUserId: string | null; name: string | null; messages: CoexMessage[] }[];
}

/** history: past chats (or the "business declined" error). */
export function parseHistory(value: unknown, businessNumber: string | null): HistoryChunk {
  const v = (value ?? {}) as { history?: Record<string, unknown>[] };
  const out: HistoryChunk = { declined: false, errorMessage: null, progress: null, threads: [] };
  const biz = digits(businessNumber);
  for (const item of v.history ?? []) {
    const errors = (item.errors ?? []) as { code?: number; message?: string; title?: string }[];
    for (const e of errors) {
      if (e.code === HISTORY_DECLINED_CODE) out.declined = true;
      out.errorMessage = (e.message || e.title || 'History sync failed').slice(0, 300);
    }
    const meta = (item.metadata ?? {}) as { progress?: unknown };
    const p = Number(meta.progress);
    if (Number.isFinite(p)) out.progress = Math.max(out.progress ?? 0, Math.min(100, Math.max(0, Math.round(p))));
    for (const th of (item.threads ?? []) as Record<string, unknown>[]) {
      const ctx = (th.context ?? {}) as Record<string, unknown>;
      const customer = digits(th.id) ?? digits(ctx.wa_id);
      const customerUserId = typeof ctx.user_id === 'string' ? ctx.user_id : null;
      const messages = ((th.messages ?? []) as Record<string, unknown>[])
        .filter((m) => typeof m.id === 'string')
        .map((m) => {
          const from = digits(m.from);
          const fromBusiness = !m.from_user_id && (biz ? from === biz : from !== customer);
          const hctx = (m.history_context ?? {}) as { status?: unknown };
          return {
            id: m.id as string,
            customer,
            customerUserId,
            fromBusiness,
            timestamp: toIso(m.timestamp),
            ...readContent(m),
            status: mapStatus(hctx.status),
          };
        });
      out.threads.push({ customer, customerUserId, name: typeof ctx.username === 'string' ? ctx.username : null, messages });
    }
  }
  return out;
}

export interface StateSyncContact {
  action: 'add' | 'remove';
  phone: string | null;
  userId: string | null;
  name: string | null;
}

/** smb_app_state_sync: contacts the business added, edited or removed in the app. */
export function parseStateSync(value: unknown): StateSyncContact[] {
  const v = (value ?? {}) as { state_sync?: Record<string, unknown>[] };
  return (v.state_sync ?? [])
    .filter((s) => s.type === 'contact' && (s.action === 'add' || s.action === 'remove'))
    .map((s) => {
      const c = (s.contact ?? {}) as Record<string, unknown>;
      const name = typeof c.full_name === 'string' && c.full_name.trim() ? c.full_name.trim() : typeof c.first_name === 'string' ? c.first_name.trim() : null;
      return {
        action: s.action as 'add' | 'remove',
        phone: digits(c.phone_number),
        userId: typeof c.user_id === 'string' ? c.user_id : null,
        name: name ? name.slice(0, 200) : null,
      };
    });
}

// ---------- processing (service role) ----------
interface ConfigRow {
  id: string;
  account_id: string;
  display_phone: string | null;
}

export interface ResolveDeps {
  resolve: typeof resolveConversationByPhone;
}

async function saveMessages(
  db: SupabaseClient,
  config: ConfigRow,
  customer: string,
  name: string | null,
  messages: CoexMessage[],
  kind: 'echo' | 'history',
  deps: ResolveDeps,
): Promise<number> {
  if (messages.length === 0) return 0;
  const conv = await deps.resolve(db, config.account_id, `+${customer}`, name, config.id);
  let saved = 0;
  for (let i = 0; i < messages.length; i += 200) {
    const rows = messages.slice(i, i + 200).map((m) => ({
      conversation_id: conv.conversationId,
      sender_type: m.fromBusiness ? 'agent' : 'customer',
      content_type: m.contentType,
      content_text: m.text,
      message_id: m.id,
      status: m.fromBusiness ? m.status : 'delivered',
      created_at: m.timestamp ?? new Date().toISOString(),
      sent_from_phone: m.fromBusiness,
      imported: kind === 'history',
    }));
    const { error, count } = await db
      .from('messages')
      .upsert(rows, { onConflict: 'conversation_id,message_id', ignoreDuplicates: true, count: 'exact' });
    if (error) throw new Error(`saving synced messages failed: ${error.message}`);
    saved += count ?? 0;
  }
  // Show the newest synced message in the chat list (never moves it back in time).
  const newest = messages.reduce((a, b) => ((a.timestamp ?? '') > (b.timestamp ?? '') ? a : b));
  if (newest.timestamp) {
    await db
      .from('conversations')
      .update({ last_message_at: newest.timestamp, last_message_text: newest.text.slice(0, 200) })
      .eq('id', conv.conversationId)
      .or(`last_message_at.is.null,last_message_at.lt.${newest.timestamp}`);
  }
  return saved;
}

export async function processCoexistenceEvent(
  db: SupabaseClient,
  event: { id: string; field: CoexistenceField; payload: unknown },
  config: ConfigRow,
  deps: ResolveDeps = { resolve: resolveConversationByPhone },
): Promise<{ saved: number; skipped: number }> {
  let saved = 0;
  let skipped = 0;
  if (event.field === 'smb_message_echoes') {
    const byCustomer = new Map<string, CoexMessage[]>();
    for (const m of parseEchoes(event.payload)) {
      if (!m.customer) {
        skipped++;
        continue;
      }
      byCustomer.set(m.customer, [...(byCustomer.get(m.customer) ?? []), m]);
    }
    for (const [customer, msgs] of byCustomer) saved += await saveMessages(db, config, customer, null, msgs, 'echo', deps);
  } else if (event.field === 'history') {
    const chunk = parseHistory(event.payload, config.display_phone);
    if (chunk.declined || chunk.errorMessage) {
      await db
        .from('whatsapp_config')
        .update({ history_sync_status: chunk.declined ? 'declined' : 'failed', coexistence_sync_error: chunk.errorMessage })
        .eq('id', config.id);
    }
    for (const th of chunk.threads) {
      if (!th.customer) {
        skipped += th.messages.length;
        continue;
      }
      saved += await saveMessages(db, config, th.customer, th.name, th.messages, 'history', deps);
    }
    if (chunk.progress !== null && !chunk.declined) {
      await db
        .from('whatsapp_config')
        .update({ history_sync_progress: chunk.progress, history_sync_status: chunk.progress >= 100 ? 'done' : 'running' })
        .eq('id', config.id)
        .or(`history_sync_progress.is.null,history_sync_progress.lte.${chunk.progress}`);
    }
  } else {
    for (const c of parseStateSync(event.payload)) {
      // Removing a contact in the phone app never deletes it here.
      if (c.action !== 'add' || !c.phone || !c.name) {
        skipped++;
        continue;
      }
      const conv = await deps.resolve(db, config.account_id, `+${c.phone}`, c.name, config.id);
      // The name the business saved in the app wins over a bare number.
      await db
        .from('contacts')
        .update({ name: c.name, updated_at: new Date().toISOString() })
        .eq('id', conv.contactId)
        .eq('account_id', config.account_id);
      saved++;
    }
  }
  return { saved, skipped };
}

/** Cron: process captured events, oldest first. */
export async function runCoexistenceEvents(db: SupabaseClient, limit = 20): Promise<{ processed: number; failed: number }> {
  const { data } = await db
    .from('coexistence_events')
    .select('id, account_id, config_id, field, payload, attempts')
    .is('processed_at', null)
    .lt('attempts', 5)
    .order('created_at')
    .limit(limit);
  let processed = 0;
  let failed = 0;
  for (const ev of (data ?? []) as { id: string; account_id: string; config_id: string; field: CoexistenceField; payload: unknown; attempts: number }[]) {
    const { data: cfg } = await db.from('whatsapp_config').select('id, account_id, display_phone').eq('id', ev.config_id).maybeSingle();
    if (!cfg) {
      await db.from('coexistence_events').update({ processed_at: new Date().toISOString(), error: 'number removed' }).eq('id', ev.id);
      continue;
    }
    try {
      await processCoexistenceEvent(db, ev, cfg as ConfigRow);
      await db.from('coexistence_events').update({ processed_at: new Date().toISOString(), error: null, attempts: ev.attempts + 1 }).eq('id', ev.id);
      processed++;
    } catch (err) {
      failed++;
      await db
        .from('coexistence_events')
        .update({ attempts: ev.attempts + 1, error: (err instanceof Error ? err.message : String(err)).slice(0, 500) })
        .eq('id', ev.id);
    }
  }
  return { processed, failed };
}

/** Webhook: capture a coexistence change for the cron. Never throws. */
export async function captureCoexistenceEvent(db: SupabaseClient, field: CoexistenceField, value: unknown): Promise<boolean> {
  try {
    const phoneNumberId = ((value ?? {}) as { metadata?: { phone_number_id?: string } }).metadata?.phone_number_id;
    if (!phoneNumberId) return false;
    const { data: cfg } = await db.from('whatsapp_config').select('id, account_id, coexistence').eq('phone_number_id', phoneNumberId).maybeSingle();
    const c = cfg as { id: string; account_id: string; coexistence: boolean } | null;
    if (!c || !c.coexistence) return false;
    const { error } = await db.from('coexistence_events').insert({ account_id: c.account_id, config_id: c.id, field, payload: value });
    if (error) throw error;
    return true;
  } catch (err) {
    console.error('[coexistence] capture failed', err instanceof Error ? err.message : err);
    return false;
  }
}
