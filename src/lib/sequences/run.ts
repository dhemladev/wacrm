// ============================================================
// Telesure R7: drip sequences, server side.
//
// enrolContacts / stopEnrollments are used by the API, the automation
// steps and the public API. runSequences is the cron worker: it claims
// due enrollments (claim_sequence_enrollments), checks the step's
// condition, sends through the automation sender (so wallet charges,
// the Marketing Messages route, trial limits and click tracking all
// apply) and schedules the next step. Replies and opt-outs are stopped
// by database triggers (migration 925).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { getOptedOutContactIds, isContactOptedOut } from '@/lib/contacts/opt-out';
import { workspaceTimeZone } from '@/lib/reports/data';
import { stepRunAt, type QuietHours, type StepInput } from './schedule';

export class SequenceError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface SequenceRow {
  id: string;
  account_id: string;
  name: string;
  status: 'draft' | 'active' | 'paused';
  stop_on_reply: boolean;
  stop_tag_id: string | null;
  allow_reenrol: boolean;
  quiet_start: number | null;
  quiet_end: number | null;
  whatsapp_config_id: string | null;
  segment_id: string | null;
  auto_enrol: boolean;
  created_by: string | null;
}

export interface StepRow extends StepInput {
  id: string;
  position: number;
}

export interface EnrollmentRow {
  id: string;
  account_id: string;
  sequence_id: string;
  contact_id: string;
  status: string;
  next_position: number;
  next_run_at: string | null;
  attempts: number;
  enrolled_at: string;
}

const quietOf = (s: Pick<SequenceRow, 'quiet_start' | 'quiet_end'>): QuietHours => ({ start: s.quiet_start, end: s.quiet_end });
const MAX_ENROL = 10_000;
const MAX_ATTEMPTS = 3;
const DAY = 86_400_000;

async function loadSequence(db: SupabaseClient, accountId: string, sequenceId: string): Promise<{ seq: SequenceRow; steps: StepRow[] }> {
  const [{ data: seq }, { data: steps }] = await Promise.all([
    db.from('sequences').select('*').eq('id', sequenceId).eq('account_id', accountId).maybeSingle(),
    db.from('sequence_steps').select('*').eq('sequence_id', sequenceId).eq('account_id', accountId).order('position'),
  ]);
  if (!seq) throw new SequenceError('Sequence not found.', 404);
  return { seq: seq as SequenceRow, steps: (steps ?? []) as StepRow[] };
}

