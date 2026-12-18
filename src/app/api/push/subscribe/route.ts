import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { isAllowedPushEndpoint } from '@/lib/push/payload';

export const dynamic = 'force-dynamic';

/** POST /api/push/subscribe  (signed-in user): register this device. */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await getCurrentAccount();
    const body = (await request.json().catch(() => ({}))) as {
      endpoint?: unknown;
      keys?: { p256dh?: unknown; auth?: unknown };
    };
    const p256dh = typeof body.keys?.p256dh === 'string' ? body.keys.p256dh : '';
    const auth = typeof body.keys?.auth === 'string' ? body.keys.auth : '';
    if (!isAllowedPushEndpoint(body.endpoint) || !p256dh || p256dh.length > 200 || !auth || auth.length > 100) {
      return NextResponse.json({ error: 'This browser sent an invalid push subscription.' }, { status: 400 });
    }
    const db = supabaseAdmin();
    const { count } = await db.from('push_subscriptions').select('id', { count: 'exact', head: true }).eq('user_id', userId);
    if ((count ?? 0) >= 10) {
      // Keep the newest devices: drop the oldest.
      const { data: oldest } = await db
        .from('push_subscriptions')
        .select('id')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1);
      if (oldest?.[0]) await db.from('push_subscriptions').delete().eq('id', oldest[0].id);
    }
    const { error } = await db.from('push_subscriptions').upsert(
      {
        user_id: userId,
        account_id: accountId,
        endpoint: body.endpoint,
        p256dh,
        auth,
        user_agent: (request.headers.get('user-agent') ?? '').slice(0, 300),
      },
      { onConflict: 'endpoint' },
    );
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** DELETE /api/push/subscribe  (signed-in user): forget this device. */
export async function DELETE(request: Request) {
  try {
    const { userId } = await getCurrentAccount();
    const body = (await request.json().catch(() => ({}))) as { endpoint?: unknown };
    if (typeof body.endpoint !== 'string') return NextResponse.json({ ok: true });
    await supabaseAdmin().from('push_subscriptions').delete().eq('user_id', userId).eq('endpoint', body.endpoint);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
