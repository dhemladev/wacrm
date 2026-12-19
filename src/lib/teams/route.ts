// ============================================================
// Telesure R6: team routing (server-only, service-role client).
//
// routeConversation() runs on each inbound message to an unassigned
// chat: it puts the chat in its team (number's team, else workspace's)
// and assigns an agent by the team's rule. When nobody is free the
// chat waits in the team queue; runTeamQueueSweep() (cron) and the next
// inbound message try again.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { derivePresence, type StoredPresence } from '@/lib/presence';
import { isOpenAt, normaliseWeekly } from '@/lib/support/hours';
import { accountHasFeature } from '@/lib/platform/features';
import { pickTeamAgent, resolveTeamId, type TeamCandidate, type TeamRules } from './pick';

const ASSIGNABLE = ['owner', 'admin', 'agent'];

interface TeamRow extends TeamRules {
  id: string;
  account_id: string;
}

async function workspaceTimeZone(db: SupabaseClient, accountId: string): Promise<string> {
  const { data } = await db.from('account_support_settings').select('timezone').eq('account_id', accountId).maybeSingle();
  return (data as { timezone?: string } | null)?.timezone || 'Asia/Kolkata';
}

/** Team members who could take chats, with load, presence and hours. */
export async function loadTeamCandidates(db: SupabaseClient, team: TeamRow, now = Date.now()): Promise<TeamCandidate[]> {
  const { data: members } = await db.from('team_members').select('user_id, weekly').eq('team_id', team.id);
  const rows = (members ?? []) as { user_id: string; weekly: unknown }[];
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.user_id);
  const [{ data: profiles }, { data: presence }, timezone] = await Promise.all([
    db.from('profiles').select('user_id, account_role').eq('account_id', team.account_id).in('user_id', ids),
    db.from('member_presence').select('user_id, status, last_seen_at').eq('account_id', team.account_id).in('user_id', ids),
    workspaceTimeZone(db, team.account_id),
  ]);
  const active = new Set(
    ((profiles ?? []) as { user_id: string; account_role: string }[]).filter((p) => ASSIGNABLE.includes(p.account_role)).map((p) => p.user_id),
  );
  const seen = new Map(((presence ?? []) as { user_id: string; status: StoredPresence; last_seen_at: string }[]).map((p) => [p.user_id, p]));
  const at = new Date(now);
  return Promise.all(
    rows
      .filter((r) => active.has(r.user_id))
      .map(async (r) => {
        const { count } = await db
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', team.account_id)
          .eq('assigned_agent_id', r.user_id)
          .in('status', ['open', 'pending']);
        const p = seen.get(r.user_id);
        const weekly = r.weekly ? normaliseWeekly(r.weekly) : null;
        const hasHours = weekly ? Object.values(weekly).some((v) => (v?.length ?? 0) > 0) : false;
        return {
          userId: r.user_id,
          load: count ?? 0,
          online: derivePresence(p?.status, p?.last_seen_at, now) === 'online',
          inHours: weekly && hasHours ? isOpenAt({ timezone, hours_enabled: true, weekly, holidays: [] }, at) : true,
        };
      }),
  );
}

/** Assign an agent of the team to an unassigned chat. Returns the agent, or null when it stays queued. */
async function assignFromTeam(db: SupabaseClient, team: TeamRow, conversationId: string): Promise<string | null> {
  const agent = pickTeamAgent(team, await loadTeamCandidates(db, team));
  if (!agent) return null;
  // Atomic: only if still unassigned (another tick or a person may have taken it).
  const { data: claimed } = await db
    .from('conversations')
    .update({ assigned_agent_id: agent })
    .eq('id', conversationId)
    .eq('account_id', team.account_id)
    .is('assigned_agent_id', null)
    .select('id');
  if (!claimed || claimed.length === 0) return null;
  if (team.routing === 'round_robin') await db.from('teams').update({ rr_cursor: agent }).eq('id', team.id);
  const { dispatchConversationAssigned } = await import('@/lib/automations/engine');
  await dispatchConversationAssigned({ accountId: team.account_id, conversationId, agentId: agent });
  return agent;
}

