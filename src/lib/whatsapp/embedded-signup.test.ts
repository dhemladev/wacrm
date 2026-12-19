import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const meta = vi.hoisted(() => ({
  listWabaPhoneNumbers: vi.fn(),
  verifyPhoneNumber: vi.fn(),
  subscribeWabaToApp: vi.fn(),
  registerPhoneNumber: vi.fn(),
}));
vi.mock('./meta-api', () => meta);
vi.mock('@/lib/audit/write', () => ({ writeAudit: vi.fn(async () => {}) }));

import {
  completeEmbeddedSignup,
  embeddedSignupPublicConfig,
  exchangeCodeForToken,
  generatePin,
  isEmbeddedSignupEnabled,
  parseSignupInput,
  SignupError,
} from './embedded-signup';
import { decrypt } from './encryption';

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  return {
    tables,
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let patch: Row | null = null;
      let insert: Row | null = null;
      const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        neq: (k: string, v: unknown) => (filters.push((r) => r[k] !== v), q),
        limit: () => q,
        update: (p: Row) => ((patch = p), q),
        insert: (p: Row) => {
          insert = { id: `new-${(tables[table] ?? []).length}`, ...p };
          (tables[table] ??= []).push(insert);
          return q;
        },
        single: async () => ({ data: insert, error: null }),
        then: (res: (v: unknown) => unknown) => {
          if (patch) for (const r of rows()) Object.assign(r, patch);
          return res({ data: rows(), error: null });
        },
      };
      return q;
    },
  };
}

const env = { ...process.env };
beforeEach(() => {
  process.env.NEXT_PUBLIC_META_APP_ID = '123456';
  process.env.NEXT_PUBLIC_META_ES_CONFIG_ID = '987654';
  process.env.EMBEDDED_SIGNUP_ENABLED = 'true';
  meta.listWabaPhoneNumbers.mockResolvedValue([{ id: '555', display_phone_number: '+91 90000 00000' }]);
  meta.verifyPhoneNumber.mockResolvedValue({ id: '555', display_phone_number: '+91 90000 00000' });
  meta.subscribeWabaToApp.mockResolvedValue(undefined);
  meta.registerPhoneNumber.mockResolvedValue({ success: true });
});
afterEach(() => {
  process.env = { ...env };
});

const exchange = vi.fn(async () => 'EAAG' + 'x'.repeat(30));

