import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { encrypt } from '@/lib/whatsapp/encryption';
import {
  checkWebhookUrl,
  generateWebhookSecret,
  serializeWebhookEndpoint,
  WEBHOOK_PUBLIC_COLUMNS,
} from '@/lib/webhooks/endpoints';
import { normalizeEvents } from '@/lib/webhooks/events';

export const dynamic = 'force-dynamic';

const PLAN_ERROR = 'Webhooks and integrations are not included in your plan. Contact Telesure to upgrade.';

/** GET /api/integrations/webhooks  (any member): outgoing webhooks, no secrets. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer');
    const { data, error } = await supabase
      .from('webhook_endpoints')
      .select(WEBHOOK_PUBLIC_COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return NextResponse.json({ webhooks: (data ?? []).map((r) => serializeWebhookEndpoint(r as Record<string, unknown>)) });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/integrations/webhooks  (owner/admin)
 * Body: { url, events[] }. The signing secret is returned once.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    if (!(await accountHasFeature(accountId, 'api'))) {
      return NextResponse.json({ error: PLAN_ERROR }, { status: 403 });
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const url = checkWebhookUrl(body.url);
    if (!url.ok) return NextResponse.json({ error: 'Enter a valid https:// address (from Zapier, Pabbly or Make).' }, { status: 400 });
    const events = normalizeEvents(body.events);
    if (!events) return NextResponse.json({ error: 'Pick at least one event.' }, { status: 400 });
    const { count } = await supabaseAdmin()
      .from('webhook_endpoints')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId);
    if ((count ?? 0) >= 20) return NextResponse.json({ error: 'At most 20 webhooks per account.' }, { status: 400 });

    const secret = generateWebhookSecret();
    const { data, error } = await supabaseAdmin()
      .from('webhook_endpoints')
      .insert({ account_id: accountId, created_by: userId, url: url.url, secret: encrypt(secret), events })
      .select(WEBHOOK_PUBLIC_COLUMNS)
      .single();
    if (error) {
      if (error.code === 'P0001') return NextResponse.json({ error: error.message }, { status: 403 });
      throw error;
    }
    return NextResponse.json({ webhook: serializeWebhookEndpoint(data as Record<string, unknown>), secret });
  } catch (err) {
    return toErrorResponse(err);
  }
}