async function loadTeam(db: SupabaseClient, accountId: string, teamId: string): Promise<TeamRow | null> {
  const { data } = await db
    .from('teams')
    .select('id, account_id, routing, only_online, max_open_per_agent, rr_cursor')
    .eq('id', teamId)
    .eq('account_id', accountId)
    .maybeSingle();
  return (data as TeamRow | null) ?? null;
}

/**
 * Inbound hook. Never throws: routing must not block message handling.
 * `configId` is the receiving number; its default team wins over the workspace's.
 */
export async function routeConversation(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; configId?: string | null },
): Promise<{ teamId: string | null; agentId: string | null }> {
  try {
    const { data: conv } = await db
      .from('conversations')
      .select('id, team_id, assigned_agent_id, status, ai_autoreply_disabled, ai_reply_count')
      .eq('id', args.conversationId)
      .eq('account_id', args.accountId)
      .maybeSingle();
    const c = conv as { team_id: string | null; assigned_agent_id: string | null; status: string; ai_autoreply_disabled?: boolean; ai_reply_count?: number } | null;
    if (!c || c.assigned_agent_id) return { teamId: c?.team_id ?? null, agentId: c?.assigned_agent_id ?? null };

    let numberTeamId: string | null = null;
    if (!c.team_id && args.configId) {
      const { data: num } = await db
        .from('whatsapp_config')
        .select('default_team_id')
        .eq('id', args.configId)
        .eq('account_id', args.accountId)
        .maybeSingle();
      numberTeamId = (num as { default_team_id?: string | null } | null)?.default_team_id ?? null;
    }
    let accountTeamId: string | null = null;
    if (!c.team_id && !numberTeamId) {
      const { data: acct } = await db.from('accounts').select('default_team_id').eq('id', args.accountId).maybeSingle();
      accountTeamId = (acct as { default_team_id?: string | null } | null)?.default_team_id ?? null;
    }
    const teamId = resolveTeamId(c, numberTeamId, accountTeamId);
    if (!teamId) return { teamId: null, agentId: null };
    if (!(await accountHasFeature(args.accountId, 'teams'))) return { teamId: null, agentId: null };

    const team = await loadTeam(db, args.accountId, teamId);
    if (!team) return { teamId: null, agentId: null };
    if (!c.team_id) await db.from('conversations').update({ team_id: team.id }).eq('id', args.conversationId);
    // The AI agent answers first: keep the chat in the team queue and let
    // the AI hand-off assign it (an assigned chat never gets AI replies).
    if (!c.ai_autoreply_disabled && (await aiAnswersFirst(db, args.accountId, c.ai_reply_count ?? 0))) return { teamId: team.id, agentId: null };
    const agentId = await assignFromTeam(db, team, args.conversationId);
    return { teamId: team.id, agentId };
  } catch (err) {
    console.error('[teams] routing failed:', err);
    return { teamId: null, agentId: null };
  }
}

/**
 * True when the workspace's AI agent will answer this chat (same gates as
 * dispatchInboundToAiReply): AI on with auto-reply, on the plan, no active
 * message automations, and the chat under its AI reply cap.
 */
async function aiAnswersFirst(db: SupabaseClient, accountId: string, replyCount = 0): Promise<boolean> {
  const { data } = await db
    .from('ai_configs')
    .select('is_active, auto_reply_enabled, auto_reply_max_per_conversation')
    .eq('account_id', accountId)
    .maybeSingle();
  const row = data as { is_active?: boolean; auto_reply_enabled?: boolean; auto_reply_max_per_conversation?: number } | null;
  if (!row?.is_active || !row.auto_reply_enabled) return false;
  if (typeof row.auto_reply_max_per_conversation === 'number' && replyCount >= row.auto_reply_max_per_conversation) return false;
  const { data: responders } = await db
    .from('automations')
    .select('id')
    .eq('account_id', accountId)
    .eq('is_active', true)
    .in('trigger_type', ['new_message_received', 'keyword_match'])
    .limit(1);
  if (responders && responders.length > 0) return false;
  return accountHasFeature(accountId, 'ai');
}

