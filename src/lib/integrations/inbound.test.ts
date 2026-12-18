import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hashInboundToken,
  looksLikeInboundToken,
  newInboundToken,
  parseInboundLead,
  readInboundBody,
  varKey,
} from './inbound';

describe('incoming lead tokens', () => {
  it('makes a URL-safe secret and stores only its hash', () => {
    const { token, hash, hint } = newInboundToken();
    expect(looksLikeInboundToken(token)).toBe(true);
    expect(hash).toBe(hashInboundToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(token.endsWith(hint)).toBe(true);
    expect(looksLikeInboundToken('wlh_short')).toBe(false);
    expect(looksLikeInboundToken('../../etc')).toBe(false);
  });
});

describe('parseInboundLead', () => {
  it('reads Zapier/Pabbly-style fields', () => {
    const r = parseInboundLead({
      'Phone Number': '+91 98765 43210',
      'First Name': 'Asha',
      'Last Name': 'Rao',
      Email: 'asha@example.in',
      tags: 'Website lead, Pune',
      fields: { City: 'Pune' },
      'Budget (₹)': 50000,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.lead).toMatchObject({
      phone: '+91 98765 43210',
      name: 'Asha Rao',
      email: 'asha@example.in',
      tags: ['Website lead', 'Pune'],
      fields: { City: 'Pune' },
    });
    expect(r.lead.vars).toMatchObject({ name: 'Asha Rao', city: 'Pune', budget: '50000', first_name: 'Asha' });
  });

  it('needs a phone and drops a bad email', () => {
    expect(parseInboundLead({ name: 'No phone' })).toMatchObject({ ok: false });
    expect(parseInboundLead({ phone: '123' })).toMatchObject({ ok: false });
    expect(parseInboundLead(null)).toMatchObject({ ok: false });
    expect(parseInboundLead([1])).toMatchObject({ ok: false });
    const r = parseInboundLead({ mobile: '9876543210', email: 'not-an-email' });
    expect(r.ok && r.lead.email).toBe(null);
  });

  it('caps tags and makes safe var keys', () => {
    const r = parseInboundLead({ phone: '9876543210', tags: Array.from({ length: 20 }, (_, i) => `t${i}`) });
    expect(r.ok && r.lead.tags).toHaveLength(10);
    expect(varKey('  Preferred Date / Time ')).toBe('preferred_date_time');
  });

  it('accepts form-encoded bodies', async () => {
    const req = new Request('http://x', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'phone=%2B919876543210&name=Ravi',
    });
    expect(await readInboundBody(req)).toEqual({ phone: '+919876543210', name: 'Ravi' });
    expect(await readInboundBody(new Request('http://x', { method: 'POST', body: 'nope' }))).toBeNull();
  });
});

// ── Route ───────────────────────────────────────────────────

const handleInboundLead = vi.fn();
const rpc = vi.fn();
let hookRow: Record<string, unknown> | null = null;
let hasApi = true;

vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({ data: hookRow });
      return b;
    },
    rpc: (...a: unknown[]) => rpc(...a),
  }),
}));
vi.mock('@/lib/platform/features', () => ({ accountHasFeature: async () => hasApi }));
vi.mock('./inbound-process', () => ({
  handleInboundLead: (...a: unknown[]) => handleInboundLead(...a),
  InboundLeadError: class extends Error {
    status = 400;
  },
}));

import { POST } from '@/app/api/inbound/[token]/route';
import { __resetRateLimitForTests } from '@/lib/rate-limit';

const TOKEN = 'wlh_' + 'a'.repeat(32);
const post = (body: unknown, token = TOKEN) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), {
    params: Promise.resolve({ token }),
  });

describe('POST /api/inbound/:token', () => {
  beforeEach(() => {
    __resetRateLimitForTests();
    hookRow = { id: 'h1', account_id: 'acct', name: 'Sheets', tag_ids: [], is_active: true };
    hasApi = true;
    rpc.mockResolvedValue({ error: null });
    handleInboundLead.mockResolvedValue({ contactId: 'c1', created: true });
  });

  it('refuses unknown, malformed and paused URLs', async () => {
    expect((await post({ phone: '9876543210' }, 'bad')).status).toBe(404);
    hookRow = null;
    expect((await post({ phone: '9876543210' })).status).toBe(404);
    hookRow = { id: 'h1', account_id: 'acct', name: 'S', tag_ids: [], is_active: false };
    expect((await post({ phone: '9876543210' })).status).toBe(404);
    expect(handleInboundLead).not.toHaveBeenCalled();
  });

  it('needs the plan feature and a phone', async () => {
    hasApi = false;
    expect((await post({ phone: '9876543210' })).status).toBe(403);
    hasApi = true;
    const res = await post({ name: 'x' });
    expect(res.status).toBe(400);
    expect(rpc).toHaveBeenCalledWith('touch_inbound_webhook', expect.objectContaining({ p_id: 'h1' }));
  });

  it('saves the lead', async () => {
    const res = await post({ phone: '+919876543210', name: 'Asha' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, contact_id: 'c1', created: true });
    expect(handleInboundLead).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'h1', account_id: 'acct' }),
      expect.objectContaining({ phone: '+919876543210', name: 'Asha' }),
      expect.anything(),
    );
  });
});
