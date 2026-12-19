import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  config: null as { account_id: string } | null,
  status: 'active' as string,
  configCalls: 0,
  canSend: true as boolean,
  trial: { trialing: false } as Record<string, unknown>,
}));

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            h.configCalls++;
            return { data: h.config, error: null };
          },
        }),
      }),
    }),
    rpc: async (name: string) =>
      name === 'account_wallet_state'
        ? { data: { can_send_templates: h.canSend }, error: null }
        : name === 'account_trial_state'
          ? { data: h.trial, error: null }
          : { data: { status: h.status }, error: null },
  }),
}));

import {
  AccountInactiveError,
  TrialLimitError,
  WalletEmptyError,
  assertSendingAllowed,
  assertTemplateSendAllowed,
  clearSendGateCache,
} from './send-gate';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
  clearSendGateCache();
  h.config = { account_id: 'acc-1' };
  h.status = 'active';
  h.configCalls = 0;
  h.canSend = true;
  h.trial = { trialing: false };
});
afterEach(() => vi.unstubAllEnvs());

describe('assertSendingAllowed', () => {
  it('allows active, trial and past-due accounts', async () => {
    for (const s of ['active', 'trialing', 'past_due']) {
      clearSendGateCache();
      h.status = s;
      await expect(assertSendingAllowed('pn-1'), s).resolves.toBeUndefined();
    }
  });

  it('blocks pending, suspended, cancelled and expired accounts', async () => {
    for (const s of ['pending', 'suspended', 'cancelled', 'expired']) {
      clearSendGateCache();
      h.status = s;
      await expect(assertSendingAllowed('pn-1'), s).rejects.toBeInstanceOf(AccountInactiveError);
    }
  });

  it('ignores numbers no account owns', async () => {
    h.config = null;
    await expect(assertSendingAllowed('pn-unknown')).resolves.toBeUndefined();
  });

  it('caches the lookup per number', async () => {
    await assertSendingAllowed('pn-1');
    await assertSendingAllowed('pn-1');
    expect(h.configCalls).toBe(1);
  });

  it('is skipped when Supabase is not configured (unit tests)', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    h.status = 'suspended';
    await expect(assertSendingAllowed('pn-1')).resolves.toBeUndefined();
  });
});

describe('assertTemplateSendAllowed', () => {
  it('allows templates while the wallet can pay', async () => {
    await expect(assertTemplateSendAllowed('pn-1')).resolves.toBeUndefined();
  });
  it('blocks templates once the wallet is exhausted', async () => {
    h.canSend = false;
    await expect(assertTemplateSendAllowed('pn-1')).rejects.toBeInstanceOf(WalletEmptyError);
  });
  it('ignores numbers no account owns', async () => {
    h.config = null;
    h.canSend = false;
    await expect(assertTemplateSendAllowed('pn-x')).resolves.toBeUndefined();
  });
});

describe('trial template cap (Telesure R7)', () => {
  it('allows templates under the cap and with no cap', async () => {
    h.trial = { trialing: true, cap: 100, used: 99 };
    await expect(assertTemplateSendAllowed('pn-1')).resolves.toBeUndefined();
    clearSendGateCache();
    h.trial = { trialing: true, cap: null, used: 5000 };
    await expect(assertTemplateSendAllowed('pn-1')).resolves.toBeUndefined();
  });

  it('blocks templates once the trial cap is used', async () => {
    h.trial = { trialing: true, cap: 100, used: 100 };
    await expect(assertTemplateSendAllowed('pn-1')).rejects.toBeInstanceOf(TrialLimitError);
    await expect(assertTemplateSendAllowed('pn-1')).rejects.toThrow(/100 template messages/);
  });
});
