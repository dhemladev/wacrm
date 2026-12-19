// ============================================================
// Telesure R6: one tool-calling round per provider.
// OpenAI and OpenAI-compatible use `tools` / `tool_calls`; Anthropic uses
// `tools` / `tool_use`. Text-only replies keep using generate.ts.
// ============================================================

import { AiError, type AiConfig, type ChatMessage } from '../types';
import { MAX_OUTPUT_TOKENS } from '../defaults';
import { mergeConsecutive, normalizeUsage, providerHttpError, toNetworkError } from '../providers/shared';
import { allowedPrivateHosts, normalizeOpenAiCompatibleBaseUrl } from '../providers/openai-compatible';
import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import { isBlockedDestinationError, pinnedFetch } from '@/lib/webhooks/pinned-fetch';
import type { ToolCall, ToolRound, ToolSpec, ToolTranscript } from './types';

export interface ToolRoundArgs {
  config: Pick<AiConfig, 'provider' | 'apiKey' | 'model' | 'baseUrl'>;
  systemPrompt: string;
  messages: ChatMessage[];
  transcript: ToolTranscript;
  tools: ToolSpec[];
  /** Last round: the model must answer in text. */
  final: boolean;
  timeoutMs: number;
  maxTokens?: number;
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ---------- OpenAI shape ----------

export function openAiMessages(args: Pick<ToolRoundArgs, 'systemPrompt' | 'messages' | 'transcript'>): unknown[] {
  const out: unknown[] = [{ role: 'system', content: args.systemPrompt }, ...mergeConsecutive(args.messages)];
  for (const item of args.transcript) {
    if (item.role === 'assistant_tools') {
      out.push({
        role: 'assistant',
        content: item.text || null,
        tool_calls: item.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })),
      });
    } else {
      for (const r of item.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content });
    }
  }
  return out;
}

export function parseOpenAiRound(data: unknown): ToolRound {
  const d = data as {
    choices?: { message?: { content?: string | null; tool_calls?: { id?: string; function?: { name?: string; arguments?: unknown } }[] } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  } | null;
  const msg = d?.choices?.[0]?.message;
  const usage = normalizeUsage({ prompt: d?.usage?.prompt_tokens, completion: d?.usage?.completion_tokens, total: d?.usage?.total_tokens });
  const calls: ToolCall[] = (msg?.tool_calls ?? [])
    .filter((c) => c.function?.name)
    .map((c, i) => ({ id: c.id || `call_${i}`, name: String(c.function!.name), arguments: parseArgs(c.function!.arguments) }));
  const text = typeof msg?.content === 'string' ? msg.content : '';
  if (calls.length > 0) return { kind: 'tools', calls, text, usage };
  return { kind: 'text', text, usage };
}

// ---------- Anthropic shape ----------

type AnthropicBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export function anthropicMessages(args: Pick<ToolRoundArgs, 'messages' | 'transcript'>): { role: 'user' | 'assistant'; content: string | AnthropicBlock[] }[] {
  const merged = mergeConsecutive(args.messages);
  while (merged.length > 0 && merged[0].role === 'assistant') merged.shift();
  const out: { role: 'user' | 'assistant'; content: string | AnthropicBlock[] }[] =
    merged.length > 0 ? merged.map((m) => ({ role: m.role, content: m.content })) : [{ role: 'user', content: '(The customer has not sent a message yet.)' }];
  for (const item of args.transcript) {
    if (item.role === 'assistant_tools') {
      const blocks: AnthropicBlock[] = [];
      if (item.text) blocks.push({ type: 'text', text: item.text });
      for (const c of item.calls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments });
      out.push({ role: 'assistant', content: blocks });
    } else {
      out.push({ role: 'user', content: item.results.map((r) => ({ type: 'tool_result', tool_use_id: r.id, content: r.content })) });
    }
  }
  return out;
}

export function parseAnthropicRound(data: unknown): ToolRound {
  const d = data as {
    content?: { type?: string; text?: string; id?: string; name?: string; input?: unknown }[];
    usage?: { input_tokens?: number; output_tokens?: number };
  } | null;
  const usage = normalizeUsage({ prompt: d?.usage?.input_tokens, completion: d?.usage?.output_tokens });
  const blocks = d?.content ?? [];
  const text = blocks.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('').trim();
  const calls: ToolCall[] = blocks
    .filter((b) => b.type === 'tool_use' && b.name)
    .map((b, i) => ({ id: b.id || `toolu_${i}`, name: String(b.name), arguments: parseArgs(b.input) }));
  if (calls.length > 0) return { kind: 'tools', calls, text, usage };
  return { kind: 'text', text, usage };
}

// ---------- dispatch ----------

export async function callToolRound(args: ToolRoundArgs): Promise<ToolRound> {
  const { config, tools, final, timeoutMs } = args;
  const maxTokens = args.maxTokens ?? MAX_OUTPUT_TOKENS;
  let res: Response;
  try {
    if (config.provider === 'anthropic') {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.model,
          system: args.systemPrompt,
          max_tokens: maxTokens,
          messages: anthropicMessages(args),
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
          tool_choice: final ? { type: 'none' } : { type: 'auto' },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } else {
      const body = JSON.stringify({
        model: config.model,
        messages: openAiMessages(args),
        tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
        tool_choice: final ? 'none' : 'auto',
        ...(config.provider === 'openai' ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      });
      if (config.provider === 'openai') {
        res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } else {
        const endpoint = normalizeOpenAiCompatibleBaseUrl(config.baseUrl ?? '');
        if (!(await isDeliverableUrl(endpoint, { allowPrivateHosts: allowedPrivateHosts() }).catch(() => false))) {
          throw new AiError('The AI base URL is not allowed.', { code: 'blocked_url', status: 400 });
        }
        res = await pinnedFetch(endpoint, {
          method: 'POST',
          redirect: 'manual',
          headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        }, { allowPrivateHosts: allowedPrivateHosts() });
      }
    }
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (isBlockedDestinationError(err)) throw new AiError('The AI base URL is not allowed.', { code: 'blocked_url', status: 400 });
    throw toNetworkError(err);
  }
  if (!res.ok) throw await providerHttpError(config.provider === 'anthropic' ? 'Anthropic' : 'OpenAI', res);
  const data = await res.json().catch(() => null);
  return config.provider === 'anthropic' ? parseAnthropicRound(data) : parseOpenAiRound(data);
}
