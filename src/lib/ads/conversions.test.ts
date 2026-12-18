import { describe, expect, it } from 'vitest';
import { buildCapiPayload, explainCapiError, retryDelayMs, tooOld, type QueuedEvent } from './conversions';

const ev = (over: Partial<QueuedEvent> = {}): QueuedEvent => ({
  id: 'e1',
  account_id: 'a1',
  event_name: 'LeadSubmitted',
  event_id: 'lead:c1',
  ctwa_clid: 'ARAkLkA8rmlFeiCktEJQ',
  value: null,
  currency: null,
  attempts: 0,
  created_at: '2026-12-18T10:00:00Z',
  ...over,
});

describe('Conversions API payload', () => {
  it('sends WhatsApp business-messaging events with the click id, no phone', () => {
    const body = buildCapiPayload(
      [ev(), ev({ id: 'e2', event_name: 'Purchase', event_id: 'purchase:d1', value: '2499.00', currency: 'INR' })],
      'WABA123',
    ) as { data: Record<string, unknown>[]; partner_agent: string };
    expect(body.partner_agent).toBe('telesure_wacrm');
    expect(body.data[0]).toEqual({
      event_name: 'LeadSubmitted',
      event_time: Date.parse('2026-12-18T10:00:00Z') / 1000,
      event_id: 'lead:c1',
      action_source: 'business_messaging',
      messaging_channel: 'whatsapp',
      user_data: { whatsapp_business_account_id: 'WABA123', ctwa_clid: 'ARAkLkA8rmlFeiCktEJQ' },
    });
    expect(body.data[1]).toMatchObject({
      event_name: 'Purchase',
      custom_data: { currency: 'INR', value: 2499 },
    });
    expect(JSON.stringify(body)).not.toMatch(/phone|ph"/);
  });

  it('a purchase always carries a value and currency', () => {
    const body = buildCapiPayload([ev({ event_name: 'Purchase', value: null, currency: null })], 'W') as {
      data: { custom_data: unknown }[];
    };
    expect(body.data[0].custom_data).toEqual({ currency: 'INR', value: 0 });
  });

  it('backs off and gives up on stale events', () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([300_000, 600_000, 1_200_000, 2_400_000]);
    const now = new Date('2026-12-18T10:00:00Z');
    expect(tooOld(ev({ created_at: '2026-12-11T09:59:00Z' }), now)).toBe(true);
    expect(tooOld(ev({ created_at: '2026-12-12T10:00:00Z' }), now)).toBe(false);
  });

  it('explains Meta refusals in plain words', () => {
    expect(explainCapiError({ error: { code: 200, message: 'Permissions error' } }, 403)).toMatch(/whatsapp_business_manage_events/);
    expect(explainCapiError({ error: { code: 190, message: 'Invalid OAuth' } }, 401)).toMatch(/expired or was revoked/);
    expect(explainCapiError({}, 500)).toBe('Meta refused: HTTP 500');
  });
});
