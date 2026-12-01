import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError, notFound, type HttpEvent } from '../src/lib/http';
import { LLMError } from '../src/llm/types';

const mocks = vi.hoisted(() => ({
  runChat: vi.fn(),
  getProvider: vi.fn(),
  generateTitle: vi.fn(),
  getConversation: vi.fn(),
  recentHistory: vi.fn(),
  saveTurn: vi.fn(),
  consumeChat: vi.fn(),
  refundChat: vi.fn(),
}));
vi.mock('../src/ai/orchestrator', () => ({ runChat: mocks.runChat }));
vi.mock('../src/ai/title', () => ({ generateTitle: mocks.generateTitle }));
vi.mock('../src/llm', () => ({ getProvider: mocks.getProvider }));
vi.mock('../src/services/conversations', () => ({
  getConversation: mocks.getConversation, recentHistory: mocks.recentHistory, saveTurn: mocks.saveTurn,
}));
vi.mock('../src/services/quota', () => ({ consumeChat: mocks.consumeChat, refundChat: mocks.refundChat }));

import { handler } from '../src/handlers/chat';

const CONV = '20261202101530123-1a2b3c4d';
const RESET = '2026-12-02T17:00:00.000Z';

const event = (body: unknown, { auth = true, base64 = false, sub = 'user-a' } = {}): HttpEvent => {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    rawPath: '/v1/chat',
    routeKey: 'POST /v1/chat',
    headers: { 'content-type': 'application/json' },
    body: base64 ? Buffer.from(raw).toString('base64') : raw,
    isBase64Encoded: base64,
    requestContext: { http: { method: 'POST', path: '/v1/chat' }, ...(auth ? { authorizer: { jwt: { claims: { sub } } } } : {}) },
  };
};
const parse = (res: { body: string }) => JSON.parse(res.body);

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  mocks.runChat.mockResolvedValue({
    text: 'BBCA Rp9.875.', cards: [], usage: { inputTokens: 1, outputTokens: 2 },
    language: 'id', steps: 2, toolTrace: [], promptVersion: 'v3', model: 'meta-llama/llama-3-3-70b-instruct', forcedTool: false,
  });
  mocks.getProvider.mockReturnValue({ name: 'watsonx', model: 'ibm/granite-4-h-small', chat: vi.fn() });
  mocks.generateTitle.mockResolvedValue({ title: 'Harga BBCA hari ini', usage: { inputTokens: 10, outputTokens: 4 }, generated: true });
  mocks.consumeChat.mockResolvedValue({ used: 3, limit: 30, resetAt: RESET, day: '2026-12-02' });
  mocks.recentHistory.mockResolvedValue([]);
  mocks.saveTurn.mockImplementation(async (turn: { conversation: { id?: string; title?: string } }) => ({
    id: turn.conversation.id ?? CONV, title: turn.conversation.title ?? 'Saved title', createdAt: 'c', updatedAt: 'u', lastMessagePreview: 'p',
  }));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /v1/chat', () => {
  it('answers 401 without a verified user and never calls the model or the quota', async () => {
    const res = await handler(event({ message: 'harga BBCA' }, { auth: false }));
    expect(res.statusCode).toBe(401);
    expect(mocks.runChat).not.toHaveBeenCalled();
    expect(mocks.consumeChat).not.toHaveBeenCalled();
  });

  it('new conversation: counts quota, answers, titles and saves the turn', async () => {
    const res = await handler(event({ message: 'harga BBCA' }, { base64: true }));
    expect(res.statusCode).toBe(200);
    expect(parse(res)).toEqual({
      text: 'BBCA Rp9.875.', cards: [], usage: { inputTokens: 11, outputTokens: 6 },
      meta: { provider: 'watsonx', model: 'meta-llama/llama-3-3-70b-instruct' },
      conversation: { id: CONV, title: 'Harga BBCA hari ini' },
      quota: { used: 3, limit: 30, resetAt: RESET },
    });
    expect(res.headers['Cache-Control']).toBe('no-store');
    expect(mocks.getConversation).not.toHaveBeenCalled();
    expect(mocks.consumeChat).toHaveBeenCalledWith('user-a', expect.any(Date));
    expect(mocks.runChat.mock.calls[0][0].messages).toEqual([{ role: 'user', content: 'harga BBCA' }]);
    expect(mocks.generateTitle.mock.calls[0][0]).toMatchObject({ question: 'harga BBCA', answer: 'BBCA Rp9.875.', language: 'id', model: 'meta-llama/llama-3-3-70b-instruct' });
    expect(mocks.saveTurn.mock.calls[0][0]).toMatchObject({
      userId: 'user-a',
      conversation: { title: 'Harga BBCA hari ini' },
      question: { text: 'harga BBCA' },
      answer: { text: 'BBCA Rp9.875.', model: 'meta-llama/llama-3-3-70b-instruct', usage: { inputTokens: 1, outputTokens: 2 } },
    });
    expect(mocks.refundChat).not.toHaveBeenCalled();
  });

  it('existing conversation: loads its history from the server and keeps the title', async () => {
    mocks.getConversation.mockResolvedValue({ id: CONV, title: 'Saham bank', createdAt: 'c', updatedAt: 'u', lastMessagePreview: 'p' });
    const history = [{ role: 'user', content: 'harga BBCA?' }, { role: 'assistant', content: 'BBCA di Rp9.875.' }];
    mocks.recentHistory.mockResolvedValue(history);
    mocks.saveTurn.mockResolvedValueOnce({ id: CONV, title: 'Saham bank', createdAt: 'c', updatedAt: 'u', lastMessagePreview: 'p' });
    const res = await handler(event({ conversationId: CONV, message: 'kalau TLKM gimana?' }));
    expect(res.statusCode).toBe(200);
    expect(mocks.getConversation).toHaveBeenCalledWith('user-a', CONV);
    expect(mocks.recentHistory).toHaveBeenCalledWith(CONV, 11);
    expect(mocks.runChat.mock.calls[0][0].messages).toEqual([...history, { role: 'user', content: 'kalau TLKM gimana?' }]);
    expect(mocks.generateTitle).not.toHaveBeenCalled();
    expect(mocks.saveTurn.mock.calls[0][0].conversation).toEqual({ id: CONV });
    expect(parse(res).conversation).toEqual({ id: CONV, title: 'Saham bank' });
  });

  it("another user's (or an unknown) conversation is 404 and costs no quota", async () => {
    mocks.getConversation.mockRejectedValue(notFound('Conversation not found'));
    const res = await handler(event({ conversationId: CONV, message: 'hi' }, { sub: 'user-b' }));
    expect(res.statusCode).toBe(404);
    expect(mocks.getConversation).toHaveBeenCalledWith('user-b', CONV);
    expect(mocks.consumeChat).not.toHaveBeenCalled();
    expect(mocks.runChat).not.toHaveBeenCalled();
  });

  it('quota used up: honest 429 with resetAt, no model call', async () => {
    mocks.consumeChat.mockRejectedValue(
      new HttpError(429, 'QUOTA_EXCEEDED', 'You have used all 30 chat messages for today. The limit resets at 00:00 WIB.', { resetAt: RESET }),
    );
    const res = await handler(event({ message: 'harga BBCA' }));
    expect(res.statusCode).toBe(429);
    expect(parse(res).error).toEqual({
      code: 'QUOTA_EXCEEDED', message: 'You have used all 30 chat messages for today. The limit resets at 00:00 WIB.', resetAt: RESET,
    });
    expect(mocks.runChat).not.toHaveBeenCalled();
    expect(mocks.refundChat).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', '{oops'],
    ['no message', {}],
    ['blank message', { message: '   ' }],
    ['too long message', { message: 'x'.repeat(2001) }],
    ['malformed conversationId', { conversationId: 'CONV#other-user', message: 'hi' }],
    ['the old history shape', { messages: [{ role: 'user', content: 'hi' }] }],
  ])('rejects %s with 400 before any quota or model use', async (_name, body) => {
    const res = await handler(event(body));
    expect(res.statusCode).toBe(400);
    expect(parse(res).error.code).toBe('BAD_REQUEST');
    expect(mocks.consumeChat).not.toHaveBeenCalled();
    expect(mocks.runChat).not.toHaveBeenCalled();
  });

  it('rejects oversized bodies with 413', async () => {
    const res = await handler(event({ message: 'x'.repeat(70_000) }));
    expect(res.statusCode).toBe(413);
  });

  it('hides provider details and gives the message back to the quota: 402 -> 503, timeout -> 504, busy -> 503 AI_BUSY', async () => {
    const cases: [LLMError, number, string][] = [
      [new LLMError('http', 'watsonx chat failed (HTTP 402)', 402), 503, 'PROVIDER_UNAVAILABLE'],
      [new LLMError('timeout', 'aborted'), 504, 'AI_TIMEOUT'],
      [new LLMError('busy', 'all watsonx models failed (ibm/granite-4-h-small: HTTP 429 consumption_limit_reached)', 429), 503, 'AI_BUSY'],
    ];
    for (const [err, status, code] of cases) {
      mocks.refundChat.mockClear();
      mocks.runChat.mockRejectedValueOnce(err);
      const res = await handler(event({ message: 'harga BBCA' }));
      expect(res.statusCode).toBe(status);
      expect(parse(res).error.code).toBe(code);
      // The error object only: the body's requestId is a random UUID that may contain any digits.
      expect(JSON.stringify(parse(res).error)).not.toMatch(/402|429|watsonx|granite|consumption/);
      expect(mocks.refundChat).toHaveBeenCalledWith('user-a', '2026-12-02');
      expect(mocks.saveTurn).not.toHaveBeenCalled();
    }
    expect(parse(await (mocks.runChat.mockRejectedValueOnce(cases[2][0]), handler(event({ message: 'x' }))))).toMatchObject({
      error: { message: 'Layanan AI sedang ramai, coba lagi sebentar.' },
    });
  });

  it('missing provider credentials give the friendly 503 and a refund', async () => {
    mocks.getProvider.mockImplementationOnce(() => { throw new LLMError('config', 'WATSONX_API_KEY must be set'); });
    const res = await handler(event({ message: 'harga BBCA' }));
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain('WATSONX');
    expect(mocks.refundChat).toHaveBeenCalled();
  });

  it('a failed save is a 500 without details, and the message is refunded', async () => {
    mocks.saveTurn.mockRejectedValueOnce(new Error('ProvisionedThroughputExceeded on stockai-dev'));
    const res = await handler(event({ message: 'harga BBCA' }));
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('stockai-dev');
    expect(mocks.refundChat).toHaveBeenCalledWith('user-a', '2026-12-02');
  });
});
