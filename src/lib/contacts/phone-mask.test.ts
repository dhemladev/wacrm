import { beforeEach, describe, expect, it, vi } from 'vitest';
import { maskPhone, viewerCanSeePhones } from './phone-mask';

describe('maskPhone', () => {
  it('keeps the first 4 and last 3 digits for every country', () => {
    expect(maskPhone('+91 98765 43210')).toBe('+9198•••••210');
    expect(maskPhone('919876543210')).toBe('9198•••••210');
    expect(maskPhone('+1 (415) 555-1234')).toBe('+1415••••234');
    expect(maskPhone('+44 7911 123456')).toBe('+4479•••••456');
    expect(maskPhone('+971 50 123 4567')).toBe('+9715•••••567');
    expect(maskPhone('+55 11 91234-5678')).toBe('+5511••••••678');
    expect(maskPhone('+86 138 0013 8000')).toBe('+8613••••••000');
  });

  it('handles short, empty and missing numbers', () => {
    expect(maskPhone('12345')).toBe('•••45');
    expect(maskPhone('')).toBe('');
    expect(maskPhone('no digits')).toBe('no digits');
    expect(maskPhone(null)).toBeNull();
    expect(maskPhone(undefined)).toBeNull();
  });

  it('never leaves more than 7 digits visible', () => {
    for (const p of ['+91 98765 43210', '+1 202 555 0143', '+234 803 123 4567', '+61 412 345 678']) {
      expect((maskPhone(p) ?? '').replace(/\D/g, '').length).toBeLessThanOrEqual(7);
    }
  });
});

describe('viewerCanSeePhones', () => {
  it('asks the database and fails closed', async () => {
    const rpc = vi.fn();
    const db = { rpc } as never;
    rpc.mockResolvedValueOnce({ data: true, error: null });
    expect(await viewerCanSeePhones(db, 'a1')).toBe(true);
    expect(rpc).toHaveBeenCalledWith('can_view_phone', { p_account: 'a1' });
    rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await viewerCanSeePhones(db, 'a1')).toBe(false);
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
    expect(await viewerCanSeePhones(db, 'a1')).toBe(false);
  });
});

// ---- broadcasts send to the stored number, not the masked one ----
const sent = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/auth/account', () => ({
  requirePermission: vi.fn(async () => ({ supabase: {}, accountId: 'a1', userId: 'u1' })),
  toErrorResponse: (e: unknown) => new Response(String(e), { status: 500 }),
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ success: true }), rateLimitResponse: vi.fn(), RATE_LIMITS: { broadcast: {} } }));
vi.mock('@/lib/whatsapp/numbers', () => ({ loadSendConfig: vi.fn(async () => ({ phone_number_id: 'pn', access_token: 'tok' })) }));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (v: string) => v }));
vi.mock('@/lib/whatsapp/template-body', () => ({ resolveTemplateRow: vi.fn(async () => ({ malformed: false, row: null, language: 'en' })) }));
vi.mock('@/lib/contacts/opt-out', () => ({ getOptedOutPhones: vi.fn(async () => new Set<string>()), isPhoneOptedOut: () => false }));
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTemplateMessage: vi.fn(async (a: { to: string }) => {
    sent.push(a.to);
    return { messageId: 'wamid.' + sent.length };
  }),
}));
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => {
    const q: Record<string, unknown> = {};
    let ids: string[] = [];
    let account = '';
    q.select = () => q;
    q.eq = (_k: string, v: string) => ((account = v), q);
    q.in = (_k: string, v: string[]) => ((ids = v), q);
    q.then = (res: (v: unknown) => unknown) =>
      res({
        data: [
          { id: '11111111-1111-4111-8111-111111111111', phone: '+919876543210', account_id: 'a1' },
          { id: '22222222-2222-4222-8222-222222222222', phone: '+14155551234', account_id: 'other' },
        ].filter((r) => ids.includes(r.id) && r.account_id === account),
        error: null,
      });
    return { from: () => q };
  },
}));

describe('broadcast route with masked numbers', () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it('sends to the real number of a contact in the workspace and echoes the masked one', async () => {
    const { POST } = await import('@/app/api/whatsapp/broadcast/route');
    const res = await POST(
      new Request('https://x/api/whatsapp/broadcast', {
        method: 'POST',
        body: JSON.stringify({
          template_name: 'promo',
          recipients: [
            { phone: '+9198•••••210', contact_id: '11111111-1111-4111-8111-111111111111' },
            { phone: '+1415••••234', contact_id: '22222222-2222-4222-8222-222222222222' },
          ],
        }),
      }) as never,
    );
    const body = await res.json();
    expect(sent).toEqual(['919876543210']);
    expect(body.results).toEqual([
      expect.objectContaining({ contact_id: '11111111-1111-4111-8111-111111111111', phone: '+9198•••••210', status: 'sent' }),
      expect.objectContaining({ contact_id: '22222222-2222-4222-8222-222222222222', phone: '+1415••••234', status: 'failed' }),
    ]);
    expect(JSON.stringify(body)).not.toContain('9876543210');
  });
});