describe('embedded signup', () => {
  it('is off unless every setting is present', () => {
    expect(isEmbeddedSignupEnabled()).toBe(true);
    expect(embeddedSignupPublicConfig()).toMatchObject({ appId: '123456', configId: '987654' });
    process.env.EMBEDDED_SIGNUP_ENABLED = 'false';
    expect(isEmbeddedSignupEnabled()).toBe(false);
    process.env.EMBEDDED_SIGNUP_ENABLED = 'true';
    delete process.env.NEXT_PUBLIC_META_ES_CONFIG_ID;
    expect(isEmbeddedSignupEnabled()).toBe(false);
  });

  it('parses input and makes 6-digit PINs', () => {
    expect(() => parseSignupInput({ code: '', waba_id: '1', phone_number_id: '2' })).toThrow(SignupError);
    expect(() => parseSignupInput({ code: 'c', waba_id: 'x', phone_number_id: '2' })).toThrow(/account details/);
    expect(parseSignupInput({ code: ' c ', waba_id: '111', phone_number_id: '555' })).toEqual({ code: 'c', wabaId: '111', phoneNumberId: '555' });
    for (let i = 0; i < 20; i++) expect(generatePin()).toMatch(/^\d{6}$/);
  });

  it('swaps the code for a token with the app secret', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 }));
    expect(await exchangeCodeForToken('the-code', fetcher as unknown as typeof fetch)).toBe('tok');
    const url = new URL((fetcher.mock.calls[0] as unknown as [string])[0]);
    expect(url.pathname).toMatch(/\/oauth\/access_token$/);
    expect(url.searchParams.get('client_id')).toBe('123456');
    expect(url.searchParams.get('client_secret')).toBe('test-meta-app-secret');
    expect(url.searchParams.get('code')).toBe('the-code');
    const bad = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'expired' } }), { status: 400 }));
    await expect(exchangeCodeForToken('x', bad as unknown as typeof fetch)).rejects.toThrow(/expired/);
  });

  it('saves the first number as the main one, with an encrypted PIN', async () => {
    const db = fakeDb({ whatsapp_config: [], embedded_signup_attempts: [] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await completeEmbeddedSignup(db as any, { accountId: 'a1', userId: 'u1' }, { code: 'c', wabaId: '111', phoneNumberId: '555' }, { exchange });
    expect(r).toMatchObject({ isDefault: true, registered: true, displayPhone: '+91 90000 00000' });
    const row = db.tables.whatsapp_config[0];
    expect(row).toMatchObject({ is_default: true, waba_id: '111', status: 'connected', account_id: 'a1' });
    const pin = decrypt(row.two_step_pin as string);
    expect(pin).toMatch(/^\d{6}$/);
    expect(meta.registerPhoneNumber).toHaveBeenCalledWith({ phoneNumberId: '555', accessToken: expect.any(String), pin });
    expect(decrypt(row.access_token as string)).toMatch(/^EAAG/);
    expect(db.tables.embedded_signup_attempts[0]).toMatchObject({ status: 'completed' });
  });

  it('adds an extra number on the same WABA and refuses a different WABA', async () => {
    const db = fakeDb({ whatsapp_config: [{ id: 'm', account_id: 'a1', waba_id: '111', phone_number_id: '444', is_default: true }], embedded_signup_attempts: [] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await completeEmbeddedSignup(db as any, { accountId: 'a1', userId: 'u1' }, { code: 'c', wabaId: '111', phoneNumberId: '555' }, { exchange });
    expect(r.isDefault).toBe(false);
    expect(db.tables.whatsapp_config).toHaveLength(2);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(completeEmbeddedSignup(db as any, { accountId: 'a1', userId: 'u1' }, { code: 'c', wabaId: '999', phoneNumberId: '777' }, { exchange })).rejects.toThrow(/Move to a new/);
  });

  it('refuses a number connected to another workspace and keeps a failed registration visible', async () => {
    const taken = fakeDb({ whatsapp_config: [{ id: 'x', account_id: 'other', waba_id: '111', phone_number_id: '555', is_default: true }] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(completeEmbeddedSignup(taken as any, { accountId: 'a1', userId: 'u1' }, { code: 'c', wabaId: '111', phoneNumberId: '555' }, { exchange })).rejects.toThrow(/another workspace/);

    meta.registerPhoneNumber.mockRejectedValueOnce(new Error('PIN mismatch'));
    const db = fakeDb({ whatsapp_config: [], embedded_signup_attempts: [] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await completeEmbeddedSignup(db as any, { accountId: 'a1', userId: 'u1' }, { code: 'c', wabaId: '111', phoneNumberId: '555' }, { exchange });
    expect(r.registered).toBe(false);
    expect(db.tables.whatsapp_config[0]).toMatchObject({ status: 'disconnected', two_step_pin: null });
  });

  it('connects a WhatsApp Business app number without registering it and starts both syncs (Coexistence)', async () => {
    expect(parseSignupInput({ code: 'c', waba_id: '111', phone_number_id: '', coexistence: true })).toMatchObject({ phoneNumberId: '', coexistence: true });
    expect(() => parseSignupInput({ code: 'c', waba_id: '111', phone_number_id: '' })).toThrow(SignupError);
    const startSync = vi.fn(async () => ({ contactsRequestId: 'rq-c', historyRequestId: 'rq-h', error: null }));
    const db = fakeDb({ whatsapp_config: [], embedded_signup_attempts: [] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await completeEmbeddedSignup(db as any, { accountId: 'a1', userId: 'u1' }, { code: 'c', wabaId: '111', phoneNumberId: '', coexistence: true }, { exchange, startSync });
    expect(meta.registerPhoneNumber).not.toHaveBeenCalled();
    expect(startSync).toHaveBeenCalledWith({ phoneNumberId: '555', accessToken: expect.stringMatching(/^EAAG/) });
    expect(r).toMatchObject({ registered: true, syncError: null });
    expect(db.tables.whatsapp_config[0]).toMatchObject({ phone_number_id: '555', status: 'connected', coexistence: true, two_step_pin: null, contacts_sync_request_id: 'rq-c', history_sync_request_id: 'rq-h', history_sync_status: 'requested' });

    meta.listWabaPhoneNumbers.mockResolvedValueOnce([{ id: '555' }, { id: '556' }]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(completeEmbeddedSignup(fakeDb({ whatsapp_config: [] }) as any, { accountId: 'a2', userId: 'u1' }, { code: 'c', wabaId: '111', phoneNumberId: '', coexistence: true }, { exchange, startSync })).rejects.toThrow(/which number/);
  });
});
