// ============================================================
// Push notifications (Telesure R5 M2): delivery. Server only.
// ============================================================

import webpush from 'web-push';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { wants, type PushKind, type PushPayload, type Preferences } from './payload';

let configured: boolean | null = null;

export function pushConfigured(): boolean {
  if (configured !== null) return configured;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return (configured = false);
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'https://wacrm.telesure.in', pub, priv);
  return (configured = true);
}

interface SubscriptionRow {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

/**
 * Send one payload to every device of the given users who want this
 * kind of alert. Dead subscriptions (404/410) are removed. Never throws.
 */
export async function sendPushToUsers(
  userIds: string[],
  kind: PushKind,
  payload: PushPayload,
  db: SupabaseClient = supabaseAdmin(),
): Promise<number> {
  const ids = [...new Set(userIds.filter(Boolean))];
  if (ids.length === 0 || !pushConfigured()) return 0;
  try {
    const [{ data: subs }, { data: prefs }] = await Promise.all([
      db.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth').in('user_id', ids),
      db.from('notification_preferences').select('user_id, new_message, assigned, sla, weekly_report').in('user_id', ids),
    ]);
    const prefByUser = new Map(((prefs ?? []) as (Preferences & { user_id: string })[]).map((p) => [p.user_id, p]));
    const targets = ((subs ?? []) as SubscriptionRow[]).filter((s) => wants(prefByUser.get(s.user_id), kind));
    const body = JSON.stringify(payload);
    let sent = 0;
    const dead: string[] = [];
    const used: string[] = [];
    await Promise.all(
      targets.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
            TTL: 3600,
            urgency: kind === 'test' ? 'normal' : 'high',
            timeout: 8000,
          });
          sent += 1;
          used.push(s.id);
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) dead.push(s.id);
          else console.warn('[push] send failed', status ?? (err instanceof Error ? err.message : err));
        }
      }),
    );
    if (dead.length > 0) await db.from('push_subscriptions').delete().in('id', dead);
    if (used.length > 0) await db.from('push_subscriptions').update({ last_used_at: new Date().toISOString() }).in('id', used);
    return sent;
  } catch (err) {
    console.warn('[push] failed', err instanceof Error ? err.message : err);
    return 0;
  }
}

/**
 * New customer message: the assigned agent, or the owner and admins
 * when nobody is assigned.
 */
export async function pushInboundMessage(args: {
  accountId: string;
  conversationId: string;
  assignedAgentId: string | null;
  payload: PushPayload;
}): Promise<void> {
  const db = supabaseAdmin();
  let userIds: string[] = [];
  if (args.assignedAgentId) {
    userIds = [args.assignedAgentId];
  } else {
    const { data } = await db
      .from('profiles')
      .select('user_id')
      .eq('account_id', args.accountId)
      .in('account_role', ['owner', 'admin']);
    userIds = ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
  }
  // Skip quickly when nobody has a device registered.
  const { count } = await db
    .from('push_subscriptions')
    .select('id', { count: 'exact', head: true })
    .in('user_id', userIds.length ? userIds : ['00000000-0000-0000-0000-000000000000']);
  if (!count) return;
  await sendPushToUsers(userIds, 'new_message', args.payload, db);
}
