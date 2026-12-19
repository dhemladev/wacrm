import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: vi.fn() }));
vi.mock('@/lib/reports/data', () => ({ workspaceTimeZone: vi.fn(async () => 'Asia/Kolkata') }));
const opt = vi.hoisted(() => ({ out: new Set<string>() }));
vi.mock('@/lib/contacts/opt-out', () => ({
  getOptedOutContactIds: vi.fn(async () => opt.out),
  isContactOptedOut: vi.fn(async (_db: unknown, _a: string, c: string) => opt.out.has(c)),
}));

import { applyQuietHours, describeDelay, inQuietHours, parseSequenceInput, parseStepsInput, stepRunAt } from './schedule';
import { enrolContacts, fillVariables, processEnrollment, type EnrollmentRow, type SendDeps, type StepRow } from './run';

// ---------- a small in-memory Supabase stand-in ----------
type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  let seq = 0;
  return {
    tables,
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let op: 'select' | 'update' | 'insert' | 'delete' = 'select';
      let patch: Row | Row[] | null = null;
      let head = false;
      let single = false;
      let limitN: number | null = null;
      const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const run = () => {
        if (op === 'insert') {
          const list = (Array.isArray(patch) ? patch : [patch]) as Row[];
          const made = list.map((p) => ({ id: `id-${++seq}`, ...p }));
          (tables[table] ??= []).push(...made);
          return { data: single ? made[0] : made, error: null };
        }
        if (op === 'update') {
          const hit = rows();
          for (const r of hit) Object.assign(r, patch);
          return { data: hit, error: null };
        }
        if (op === 'delete') {
          tables[table] = (tables[table] ?? []).filter((r) => !filters.every((f) => f(r)));
          return { data: null, error: null };
        }
        let out = rows();
        if (limitN !== null) out = out.slice(0, limitN);
        if (head) return { data: null, count: out.length, error: null };
        return { data: single ? out[0] ?? null : out, error: null };
      };
      const q = {
        select: (_c?: string, o?: { head?: boolean }) => ((head = !!o?.head), q),
        insert: (p: Row | Row[]) => ((op = 'insert'), (patch = p), q),
        update: (p: Row) => ((op = 'update'), (patch = p), q),
        delete: () => ((op = 'delete'), q),
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
        in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), q),
        gt: (k: string, v: unknown) => (filters.push((r) => String(r[k]) > String(v)), q),
        not: (k: string, _o: string, _v: unknown) => (filters.push((r) => r[k] !== null && r[k] !== undefined), q),
        order: () => q,
        limit: (n: number) => ((limitN = n), q),
        maybeSingle: async () => ((single = true), run()),
        single: async () => ((single = true), run()),
        then: (res: (v: unknown) => unknown) => res(run()),
      };
      return q;
    },
  };
}

const IST = 'Asia/Kolkata';
const at = (iso: string) => new Date(iso);

describe('sequence input', () => {
  it('checks the settings', () => {
    expect(parseSequenceInput({ name: '' }).ok).toBe(false);
    expect(parseSequenceInput({ name: 'Welcome', quiet_start: 21 }).ok).toBe(false);
    expect(parseSequenceInput({ name: 'Welcome', quiet_start: 9, quiet_end: 9 }).ok).toBe(false);
    expect(parseSequenceInput({ name: 'Welcome', auto_enrol: true }).ok).toBe(false);
    expect(parseSequenceInput({ name: ' Welcome ', quiet_start: 21, quiet_end: '9', stop_on_reply: false })).toMatchObject({
      ok: true,
      value: { name: 'Welcome', quiet_start: 21, quiet_end: 9, stop_on_reply: false, allow_reenrol: false, auto_enrol: false, stop_tag_id: null },
    });
  });

  it('checks the messages', () => {
    const tpl = { delay_amount: 0, delay_unit: 'minutes', kind: 'template', template_name: 'welcome', variables: ['{{name}}'] };
    expect(parseStepsInput([]).ok).toBe(false);
    expect(parseStepsInput([{ ...tpl, kind: 'text', text: 'hi' }])).toMatchObject({ ok: false, error: expect.stringMatching(/first message must be a template/) });
    expect(parseStepsInput([{ ...tpl, condition: 'no_reply' }]).ok).toBe(false);
    expect(parseStepsInput([tpl, { ...tpl, delay_amount: 2, delay_unit: 'hours', send_at_minute: 600 }])).toMatchObject({ ok: false, error: expect.stringMatching(/needs a wait in days/) });
    expect(parseStepsInput([tpl, { delay_amount: 1, delay_unit: 'days', kind: 'template' }]).ok).toBe(false);
    const ok = parseStepsInput([tpl, { delay_amount: 2, delay_unit: 'days', send_at_minute: 600, condition: 'no_reply', kind: 'text', text: ' Still interested? ' }]);
    expect(ok).toMatchObject({ ok: true, value: [{ template_name: 'welcome', variables: ['{{name}}'] }, { kind: 'text', text: 'Still interested?', condition: 'no_reply', send_at_minute: 600 }] });
  });
});

