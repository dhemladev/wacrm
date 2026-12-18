import { describe, expect, it } from 'vitest';
import { isOpenAt, localParts, normaliseWeekly, openMinutesBetween, parseCsatReply, type BusinessHours } from './hours';
import { formatWait } from './jobs';
import { waitingMinutes } from '@/components/inbox/waiting-chip';
import { csatPercent } from '@/components/dashboard/csat-card';
import { validateStepsForActivation } from '@/lib/automations/validate';

const IST: BusinessHours = {
  timezone: 'Asia/Kolkata',
  hours_enabled: true,
  weekly: {
    mon: [{ open: '09:30', close: '18:30' }],
    tue: [{ open: '09:30', close: '18:30' }],
    fri: [{ open: '22:00', close: '02:00' }],
  },
  holidays: ['2026-12-22'],
};
// 2026-12-21 is a Monday. 04:00Z = 09:30 IST.
const at = (iso: string) => new Date(iso);

describe('business hours', () => {
  it('reads local time in the account zone', () => {
    expect(localParts(at('2026-12-21T04:00:00Z'), 'Asia/Kolkata')).toEqual({ day: 'mon', date: '2026-12-21', minute: 570 });
  });

  it('opens and closes on the minute', () => {
    expect(isOpenAt(IST, at('2026-12-21T03:59:00Z'))).toBe(false);
    expect(isOpenAt(IST, at('2026-12-21T04:00:00Z'))).toBe(true);
    expect(isOpenAt(IST, at('2026-12-21T12:59:00Z'))).toBe(true);
    expect(isOpenAt(IST, at('2026-12-21T13:00:00Z'))).toBe(false);
  });

  it('honours holidays, closed days and off', () => {
    expect(isOpenAt(IST, at('2026-12-22T06:00:00Z'))).toBe(false); // Tuesday holiday
    expect(isOpenAt(IST, at('2026-12-23T06:00:00Z'))).toBe(false); // Wednesday: no hours
    expect(isOpenAt({ ...IST, hours_enabled: false }, at('2026-12-23T06:00:00Z'))).toBe(true);
  });

  it('runs a late shift past midnight', () => {
    // Friday 2026-12-25 23:00 IST = 17:30Z; Saturday 01:00 IST = 19:30Z.
    expect(isOpenAt(IST, at('2026-12-25T17:30:00Z'))).toBe(true);
    expect(isOpenAt(IST, at('2026-12-25T19:30:00Z'))).toBe(true);
    expect(isOpenAt(IST, at('2026-12-25T21:00:00Z'))).toBe(false);
  });

  it('counts only open minutes for SLA', () => {
    // Monday 18:00 IST → Tuesday... use Monday 18:00 to 19:30 IST: 30 open minutes.
    expect(openMinutesBetween(IST, at('2026-12-21T12:30:00Z'), at('2026-12-21T14:00:00Z'))).toBe(30);
    expect(openMinutesBetween({ ...IST, hours_enabled: false }, at('2026-12-21T12:30:00Z'), at('2026-12-21T14:00:00Z'))).toBe(90);
    expect(openMinutesBetween(IST, at('2026-12-21T14:00:00Z'), at('2026-12-21T12:00:00Z'))).toBe(0);
  });

  it('cleans schedules from the browser', () => {
    const w = normaliseWeekly({ mon: [{ open: '09:00', close: '17:00' }, { open: 'x', close: '1' }], tue: 'bad', zzz: [] });
    expect(w.mon).toEqual([{ open: '09:00', close: '17:00' }]);
    expect(w.tue).toEqual([]);
    expect(Object.keys(w)).toHaveLength(7);
  });
});

describe('SLA and CSAT helpers', () => {
  it('parses rating buttons', () => {
    expect(parseCsatReply('csat:3')).toBe(3);
    expect(parseCsatReply('csat:1')).toBe(1);
    expect(parseCsatReply('csat:9')).toBeNull();
    expect(parseCsatReply('menu:1')).toBeNull();
    expect(parseCsatReply(null)).toBeNull();
  });

  it('formats waits and CSAT shares', () => {
    expect(formatWait(45)).toBe('45 min');
    expect(formatWait(120)).toBe('2 h');
    expect(formatWait(125)).toBe('2 h 5 min');
    expect(csatPercent(2, 3)).toBe(67);
    expect(csatPercent(0, 0)).toBeNull();
  });

  it('knows when a customer is waiting', () => {
    const now = Date.parse('2026-12-21T10:00:00Z');
    expect(waitingMinutes({ status: 'open', last_inbound_at: '2026-12-21T09:00:00Z', last_reply_at: null }, now)).toBe(60);
    expect(waitingMinutes({ status: 'open', last_inbound_at: '2026-12-21T09:00:00Z', last_reply_at: '2026-12-21T09:30:00Z' }, now)).toBeNull();
    expect(waitingMinutes({ status: 'closed', last_inbound_at: '2026-12-21T09:00:00Z', last_reply_at: null }, now)).toBeNull();
  });

  it('accepts a business-hours condition without an operand', () => {
    const issues = validateStepsForActivation([{ step_type: 'condition', step_config: { subject: 'business_hours' } }]);
    expect(JSON.stringify(issues)).not.toMatch(/operand/);
  });
});
