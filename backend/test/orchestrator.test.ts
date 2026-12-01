import { describe, expect, it, vi } from 'vitest';
import type { ChatCard } from '@stockai/shared';
import { MAX_STEPS, runChat } from '../src/ai/orchestrator';
import type { Tool } from '../src/ai/tools';
import { notFound } from '../src/lib/http';
import type { LLMProvider, LLMRequest, LLMResponse, ToolCall } from '../src/llm/types';

const usage = { inputTokens: 10, outputTokens: 5 };
const calls = (...c: [string, Record<string, unknown>][]): ToolCall[] => c.map(([name, args], i) => ({ id: `c${i}`, name, arguments: args }));

/** Scripted model: each step returns the next reply; every request is recorded. */
type Reply = Omit<LLMResponse, 'model'> & { model?: string };
function fakeLLM(script: (Reply | ((req: LLMRequest) => Reply))[]) {
  const requests: LLMRequest[] = [];
  const llm: LLMProvider = {
    name: 'fake',
    model: 'fake-1',
    chat: vi.fn(async (req: LLMRequest) => {
      requests.push({ ...req, messages: [...req.messages] });
      const next = script[Math.min(requests.length - 1, script.length - 1)];
      return { model: 'fake-1', ...(typeof next === 'function' ? next(req) : next) };
    }),
  };
  return { llm, requests };
}

const quoteCard = (symbol: string, price: number): ChatCard => ({
  type: 'quote',
  data: {
    symbol, name: null, price, change: null, changePercent: 0.5, previousClose: null, open: null, high: null, low: null, volume: null,
    marketCap: null, currency: 'IDR', exchange: 'JKT', source: 'Yahoo Finance', asOf: '2026-11-27T09:00:00Z', lastUpdated: '2026-11-27T09:00:00Z',
  },
});
const PRICES: Record<string, number> = { 'BBCA.JK': 9875, 'BBRI.JK': 4120, 'TLKM.JK': 2730 };

function fakeTools() {
  const run = vi.fn(async (args: Record<string, unknown>, ctx?: unknown) => {
    void ctx;
    const symbol = String(args.symbol).toUpperCase().replace(/^(\w{4})$/, '$1.JK');
    if (!(symbol in PRICES)) throw notFound(`Symbol ${symbol} not found`);
    return { cards: [quoteCard(symbol, PRICES[symbol])], result: { symbol, price: PRICES[symbol], source: 'Yahoo Finance', asOf: '2026-11-27T09:00:00Z' } };
  });
  const tools: Tool[] = [{ spec: { name: 'get_quote', description: 'quote', parameters: { type: 'object' } }, run }];
  return { tools, run };
}

const user = (content: string) => ({ role: 'user' as const, content });