describe('sequence timing', () => {
  const noQuiet = { start: null, end: null };
  const night = { start: 21, end: 9 };

  it('adds waits and respects quiet hours in the workspace time zone', () => {
    // 10:00 IST
    const from = at('2026-12-19T04:30:00Z');
    expect(stepRunAt(from, { delay_amount: 30, delay_unit: 'minutes', send_at_minute: null }, noQuiet, IST).toISOString()).toBe('2026-12-19T05:00:00.000Z');
    // +12 h = 22:00 IST, inside 21–9 quiet hours → 09:00 IST next day
    expect(stepRunAt(from, { delay_amount: 12, delay_unit: 'hours', send_at_minute: null }, night, IST).toISOString()).toBe('2026-12-20T03:30:00.000Z');
    // 2 days later at 10:30 IST
    expect(stepRunAt(from, { delay_amount: 2, delay_unit: 'days', send_at_minute: 630 }, night, IST).toISOString()).toBe('2026-12-21T05:00:00.000Z');
    // 0 days at 08:00 when it is already 10:00 → tomorrow 08:00, then pushed out of quiet hours to 09:00
    expect(stepRunAt(from, { delay_amount: 0, delay_unit: 'days', send_at_minute: 480 }, night, IST).toISOString()).toBe('2026-12-20T03:30:00.000Z');
  });

  it('handles quiet hours inside one day', () => {
    const lunch = { start: 13, end: 14 };
    expect(inQuietHours(at('2026-12-19T07:40:00Z'), lunch, IST)).toBe(true); // 13:10 IST
    expect(applyQuietHours(at('2026-12-19T07:40:00Z'), lunch, IST).toISOString()).toBe('2026-12-19T08:30:00.000Z');
    expect(inQuietHours(at('2026-12-19T09:00:00Z'), lunch, IST)).toBe(false);
  });

  it('describes timings', () => {
    expect(describeDelay({ delay_amount: 0, delay_unit: 'minutes', send_at_minute: null }, true)).toBe('Right away');
    expect(describeDelay({ delay_amount: 1, delay_unit: 'days', send_at_minute: 600 }, false)).toBe('1 day later at 10:00');
    expect(describeDelay({ delay_amount: 3, delay_unit: 'hours', send_at_minute: null }, true)).toBe('3 hours after enrolling');
  });

  it('fills contact placeholders', () => {
    expect(fillVariables(['Hi {{name}}', '{{first_name}}!', 'call {{ phone }}', 'plain'], { name: 'Asha Rao', phone: '+919' })).toEqual(['Hi Asha Rao', 'Asha!', 'call +919', 'plain']);
    expect(fillVariables(['Hi {{first_name}}'], { name: null, phone: null })).toEqual(['Hi there']);
  });
});

const SEQ = { id: 's1', account_id: 'a1', name: 'Welcome', status: 'active', stop_on_reply: true, stop_tag_id: null, allow_reenrol: false, quiet_start: null, quiet_end: null, whatsapp_config_id: null, segment_id: null, auto_enrol: false, created_by: 'u1' };
const step = (position: number, over: Partial<StepRow> = {}): StepRow => ({
  id: `st${position}`,
  position,
  delay_amount: position === 1 ? 0 : 1,
  delay_unit: position === 1 ? 'minutes' : 'days',
  send_at_minute: null,
  condition: 'always',
  kind: 'template',
  template_name: `t${position}`,
  template_language: 'en',
  variables: ['{{first_name}}'],
  text: null,
  ...over,
});

