// Telesure R6: report date ranges in the workspace's time zone (pure).

export const REPORT_PRESETS = ['7d', '30d', '90d', 'custom'] as const;
export type ReportPreset = (typeof REPORT_PRESETS)[number];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Minutes the zone is ahead of UTC at `at`. */
export function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

/** The UTC instant of local midnight on `date` (YYYY-MM-DD) in `timeZone`. */
export function zonedMidnight(date: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let at = new Date(guess - zoneOffsetMinutes(new Date(guess), timeZone) * 60_000);
  // Second pass in case the offset differs at the real instant (DST).
  at = new Date(guess - zoneOffsetMinutes(at, timeZone) * 60_000);
  return at;
}

/** Local calendar date (YYYY-MM-DD), weekday (0 = Sunday) and hour of `at`. */
export function localParts(at: Date, timeZone: string): { date: string; dow: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, dow: DOW.indexOf(get('weekday')), hour: Number(get('hour')) % 24 };
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export interface ReportRange {
  preset: ReportPreset;
  /** Inclusive local dates. */
  fromDate: string;
  toDate: string;
  /** UTC instants: [from, to). */
  from: Date;
  to: Date;
}

/** Resolve ?range=7d|30d|90d or ?from=&to= (local dates) into instants. Max 366 days. */
export function resolveRange(
  q: { range?: string | null; from?: string | null; to?: string | null },
  timeZone: string,
  now: Date = new Date(),
): ReportRange {
  const today = localParts(now, timeZone).date;
  let preset = (REPORT_PRESETS as readonly string[]).includes(q.range ?? '') ? (q.range as ReportPreset) : '30d';
  let fromDate: string;
  let toDate = today;
  if (preset === 'custom' && q.from && q.to && DATE_RE.test(q.from) && DATE_RE.test(q.to) && q.from <= q.to) {
    fromDate = q.from;
    toDate = q.to > today ? today : q.to;
    if (fromDate > toDate) fromDate = toDate;
    if (addDays(fromDate, 366) < toDate) fromDate = addDays(toDate, -365);
  } else {
    if (preset === 'custom') preset = '30d';
    const days = preset === '7d' ? 7 : preset === '90d' ? 90 : 30;
    fromDate = addDays(today, -(days - 1));
  }
  return {
    preset,
    fromDate,
    toDate,
    from: zonedMidnight(fromDate, timeZone),
    to: zonedMidnight(addDays(toDate, 1), timeZone),
  };
}

/**
 * Weekly summary: due from Monday 09:00 local. Returns the Monday (local
 * date) of the week it is for, or null when not due yet / already sent.
 */
export function weeklyReportDue(now: Date, timeZone: string, lastWeek: string | null): string | null {
  const { date, dow, hour } = localParts(now, timeZone);
  const monday = addDays(date, -((dow + 6) % 7));
  if (date === monday && hour < 9) return null;
  if (lastWeek && lastWeek >= monday) return null;
  return monday;
}

/** Human duration for seconds: 45s, 12m, 3h 5m, 2d 4h. */
export function formatSeconds(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return '–';
  const v = Math.max(0, Math.round(s));
  if (v < 60) return `${v}s`;
  if (v < 3600) return `${Math.round(v / 60)}m`;
  if (v < 86_400) {
    const h = Math.floor(v / 3600);
    const m = Math.round((v % 3600) / 60);
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(v / 86_400);
  const h = Math.round((v % 86_400) / 3600);
  return h ? `${d}d ${h}h` : `${d}d`;
}
