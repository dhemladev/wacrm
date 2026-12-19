import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---- shared fake Supabase (tables + rpc) ----
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, rpc: [] as { fn: string; args: unknown }[], features: new Set<string>(), status: 'active' }));
function fakeDb() {
  return {
    rpc: vi.fn(async (fn: string, args: unknown) => {
      state.rpc.push({ fn, args });
      if (fn === 'account_access') return { data: { status: state.status }, error: null };
      return { data: null, error: null };
    }),
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let op: 'select' | 'update' | 'upsert' = 'select';
      let patch: Row | null = null;
      const rows = () => (state.tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const run = () => {
        if (op === 'update') {
          const hit = rows();
          for (const r of hit) Object.assign(r, patch);
          return { data: hit, error: null };
        }
        if (op === 'upsert') {
          const list = (state.tables[table] ??= []);
          if (!list.some((r) => r.contact_id === patch!.contact_id && r.tag_id === patch!.tag_id)) list.push({ ...patch });
          return { data: null, error: null };
        }
        return { data: rows()[0] ?? null, error: null };
      };
      const q = {
        select: () => q,
        update: (p: Row) => ((op = 'update'), (patch = p), q),
        upsert: (p: Row) => ((op = 'upsert'), (patch = p), q),
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
        maybeSingle: async () => run(),
        then: (res: (v: unknown) => unknown) => res(run()),
      };
      return q;
    },
  };
}
const db = fakeDb();
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => db }));
vi.mock('@/lib/platform/features', () => ({ accountHasFeature: vi.fn(async (_a: string, f: string) => state.features.has(f)) }));

import {
  attributeSource,
  deviceOf,
  extractRefCode,
  generateWaCode,
  parseLinkInput,
  parseWidget,
  prefillWithRef,
  publicWidgetConfig,
  waMeUrl,
  WA_CODE_RE,
} from './links';
import { GET as redirect } from '@/app/w/[code]/route';
import { GET as widgetConfig } from '@/app/api/public/widget/[code]/route';
import { GET as widgetScript } from '@/app/widget.js/route';
import { shortLinkAction } from '@/lib/links/short-links';

const PHONE = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';

beforeEach(() => {
  state.tables = {
    wa_links: [
      { id: 'L1', account_id: 'a1', code: 'ab23cd', kind: 'link', name: 'Poster', prefill_text: 'Hi, I saw your poster', whatsapp_config_id: null, enabled: true, tag_id: 'T1', widget: {} },
      { id: 'W1', account_id: 'a1', code: 'wd45ef', kind: 'widget', name: 'Site', prefill_text: null, whatsapp_config_id: 'cfg2', enabled: true, tag_id: null, widget: { color: '#123456', greeting: 'Hello!', button_text: 'Talk' } },
      { id: 'X1', account_id: 'a2', code: 'zz99zz', kind: 'link', name: 'Other', prefill_text: null, whatsapp_config_id: null, enabled: false, tag_id: null, widget: {} },
    ],
    whatsapp_config: [
      { id: 'cfg1', account_id: 'a1', is_default: true, display_phone: '+91 98765 43210' },
    ],
    conversations: [{ id: 'cv1', account_id: 'a1', source_link_id: null }],
    contacts: [{ id: 'c1', account_id: 'a1', first_source_link_id: null }],
    contact_tags: [],
  };
  state.rpc = [];
  state.features = new Set(['growth_tools', 'website_widget']);
  state.status = 'active';
});

