// ============================================================
// CRM sync worker (Telesure R4 M4). Server only.
//
// Database triggers queue work in crm_sync_queue; the 5-minute cron
// claims a batch, pushes each contact (matched by phone) and adds
// notes for forms, won deals, store orders and closed conversations.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { coerceFields, readAnswers, replySummary } from '@/lib/forms/form-schema';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import { hubspotClient } from './hubspot';
import { leadsquaredClient } from './leadsquared';
import { CrmError, introNote, type CrmClient, type CrmContact, type CrmProvider } from './types';
import { refreshZohoToken, zohoClient, type ZohoCredentials } from './zoho';

export const MAX_ATTEMPTS = 6;

export interface CrmConnectionRow {
  id: string;
  account_id: string;
  provider: CrmProvider;
  settings: Record<string, unknown>;
  status: string;
}

interface QueueRow {
  id: number;
  account_id: string;
  connection_id: string;
  kind: 'contact' | 'note';
  contact_id: string;
  payload: Record<string, unknown>;
  attempts: number;
}

export function crmRetryDelayMs(attempts: number): number {
  return Math.min(5 * 60_000 * 2 ** Math.max(0, attempts - 1), 6 * 60 * 60_000);
}

/** Build an API client from the stored (encrypted) credentials. */
export async function clientFor(db: SupabaseClient, conn: CrmConnectionRow): Promise<CrmClient> {
  const { data: secret } = await db
    .from('crm_connection_secrets')
    .select('credentials_enc, access_token_enc, access_token_expires_at')
    .eq('connection_id', conn.id)
    .maybeSingle();
  if (!secret) throw new CrmError('The CRM keys are missing. Reconnect.', true);
  const creds = JSON.parse(decrypt(secret.credentials_enc)) as Record<string, string>;
  if (conn.provider === 'hubspot') return hubspotClient(creds.token);
  if (conn.provider === 'leadsquared') return leadsquaredClient(creds.host, creds.accessKey, creds.secretKey);

  const zoho = creds as unknown as ZohoCredentials;
  let token = secret.access_token_enc ? decrypt(secret.access_token_enc) : null;
  const expires = secret.access_token_expires_at ? Date.parse(secret.access_token_expires_at) : 0;
  if (!token || expires - Date.now() < 2 * 60_000) {
    const fresh = await refreshZohoToken(zoho);
    token = fresh.accessToken;
    await db
      .from('crm_connection_secrets')
      .update({ access_token_enc: encrypt(fresh.accessToken), access_token_expires_at: fresh.expiresAt.toISOString() })
      .eq('connection_id', conn.id);
  }
  const zohoModule = conn.settings?.zoho_module === 'Contacts' ? 'Contacts' : 'Leads';
  return zohoClient(zoho.apiDomain, token, zohoModule);
}

async function loadContact(db: SupabaseClient, contactId: string): Promise<CrmContact | null> {
  const { data } = await db
    .from('contacts')
    .select('id, phone, name, email, referral_source')
    .eq('id', contactId)
    .maybeSingle();
  if (!data) return null;
  const phone = String(data.phone ?? '').replace(/\D/g, '');
  if (phone.length < 8) return null;
  const { data: tagRows } = await db.from('contact_tags').select('tags(name)').eq('contact_id', contactId);
  const tags = ((tagRows ?? []) as { tags: { name: string } | { name: string }[] | null }[])
    .flatMap((r) => (Array.isArray(r.tags) ? r.tags : r.tags ? [r.tags] : []))
    .map((t) => t.name);
  const ref = (data.referral_source ?? null) as { headline?: string } | null;
  return {
    phone,
    name: (data.name as string | null) ?? null,
    email: (data.email as string | null) ?? null,
    tags,
    source: ref?.headline ? `WhatsApp ad: ${ref.headline}` : ref ? 'WhatsApp ad' : null,
  };
}

