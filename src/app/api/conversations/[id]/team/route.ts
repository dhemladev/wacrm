import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { transferToTeam, TransferError } from '@/lib/teams/route'
import { writeAudit } from '@/lib/audit/write'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ id: string }> }

/**
 * POST /api/conversations/:id/team  { team_id }
 * Telesure R6: move a chat to a team; the team's rule picks the agent
 * (or it waits in the team queue). The caller must be able to edit the chat.
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent')
    const { id } = await params
    const body = (await request.json().catch(() => null)) as { team_id?: unknown } | null
    const teamId = typeof body?.team_id === 'string' ? body.team_id : ''
    if (!teamId) return NextResponse.json({ error: 'Choose a team.' }, { status: 400 })

    // RLS check: the caller must see this chat (their own, all chats, or
    // their team's queue). The service-role transfer below does the work.
    const { data: visible } = await supabase.from('conversations').select('id, team_id').eq('id', id).maybeSingle()
    if (!visible) return NextResponse.json({ error: 'Chat not found.' }, { status: 404 })

    const db = supabaseAdmin()
    const { agentId } = await transferToTeam(db, { accountId, conversationId: id, teamId })
    await writeAudit(db, {
      accountId,
      actorId: userId,
      action: 'conversation.team_transfer',
      targetType: 'conversation',
      targetId: id,
      summary: agentId ? 'Moved to a team and assigned' : 'Moved to a team queue',
      details: { from_team: (visible as { team_id: string | null }).team_id, to_team: teamId, agent: agentId },
    })
    return NextResponse.json({ ok: true, team_id: teamId, assigned_agent_id: agentId })
  } catch (err) {
    if (err instanceof TransferError) return NextResponse.json({ error: err.message }, { status: err.status })
    return toErrorResponse(err)
  }
}