/** Enrol contacts; returns how many started and why others didn't. */
export async function enrolContacts(
  db: SupabaseClient,
  args: { accountId: string; sequenceId: string; contactIds: string[]; source: 'manual' | 'segment' | 'automation' | 'api'; userId?: string | null; now?: number; ignoreReenrol?: boolean },
): Promise<{ enrolled: number; alreadyIn: number; optedOut: number; notFound: number }> {
  const now = args.now ?? Date.now();
  const { seq, steps } = await loadSequence(db, args.accountId, args.sequenceId);
  if (seq.status === 'draft') throw new SequenceError('Turn the sequence on before adding contacts.');
  const first = steps.find((s) => s.position === 1);
  if (!first) throw new SequenceError('The sequence has no messages yet.');
  const wanted = [...new Set(args.contactIds.filter((id) => typeof id === 'string'))].slice(0, MAX_ENROL);
  if (wanted.length === 0) return { enrolled: 0, alreadyIn: 0, optedOut: 0, notFound: 0 };

  // Only this workspace's contacts.
  const mine = new Set<string>();
  for (let i = 0; i < wanted.length; i += 500) {
    const { data } = await db.from('contacts').select('id').eq('account_id', args.accountId).in('id', wanted.slice(i, i + 500));
    for (const r of (data ?? []) as { id: string }[]) mine.add(r.id);
  }
  const optedOut = await getOptedOutContactIds(db, args.accountId);
  const existing = new Set<string>();
  for (let i = 0; i < wanted.length; i += 500) {
    let q = db.from('sequence_enrollments').select('contact_id').eq('sequence_id', seq.id).in('contact_id', wanted.slice(i, i + 500));
    if (seq.allow_reenrol && !args.ignoreReenrol) q = q.eq('status', 'active');
    const { data } = await q;
    for (const r of (data ?? []) as { contact_id: string }[]) existing.add(r.contact_id);
  }

  const tz = await workspaceTimeZone(db, args.accountId);
  const nextRunAt = stepRunAt(new Date(now), first, quietOf(seq), tz).toISOString();
  let notFound = 0;
  let opted = 0;
  let already = 0;
  const rows: Record<string, unknown>[] = [];
  for (const id of wanted) {
    if (!mine.has(id)) notFound += 1;
    else if (optedOut.has(id)) opted += 1;
    else if (existing.has(id)) already += 1;
    else rows.push({ account_id: args.accountId, sequence_id: seq.id, contact_id: id, next_position: 1, next_run_at: nextRunAt, source: args.source, enrolled_by: args.userId ?? null });
  }

  let enrolled = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const { error } = await db.from('sequence_enrollments').insert(chunk);
    if (!error) {
      enrolled += chunk.length;
      continue;
    }
    if (error.code !== '23505') throw new SequenceError('Could not add contacts.', 500);
    // Someone enrolled one of these at the same moment: go one by one.
    for (const row of chunk) {
      const { error: one } = await db.from('sequence_enrollments').insert(row);
      if (!one) enrolled += 1;
      else if (one.code === '23505') already += 1;
      else throw new SequenceError('Could not add contacts.', 500);
    }
  }
  return { enrolled, alreadyIn: already, optedOut: opted, notFound };
}

/** Stop active enrollments (one, a contact's, or a sequence's). */
export async function stopEnrollments(
  db: SupabaseClient,
  args: { accountId: string; reason: 'manual' | 'automation'; enrollmentId?: string; contactId?: string; sequenceId?: string },
): Promise<number> {
  if (!args.enrollmentId && !args.contactId && !args.sequenceId) return 0;
  let q = db
    .from('sequence_enrollments')
    .update({ status: 'stopped', stop_reason: args.reason, finished_at: new Date().toISOString(), next_run_at: null })
    .eq('account_id', args.accountId)
    .eq('status', 'active');
  if (args.enrollmentId) q = q.eq('id', args.enrollmentId);
  if (args.contactId) q = q.eq('contact_id', args.contactId);
  if (args.sequenceId) q = q.eq('sequence_id', args.sequenceId);
  const { data, error } = await q.select('id');
  if (error) throw new SequenceError('Could not stop.', 500);
  return (data ?? []).length;
}

/** Fill {{name}} / {{first_name}} / {{phone}} in template variables. */
export function fillVariables(vars: string[], contact: { name: string | null; phone: string | null }): string[] {
  const name = contact.name?.trim() || 'there';
  const first = name.split(/\s+/)[0];
  return vars.map((v) =>
    v
      .replace(/\{\{\s*(contact\.)?name\s*\}\}/gi, name)
      .replace(/\{\{\s*first_name\s*\}\}/gi, first)
      .replace(/\{\{\s*(contact\.)?phone\s*\}\}/gi, contact.phone ?? ''),
  );
}

async function findOrCreateConversation(db: SupabaseClient, accountId: string, contactId: string, configId: string, ownerId: string): Promise<string> {
  const find = async () =>
    (
      await db
        .from('conversations')
        .select('id')
        .eq('account_id', accountId)
        .eq('contact_id', contactId)
        .eq('whatsapp_config_id', configId)
        .order('created_at', { ascending: true })
        .limit(1)
    ).data as { id: string }[] | null;
  const found = await find();
  if (found && found.length > 0) return found[0].id;
  const { data, error } = await db
    .from('conversations')
    .insert({ account_id: accountId, user_id: ownerId, contact_id: contactId, whatsapp_config_id: configId })
    .select('id')
    .single();
  if (!error && data) return (data as { id: string }).id;
  const raced = await find();
  if (raced && raced.length > 0) return raced[0].id;
  throw new Error('Could not open a chat for this contact.');
}

