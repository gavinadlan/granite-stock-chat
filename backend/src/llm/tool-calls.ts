// Tool calling for models (or replies) without native tool_calls: the model is asked to answer with JSON,
// and its text is parsed here. Pure functions plus one helper that re-prompts once when the JSON is broken.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { LLMMessage, LLMRequest, LLMResponse, LLMUsage, ToolCall, ToolSpec } from './types';

export type ParsedReply =
  | { kind: 'tools'; calls: ToolCall[] }
  | { kind: 'final'; text: string }
  | { kind: 'invalid' };

const callId = () => `call_${randomUUID().slice(0, 8)}`;

/** Tool arguments arrive as an object or as a JSON string (watsonx sends a string). Null when unusable. */
export function parseArguments(value: unknown): Record<string, unknown> | null {
  if (value === undefined || value === null || value === '') return {};
  let v = value;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      return null;
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

const RawCallSchema = z.object({ name: z.string().min(1), arguments: z.unknown().optional() });

function toCalls(items: unknown[]): ToolCall[] | null {
  const calls: ToolCall[] = [];
  for (const item of items) {
    const parsed = RawCallSchema.safeParse(item);
    const args = parsed.success ? parseArguments(parsed.data.arguments) : null;
    if (!parsed.success || !args) return null;
    calls.push({ id: callId(), name: parsed.data.name, arguments: args });
  }
  return calls.length ? calls : null;
}

function stripFence(text: string): string {
  const m = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return m ? m[1].trim() : text;
}

/**
 * Parse a model reply that may hold tool calls. Accepted shapes:
 * `{"tool_calls":[{"name","arguments"}]}`, `{"final":true,"answer":"..."}`, a bare call object or array,
 * Granite's `<tool_call>{...}</tool_call>` tags, and any of these inside a ```json fence.
 * Plain prose is a final answer; something that looks like JSON but does not parse is `invalid`.
 */
export function parseToolReply(raw: string): ParsedReply {
  const text = raw.trim();

  const tagged = [...text.matchAll(/<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g)];
  if (tagged.length) {
    const items: unknown[] = [];
    for (const [, body] of tagged) {
      try {
        const v: unknown = JSON.parse(stripFence(body));
        items.push(...(Array.isArray(v) ? v : [v]));
      } catch {
        return { kind: 'invalid' };
      }
    }
    const calls = toCalls(items);
    return calls ? { kind: 'tools', calls } : { kind: 'invalid' };
  }

  const body = stripFence(text);
  if (!/^[[{]/.test(body)) return { kind: 'final', text };

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { kind: 'invalid' };
  }
  if (Array.isArray(json)) {
    const calls = toCalls(json);
    return calls ? { kind: 'tools', calls } : { kind: 'invalid' };
  }
  const obj = json as Record<string, unknown>;
  if (Array.isArray(obj.tool_calls)) {
    const calls = toCalls(obj.tool_calls);
    return calls ? { kind: 'tools', calls } : { kind: 'invalid' };
  }
  if (typeof obj.answer === 'string') return { kind: 'final', text: obj.answer.trim() };
  if (typeof obj.name === 'string') {
    const calls = toCalls([obj]);
    return calls ? { kind: 'tools', calls } : { kind: 'invalid' };
  }
  return { kind: 'invalid' };
}

/** System prompt addendum that teaches a model without native tool calling the JSON protocol. */
export function jsonToolInstructions(tools: ToolSpec[]): string {
  const list = tools.map((t) => `- ${t.name}: ${t.description}\n  arguments (JSON Schema): ${JSON.stringify(t.parameters)}`).join('\n');
  return `## Tools
You can call these tools:
${list}

Reply with ONLY one JSON object and nothing else:
- to call tools: {"tool_calls":[{"name":"<tool>","arguments":{...}}]} (several calls allowed)
- to answer the user: {"final":true,"answer":"<your answer>"}`;
}

export const REPAIR_PROMPT =
  'Your previous reply was not valid JSON. Reply again with ONLY one JSON object: {"tool_calls":[...]} or {"final":true,"answer":"..."}.';

type Complete = (system: string, messages: LLMMessage[]) => Promise<{ text: string; usage: LLMUsage }>;

/**
 * Run one JSON-protocol turn: ask, parse, re-prompt once when the JSON is broken.
 * When the repair also fails the reply has no text, and the orchestrator answers honestly that it could not.
 */
export async function completeWithJsonTools(complete: Complete, req: LLMRequest): Promise<Omit<LLMResponse, 'model'>> {
  if (!req.tools?.length) {
    const r = await complete(req.system, req.messages);
    const parsed = parseToolReply(r.text);
    return { text: parsed.kind === 'final' ? parsed.text : undefined, usage: r.usage };
  }
  const system = `${req.system}\n\n${jsonToolInstructions(req.tools)}`;
  const first = await complete(system, req.messages);
  let parsed = parseToolReply(first.text);
  const usage = { ...first.usage };
  if (parsed.kind === 'invalid') {
    const retry = await complete(system, [
      ...req.messages,
      { role: 'assistant', content: first.text },
      { role: 'user', content: REPAIR_PROMPT },
    ]);
    usage.inputTokens += retry.usage.inputTokens;
    usage.outputTokens += retry.usage.outputTokens;
    parsed = parseToolReply(retry.text);
  }
  if (parsed.kind === 'tools') return { toolCalls: parsed.calls, usage };
  if (parsed.kind === 'final') return { text: parsed.text, usage };
  return { usage };
}
