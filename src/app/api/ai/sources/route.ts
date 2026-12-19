import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { crawlWebsiteSource, MAX_SOURCES } from '@/lib/ai/knowledge-sources'
import { normaliseUrl } from '@/lib/ai/crawl'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { sourcesAdmin } from '@/lib/ai/sources-api'

export const dynamic = 'force-dynamic'
// Crawling up to 50 pages takes a while.
export const maxDuration = 300

/** GET /api/ai/sources: website and PDF sources (any member). */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data } = await supabase
      .from('ai_knowledge_sources')
      .select('id, kind, url, file_name, status, pages, auto_recrawl, last_crawled_at, error, created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
    return NextResponse.json({ sources: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/ai/sources { url, auto_recrawl }: add a website and crawl it now (admins). */
export async function POST(request: Request) {
  try {
    const { ctx, denied } = await sourcesAdmin()
    if (denied) return denied
    const limit = checkRateLimit(`ai-kb:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const body = (await request.json().catch(() => null)) as { url?: unknown; auto_recrawl?: unknown } | null
    const raw = typeof body?.url === 'string' ? body.url.trim() : ''
    const url = normaliseUrl(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (!url || !(await isDeliverableUrl(url).catch(() => false))) {
      return NextResponse.json({ error: 'Enter a public website address, e.g. https://example.com' }, { status: 400 })
    }
    const db = supabaseAdmin()
    const { count } = await db.from('ai_knowledge_sources').select('id', { count: 'exact', head: true }).eq('account_id', ctx.accountId)
    if ((count ?? 0) >= MAX_SOURCES) return NextResponse.json({ error: `Up to ${MAX_SOURCES} sources.` }, { status: 400 })
    const { data: src, error } = await db
      .from('ai_knowledge_sources')
      .insert({ account_id: ctx.accountId, kind: 'website', url, auto_recrawl: body?.auto_recrawl === true, created_by: ctx.userId })
      .select('id')
      .single()
    if (error || !src) return NextResponse.json({ error: 'Could not save the website.' }, { status: 500 })
    const result = await crawlWebsiteSource(db, ctx.accountId, (src as { id: string }).id)
    return NextResponse.json({ id: (src as { id: string }).id, ...result }, { status: result.ok ? 200 : 422 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
