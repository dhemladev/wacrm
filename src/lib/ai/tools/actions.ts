// ============================================================
// Telesure R6: the actions the AI agent can take (server-only).
//
// Built-in: lookup_order, save_lead, add_tag, move_deal_stage, hand_off.
// Custom:   the workspace's own webhooks (ai_actions), signed POST.
// Every action is scoped to the chat's workspace and contact.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { itemsSummary } from '@/lib/commerce/events';
import { decrypt } from '@/lib/whatsapp/encryption';
import { buildSignatureHeader } from '@/lib/webhooks/sign';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import { pinnedFetch } from '@/lib/webhooks/pinned-fetch';
import type { ToolCall, ToolExecutor, ToolOutcome, ToolSchema, ToolSpec } from './types';

export const BUILT_IN_ACTIONS = ['lookup_order', 'save_lead', 'add_tag', 'move_deal_stage', 'hand_off'] as const;
export type BuiltInAction = (typeof BUILT_IN_ACTIONS)[number];

export interface ActionSettings {
  lookup_order: boolean;
  save_lead: boolean;
  add_tag: boolean;
  move_deal_stage: boolean;
  hand_off: boolean;
  tag_ids: string[];
  stage_ids: string[];
}

export interface CustomActionParam {
  name: string;
  type: 'string' | 'number' | 'boolean';
  description: string;
  required: boolean;
}

export interface CustomAction {
  id: string;
  name: string;
  description: string;
  params: CustomActionParam[];
  url: string;
  secret_encrypted: string;
}

export interface ActionContext {
  db: SupabaseClient;
  accountId: string;
  conversationId: string;
  contactId: string | null;
}

/** Names the AI sees for the allowed tags, stages and teams. */
export interface ActionChoices {
  tags: { id: string; name: string }[];
  stages: { id: string; pipeline_id: string; label: string }[];
  teams: { id: string; name: string }[];
}

const UUID = /^[0-9a-f-]{36}$/i;
const PARAM_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_BYTES = 8 * 1024;

export function parseActionSettings(raw: unknown): ActionSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && UUID.test(x)).slice(0, 100) : []);
  return {
    lookup_order: o.lookup_order === true,
    save_lead: o.save_lead === true,
    add_tag: o.add_tag === true,
    move_deal_stage: o.move_deal_stage === true,
    hand_off: o.hand_off === true,
    tag_ids: ids(o.tag_ids),
    stage_ids: ids(o.stage_ids),
  };
}

/** Validate a custom action's declared parameters. */
export function parseCustomParams(raw: unknown): { ok: true; value: CustomActionParam[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: 'Parameters must be a list.' };
  if (raw.length > 10) return { ok: false, error: 'Up to 10 parameters.' };
  const seen = new Set<string>();
  const out: CustomActionParam[] = [];
  for (const p of raw) {
    const r = (p ?? {}) as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    if (!PARAM_RE.test(name)) return { ok: false, error: 'Parameter names use lower-case letters, digits and _ (e.g. order_id).' };
    if (seen.has(name)) return { ok: false, error: `Parameter "${name}" is listed twice.` };
    seen.add(name);
    const type = r.type === 'number' || r.type === 'boolean' ? r.type : 'string';
    const description = typeof r.description === 'string' ? r.description.trim().slice(0, 200) : '';
    out.push({ name, type, description, required: r.required === true });
  }
  return { ok: true, value: out };
}

function customSchema(params: CustomActionParam[]): ToolSchema {
  return {
    type: 'object',
    properties: Object.fromEntries(params.map((p) => [p.name, { type: p.type, description: p.description || undefined }])),
    required: params.filter((p) => p.required).map((p) => p.name),
  };
}

