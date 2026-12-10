import { describe, expect, it } from 'vitest'
import { isScheduleDue, isValidSchedule, parseSchedule } from './schedule'

// 2026-12-14 is a Monday. India is UTC+05:30.
const utc = (s: string) => new Date(`${s}Z`)

describe('parseSchedule', () => {
  it('accepts cron and HH:mm, rejects junk', () => {
    expect(isValidSchedule('0 9 * * 1-5')).toBe(true)
    expect(isValidSchedule('*/15 * * * *')).toBe(true)
    expect(isValidSchedule('0 9,18 1 */2 0,7')).toBe(true)
    expect(isValidSchedule('09:30')).toBe(true)
    expect(isValidSchedule('9:05')).toBe(true)
    expect(isValidSchedule('')).toBe(false)
    expect(isValidSchedule('every day')).toBe(false)
    expect(isValidSchedule('60 * * * *')).toBe(false)
    expect(isValidSchedule('0 24 * * *')).toBe(false)
    expect(isValidSchedule('24:00')).toBe(false)
    expect(isValidSchedule('0 9 * *')).toBe(false)
    expect(isValidSchedule('5-1 * * * *')).toBe(false)
  })

  it('treats day-of-week 7 as Sunday', () => {
    expect(parseSchedule('0 9 * * 7')?.dayOfWeek.has(0)).toBe(true)
  })
})

describe('isScheduleDue', () => {
  it('fires a daily HH:mm in the given timezone', () => {
    // 09:30 IST = 04:00 UTC
    expect(
      isScheduleDue('09:30', utc('2026-12-14T03:55:00'), utc('2026-12-14T04:00:00'), 'Asia/Kolkata'),
    ).toBe(true)
    expect(
      isScheduleDue('09:30', utc('2026-12-14T04:00:00'), utc('2026-12-14T04:05:00'), 'Asia/Kolkata'),
    ).toBe(false)
  })

  it('window is (after, upTo]: the start minute itself is excluded', () => {
    const at = utc('2026-12-14T04:00:00')
    expect(isScheduleDue('09:30', at, at, 'Asia/Kolkata')).toBe(false)
  })

  it('respects weekdays', () => {
    // Mon 09:00 IST due; Sun 2026-12-13 09:00 IST not.
    expect(
      isScheduleDue('0 9 * * 1-5', utc('2026-12-14T03:00:00'), utc('2026-12-14T03:31:00'), 'Asia/Kolkata'),
    ).toBe(true)
    expect(
      isScheduleDue('0 9 * * 1-5', utc('2026-12-13T03:00:00'), utc('2026-12-13T03:31:00'), 'Asia/Kolkata'),
    ).toBe(false)
  })

  it('uses OR when both day-of-month and day-of-week are restricted', () => {
    // 1st of month OR Monday. 2026-12-14 is a Monday, not the 1st.
    expect(
      isScheduleDue('0 0 1 * 1', utc('2026-12-13T18:00:00'), utc('2026-12-13T18:31:00'), 'Asia/Kolkata'),
    ).toBe(true)
  })

  it('catches a slot missed during an outage, but only within 24h', () => {
    expect(
      isScheduleDue('09:30', utc('2026-12-13T05:00:00'), utc('2026-12-14T05:00:00'), 'Asia/Kolkata'),
    ).toBe(true)
    // A slot 2 days back is outside the lookback window.
    expect(
      isScheduleDue('0 0 12 12 *', utc('2026-12-01T00:00:00'), utc('2026-12-14T00:00:00'), 'UTC'),
    ).toBe(false)
  })

  it('is never due for an invalid schedule, and falls back for a bad timezone', () => {
    expect(isScheduleDue('nope', utc('2026-12-14T00:00:00'), utc('2026-12-14T23:00:00'))).toBe(false)
    expect(
      isScheduleDue('09:30', utc('2026-12-14T03:55:00'), utc('2026-12-14T04:00:00'), 'Not/AZone'),
    ).toBe(true)
  })
})
