// Tool-calling loop: the model asks for data, tools fetch it (in parallel), the model explains it.
// At most MAX_STEPS model turns with tools, then one final turn without tools. Numbers in the answer are
// checked against this turn's tool results; cards carry the real data to the UI.
import type { ChatCard, ChatMessageInput } from '@stockai/shared';
import { log } from '../lib/http';
import type { LLMMessage, LLMProvider, LLMUsage, ToolCall } from '../llm/types';
import { detectLanguage, findUngroundedNumbers, GROUNDING_NOTE, wrapToolResult, type Language } from './guardrails';
import { SYSTEM_PROMPT_VERSION, systemPrompt } from './prompts/system';
import { findSymbols } from './symbols';
import { executeToolCall, toolSpecs, TOOLS, type Tool, type ToolExecution } from './tools';

export const MAX_STEPS = 4;
const MAX_TOKENS = 800;
const TEMPERATURE = 0.2;

const NO_ANSWER: Record<Language, string> = {
  id: 'Maaf, saya belum bisa menyusun jawaban untuk pertanyaan ini. Coba ulangi dengan kalimat lain.',
  en: "Sorry, I couldn't put together an answer to that. Please try rephrasing your question.",
};

export interface ToolTraceEntry {
  name: string;
  arguments: Record<string, unknown>;
  ok: boolean;
  cached: boolean;
  ms: number;
}

export interface ChatResult {
  text: string;
  cards: ChatCard[];
  usage: LLMUsage;
  language: Language;
  steps: number;
  toolTrace: ToolTraceEntry[];
  promptVersion: string;
  /** Model that wrote the final answer (a fallback model when the preferred one was busy). */
  model: string;
  /** The first step named a stock but called no tool, so it was asked again with tools required. */
  forcedTool: boolean;
}

/** Stable key so {"a":1,"b":2} and {"b":2,"a":1} count as the same call. */
const callKey = (c: Pick<ToolCall, 'name' | 'arguments'>) =>
  `${c.name}:${JSON.stringify(Object.keys(c.arguments).sort().map((k) => [k, c.arguments[k]]))}`;

/** One card per thing shown: the latest quote per symbol, news per symbol/query, history per symbol and range. */
function cardKey(card: ChatCard): string {
  switch (card.type) {
    case 'quote':
    case 'technicals':
      return `${card.type}:${card.data.symbol}`;
    case 'history':
      return `history:${card.data.data.symbol}:${card.data.data.range}`;
    case 'news':
      return `news:${card.data.symbol ?? card.data.query ?? ''}`;
  }
}

export async function runChat({
  messages,
  llm,
  tools = TOOLS,
  now = new Date(),
  signal,
}: {
  messages: ChatMessageInput[];
  llm: LLMProvider;
  tools?: Tool[];
  now?: Date;
  signal?: AbortSignal;
}): Promise<ChatResult> {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const language = detectLanguage(lastUser);
  const system = systemPrompt({ language, now });
  const specs = toolSpecs(tools);
  const convo: LLMMessage[] = messages.map((m) => ({ role: m.role, content: m.content }));
  const usage: LLMUsage = { inputTokens: 0, outputTokens: 0 };
  const cards = new Map<string, ChatCard>();
  const results = new Map<string, Promise<ToolExecution>>();
  const toolTrace: ToolTraceEntry[] = [];
  // Numbers the answer may use: this turn's tool results and what the user wrote. Earlier assistant answers are
  // deliberately absent: a figure from a previous turn (e.g. yesterday's volume) must be fetched again.
  const sources: unknown[] = messages.filter((m) => m.role === 'user').map((m) => m.content);

  // The model that answered last; the next step starts there, so a busy model is not asked again.
  let model: string | undefined;
  const ask = async (withTools: boolean, sys = system, toolChoice?: 'required') => {
    const r = await llm.chat({
      system: sys, messages: convo, tools: withTools ? specs : undefined, maxTokens: MAX_TOKENS, temperature: TEMPERATURE, signal, model, toolChoice,
    });
    model = r.model;
    usage.inputTokens += r.usage.inputTokens;
    usage.outputTokens += r.usage.outputTokens;
    return r;
  };

  const execute = async (call: ToolCall): Promise<ToolExecution> => {
    const key = callKey(call);
    const cached = results.has(key);
    const started = Date.now();
    if (!cached) results.set(key, executeToolCall(call, tools, undefined, { language }));
    const res = await results.get(key)!;
    toolTrace.push({ name: call.name, arguments: call.arguments, ok: res.ok, cached, ms: Date.now() - started });
    if (res.ok && !cached) for (const card of res.cards) cards.set(cardKey(card), card);
    return res;
  };

  // Stocks named in the question: then the answer needs data, and a first step without tools is retried once.
  const mentioned = findSymbols(lastUser);
  let forcedTool = false;

  let text: string | undefined;
  let answered = false;
  let steps = 0;
  while (steps < MAX_STEPS) {
    steps++;
    let r = await ask(true);
    if (steps === 1 && !r.toolCalls?.length && mentioned.length && specs.length) {
      forcedTool = true;
      log('info', 'metric', { metric: 'ForcedToolCall', value: 1 });
      // Same step again, tools required; if the model still answers without tools, that answer is used.
      r = await ask(true, systemPrompt({ language, now, mentioned }), 'required');
    }
    if (!r.toolCalls?.length) {
      text = r.text;
      answered = true;
      break;
    }
    convo.push({ role: 'assistant', content: r.text ?? '', toolCalls: r.toolCalls });
    const outcomes = await Promise.all(r.toolCalls.map(execute));
    r.toolCalls.forEach((call, i) => {
      const res = outcomes[i];
      const payload = res.ok ? res.result : { error: res.error };
      sources.push(payload);
      convo.push({ role: 'tool', toolCallId: call.id, name: call.name, content: wrapToolResult(call.name, payload) });
    });
  }
  if (!answered) {
    // Step budget used up while the model still wanted tools: one last turn without them.
    text = (await ask(false, systemPrompt({ language, now, finalTurn: true }))).text;
  }

  let answer = text?.trim() || NO_ANSWER[language];
  const suspects = text ? findUngroundedNumbers(answer, sources) : [];
  if (suspects.length) {
    log('info', 'metric', { metric: 'HallucinationSuspect', value: 1, count: suspects.length });
    answer = `${answer}\n\n${GROUNDING_NOTE[language]}`;
  }

  return {
    text: answer, cards: [...cards.values()], usage, language, steps, toolTrace, promptVersion: SYSTEM_PROMPT_VERSION, model: model ?? llm.model, forcedTool,
  };
}
