import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { encrypt } from '@/lib/whatsapp/encryption';
import { verifyConnection } from '@/lib/crm/connect';
import { CRM_PROVIDERS, CrmError, type CrmProvider } from '@/lib/crm/types';

export const dynamic = 'force-dynamic';

const COLUMNS = 'id, provider, display_name, settings, status, last_sync_at, last_error, synced_count, created_at';

/** GET /api/integrations/crm  (any member): connected CRMs and waiting jobs, no keys. */
export async function GET() {
  try {
    const { accountId } = await requireRole('viewer');
    const db = supabaseAdmin();
    const { data, error } = await db
      .from('crm_connections')
      .select(COLUMNS)
      .eq('account_id', accountId)
      .neq('status', 'disconnected');
    if (error) throw error;
    const rows = await Promise.all(
      (data ?? []).map(async (c: { id: string }) => {
        const { count } = await db.from('crm_sync_queue').select('id', { count: 'exact', head: true }).eq('connection_id', c.id);
        return { ...c, pending: count ?? 0 };
      }),
    );
    return NextResponse.json({ connections: rows });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/integrations/crm  (owner/admin)
 * Body: { provider, ...keys }. Keys are checked with a live call, then
 * stored encrypted. Reconnecting replaces the old keys.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    if (!(await accountHasFeature(accountId, 'crm_integrations'))) {
      return NextResponse.json({ error: 'CRM sync is not included in your plan. Contact Telesure to upgrade.' }, { status: 403 });
    }
    const limit = checkRateLimit(`crm-connect:${accountId}`, RATE_LIMITS.storeConnect);
    if (!limit.success) return rateLimitResponse(limit);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const provider = body.provider as CrmProvider;
    if (!CRM_PROVIDERS.includes(provider)) return NextResponse.json({ error: 'Pick a CRM.' }, { status: 400 });

    let verified;
    try {
      verified = await verifyConnection(provider, body);
    } catch (err) {
      const message = err instanceof CrmError ? err.message : 'Could not reach the CRM. Try again.';
      return NextResponse.json({ error: message }, { status: 400 });
    }

    const db = supabaseAdmin();
    const { data: conn, error } = await db
      .from('crm_connections')
      .upsert(
        {
          account_id: accountId,
          provider,
          display_name: verified.displayName.slice(0, 200),
          settings: verified.settings,
          status: 'active',
          last_error: null,
          created_by: userId,
        },
        { onConflict: 'account_id,provider' },
      )
      .select(COLUMNS)
      .single();
    if (error) {
      if (error.code === 'P0001') return NextResponse.json({ error: error.message }, { status: 403 });
      throw error;
    }
    const { error: secErr } = await db.from('crm_connection_secrets').upsert({
      connection_id: conn.id,
      credentials_enc: encrypt(JSON.stringify(verified.credentials)),
      access_token_enc: verified.accessToken ? encrypt(verified.accessToken.token) : null,
      access_token_expires_at: verified.accessToken?.expiresAt.toISOString() ?? null,
      updated_at: new Date().toISOString(),
    });
    if (secErr) throw secErr;
    return NextResponse.json({ connection: { ...conn, pending: 0 } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
