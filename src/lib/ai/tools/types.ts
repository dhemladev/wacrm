// Telesure R6: AI tool calling (actions) shared types.

/** JSON-schema object for a tool's arguments. */
export interface ToolSchema {
  type: 'object';
  properties: Record<string, { type: 'string' | 'number' | 'boolean'; description?: string; enum?: string[] }>;
  required?: string[];
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: ToolSchema;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** What one provider round returned: a final answer, or actions to run. */
export type ToolRound =
  | { kind: 'text'; text: string; usage: import('../types').AiUsage | null }
  | { kind: 'tools'; calls: ToolCall[]; text: string; usage: import('../types').AiUsage | null };

/** Earlier rounds, replayed to the provider. */
export type ToolTranscript = (
  | { role: 'assistant_tools'; text: string; calls: ToolCall[] }
  | { role: 'tool_results'; results: { id: string; name: string; content: string }[] }
)[];

export interface ToolOutcome {
  /** Text the model sees as the action's result. */
  content: string;
  ok: boolean;
  /** Short line for the chat / log, e.g. "Looked up order #1042". */
  summary: string;
  /** hand_off: stop and pass to a human (optionally a team). */
  handoff?: { teamId: string | null; reason: string };
}

export type ToolExecutor = (call: ToolCall) => Promise<ToolOutcome>;
