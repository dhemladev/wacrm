import { isValidTimeZone } from './time-of-day'

// ------------------------------------------------------------
// Schedules for the `time_based` trigger.
//
// Accepts either a standard 5-field cron expression
// ("minute hour day-of-month month day-of-week", e.g. "0 9 * * 1-5")
// or a plain daily time "HH:mm" (e.g. "09:30"). Each field supports
// `*`, numbers, ranges `a-b`, lists `a,b`, and steps `*/n` / `a-b/n`.
// Day-of-week is 0–7 with both 0 and 7 meaning Sunday. As in classic
// cron, when BOTH day-of-month and day-of-week are restricted, a day
// matching EITHER is a match.
//
// Evaluated in the automation's timezone (default Asia/Kolkata).
// ------------------------------------------------------------

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Kolkata'

/** How far back a missed schedule is still honoured (one run, not one per miss). */
export const MAX_SCHEDULE_LOOKBACK_MS = 24 * 60 * 60 * 1000

export interface ParsedSchedule {
  minute: Set<number>
  hour: Set<number>
  dayOfMonth: Set<number>
  month: Set<number>
  dayOfWeek: Set<number>
  domRestricted: boolean
  dowRestricted: boolean
}

function parseField(field: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>()
  for (const part of field.split(',')) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part.trim())
    if (!m) return null
    let lo: number
    let hi: number
    if (m[1] === '*') {
      lo = min
      hi = max
    } else {
      lo = Number(m[2])
      hi = m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? max : lo
    }
    const step = m[4] !== undefined ? Number(m[4]) : 1
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi || step < 1) {
      return null
    }
    for (let v = lo; v <= hi; v += step) out.add(v)
  }
  return out.size > 0 ? out : null
}

/** Parse a schedule string; null when it isn't a valid cron or HH:mm. */
export function parseSchedule(schedule: string | null | undefined): ParsedSchedule | null {
  const s = (schedule ?? '').trim()
  if (!s) return null

  const clock = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (clock) {
    const h = Number(clock[1])
    const min = Number(clock[2])
    if (h > 23 || min > 59) return null
    return parseSchedule(`${min} ${h} * * *`)
  }

  const fields = s.split(/\s+/)
  if (fields.length !== 5) return null
  const minute = parseField(fields[0], 0, 59)
  const hour = parseField(fields[1], 0, 23)
  const dayOfMonth = parseField(fields[2], 1, 31)
  const month = parseField(fields[3], 1, 12)
  const dowRaw = parseField(fields[4], 0, 7)
  if (!minute || !hour || !dayOfMonth || !month || !dowRaw) return null
  const dayOfWeek = new Set([...dowRaw].map((d) => (d === 7 ? 0 : d)))
  return {
    minute,
    hour,
    dayOfMonth,
    month,
    dayOfWeek,
    domRestricted: fields[2] !== '*',
    dowRestricted: fields[4] !== '*',
  }
}

export function isValidSchedule(schedule: string | null | undefined): boolean {
  return parseSchedule(schedule) !== null
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

function zonedParts(date: Date, formatter: Intl.DateTimeFormat) {
  const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]))
  return {
    minute: Number(parts.minute),
    hour: Number(parts.hour) % 24,
    day: Number(parts.day),
    month: Number(parts.month),
    weekday: WEEKDAYS[parts.weekday as string] ?? 0,
  }
}

function matches(p: ParsedSchedule, z: ReturnType<typeof zonedParts>): boolean {
  if (!p.minute.has(z.minute) || !p.hour.has(z.hour) || !p.month.has(z.month)) return false
  const domOk = p.dayOfMonth.has(z.day)
  const dowOk = p.dayOfWeek.has(z.weekday)
  if (p.domRestricted && p.dowRestricted) return domOk || dowOk
  return domOk && dowOk
}

/**
 * Whether the schedule has a slot in the half-open window (after, upTo]
 * — i.e. it came due since the last run. The window is clamped to
 * {@link MAX_SCHEDULE_LOOKBACK_MS} so a long outage fires once, not a
 * backlog. Invalid schedules or timezones are never due.
 */
export function isScheduleDue(
  schedule: string | null | undefined,
  after: Date,
  upTo: Date,
  timeZone: string = DEFAULT_SCHEDULE_TIMEZONE,
): boolean {
  const parsed = parseSchedule(schedule)
  if (!parsed) return false
  const zone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_SCHEDULE_TIMEZONE
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    minute: 'numeric',
    hour: 'numeric',
    day: 'numeric',
    month: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  })

  const floor = Math.max(after.getTime(), upTo.getTime() - MAX_SCHEDULE_LOOKBACK_MS)
  // First whole minute strictly after `floor`.
  let t = Math.floor(floor / 60_000) * 60_000 + 60_000
  const end = Math.floor(upTo.getTime() / 60_000) * 60_000
  for (; t <= end; t += 60_000) {
    if (matches(parsed, zonedParts(new Date(t), formatter))) return true
  }
  return false
}
