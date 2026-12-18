import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { hasMinRole } from '@/lib/auth/roles'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountHasFeature } from '@/lib/platform/features'
import { parseTeamInput } from '@/lib/teams/validate'
import { dbError, teamsAdmin } from '@/lib/teams/api'

export const dynamic = 'force-dynamic'

/** GET /api/teams: teams with members, plus the people, numbers and defaults to choose from. */
export async function GET() {
  try {
    const { accountId, role } = await getCurrentAccount()
    const db = supabaseAdmin()
    const [teams, members, people, numbers, account, enabled] = await Promise.all([
      db.from('teams').select('id, name, routing, only_online, max_open_per_agent').eq('account_id', accountId).order('name'),
      db.from('team_members').select('team_id, user_id, weekly').eq('account_id', accountId),
      db.from('profiles').select('user_id, full_name, account_role').eq('account_id', accountId).order('full_name'),
      db.from('whatsapp_config').select('id, label, display_phone, phone_number_id, is_default, default_team_id').eq('account_id', accountId),
      db.from('accounts').select('default_team_id').eq('id', accountId).maybeSingle(),
      accountHasFeature(accountId, 'teams'),
    ])
    const byTeam = new Map<string, { user_id: string; weekly: unknown }[]>()
    for (const m of (members.data ?? []) as { team_id: string; user_id: string; weekly: unknown }[]) {
      byTeam.set(m.team_id, [...(byTeam.get(m.team_id) ?? []), { user_id: m.user_id, weekly: m.weekly }])
    }
    return NextResponse.json({
      enabled,
      can_edit: hasMinRole(role, 'admin'),
      teams: ((teams.data ?? []) as { id: string }[]).map((t) => ({ ...t, members: byTeam.get(t.id) ?? [] })),
      people: ((people.data ?? []) as { user_id: string; full_name: string | null; account_role: string }[]).filter(
        (p) => p.account_role !== 'viewer',
      ),
      numbers: numbers.data ?? [],
      default_team_id: (account.data as { default_team_id?: string | null } | null)?.default_team_id ?? null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST /api/teams: create a team (admins). */
export async function POST(request: Request) {
  try {
    const { ctx, denied } = await teamsAdmin()
    if (denied) return denied
    const parsed = parseTeamInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const db = supabaseAdmin()
    const { members, ...team } = parsed.value
    const { data, error } = await db.from('teams').insert({ ...team, account_id: ctx.accountId }).select('id').single()
    if (error || !data) return dbError(error?.message)
    if (members.length > 0) {
      const { error: mErr } = await db
        .from('team_members')
        .insert(members.map((m) => ({ ...m, team_id: (data as { id: string }).id, account_id: ctx.accountId })))
      if (mErr) {
        await db.from('teams').delete().eq('id', (data as { id: string }).id)
        return dbError(mErr.message)
      }
    }
    return NextResponse.json({ ok: true, id: (data as { id: string }).id })
  } catch (err) {
    return toErrorResponse(err)
  }
}
