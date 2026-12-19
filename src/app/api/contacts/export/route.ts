import { requirePermission, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { NextResponse } from 'next/server';
import { viewerCanSeePhones } from '@/lib/contacts/phone-mask';
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit';
import { clientIp, csvResponse, toCsv } from '@/lib/csv/csv';

export const dynamic = 'force-dynamic';

const PAGE = 1000;
const MAX = 100_000;

/**
 * GET /api/contacts/export  (agent with "Export contacts", or admin)
 * All contacts with tags and custom fields as CSV. Recorded in the
 * audit log.
 */
export async function GET(request: Request) {
  try {
    const ctx = await requirePermission('contacts_export');
    const limit = checkRateLimit(`contacts-export:${ctx.userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);
    // Telesure R7: no export while numbers are hidden from this user.
    if (!(await viewerCanSeePhones(ctx.supabase, ctx.accountId))) {
      return NextResponse.json({ error: 'Customer numbers are hidden for your role, so contacts cannot be exported. Ask an owner or admin.' }, { status: 403 });
    }
    const db = supabaseAdmin();

    const { data: fields } = await db.from('custom_fields').select('id, field_name').eq('account_id', ctx.accountId).order('field_name');
    const fieldList = (fields ?? []) as { id: string; field_name: string }[];

    type Row = {
      id: string;
      name: string | null;
      phone: string | null;
      email: string | null;
      created_at: string;
      contact_tags: { tags: { name: string } | { name: string }[] | null }[] | null;
      contact_custom_values: { custom_field_id: string; value: string | null }[] | null;
    };
    const rows: Row[] = [];
    for (let offset = 0; offset < MAX; offset += PAGE) {
      const { data, error } = await db
        .from('contacts')
        .select('id, name, phone, email, created_at, contact_tags(tags(name)), contact_custom_values(custom_field_id, value)')
        .eq('account_id', ctx.accountId)
        .order('created_at', { ascending: true })
        .range(offset, offset + PAGE - 1);
      if (error) throw error;
      rows.push(...((data ?? []) as Row[]));
      if (!data || data.length < PAGE) break;
    }

    const csv = toCsv(
      ['Name', 'Phone', 'Email', 'Tags', 'Added at', ...fieldList.map((f) => f.field_name)],
      rows.map((r) => {
        const tags = (r.contact_tags ?? [])
          .flatMap((ct) => (Array.isArray(ct.tags) ? ct.tags : ct.tags ? [ct.tags] : []))
          .map((tg) => tg.name);
        const values = new Map((r.contact_custom_values ?? []).map((v) => [v.custom_field_id, v.value ?? '']));
        return [r.name, r.phone, r.email, tags.join(', '), r.created_at, ...fieldList.map((f) => values.get(f.id) ?? '')];
      }),
    );

    await db.rpc('write_audit', {
      p_account: ctx.accountId,
      p_actor: ctx.userId,
      p_action: 'contacts.exported',
      p_target_type: 'contacts',
      p_target_id: null,
      p_summary: `${rows.length} contacts`,
      p_details: {},
      p_ip: clientIp(request),
    });
    return csvResponse(csv, `contacts-${new Date().toISOString().slice(0, 10)}.csv`);
  } catch (err) {
    return toErrorResponse(err);
  }
}
