import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { loadReport, type AgentRow } from '@/lib/reports/data'
import { reportRequest } from '@/lib/reports/access'

export const dynamic = 'force-dynamic'

/** GET /api/reports?tab=&range=7d|30d|90d|custom&from=&to=&number=&team= */
export async function GET(request: Request) {
  try {
    const r = await reportRequest(request)
    if (r instanceof NextResponse) return r
    let data = await loadReport(supabaseAdmin(), r.ctx.accountId, r.tab, r.range, r.timeZone, r.filters)
    // Without full access an agent sees only their own row.
    if (!r.full && r.tab === 'agents') data = (data as AgentRow[]).filter((a) => a.user_id === r.ctx.userId)
    return NextResponse.json({
      tab: r.tab,
      full: r.full,
      time_zone: r.timeZone,
      range: { preset: r.range.preset, from: r.range.fromDate, to: r.range.toDate },
      data,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
