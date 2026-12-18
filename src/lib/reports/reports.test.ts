import { describe, expect, it } from 'vitest';
import { addDays, formatSeconds, localParts, resolveRange, weeklyReportDue, zonedMidnight } from './range';
import { estimateBroadcastPaise, type AgentRow } from './data';
import { reportCsvRows } from './csv';
import { weeklySummaryText } from './weekly';

const IST = 'Asia/Kolkata';

describe('time zone maths', () => {
  it('finds local midnight as a UTC instant', () => {
    expect(zonedMidnight('2026-12-18', IST).toISOString()).toBe('2026-12-17T18:30:00.000Z');
    expect(zonedMidnight('2026-12-18', 'UTC').toISOString()).toBe('2026-12-18T00:00:00.000Z');
    // New York in summer (EDT, UTC-4) and winter (EST, UTC-5)
    expect(zonedMidnight('2026-07-01', 'America/New_York').toISOString()).toBe('2026-07-01T04:00:00.000Z');
    expect(zonedMidnight('2026-12-01', 'America/New_York').toISOString()).toBe('2026-12-01T05:00:00.000Z');
  });

  it('reads the local date, weekday and hour', () => {
    // 2026-12-20 20:00 UTC = Monday 21 Dec 01:30 IST
    expect(localParts(new Date('2026-12-20T20:00:00Z'), IST)).toEqual({ date: '2026-12-21', dow: 1, hour: 1 });
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('resolves presets and custom ranges', () => {
    const now = new Date('2026-12-18T06:00:00Z');
    const r = resolveRange({ range: '7d' }, IST, now);
    expect([r.fromDate, r.toDate]).toEqual(['2026-12-12', '2026-12-18']);
    expect(r.to.toISOString()).toBe('2026-12-18T18:30:00.000Z');
    expect(resolveRange({}, IST, now).fromDate).toBe('2026-11-19');
    const c = resolveRange({ range: 'custom', from: '2026-12-01', to: '2027-02-01' }, IST, now);
    expect([c.fromDate, c.toDate]).toEqual(['2026-12-01', '2026-12-18']);
    expect(resolveRange({ range: 'custom', from: 'bad', to: '2026-12-01' }, IST, now).preset).toBe('30d');
    expect(resolveRange({ range: 'custom', from: '2024-01-01', to: '2026-12-18' }, IST, now).fromDate).toBe('2025-12-18');
  });

  it('weekly summary is due from Monday 09:00 local, once a week', () => {
    const monEarly = new Date('2026-12-21T02:00:00Z'); // 07:30 IST Monday
    const monLate = new Date('2026-12-21T04:00:00Z'); // 09:30 IST Monday
    const wed = new Date('2026-12-23T10:00:00Z');
    expect(weeklyReportDue(monEarly, IST, '2026-12-14')).toBeNull();
    expect(weeklyReportDue(monLate, IST, '2026-12-14')).toBe('2026-12-21');
    expect(weeklyReportDue(monLate, IST, '2026-12-21')).toBeNull();
    expect(weeklyReportDue(wed, IST, null)).toBe('2026-12-21');
    expect(weeklyReportDue(new Date('2026-12-20T10:00:00Z'), IST, '2026-12-14')).toBeNull();
  });

  it('formats durations', () => {
    expect([formatSeconds(null), formatSeconds(42), formatSeconds(600), formatSeconds(3600 + 300), formatSeconds(90_000)]).toEqual([
      '–',
      '42s',
      '10m',
      '1h 5m',
      '1d 1h',
    ]);
  });
});

const agent = (over: Partial<AgentRow>): AgentRow => ({
  user_id: 'u',
  name: 'Asha',
  chats: 3,
  messages: 10,
  first_reply: { count: 2, median_s: 120, p90_s: 300 },
  closed: 2,
  open_now: 1,
  csat_count: 4,
  csat_happy: 3,
  online_seconds: 7200,
  ...over,
});

describe('report output', () => {
  it('estimates broadcast cost from the India rate', () => {
    const card = { IN: { marketing: 0.86, utility: 0.13 }, default: { marketing: 5 } };
    expect(estimateBroadcastPaise(100, 'MARKETING', card)).toBe(8600);
    expect(estimateBroadcastPaise(100, 'utility', card)).toBe(1300);
    expect(estimateBroadcastPaise(100, null, card)).toBeNull();
    expect(estimateBroadcastPaise(100, 'service', card)).toBeNull();
  });

  it('builds CSV rows per tab', () => {
    const a = reportCsvRows('agents', [agent({})]);
    expect(a.header[0]).toBe('Agent');
    expect(a.rows[0]).toEqual(['Asha', 3, 10, 2, 2, 1, 4, 75, '2.0']);
    const c = reportCsvRows('conversations', { daily: [{ day: '2026-12-01', started: 4, closed: 2, messages_in: 9 }] });
    expect(c.rows).toEqual([['2026-12-01', 4, 2, 9]]);
    const b = reportCsvRows('broadcasts', [{ name: 'Diwali', template_name: 'offer', created_at: 'x', total: 10, sent: 9, delivered: 8, read: 5, replied: 2, clicked: 1, failed: 1, charged_paise: null, estimated_paise: 688 }]);
    expect(b.rows[0].slice(-2)).toEqual(['', '6.88']);
  });

  it('writes a short weekly summary', () => {
    const text = weeklySummaryText(
      { totals: { started: 31, closed: 20, messages_in: 140, unanswered: 2 }, first_reply: { count: 25, median_s: 240 } },
      [agent({ name: 'Asha', messages: 40 }), agent({ name: 'Ravi', messages: 12, csat_count: 0, csat_happy: 0 })],
      [{ sent: 100, read: 61, replied: 9 }],
    );
    expect(text).toBe('31 chats, 140 customer messages · median reply 4m · 75% happy · 1 broadcast, 61% read · top agent Asha · 2 still unanswered.');
  });
});
