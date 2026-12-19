import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/platform/features', () => ({ accountHasFeature: vi.fn(async () => true) }));
vi.mock('@/lib/automations/engine', () => ({ dispatchConversationAssigned: vi.fn(async () => {}) }));

import { eligibleCandidates, pickTeamAgent, resolveTeamId, type TeamCandidate, type TeamRules } from './pick';
import { parseTeamInput } from './validate';
import { routeConversation, transferToTeam } from './route';
import { accountHasFeature } from '@/lib/platform/features';

const rules = (over: Partial<TeamRules> = {}): TeamRules => ({
  routing: 'least_busy',
  only_online: true,
  max_open_per_agent: null,
  rr_cursor: null,
  ...over,
});
const c = (userId: string, load: number, online = true, inHours = true): TeamCandidate => ({ userId, load, online, inHours });

describe('pickTeamAgent', () => {
  it('least busy picks the lowest load, ties by id', () => {
    expect(pickTeamAgent(rules(), [c('b', 2), c('a', 2), c('c', 1)])).toBe('c');
    expect(pickTeamAgent(rules(), [c('b', 1), c('a', 1)])).toBe('a');
  });

  it('skips offline (when required), out-of-hours and full agents', () => {
    const team = rules({ max_open_per_agent: 3 });
    expect(eligibleCandidates(team, [c('a', 0, false), c('b', 0, true, false), c('c', 3), c('d', 2)]).map((x) => x.userId)).toEqual(['d']);
    expect(pickTeamAgent(rules({ only_online: false }), [c('a', 5, false), c('b', 6)])).toBe('a');
    expect(pickTeamAgent(team, [c('a', 3), c('b', 9)])).toBeNull();
  });

  it('round robin rotates after the cursor and wraps', () => {
    const pool = [c('a', 9), c('b', 0), c('c', 4)];
    expect(pickTeamAgent(rules({ routing: 'round_robin' }), pool)).toBe('a');
    expect(pickTeamAgent(rules({ routing: 'round_robin', rr_cursor: 'a' }), pool)).toBe('b');
    expect(pickTeamAgent(rules({ routing: 'round_robin', rr_cursor: 'c' }), pool)).toBe('a');
    // cursor on someone now offline still moves on
    expect(pickTeamAgent(rules({ routing: 'round_robin', rr_cursor: 'b' }), [c('a', 0), c('b', 0, false), c('c', 0)])).toBe('c');
  });

  it('manual never assigns', () => {
    expect(pickTeamAgent(rules({ routing: 'manual' }), [c('a', 0)])).toBeNull();
  });

  it('team order: chat, then number, then workspace', () => {
    expect(resolveTeamId({ team_id: 't1' }, 'n', 'w')).toBe('t1');
    expect(resolveTeamId({ team_id: null }, 'n', 'w')).toBe('n');
    expect(resolveTeamId({ team_id: null }, null, 'w')).toBe('w');
    expect(resolveTeamId({ team_id: null }, null, null)).toBeNull();
  });
});

describe('parseTeamInput', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  it('normalises a team', () => {
    const r = parseTeamInput({ name: ' Sales ', routing: 'round_robin', max_open_per_agent: '5', members: [{ user_id: id, weekly: { mon: [{ open: '09:00', close: '18:00' }] } }, { user_id: id }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({ name: 'Sales', routing: 'round_robin', only_online: true, max_open_per_agent: 5 });
    expect(r.value.members).toHaveLength(1);
    expect(r.value.members[0].weekly).toEqual({ mon: [{ open: '09:00', close: '18:00' }] });
  });
  it('rejects bad input', () => {
    expect(parseTeamInput({ name: '' }).ok).toBe(false);
    expect(parseTeamInput({ name: 'x', max_open_per_agent: 0 }).ok).toBe(false);
    expect(parseTeamInput({ name: 'x', members: [{ user_id: 'nope' }] }).ok).toBe(false);
    const r = parseTeamInput({ name: 'x', routing: 'weird' });
    expect(r.ok && r.value.routing).toBe('least_busy');
  });
});

// ---- routing against a small in-memory DB ----
type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  return {
    tables,
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let patch: Row | null = null;
      let head = false;
      const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const run = () => {
        const hit = rows();
        if (patch) for (const r of hit) Object.assign(r, patch);
        return { data: hit, count: hit.length, error: null };
      };
      const q = {
        select: (_c?: string, o?: { head?: boolean }) => ((head = Boolean(o?.head)), q),
        update: (p: Row) => ((patch = p), q),
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), q),
        is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
        not: (k: string) => (filters.push((r) => r[k] != null), q),
        neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: run().data[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => res(head ? { count: run().count, error: null } : run()),
      };
      return q;
    },
  };
}

