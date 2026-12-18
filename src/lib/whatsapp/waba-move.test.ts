import { beforeEach, describe, expect, it, vi } from 'vitest';

const meta = vi.hoisted(() => ({
  listWabaPhoneNumbers: vi.fn(),
  listWabaTemplates: vi.fn(),
  registerPhoneNumber: vi.fn(),
  submitMessageTemplate: vi.fn(),
  subscribeWabaToApp: vi.fn(),
}));
vi.mock('@/lib/whatsapp/meta-api', () => meta);
vi.mock('@/lib/whatsapp/template-header-handle', () => ({ ensureMediaHeaderHandle: vi.fn(async () => {}) }));

import { checkMove, MoveError, parseMoveInput, payloadFromRow, runMove, shouldCopyTemplate } from './waba-move';

const token = 'EAA' + 'x'.repeat(40);

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>, rpc = vi.fn(async () => ({ data: 'move-1', error: null }))) {
  return {
    rpc,
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
        neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
        in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), q),
        not: (c: string) => (filters.push((r) => r[c] != null), q),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (r: { data: Row[]; count: number; error: null }) => unknown) =>
          resolve({ data: rows(), count: rows().length, error: null }),
      };
      const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      return q;
    },
  };
}

const tables = () => ({
  whatsapp_config: [
    { id: 'main', account_id: 'a1', label: null, display_phone: '+91 11', phone_number_id: '111', waba_id: '500', is_default: true },
    { id: 'sales', account_id: 'a1', label: 'Sales', display_phone: '+91 22', phone_number_id: '222', waba_id: '500', is_default: false },
    { id: 'x', account_id: 'a2', phone_number_id: '999', waba_id: '700', is_default: true },
  ],
  message_templates: [
    { id: 't1', account_id: 'a1', name: 'welcome', language: 'en', category: 'Marketing', status: 'APPROVED', meta_template_id: 'm1', body_text: 'Hi', buttons: [{ type: 'URL', text: 'Shop', url: 'https://x.in/r/{{1}}' }], link_destinations: { '0': 'https://shop.in' }, header_type: 'image', header_media_url: 'https://cdn/x.png', header_handle: 'old' },
    { id: 't2', account_id: 'a1', name: 'otp_old', language: 'en', category: 'Utility', status: 'REJECTED', meta_template_id: 'm2', body_text: 'x' },
    { id: 't3', account_id: 'a1', name: 'draft', language: 'en', category: 'Utility', status: 'DRAFT', meta_template_id: null, body_text: 'x' },
    { id: 't4', account_id: 'a1', name: 'order_update', language: 'en', category: 'Utility', status: 'PENDING', meta_template_id: 'm4', body_text: 'Order {{1}}' },
  ],
  whatsapp_forms: [{ id: 'f1', account_id: 'a1', meta_flow_id: 'flow1' }],
  ad_conversion_settings: [{ account_id: 'a1', enabled: true }],
});

const input = (numbers: { config_id: string; phone_number_id: string | null }[]) =>
  parseMoveInput({ waba_id: '800', access_token: token, pin: '123456', numbers });

beforeEach(() => {
  meta.listWabaPhoneNumbers.mockResolvedValue([
    { id: '811', display_phone_number: '+91 81' },
    { id: '822', display_phone_number: '+91 82' },
  ]);
  meta.listWabaTemplates.mockResolvedValue([{ id: 'n4', name: 'order_update', language: 'en', status: 'APPROVED' }]);
  meta.registerPhoneNumber.mockResolvedValue(undefined);
  meta.subscribeWabaToApp.mockResolvedValue(undefined);
  meta.submitMessageTemplate.mockResolvedValue({ id: 'n1', status: 'PENDING' });
});

describe('move input', () => {
  it('validates ids, token, PIN and duplicates', () => {
    expect(() => parseMoveInput({ waba_id: 'abc', access_token: token, numbers: [] })).toThrow(MoveError);
    expect(() => parseMoveInput({ waba_id: '800', access_token: 'short', numbers: [] })).toThrow(/access token/);
    expect(() => parseMoveInput({ waba_id: '800', access_token: token, pin: '12', numbers: [] })).toThrow(/6 digits/);
    expect(() =>
      parseMoveInput({ waba_id: '800', access_token: token, numbers: [{ config_id: 'a', phone_number_id: '1' }, { config_id: 'b', phone_number_id: '1' }] }),
    ).toThrow(/only once/);
    expect(input([{ config_id: 'main', phone_number_id: ' 811 ' }]).numbers[0].phone_number_id).toBe('811');
  });

  it('copies only templates Meta knows and has not rejected', () => {
    expect(shouldCopyTemplate({ status: 'APPROVED', meta_template_id: 'm' })).toBe(true);
    expect(shouldCopyTemplate({ status: 'PENDING', meta_template_id: 'm' })).toBe(true);
    expect(shouldCopyTemplate({ status: 'REJECTED', meta_template_id: 'm' })).toBe(false);
    expect(shouldCopyTemplate({ status: 'DRAFT', meta_template_id: null })).toBe(false);
  });

  it('rebuilds the payload with real link destinations and a fresh media upload', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = payloadFromRow(tables().message_templates[0] as any);
    expect(p.buttons?.[0]).toMatchObject({ destination: 'https://shop.in' });
    expect(p.header_handle).toBeUndefined();
    expect(p.header_media_url).toBe('https://cdn/x.png');
  });
});

