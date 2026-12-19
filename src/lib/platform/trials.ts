// ============================================================
// Telesure R7: free trials and the getting-started checklist.
//
// Telesure turns trials on in /admin/settings (plan, days, billing
// mode, template cap). New accounts then start as `trialing` (trigger
// in migration 924). The cron sends reminders 3 days and 1 day before
// the end and on the day; the send gate stops template messages once
// the trial's cap is used.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';

const DAY = 24 * 3600 * 1000;

export interface TrialSettings {
  trial_enabled: boolean;
  trial_plan_code: string | null;
  trial_days: number;
  trial_billing_mode: 'byo_meta' | 'wallet';
  trial_template_cap: number | null;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function parseTrialSettings(raw: unknown, planCodes: string[]): ParseResult<TrialSettings> {
  const b = (raw ?? {}) as Record<string, unknown>;
  const enabled = b.trial_enabled === true;
  const plan = typeof b.trial_plan_code === 'string' && b.trial_plan_code ? b.trial_plan_code : null;
  if (plan && !planCodes.includes(plan)) return { ok: false, error: 'Choose one of your plans.' };
  if (enabled && !plan) return { ok: false, error: 'Choose the plan trials use.' };
  const days = Number(b.trial_days);
  if (!Number.isInteger(days) || days < 1 || days > 90) return { ok: false, error: 'Trial length must be 1 to 90 days.' };
  const mode = b.trial_billing_mode === 'wallet' ? 'wallet' : 'byo_meta';
  let cap: number | null = null;
  if (b.trial_template_cap !== null && b.trial_template_cap !== undefined && b.trial_template_cap !== '') {
    cap = Number(b.trial_template_cap);
    if (!Number.isInteger(cap) || cap < 1 || cap > 1_000_000) return { ok: false, error: 'Template limit must be a whole number, or empty for no limit.' };
  }
  return { ok: true, value: { trial_enabled: enabled, trial_plan_code: plan, trial_days: days, trial_billing_mode: mode, trial_template_cap: cap } };
}

/** Which reminder is due now ('3', '1' or '0' days before the end), if any. */
export function trialReminderDue(periodEnd: string | null, now: number, sent: string[]): '3' | '1' | '0' | null {
  if (!periodEnd) return null;
  const left = new Date(periodEnd).getTime() - now;
  if (left < -DAY) return null;
  if (left <= DAY / 2) return sent.includes('0') ? null : '0';
  if (left <= DAY * 1.5) return sent.includes('1') || sent.includes('0') ? null : '1';
  if (left <= DAY * 3.5) return sent.length > 0 ? null : '3';
  return null;
}

export function trialReminderText(key: '3' | '1' | '0', planName: string | null): { title: string; body: string } {
  const plan = planName ? ` on ${planName}` : '';
  if (key === '0') return { title: 'Your free trial ends today', body: `You are on a free trial${plan}. Pick a plan in Billing to keep your chats, automations and broadcasts running.` };
  return {
    title: `Your free trial ends in ${key === '1' ? '1 day' : '3 days'}`,
    body: `You are on a free trial${plan}. Pick a plan in Billing so nothing stops.`,
  };
}

/** Cron: send due trial reminders to owners and admins. Returns how many accounts were reminded. */
export async function runTrialReminders(db: SupabaseClient = supabaseAdmin(), now = Date.now()): Promise<number> {
  const { data } = await db
    .from('account_subscriptions')
    .select('account_id, plan_code, period_end, trial_reminders')
    .eq('status', 'trialing')
    .not('period_end', 'is', null)
    .lte('period_end', new Date(now + 4 * DAY).toISOString())
    .gte('period_end', new Date(now - DAY).toISOString())
    .limit(200);
  const rows = (data ?? []) as { account_id: string; plan_code: string | null; period_end: string; trial_reminders: string[] | null }[];
  let sent = 0;
  for (const r of rows) {
    const key = trialReminderDue(r.period_end, now, r.trial_reminders ?? []);
    if (!key) continue;
    // Claim the reminder first so two cron ticks can't both send it.
    const next = [...(r.trial_reminders ?? []), key];
    const { data: claimed } = await db
      .from('account_subscriptions')
      .update({ trial_reminders: next })
      .eq('account_id', r.account_id)
      .eq('trial_reminders', `{${(r.trial_reminders ?? []).join(',')}}`)
      .select('account_id');
    if (!claimed || claimed.length === 0) continue;
    const [{ data: admins }, { data: plan }] = await Promise.all([
      db.from('profiles').select('user_id').eq('account_id', r.account_id).in('account_role', ['owner', 'admin']),
      r.plan_code ? db.from('plans').select('name').eq('code', r.plan_code).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    const text = trialReminderText(key, (plan as { name?: string } | null)?.name ?? null);
    const users = ((admins ?? []) as { user_id: string }[]).map((a) => a.user_id);
    if (users.length === 0) continue;
    // The notifications push trigger (914) sends these to devices.
    await db.from('notifications').insert(
      users.map((user_id) => ({ account_id: r.account_id, user_id, type: 'trial_ending', title: text.title, body: text.body })),
    );
    sent += 1;
  }
  return sent;
}

// ------------------------------------------------------------
// Getting started
// ------------------------------------------------------------

export interface OnboardingFacts {
  whatsappConnected: boolean;
  approvedTemplates: number;
  members: number;
  pendingInvites: number;
  contacts: number;
  aiActive: boolean;
  activeAutomations: number;
  broadcastsSent: number;
  status: string;
  dismissed: boolean;
}

export type OnboardingStepId = 'whatsapp' | 'template' | 'teammate' | 'contacts' | 'automation' | 'broadcast' | 'plan';

export interface OnboardingStep {
  id: OnboardingStepId;
  done: boolean;
  href: string;
}

export function onboardingSteps(f: OnboardingFacts): OnboardingStep[] {
  const steps: OnboardingStep[] = [
    { id: 'whatsapp', done: f.whatsappConnected, href: '/settings?tab=whatsapp' },
    { id: 'template', done: f.approvedTemplates > 0, href: '/settings?tab=templates' },
    { id: 'teammate', done: f.members + f.pendingInvites > 1, href: '/settings?tab=members' },
    { id: 'contacts', done: f.contacts >= 5, href: '/contacts' },
    { id: 'automation', done: f.aiActive || f.activeAutomations > 0, href: '/automations' },
    { id: 'broadcast', done: f.broadcastsSent > 0, href: '/broadcasts' },
  ];
  if (f.status === 'trialing') steps.push({ id: 'plan', done: false, href: '/billing' });
  return steps;
}

/** Show the card until every step is done or someone hides it. */
export function showOnboarding(f: OnboardingFacts): boolean {
  if (f.dismissed) return false;
  return onboardingSteps(f).some((s) => !s.done);
}

const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;

export async function loadOnboardingFacts(db: SupabaseClient, accountId: string): Promise<OnboardingFacts> {
  const head = { count: 'exact' as const, head: true };
  const [wa, templates, members, invites, contacts, ai, automations, broadcasts, sub, account] = await Promise.all([
    count(db.from('whatsapp_config').select('id', head).eq('account_id', accountId).eq('status', 'connected')),
    count(db.from('message_templates').select('id', head).eq('account_id', accountId).eq('status', 'APPROVED')),
    count(db.from('profiles').select('user_id', head).eq('account_id', accountId)),
    count(db.from('account_invitations').select('id', head).eq('account_id', accountId).is('accepted_at', null).gt('expires_at', new Date().toISOString())),
    count(db.from('contacts').select('id', head).eq('account_id', accountId)),
    db.from('ai_configs').select('is_active').eq('account_id', accountId).maybeSingle(),
    count(db.from('automations').select('id', head).eq('account_id', accountId).eq('is_active', true)),
    count(db.from('broadcasts').select('id', head).eq('account_id', accountId).in('status', ['sending', 'sent'])),
    db.from('account_subscriptions').select('status').eq('account_id', accountId).maybeSingle(),
    db.from('accounts').select('onboarding_dismissed_at').eq('id', accountId).maybeSingle(),
  ]);
  return {
    whatsappConnected: wa > 0,
    approvedTemplates: templates,
    members,
    pendingInvites: invites,
    contacts,
    aiActive: (ai.data as { is_active?: boolean } | null)?.is_active === true,
    activeAutomations: automations,
    broadcastsSent: broadcasts,
    status: (sub.data as { status?: string } | null)?.status ?? 'pending',
    dismissed: Boolean((account.data as { onboarding_dismissed_at?: string | null } | null)?.onboarding_dismissed_at),
  };
}
