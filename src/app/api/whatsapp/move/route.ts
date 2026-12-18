import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { handleMoveRequest, moveOverview } from '@/lib/whatsapp/waba-move-route';

export const dynamic = 'force-dynamic';
// Copying many templates to the new WABA takes a while.
export const maxDuration = 300;

/** GET /api/whatsapp/move  (owner): numbers to map and recent moves. */
export async function GET() {
  try {
    const { accountId } = await requireRole('owner');
    return await moveOverview(accountId);
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/whatsapp/move  (owner)
 * { mode: 'check' | 'run', confirm?, waba_id, access_token, pin?, numbers: [{ config_id, phone_number_id | null }] }
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('owner');
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin);
    if (!limit.success) return rateLimitResponse(limit);
    return await handleMoveRequest(request, accountId, userId);
  } catch (err) {
    return toErrorResponse(err);
  }
}