export interface SendDeps {
  sendTemplate: (args: { accountId: string; userId: string; conversationId: string; contactId: string; templateName: string; language?: string; params?: string[] }) => Promise<{ whatsapp_message_id: string }>;
  sendText: (args: { accountId: string; userId: string; conversationId: string; contactId: string; text: string }) => Promise<{ whatsapp_message_id: string }>;
}

async function defaultDeps(): Promise<SendDeps> {
  const m = await import('@/lib/automations/meta-send');
  return { sendTemplate: m.engineSendTemplate, sendText: m.engineSendText };
}

interface Ctx {
  seq: SequenceRow;
  steps: StepRow[];
  tz: string;
  configId: string | null;
  ownerId: string;
}

export type StepOutcome = { kind: 'sent'; messageId: string; conversationId: string } | { kind: 'skipped'; detail: string; conversationId?: string } | { kind: 'failed'; detail: string };

/** Decide and send one step for one enrollment (no scheduling). */
export async function runStep(db: SupabaseClient, ctx: Ctx, e: EnrollmentRow, step: StepRow, deps: SendDeps, now: number): Promise<StepOutcome> {
  const { seq } = ctx;
  if (await isContactOptedOut(db, seq.account_id, e.contact_id)) return { kind: 'skipped', detail: 'opted out' };

  if (step.condition === 'no_reply') {
    const { data: convs } = await db.from('conversations').select('id').eq('account_id', seq.account_id).eq('contact_id', e.contact_id);
    const ids = ((convs ?? []) as { id: string }[]).map((c) => c.id);
    if (ids.length > 0) {
      const { count } = await db
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .in('conversation_id', ids)
        .eq('sender_type', 'customer')
        .gt('created_at', e.enrolled_at);
      if ((count ?? 0) > 0) return { kind: 'skipped', detail: 'they replied' };
    }
  }
  if (step.condition === 'not_clicked') {
    const { data: sends } = await db.from('sequence_sends').select('message_id').eq('enrollment_id', e.id).not('message_id', 'is', null);
    const wamids = ((sends ?? []) as { message_id: string }[]).map((s) => s.message_id);
    if (wamids.length > 0) {
      const { count } = await db.from('tracked_links').select('id', { count: 'exact', head: true }).in('whatsapp_message_id', wamids).gt('clicks', 0);
      if ((count ?? 0) > 0) return { kind: 'skipped', detail: 'they clicked' };
    }
  }

  if (!ctx.configId) return { kind: 'failed', detail: 'No WhatsApp number is connected.' };
  const { data: contact } = await db.from('contacts').select('name, phone').eq('id', e.contact_id).eq('account_id', seq.account_id).maybeSingle();
  if (!contact) return { kind: 'skipped', detail: 'contact deleted' };
  const conversationId = await findOrCreateConversation(db, seq.account_id, e.contact_id, ctx.configId, ctx.ownerId);
  const base = { accountId: seq.account_id, userId: ctx.ownerId, conversationId, contactId: e.contact_id };

  if (step.kind === 'text') {
    const { data: last } = await db
      .from('messages')
      .select('created_at')
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const lastAt = last ? new Date((last as { created_at: string }).created_at).getTime() : 0;
    if (now - lastAt > DAY) return { kind: 'skipped', detail: 'outside the 24-hour window', conversationId };
    const r = await deps.sendText({ ...base, text: step.text ?? '' });
    return { kind: 'sent', messageId: r.whatsapp_message_id, conversationId };
  }
  const r = await deps.sendTemplate({
    ...base,
    templateName: step.template_name ?? '',
    language: step.template_language ?? undefined,
    params: fillVariables(step.variables ?? [], contact as { name: string | null; phone: string | null }),
  });
  return { kind: 'sent', messageId: r.whatsapp_message_id, conversationId };
}

