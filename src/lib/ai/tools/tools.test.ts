import { beforeEach, describe, expect, it, vi } from 'vitest';

const round = vi.hoisted(() => ({ callToolRound: vi.fn() }));
const gen = vi.hoisted(() => ({ generateReply: vi.fn() }));
vi.mock('./providers', async (orig) => ({ ...(await orig<typeof import('./providers')>()), callToolRound: round.callToolRound }));
vi.mock('../generate', async (orig) => ({ ...(await orig<typeof import('../generate')>()), generateReply: gen.generateReply }));

import { anthropicMessages, openAiMessages, parseAnthropicRound, parseOpenAiRound } from './providers';
import { generateWithTools, MAX_TOOL_CALLS } from './loop';
import {
  buildToolSpecs,
  describeOrder,
  makeExecutor,
  parseActionSettings,
  parseCustomParams,
  validateCustomInput,
  webhookReplyText,
  type ActionChoices,
} from './actions';
import { AiError, type AiConfig } from '../types';
import type { ToolTranscript } from './types';

const config = { provider: 'openai', apiKey: 'k', model: 'm', baseUrl: null } as unknown as AiConfig;
const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };

describe('provider shapes', () => {
  const transcript: ToolTranscript = [
    { role: 'assistant_tools', text: '', calls: [{ id: 'c1', name: 'lookup_order', arguments: { order_number: '1042' } }] },
    { role: 'tool_results', results: [{ id: 'c1', name: 'lookup_order', content: 'Order #1042: shipped' }] },
  ];

  it('builds OpenAI messages with tool calls and results', () => {
    const m = openAiMessages({ systemPrompt: 'sys', messages: [{ role: 'user', content: 'where is 1042' }], transcript }) as Record<string, unknown>[];
    expect(m[0]).toEqual({ role: 'system', content: 'sys' });
    expect(m[2]).toMatchObject({ role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'lookup_order', arguments: '{"order_number":"1042"}' } }] });
    expect(m[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'Order #1042: shipped' });
  });

  it('builds Anthropic messages with tool_use and tool_result blocks', () => {
    const m = anthropicMessages({ messages: [{ role: 'assistant', content: 'hi' }, { role: 'user', content: 'order?' }], transcript });
    expect(m[0]).toEqual({ role: 'user', content: 'order?' });
    expect(m[1]).toEqual({ role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'lookup_order', input: { order_number: '1042' } }] });
    expect(m[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: 'Order #1042: shipped' }] });
  });

  it('parses tool calls and text from both providers', () => {
    expect(
      parseOpenAiRound({ choices: [{ message: { content: null, tool_calls: [{ id: 'x', function: { name: 'save_lead', arguments: '{"name":"Asha"}' } }] } }] }),
    ).toMatchObject({ kind: 'tools', calls: [{ id: 'x', name: 'save_lead', arguments: { name: 'Asha' } }] });
    expect(parseOpenAiRound({ choices: [{ message: { content: 'Hello', tool_calls: [{ id: 'y', function: { name: 'a', arguments: '{bad' } }] } }] })).toMatchObject({
      kind: 'tools',
      calls: [{ arguments: {} }],
      text: 'Hello',
    });
    expect(parseOpenAiRound({ choices: [{ message: { content: 'Done' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } })).toEqual({
      kind: 'text',
      text: 'Done',
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
    });
    expect(
      parseAnthropicRound({ content: [{ type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 't', name: 'lookup_order', input: { order_number: '7' } }] }),
    ).toMatchObject({ kind: 'tools', text: 'Let me check.', calls: [{ id: 't', name: 'lookup_order', arguments: { order_number: '7' } }] });
  });
});

describe('generateWithTools', () => {
  beforeEach(() => {
    round.callToolRound.mockReset();
    gen.generateReply.mockReset();
  });
  const tools = [{ name: 'lookup_order', description: 'd', parameters: { type: 'object' as const, properties: {} } }];

  it('runs actions, feeds results back, then answers', async () => {
    round.callToolRound
      .mockResolvedValueOnce({ kind: 'tools', text: '', calls: [{ id: 'c1', name: 'lookup_order', arguments: {} }], usage })
      .mockResolvedValueOnce({ kind: 'text', text: 'It shipped yesterday.', usage });
    const execute = vi.fn(async () => ({ ok: true, content: 'shipped', summary: 'Looked up 1 order' }));
    const r = await generateWithTools({ config, systemPrompt: 's', messages: [], tools, execute });
    expect(r.text).toBe('It shipped yesterday.');
    expect(r.runs).toHaveLength(1);
    expect(r.usage?.totalTokens).toBe(30);
    expect(round.callToolRound.mock.calls[1][0].transcript).toHaveLength(2);
  });

  it('caps actions per reply and forces an answer on the last round', async () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, name: 'lookup_order', arguments: {} }));
    round.callToolRound
      .mockResolvedValueOnce({ kind: 'tools', text: '', calls: many, usage: null })
      .mockResolvedValueOnce({ kind: 'text', text: 'ok', usage: null });
    const execute = vi.fn(async () => ({ ok: true, content: 'x', summary: 'x' }));
    const r = await generateWithTools({ config, systemPrompt: 's', messages: [], tools, execute });
    expect(execute).toHaveBeenCalledTimes(MAX_TOOL_CALLS);
    expect(r.runs).toHaveLength(MAX_TOOL_CALLS);
    expect(round.callToolRound.mock.calls[1][0].final).toBe(true);
  });

  it('stops at a hand-off', async () => {
    round.callToolRound.mockResolvedValueOnce({ kind: 'tools', text: 'Connecting you now.', calls: [{ id: 'h', name: 'hand_off', arguments: {} }], usage: null });
    const execute = vi.fn(async () => ({ ok: true, content: 'ok', summary: 'Handed off', handoff: { teamId: 't1', reason: 'angry' } }));
    const r = await generateWithTools({ config, systemPrompt: 's', messages: [], tools, execute });
    expect(r).toMatchObject({ handoff: true, text: 'Connecting you now.', handoffTeamId: 't1', handoffReason: 'angry' });
  });

  it('falls back to a plain reply when the model rejects tools', async () => {
    round.callToolRound.mockRejectedValueOnce(new AiError('tools not supported', { status: 400, code: 'bad_request' }));
    gen.generateReply.mockResolvedValueOnce({ text: 'plain', handoff: false, usage: null });
    const r = await generateWithTools({ config, systemPrompt: 's', messages: [], tools, execute: vi.fn() });
    expect(r.text).toBe('plain');
    expect(r.runs).toEqual([]);
  });
});

