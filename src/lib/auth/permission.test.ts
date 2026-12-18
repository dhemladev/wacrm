import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
let role = 'agent';
let aal: { currentLevel: string; nextLevel: string } = { currentLevel: 'aal1', nextLevel: 'aal1' };
let accountHidden = false;

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: 'u1' } }, error: null }),
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: aal }) },
    },
    rpc: (...a: unknown[]) => rpc(...a),
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () =>
        table === 'profiles'
          ? { data: { account_id: 'acct', account_role: role }, error: null }
          : { data: accountHidden ? null : { id: 'acct', name: 'Acme' }, error: null };
      return b;
    },
  }),
}));

import { MfaRequiredError, requirePermission } from './account';

describe('requirePermission', () => {
  beforeEach(() => {
    rpc.mockReset();
    role = 'agent';
    aal = { currentLevel: 'aal1', nextLevel: 'aal1' };
    accountHidden = false;
  });

  it('lets admins through without asking the database', async () => {
    role = 'admin';
    rpc.mockResolvedValue({ data: { account_requires: false } });
    await expect(requirePermission('templates_manage')).resolves.toMatchObject({ role: 'admin' });
    expect(rpc).not.toHaveBeenCalledWith('has_permission', expect.anything());
  });

  it('follows the custom role switch for agents', async () => {
    rpc.mockImplementation(async (fn: string) => (fn === 'has_permission' ? { data: false, error: null } : { data: {} }));
    await expect(requirePermission('broadcasts_send')).rejects.toThrow(/role does not allow/);
    rpc.mockImplementation(async (fn: string) => (fn === 'has_permission' ? { data: true, error: null } : { data: {} }));
    await expect(requirePermission('broadcasts_send')).resolves.toMatchObject({ role: 'agent' });
  });

  it('fails closed on a database error', async () => {
    rpc.mockImplementation(async (fn: string) => (fn === 'has_permission' ? { data: null, error: { message: 'x' } } : { data: {} }));
    await expect(requirePermission('contacts_export')).rejects.toThrow();
  });

  it('blocks a 2FA user who has not entered the code', async () => {
    aal = { currentLevel: 'aal1', nextLevel: 'aal2' };
    await expect(requirePermission('contacts_export')).rejects.toBeInstanceOf(MfaRequiredError);
  });

  it('blocks a user without 2FA when the workspace requires it', async () => {
    // RLS hides the workspace from them; the error explains why.
    accountHidden = true;
    rpc.mockImplementation(async (fn: string) => (fn === 'my_mfa_status' ? { data: { account_requires: true } } : { data: true }));
    await expect(requirePermission('contacts_export')).rejects.toBeInstanceOf(MfaRequiredError);
  });
});
