import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  access: null as Record<string, unknown> | null,
  error: null as { message: string } | null,
  calls: 0,
}));

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    rpc: async () => {
      h.calls++;
      return { data: h.access, error: h.error };
    },
  }),
}));

import { accountHasFeature, clearFeatureCache } from './features';
import { featureForPath } from '@/components/layout/plan-feature-gate';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
  clearFeatureCache();
  h.access = { status: 'active', features: { automations: true, flows: false } };
  h.error = null;
  h.calls = 0;
});
afterEach(() => vi.unstubAllEnvs());

describe('accountHasFeature', () => {
  it('follows the plan features for a usable account', async () => {
    expect(await accountHasFeature('acc', 'automations')).toBe(true);
    expect(await accountHasFeature('acc', 'flows')).toBe(false);
    expect(await accountHasFeature('acc', 'ai')).toBe(false);
  });

  it('is false for accounts that may not be used, whatever the plan says', async () => {
    for (const status of ['pending', 'suspended', 'expired', 'cancelled']) {
      clearFeatureCache();
      h.access = { status, features: { automations: true } };
      expect(await accountHasFeature('acc', 'automations'), status).toBe(false);
    }
  });

  it('caches per account', async () => {
    await accountHasFeature('acc', 'automations');
    await accountHasFeature('acc', 'flows');
    expect(h.calls).toBe(1);
  });

  it('fails open on a lookup error', async () => {
    h.error = { message: 'db down' };
    expect(await accountHasFeature('acc', 'flows')).toBe(true);
  });

  it('is skipped without Supabase configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    h.access = { status: 'suspended', features: {} };
    expect(await accountHasFeature('acc', 'flows')).toBe(true);
  });
});

describe('featureForPath', () => {
  it('maps gated sections and their sub-pages', () => {
    expect(featureForPath('/broadcasts')?.feature).toBe('broadcasts');
    expect(featureForPath('/broadcasts/new')?.feature).toBe('broadcasts');
    expect(featureForPath('/flows/abc')?.feature).toBe('flows');
    expect(featureForPath('/agents')?.feature).toBe('ai');
  });
  it('leaves other pages alone', () => {
    expect(featureForPath('/inbox')).toBeNull();
    expect(featureForPath('/broadcastsx')).toBeNull();
    expect(featureForPath('/settings')).toBeNull();
  });
});
