// Telesure R6: choose the agent for a team chat (pure, unit-tested).

export type TeamRouting = 'least_busy' | 'round_robin' | 'manual';

export interface TeamRules {
  routing: TeamRouting;
  only_online: boolean;
  max_open_per_agent: number | null;
  rr_cursor: string | null;
}

export interface TeamCandidate {
  userId: string;
  /** Open + pending chats assigned to them. */
  load: number;
  online: boolean;
  /** Inside their working hours (true when they have none set). */
  inHours: boolean;
}

/** Who may take a new chat right now. */
export function eligibleCandidates(team: TeamRules, candidates: readonly TeamCandidate[]): TeamCandidate[] {
  return candidates.filter(
    (c) =>
      c.inHours &&
      (!team.only_online || c.online) &&
      (team.max_open_per_agent === null || c.load < team.max_open_per_agent),
  );
}

/**
 * least_busy: fewest open chats (ties: alphabetical id, so it rotates as
 * loads even out). round_robin: next id after the cursor, wrapping.
 * manual: nobody (the chat waits in the team queue).
 */
export function pickTeamAgent(team: TeamRules, candidates: readonly TeamCandidate[]): string | null {
  if (team.routing === 'manual') return null;
  const pool = eligibleCandidates(team, candidates).sort((a, b) => a.userId.localeCompare(b.userId));
  if (pool.length === 0) return null;
  if (team.routing === 'round_robin') {
    const next = team.rr_cursor ? pool.find((c) => c.userId.localeCompare(team.rr_cursor!) > 0) : undefined;
    return (next ?? pool[0]).userId;
  }
  let best = pool[0];
  for (const c of pool) if (c.load < best.load) best = c;
  return best.userId;
}

/** Team a new chat goes to: the number's team, else the workspace's. */
export function resolveTeamId(conv: { team_id: string | null }, numberTeamId: string | null, accountTeamId: string | null): string | null {
  return conv.team_id ?? numberTeamId ?? accountTeamId ?? null;
}
