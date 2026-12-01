import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound } from '../src/lib/http';

const services = vi.hoisted(() => ({ quote: vi.fn(), technicals: vi.fn(), history: vi.fn(), news: vi.fn() }));
vi.mock('../src/services/quote', () => ({ quote: services.quote }));
vi.mock('../src/services/technicals', () => ({ technicals: services.technicals }));
vi.mock('../src/services/history', () => ({ history: services.history }));
vi.mock('../src/services/news', () => ({ news: services.news }));

import { findSymbols, normalizeSymbol } from '../src/ai/symbols';
import { executeToolCall, summarizeHistory, toolSpecs, TOOLS } from '../src/ai/tools';

const quoteOf = (symbol: string, price = 100) => ({
  symbol, name: null, price, change: 1, changePercent: 1, previousClose: 99, open: 99, high: 101, low: 98, volume: 10,
  marketCap: null, currency: symbol.endsWith('.JK') ? 'IDR' : 'USD', exchange: null,
  source: 'Yahoo Finance', asOf: '2026-11-27T21:00:00.000Z', lastUpdated: '2026-11-27T21:00:00.000Z',
});

beforeEach(() => {
  Object.values(services).forEach((s) => s.mockReset());
  services.quote.mockImplementation(async (s: string) => quoteOf(s));
});

describe('normalizeSymbol', () => {
  it.each([
    ['bbca', 'BBCA.JK'], ['BBCA', 'BBCA.JK'], ['BBCA.JK', 'BBCA.JK'], ['BCA', 'BBCA.JK'], ['Bank BCA', 'BBCA.JK'],
    ['Telkom', 'TLKM.JK'], ['saham telkom', 'TLKM.JK'], ['apple', 'AAPL'], ['Apple Inc.', 'AAPL'], ['aapl', 'AAPL'],
    ['IHSG', '^JKSE'], ['intc', 'INTC'], ['brk-b', 'BRK-B'],
  ])('%s -> %s', (input, expected) => expect(normalizeSymbol(input)).toBe(expected));
});

describe('findSymbols', () => {
  it.each([
    ['harga BBCA', ['BBCA.JK']],
    ['harga bbca sekarang', ['BBCA.JK']],
    ['kalau TLKM gimana?', ['TLKM.JK']],
    ["What is NVDA's RSI?", ['NVDA']],
    ['bandingkan BCA dan BBRI', ['BBCA.JK', 'BBRI.JK']],
    ['saham Telkom naik?', ['TLKM.JK']],
    ['how is apple doing', ['AAPL']],
    ['harga BBCA.JK dan BRK-B', ['BBCA.JK', 'BRK-B']],
  ])('%s -> %j', (text, expected) => expect(findSymbols(text).sort()).toEqual([...expected].sort()));

  it.each(['halo', 'apa itu RSI dan MACD?', 'I want to learn about IPO and ETF', 'terima kasih ya', 'What can you do?'])('%s -> none', (text) =>
    expect(findSymbols(text)).toEqual([]));
});

