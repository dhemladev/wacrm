import { describe, expect, it, vi } from 'vitest';
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: vi.fn() }));
import { onboardingSteps, parseTrialSettings, runTrialReminders, showOnboarding, trialReminderDue, type OnboardingFacts } from './trials';
import { kindForNotificationType, wants } from '@/lib/push/payload';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 19, 4, 0);
const end = (days: number) => new Date(NOW + days * DAY).toISOString();

describe('trial settings', () => {
  it('validates the form', () => {
    expect(parseTrialSettings({ trial_enabled: true, trial_days: 14 }, ['growth'])).toEqual({ ok: false, error: 'Choose the plan trials use.' });
    expect(parseTrialSettings({ trial_enabled: true, trial_plan_code: 'nope', trial_days: 14 }, ['growth']).ok).toBe(false);
    expect(parseTrialSettings({ trial_enabled: true, trial_plan_code: 'growth', trial_days: 0 }, ['growth']).ok).toBe(false);
    expect(parseTrialSettings({ trial_enabled: true, trial_plan_code: 'growth', trial_days: 14, trial_template_cap: 2.5 }, ['growth']).ok).toBe(false);
    expect(parseTrialSettings({ trial_enabled: true, trial_plan_code: 'growth', trial_days: 14, trial_billing_mode: 'wallet', trial_template_cap: 200 }, ['growth'])).toEqual({
      ok: true,
      value: { trial_enabled: true, trial_plan_code: 'growth', trial_days: 14, trial_billing_mode: 'wallet', trial_template_cap: 200 },
    });
    expect(parseTrialSettings({ trial_enabled: false, trial_days: 7, trial_template_cap: '' }, [])).toMatchObject({ ok: true, value: { trial_enabled: false, trial_template_cap: null, trial_billing_mode: 'byo_meta' } });
  });
});

describe('trial reminders', () => {
  it('sends 3-day, 1-day and last-day reminders once each', () => {
    expect(trialReminderDue(end(5), NOW, [])).toBeNull();
    expect(trialReminderDue(end(3), NOW, [])).toBe('3');
    expect(trialReminderDue(end(3), NOW, ['3'])).toBeNull();
    expect(trialReminderDue(end(1), NOW, ['3'])).toBe('1');
    expect(trialReminderDue(end(1), NOW, [])).toBe('1');
    expect(trialReminderDue(end(0.3), NOW, ['3', '1'])).toBe('0');
    expect(trialReminderDue(end(0.3), NOW, ['0'])).toBeNull();
    expect(trialReminderDue(end(-2), NOW, [])).toBeNull();
    expect(trialReminderDue(null, NOW, [])).toBeNull();
  });

  it('claims each reminder before notifying owners and admins', async () => {
    const inserted: unknown[] = [];
    const updates: { patch: unknown; filters: unknown[] }[] = [];
    let claimWins = true;
    const db = {
      from(table: string) {
        const filters: unknown[] = [];
        let patch: unknown = null;
        const q = {
          select: () => q,
          eq: (k: string, v: unknown) => (filters.push([k, v]), q),
          in: (k: string, v: unknown) => (filters.push([k, v]), q),
          not: () => q,
          lte: () => q,
          gte: () => q,
          limit: () => q,
          maybeSingle: async () => ({ data: { name: 'Growth' } }),
          update: (p: unknown) => ((patch = p), q),
          insert: async (rows: unknown[]) => (inserted.push(...rows), { error: null }),
          then: (res: (v: unknown) => unknown) => {
            if (table === 'account_subscriptions' && patch) {
              updates.push({ patch, filters: [...filters] });
              return res({ data: claimWins ? [{ account_id: 'a1' }] : [] });
            }
            if (table === 'account_subscriptions') return res({ data: [{ account_id: 'a1', plan_code: 'growth', period_end: end(1), trial_reminders: ['3'] }] });
            if (table === 'profiles') return res({ data: [{ user_id: 'u1' }, { user_id: 'u2' }] });
            return res({ data: [] });
          },
        };
        return q;
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await runTrialReminders(db as any, NOW)).toBe(1);
    expect(updates[0]).toEqual({ patch: { trial_reminders: ['3', '1'] }, filters: [['account_id', 'a1'], ['trial_reminders', '{3}']] });
    expect(inserted).toEqual([
      { account_id: 'a1', user_id: 'u1', type: 'trial_ending', title: 'Your free trial ends in 1 day', body: 'You are on a free trial on Growth. Pick a plan in Billing so nothing stops.' },
      { account_id: 'a1', user_id: 'u2', type: 'trial_ending', title: 'Your free trial ends in 1 day', body: 'You are on a free trial on Growth. Pick a plan in Billing so nothing stops.' },
    ]);
    claimWins = false;
    inserted.length = 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await runTrialReminders(db as any, NOW)).toBe(0);
    expect(inserted).toEqual([]);
  });

  it('always pushes trial alerts', () => {
    expect(kindForNotificationType('trial_ending')).toBe('account');
    expect(wants({ new_message: false, assigned: false, sla: false, weekly_report: false }, 'account')).toBe(true);
  });
});

describe('getting started', () => {
  const facts: OnboardingFacts = {
    whatsappConnected: true,
    approvedTemplates: 1,
    members: 1,
    pendingInvites: 1,
    contacts: 4,
    aiActive: false,
    activeAutomations: 2,
    broadcastsSent: 0,
    status: 'active',
    dismissed: false,
  };
  it('computes steps from real data', () => {
    expect(onboardingSteps(facts).map((s) => `${s.id}:${s.done}`)).toEqual([
      'whatsapp:true',
      'template:true',
      'teammate:true',
      'contacts:false',
      'automation:true',
      'broadcast:false',
    ]);
    expect(onboardingSteps({ ...facts, status: 'trialing' }).at(-1)).toEqual({ id: 'plan', done: false, href: '/billing' });
  });
  it('shows until done or hidden', () => {
    expect(showOnboarding(facts)).toBe(true);
    expect(showOnboarding({ ...facts, dismissed: true })).toBe(false);
    expect(showOnboarding({ ...facts, contacts: 50, broadcastsSent: 1 })).toBe(false);
    expect(showOnboarding({ ...facts, contacts: 50, broadcastsSent: 1, status: 'trialing' })).toBe(true);
  });
});
