// POST /v1/chat: signed-in users only (Cognito JWT authorizer). Non-streaming; streaming arrives in S2c.
// Body { conversationId?, message } -> { text, cards, usage, meta, conversation, quota }.
// The server keeps the history (S2b): it loads the last turns of the caller's conversation, or starts a new one.
import { CHAT_MAX_MESSAGES, ChatRequestSchema, type ChatResponse } from '@stockai/shared';
import { runChat } from '../ai/orchestrator';
import { generateTitle } from '../ai/title';
import { AI_BUSY, AI_TIMEOUT, AI_UNAVAILABLE, HttpError, handler as httpHandler, log, unauthorized, unavailable } from '../lib/http';
import { getProvider } from '../llm';
import { LLMError } from '../llm/types';
import { getConversation, recentHistory, saveTurn } from '../services/conversations';
import { consumeChat, refundChat } from '../services/quota';

// HTTP API cuts integrations at 30 s and the function timeout is 29 s: stop at 25 s and answer honestly.
export const CHAT_DEADLINE_MS = 25_000;
// The title is optional: only asked for when this much of the deadline is left, and never for longer than 4 s.
const TITLE_MIN_LEFT_MS = 5_000;
const TITLE_TIMEOUT_MS = 4_000;

function llmFailure(err: LLMError, requestId: string): HttpError {
  // Provider details (402, 401, timeouts) stay in the log.
  log('error', 'chat: LLM provider failed', { requestId, reason: err.reason, status: err.status, error: err.message });
  if (err.reason === 'timeout') return new HttpError(504, 'AI_TIMEOUT', AI_TIMEOUT);
  if (err.reason === 'busy') return new HttpError(503, 'AI_BUSY', AI_BUSY);
  return unavailable(AI_UNAVAILABLE);
}

export const handler = httpHandler(
  async ({ body, requestId, userId }) => {
    if (!userId) throw unauthorized('Sign in to use this feature.');
    const startedAt = new Date();
    const deadline = AbortSignal.timeout(CHAT_DEADLINE_MS);

    // Ownership first (404 for an unknown or someone else's id), so a bad id never costs quota.
    const existing = body.conversationId ? await getConversation(userId, body.conversationId) : null;
    const history = existing ? await recentHistory(existing.id, CHAT_MAX_MESSAGES - 1) : [];
    const quota = await consumeChat(userId, startedAt);

    try {
      const llm = getProvider();
      const result = await runChat({ messages: [...history, { role: 'user', content: body.message }], llm, signal: deadline });
      const answeredAt = new Date();
      const usage = { ...result.usage };

      let title = existing?.title ?? '';
      let titleGenerated = false;
      if (!existing) {
        const left = CHAT_DEADLINE_MS - (answeredAt.getTime() - startedAt.getTime());
        const t = await generateTitle({
          llm,
          question: body.message,
          answer: result.text,
          language: result.language,
          model: result.model,
          // Too little time left: an aborted signal makes it fall back at once.
          signal: left >= TITLE_MIN_LEFT_MS ? AbortSignal.any([deadline, AbortSignal.timeout(TITLE_TIMEOUT_MS)]) : AbortSignal.abort(),
        });
        title = t.title;
        titleGenerated = t.generated;
        usage.inputTokens += t.usage.inputTokens;
        usage.outputTokens += t.usage.outputTokens;
      }

      const conversation = await saveTurn({
        userId,
        conversation: existing ? { id: existing.id } : { title },
        question: { text: body.message, at: startedAt },
        answer: { text: result.text, cards: result.cards, model: result.model, usage: result.usage, at: answeredAt },
      });

      // Metadata only: no user text, no answer text.
      log('info', 'chat', {
        requestId, provider: llm.name, model: result.model, preferredModel: llm.model, promptVersion: result.promptVersion,
        language: result.language, steps: result.steps, forcedTool: result.forcedTool, cards: result.cards.length, usage,
        newConversation: !existing, titleGenerated, historyMessages: history.length, quotaUsed: quota.used,
        tools: result.toolTrace.map((t) => ({ name: t.name, ok: t.ok, cached: t.cached, ms: t.ms })),
      });
      const response: ChatResponse = {
        text: result.text,
        cards: result.cards,
        usage,
        meta: { provider: llm.name, model: result.model },
        conversation: { id: conversation.id, title: conversation.title },
        quota: { used: quota.used, limit: quota.limit, resetAt: quota.resetAt },
      };
      return { body: response };
    } catch (err) {
      // No answer reached the user: give the message back to the daily quota.
      await refundChat(userId, quota.day);
      throw err instanceof LLMError ? llmFailure(err, requestId) : err;
    }
  },
  { bodySchema: ChatRequestSchema },
);