const NOW = new Date().toISOString();
function world() {
  return fakeDb({
    conversations: [
      { id: 'c1', account_id: 'a1', team_id: null, assigned_agent_id: null, status: 'open' },
      { id: 'x1', account_id: 'a1', team_id: null, assigned_agent_id: 'u1', status: 'open' },
    ],
    accounts: [{ id: 'a1', default_team_id: 'tw' }],
    whatsapp_config: [{ id: 'n2', account_id: 'a1', default_team_id: 'ts' }],
    teams: [
      { id: 'tw', account_id: 'a1', routing: 'least_busy', only_online: true, max_open_per_agent: null, rr_cursor: null },
      { id: 'ts', account_id: 'a1', routing: 'round_robin', only_online: false, max_open_per_agent: null, rr_cursor: null },
    ],
    team_members: [
      { team_id: 'tw', user_id: 'u1', weekly: null },
      { team_id: 'tw', user_id: 'u2', weekly: null },
      { team_id: 'ts', user_id: 'u3', weekly: null },
    ],
    profiles: [
      { user_id: 'u1', account_id: 'a1', account_role: 'agent' },
      { user_id: 'u2', account_id: 'a1', account_role: 'agent' },
      { user_id: 'u3', account_id: 'a1', account_role: 'agent' },
    ],
    member_presence: [
      { user_id: 'u1', account_id: 'a1', status: 'online', last_seen_at: NOW },
      { user_id: 'u2', account_id: 'a1', status: 'online', last_seen_at: NOW },
    ],
    account_support_settings: [],
  });
}

describe('routeConversation', () => {
  beforeEach(() => vi.mocked(accountHasFeature).mockResolvedValue(true));

  it('puts a new chat in the workspace team and picks the least busy online agent', async () => {
    const db = world();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await routeConversation(db as any, { accountId: 'a1', conversationId: 'c1', configId: null });
    expect(r).toEqual({ teamId: 'tw', agentId: 'u2' }); // u1 already has x1
    expect(db.tables.conversations[0]).toMatchObject({ team_id: 'tw', assigned_agent_id: 'u2' });
  });

  it("uses the number's team first and moves the round-robin cursor", async () => {
    const db = world();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await routeConversation(db as any, { accountId: 'a1', conversationId: 'c1', configId: 'n2' });
    expect(r).toEqual({ teamId: 'ts', agentId: 'u3' });
    expect(db.tables.teams[1].rr_cursor).toBe('u3');
  });

  it('leaves the chat queued when nobody is online', async () => {
    const db = world();
    db.tables.member_presence = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await routeConversation(db as any, { accountId: 'a1', conversationId: 'c1' });
    expect(r).toEqual({ teamId: 'tw', agentId: null });
    expect(db.tables.conversations[0]).toMatchObject({ team_id: 'tw', assigned_agent_id: null });
  });

  it('does nothing without the plan feature or for assigned chats', async () => {
    const db = world();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await routeConversation(db as any, { accountId: 'a1', conversationId: 'x1' })).toEqual({ teamId: null, agentId: 'u1' });
    vi.mocked(accountHasFeature).mockResolvedValue(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await routeConversation(db as any, { accountId: 'a1', conversationId: 'c1' })).toEqual({ teamId: null, agentId: null });
    expect(db.tables.conversations[0].team_id).toBeNull();
  });

  it('leaves chats the AI agent is answering in the queue until it hands off', async () => {
    const db = world();
    db.tables.ai_configs = [{ account_id: 'a1', is_active: true, auto_reply_enabled: true, auto_reply_max_per_conversation: 5 }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await routeConversation(db as any, { accountId: 'a1', conversationId: 'c1' })).toEqual({ teamId: 'tw', agentId: null });
    // AI hit its cap on this chat: assign now
    db.tables.conversations[0].ai_reply_count = 5;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await routeConversation(db as any, { accountId: 'a1', conversationId: 'c1' })).toEqual({ teamId: 'tw', agentId: 'u2' });
    // AI handed off another chat: assign
    db.tables.conversations.push({ id: 'c3', account_id: 'a1', team_id: null, assigned_agent_id: null, status: 'open', ai_autoreply_disabled: true });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await routeConversation(db as any, { accountId: 'a1', conversationId: 'c3' })).agentId).not.toBeNull();
  });

  it('transfer moves an assigned chat to another team and reassigns', async () => {
    const db = world();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await transferToTeam(db as any, { accountId: 'a1', conversationId: 'x1', teamId: 'ts' });
    expect(r.agentId).toBe('u3');
    expect(db.tables.conversations[1]).toMatchObject({ team_id: 'ts', assigned_agent_id: 'u3' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(transferToTeam(db as any, { accountId: 'a1', conversationId: 'x1', teamId: 'nope' })).rejects.toThrow(/not found/);
  });
});