/** Check and coerce the AI's input against the declared parameters. */
export function validateCustomInput(params: CustomActionParam[], input: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const value: Record<string, unknown> = {};
  for (const p of params) {
    const v = input[p.name];
    if (v === undefined || v === null || v === '') {
      if (p.required) return { ok: false, error: `Missing ${p.name}. Ask the customer for it.` };
      continue;
    }
    if (p.type === 'number') {
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isFinite(n)) return { ok: false, error: `${p.name} must be a number.` };
      value[p.name] = n;
    } else if (p.type === 'boolean') {
      value[p.name] = v === true || v === 'true';
    } else {
      value[p.name] = String(v).slice(0, 500);
    }
  }
  return { ok: true, value };
}

/** Tool definitions for the enabled actions. */
export function buildToolSpecs(settings: ActionSettings, choices: ActionChoices, custom: CustomAction[]): ToolSpec[] {
  const specs: ToolSpec[] = [];
  if (settings.lookup_order) {
    specs.push({
      name: 'lookup_order',
      description: "Look up this customer's recent store orders: status, payment, items and tracking link. Use when they ask about an order or delivery.",
      parameters: { type: 'object', properties: { order_number: { type: 'string', description: 'Order number if the customer gave one, e.g. 1042' } } },
    });
  }
  if (settings.save_lead) {
    specs.push({
      name: 'save_lead',
      description: 'Save details the customer shared about themselves (name, email, company) to their contact record.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Full name' },
          email: { type: 'string', description: 'Email address' },
          company: { type: 'string', description: 'Company or business name' },
        },
      },
    });
  }
  if (settings.add_tag && choices.tags.length > 0) {
    specs.push({
      name: 'add_tag',
      description: 'Tag this contact when the conversation clearly matches one of these labels.',
      parameters: { type: 'object', properties: { tag: { type: 'string', enum: choices.tags.map((t) => t.name) } }, required: ['tag'] },
    });
  }
  if (settings.move_deal_stage && choices.stages.length > 0) {
    specs.push({
      name: 'move_deal_stage',
      description: "Move this customer's deal to a sales stage when the conversation shows they reached it.",
      parameters: { type: 'object', properties: { stage: { type: 'string', enum: choices.stages.map((s) => s.label) } }, required: ['stage'] },
    });
  }
  if (settings.hand_off) {
    const props: ToolSchema['properties'] = { reason: { type: 'string', description: 'One line on why a person should take over' } };
    if (choices.teams.length > 0) props.team = { type: 'string', enum: choices.teams.map((t) => t.name), description: 'Team best placed to help' };
    specs.push({
      name: 'hand_off',
      description: 'Pass the chat to a human when the customer asks for one, is upset, or needs something you cannot do.',
      parameters: { type: 'object', properties: props, required: ['reason'] },
    });
  }
  for (const a of custom) {
    if (specs.some((s) => s.name === a.name)) continue;
    specs.push({ name: a.name, description: a.description, parameters: customSchema(a.params) });
  }
  return specs;
}

// ---------- built-in executors ----------

interface OrderRow {
  number: string | null;
  created_at: string;
  currency: string | null;
  total: number | null;
  payment_method: string | null;
  is_cod: boolean | null;
  financial_status: string | null;
  fulfillment_status: string | null;
  tracking_url: string | null;
  tracking_number: string | null;
  items: unknown;
  delivered: boolean | null;
  cancelled: boolean | null;
}

export function describeOrder(o: OrderRow): string {
  const items = Array.isArray(o.items)
    ? itemsSummary((o.items as { name?: string; title?: string; quantity?: number }[]).map((i) => ({ name: i.name ?? i.title ?? null, quantity: i.quantity ?? null })))
    : '';
  const status = o.cancelled ? 'cancelled' : o.delivered ? 'delivered' : o.fulfillment_status || 'processing';
  const parts = [
    `Order #${o.number ?? '?'} placed ${o.created_at.slice(0, 10)}`,
    `status: ${status}`,
    o.financial_status ? `payment: ${o.financial_status}${o.is_cod ? ' (cash on delivery)' : ''}` : o.is_cod ? 'payment: cash on delivery' : '',
    o.total !== null ? `total: ${o.currency ?? ''} ${o.total}`.trim() : '',
    items ? `items: ${items}` : '',
    o.tracking_url ? `tracking: ${o.tracking_url}` : o.tracking_number ? `tracking number: ${o.tracking_number}` : '',
  ];
  return parts.filter(Boolean).join('; ');
}

