// ============================================================
// Business hours (Telesure R5 M3). Pure, unit-tested.
// ============================================================

export const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type Day = (typeof DAYS)[number];

export interface Interval {
  open: string; // "HH:MM"
  close: string; // "HH:MM"; "24:00" allowed; close <= open runs past midnight
}

export interface BusinessHours {
  timezone: string;
  hours_enabled: boolean;
  weekly: Partial<Record<Day, Interval[]>>;
  holidays: string[]; // "YYYY-MM-DD" in the account's time zone
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;

export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function isValidInterval(i: unknown): i is Interval {
  const v = i as Interval;
  return !!v && typeof v.open === 'string' && typeof v.close === 'string' && HHMM.test(v.open) && HHMM.test(v.close) && v.open !== v.close;
}

/** Clean a weekly schedule from the browser: valid intervals only, at most 3 a day. */
export function normaliseWeekly(input: unknown): Partial<Record<Day, Interval[]>> {
  const out: Partial<Record<Day, Interval[]>> = {};
  const obj = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const d of DAYS) {
    const list = Array.isArray(obj[d]) ? (obj[d] as unknown[]) : [];
    out[d] = list.filter(isValidInterval).slice(0, 3).map((i) => ({ open: i.open, close: i.close }));
  }
  return out;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Local day, date and minute-of-day in the time zone. */
export function localParts(at: Date, timezone: string): { day: Day; date: string; minute: number } {
  const tz = isValidTimeZone(timezone) ? timezone : 'Asia/Kolkata';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const day = String(parts.weekday).toLowerCase().slice(0, 3) as Day;
  return { day, date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

function previousDay(d: Day): Day {
  return DAYS[(DAYS.indexOf(d) + 6) % 7];
}

/**
 * Is the business open at this moment? Off (hours_enabled false) means
 * always open. Intervals that close at or before they open run past
 * midnight into the next day.
 */
export function isOpenAt(h: BusinessHours, at: Date = new Date()): boolean {
  if (!h.hours_enabled) return true;
  const { day, date, minute } = localParts(at, h.timezone);
  if (h.holidays.includes(date)) return false;
  for (const i of h.weekly[day] ?? []) {
    const o = minutesOf(i.open);
    const c = minutesOf(i.close);
    if (c > o ? minute >= o && minute < c : minute >= o) return true;
  }
  // Late shifts from yesterday that run past midnight.
  for (const i of h.weekly[previousDay(day)] ?? []) {
    const o = minutesOf(i.open);
    const c = minutesOf(i.close);
    if (c <= o && minute < c) return true;
  }
  return false;
}

/**
 * Open minutes between two moments (for SLA: time waited while the
 * business was open). Steps in 5-minute slices, capped at 14 days.
 */
export function openMinutesBetween(h: BusinessHours, from: Date, to: Date): number {
  if (to <= from) return 0;
  const total = (to.getTime() - from.getTime()) / 60_000;
  if (!h.hours_enabled) return Math.floor(total);
  const step = 5;
  const maxSteps = Math.min(Math.ceil(total / step), (14 * 24 * 60) / step);
  let open = 0;
  for (let s = 0; s < maxSteps; s++) {
    const t = new Date(from.getTime() + s * step * 60_000);
    if (isOpenAt(h, t)) open += Math.min(step, total - s * step);
  }
  return Math.floor(open);
}

/** CSAT button ids: csat:<rating>. */
export const CSAT_PREFIX = 'csat:';
export function parseCsatReply(id: string | null | undefined): 1 | 2 | 3 | null {
  if (!id || !id.startsWith(CSAT_PREFIX)) return null;
  const n = Number(id.slice(CSAT_PREFIX.length));
  return n === 1 || n === 2 || n === 3 ? n : null;
}
