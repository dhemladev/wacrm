import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { kindForNotificationType, notificationPayload } from '@/lib/push/payload';
import { sendPushToUsers } from '@/lib/push/send';

export const dynamic = 'force-dynamic';

function authorised(request: Request): boolean {
  const expected = process.env.AUTOMATION_CRON_SECRET;
  if (!expected) return false;
  const a = Buffer.from(request.headers.get('x-cron-secret') ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * POST /api/push/notify  (database only: x-cron-secret)
 * Body { notification_id }. Called by the notifications trigger
 * (migration 914) so an in-app notification also reaches the phone.
 */
export async function POST(request: Request) {
  if (!authorised(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { notification_id?: unknown };
  if (typeof body.notification_id !== 'string') return NextResponse.json({ error: 'notification_id required' }, { status: 400 });
  const { data: n } = await supabaseAdmin()
    .from('notifications')
    .select('id, user_id, type, title, body, conversation_id, created_at')
    .eq('id', body.notification_id)
    .maybeSingle();
  if (!n) return NextResponse.json({ sent: 0 });
  // Stale (retried long after) notifications are not pushed.
  if (Date.now() - Date.parse(n.created_at) > 10 * 60_000) return NextResponse.json({ sent: 0 });
  const kind = kindForNotificationType(n.type);
  if (!kind) return NextResponse.json({ sent: 0 });
  const sent = await sendPushToUsers([n.user_id], kind, notificationPayload(n));
  return NextResponse.json({ sent });
}
