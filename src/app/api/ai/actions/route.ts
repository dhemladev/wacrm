import { NextResponse } from 'next/server'
import { randomBytes } from 'node:crypto'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountHasFeature } from '@/lib/platform/features'
import { encrypt } from '@/lib/whatsapp/encryption'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { parseActionSettings, parseCustomParams } from '@/lib/ai/tools/actions'

export const dynamic = 'force-dynamic'

const NAME_RE = /^[a-z][a-z0-9_]{1,39}$/
const RESERVED = new Set(['lookup_order', 'save_lead', 'add_tag', 'move_deal_stage', 'hand_off'])

/** GET /api/ai/actions: action switches, allowed tags/stages, custom actions (admins). */
export async function GET() {
  try {
    const { accountId } = await requireRole('admin')
    const db = supabaseAdmin()
    const [cfg, custom, tags, stages, enabled] = await Promise.all([
      db.from('ai_configs').select('actions').eq('account_id', accountId).maybeSingle(),
      db.from('ai_actions').select('id, name, description, params, url, enabled, created_at').eq('account_id', accountId).order('created_at'),
      db.from('tags').select('id, name').eq('account_id', accountId).order('name'),
      db.from('pipeline_stages').select('id, name, position, pipelines!inner(id, name, account_id)').eq('pipelines.account_id', accountId).order('position'),
      accountHasFeature(accountId, 'ai_actions'),
    ])
    return NextResponse.json({
      enabled,
      configured: Boolean(cfg.data),
      settings: parseActionSettings((cfg.data as { actions?: unknown } | null)?.actions),
      custom: custom.data ?? [],
      tags: tags.data ?? [],
      stages: ((stages.data ?? []) as { id: string; name: string; pipelines: { name: string } | { name: string }[] }[]).map((s) => {
        const p = Array.isArray(s.pipelines) ? s.pipelines[0] : s.pipelines
        return { id: s.id, label: `${p?.name ?? ''} › ${s.name}` }
      }),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PUT /api/ai/actions { settings }: save the built-in action switches. */
export async function PUT(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    if (!(await accountHasFeature(accountId, 'ai_actions'))) {
      return NextResponse.json({ error: 'AI actions are not included in your plan.' }, { status: 403 })
    }
    const body = (await request.json().catch(() => null)) as { settings?: unknown } | null
    const settings = parseActionSettings(body?.settings)
    const { data, error } = await supabaseAdmin().from('ai_configs').update({ actions: settings }).eq('account_id', accountId).select('account_id')
    if (error) return NextResponse.json({ error: 'Could not save.' }, { status: 500 })
    if (!data || data.length === 0) return NextResponse.json({ error: 'Set up the AI agent first.' }, { status: 400 })
    return NextResponse.json({ ok: true, settings })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/ai/actions { name, description, params, url }: add a custom webhook action. The secret is shown once. */
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    if (!(await accountHasFeature(accountId, 'ai_actions'))) {
      return NextResponse.json({ error: 'AI actions are not included in your plan.' }, { status: 403 })
    }
    const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const name = typeof b.name === 'string' ? b.name.trim() : ''
    const description = typeof b.description === 'string' ? b.description.trim() : ''
    const url = typeof b.url === 'string' ? b.url.trim() : ''
    if (!NAME_RE.test(name) || RESERVED.has(name)) {
      return NextResponse.json({ error: 'Name: lower-case letters, digits and _, e.g. check_appointment.' }, { status: 400 })
    }
    if (description.length < 5 || description.length > 500) {
      return NextResponse.json({ error: 'Describe when the AI should use it (5–500 characters).' }, { status: 400 })
    }
    if (!/^https:\/\//i.test(url) || !(await isDeliverableUrl(url).catch(() => false))) {
      return NextResponse.json({ error: 'The URL must be a public https:// address.' }, { status: 400 })
    }
    const params = parseCustomParams(b.params ?? [])
    if (!params.ok) return NextResponse.json({ error: params.error }, { status: 400 })
    const db = supabaseAdmin()
    const { count } = await db.from('ai_actions').select('id', { count: 'exact', head: true }).eq('account_id', accountId)
    if ((count ?? 0) >= 20) return NextResponse.json({ error: 'Up to 20 custom actions.' }, { status: 400 })
    const secret = `whsec_${randomBytes(24).toString('hex')}`
    const { data, error } = await db
      .from('ai_actions')
      .insert({ account_id: accountId, name, description, params: params.value, url, secret_encrypted: encrypt(secret) })
      .select('id')
      .single()
    if (error) {
      if (/ai_actions_name/.test(error.message)) return NextResponse.json({ error: 'An action with that name already exists.' }, { status: 409 })
      return NextResponse.json({ error: 'Could not save the action.' }, { status: 500 })
    }
    return NextResponse.json({ ok: true, id: (data as { id: string }).id, secret })
  } catch (err) {
    return toErrorResponse(err)
  }
}