describe('enrolling', () => {
  it('adds only this workspace’s contacts, skipping opted-out and existing ones', async () => {
    opt.out = new Set(['c3']);
    const db = fakeDb({
      sequences: [{ ...SEQ }],
      sequence_steps: [{ ...step(1), sequence_id: 's1', account_id: 'a1' }],
      contacts: [
        { id: 'c1', account_id: 'a1' },
        { id: 'c2', account_id: 'a1' },
        { id: 'c3', account_id: 'a1' },
        { id: 'x9', account_id: 'other' },
      ],
      sequence_enrollments: [{ id: 'e0', sequence_id: 's1', contact_id: 'c2', status: 'completed' }],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await enrolContacts(db as any, { accountId: 'a1', sequenceId: 's1', contactIds: ['c1', 'c2', 'c3', 'x9', 'c1'], source: 'manual', now: Date.parse('2026-12-19T04:30:00Z') });
    expect(r).toEqual({ enrolled: 1, alreadyIn: 1, optedOut: 1, notFound: 1 });
    const added = db.tables.sequence_enrollments.find((e) => e.contact_id === 'c1')!;
    expect(added).toMatchObject({ account_id: 'a1', next_position: 1, next_run_at: '2026-12-19T04:30:00.000Z', source: 'manual' });
  });

  it('refuses drafts and lets people re-enter only when allowed', async () => {
    opt.out = new Set();
    const tables = () => ({
      sequences: [{ ...SEQ }],
      sequence_steps: [{ ...step(1), sequence_id: 's1', account_id: 'a1' }],
      contacts: [{ id: 'c1', account_id: 'a1' }],
      sequence_enrollments: [{ id: 'e0', sequence_id: 's1', contact_id: 'c1', status: 'completed' }],
    });
    const draft = fakeDb({ ...tables(), sequences: [{ ...SEQ, status: 'draft' }] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(enrolContacts(draft as any, { accountId: 'a1', sequenceId: 's1', contactIds: ['c1'], source: 'manual' })).rejects.toThrow(/Turn the sequence on/);
    const again = fakeDb({ ...tables(), sequences: [{ ...SEQ, allow_reenrol: true }] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await enrolContacts(again as any, { accountId: 'a1', sequenceId: 's1', contactIds: ['c1'], source: 'manual' })).enrolled).toBe(1);
  });
});

describe('sending a step', () => {
  const NOW = Date.parse('2026-12-19T04:30:00Z');
  const deps = (): SendDeps & { calls: unknown[] } => {
    const calls: unknown[] = [];
    return {
      calls,
      sendTemplate: vi.fn(async (a) => (calls.push(a), { whatsapp_message_id: 'wamid.T' })),
      sendText: vi.fn(async (a) => (calls.push(a), { whatsapp_message_id: 'wamid.X' })),
    };
  };
  const enrollment = (over: Partial<EnrollmentRow> = {}): EnrollmentRow => ({ id: 'e1', account_id: 'a1', sequence_id: 's1', contact_id: 'c1', status: 'active', next_position: 1, next_run_at: null, attempts: 0, enrolled_at: '2026-12-18T00:00:00Z', ...over });
  const base = (extra: Record<string, Row[]> = {}) =>
    fakeDb({
      contacts: [{ id: 'c1', account_id: 'a1', name: 'Asha Rao', phone: '+91' }],
      conversations: [],
      messages: [],
      sequence_sends: [],
      tracked_links: [],
      sequence_enrollments: [{ ...enrollment() }],
      ...extra,
    });
  const ctx = (steps: StepRow[]) => ({ seq: SEQ as never, steps, tz: IST, configId: 'cfg1', ownerId: 'u1' });

  it('sends, logs and schedules the next message', async () => {
    const db = base();
    const d = deps();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(db as any, ctx([step(1), step(2)]), enrollment(), d, NOW);
    expect(d.sendTemplate).toHaveBeenCalledWith(expect.objectContaining({ templateName: 't1', params: ['Asha'], accountId: 'a1', userId: 'u1' }));
    expect(db.tables.conversations).toHaveLength(1);
    expect(db.tables.sequence_sends[0]).toMatchObject({ status: 'sent', message_id: 'wamid.T', position: 1 });
    expect(db.tables.sequence_enrollments[0]).toMatchObject({ next_position: 2, next_run_at: '2026-12-20T04:30:00.000Z', attempts: 0 });
  });

  it('finishes after the last message', async () => {
    const db = base();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(db as any, ctx([step(1)]), enrollment(), deps(), NOW);
    expect(db.tables.sequence_enrollments[0]).toMatchObject({ status: 'completed', next_run_at: null });
  });

  it('skips "no reply yet" messages for people who replied', async () => {
    const db = base({
      conversations: [{ id: 'cv1', account_id: 'a1', contact_id: 'c1', whatsapp_config_id: 'cfg1', created_at: '2026-12-01' }],
      messages: [{ id: 'm1', conversation_id: 'cv1', sender_type: 'customer', created_at: '2026-12-18T10:00:00Z' }],
    });
    const d = deps();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(db as any, ctx([step(1), step(2, { condition: 'no_reply' }), step(3)]), enrollment({ next_position: 2 }), d, NOW);
    expect(d.sendTemplate).not.toHaveBeenCalled();
    expect(db.tables.sequence_sends[0]).toMatchObject({ status: 'skipped', detail: 'they replied' });
    expect(db.tables.sequence_enrollments[0]).toMatchObject({ next_position: 3 });
  });

  it('skips "not clicked" messages for people who clicked', async () => {
    const db = base({
      sequence_sends: [{ id: 'ss0', enrollment_id: 'e1', message_id: 'wamid.OLD' }],
      tracked_links: [{ id: 'l1', whatsapp_message_id: 'wamid.OLD', clicks: 2 }],
    });
    const d = deps();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(db as any, ctx([step(1), step(2, { condition: 'not_clicked' })]), enrollment({ next_position: 2 }), d, NOW);
    expect(d.sendTemplate).not.toHaveBeenCalled();
    expect(db.tables.sequence_enrollments[0]).toMatchObject({ status: 'completed' });
  });

  it('only sends free text inside the 24-hour window', async () => {
    const conv = { id: 'cv1', account_id: 'a1', contact_id: 'c1', whatsapp_config_id: 'cfg1', created_at: '2026-12-01' };
    const old = base({ conversations: [{ ...conv }], messages: [{ id: 'm1', conversation_id: 'cv1', sender_type: 'customer', created_at: '2026-12-10T00:00:00Z' }] });
    const d1 = deps();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(old as any, ctx([step(1), step(2, { kind: 'text', text: 'hi', template_name: null })]), enrollment({ next_position: 2 }), d1, NOW);
    expect(d1.sendText).not.toHaveBeenCalled();
    expect(old.tables.sequence_sends[0]).toMatchObject({ status: 'skipped', detail: 'outside the 24-hour window' });

    const fresh = base({ conversations: [{ ...conv }], messages: [{ id: 'm1', conversation_id: 'cv1', sender_type: 'customer', created_at: '2026-12-19T01:00:00Z' }] });
    const d2 = deps();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(fresh as any, ctx([step(1), step(2, { kind: 'text', text: 'hi', template_name: null })]), enrollment({ next_position: 2 }), d2, NOW);
    expect(d2.sendText).toHaveBeenCalledWith(expect.objectContaining({ text: 'hi', conversationId: 'cv1' }));
  });

  it('retries failures twice, then stops', async () => {
    const db = base();
    const d = deps();
    d.sendTemplate = vi.fn(async () => {
      throw new Error('Your Telesure wallet balance has run out.');
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(db as any, ctx([step(1)]), enrollment(), d, NOW);
    expect(db.tables.sequence_enrollments[0]).toMatchObject({ status: 'active', attempts: 1, next_run_at: '2026-12-19T05:00:00.000Z' });
    expect(db.tables.sequence_sends[0]).toMatchObject({ status: 'failed', detail: 'Your Telesure wallet balance has run out.' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(db as any, ctx([step(1)]), enrollment({ attempts: 2 }), d, NOW);
    expect(db.tables.sequence_enrollments[0]).toMatchObject({ status: 'stopped', stop_reason: 'failed' });
  });

  it('stops people who opted out', async () => {
    opt.out = new Set(['c1']);
    const db = base();
    const d = deps();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await processEnrollment(db as any, ctx([step(1), step(2)]), enrollment(), d, NOW);
    expect(d.sendTemplate).not.toHaveBeenCalled();
    expect(db.tables.sequence_enrollments[0]).toMatchObject({ status: 'stopped', stop_reason: 'opted_out' });
    opt.out = new Set();
  });
});