describe('link helpers', () => {
  it('makes 6-character codes without look-alike letters', () => {
    for (let i = 0; i < 50; i++) expect(generateWaCode()).toMatch(WA_CODE_RE);
    expect(generateWaCode(() => new Uint8Array([0, 1, 2, 3, 31, 32]))).toBe('abcd9a');
  });

  it('adds and reads the reference', () => {
    expect(prefillWithRef('Hi there ', 'ab23cd')).toBe('Hi there (ref ab23cd)');
    expect(prefillWithRef(null, 'ab23cd')).toBe('Hi! (ref ab23cd)');
    expect(extractRefCode('Hi there (ref ab23cd)')).toBe('ab23cd');
    expect(extractRefCode('Hello (REF: AB23CD) thanks')).toBe('ab23cd');
    expect(extractRefCode('my ref is ab23cd')).toBeNull();
    expect(extractRefCode(null)).toBeNull();
    expect(waMeUrl('+91 98765 43210', 'Hi (ref ab23cd)')).toBe('https://wa.me/919876543210?text=Hi%20(ref%20ab23cd)');
  });

  it('tells devices apart', () => {
    expect(deviceOf(PHONE)).toBe('mobile');
    expect(deviceOf('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('tablet');
    expect(deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0')).toBe('desktop');
  });

  it('checks link and widget settings', () => {
    expect(parseLinkInput({ name: '' }).ok).toBe(false);
    expect(parseLinkInput({ name: 'Poster', whatsapp_config_id: 'nope', utm_source: ' flyer ' })).toMatchObject({ ok: true, value: { kind: 'link', whatsapp_config_id: null, utm_source: 'flyer', widget: {} } });
    expect(parseWidget({ avatar_url: 'http://x.in/a.png' }).ok).toBe(false);
    expect(parseWidget({ delay_seconds: 500 }).ok).toBe(false);
    expect(parseWidget({ mobile: false, desktop: false }).ok).toBe(false);
    expect(parseWidget({ color: 'red', position: 'left', show_on: ['/a', 5, ''] })).toMatchObject({ ok: true, value: { color: '#25D366', position: 'left', show_on: ['/a'] } });
  });

  it('gives the widget only what the button needs', () => {
    const cfg = publicWidgetConfig({ code: 'wd45ef', prefill_text: 'secret?', widget: { color: '#123456' } }, 'https://wacrm.telesure.in');
    expect(cfg.href).toMatch(/\/w\/wd45ef$/);
    expect(JSON.stringify(cfg)).not.toMatch(/secret|account|phone/);
  });

  it('lets /w/<code> through the middleware on both hosts', () => {
    expect(shortLinkAction('url.example.in', '/w/ab23cd', 'url.example.in')).toEqual({ kind: 'pass' });
    expect(shortLinkAction('url.example.in', '/w/../admin', 'url.example.in')).toEqual({ kind: 'not_found' });
    expect(shortLinkAction('wacrm.telesure.in', '/w/ab23cd', 'url.example.in')).toEqual({ kind: 'pass' });
  });
});

describe('attribution', () => {
  it('records the first source, adds the tag, and ignores other workspaces', async () => {
    expect(await attributeSource(db as never, { accountId: 'a1', contactId: 'c1', conversationId: 'cv1', text: 'Hi, I saw your poster (ref ab23cd)', newContact: true })).toBe('L1');
    expect(state.tables.conversations[0].source_link_id).toBe('L1');
    expect(state.tables.contacts[0].first_source_link_id).toBe('L1');
    expect(state.tables.contact_tags).toEqual([{ contact_id: 'c1', tag_id: 'T1' }]);
    // A later link doesn't overwrite the first source.
    await attributeSource(db as never, { accountId: 'a1', contactId: 'c1', conversationId: 'cv1', text: 'again (ref wd45ef)', newContact: true });
    expect(state.tables.contacts[0].first_source_link_id).toBe('L1');
    expect(await attributeSource(db as never, { accountId: 'a1', contactId: 'c1', conversationId: 'cv1', text: '(ref zz99zz)' })).toBeNull();
    expect(await attributeSource(db as never, { accountId: 'a1', contactId: 'c1', conversationId: 'cv1', text: 'plain hello' })).toBeNull();
  });

  it('tags the chat but not the contact source for an existing customer', async () => {
    state.tables.contacts[0].first_source_link_id = null;
    state.tables.conversations[0].source_link_id = null;
    expect(await attributeSource(db as never, { accountId: 'a1', contactId: 'c1', conversationId: 'cv1', text: 'scanned (ref ab23cd)' })).toBe('L1');
    expect(state.tables.conversations[0].source_link_id).toBe('L1');
    expect(state.tables.contacts[0].first_source_link_id).toBeNull();
  });
});

describe('/w/<code>', () => {
  const call = (code: string, ua: string | null = PHONE) =>
    redirect(new Request(`https://wacrm.telesure.in/w/${code}?p=https://shop.in/a`, { headers: ua ? { 'user-agent': ua, referer: 'https://shop.in/a' } : {} }), { params: Promise.resolve({ code }) });

  it('counts a person and opens WhatsApp with the reference', async () => {
    const res = await call('ab23cd');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://wa.me/919876543210?text=' + encodeURIComponent('Hi, I saw your poster (ref ab23cd)'));
    expect(state.rpc).toContainEqual({ fn: 'record_wa_link_click', args: { p_link_id: 'L1', p_referrer: 'https://shop.in/a', p_page: 'https://shop.in/a', p_device: 'mobile' } });
  });

  it('falls back to the main number, skips counting bots, and refuses unknown or switched-off links', async () => {
    const w = await call('wd45ef', 'WhatsApp/2.23');
    expect(w.headers.get('location')).toMatch(/^https:\/\/wa\.me\/919876543210\?text=Hi!%20\(ref%20wd45ef\)$/);
    expect(state.rpc.some((r) => r.fn === 'record_wa_link_click')).toBe(false);
    expect((await call('zz99zz')).headers.get('location')).not.toMatch(/wa\.me/);
    expect((await call('NOPE')).headers.get('location')).not.toMatch(/wa\.me/);
  });
});

describe('widget endpoints', () => {
  const cfg = (code: string) => widgetConfig(new Request(`https://wacrm.telesure.in/api/public/widget/${code}`), { params: Promise.resolve({ code }) });

  it('serves widget settings to any site', async () => {
    const res = await cfg('wd45ef');
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const body = await res.json();
    expect(body).toMatchObject({ enabled: true, color: '#123456', greeting: 'Hello!', buttonText: 'Talk' });
    expect(body.href).toBe('https://wacrm.telesure.in/w/wd45ef');
  });

  it('hides plain links, missing plan features and blocked workspaces', async () => {
    expect((await cfg('ab23cd')).status).toBe(404);
    state.features.delete('website_widget');
    expect((await cfg('wd45ef')).status).toBe(404);
    state.features.add('website_widget');
    state.status = 'suspended';
    expect((await cfg('wd45ef')).status).toBe(404);
  });

  it('serves the script as JavaScript', async () => {
    const res = widgetScript();
    expect(res.headers.get('content-type')).toMatch(/javascript/);
    const js = await res.text();
    expect(js).toContain('/api/public/widget/');
    expect(() => new Function(js)).not.toThrow();
  });
});

describe('display phone backfill', () => {
  it('fetches a missing display phone from Meta once and saves it', async () => {
    const { ensureDisplayPhone } = await import('@/lib/whatsapp/display-phone');
    const { encrypt } = await import('@/lib/whatsapp/encryption');
    const updates: Record<string, unknown>[] = [];
    const db = { from: () => ({ update: (p: Record<string, unknown>) => (updates.push(p), { eq: () => ({ is: async () => ({ error: null }) }) }) }) };
    const verify = vi.fn(async () => ({ id: '1', display_phone_number: '+91 99828 99505' }));
    const row = { id: 'c1', phone_number_id: '1546', access_token: encrypt('tok'), display_phone: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await ensureDisplayPhone(db as any, row, { verify: verify as any })).toBe('+91 99828 99505');
    expect(verify).toHaveBeenCalledWith({ phoneNumberId: '1546', accessToken: 'tok' });
    expect(updates).toEqual([{ display_phone: '+91 99828 99505' }]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await ensureDisplayPhone(db as any, { ...row, display_phone: '+91 1' }, { verify: verify as any })).toBe('+91 1');
    expect(verify).toHaveBeenCalledTimes(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await ensureDisplayPhone(db as any, row, { verify: vi.fn(async () => { throw new Error('down'); }) as any })).toBeNull();
  });
});
