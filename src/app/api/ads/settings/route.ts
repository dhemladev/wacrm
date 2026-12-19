import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { ensureDataset } from '@/lib/ads/conversions';

export const dynamic = 'force-dynamic';

const COLUMNS =
  'enabled, dataset_id, send_lead, qualified_stage_ids, send_purchase, send_store_orders, last_error, last_sent_at';

/** GET /api/ads/settings  (any member): settings + the 20 latest events. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer');
    const [{ data: settings }, { data: events }] = await Promise.all([
      supabase.from('ad_conversion_settings').select(COLUMNS).eq('account_id', accountId).maybeSingle(),
      supabase
        .from('conversion_events')
        .select('id, event_name, value, currency, status, last_error, created_at, sent_at, contact:contacts_safe(name, phone)')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(20),
    ]);
    return NextResponse.json({ settings: settings ?? null, events: events ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * PATCH /api/ads/settings  (owner/admin)
 * Body: { enabled?, send_lead?, qualified_stage_ids?, send_purchase?, send_store_orders? }.
 * Turning on the first time creates the Meta dataset for the WABA.
 */
export async function PATCH(request: Request) {
  try {
    const { accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const k of ['enabled', 'send_lead', 'send_purchase', 'send_store_orders'] as const) {
      if (typeof body[k] === 'boolean') patch[k] = body[k];
    }
    if (Array.isArray(body.qualified_stage_ids)) {
      const ids = body.qualified_stage_ids.filter((v): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v));
      if (ids.length > 0) {
        // Only this account's pipeline stages.
        const { data: owned } = await supabaseAdmin()
          .from('pipeline_stages')
          .select('id, pipelines!inner(account_id)')
          .in('id', ids)
          .eq('pipelines.account_id', accountId);
        patch.qualified_stage_ids = (owned ?? []).map((r: { id: string }) => r.id);
      } else {
        patch.qualified_stage_ids = [];
      }
    }

    const { data: current } = await supabaseAdmin()
      .from('ad_conversion_settings')
      .select('enabled, dataset_id')
      .eq('account_id', accountId)
      .maybeSingle();

    if (patch.enabled === true) {
      if (!(await accountHasFeature(accountId, 'ad_conversions'))) {
        return NextResponse.json(
          { error: 'Ad conversion tracking is not included in your plan. Contact Telesure to upgrade.' },
          { status: 403 },
        );
      }
      if (!current?.dataset_id) {
        try {
          patch.dataset_id = await ensureDataset(accountId);
          patch.last_error = null;
        } catch (err) {
          return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not set up Meta.' }, { status: 502 });
        }
      }
    }

    const { data, error } = await supabaseAdmin()
      .from('ad_conversion_settings')
      .upsert({ account_id: accountId, ...patch }, { onConflict: 'account_id' })
      .select(COLUMNS)
      .single();
    if (error) {
      if (error.code === 'P0001') return NextResponse.json({ error: error.message }, { status: 403 });
      throw error;
    }
    return NextResponse.json({ settings: data });
  } catch (err) {
    return toErrorResponse(err);
  }
}
