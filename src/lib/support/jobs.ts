// ============================================================
// Support quality jobs (Telesure R5 M3). Server only.
//   - away message on inbound outside business hours (webhook)
//   - SLA sweep: customers waiting longer than the reply target (cron)
//   - CSAT request after a chat is closed (cron)
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { engineSendInteractive, engineSendText } from '@/lib/automations/meta-send';
import { isOpenAt, openMinutesBetween } from './hours';
import { loadSupportSettings, SUPPORT_COLUMNS, type SupportSettings } from './settings';

/** Away message, at most once per conversation per cooldown. Never throws. */
export async function maybeSendAwayMessage(args: {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  now?: Date;
}): Promise<boolean> {
  try {
    const db = supabaseAdmin();
    const s = await loadSupportSettings(db, args.accountId);
    const now = args.now ?? new Date();
    if (!s || !s.hours_enabled || !s.away_enabled || isOpenAt(s, now)) return false;
    // Claim atomically so two quick messages send one away reply.
    const cutoff = new Date(now.getTime() - s.away_cooldown_hours * 3_600_000).toISOString();
    const { data: claimed } = await db
      .from('conversations')
      .update({ away_sent_at: now.toISOString() })
      .eq('id', args.conversationId)
      .eq('account_id', args.accountId)
      .or(`away_sent_at.is.null,away_sent_at.lt.${cutoff}`)
      .select('id');
    if (!claimed || claimed.length === 0) return false;
    await engineSendText({
      accountId: args.accountId,
      userId: args.userId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      text: s.away_message,
    });
    return true;
  } catch (err) {
    console.warn('[support] away message failed', err instanceof Error ? err.message : err);
    return false;
  }
}

interface WaitingRow {
  id: string;
  account_id: string;
  contact_id: string;
  assigned_agent_id: string | null;
  last_inbound_at: string;
  last_reply_at: string | null;
  sla_alerted_at: string | null;
  contacts: { name: string | null; phone: string | null } | { name: string | null; phone: string | null }[] | null;
}

/** Whole-minute wait shown in alerts: "2 h 5 min". */
export function formatWait(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}

async function adminIds(db: SupabaseClient, accountId: string): Promise<string[]> {
  const { data } = await db.from('profiles').select('user_id').eq('account_id', accountId).in('account_role', ['owner', 'admin']);
  return ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
}

/** Cron: alert when an open chat's customer has waited past the reply target. */
export async function runSlaSweep(now: Date = new Date()): Promise<number> {
  const db = supabaseAdmin();
  const { data: settingsRows } = await db.from('account_support_settings').select(SUPPORT_COLUMNS).eq('sla_enabled', true);
  let alerts = 0;
  for (const s of (settingsRows ?? []) as SupportSettings[]) {
    const { data: acct } = await db.from('accounts').select('reply_target_minutes').eq('id', s.account_id).maybeSingle();
    const target = Number((acct as { reply_target_minutes?: number } | null)?.reply_target_minutes) || 0;
    if (target <= 0) continue;
    const { data: rows } = await db
      .from('conversations')
      .select('id, account_id, contact_id, assigned_agent_id, last_inbound_at, last_reply_at, sla_alerted_at, contacts(name, phone)')
      .eq('account_id', s.account_id)
      .eq('status', 'open')
      .not('last_inbound_at', 'is', null)
      .lt('last_inbound_at', new Date(now.getTime() - target * 60_000).toISOString())
      .gt('last_inbound_at', new Date(now.getTime() - 14 * 86_400_000).toISOString())
      .order('last_inbound_at', { ascending: true })
      .limit(300);
    let admins: string[] | null = null;
    for (const c of (rows ?? []) as WaitingRow[]) {
      const inbound = Date.parse(c.last_inbound_at);
      if (c.last_reply_at && Date.parse(c.last_reply_at) >= inbound) continue;
      if (c.sla_alerted_at && Date.parse(c.sla_alerted_at) >= inbound) continue;
      const waited = openMinutesBetween(s, new Date(inbound), now);
      if (waited < target) continue;
      const recipients = new Set<string>();
      if (c.assigned_agent_id) recipients.add(c.assigned_agent_id);
      if (!c.assigned_agent_id || s.sla_notify_admins) {
        admins ??= await adminIds(db, s.account_id);
        admins.forEach((a) => recipients.add(a));
      }
      // Claim first so overlapping cron ticks alert once.
      const { data: claimed } = await db
        .from('conversations')
        .update({ sla_alerted_at: now.toISOString() })
        .eq('id', c.id)
        .or(`sla_alerted_at.is.null,sla_alerted_at.lt.${new Date(inbound).toISOString()}`)
        .select('id');
      if (!claimed || claimed.length === 0) continue;
      const contact = Array.isArray(c.contacts) ? c.contacts[0] : c.contacts;
      const who = contact?.name || contact?.phone || 'A customer';
      const rows2 = [...recipients].map((user_id) => ({
        account_id: s.account_id,
        user_id,
        type: 'sla_breach',
        conversation_id: c.id,
        contact_id: c.contact_id,
        title: 'Customer waiting for a reply',
        body: `${who} has waited ${formatWait(waited)} (target ${formatWait(target)}).`,
      }));
      if (rows2.length > 0) {
        const { error } = await db.from('notifications').insert(rows2);
        if (error) console.warn('[support] sla notification failed', error.message);
        else alerts += rows2.length;
      }
    }
  }
  return alerts;
}