describe('checkMove', () => {
  it('needs every number mapped and the main one moved', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables()) as any;
    await expect(checkMove(db, 'a1', input([{ config_id: 'main', phone_number_id: '811' }]))).rejects.toThrow(/Sales/);
    await expect(
      checkMove(db, 'a1', input([{ config_id: 'main', phone_number_id: null }, { config_id: 'sales', phone_number_id: '822' }])),
    ).rejects.toThrow(/main number/);
    await expect(
      checkMove(db, 'a1', input([{ config_id: 'main', phone_number_id: '833' }, { config_id: 'sales', phone_number_id: null }])),
    ).rejects.toThrow(/not in the new/);
  });

  it('refuses a number used by another workspace', async () => {
    meta.listWabaPhoneNumbers.mockResolvedValue([{ id: '999', display_phone_number: '+1' }]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables()) as any;
    await expect(
      checkMove(db, 'a1', input([{ config_id: 'main', phone_number_id: '999' }, { config_id: 'sales', phone_number_id: null }])),
    ).rejects.toThrow(/another workspace/);
  });

  it('previews numbers, templates, forms and ads', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables()) as any;
    const c = await checkMove(db, 'a1', input([{ config_id: 'main', phone_number_id: '811' }, { config_id: 'sales', phone_number_id: null }]));
    expect(c.numbers.map((n) => [n.config_id, n.remove, n.new_display_phone])).toEqual([
      ['main', false, '+91 81'],
      ['sales', true, null],
    ]);
    expect(c.templatesToCopy.map((t) => t.name)).toEqual(['welcome']);
    expect(c.templatesAlreadyThere.map((t) => t.name)).toEqual(['order_update']);
    expect(c.formsToRepublish).toBe(1);
    expect(c.adsToReconnect).toBe(true);
  });
});

describe('runMove', () => {
  it('subscribes, registers, copies templates and switches in one RPC', async () => {
    const rpc = vi.fn(async () => ({ data: 'move-1', error: null }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables(), rpc) as any;
    const r = await runMove(db, 'a1', 'u1', input([{ config_id: 'main', phone_number_id: '811' }, { config_id: 'sales', phone_number_id: '822' }]));
    expect(meta.subscribeWabaToApp).toHaveBeenCalledWith({ wabaId: '800', accessToken: token });
    expect(meta.registerPhoneNumber).toHaveBeenCalledTimes(2);
    expect(meta.submitMessageTemplate).toHaveBeenCalledTimes(1);
    expect(r.templates.find((t) => t.name === 'order_update')).toMatchObject({ meta_template_id: 'n4', status: 'APPROVED' });
    expect(r.templates.find((t) => t.name === 'welcome')).toMatchObject({ meta_template_id: 'n1', status: 'PENDING' });
    const [fn, args] = rpc.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(fn).toBe('move_whatsapp_account');
    expect(args.p_new_waba).toBe('800');
    expect(args.p_token).not.toBe(token); // stored encrypted
    expect(args.p_numbers).toEqual([
      expect.objectContaining({ config_id: 'main', phone_number_id: '811', registration_error: null }),
      expect.objectContaining({ config_id: 'sales', phone_number_id: '822' }),
    ]);
  });

  it('records a template Meta refuses instead of failing the move', async () => {
    meta.submitMessageTemplate.mockRejectedValue(new Error('Invalid parameter'));
    meta.registerPhoneNumber.mockRejectedValue(new Error('PIN mismatch'));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables()) as any;
    const r = await runMove(db, 'a1', 'u1', input([{ config_id: 'main', phone_number_id: '811' }, { config_id: 'sales', phone_number_id: null }]));
    expect(r.templates.find((t) => t.name === 'welcome')).toMatchObject({ meta_template_id: null, status: 'DRAFT' });
    expect(r.numbers[0].registration_error).toBeTruthy();
  });

  it('stops before switching when the WABA cannot be subscribed', async () => {
    meta.subscribeWabaToApp.mockRejectedValue(new Error('no permission'));
    const rpc = vi.fn();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables(), rpc) as any;
    await expect(
      runMove(db, 'a1', 'u1', input([{ config_id: 'main', phone_number_id: '811' }, { config_id: 'sales', phone_number_id: null }])),
    ).rejects.toThrow(MoveError);
    expect(rpc).not.toHaveBeenCalled();
  });
});
