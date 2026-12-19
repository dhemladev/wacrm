import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { importPdfSource, MAX_SOURCES, PDF_MAX_BYTES } from '@/lib/ai/knowledge-sources'
import { sourcesAdmin } from '@/lib/ai/sources-api'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/** POST /api/ai/sources/pdf (multipart "file"): add a PDF's text to the knowledge base (admins). */
export async function POST(request: Request) {
  try {
    const { ctx, denied } = await sourcesAdmin()
    if (denied) return denied
    const limit = checkRateLimit(`ai-kb:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    const form = await request.formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a PDF file.' }, { status: 400 })
    if (file.size > PDF_MAX_BYTES) return NextResponse.json({ error: 'The PDF is larger than 10 MB.' }, { status: 413 })
    const db = supabaseAdmin()
    const { count } = await db.from('ai_knowledge_sources').select('id', { count: 'exact', head: true }).eq('account_id', ctx.accountId)
    if ((count ?? 0) >= MAX_SOURCES) return NextResponse.json({ error: `Up to ${MAX_SOURCES} sources.` }, { status: 400 })
    try {
      const r = await importPdfSource(db, ctx.accountId, ctx.userId, file.name, new Uint8Array(await file.arrayBuffer()))
      return NextResponse.json({ ok: true, ...r })
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : 'Import failed.' }, { status: 422 })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