/** Cron worker. Returns how many enrollments it handled. */
export async function runSequences(db: SupabaseClient = supabaseAdmin(), now = Date.now(), deps?: SendDeps, limit = 100): Promise<number> {
  const { data, error } = await db.rpc('claim_sequence_enrollments', { p_limit: limit });
  if (error) throw new Error(`claim_sequence_enrollments: ${error.message}`);
  const claimed = (data ?? []) as EnrollmentRow[];
  if (claimed.length === 0) return 0;
  const send = deps ?? (await defaultDeps());
  const ctxBySeq = new Map<string, Ctx | null>();

  for (const e of claimed) {
    let ctx = ctxBySeq.get(e.sequence_id);
    if (ctx === undefined) {
      try {
        const { seq, steps } = await loadSequence(db, e.account_id, e.sequence_id);
        const [tz, { data: account }] = await Promise.all([workspaceTimeZone(db, e.account_id), db.from('accounts').select('owner_user_id').eq('id', e.account_id).maybeSingle()]);
        let configId = seq.whatsapp_config_id;
        if (!configId) {
          const { data: cfg } = await db.from('whatsapp_config').select('id').eq('account_id', e.account_id).eq('is_default', true).maybeSingle();
          configId = (cfg as { id: string } | null)?.id ?? null;
        }
        ctx = { seq, steps, tz, configId, ownerId: seq.created_by ?? (account as { owner_user_id: string } | null)?.owner_user_id ?? '' };
      } catch {
        ctx = null;
      }
      ctxBySeq.set(e.sequence_id, ctx);
    }
    if (!ctx) continue;
    await processEnrollment(db, ctx, e, send, now);
  }
  return claimed.length;
}

export async function processEnrollment(db: SupabaseClient, ctx: Ctx, e: EnrollmentRow, deps: SendDeps, now: number): Promise<void> {
  const step = ctx.steps.find((s) => s.position === e.next_position);
  const nowIso = new Date(now).toISOString();
  if (!step) {
    await db.from('sequence_enrollments').update({ status: 'completed', finished_at: nowIso, next_run_at: null, locked_until: null }).eq('id', e.id).eq('status', 'active');
    return;
  }
  let outcome: StepOutcome;
  try {
    outcome = await runStep(db, ctx, e, step, deps, now);
  } catch (err) {
    outcome = { kind: 'failed', detail: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
  }

  await db.from('sequence_sends').insert({
    account_id: e.account_id,
    sequence_id: e.sequence_id,
    enrollment_id: e.id,
    step_id: step.id,
    position: step.position,
    contact_id: e.contact_id,
    conversation_id: 'conversationId' in outcome ? outcome.conversationId ?? null : null,
    message_id: outcome.kind === 'sent' ? outcome.messageId : null,
    status: outcome.kind,
    detail: outcome.kind === 'sent' ? null : outcome.detail,
  });

  if (outcome.kind === 'skipped' && outcome.detail === 'opted out') {
    await db.from('sequence_enrollments').update({ status: 'stopped', stop_reason: 'opted_out', finished_at: nowIso, next_run_at: null, locked_until: null }).eq('id', e.id).eq('status', 'active');
    return;
  }
  if (outcome.kind === 'failed') {
    const attempts = e.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await db.from('sequence_enrollments').update({ status: 'stopped', stop_reason: 'failed', attempts, finished_at: nowIso, next_run_at: null, locked_until: null }).eq('id', e.id).eq('status', 'active');
    } else {
      await db
        .from('sequence_enrollments')
        .update({ attempts, next_run_at: new Date(now + attempts * 30 * 60_000).toISOString(), locked_until: null })
        .eq('id', e.id)
        .eq('status', 'active');
    }
    return;
  }

  const next = ctx.steps.find((s) => s.position === step.position + 1);
  if (!next) {
    await db
      .from('sequence_enrollments')
      .update({ status: 'completed', next_position: step.position + 1, finished_at: nowIso, next_run_at: null, attempts: 0, locked_until: null, ...(outcome.kind === 'sent' ? { last_sent_at: nowIso } : {}) })
      .eq('id', e.id)
      .eq('status', 'active');
    return;
  }
  await db
    .from('sequence_enrollments')
    .update({
      next_position: next.position,
      next_run_at: stepRunAt(new Date(now), next, quietOf(ctx.seq), ctx.tz).toISOString(),
      attempts: 0,
      locked_until: null,
      ...(outcome.kind === 'sent' ? { last_sent_at: nowIso } : {}),
    })
    .eq('id', e.id)
    .eq('status', 'active');
}

