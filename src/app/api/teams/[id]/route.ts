import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { parseTeamInput } from '@/lib/teams/validate'
import { dbError, teamsAdmin } from '@/lib/teams/api'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/** PATCH /api/teams/:id: settings and the full member list (admins). */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await teamsAdmin()
    if (denied) return denied
    const { id } = await params
    const parsed = parseTeamInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const db = supabaseAdmin()
    const { members, ...team } = parsed.value
    const { data, error } = await db
      .from('teams')
      .update({ ...team, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id')
    if (error) return dbError(error.message)
    if (!data || data.length === 0) return NextResponse.json({ error: 'Team not found.' }, { status: 404 })

    const { data: current } = await db.from('team_members').select('user_id').eq('team_id', id)
    const keep = new Set(members.map((m) => m.user_id))
    const remove = ((current ?? []) as { user_id: string }[]).map((m) => m.user_id).filter((u) => !keep.has(u))
    if (remove.length > 0) await db.from('team_members').delete().eq('team_id', id).in('user_id', remove)
    if (members.length > 0) {
      const { error: mErr } = await db
        .from('team_members')
        .upsert(members.map((m) => ({ ...m, team_id: id, account_id: ctx.accountId })), { onConflict: 'team_id,user_id' })
      if (mErr) return dbError(mErr.message)
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** DELETE /api/teams/:id: chats keep their agent; they just leave the team. */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await teamsAdmin()
    if (denied) return denied
    const { id } = await params
    const { error } = await supabaseAdmin().from('teams').delete().eq('id', id).eq('account_id', ctx.accountId)
    if (error) return dbError(error.message)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
