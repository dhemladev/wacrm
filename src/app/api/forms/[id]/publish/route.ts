import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/account';
import { accountHasFeature } from '@/lib/platform/features';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { publishForm } from '@/lib/forms/manage';
import { formErrorResponse, loadForm, notFound } from '@/lib/forms/route-helpers';

export const dynamic = 'force-dynamic';

/** POST /api/forms/:id/publish  (owner/admin): send to Meta and publish. */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { accountId } = await requireRole('admin');
    const limit = checkRateLimit(`form-publish:${accountId}`, RATE_LIMITS.formPublish);
    if (!limit.success) return rateLimitResponse(limit);
    if (!(await accountHasFeature(accountId, 'whatsapp_forms'))) {
      return NextResponse.json(
        { error: 'WhatsApp Forms are not included in your plan. Contact Telesure to upgrade.' },
        { status: 403 },
      );
    }
    const { id } = await context.params;
    const form = await loadForm(accountId, id);
    if (!form) return notFound();
    const result = await publishForm(form);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return formErrorResponse(err);
  }
}