describe('actions', () => {
  const choices: ActionChoices = {
    tags: [{ id: 't1', name: 'Hot lead' }],
    stages: [{ id: 's1', pipeline_id: 'p1', label: 'Sales › Won' }],
    teams: [{ id: 'tm', name: 'Support' }],
  };

  it('reads settings and offers only enabled actions', () => {
    const s = parseActionSettings({ lookup_order: true, add_tag: true, hand_off: true, tag_ids: ['bad', '11111111-1111-1111-1111-111111111111'] });
    expect(s.tag_ids).toEqual(['11111111-1111-1111-1111-111111111111']);
    const specs = buildToolSpecs(s, choices, [
      { id: 'x', name: 'check_slot', description: 'Check slots', params: [{ name: 'date', type: 'string', description: 'day', required: true }], url: 'https://x', secret_encrypted: 'e' },
    ]);
    expect(specs.map((t) => t.name)).toEqual(['lookup_order', 'add_tag', 'hand_off', 'check_slot']);
    expect(specs[1].parameters.properties.tag.enum).toEqual(['Hot lead']);
    expect(specs[2].parameters.properties.team.enum).toEqual(['Support']);
    expect(specs[3].parameters.required).toEqual(['date']);
  });

  it('validates custom parameters and input', () => {
    expect(parseCustomParams([{ name: 'Order Id' }]).ok).toBe(false);
    expect(parseCustomParams([{ name: 'a' }, { name: 'a' }]).ok).toBe(false);
    const p = parseCustomParams([{ name: 'qty', type: 'number', required: true }, { name: 'gift', type: 'boolean' }]);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(validateCustomInput(p.value, {})).toEqual({ ok: false, error: 'Missing qty. Ask the customer for it.' });
    expect(validateCustomInput(p.value, { qty: 'abc' }).ok).toBe(false);
    expect(validateCustomInput(p.value, { qty: '2', gift: 'true', extra: 'x' })).toEqual({ ok: true, value: { qty: 2, gift: true } });
  });

  it('describes orders and reads webhook replies', () => {
    expect(
      describeOrder({
        number: '1042', created_at: '2026-12-01T10:00:00Z', currency: 'INR', total: 999, payment_method: null, is_cod: true,
        financial_status: 'pending', fulfillment_status: 'fulfilled', tracking_url: 'https://track/1', tracking_number: null,
        items: [{ title: 'Kurta', quantity: 2 }], delivered: false, cancelled: false,
      }),
    ).toBe('Order #1042 placed 2026-12-01; status: fulfilled; payment: pending (cash on delivery); total: INR 999; items: Kurta ×2; tracking: https://track/1');
    expect(webhookReplyText('{"reply":"3 slots free"}')).toBe('3 slots free');
    expect(webhookReplyText('{"slots":[1,2]}')).toBe('{"slots":[1,2]}');
    expect(webhookReplyText('plain text')).toBe('plain text');
  });

  it('refuses disabled actions and only uses allowed tags; hand-off picks the team', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    const db = { from: () => ({ upsert }) };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ctx = { db: db as any, accountId: 'a', conversationId: 'c', contactId: 'ct' };
    const exec = makeExecutor(ctx, parseActionSettings({ add_tag: true, hand_off: true }), choices, []);
    expect((await exec({ id: '1', name: 'lookup_order', arguments: {} })).ok).toBe(false);
    expect((await exec({ id: '2', name: 'add_tag', arguments: { tag: 'VIP' } })).ok).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
    expect((await exec({ id: '3', name: 'add_tag', arguments: { tag: 'hot lead' } })).summary).toBe('Tagged Hot lead');
    expect(upsert).toHaveBeenCalledWith({ contact_id: 'ct', tag_id: 't1' }, expect.anything());
    const h = await exec({ id: '4', name: 'hand_off', arguments: { reason: 'wants refund', team: 'support' } });
    expect(h.handoff).toEqual({ teamId: 'tm', reason: 'wants refund' });
  });

  it('looks up orders only for this contact in this workspace', async () => {
    const filters: [string, unknown][] = [];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => (filters.push([k, v]), q),
      order: () => q,
      limit: () => q,
      then: (res: (v: unknown) => unknown) => res({ data: [] }),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ctx = { db: { from: () => q } as any, accountId: 'acc', conversationId: 'c', contactId: 'ct' };
    const exec = makeExecutor(ctx, parseActionSettings({ lookup_order: true }), choices, []);
    const r = await exec({ id: '1', name: 'lookup_order', arguments: { order_number: '#77' } });
    expect(r.content).toBe("No order #77 found for this customer's phone number.");
    expect(filters).toEqual([['account_id', 'acc'], ['contact_id', 'ct'], ['number', '77']]);
  });
});