describe('tool registry', () => {
  it('offers the five tools, no get_projection, each with a JSON schema', () => {
    expect(toolSpecs().map((t) => t.name)).toEqual(['get_quote', 'get_technicals', 'get_history', 'get_news', 'compare_symbols']);
    for (const t of TOOLS) expect(t.spec.parameters).toMatchObject({ type: 'object' });
  });

  it('normalises the symbol and returns the service response as the card', async () => {
    const r = await executeToolCall({ name: 'get_quote', arguments: { symbol: 'bca' } });
    expect(services.quote).toHaveBeenCalledWith('BBCA.JK');
    expect(r).toMatchObject({ ok: true, cards: [{ type: 'quote', data: quoteOf('BBCA.JK') }], result: { symbol: 'BBCA.JK', price: 100 } });
  });

  it('adds numbers formatted in the answer language', async () => {
    services.quote.mockResolvedValueOnce({ ...quoteOf('BBCA.JK', 9875), change: 25, changePercent: 0.25, volume: 143_200_000 });
    const id = await executeToolCall({ name: 'get_quote', arguments: { symbol: 'BBCA' } }, undefined, undefined, { language: 'id' });
    expect(id.ok && (id.result as { formatted: Record<string, string> }).formatted).toMatchObject({
      price: 'Rp9.875', change: '+Rp25', changePercent: '+0,25%',
    });
    const en = await executeToolCall({ name: 'get_quote', arguments: { symbol: 'AAPL' } }, undefined, undefined, { language: 'en' });
    expect(en.ok && (en.result as { formatted: Record<string, string> }).formatted).toMatchObject({ price: '$100.00', changePercent: '+1.00%' });
  });

  it('rejects invalid arguments without calling the service', async () => {
    for (const args of [{}, { symbol: 'AAPL;DROP' }, { symbol: 42 }]) {
      const r = await executeToolCall({ name: 'get_quote', arguments: args });
      expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
    }
    expect(await executeToolCall({ name: 'get_news', arguments: {} })).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
    expect(services.quote).not.toHaveBeenCalled();
  });

  it('reports unknown tools, service errors and timeouts as error results', async () => {
    expect(await executeToolCall({ name: 'get_projection', arguments: { symbol: 'AAPL' } })).toMatchObject({ ok: false, error: { code: 'UNKNOWN_TOOL' } });

    services.quote.mockRejectedValueOnce(notFound('Symbol XYZ not found'));
    expect(await executeToolCall({ name: 'get_quote', arguments: { symbol: 'XYZ' } })).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'Symbol XYZ not found' } });

    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    services.quote.mockRejectedValueOnce(new Error('socket hang up at 10.0.0.1'));
    const failed = await executeToolCall({ name: 'get_quote', arguments: { symbol: 'AAPL' } });
    expect(failed).toMatchObject({ ok: false, error: { code: 'TOOL_FAILED' } });
    expect(JSON.stringify(failed)).not.toContain('10.0.0.1');

    services.quote.mockReturnValueOnce(new Promise(() => {}));
    expect(await executeToolCall({ name: 'get_quote', arguments: { symbol: 'AAPL' } }, undefined, 20)).toMatchObject({ ok: false, error: { code: 'TIMEOUT' } });
  });

  it('get_history picks the bar size per range and summarises instead of sending candles to the model', async () => {
    const candles = [
      { t: 1_700_000_000, o: 10, h: 12, l: 9, c: 10, v: 1 },
      { t: 1_700_086_400, o: 10, h: 15, l: 10, c: 14, v: 1 },
      { t: 1_700_172_800, o: 14, h: 14, l: 8, c: 12, v: 1 },
    ];
    services.history.mockResolvedValue({
      data: { symbol: 'AAPL', currency: 'USD', exchangeTimezone: null, range: '1y', interval: '1d', candles },
      meta: { source: 'Yahoo Finance', asOf: '2026-11-27T21:00:00.000Z', warnings: [] },
    });
    const r = await executeToolCall({ name: 'get_history', arguments: { symbol: 'AAPL', range: '1y' } });
    expect(services.history).toHaveBeenCalledWith({ symbol: 'AAPL', range: '1y', interval: '1d' });
    expect(r.ok && r.result).toMatchObject({
      bars: 3, changePercent: 20, high: { date: '2023-11-15', price: 15 }, low: { date: '2023-11-16', price: 8 }, avgVolume: 1,
      formatted: { firstClose: '$10.00', lastClose: '$12.00', changePercent: '+20.00%', high: '$15.00', low: '$8.00' },
    });
    expect(JSON.stringify(r.ok && r.result)).not.toContain('"candles"');
    expect(r.ok && r.cards[0].type).toBe('history');
  });

  it('compare_symbols returns one card per quote and reports the symbol that failed', async () => {
    services.quote.mockImplementation(async (s: string) => {
      if (s === 'XXXX') throw notFound('Symbol XXXX not found');
      return quoteOf(s);
    });
    const r = await executeToolCall({ name: 'compare_symbols', arguments: { symbols: ['BBCA', 'bbri', 'XXXX'] } });
    expect(r.ok && r.cards.map((c) => c.type === 'quote' && c.data.symbol)).toEqual(['BBCA.JK', 'BBRI.JK']);
    expect(r.ok && r.result).toMatchObject({ quotes: [{ symbol: 'BBCA.JK' }, { symbol: 'BBRI.JK' }, { symbol: 'XXXX', error: 'Symbol XXXX not found' }] });
  });

  it('get_news sends only titles to the model and no card when there are no articles', async () => {
    const article = (i: number) => ({ id: `${i}`, title: `Title ${i}`, description: 'long text', url: 'https://x', publishedAt: '2026-11-27T00:00:00Z', source: 'S' });
    services.news.mockResolvedValueOnce({ news: Array.from({ length: 8 }, (_, i) => article(i)), source: 'NewsAPI', asOf: 'now' });
    const r = await executeToolCall({ name: 'get_news', arguments: { symbol: 'TLKM' } });
    expect(services.news).toHaveBeenCalledWith({ symbol: 'TLKM.JK' });
    expect(r.ok && (r.result as { articles: unknown[] }).articles).toHaveLength(5);
    expect(JSON.stringify(r.ok && r.result)).not.toContain('long text');

    services.news.mockResolvedValueOnce({ news: [], source: 'NewsAPI', asOf: 'now' });
    expect(await executeToolCall({ name: 'get_news', arguments: { query: 'nickel prices' } })).toMatchObject({ ok: true, cards: [] });
  });
});

describe('summarizeHistory', () => {
  it('handles an empty series', () => expect(summarizeHistory([])).toEqual({ bars: 0 }));
});
