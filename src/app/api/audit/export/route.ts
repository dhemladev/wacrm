import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { csvResponse, toCsv } from '@/lib/csv/csv';

export const dynamic = 'force-dynamic';

/** GET /api/audit/export?from=&to=  (owner/admin): the audit log as CSV (max 50,000 rows). */
export async function GET(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin');
    const limit = checkRateLimit(`audit-export:${userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);
    const url = new URL(request.url);
    const from = Date.parse(url.searchParams.get('from') ?? '') || Date.now() - 90 * 86_400_000;
    const to = Date.parse(url.searchParams.get('to') ?? '') || Date.now();
    const db = supabaseAdmin();
    const { data, error } = await db
      .from('audit_log')
      .select('created_at, actor_user_id, actor_label, action, target_type, target_id, summary, details, ip')
      .eq('account_id', accountId)
      .gte('created_at', new Date(from).toISOString())
      .lte('created_at', new Date(to).toISOString())
      .order('created_at', { ascending: false })
      .limit(50_000);
    if (error) throw error;
    const ids = [...new Set((data ?? []).map((r) => r.actor_user_id).filter(Boolean))] as string[];
    const { data: people } = ids.length
      ? await db.from('profiles').select('user_id, full_name, email').in('user_id', ids)
      : { data: [] };
    const name = new Map(((people ?? []) as { user_id: string; full_name: string | null; email: string | null }[]).map((p) => [p.user_id, p.full_name || p.email || p.user_id]));
    const csv = toCsv(
      ['Time (UTC)', 'Who', 'Action', 'Item type', 'Item', 'Item id', 'Changed', 'IP'],
      (data ?? []).map((r) => [
        r.created_at,
        r.actor_user_id ? name.get(r.actor_user_id) ?? r.actor_user_id : r.actor_label ?? 'System',
        r.action,
        r.target_type,
        r.summary,
        r.target_id,
        ((r.details as { changed?: string[] } | null)?.changed ?? []).join(' '),
        r.ip,
      ]),
    );
    return csvResponse(csv, `audit-log-${new Date().toISOString().slice(0, 10)}.csv`);
  } catch (err) {
    return toErrorResponse(err);
  }
}

