import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendNotification = vi.fn();
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: (...a: unknown[]) => sendNotification(...a) } }));

const deleted: string[][] = [];
let subs: Record<string, unknown>[] = [];
let prefs: Record<string, unknown>[] = [];
let notification: Record<string, unknown> | null = null;

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      let op = 'select';
      b.select = () => b;
      b.eq = () => b;
      b.update = () => {
        op = 'update';
        return b;
      };
      b.delete = () => {
        op = 'delete';
        return b;
      };
      b.in = async (_col: string, ids: string[]) => {
        if (op === 'delete') deleted.push(ids);
        if (table === 'push_subscriptions' && op === 'select') return { data: subs };
        if (table === 'notification_preferences') return { data: prefs };
        return { data: null };
      };
      b.maybeSingle = async () => ({ data: notification });
      return b;
    },
  }),
}));

import {
  isAllowedPushEndpoint,
  kindForNotificationType,
  messagePayload,
  notificationPayload,
  wants,
} from './payload';
import { sendPushToUsers } from './send';
import { POST as notify } from '@/app/api/push/notify/route';

describe('payload helpers', () => {
  it('only accepts real push services', () => {
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(isAllowedPushEndpoint('https://web.push.apple.com/QGx')).toBe(true);
    expect(isAllowedPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(isAllowedPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true);
    expect(isAllowedPushEndpoint('http://fcm.googleapis.com/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(isAllowedPushEndpoint('https://169.254.169.254/latest')).toBe(false);
    expect(isAllowedPushEndpoint('https://fcm.googleapis.com.evil.io/x')).toBe(false);
    expect(isAllowedPushEndpoint(42)).toBe(false);
  });

  it('builds short payloads that open the chat', () => {
    const p = messagePayload({ conversationId: 'c 1', contactName: 'Asha', text: 'x'.repeat(300) });
    expect(p).toMatchObject({ title: 'Asha', url: '/inbox?c=c%201', tag: 'chat-c 1', conversationId: 'c 1' });
    expect(p.body.length).toBe(140);
    expect(messagePayload({ conversationId: 'c', contactName: '', text: null }).body).toBe('Sent an attachment');
    expect(notificationPayload({ id: 'n', title: 'Assigned', body: null, conversation_id: null }).url).toBe('/inbox');
  });

  it('maps notification types and preferences', () => {
    expect(kindForNotificationType('conversation_assigned')).toBe('assigned');
    expect(kindForNotificationType('sla_breach')).toBe('sla');
    expect(kindForNotificationType('other')).toBeNull();
    expect(wants(null, 'new_message')).toBe(true);
    expect(wants({ new_message: false }, 'new_message')).toBe(false);
    expect(wants({ new_message: false, assigned: false, sla: false }, 'test')).toBe(true);
  });
});

describe('sendPushToUsers', () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'pub';
    process.env.VAPID_PRIVATE_KEY = 'priv';
    deleted.length = 0;
    subs = [
      { id: 's1', user_id: 'u1', endpoint: 'https://fcm.googleapis.com/a', p256dh: 'k', auth: 'a' },
      { id: 's2', user_id: 'u1', endpoint: 'https://fcm.googleapis.com/b', p256dh: 'k', auth: 'a' },
      { id: 's3', user_id: 'u2', endpoint: 'https://fcm.googleapis.com/c', p256dh: 'k', auth: 'a' },
    ];
    prefs = [{ user_id: 'u2', new_message: false, assigned: true, sla: true }];
  });

  it('respects preferences and removes dead devices', async () => {
    sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint.endsWith('/b')) throw Object.assign(new Error('gone'), { statusCode: 410 });
    });
    const sent = await sendPushToUsers(['u1', 'u2'], 'new_message', { title: 't', body: 'b', url: '/inbox', tag: 'x' });
    expect(sent).toBe(1);
    expect(sendNotification).toHaveBeenCalledTimes(2);
    expect(deleted).toContainEqual(['s2']);
  });
});

describe('POST /api/push/notify', () => {
  const call = (secret: string | null, body: unknown) =>
    notify(
      new Request('http://x/api/push/notify', {
        method: 'POST',
        headers: secret ? { 'x-cron-secret': secret } : {},
        body: JSON.stringify(body),
      }),
    );

  beforeEach(() => {
    process.env.AUTOMATION_CRON_SECRET = 'cron-secret-123';
    subs = [{ id: 's1', user_id: 'u1', endpoint: 'https://fcm.googleapis.com/a', p256dh: 'k', auth: 'a' }];
    prefs = [];
    sendNotification.mockResolvedValue({});
  });

  it('needs the cron secret', async () => {
    expect((await call(null, { notification_id: 'n1' })).status).toBe(401);
    expect((await call('wrong-secret-12', { notification_id: 'n1' })).status).toBe(401);
  });

  it('pushes fresh assignment notifications only', async () => {
    notification = { id: 'n1', user_id: 'u1', type: 'conversation_assigned', title: 'Assigned', body: 'Asha', conversation_id: 'c1', created_at: new Date().toISOString() };
    expect(await (await call('cron-secret-123', { notification_id: 'n1' })).json()).toEqual({ sent: 1 });
    notification = { ...notification, created_at: new Date(Date.now() - 3_600_000).toISOString() };
    expect(await (await call('cron-secret-123', { notification_id: 'n1' })).json()).toEqual({ sent: 0 });
    notification = { ...notification, type: 'mention', created_at: new Date().toISOString() };
    expect(await (await call('cron-secret-123', { notification_id: 'n1' })).json()).toEqual({ sent: 0 });
  });
});
