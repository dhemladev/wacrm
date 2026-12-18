// Telesure R6: request parsing for the teams settings API (pure).
import { normaliseWeekly } from '@/lib/support/hours';
import type { TeamRouting } from './pick';

export interface TeamInput {
  name: string;
  routing: TeamRouting;
  only_online: boolean;
  max_open_per_agent: number | null;
  members: { user_id: string; weekly: Record<string, unknown> | null }[];
}

const ROUTINGS: TeamRouting[] = ['least_busy', 'round_robin', 'manual'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
}

export function parseTeamInput(raw: unknown): { ok: true; value: TeamInput } | { ok: false; error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 60) return { ok: false, error: 'Give the team a name (up to 60 characters).' };
  const routing = ROUTINGS.includes(b.routing as TeamRouting) ? (b.routing as TeamRouting) : 'least_busy';
  let cap: number | null = null;
  if (b.max_open_per_agent !== null && b.max_open_per_agent !== undefined && b.max_open_per_agent !== '') {
    const n = Number(b.max_open_per_agent);
    if (!Number.isInteger(n) || n < 1 || n > 500) return { ok: false, error: 'Chats per agent must be between 1 and 500.' };
    cap = n;
  }
  const list = Array.isArray(b.members) ? b.members : [];
  if (list.length > 200) return { ok: false, error: 'Too many members.' };
  const seen = new Set<string>();
  const members: TeamInput['members'] = [];
  for (const m of list) {
    const r = (m ?? {}) as Record<string, unknown>;
    if (!isUuid(r.user_id)) return { ok: false, error: 'A member id is not valid.' };
    if (seen.has(r.user_id)) continue;
    seen.add(r.user_id);
    let weekly: Record<string, unknown> | null = null;
    if (r.weekly && typeof r.weekly === 'object') {
      // Keep only days with hours; no days at all means "any time".
      const w = Object.fromEntries(Object.entries(normaliseWeekly(r.weekly)).filter(([, v]) => (v?.length ?? 0) > 0));
      weekly = Object.keys(w).length > 0 ? w : null;
    }
    members.push({ user_id: r.user_id, weekly });
  }
  return {
    ok: true,
    value: { name, routing, only_online: b.only_online !== false, max_open_per_agent: cap, members },
  };
}
