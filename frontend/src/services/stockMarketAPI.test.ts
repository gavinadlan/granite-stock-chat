import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn().mockResolvedValue({}) }));

// apiClient reads VITE_API_URL at import time, so pin it before importing (overrides any .env.local).
vi.stubEnv('VITE_API_URL', 'https://api.test');
const { stockMarketAPI, toChatHistory } = await import('./stockMarketAPI');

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
  const msg = (content: string, isUser: boolean, extra = {}) => ({ id: content, content, isUser, timestamp: new Date(), ...extra });

  it('toChatHistory keeps the last 12 turns, drops failed replies and trims text', () => {
    const many = Array.from({ length: 15 }, (_, i) => msg(` m${i} `, i % 2 === 0));
    const history = toChatHistory([...many, msg('Sorry', false, { error: { message: 'x', retryText: 'y' } })]);
    expect(history).toHaveLength(12);
    expect(history[0]).toEqual({ role: 'assistant', content: 'm3' });
    expect(history[11]).toEqual({ role: 'user', content: 'm14' });
  });

  it('posts the history to /v1/chat and returns text plus cards', async () => {
    const body = { text: 'Halo', cards: [], usage: { inputTokens: 1, outputTokens: 1 }, meta: { provider: 'watsonx', model: 'meta-llama/llama-3-3-70b-instruct' } };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const reply = await stockMarketAPI.chat([msg('harga BBCA?', true)]);
    expect(reply).toMatchObject({ content: 'Halo', cards: [], isUser: false, model: 'meta-llama/llama-3-3-70b-instruct' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/v1/chat');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ messages: [{ role: 'user', content: 'harga BBCA?' }] });
  });

  it('falls back to keyword routing only on 503', async () => {
    const quote = { symbol: 'AAPL', price: 1, change: 0, changePercent: 0, volume: 1, marketCap: null, currency: 'USD', source: 'Yahoo Finance', asOf: 'now', lastUpdated: 'now' };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'PROVIDER_UNAVAILABLE', message: 'The AI service is unavailable right now.' } }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(quote), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const reply = await stockMarketAPI.chat([msg('price of AAPL', true)]);
    expect(fetchMock.mock.calls[1][0]).toMatch(/\/stock-price\?symbol=AAPL$/);
    expect(reply.data?.stockPrice?.symbol).toBe('AAPL');
    expect(reply.notice).toBeUndefined();
  });

  it('on 503 AI_BUSY falls back too, with the busy notice and no model', async () => {
    const quote = { symbol: 'AAPL', price: 1, change: 0, changePercent: 0, volume: 1, marketCap: null, currency: 'USD', source: 'Yahoo Finance', asOf: 'now', lastUpdated: 'now' };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'AI_BUSY', message: 'Layanan AI sedang ramai, coba lagi sebentar.' } }), { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(quote), { status: 200 })));
    const reply = await stockMarketAPI.chat([msg('price of AAPL', true)]);
    expect(reply.notice).toBe('AI sedang ramai, ini jawaban data dasar.');
    expect(reply.data?.stockPrice?.symbol).toBe('AAPL');
    expect(reply.model).toBeUndefined();
    expect(reply.error).toBeUndefined();
  });

  it('shows a friendly error with retry on other failures, sign-in on 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 'AI_TIMEOUT', message: 'The AI service took too long to answer.' } }), { status: 504 })));
    const slow = await stockMarketAPI.chat([msg('harga BBCA?', true)]);
    expect(slow.content).toBe("Sorry, I couldn't answer that. The AI service took too long to answer.");
    expect(slow.error).toMatchObject({ retryText: 'harga BBCA?', signIn: false });

    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{"message":"Unauthorized"}', { status: 401 })));
    expect((await stockMarketAPI.chat([msg('harga BBCA?', true)])).error?.signIn).toBe(true);
  });
});