async function lookupOrder(ctx: ActionContext, args: Record<string, unknown>): Promise<ToolOutcome> {
  const number = typeof args.order_number === 'string' ? args.order_number.replace(/^#/, '').trim().slice(0, 40) : '';
  if (!ctx.contactId) return { ok: false, content: 'No customer record for this chat.', summary: 'Order lookup: no contact' };
  let q = ctx.db
    .from('store_orders')
    .select('number, created_at, currency, total, payment_method, is_cod, financial_status, fulfillment_status, tracking_url, tracking_number, items, delivered, cancelled')
    .eq('account_id', ctx.accountId)
    .eq('contact_id', ctx.contactId)
    .order('created_at', { ascending: false })
    .limit(3);
  if (number) q = q.eq('number', number);
  const { data } = await q;
  const rows = (data ?? []) as OrderRow[];
  if (rows.length === 0) {
    return {
      ok: true,
      content: number ? `No order #${number} found for this customer's phone number.` : 'No orders found for this customer.',
      summary: number ? `Looked up order #${number}: not found` : 'Looked up orders: none found',
    };
  }
  return {
    ok: true,
    content: rows.map(describeOrder).join('\n'),
    summary: number ? `Looked up order #${number}` : `Looked up ${rows.length} recent order${rows.length === 1 ? '' : 's'}`,
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function saveLead(ctx: ActionContext, args: Record<string, unknown>): Promise<ToolOutcome> {
  if (!ctx.contactId) return { ok: false, content: 'No customer record for this chat.', summary: 'Save lead: no contact' };
  const patch: Record<string, string> = {};
  const name = typeof args.name === 'string' ? args.name.trim().slice(0, 120) : '';
  const email = typeof args.email === 'string' ? args.email.trim().toLowerCase().slice(0, 200) : '';
  const company = typeof args.company === 'string' ? args.company.trim().slice(0, 120) : '';
  if (name) patch.name = name;
  if (email) {
    if (!EMAIL_RE.test(email)) return { ok: false, content: 'That email address does not look valid. Ask the customer to check it.', summary: 'Save lead: invalid email' };
    patch.email = email;
  }
  if (company) patch.company = company;
  if (Object.keys(patch).length === 0) return { ok: false, content: 'Nothing to save.', summary: 'Save lead: nothing given' };
  const { error } = await ctx.db.from('contacts').update(patch).eq('id', ctx.contactId).eq('account_id', ctx.accountId);
  if (error) return { ok: false, content: 'Could not save the details.', summary: 'Save lead failed' };
  return { ok: true, content: `Saved ${Object.keys(patch).join(', ')}.`, summary: `Saved ${Object.keys(patch).join(', ')}` };
}

async function addTag(ctx: ActionContext, args: Record<string, unknown>, choices: ActionChoices): Promise<ToolOutcome> {
  const tag = choices.tags.find((t) => t.name.toLowerCase() === String(args.tag ?? '').toLowerCase());
  if (!tag || !ctx.contactId) return { ok: false, content: 'That tag is not allowed.', summary: 'Tag: not allowed' };
  const { error } = await ctx.db.from('contact_tags').upsert({ contact_id: ctx.contactId, tag_id: tag.id }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });
  if (error) return { ok: false, content: 'Could not add the tag.', summary: `Tag ${tag.name} failed` };
  return { ok: true, content: `Tagged "${tag.name}".`, summary: `Tagged ${tag.name}` };
}

async function moveDealStage(ctx: ActionContext, args: Record<string, unknown>, choices: ActionChoices): Promise<ToolOutcome> {
  const stage = choices.stages.find((s) => s.label.toLowerCase() === String(args.stage ?? '').toLowerCase());
  if (!stage || !ctx.contactId) return { ok: false, content: 'That stage is not allowed.', summary: 'Deal stage: not allowed' };
  const { data: deal } = await ctx.db
    .from('deals')
    .select('id')
    .eq('account_id', ctx.accountId)
    .eq('contact_id', ctx.contactId)
    .eq('pipeline_id', stage.pipeline_id)
    .eq('status', 'open')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (deal) {
    await ctx.db.from('deals').update({ stage_id: stage.id }).eq('id', (deal as { id: string }).id).eq('account_id', ctx.accountId);
    return { ok: true, content: `Deal moved to ${stage.label}.`, summary: `Moved deal to ${stage.label}` };
  }
  const { data: contact } = await ctx.db.from('contacts').select('name, phone, user_id').eq('id', ctx.contactId).eq('account_id', ctx.accountId).maybeSingle();
  const c = contact as { name: string | null; phone: string; user_id: string } | null;
  if (!c) return { ok: false, content: 'No customer record for this chat.', summary: 'Deal stage: no contact' };
  const { error } = await ctx.db.from('deals').insert({
    account_id: ctx.accountId,
    user_id: c.user_id,
    pipeline_id: stage.pipeline_id,
    stage_id: stage.id,
    contact_id: ctx.contactId,
    conversation_id: ctx.conversationId,
    title: c.name || c.phone,
  });
  if (error) return { ok: false, content: 'Could not create the deal.', summary: 'Deal create failed' };
  return { ok: true, content: `Deal created at ${stage.label}.`, summary: `Created deal at ${stage.label}` };
}

function handOff(args: Record<string, unknown>, choices: ActionChoices): ToolOutcome {
  const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, 300) : 'Customer needs a person';
  const team = choices.teams.find((t) => t.name.toLowerCase() === String(args.team ?? '').toLowerCase()) ?? null;
  return {
    ok: true,
    content: 'Handed to a person.',
    summary: team ? `Handed off to ${team.name}: ${reason}` : `Handed off: ${reason}`,
    handoff: { teamId: team?.id ?? null, reason },
  };
}

// ---------- custom webhook ----------

async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const buf = new Uint8Array(Math.min(total, max));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.byteLength, buf.length - off);
    buf.set(c.subarray(0, take), off);
    off += take;
    if (off >= buf.length) break;
  }
  return new TextDecoder().decode(buf);
}

