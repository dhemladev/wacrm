// ============================================================
// Telesure R7: drip sequences, pure helpers (timing and validation).
// ============================================================

import { zoneOffsetMinutes } from '@/lib/reports/range';

export const MAX_STEPS = 30;
export const DELAY_UNITS = ['minutes', 'hours', 'days'] as const;
export type DelayUnit = (typeof DELAY_UNITS)[number];
export const STEP_CONDITIONS = ['always', 'no_reply', 'not_clicked'] as const;
export type StepCondition = (typeof STEP_CONDITIONS)[number];

export interface StepInput {
  delay_amount: number;
  delay_unit: DelayUnit;
  /** Minute of the local day (0–1439) to send at, or null for "as soon as the delay ends". */
  send_at_minute: number | null;
  condition: StepCondition;
  kind: 'template' | 'text';
  template_name: string | null;
  template_language: string | null;
  variables: string[];
  text: string | null;
}

export interface SequenceInput {
  name: string;
  description: string | null;
  stop_on_reply: boolean;
  stop_tag_id: string | null;
  allow_reenrol: boolean;
  quiet_start: number | null;
  quiet_end: number | null;
  whatsapp_config_id: string | null;
  segment_id: string | null;
  auto_enrol: boolean;
}

export interface QuietHours {
  start: number | null;
  end: number | null;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const optUuid = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null);
const hour = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 23 ? Number(v) : NaN);

export function parseSequenceInput(raw: unknown): Result<SequenceInput> {
  const b = (raw ?? {}) as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim().slice(0, 80) : '';
  if (!name) return { ok: false, error: 'Give the sequence a name.' };
  const description = typeof b.description === 'string' && b.description.trim() ? b.description.trim().slice(0, 500) : null;
  const qs = hour(b.quiet_start);
  const qe = hour(b.quiet_end);
  if (Number.isNaN(qs) || Number.isNaN(qe)) return { ok: false, error: 'Quiet hours must be whole hours from 0 to 23.' };
  if ((qs === null) !== (qe === null)) return { ok: false, error: 'Set both the start and end of quiet hours, or neither.' };
  if (qs !== null && qs === qe) return { ok: false, error: 'Quiet hours must start and end at different times.' };
  const segment = optUuid(b.segment_id);
  const auto = b.auto_enrol === true;
  if (auto && !segment) return { ok: false, error: 'Choose a saved segment to enrol new contacts from automatically.' };
  return {
    ok: true,
    value: {
      name,
      description,
      stop_on_reply: b.stop_on_reply !== false,
      stop_tag_id: optUuid(b.stop_tag_id),
      allow_reenrol: b.allow_reenrol === true,
      quiet_start: qs,
      quiet_end: qe,
      whatsapp_config_id: optUuid(b.whatsapp_config_id),
      segment_id: segment,
      auto_enrol: auto,
    },
  };
}

export function parseStepsInput(raw: unknown): Result<StepInput[]> {
  if (!Array.isArray(raw)) return { ok: false, error: 'Steps are missing.' };
  if (raw.length === 0) return { ok: false, error: 'Add at least one message.' };
  if (raw.length > MAX_STEPS) return { ok: false, error: `A sequence can have up to ${MAX_STEPS} messages.` };
  const out: StepInput[] = [];
  for (const [i, item] of raw.entries()) {
    const s = (item ?? {}) as Record<string, unknown>;
    const n = i + 1;
    const amount = Number(s.delay_amount);
    if (!Number.isInteger(amount) || amount < 0 || amount > 10000) return { ok: false, error: `Message ${n}: the wait must be a whole number.` };
    const unit = DELAY_UNITS.includes(s.delay_unit as DelayUnit) ? (s.delay_unit as DelayUnit) : null;
    if (!unit) return { ok: false, error: `Message ${n}: choose minutes, hours or days.` };
    let at: number | null = null;
    if (s.send_at_minute !== null && s.send_at_minute !== undefined && s.send_at_minute !== '') {
      at = Number(s.send_at_minute);
      if (!Number.isInteger(at) || at < 0 || at > 1439) return { ok: false, error: `Message ${n}: the send time is not valid.` };
      if (unit !== 'days') return { ok: false, error: `Message ${n}: a set time of day needs a wait in days.` };
    }
    const condition = STEP_CONDITIONS.includes(s.condition as StepCondition) ? (s.condition as StepCondition) : 'always';
    if (i === 0 && condition !== 'always') return { ok: false, error: 'The first message has nothing before it to check; send it always.' };
    const kind = s.kind === 'text' ? 'text' : 'template';
    if (kind === 'template') {
      const name = typeof s.template_name === 'string' ? s.template_name.trim() : '';
      if (!name) return { ok: false, error: `Message ${n}: choose a template.` };
      const vars = Array.isArray(s.variables) ? s.variables.map((v) => String(v ?? '').slice(0, 1000)).slice(0, 20) : [];
      out.push({ delay_amount: amount, delay_unit: unit, send_at_minute: at, condition, kind, template_name: name, template_language: typeof s.template_language === 'string' && s.template_language ? s.template_language : null, variables: vars, text: null });
    } else {
      const text = typeof s.text === 'string' ? s.text.trim() : '';
      if (!text) return { ok: false, error: `Message ${n}: write the message.` };
      if (text.length > 4096) return { ok: false, error: `Message ${n}: the message is too long.` };
      if (i === 0) return { ok: false, error: 'The first message must be a template: WhatsApp only allows free text within 24 hours of the customer writing.' };
      out.push({ delay_amount: amount, delay_unit: unit, send_at_minute: at, condition, kind, template_name: null, template_language: null, variables: [], text });
    }
  }
  return { ok: true, value: out };
}

