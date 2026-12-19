import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { parseCustomParams } from '@/lib/ai/tools/actions'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** PATCH /api/ai/actions/:id { description?, params?, url?, enabled? } */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { accountId } = await requireRole('admin')
    const { id } = await params
    const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (typeof b.enabled === 'boolean') patch.enabled = b.enabled
    if (typeof b.description === 'string') {
      const d = b.description.trim()
      if (d.length < 5 || d.length > 500) return NextResponse.json({ error: 'Describe when the AI should use it (5–500 characters).' }, { status: 400 })
      patch.description = d
    }
    if (typeof b.url === 'string') {
      const url = b.url.trim()
      if (!/^https:\/\//i.test(url) || !(await isDeliverableUrl(url).catch(() => false))) {
        return NextResponse.json({ error: 'The URL must be a public https:// address.' }, { status: 400 })
      }
      patch.url = url
    }
    if (b.params !== undefined) {
      const p = parseCustomParams(b.params)
      if (!p.ok) return NextResponse.json({ error: p.error }, { status: 400 })
      patch.params = p.value
    }
    const { data } = await supabaseAdmin().from('ai_actions').update(patch).eq('id', id).eq('account_id', accountId).select('id')
    if (!data || data.length === 0) return NextResponse.json({ error: 'Action not found.' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { accountId } = await requireRole('admin')
    const { id } = await params
    await supabaseAdmin().from('ai_actions').delete().eq('id', id).eq('account_id', accountId)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
