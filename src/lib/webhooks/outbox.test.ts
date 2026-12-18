import { describe, expect, it, vi } from 'vitest';

const dispatch = vi.fn();
const rpc = vi.fn();
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({ rpc: (...a: unknown[]) => rpc(...a) }) }));
vi.mock('./deliver', () => ({ dispatchWebhookEvent: (...a: unknown[]) => dispatch(...a) }));

import { drainWebhookOutbox } from './outbox';

describe('drainWebhookOutbox', () => {
  it('claims a batch and delivers known events only', async () => {
    rpc.mockResolvedValue({
      data: [
        { account_id: 'a1', event: 'deal.won', data: { deal_id: 'd1' } },
        { account_id: 'a1', event: 'not.real', data: {} },
      ],
      error: null,
    });
    expect(await drainWebhookOutbox()).toBe(1);
    expect(rpc).toHaveBeenCalledWith('claim_webhook_outbox', { p_limit: 500 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(expect.anything(), 'a1', 'deal.won', { deal_id: 'd1' });
  });

  it('does nothing when the claim fails', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect(await drainWebhookOutbox()).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });
});
