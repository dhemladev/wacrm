// ============================================================
// Telesure R6: reply with actions. Up to 3 rounds of tool calls and 5
// actions per reply, then the model must answer. If the provider or
// model rejects tools, fall back to a plain reply.
// ============================================================

import { AiError, type AiUsage, type ChatMessage, type GenerateResult, type AiConfig } from '../types';
import { aiRequestTimeoutMs } from '../defaults';
import { generateReply, parseGeneration } from '../generate';
import { callToolRound } from './providers';
import type { ToolExecutor, ToolOutcome, ToolSpec, ToolTranscript } from './types';

export const MAX_TOOL_ROUNDS = 3;
export const MAX_TOOL_CALLS = 5;

export interface ToolRun {
  name: string;
  arguments: Record<string, unknown>;
  outcome: ToolOutcome;
}

export interface ToolGenerateResult extends GenerateResult {
  runs: ToolRun[];
  /** Set when the AI used hand_off (team optional). */
  handoffTeamId: string | null;
  handoffReason: string | null;
}

function addUsage(a: AiUsage | null, b: AiUsage | null): AiUsage | null {
  if (!a) return b;
  if (!b) return a;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

/** A 400 on the first round usually means "this model has no tools". */
function toolsUnsupported(err: unknown): boolean {
  return err instanceof AiError && err.status === 400 && err.code !== 'blocked_url';
}

export async function generateWithTools(args: {
  config: AiConfig;
  systemPrompt: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  execute: ToolExecutor;
  maxTokens?: number;
}): Promise<ToolGenerateResult> {
  const { config, systemPrompt, messages, tools, execute } = args;
  const plain = async (): Promise<ToolGenerateResult> => ({
    ...(await generateReply({ config, systemPrompt, messages, maxTokens: args.maxTokens })),
    runs: [],
    handoffTeamId: null,
    handoffReason: null,
  });
  if (tools.length === 0) return plain();

  const transcript: ToolTranscript = [];
  const runs: ToolRun[] = [];
  let usage: AiUsage | null = null;
  const timeoutMs = aiRequestTimeoutMs();

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    let result;
    try {
      result = await callToolRound({
        config,
        systemPrompt,
        messages,
        transcript,
        tools,
        final: round === MAX_TOOL_ROUNDS || runs.length >= MAX_TOOL_CALLS,
        timeoutMs,
        maxTokens: args.maxTokens,
      });
    } catch (err) {
      if (round === 0 && toolsUnsupported(err)) return plain();
      throw err;
    }
    usage = addUsage(usage, result.usage);

    if (result.kind === 'text') {
      return { ...parseGeneration(result.text, usage), runs, handoffTeamId: null, handoffReason: null };
    }

    const results: { id: string; name: string; content: string }[] = [];
    for (const call of result.calls) {
      if (runs.length >= MAX_TOOL_CALLS) {
        results.push({ id: call.id, name: call.name, content: 'Action limit reached for this reply. Answer the customer now.' });
        continue;
      }
      let outcome: ToolOutcome;
      try {
        outcome = await execute(call);
      } catch (err) {
        outcome = { ok: false, content: 'The action failed. Apologise briefly and offer a human.', summary: `${call.name} failed` };
        console.error('[ai actions] executor threw:', err);
      }
      runs.push({ name: call.name, arguments: call.arguments, outcome });
      if (outcome.handoff) {
        // Hand-off ends the turn; any text the model wrote goes out first.
        return {
          text: result.text.trim(),
          handoff: true,
          usage,
          runs,
          handoffTeamId: outcome.handoff.teamId,
          handoffReason: outcome.handoff.reason,
        };
      }
      results.push({ id: call.id, name: call.name, content: outcome.content });
    }
    transcript.push({ role: 'assistant_tools', text: result.text, calls: result.calls });
    transcript.push({ role: 'tool_results', results });
  }
  // Unreachable: the final round forbids tools. Be safe anyway.
  return { text: '', handoff: true, usage, runs, handoffTeamId: null, handoffReason: 'The AI could not finish.' };
}