/** Text for the model from the webhook's reply: `reply`/`result`/`message` field, else the body. */
export function webhookReplyText(body: string): string {
  try {
    const j = JSON.parse(body) as Record<string, unknown>;
    for (const k of ['reply', 'result', 'message', 'text']) {
      if (typeof j[k] === 'string' && j[k]) return (j[k] as string).slice(0, 2000);
    }
    return JSON.stringify(j).slice(0, 2000);
  } catch {
    return body.slice(0, 2000);
  }
}

async function runCustom(ctx: ActionContext, action: CustomAction, args: Record<string, unknown>): Promise<ToolOutcome> {
  const checked = validateCustomInput(action.params, args);
  if (!checked.ok) return { ok: false, content: checked.error, summary: `${action.name}: ${checked.error}` };
  if (!(await isDeliverableUrl(action.url).catch(() => false))) {
    return { ok: false, content: 'This action is not available right now.', summary: `${action.name}: address blocked` };
  }
  const { data: contact } = ctx.contactId
    ? await ctx.db.from('contacts').select('id, name, phone, email').eq('id', ctx.contactId).eq('account_id', ctx.accountId).maybeSingle()
    : { data: null };
  const body = JSON.stringify({
    action: action.name,
    input: checked.value,
    conversation_id: ctx.conversationId,
    contact,
    sent_at: new Date().toISOString(),
  });
  let res: Response;
  try {
    res = await pinnedFetch(action.url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Telesure-WACRM-AI/1.0',
        'X-Wacrm-Signature': buildSignatureHeader(body, decrypt(action.secret_encrypted), Math.floor(Date.now() / 1000)),
      },
      body,
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, content: 'The action did not respond. Apologise and offer a human.', summary: `${action.name}: no response` };
  }
  const text = await readCapped(res, WEBHOOK_MAX_BYTES).catch(() => '');
  if (!res.ok) return { ok: false, content: 'The action failed. Apologise and offer a human.', summary: `${action.name}: HTTP ${res.status}` };
  return { ok: true, content: webhookReplyText(text) || 'Done.', summary: `Ran ${action.name}` };
}

