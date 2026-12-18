import { describe, expect, it } from 'vitest';
import { loadDefaultConfig, loadSendConfig, numberLabel, resolveNumberId } from './numbers';

type Row = Record<string, unknown>;

/** Minimal query builder over in-memory tables (eq filters + maybeSingle). */
function fakeDb(tables: Record<string, Row[]>) {
  const calls: string[] = [];
  return {
    calls,
    from(table: string) {
      const filters: [string, unknown][] = [];
      const b = {
        select: () => b,
        eq: (c: string, v: unknown) => {
          filters.push([c, v]);
          return b;
        },
        maybeSingle: async () => {
          calls.push(`${table}:${filters.map(([c, v]) => `${c}=${v}`).join(',')}`);
          const rows = (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v));
          return { data: rows[0] ?? null, error: null };
        },
      };
      return b;
    },
  };
}

const tables = {
  whatsapp_config: [
    { id: 'main', account_id: 'a1', is_default: true, phone_number_id: '111' },
    { id: 'sales', account_id: 'a1', is_default: false, phone_number_id: '222' },
    { id: 'other', account_id: 'a2', is_default: true, phone_number_id: '333' },
  ],
  conversations: [
    { id: 'c-sales', account_id: 'a1', whatsapp_config_id: 'sales' },
    { id: 'c-history', account_id: 'a1', whatsapp_config_id: null },
  ],
};

describe('number resolution', () => {
  it('uses the main number by default', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables) as any;
    expect((await loadDefaultConfig(db, 'a1')).id).toBe('main');
    expect((await loadSendConfig(db, 'a1')).id).toBe('main');
  });

  it("replies from the chat's own number", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables) as any;
    expect((await loadSendConfig(db, 'a1', { conversationId: 'c-sales' })).id).toBe('sales');
    // A history chat (its number was removed) falls back to the main number.
    expect((await loadSendConfig(db, 'a1', { conversationId: 'c-history' })).id).toBe('main');
  });

  it('never resolves a number from another workspace', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fakeDb(tables) as any;
    expect((await loadSendConfig(db, 'a1', { configId: 'other' })).id).toBe('main');
    expect(await resolveNumberId(db, 'a1', 'other')).toBe('main');
    expect(await resolveNumberId(db, 'a1', 'sales')).toBe('sales');
    expect(await resolveNumberId(db, 'a3', null)).toBeNull();
  });

  it('labels numbers for lists', () => {
    expect(numberLabel({ label: 'Sales', display_phone: '+91 98765 43210' })).toBe('Sales · +91 98765 43210');
    expect(numberLabel({ label: null, display_phone: null, phone_number_id: '222' })).toBe('222');
  });
});