/** Title and text of a CRM note, or null when the source row is gone. */
export async function buildNote(
  db: SupabaseClient,
  payload: Record<string, unknown>,
): Promise<{ title: string; text: string } | null> {
  switch (payload.type) {
    case 'form': {
      const { data } = await db
        .from('form_responses')
        .select('answers, whatsapp_forms(name, fields)')
        .eq('id', payload.form_response_id as string)
        .maybeSingle();
      if (!data) return null;
      const form = (Array.isArray(data.whatsapp_forms) ? data.whatsapp_forms[0] : data.whatsapp_forms) as
        | { name: string; fields: unknown }
        | null;
      const fields = coerceFields(form?.fields);
      const summary = replySummary(form?.name ?? 'Form', fields, readAnswers(fields, (data.answers ?? {}) as Record<string, unknown>));
      return { title: `WhatsApp form: ${form?.name ?? 'Form'}`, text: summary.split('\n').slice(1).join('\n') || summary };
    }
    case 'deal_won': {
      const { data } = await db.from('deals').select('title, value, currency').eq('id', payload.deal_id as string).maybeSingle();
      if (!data) return null;
      return { title: `Deal won: ${data.title}`, text: `Value: ${data.currency ?? ''} ${data.value ?? 0}`.trim() };
    }
    case 'order': {
      const { data } = await db
        .from('store_orders')
        .select('number, total, currency, items, payment_method, is_cod')
        .eq('id', payload.order_id as string)
        .maybeSingle();
      if (!data) return null;
      return {
        title: `Store order #${data.number}`,
        text: [
          `Total: ${data.currency} ${data.total}`,
          data.is_cod ? 'Payment: Cash on delivery' : data.payment_method ? `Payment: ${data.payment_method}` : null,
          data.items ? `Items: ${data.items}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
      };
    }
    case 'conversation': {
      const { data } = await db
        .from('messages')
        .select('sender_type, content_text, created_at')
        .eq('conversation_id', payload.conversation_id as string)
        .order('created_at', { ascending: false })
        .limit(30);
      const rows = ((data ?? []) as { sender_type: string; content_text: string | null; created_at: string }[]).reverse();
      if (rows.length === 0) return null;
      return { title: 'WhatsApp conversation (closed)', text: transcript(rows) };
    }
    default:
      return null;
  }
}

export function transcript(rows: { sender_type: string; content_text: string | null; created_at: string }[]): string {
  return rows
    .map((m) => {
      const who = m.sender_type === 'customer' ? 'Customer' : m.sender_type === 'bot' ? 'Bot' : 'Agent';
      const time = new Date(m.created_at).toISOString().slice(0, 16).replace('T', ' ');
      return `[${time}] ${who}: ${(m.content_text ?? '(media)').slice(0, 500)}`;
    })
    .join('\n');
}

async function linkedId(db: SupabaseClient, connectionId: string, contactId: string): Promise<string | null> {
  const { data } = await db
    .from('crm_links')
    .select('external_id')
    .eq('connection_id', connectionId)
    .eq('contact_id', contactId)
    .maybeSingle();
  return (data as { external_id?: string } | null)?.external_id ?? null;
}

/** Push the contact; returns the CRM id. */
async function pushContact(db: SupabaseClient, conn: CrmConnectionRow, client: CrmClient, contactId: string): Promise<string | null> {
  const contact = await loadContact(db, contactId);
  if (!contact) return null;
  const known = await linkedId(db, conn.id, contactId);
  const externalId = await client.upsertContact(contact, known);
  await db
    .from('crm_links')
    .upsert({ connection_id: conn.id, contact_id: contactId, external_id: externalId, synced_at: new Date().toISOString() });
  if (!known) {
    const intro = introNote(contact);
    if (contact.source || contact.tags.length) await client.addNote(externalId, 'WhatsApp contact', intro).catch(() => undefined);
  }
  return externalId;
}

async function runJob(db: SupabaseClient, conn: CrmConnectionRow, client: CrmClient, job: QueueRow): Promise<void> {
  if (job.kind === 'contact') {
    await pushContact(db, conn, client, job.contact_id);
    return;
  }
  const note = await buildNote(db, job.payload);
  if (!note) return;
  const externalId = (await linkedId(db, conn.id, job.contact_id)) ?? (await pushContact(db, conn, client, job.contact_id));
  if (!externalId) return;
  await client.addNote(externalId, note.title, note.text);
}

/** Cron entry point. Returns how many jobs finished. */
export async function processCrmQueue(limit = 200): Promise<number> {
  const db = supabaseAdmin();
  const { data, error } = await db.rpc('claim_crm_jobs', { p_limit: limit });
  if (error || !Array.isArray(data) || data.length === 0) return 0;
  const jobs = data as QueueRow[];

  const ids = [...new Set(jobs.map((j) => j.connection_id))];
  const { data: conns } = await db.from('crm_connections').select('id, account_id, provider, settings, status').in('id', ids);
  const byId = new Map(((conns ?? []) as CrmConnectionRow[]).map((c) => [c.id, c]));
  const clients = new Map<string, CrmClient | CrmError>();
  const stats = new Map<string, { ok: number; error: string | null; fatal: boolean }>();
  let done = 0;

  for (const job of jobs) {
    const conn = byId.get(job.connection_id);
    if (!conn || conn.status === 'disconnected') {
      await db.from('crm_sync_queue').delete().eq('id', job.id);
      continue;
    }
    const s = stats.get(conn.id) ?? { ok: 0, error: null, fatal: false };
    stats.set(conn.id, s);
    if (s.fatal) {
      // Keys refused earlier in this batch: wait for the client to reconnect.
      await db.from('crm_sync_queue').update({ next_attempt_at: new Date(Date.now() + 60 * 60_000).toISOString() }).eq('id', job.id);
      continue;
    }
    try {
      let client = clients.get(conn.id);
      if (!client) {
        client = await clientFor(db, conn).catch((e) => (e instanceof CrmError ? e : new CrmError(String(e))));
        clients.set(conn.id, client);
      }
      if (client instanceof CrmError) throw client;
      await runJob(db, conn, client, job);
      await db.from('crm_sync_queue').delete().eq('id', job.id);
      s.ok += 1;
      done += 1;
      // LeadSquared allows 25 calls per 5 seconds.
      if (conn.provider === 'leadsquared') await new Promise((r) => setTimeout(r, 250));
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      const fatal = err instanceof CrmError && err.fatal;
      s.error = message;
      s.fatal = fatal;
      const attempts = job.attempts + 1;
      if (!fatal && attempts >= MAX_ATTEMPTS) {
        await db.from('crm_sync_queue').delete().eq('id', job.id);
      } else {
        await db
          .from('crm_sync_queue')
          .update({
            attempts: fatal ? job.attempts : attempts,
            last_error: message,
            next_attempt_at: new Date(Date.now() + (fatal ? 60 * 60_000 : crmRetryDelayMs(attempts))).toISOString(),
          })
          .eq('id', job.id);
      }
    }
  }

  for (const [id, s] of stats) {
    const { data: cur } = await db.from('crm_connections').select('synced_count').eq('id', id).maybeSingle();
    await db
      .from('crm_connections')
      .update({
        last_sync_at: new Date().toISOString(),
        synced_count: ((cur as { synced_count?: number } | null)?.synced_count ?? 0) + s.ok,
        last_error: s.error,
        status: s.fatal ? 'error' : 'active',
      })
      .eq('id', id);
  }
  return done;
}
