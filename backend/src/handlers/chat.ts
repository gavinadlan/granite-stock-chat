// POST /v1/chat: signed-in users only (Cognito JWT authorizer). Non-streaming; streaming arrives in S2c.
// Body { messages: [{ role, content }] } (last 12, newest last) -> { text, cards, usage, meta: { provider, model } }.
import { ChatRequestSchema, type ChatResponse } from '@stockai/shared';
import { runChat } from '../ai/orchestrator';
import { AI_BUSY, AI_TIMEOUT, AI_UNAVAILABLE, HttpError, handler as httpHandler, log, unavailable } from '../lib/http';
import { getProvider } from '../llm';
import { LLMError } from '../llm/types';

// HTTP API cuts integrations at 30 s and the function timeout is 29 s: stop at 25 s and answer honestly.
export const CHAT_DEADLINE_MS = 25_000;

export const handler = httpHandler(
  async ({ body, requestId }) => {
    try {
      const llm = getProvider();
      const result = await runChat({ messages: body.messages, llm, signal: AbortSignal.timeout(CHAT_DEADLINE_MS) });
      // Metadata only: no user text, no answer text.
      log('info', 'chat', {
        requestId, provider: llm.name, model: result.model, preferredModel: llm.model, promptVersion: result.promptVersion, language: result.language,
        steps: result.steps, forcedTool: result.forcedTool, cards: result.cards.length, usage: result.usage,
        tools: result.toolTrace.map((t) => ({ name: t.name, ok: t.ok, cached: t.cached, ms: t.ms })),
      });
      const response: ChatResponse = {
        text: result.text, cards: result.cards, usage: result.usage, meta: { provider: llm.name, model: result.model },
      };
      return { body: response };
    } catch (err) {
      if (!(err instanceof LLMError)) throw err;
      // Provider details (402, 401, timeouts) stay in the log.
      log('error', 'chat: LLM provider failed', { requestId, reason: err.reason, status: err.status, error: err.message });
      if (err.reason === 'timeout') throw new HttpError(504, 'AI_TIMEOUT', AI_TIMEOUT);
      if (err.reason === 'busy') throw new HttpError(503, 'AI_BUSY', AI_BUSY);
      throw unavailable(AI_UNAVAILABLE);
    }
  },
  { bodySchema: ChatRequestSchema },
);
