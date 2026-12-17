import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }));

import { attachMessageId, createTrackedLinks } from './tracked-links';

const template = {
  name: 'diwali_sale',
  buttons: [
    { type: 'URL' as const, text: 'Shop', url: 'https://tlsr.in/{{1}}', example: 'Ab3x9Kq' },
    { type: 'URL' as const, text: 'Menu', url: 'https://tlsr.in/{{1}}', example: 'Ab3x9Kq' },
  ],
  link_destinations: { '0': 'https://shop.in/sale', '1': 'https://shop.in/menu' },
};

function fakeDb(results: { error: { code: string; message: string } | null }[]) {
  const inserts: Record<string, unknown>[][] = [];
  let call = 0;
  const db = {
    from: () => ({
      insert: (rows: Record<string, unknown>[]) => ({
        select: async () => {
          inserts.push(rows);
          const r = results[Math.min(call++, results.length - 1)];
          if (r.error) return { data: null, error: r.error };
          return {
            data: rows.map((row, i) => ({ id: `id-${i}`, code: row.code, button_index: row.button_index })),
            error: null,
          };
        },
      }),
    }),
  } as unknown as SupabaseClient;
  return { db, inserts };
}

describe('createTrackedLinks', () => {
  it('mints one code per tracked button and stores the phone as digits', async () => {
    const { db, inserts } = fakeDb([{ error: null }]);
    let n = 0;
    const out = await createTrackedLinks(
      { accountId: 'acc', template, phone: '+91 98765-43210' },
      db,
      () => `Code00${n++}`,
    );
    expect(out.codes).toEqual({ 0: 'Code000', 1: 'Code001' });
    expect(out.ids).toEqual(['id-0', 'id-1']);
    expect(inserts[0][0]).toMatchObject({
      account_id: 'acc',
      template_name: 'diwali_sale',
      button_index: 0,
      destination: 'https://shop.in/sale',
      phone: '919876543210',
    });
  });

  it('leaves buttons the caller already filled', async () => {
    const { db, inserts } = fakeDb([{ error: null }]);
    const out = await createTrackedLinks(
      { accountId: 'acc', template, phone: '1', skipIndexes: [0] },
      db,
      () => 'Code999',
    );
    expect(Object.keys(out.codes)).toEqual(['1']);
    expect(inserts[0]).toHaveLength(1);
  });

  it('does nothing for an untracked template', async () => {
    const { db, inserts } = fakeDb([{ error: null }]);
    const out = await createTrackedLinks(
      { accountId: 'acc', template: { ...template, link_destinations: null }, phone: '1' },
      db,
    );
    expect(out).toEqual({ codes: {}, ids: [] });
    expect(inserts).toHaveLength(0);
  });

  it('retries with new codes on a collision, then gives up on other errors', async () => {
    const collision = { error: { code: '23505', message: 'duplicate' } };
    const { db, inserts } = fakeDb([collision, { error: null }]);
    let n = 0;
    const out = await createTrackedLinks({ accountId: 'acc', template, phone: '1' }, db, () => `Retry0${n++}`);
    expect(inserts).toHaveLength(2);
    expect(out.codes[0]).toBe('Retry02');

    const broken = fakeDb([{ error: { code: '42501', message: 'denied' } }]);
    await expect(
      createTrackedLinks({ accountId: 'acc', template, phone: '1' }, broken.db),
    ).rejects.toThrow(/denied/);
  });
});

describe('attachMessageId', () => {
  it('skips the update when there is nothing to attach', async () => {
    const from = vi.fn();
    await attachMessageId([], 'wamid.1', { from } as unknown as SupabaseClient);
    expect(from).not.toHaveBeenCalled();
  });
});