/**
 * Cron: sequences set to enrol new segment matches automatically, at
 * most once an hour each. Segment queries normally rely on RLS, so the
 * results are filtered to the sequence's workspace here.
 */
export async function runSequenceAutoEnrol(db: SupabaseClient = supabaseAdmin(), now = Date.now()): Promise<number> {
  const hourAgo = new Date(now - 3_600_000).toISOString();
  const { data } = await db
    .from('sequences')
    .select('id, account_id, segment_id, auto_enrol_checked_at')
    .eq('status', 'active')
    .eq('auto_enrol', true)
    .not('segment_id', 'is', null)
    .or(`auto_enrol_checked_at.is.null,auto_enrol_checked_at.lt.${hourAgo}`)
    .limit(5);
  let total = 0;
  for (const s of (data ?? []) as { id: string; account_id: string; segment_id: string; auto_enrol_checked_at: string | null }[]) {
    const claim = db.from('sequences').update({ auto_enrol_checked_at: new Date(now).toISOString() }).eq('id', s.id);
    const { data: claimed } = await (s.auto_enrol_checked_at ? claim.eq('auto_enrol_checked_at', s.auto_enrol_checked_at) : claim.is('auto_enrol_checked_at', null)).select('id');
    if (!claimed || claimed.length === 0) continue;
    try {
      const ids = await segmentContactIds(db, s.account_id, s.segment_id);
      if (ids.length === 0) continue;
      const r = await enrolContacts(db, { accountId: s.account_id, sequenceId: s.id, contactIds: ids, source: 'segment', now, ignoreReenrol: true });
      total += r.enrolled;
    } catch (err) {
      console.warn('[sequences] auto-enrol failed', s.id, err instanceof Error ? err.message : err);
    }
  }
  return total;
}

/** Contact ids matching a saved segment, limited to the workspace. */
export async function segmentContactIds(db: SupabaseClient, accountId: string, segmentId: string): Promise<string[]> {
  const { data: seg } = await db.from('contact_segments').select('audience').eq('id', segmentId).eq('account_id', accountId).maybeSingle();
  if (!seg) throw new SequenceError('Segment not found.', 404);
  const { parseSegmentAudience } = await import('@/lib/segments');
  const audience = parseSegmentAudience((seg as { audience: unknown }).audience);
  if (!audience) throw new SequenceError('This segment can no longer be used.');
  if (audience.type === 'all') {
    const { phoneCountryLikePattern } = await import('@/lib/contacts/phone-country');
    const pattern = phoneCountryLikePattern(audience.countryCode);
    const out: string[] = [];
    for (let from = 0; out.length < MAX_ENROL; from += 1000) {
      let q = db.from('contacts').select('id').eq('account_id', accountId);
      if (pattern) q = q.like('phone_normalized', pattern);
      const { data: page } = await q.order('id').range(from, from + 999);
      const rows = (page ?? []) as { id: string }[];
      out.push(...rows.map((r) => r.id));
      if (rows.length < 1000) break;
    }
    return out.slice(0, MAX_ENROL);
  }
  const { resolveAudienceContacts } = await import('@/lib/broadcast-audience');
  const contacts = await resolveAudienceContacts(db, audience, async () => []);
  return contacts.filter((c) => (c as { account_id?: string }).account_id === accountId).map((c) => c.id).slice(0, MAX_ENROL);
}
