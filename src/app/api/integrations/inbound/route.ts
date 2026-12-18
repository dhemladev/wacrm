import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { newInboundToken } from '@/lib/integrations/inbound';

export const dynamic = 'force-dynamic';

const INBOUND_COLUMNS = 'id, name, token_hint, tag_ids, is_active, last_received_at, received_count, last_error, created_at';

/** GET /api/integrations/inbound  (any member): incoming lead webhooks (URLs are not shown again). */
export async function GET() {
  try {
    const { accountId } = await requireRole('viewer');
    const { data, error } = await supabaseAdmin()
      .from('inbound_webhooks')
      .select(INBOUND_COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return NextResponse.json({ inbound: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/integrations/inbound  (owner/admin)
 * Body: { name, tag_ids? }. Returns the full URL once.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    if (!(await accountHasFeature(accountId, 'api'))) {
      return NextResponse.json(
        { error: 'Webhooks and integrations are not included in your plan. Contact Telesure to upgrade.' },
        { status: 403 },
      );
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) : '';
    if (!name) return NextResponse.json({ error: 'Give the webhook a name, e.g. "Google Sheets leads".' }, { status: 400 });
    let tagIds: string[] = [];
    if (Array.isArray(body.tag_ids) && body.tag_ids.length > 0) {
      const wanted = body.tag_ids.filter((v): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v)).slice(0, 10);
      const { data: owned } = await supabaseAdmin().from('tags').select('id').eq('account_id', accountId).in('id', wanted);
      tagIds = (owned ?? []).map((r: { id: string }) => r.id);
    }
    const { count } = await supabaseAdmin()
      .from('inbound_webhooks')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId);
    if ((count ?? 0) >= 20) return NextResponse.json({ error: 'At most 20 incoming webhooks per account.' }, { status: 400 });

    const { token, hash, hint } = newInboundToken();
    const { data, error } = await supabaseAdmin()
      .from('inbound_webhooks')
      .insert({ account_id: accountId, name, token_hash: hash, token_hint: hint, tag_ids: tagIds, created_by: userId })
      .select(INBOUND_COLUMNS)
      .single();
    if (error) {
      if (error.code === 'P0001') return NextResponse.json({ error: error.message }, { status: 403 });
      throw error;
    }
    const base = (process.env.NEXT_PUBLIC_SITE_URL || 'https://wacrm.telesure.in').replace(/\/+$/, '');
    return NextResponse.json({ inbound: data, url: `${base}/api/inbound/${token}` });
  } catch (err) {
    return toErrorResponse(err);
  }
}
