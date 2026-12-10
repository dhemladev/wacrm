import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  claim: vi.fn(),
  release: vi.fn(async () => undefined),
  markSending: vi.fn(async () => undefined),
  plan: vi.fn(),
  deliver: vi.fn(async () => undefined),
  finalize: vi.fn(async () => undefined),
}));

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }));

vi.mock('@/lib/whatsapp/broadcast-resume', () => ({
  claimBroadcastDelivery: h.claim,
  releaseBroadcastDelivery: h.release,
  markBroadcastSending: h.markSending,
  planBroadcastResume: h.plan,
}));

vi.mock('@/lib/whatsapp/broadcast-core', () => {
  class BroadcastError extends Error {
    constructor(
      readonly code: string,
      message: string,
      readonly status = 400,
    ) {
      super(message);
    }
  }
  return {
    BroadcastError,
    deliverBroadcast: h.deliver,
    finalizeBroadcastStatus: h.finalize,
  };
});

import { BroadcastError } from '@/lib/whatsapp/broadcast-core';
import { runDueScheduledBroadcasts } from './broadcast-scheduler';

/** Minimal query-builder stub: records filters, resolves to `rows`. */
function fakeDb(rows: { id: string; account_id: string; status: string }[]) {
  const updates: { values: Record<string, unknown>; id: unknown }[] = [];
  const calls: string[] = [];
  const select = {
    in: (col: string) => (calls.push(`in:${col}`), select),
    not: (col: string, op: string) => (calls.push(`not:${col}:${op}`), select),
    lte: (col: string) => (calls.push(`lte:${col}`), select),
    order: () => select,
    limit: async () => ({ data: rows, error: null }),
  };
  const db = {
    from: () => ({
      select: () => select,
      update: (values: Record<string, unknown>) => ({
        eq: async (_col: string, id: unknown) => {
          updates.push({ values, id });
          return { error: null };
        },
      }),
    }),
  };
  return { db: db as never, updates, calls };
}

function planOf(n: number, remaining: number) {
  return {
    plan: { planned: Array.from({ length: n }, (_, i) => ({ recipientRowId: `r${i}` })) },
    remaining,
    unsendable: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.claim.mockResolvedValue(true);
});

describe('runDueScheduledBroadcasts', () => {
  it('only looks at scheduled (or cron-driven sending) campaigns that are due', async () => {
    const { db, calls } = fakeDb([]);
    await runDueScheduledBroadcasts({ budgetMs: 10_000, db });
    expect(calls).toEqual(['in:status', 'not:scheduled_at:is', 'lte:scheduled_at']);
  });

  it('sends a due campaign in passes until nothing remains, then releases the lock', async () => {
    const { db } = fakeDb([{ id: 'b1', account_id: 'a1', status: 'scheduled' }]);
    h.plan.mockResolvedValueOnce(planOf(100, 50)).mockResolvedValueOnce(planOf(50, 0));

    const result = await runDueScheduledBroadcasts({ budgetMs: 10_000, db });

    expect(h.claim).toHaveBeenCalledWith(db, 'a1', 'b1');
    expect(h.plan).toHaveBeenCalledTimes(2);
    expect(h.plan.mock.calls[0].slice(1)).toEqual(['a1', 'b1', 'pending', 100]);
    expect(h.markSending).toHaveBeenCalledTimes(1);
    expect(h.deliver).toHaveBeenCalledTimes(2);
    expect(h.release).toHaveBeenCalledWith(db, 'b1');
    expect(result).toEqual({ started: 1, recipients: 150 });
  });

  it('skips a campaign another sender holds the lock on', async () => {
    const { db } = fakeDb([{ id: 'b1', account_id: 'a1', status: 'scheduled' }]);
    h.claim.mockResolvedValue(false);

    const result = await runDueScheduledBroadcasts({ budgetMs: 10_000, db });

    expect(h.plan).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
    expect(result).toEqual({ started: 0, recipients: 0 });
  });

  it('finalizes a campaign with nothing left to send', async () => {
    const { db } = fakeDb([{ id: 'b1', account_id: 'a1', status: 'sending' }]);
    h.plan.mockRejectedValue(new BroadcastError('nothing_to_resume', 'none', 400));

    await runDueScheduledBroadcasts({ budgetMs: 10_000, db });

    expect(h.finalize).toHaveBeenCalledWith(db, 'b1');
    expect(h.deliver).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledWith(db, 'b1');
  });

  it('fails a campaign that cannot be sent (e.g. WhatsApp not configured)', async () => {
    const { db, updates } = fakeDb([{ id: 'b1', account_id: 'a1', status: 'scheduled' }]);
    h.plan.mockRejectedValue(new BroadcastError('whatsapp_not_configured', 'no config', 400));

    await runDueScheduledBroadcasts({ budgetMs: 10_000, db });

    expect(updates).toEqual([
      { values: expect.objectContaining({ status: 'failed' }), id: 'b1' },
    ]);
    expect(h.release).toHaveBeenCalledWith(db, 'b1');
  });

  it('leaves a campaign for the next tick after a transient read error', async () => {
    const { db, updates } = fakeDb([{ id: 'b1', account_id: 'a1', status: 'scheduled' }]);
    h.plan.mockRejectedValue(new BroadcastError('internal', 'read failed', 500));

    await runDueScheduledBroadcasts({ budgetMs: 10_000, db });

    expect(updates).toEqual([]);
    expect(h.finalize).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledWith(db, 'b1');
  });

  it('does nothing once the time budget is spent', async () => {
    const { db } = fakeDb([{ id: 'b1', account_id: 'a1', status: 'scheduled' }]);
    await runDueScheduledBroadcasts({ budgetMs: 0, db });
    expect(h.claim).not.toHaveBeenCalled();
  });
});