describe('runChat', () => {
  it('multi-intent: runs two tool calls in parallel and returns both cards', async () => {
    const { tools, run } = fakeTools();
    const { llm, requests } = fakeLLM([
      { toolCalls: calls(['get_quote', { symbol: 'BBCA' }], ['get_quote', { symbol: 'BBRI' }]), usage },
      { text: 'BBCA Rp9.875, BBRI Rp4.120 (Yahoo Finance, 27 Nov).', usage },
    ]);
    const r = await runChat({ messages: [user('bandingkan BBCA dan BBRI')], llm, tools });

    expect(run).toHaveBeenCalledTimes(2);
    expect(r.cards.map((c) => c.type === 'quote' && c.data.symbol)).toEqual(['BBCA.JK', 'BBRI.JK']);
    expect(r.text).toBe('BBCA Rp9.875, BBRI Rp4.120 (Yahoo Finance, 27 Nov).');
    expect(r.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect(r.steps).toBe(2);
    expect(r.language).toBe('id');
    // Second request carries the assistant tool calls and both wrapped tool results.
    const second = requests[1].messages;
    expect(second.at(-3)).toMatchObject({ role: 'assistant', toolCalls: [{ name: 'get_quote' }, { name: 'get_quote' }] });
    expect(second.at(-2)).toMatchObject({ role: 'tool', toolCallId: 'c0', name: 'get_quote' });
    expect((second.at(-1) as { content: string }).content).toMatch(/^<tool_result name="get_quote">\n\{"symbol":"BBRI.JK"/);
    expect(requests[0].system).toContain('Reply in Indonesian');
  });

  it('follow-up: sends the earlier turns so "kalau TLKM gimana?" has context', async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([
      { toolCalls: calls(['get_quote', { symbol: 'TLKM' }]), usage },
      { text: 'TLKM di Rp2.730.', usage },
    ]);
    const history = [user('harga BBCA berapa?'), { role: 'assistant' as const, content: 'BBCA di Rp9.875.' }, user('kalau TLKM gimana?')];
    const r = await runChat({ messages: history, llm, tools });
    expect(requests[0].messages).toEqual(history);
    expect(r.cards).toHaveLength(1);
    expect(r.text).toBe('TLKM di Rp2.730.');
  });

  it('answers in English for an English question', async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([{ text: 'I can look up stock prices for you.', usage }]);
    const r = await runChat({ messages: [user('What can you do for me?')], llm, tools });
    expect(r.language).toBe('en');
    expect(requests[0].system).toContain('Reply in English');
    expect(r.cards).toEqual([]);
  });

  it('picks the language from the last message only, not the history', async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([{ text: 'NVDA RSI is 61.2.', usage }]);
    const history = [user('harga BBCA berapa sekarang?'), { role: 'assistant' as const, content: 'BBCA di Rp9.875, naik tipis hari ini.' }, user("What is NVDA's RSI?")];
    const r = await runChat({ messages: history, llm, tools });
    expect(r.language).toBe('en');
    expect(requests[0].system.trim().split('\n').pop()).toMatch(/^Reply in English, the language of the user's last message/);
  });

  it('passes the answer language to the tools for formatted numbers', async () => {
    const { tools, run } = fakeTools();
    const { llm } = fakeLLM([{ toolCalls: calls(['get_quote', { symbol: 'BBCA' }]), usage }, { text: 'BBCA Rp9.875.', usage }]);
    await runChat({ messages: [user('harga BBCA berapa?')], llm, tools });
    expect(run.mock.calls[0][1]).toEqual({ language: 'id' });
  });

  it('flags numbers taken from an earlier turn (volume of BBCA/TLKM reused for BBRI)', async () => {
    const { tools } = fakeTools();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const history = [
      user('harga BBCA dan TLKM'),
      { role: 'assistant' as const, content: 'BBCA Rp9.875 dengan volume 143 juta lembar, TLKM Rp2.730 dengan volume 176 juta lembar.' },
      user('bandingkan BBCA sama BBRI sebulan terakhir'),
    ];
    const { llm } = fakeLLM([
      { toolCalls: calls(['get_quote', { symbol: 'BBCA' }], ['get_quote', { symbol: 'BBRI' }]), usage },
      { text: 'BBCA Rp9.875 dan BBRI Rp4.120, volume rata-rata 143 juta / 176 juta.', usage },
    ]);
    const r = await runChat({ messages: history, llm, tools });
    expect(r.text).toMatch(/176 juta\.\n\nCatatan: sebagian angka di jawaban ini tidak ditemukan/);
    expect(log.mock.calls.some(([line]) => String(line).includes('"metric":"HallucinationSuspect"'))).toBe(true);
  });

  it('"harga BBCA" without a tool call in step 1: the step is repeated with tools required, and the card appears', async () => {
    const { tools, run } = fakeTools();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { llm, requests } = fakeLLM([
      { text: 'Anda harus menyebutkan kode saham.', usage },
      (req) => (req.toolChoice === 'required' ? { toolCalls: calls(['get_quote', { symbol: 'BBCA' }]), usage } : { text: 'never', usage }),
      { text: 'BBCA di Rp9.875.', usage },
    ]);
    const r = await runChat({ messages: [user('harga BBCA')], llm, tools });

    expect(requests).toHaveLength(3);
    expect(requests[0].toolChoice).toBeUndefined();
    expect(requests[1].toolChoice).toBe('required');
    expect(requests[1].system).toContain("The user's last message names BBCA.JK. Call the matching tool");
    expect(requests[1].system.trim().split('\n').pop()).toMatch(/^Reply in Indonesian/);
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.cards.map((c) => c.type === 'quote' && c.data.symbol)).toEqual(['BBCA.JK']);
    expect(r.text).toBe('BBCA di Rp9.875.');
    expect(r.forcedTool).toBe(true);
    expect(r.text).not.toContain('kode saham');
    expect(log.mock.calls.some(([line]) => String(line).includes('"metric":"ForcedToolCall"'))).toBe(true);
  });

  it('"halo" names no stock: no forced tool call', async () => {
    const { tools, run } = fakeTools();
    const { llm, requests } = fakeLLM([{ text: 'Halo! Saya bisa bantu cek harga dan analisis saham.', usage }]);
    const r = await runChat({ messages: [user('halo')], llm, tools });
    expect(requests).toHaveLength(1);
    expect(run).not.toHaveBeenCalled();
    expect(r.forcedTool).toBe(false);
  });

  it('forces at most once: if the model still calls no tool, its answer is used', async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([{ text: 'first', usage }, { text: 'Data BBCA sedang tidak bisa diambil.', usage }]);
    const r = await runChat({ messages: [user('harga BBCA')], llm, tools });
    expect(requests).toHaveLength(2);
    expect(r.text).toBe('Data BBCA sedang tidak bisa diambil.');
  });

  it('only the first step is forced: a final answer after tools is not', async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([{ toolCalls: calls(['get_quote', { symbol: 'BBCA' }]), usage }, { text: 'BBCA di Rp9.875.', usage }]);
    const r = await runChat({ messages: [user('harga BBCA')], llm, tools });
    expect(requests.map((q) => q.toolChoice)).toEqual([undefined, undefined]);
    expect(r.forcedTool).toBe(false);
  });

  it('a failing tool reaches the model as an error result, so it can answer honestly', async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([
      { toolCalls: calls(['get_quote', { symbol: 'XXXX' }]), usage },
      { text: 'Data XXXX tidak tersedia saat ini.', usage },
    ]);
    const r = await runChat({ messages: [user('harga saham XXXX berapa?')], llm, tools });
    expect((requests[1].messages.at(-1) as { content: string }).content).toContain('"error":{"code":"NOT_FOUND","message":"Symbol XXXX.JK not found"}');
    expect(r.cards).toEqual([]);
    expect(r.text).toBe('Data XXXX tidak tersedia saat ini.');
  });

  it('deduplicates identical calls within one request', async () => {
    const { tools, run } = fakeTools();
    const { llm } = fakeLLM([
      { toolCalls: calls(['get_quote', { symbol: 'BBCA' }]), usage },
      { toolCalls: calls(['get_quote', { symbol: 'BBCA' }]), usage },
      { text: 'BBCA Rp9.875.', usage },
    ]);
    const r = await runChat({ messages: [user('harga BBCA')], llm, tools });
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.toolTrace.map((t) => t.cached)).toEqual([false, true]);
    expect(r.cards).toHaveLength(1);
  });

  it(`stops after ${MAX_STEPS} tool steps and asks for a final answer without tools`, async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([
      (req) => (req.tools ? { toolCalls: calls(['get_quote', { symbol: `BBCA` }]), usage } : { text: 'BBCA Rp9.875.', usage }),
    ]);
    const r = await runChat({ messages: [user('harga BBCA')], llm, tools });
    expect(requests).toHaveLength(MAX_STEPS + 1);
    expect(requests.at(-1)?.tools).toBeUndefined();
    expect(requests.at(-1)?.system).toContain('Do not call tools');
    expect(r.text).toBe('BBCA Rp9.875.');
  });

  it('flags numbers that no tool returned', async () => {
    const { tools } = fakeTools();
    const { llm } = fakeLLM([
      { toolCalls: calls(['get_quote', { symbol: 'BBCA' }]), usage },
      { text: 'BBCA Rp9.875, target Rp11.200.', usage },
    ]);
    vi.spyOn(console, 'log').mockImplementationOnce(() => {});
    const r = await runChat({ messages: [user('harga BBCA')], llm, tools });
    expect(r.text).toMatch(/^BBCA Rp9.875, target Rp11.200.\n\nCatatan: sebagian angka/);
  });

  it('gives an honest fallback when the model returns no text', async () => {
    const { tools } = fakeTools();
    const { llm } = fakeLLM([{ usage }]);
    expect((await runChat({ messages: [user('what is the price of AAPL?')], llm, tools })).text).toMatch(/^Sorry, I couldn't/);
  });

  it('starts each step at the model that answered the previous one and reports the final model', async () => {
    const { tools } = fakeTools();
    const { llm, requests } = fakeLLM([
      { toolCalls: calls(['get_quote', { symbol: 'BBCA' }]), usage, model: 'meta-llama/llama-3-3-70b-instruct' },
      { text: 'BBCA Rp9.875.', usage, model: 'meta-llama/llama-3-3-70b-instruct' },
    ]);
    const r = await runChat({ messages: [user('harga BBCA')], llm, tools });
    expect(requests.map((q) => q.model)).toEqual([undefined, 'meta-llama/llama-3-3-70b-instruct']);
    expect(r.model).toBe('meta-llama/llama-3-3-70b-instruct');
  });

  it('propagates provider failures to the handler', async () => {
    const llm: LLMProvider = { name: 'fake', model: 'x', chat: async () => { throw new Error('boom'); } };
    await expect(runChat({ messages: [user('hi')], llm, tools: [] })).rejects.toThrow('boom');
  });
});
