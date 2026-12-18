import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { accountHasFeature } from '@/lib/platform/features';
import {
  hashInboundToken,
  looksLikeInboundToken,
  parseInboundLead,
  readInboundBody,
} from '@/lib/integrations/inbound';
import { handleInboundLead, InboundLeadError, type InboundWebhookRow } from '@/lib/integrations/inbound-process';

export const dynamic = 'force-dynamic';

/**
 * POST /api/inbound/:token  (public; the token is the secret)
 * Body (JSON or form): { phone, name?, email?, tags?, fields?, ...anything }.
 * Creates/updates the contact and fires "Webhook Received" automations.
 */
export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  if (!looksLikeInboundToken(token)) {
    return NextResponse.json({ error: 'Unknown webhook' }, { status: 404 });
  }
  const limit = checkRateLimit(`inbound:${hashInboundToken(token).slice(0, 16)}`, RATE_LIMITS.inboundLead);
  if (!limit.success) return rateLimitResponse(limit);

  const db = supabaseAdmin();
  const { data: hook } = await db
    .from('inbound_webhooks')
    .select('id, account_id, name, tag_ids, is_active')
    .eq('token_hash', hashInboundToken(token))
    .maybeSingle();
  if (!hook || !hook.is_active) {
    return NextResponse.json({ error: 'Unknown webhook' }, { status: 404 });
  }
  if (!(await accountHasFeature(hook.account_id, 'api'))) {
    return NextResponse.json({ error: 'This feature is not included in the account\'s plan.' }, { status: 403 });
  }

  const parsed = parseInboundLead(await readInboundBody(request));
  if (!parsed.ok) {
    await db.rpc('touch_inbound_webhook', { p_id: hook.id, p_error: parsed.error });
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const result = await handleInboundLead(hook as InboundWebhookRow, parsed.lead, db);
    await db.rpc('touch_inbound_webhook', { p_id: hook.id, p_error: null });
    return NextResponse.json({ ok: true, contact_id: result.contactId, created: result.created });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed';
    await db.rpc('touch_inbound_webhook', { p_id: hook.id, p_error: message.slice(0, 500) });
    const status = err instanceof InboundLeadError ? err.status : 500;
    return NextResponse.json({ error: status === 500 ? 'Could not save the lead.' : message }, { status });
  }
}
