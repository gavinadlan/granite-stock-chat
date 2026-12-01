import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn().mockResolvedValue({}) }));

// apiClient reads VITE_API_URL at import time, so pin it before importing (overrides any .env.local).
vi.stubEnv('VITE_API_URL', 'https://api.test');
const { stockMarketAPI } = await import('./stockMarketAPI');

describe('extractSymbol', () => {
  it.each([
    ["What's the price of AAPL?", 'AAPL'],
    ['Can I see RSI for MSFT', 'MSFT'],
    ['Technical analysis BBCA.JK', 'BBCA.JK'],
    ['harga BRK-B hari ini', 'BRK-B'],
  ])('%s -> %s', (msg, symbol) => {
    expect(stockMarketAPI.extractSymbol(msg)).toBe(symbol);
  });

  it('returns null when there is no ticker', () => {
    expect(stockMarketAPI.extractSymbol('what should I buy?')).toBeNull();
  });
});

describe('processMessage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns an honest error with retry info when the API fails', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network'));
    vi.stubGlobal('fetch', fetchMock);
    const reply = await stockMarketAPI.processMessage('price of AAPL');
    expect(reply.error?.retryText).toBe('price of AAPL');
    expect(reply.data).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/api\.test\//), expect.anything());
  });

  it('turns a gateway 401 on the AI outlook into a sign-in prompt, not a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"message":"Unauthorized"}', { status: 401 })));
    const reply = await stockMarketAPI.processMessage('predict AAPL');
    expect(reply.content).toBe("Sorry, I couldn't get an AI outlook for AAPL. Your session has ended. Sign in again to use this feature.");
    expect(reply.error).toMatchObject({ signIn: true, retryText: 'predict AAPL' });
  });

  it('explains a 403 without leaking the gateway body', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"message":"Forbidden"}', { status: 403 })));
    const reply = await stockMarketAPI.processMessage('predict AAPL');
    expect(reply.content).toMatch(/does not have access/);
    expect(reply.content).not.toMatch(/Forbidden/);
    expect(reply.error?.signIn).toBe(false);
  });
});

describe('chat', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const CONV = '20261202101530123-1a2b3c4d';
  const ok = {
    text: 'Halo', cards: [], usage: { inputTokens: 1, outputTokens: 1 }, meta: { provider: 'watsonx', model: 'meta-llama/llama-3-3-70b-instruct' },
    conversation: { id: CONV, title: 'Harga BBCA' }, quota: { used: 3, limit: 30, resetAt: '2026-12-02T17:00:00.000Z' },
  };
  const quote = { symbol: 'AAPL', price: 1, change: 0, changePercent: 0, volume: 1, marketCap: null, currency: 'USD', source: 'Yahoo Finance', asOf: 'now', lastUpdated: 'now' };

  it('posts only the new message (and the conversation id); the server keeps the history', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify(ok), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const first = await stockMarketAPI.chat('  harga BBCA?  ');
    expect(first.message).toMatchObject({ content: 'Halo', cards: [], isUser: false, model: 'meta-llama/llama-3-3-70b-instruct' });
    expect(first.conversation).toEqual({ id: CONV, title: 'Harga BBCA' });
    expect(first.quota).toEqual(ok.quota);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/v1/chat');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ message: 'harga BBCA?' });

    await stockMarketAPI.chat('kalau TLKM gimana?', CONV);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ message: 'kalau TLKM gimana?', conversationId: CONV });
  });

  it('falls back to keyword routing only on 503; fallback answers are not saved', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'PROVIDER_UNAVAILABLE', message: 'The AI service is unavailable right now.' } }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(quote), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const reply = await stockMarketAPI.chat('price of AAPL', CONV);
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/stock-price\?symbol=AAPL$/);
    expect(reply.message.data?.stockPrice?.symbol).toBe('AAPL');
    expect(reply.message.notice).toBeUndefined();
    expect(reply.conversation).toBeUndefined();
  });

  it('on 503 AI_BUSY falls back too, with the busy notice and no model', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'AI_BUSY', message: 'Layanan AI sedang ramai, coba lagi sebentar.' } }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(quote), { status: 200 })));
    const { message } = await stockMarketAPI.chat('price of AAPL');
    expect(message.notice).toBe('AI sedang ramai, ini jawaban data dasar.');
    expect(message.data?.stockPrice?.symbol).toBe('AAPL');
    expect(message.model).toBeUndefined();
    expect(message.error).toBeUndefined();
  });

  it('shows a friendly error with retry on other failures, sign-in on 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'AI_TIMEOUT', message: 'The AI service took too long to answer.' } }), { status: 504 })));
    const slow = (await stockMarketAPI.chat('harga BBCA?')).message;
    expect(slow.content).toBe("Sorry, I couldn't answer that. The AI service took too long to answer.");
    expect(slow.error).toMatchObject({ retryText: 'harga BBCA?', signIn: false, final: false });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"message":"Unauthorized"}', { status: 401 })));
    expect((await stockMarketAPI.chat('harga BBCA?')).message.error?.signIn).toBe(true);
  });

  it('daily quota used up: the honest server message, no keyword fallback and no retry', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'QUOTA_EXCEEDED', message: 'You have used all 30 chat messages for today. The limit resets at 00:00 WIB.', resetAt: '2026-12-02T17:00:00.000Z' },
    }), { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    const { message } = await stockMarketAPI.chat('harga BBCA?', CONV);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(message.content).toBe("Sorry, I couldn't answer that. You have used all 30 chat messages for today. The limit resets at 00:00 WIB.");
    expect(message.error).toMatchObject({ final: true, code: 'QUOTA_EXCEEDED' });
  });
});
