import { describe, expect, it, vi } from 'vitest';
import {
  captureCoexistenceEvent,
  isCoexistenceField,
  parseEchoes,
  parseHistory,
  parseStateSync,
  processCoexistenceEvent,
  startCoexistenceSync,
} from './coexistence';

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>) {
  const upserts: { table: string; rows: Row[]; opts: unknown }[] = [];
  return {
    tables,
    upserts,
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let patch: Row | null = null;
      const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        or: () => q,
        update: (p: Row) => ((patch = p), q),
        insert: (p: Row) => ((tables[table] ??= []).push(p), q),
        upsert: (r: Row[], opts: unknown) => {
          upserts.push({ table, rows: r, opts });
          (tables[table] ??= []).push(...r);
          return Promise.resolve({ error: null, count: r.length });
        },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (res: (v: unknown) => unknown) => {
          if (patch) for (const r of rows()) Object.assign(r, patch);
          return res({ data: rows(), error: null });
        },
      };
      return q;
    },
  };
}

const echoValue = {
  messaging_product: 'whatsapp',
  metadata: { display_phone_number: '15550001111', phone_number_id: 'pn1' },
  message_echoes: [
    { from: '15550001111', to: '919876543210', id: 'wamid.E1', timestamp: '1700255121', type: 'text', text: { body: 'Sent from my phone' } },
    { from: '15550001111', to: '919876543210', id: 'wamid.E2', timestamp: '1700255125', type: 'image', image: { caption: 'menu' } },
    { from: '15550001111', to_user_id: 'IN.123', id: 'wamid.E3', timestamp: '1700255130', type: 'text', text: { body: 'no number' } },
  ],
};

const historyValue = {
  messaging_product: 'whatsapp',
  metadata: { display_phone_number: '15550001111', phone_number_id: 'pn1' },
  history: [
    {
      metadata: { phase: 1, chunk_order: 2, progress: 55 },
      threads: [
        {
          id: '919876543210',
          context: { wa_id: '919876543210', user_id: 'IN.9', username: 'asha' },
          messages: [
            { from: '919876543210', from_user_id: 'IN.9', id: 'wamid.H1', timestamp: '1690000000', type: 'text', text: { body: 'Hi, is the shop open?' }, history_context: { status: 'read' } },
            { from: '15550001111', id: 'wamid.H2', timestamp: '1690000100', type: 'text', text: { body: 'Yes, till 9' }, history_context: { status: 'played' } },
            { from: '15550001111', id: 'wamid.H3', timestamp: '1690000200', type: 'media_placeholder', history_context: { status: 'error' } },
          ],
        },
      ],
    },
  ],
};

describe('coexistence parsing', () => {
  it('knows its webhook fields', () => {
    expect(isCoexistenceField('history')).toBe(true);
    expect(isCoexistenceField('messages')).toBe(false);
  });

  it('reads messages sent from the phone app', () => {
    const m = parseEchoes(echoValue);
    expect(m).toHaveLength(3);
    expect(m[0]).toMatchObject({ id: 'wamid.E1', customer: '919876543210', fromBusiness: true, text: 'Sent from my phone', timestamp: '2023-11-17T21:05:21.000Z' });
    expect(m[1]).toMatchObject({ contentType: 'text', text: '[Photo] menu' });
    expect(m[2]).toMatchObject({ customer: null, customerUserId: 'IN.123' });
  });

  it('reads past chats with progress, direction and status', () => {
    const h = parseHistory(historyValue, '+1 555 000 1111');
    expect(h).toMatchObject({ declined: false, progress: 55 });
    expect(h.threads[0]).toMatchObject({ customer: '919876543210', name: 'asha' });
    expect(h.threads[0].messages.map((m) => [m.id, m.fromBusiness, m.status, m.text])).toEqual([
      ['wamid.H1', false, 'read', 'Hi, is the shop open?'],
      ['wamid.H2', true, 'read', 'Yes, till 9'],
      ['wamid.H3', true, 'failed', '[Media]'],
    ]);
  });

  it('spots a declined history share', () => {
    const h = parseHistory({ history: [{ errors: [{ code: 2593109, title: 'History sync is turned off by the business from the WhatsApp Business App', message: 'History sync is turned off by the business from the WhatsApp Business App' }] }] }, null);
    expect(h).toMatchObject({ declined: true, threads: [] });
    expect(h.errorMessage).toMatch(/turned off/);
  });

  it('reads app contacts', () => {
    expect(
      parseStateSync({
        state_sync: [
          { type: 'contact', action: 'add', contact: { full_name: 'Asha Rao', first_name: 'Asha', phone_number: '919876543210' }, metadata: { timestamp: '1' } },
          { type: 'contact', action: 'remove', contact: { phone_number: '919800000000' } },
          { type: 'other', action: 'add' },
        ],
      }),
    ).toEqual([
      { action: 'add', phone: '919876543210', userId: null, name: 'Asha Rao' },
      { action: 'remove', phone: '919800000000', userId: null, name: null },
    ]);
  });
});