/** Executor for one AI reply. Unknown or disabled actions are refused. */
export function makeExecutor(ctx: ActionContext, settings: ActionSettings, choices: ActionChoices, custom: CustomAction[]): ToolExecutor {
  return async (call: ToolCall) => {
    switch (call.name) {
      case 'lookup_order':
        if (settings.lookup_order) return lookupOrder(ctx, call.arguments);
        break;
      case 'save_lead':
        if (settings.save_lead) return saveLead(ctx, call.arguments);
        break;
      case 'add_tag':
        if (settings.add_tag) return addTag(ctx, call.arguments, choices);
        break;
      case 'move_deal_stage':
        if (settings.move_deal_stage) return moveDealStage(ctx, call.arguments, choices);
        break;
      case 'hand_off':
        if (settings.hand_off) return handOff(call.arguments, choices);
        break;
      default: {
        const action = custom.find((a) => a.name === call.name);
        if (action) return runCustom(ctx, action, call.arguments);
      }
    }
    return { ok: false, content: 'That action is not available.', summary: `${call.name}: not available` };
  };
}

/** Load settings, choices and custom actions for a workspace. Null when no actions are on. */
export async function loadActionSetup(
  db: SupabaseClient,
  accountId: string,
  rawSettings: unknown,
): Promise<{ settings: ActionSettings; choices: ActionChoices; custom: CustomAction[] } | null> {
  const settings = parseActionSettings(rawSettings);
  const { accountHasFeature } = await import('@/lib/platform/features');
  if (!(await accountHasFeature(accountId, 'ai_actions'))) return null;
  const [tags, stages, teams, custom, teamsOn] = await Promise.all([
    settings.add_tag && settings.tag_ids.length
      ? db.from('tags').select('id, name').eq('account_id', accountId).in('id', settings.tag_ids)
      : Promise.resolve({ data: [] }),
    settings.move_deal_stage && settings.stage_ids.length
      ? db.from('pipeline_stages').select('id, name, pipeline_id, pipelines!inner(name, account_id)').in('id', settings.stage_ids).eq('pipelines.account_id', accountId)
      : Promise.resolve({ data: [] }),
    settings.hand_off ? db.from('teams').select('id, name').eq('account_id', accountId) : Promise.resolve({ data: [] }),
    db.from('ai_actions').select('id, name, description, params, url, secret_encrypted').eq('account_id', accountId).eq('enabled', true).limit(20),
    settings.hand_off ? accountHasFeature(accountId, 'teams') : Promise.resolve(false),
  ]);
  const choices: ActionChoices = {
    tags: ((tags.data ?? []) as { id: string; name: string }[]),
    stages: ((stages.data ?? []) as { id: string; name: string; pipeline_id: string; pipelines: { name: string } | { name: string }[] }[]).map((s) => {
      const p = Array.isArray(s.pipelines) ? s.pipelines[0] : s.pipelines;
      return { id: s.id, pipeline_id: s.pipeline_id, label: `${p?.name ?? 'Pipeline'} › ${s.name}` };
    }),
    teams: teamsOn ? ((teams.data ?? []) as { id: string; name: string }[]) : [],
  };
  const customActions = ((custom.data ?? []) as (Omit<CustomAction, 'params'> & { params: unknown })[]).map((a) => {
    const p = parseCustomParams(a.params);
    return { ...a, params: p.ok ? p.value : [] };
  });
  const anyOn = BUILT_IN_ACTIONS.some((k) => settings[k]) || customActions.length > 0;
  return anyOn ? { settings, choices, custom: customActions } : null;
}