export class TransferError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Move a chat to a team (inbox transfer, automation, chatbot hand-off) and assign by its rule. */
export async function transferToTeam(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; teamId: string },
): Promise<{ agentId: string | null }> {
  if (!(await accountHasFeature(args.accountId, 'teams'))) throw new TransferError('Teams are not included in your plan.', 403);
  const team = await loadTeam(db, args.accountId, args.teamId);
  if (!team) throw new TransferError('Team not found.', 404);
  const { data: moved } = await db
    .from('conversations')
    .update({ team_id: team.id, assigned_agent_id: null })
    .eq('id', args.conversationId)
    .eq('account_id', args.accountId)
    .select('id');
  if (!moved || moved.length === 0) throw new TransferError('Chat not found.', 404);
  return { agentId: await assignFromTeam(db, team, args.conversationId) };
}

/** AI hand-off: assign a chat in a team by the team's rule. Never throws. */
export async function assignTeamChat(db: SupabaseClient, accountId: string, conversationId: string): Promise<string | null> {
  try {
    const { data } = await db.from('conversations').select('team_id').eq('id', conversationId).eq('account_id', accountId).maybeSingle();
    const teamId = (data as { team_id?: string | null } | null)?.team_id;
    if (!teamId || !(await accountHasFeature(accountId, 'teams'))) return null;
    const team = await loadTeam(db, accountId, teamId);
    return team ? await assignFromTeam(db, team, conversationId) : null;
  } catch (err) {
    console.error('[teams] hand-off assignment failed:', err);
    return null;
  }
}

/** Cron: give queued team chats to agents who became free. */
export async function runTeamQueueSweep(db: SupabaseClient, limit = 200): Promise<number> {
  const { data: queued } = await db
    .from('conversations')
    .select('id, account_id, team_id, ai_autoreply_disabled, ai_reply_count')
    .is('assigned_agent_id', null)
    .not('team_id', 'is', null)
    .neq('status', 'closed')
    .order('last_message_at', { ascending: true, nullsFirst: false })
    .limit(limit);
  const rows = (queued ?? []) as { id: string; account_id: string; team_id: string; ai_autoreply_disabled?: boolean; ai_reply_count?: number }[];
  const teams = new Map<string, TeamRow | null>();
  const allowed = new Map<string, boolean>();
  const aiFirst = new Map<string, boolean>();
  let assigned = 0;
  for (const r of rows) {
    if (!allowed.has(r.account_id)) allowed.set(r.account_id, await accountHasFeature(r.account_id, 'teams'));
    if (!allowed.get(r.account_id)) continue;
    // Chats the AI agent is still answering wait for its hand-off.
    if (!r.ai_autoreply_disabled) {
      if (!aiFirst.has(r.account_id)) aiFirst.set(r.account_id, await aiAnswersFirst(db, r.account_id));
      // Workspace-level gates first (cached), then this chat's own reply cap.
      if (aiFirst.get(r.account_id) && (await aiAnswersFirst(db, r.account_id, r.ai_reply_count ?? 0))) continue;
    }
    if (!teams.has(r.team_id)) teams.set(r.team_id, await loadTeam(db, r.account_id, r.team_id));
    const team = teams.get(r.team_id);
    if (!team || team.routing === 'manual') continue;
    const agent = await assignFromTeam(db, team, r.id);
    if (agent) {
      assigned++;
      if (team.routing === 'round_robin') team.rr_cursor = agent;
    }
  }
  return assigned;
}
