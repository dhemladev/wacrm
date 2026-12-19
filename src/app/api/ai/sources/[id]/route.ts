import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { crawlWebsiteSource } from '@/lib/ai/knowledge-sources'
import { sourcesAdmin } from '@/lib/ai/sources-api'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

type Params = { params: Promise<{ id: string }> }

/** POST /api/ai/sources/:id: re-crawl now. PATCH { auto_recrawl }. */
export async function POST(_request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sourcesAdmin()
    if (denied) return denied
    const { id } = await params
    const result = await crawlWebsiteSource(supabaseAdmin(), ctx.accountId, id)
    return NextResponse.json(result, { status: result.ok ? 200 : 422 })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sourcesAdmin()
    if (denied) return denied
    const { id } = await params
    const body = (await request.json().catch(() => null)) as { auto_recrawl?: unknown } | null
    await supabaseAdmin()
      .from('ai_knowledge_sources')
      .update({ auto_recrawl: body?.auto_recrawl === true })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE /api/ai/sources/:id: removes the source and its pages from the knowledge base. */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sourcesAdmin()
    if (denied) return denied
    const { id } = await params
    await supabaseAdmin().from('ai_knowledge_sources').delete().eq('id', id).eq('account_id', ctx.accountId)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
