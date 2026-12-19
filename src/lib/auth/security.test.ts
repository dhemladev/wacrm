import { describe, expect, it, vi } from 'vitest';
import { mfaRedirectFor } from './mfa-redirect';
import { safeNextPath } from './safe-next';
import { csvCell, toCsv } from '@/lib/csv/csv';
import { describeAction } from '@/components/settings/audit-log-panel';
import { defaultPermissions, PERMISSIONS } from '@/components/settings/custom-roles-card';
import { PERMISSION_KEYS } from './account';

const client = (aal: { currentLevel: string; nextLevel: string } | null, status: Record<string, boolean> = {}) => ({
  auth: { mfa: { getAuthenticatorAssuranceLevel: vi.fn(async () => ({ data: aal })) } },
  rpc: vi.fn(async () => ({ data: status })),
});

describe('2FA routing', () => {
  it('lets verified and non-2FA users through', async () => {
    expect(await mfaRedirectFor(client({ currentLevel: 'aal2', nextLevel: 'aal2' }), '/inbox')).toBeNull();
    expect(await mfaRedirectFor(client({ currentLevel: 'aal1', nextLevel: 'aal1' }), '/inbox')).toBeNull();
    expect(await mfaRedirectFor({ auth: {}, rpc: vi.fn() }, '/inbox')).toBeNull();
  });

  it('asks 2FA users for their code', async () => {
    expect(await mfaRedirectFor(client({ currentLevel: 'aal1', nextLevel: 'aal2' }), '/inbox?c=1')).toEqual({
      pathname: '/login/verify',
      search: '?next=%2Finbox%3Fc%3D1',
    });
  });

  it('sends users to set up 2FA when the workspace or admin area requires it', async () => {
    const setup = { pathname: '/settings', search: '?section=security&setup2fa=1' };
    expect(await mfaRedirectFor(client({ currentLevel: 'aal1', nextLevel: 'aal1' }, { account_requires: true }), '/inbox')).toEqual(setup);
    expect(await mfaRedirectFor(client({ currentLevel: 'aal1', nextLevel: 'aal1' }, { platform_admin: true }), '/admin')).toEqual(setup);
    expect(await mfaRedirectFor(client({ currentLevel: 'aal1', nextLevel: 'aal1' }, { platform_admin: true }), '/inbox')).toBeNull();
    // The set-up page itself stays reachable.
    expect(await mfaRedirectFor(client({ currentLevel: 'aal1', nextLevel: 'aal1' }, { account_requires: true }), '/settings')).toBeNull();
  });

  it('only follows same-site next paths', () => {
    expect(safeNextPath('/inbox?c=1')).toBe('/inbox?c=1');
    expect(safeNextPath('//evil.com')).toBe('/dashboard');
    expect(safeNextPath('/\\evil.com')).toBe('/dashboard');
    expect(safeNextPath('https://evil.com')).toBe('/dashboard');
    expect(safeNextPath('/login/verify')).toBe('/dashboard');
    expect(safeNextPath(null)).toBe('/dashboard');
  });
});

describe('roles and audit helpers', () => {
  it('keeps the UI and server permission lists in step', () => {
    expect([...PERMISSIONS]).toEqual([...PERMISSION_KEYS]);
  });

  it('defaults match the old Agent and Viewer abilities', () => {
    expect(defaultPermissions('agent')).toEqual({
      chats_all: true,
      contacts_export: true,
      contacts_delete: true,
      broadcasts_send: true,
      automations_manage: true,
      templates_manage: false,
      reports_view: false,
      contacts_phone_view: false,
    });
    expect(Object.entries(defaultPermissions('viewer')).filter(([, v]) => v)).toEqual([['chats_all', true]]);
  });

  it('describes actions and writes safe CSV', () => {
    expect(describeAction('chatbot_flow.updated')).toBe('chatbot flow updated');
    expect(describeAction('security.2fa_enabled')).toBe('security 2fa enabled');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(toCsv(['a'], [['b']])).toBe('\uFEFF"a"\r\n"b"');
  });
});
