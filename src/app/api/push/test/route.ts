import { NextResponse } from 'next/server';
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { pushConfigured, sendPushToUsers } from '@/lib/push/send';

export const dynamic = 'force-dynamic';

/** POST /api/push/test  (signed-in user): a test notification to your devices. */
export async function POST() {
  try {
    const { userId } = await getCurrentAccount();
    const limit = checkRateLimit(`push-test:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);
    if (!pushConfigured()) return NextResponse.json({ error: 'Push is not set up on the server yet.' }, { status: 503 });
    const sent = await sendPushToUsers([userId], 'test', {
      title: 'Telesure WACRM',
      body: 'Notifications are working on this device.',
      url: '/inbox',
      tag: 'test',
    });
    return NextResponse.json({ sent });
  } catch (err) {
    return toErrorResponse(err);
  }
}
