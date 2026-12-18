import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { isUuid } from '@/lib/teams/validate'
import { teamsAdmin } from '@/lib/teams/api'

export const dynamic = 'force-dynamic'

/**
 * PUT /api/teams/defaults  { default_team_id, numbers: { [configId]: teamId | null } }
 * Where new chats go: per WhatsApp number, else the workspace default.
 */
export async function PUT(request: Request) {
  try {
    const { ctx, denied } = await teamsAdmin()
    if (denied) return denied
    const body = ((await request.json().catch(() => null)) ?? {}) as { default_team_id?: unknown; numbers?: unknown }
    const db = supabaseAdmin()
    const { data: teams } = await db.from('teams').select('id').eq('account_id', ctx.accountId)
    const valid = new Set(((teams ?? []) as { id: string }[]).map((t) => t.id))
    const pick = (v: unknown): string | null | 'bad' => (v === null || v === '' || v === undefined ? null : isUuid(v) && valid.has(v) ? v : 'bad')

    const acct = pick(body.default_team_id)
    if (acct === 'bad') return NextResponse.json({ error: 'Unknown team.' }, { status: 400 })
    await db.from('accounts').update({ default_team_id: acct }).eq('id', ctx.accountId)

    const numbers = body.numbers && typeof body.numbers === 'object' ? (body.numbers as Record<string, unknown>) : {}
    for (const [configId, teamId] of Object.entries(numbers)) {
      const t = pick(teamId)
      if (t === 'bad' || !isUuid(configId)) return NextResponse.json({ error: 'Unknown team or number.' }, { status: 400 })
      await db.from('whatsapp_config').update({ default_team_id: t }).eq('id', configId).eq('account_id', ctx.accountId)
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
