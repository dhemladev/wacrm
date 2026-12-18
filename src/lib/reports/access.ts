// Telesure R6: who can see which report (server-only).
import { NextResponse } from 'next/server';
import { can, getCurrentAccount, type AccountContext } from '@/lib/auth/account';
import { accountHasFeature } from '@/lib/platform/features';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { REPORT_TABS, workspaceTimeZone, type ReportFilters, type ReportTab } from './data';
import { resolveRange, type ReportRange } from './range';
import { isUuid } from '@/lib/teams/validate';

export interface ReportRequest {
  ctx: AccountContext;
  /** Full reports (owners, admins, or a custom role with reports_view). */
  full: boolean;
  tab: ReportTab;
  range: ReportRange;
  timeZone: string;
  filters: ReportFilters;
}

/** Parse the query and check access. Returns the request, or a response to send. */
export async function reportRequest(request: Request): Promise<ReportRequest | NextResponse> {
  const ctx = await getCurrentAccount();
  if (!(await accountHasFeature(ctx.accountId, 'reports'))) {
    return NextResponse.json({ error: 'Reports are not included in your plan.' }, { status: 403 });
  }
  const url = new URL(request.url);
  const tab = (REPORT_TABS as readonly string[]).includes(url.searchParams.get('tab') ?? '')
    ? (url.searchParams.get('tab') as ReportTab)
    : 'conversations';
  const full = ctx.role === 'owner' || ctx.role === 'admin' || (await can(ctx, 'reports_view'));
  if (!full && tab !== 'agents') {
    return NextResponse.json({ error: 'Ask an admin for access to workspace reports.', own_only: true }, { status: 403 });
  }
  const timeZone = await workspaceTimeZone(supabaseAdmin(), ctx.accountId);
  const range = resolveRange(
    { range: url.searchParams.get('range'), from: url.searchParams.get('from'), to: url.searchParams.get('to') },
    timeZone,
  );
  const number = url.searchParams.get('number');
  const team = url.searchParams.get('team');
  return {
    ctx,
    full,
    tab,
    range,
    timeZone,
    filters: { configId: isUuid(number) ? number : null, teamId: isUuid(team) ? team : null },
  };
}
