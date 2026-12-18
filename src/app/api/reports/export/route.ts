import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { loadReport, type AgentRow } from '@/lib/reports/data'
import { reportRequest } from '@/lib/reports/access'
import { reportCsvRows } from '@/lib/reports/csv'
import { clientIp, csvResponse, toCsv } from '@/lib/csv/csv'
import { writeAudit } from '@/lib/audit/write'

export const dynamic = 'force-dynamic'

/** GET /api/reports/export?tab=…  CSV of the same data the page shows (audited). */
export async function GET(request: Request) {
  try {
    const r = await reportRequest(request)
    if (r instanceof NextResponse) return r
    const db = supabaseAdmin()
    let data = await loadReport(db, r.ctx.accountId, r.tab, r.range, r.timeZone, r.filters)
    if (!r.full && r.tab === 'agents') data = (data as AgentRow[]).filter((a) => a.user_id === r.ctx.userId)
    const { header, rows } = reportCsvRows(r.tab, data)
    await writeAudit(db, {
      accountId: r.ctx.accountId,
      actorId: r.ctx.userId,
      action: 'report.exported',
      targetType: 'report',
      targetId: r.tab,
      summary: `Exported ${r.tab} report ${r.range.fromDate} to ${r.range.toDate}`,
      details: { rows: rows.length },
      ip: clientIp(request),
    })
    return csvResponse(toCsv(header, rows), `${r.tab}-report-${r.range.fromDate}-to-${r.range.toDate}.csv`)
  } catch (err) {
    return toErrorResponse(err)
  }
}
