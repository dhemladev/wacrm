import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { dispatchConversationAssigned } from '@/lib/automations/engine'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

/**
 * Fire the `conversation_assigned` automation trigger after an agent
 * assigns a conversation in the inbox (the assignment itself is a
 * direct, RLS-checked row update in the browser).
 *
 * Body: `{ conversation_id }`. The agent is read from the row, not the
 * request, so a caller can only fire the trigger for what the
 * conversation is really assigned to — and only in its own account.
 */
export async function POST(request: Request) {
  let accountId: string
  let userId: string
  let supabase: Awaited<ReturnType<typeof requireRole>>['supabase']
  try {
    const ctx = await requireRole('agent')
    accountId = ctx.accountId
    userId = ctx.userId
    supabase = ctx.supabase
  } catch (err) {
    return toErrorResponse(err)
  }

  const limit = checkRateLimit(`automation-trigger:${userId}`, RATE_LIMITS.automationTrigger)
  if (!limit.success) return rateLimitResponse(limit)

  const body = await request.json().catch(() => null)
  const conversationId = typeof body?.conversation_id === 'string' ? body.conversation_id : ''
  if (!conversationId) {
    return NextResponse.json({ error: 'conversation_id required' }, { status: 400 })
  }

  const { data: conv, error } = await supabase
    .from('conversations')
    .select('assigned_agent_id')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) return NextResponse.json({ error: 'lookup failed' }, { status: 500 })
  if (!conv) return NextResponse.json({ error: 'not found' }, { status: 404 })

  const agentId = (conv as { assigned_agent_id: string | null }).assigned_agent_id
  if (!agentId) return NextResponse.json({ ok: true, dispatched: false })

  await dispatchConversationAssigned({ accountId, conversationId, agentId })
  return NextResponse.json({ ok: true, dispatched: true })
}