export const CSAT_BUTTONS = [
  { id: 'csat:3', title: '😊 Great' },
  { id: 'csat:2', title: '😐 Okay' },
  { id: 'csat:1', title: '😞 Not good' },
];

/** Cron: ask for a rating after a chat closes (inside the 24-hour window). */
export async function runCsatRequests(now: Date = new Date()): Promise<number> {
  const db = supabaseAdmin();
  const { data: settingsRows } = await db
    .from('account_support_settings')
    .select('account_id, csat_question')
    .eq('csat_enabled', true);
  let sent = 0;
  for (const s of (settingsRows ?? []) as { account_id: string; csat_question: string }[]) {
    const { data: acct } = await db.from('accounts').select('owner_user_id').eq('id', s.account_id).maybeSingle();
    const ownerId = (acct as { owner_user_id?: string } | null)?.owner_user_id;
    if (!ownerId) continue;
    const { data: rows } = await db
      .from('conversations')
      .select('id, contact_id, closed_at, last_inbound_at, csat_requested_at')
      .eq('account_id', s.account_id)
      .eq('status', 'closed')
      .gt('closed_at', new Date(now.getTime() - 2 * 3_600_000).toISOString())
      .gt('last_inbound_at', new Date(now.getTime() - 23 * 3_600_000).toISOString())
      .limit(100);
    for (const c of (rows ?? []) as {
      id: string;
      contact_id: string;
      closed_at: string;
      csat_requested_at: string | null;
    }[]) {
      if (c.csat_requested_at && Date.parse(c.csat_requested_at) >= Date.parse(c.closed_at)) continue;
      const { data: claimed } = await db
        .from('conversations')
        .update({ csat_requested_at: now.toISOString() })
        .eq('id', c.id)
        .eq('status', 'closed')
        .or(`csat_requested_at.is.null,csat_requested_at.lt.${c.closed_at}`)
        .select('id');
      if (!claimed || claimed.length === 0) continue;
      try {
        await engineSendInteractive({
          accountId: s.account_id,
          userId: ownerId,
          conversationId: c.id,
          contactId: c.contact_id,
          payload: { kind: 'buttons', body: s.csat_question, buttons: CSAT_BUTTONS },
        });
        sent += 1;
      } catch (err) {
        console.warn('[support] csat send failed', err instanceof Error ? err.message : err);
      }
    }
  }
  return sent;
}

/** Webhook: save a CSAT button reply and thank the customer. */
export async function recordCsatReply(args: {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  rating: 1 | 2 | 3;
}): Promise<void> {
  const db = supabaseAdmin();
  const { data: conv } = await db
    .from('conversations')
    .select('assigned_agent_id, csat_requested_at')
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId)
    .maybeSingle();
  const requestedAt = (conv as { csat_requested_at?: string | null } | null)?.csat_requested_at;
  if (!requestedAt) return;
  const { error } = await db.from('conversation_ratings').insert({
    account_id: args.accountId,
    conversation_id: args.conversationId,
    contact_id: args.contactId,
    agent_id: (conv as { assigned_agent_id?: string | null }).assigned_agent_id ?? null,
    rating: args.rating,
    requested_at: requestedAt,
  });
  if (error?.code === '23505') return; // already rated this request
  if (error) {
    console.warn('[support] rating save failed', error.message);
    return;
  }
  await engineSendText({
    accountId: args.accountId,
    userId: args.userId,
    conversationId: args.conversationId,
    contactId: args.contactId,
    text: 'Thank you for your feedback! 🙏',
  }).catch(() => undefined);
}
