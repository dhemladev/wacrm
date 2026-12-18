import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { sendForm } from '@/lib/forms/send';
import { explainFlowError } from '@/lib/forms/meta-flows';
import { formErrorResponse } from '@/lib/forms/route-helpers';
import { FormSendError } from '@/lib/forms/send';

export const dynamic = 'force-dynamic';

/**
 * POST /api/forms/:id/send  (agent and up)
 * Body: { conversationId, bodyText?, cta? }. Sends the form into an open
 * conversation (24-hour window) from the inbox.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireRole('agent');
    if (!(await accountHasFeature(accountId, 'whatsapp_forms'))) {
      return NextResponse.json(
        { error: 'WhatsApp Forms are not included in your plan. Contact Telesure to upgrade.' },
        { status: 403 },
      );
    }
    const { id } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const conversationId = typeof body.conversationId === 'string' ? body.conversationId : '';
    if (!/^[0-9a-f-]{36}$/i.test(conversationId) || !/^[0-9a-f-]{36}$/i.test(id)) {
      return NextResponse.json({ error: 'Pick a conversation and a form.' }, { status: 400 });
    }
    const { data: conversation } = await supabaseAdmin()
      .from('conversations')
      .select('id, contact_id')
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!conversation?.contact_id) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    }
    try {
      const result = await sendForm({
        accountId,
        conversationId: conversation.id,
        contactId: conversation.contact_id,
        formId: id,
        bodyText: typeof body.bodyText === 'string' ? body.bodyText : undefined,
        cta: typeof body.cta === 'string' ? body.cta : undefined,
        senderUserId: userId,
      });
      return NextResponse.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof FormSendError) throw err;
      return NextResponse.json({ error: explainFlowError(err) }, { status: 502 });
    }
  } catch (err) {
    return formErrorResponse(err);
  }
}