describe('coexistence processing', () => {
  const config = { id: 'cfg1', account_id: 'a1', display_phone: '+1 555 000 1111' };
  const resolve = vi.fn(async (_db: unknown, _a: string, phone: string) => ({ conversationId: 'cv-' + phone.slice(-3), contactId: 'ct-' + phone.slice(-3), contactCreated: false, conversationCreated: false }));

  it('saves phone-app messages as agent replies, skipping ones without a number', async () => {
    const db = fakeDb({ conversations: [{ id: 'cv-210', last_message_at: null }] });
    const r = await processCoexistenceEvent(db as never, { id: 'e1', field: 'smb_message_echoes', payload: echoValue }, config, { resolve });
    expect(r).toEqual({ saved: 2, skipped: 1 });
    expect(resolve).toHaveBeenCalledWith(db, 'a1', '+919876543210', null, 'cfg1');
    expect(db.upserts[0].opts).toMatchObject({ onConflict: 'conversation_id,message_id', ignoreDuplicates: true });
    expect(db.upserts[0].rows[0]).toMatchObject({ conversation_id: 'cv-210', sender_type: 'agent', sent_from_phone: true, imported: false, message_id: 'wamid.E1' });
    expect(db.tables.conversations[0]).toMatchObject({ last_message_text: '[Photo] menu' });
  });

  it('imports history as imported messages and tracks progress', async () => {
    const db = fakeDb({ conversations: [], whatsapp_config: [{ id: 'cfg1' }] });
    await processCoexistenceEvent(db as never, { id: 'e2', field: 'history', payload: historyValue }, config, { resolve });
    const rows = db.upserts[0].rows;
    expect(rows.map((r) => [r.sender_type, r.imported, r.sent_from_phone])).toEqual([
      ['customer', true, false],
      ['agent', true, true],
      ['agent', true, true],
    ]);
    expect(rows[0].created_at).toBe('2023-07-22T04:26:40.000Z');
    expect(db.tables.whatsapp_config[0]).toMatchObject({ history_sync_progress: 55, history_sync_status: 'running' });

    await processCoexistenceEvent(db as never, { id: 'e3', field: 'history', payload: { history: [{ errors: [{ code: 2593109, message: 'History sharing is turned off' }] }] } }, config, { resolve });
    expect(db.tables.whatsapp_config[0]).toMatchObject({ history_sync_status: 'declined' });
  });

  it('names contacts from the phone app and never deletes on remove', async () => {
    const db = fakeDb({ contacts: [{ id: 'ct-210', account_id: 'a1', name: '+919876543210' }] });
    const r = await processCoexistenceEvent(
      db as never,
      { id: 'e4', field: 'smb_app_state_sync', payload: { state_sync: [{ type: 'contact', action: 'add', contact: { full_name: 'Asha Rao', phone_number: '919876543210' } }, { type: 'contact', action: 'remove', contact: { phone_number: '919876543210' } }] } },
      config,
      { resolve },
    );
    expect(r).toEqual({ saved: 1, skipped: 1 });
    expect(db.tables.contacts).toEqual([expect.objectContaining({ id: 'ct-210', name: 'Asha Rao' })]);
  });
});

describe('coexistence plumbing', () => {
  it('requests the contacts and history syncs once each and reports failures', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const fetcher = vi.fn(async (url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) });
      const ok = !JSON.parse(init.body).sync_type.includes('history');
      return new Response(JSON.stringify(ok ? { messaging_product: 'whatsapp', request_id: 'rq-1' } : { error: { message: 'window closed' } }), { status: ok ? 200 : 400 });
    });
    const r = await startCoexistenceSync({ phoneNumberId: '555', accessToken: 'tok' }, fetcher as unknown as typeof fetch);
    expect(calls.map((c) => [c.url.endsWith('/555/smb_app_data'), (c.body as { sync_type: string }).sync_type])).toEqual([
      [true, 'smb_app_state_sync'],
      [true, 'history'],
    ]);
    expect(r).toEqual({ contactsRequestId: 'rq-1', historyRequestId: null, error: 'History: window closed' });
  });

  it('captures events only for Coexistence numbers', async () => {
    const db = fakeDb({
      whatsapp_config: [
        { id: 'cfg1', account_id: 'a1', phone_number_id: 'pn1', coexistence: true },
        { id: 'cfg2', account_id: 'a2', phone_number_id: 'pn2', coexistence: false },
      ],
      coexistence_events: [],
    });
    expect(await captureCoexistenceEvent(db as never, 'history', historyValue)).toBe(true);
    expect(await captureCoexistenceEvent(db as never, 'history', { ...historyValue, metadata: { phone_number_id: 'pn2' } })).toBe(false);
    expect(await captureCoexistenceEvent(db as never, 'history', { history: [] })).toBe(false);
    expect(db.tables.coexistence_events).toEqual([{ account_id: 'a1', config_id: 'cfg1', field: 'history', payload: historyValue }]);
  });
});