const UNIT_MS: Record<DelayUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };

/** Minutes since local midnight of `at` in `timeZone`. */
export function localMinute(at: Date, timeZone: string): number {
  const local = new Date(at.getTime() + zoneOffsetMinutes(at, timeZone) * 60_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

/** Move `at` to `minute` of the same local day (or the next day if that time has passed). */
function atLocalMinute(at: Date, minute: number, timeZone: string, allowSameDay: boolean): Date {
  const offset = zoneOffsetMinutes(at, timeZone);
  const local = new Date(at.getTime() + offset * 60_000);
  const dayStart = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  let target = dayStart + minute * 60_000 - offset * 60_000;
  if (!allowSameDay || target < at.getTime()) target += 86_400_000;
  // Re-check the offset at the target instant (DST changes).
  const fix = zoneOffsetMinutes(new Date(target), timeZone) - offset;
  return new Date(target - fix * 60_000);
}

export function inQuietHours(at: Date, quiet: QuietHours, timeZone: string): boolean {
  if (quiet.start === null || quiet.end === null) return false;
  const h = Math.floor(localMinute(at, timeZone) / 60);
  return quiet.start < quiet.end ? h >= quiet.start && h < quiet.end : h >= quiet.start || h < quiet.end;
}

/** Push a time out of quiet hours to when they end. */
export function applyQuietHours(at: Date, quiet: QuietHours, timeZone: string): Date {
  if (!inQuietHours(at, quiet, timeZone)) return at;
  return atLocalMinute(at, (quiet.end as number) * 60, timeZone, true);
}

/** When a step should run, counting its wait from `from`. */
export function stepRunAt(from: Date, step: Pick<StepInput, 'delay_amount' | 'delay_unit' | 'send_at_minute'>, quiet: QuietHours, timeZone: string): Date {
  let at: Date;
  if (step.send_at_minute !== null && step.delay_unit === 'days') {
    // "N days later at 10:00": the local day N days on, at that time.
    const base = new Date(from.getTime() + step.delay_amount * UNIT_MS.days);
    at = atLocalMinute(base, step.send_at_minute, timeZone, true);
    if (step.delay_amount === 0 && at.getTime() < from.getTime()) at = atLocalMinute(from, step.send_at_minute, timeZone, false);
  } else {
    at = new Date(from.getTime() + step.delay_amount * UNIT_MS[step.delay_unit]);
  }
  return applyQuietHours(at, quiet, timeZone);
}

/** Short description of a step's timing for lists ("Day 2 at 10:00"). */
export function describeDelay(step: Pick<StepInput, 'delay_amount' | 'delay_unit' | 'send_at_minute'>, first: boolean): string {
  const when =
    step.delay_amount === 0
      ? first
        ? 'Right away'
        : 'Straight after'
      : `${step.delay_amount} ${step.delay_amount === 1 ? step.delay_unit.replace(/s$/, '') : step.delay_unit} ${first ? 'after enrolling' : 'later'}`;
  if (step.send_at_minute === null) return when;
  const hh = String(Math.floor(step.send_at_minute / 60)).padStart(2, '0');
  const mm = String(step.send_at_minute % 60).padStart(2, '0');
  return `${when} at ${hh}:${mm}`;
}
