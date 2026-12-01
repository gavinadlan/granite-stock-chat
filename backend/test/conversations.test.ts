// Conversations against a small in-memory table behind aws-sdk-client-mock: ownership (user A vs B), paging,
// saving turns, deleting, and the 50 KB card limit.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import {
  BatchWriteCommand, DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import type { Candle, ChatCard } from '@stockai/shared';

vi.mock('../src/lib/config', async (original) => {
  const mod = await original<typeof import('../src/lib/config')>();
  return { ...mod, config: { ...mod.config, TABLE_NAME: 'stockai-test' } };
});

import {
  deleteConversation, getConversation, getMessages, listConversations, newConversationId, preview, recentHistory,
  renameConversation, saveTurn, thinCandles, trimCards, MAX_CARDS_BYTES,
} from '../src/services/conversations';

type Item = Record<string, unknown>;
const ddb = mockClient(DynamoDBDocumentClient);
const table = new Map<string, Item>();
const id = (k: Item | undefined) => `${k?.PK}|${k?.SK}`;
const conditionFailed = () => Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' });

beforeEach(() => {
  table.clear();
  ddb.reset();
  ddb.on(GetCommand).callsFake(({ Key }) => ({ Item: table.get(id(Key)) }));
  ddb.on(PutCommand).callsFake(({ Item, ConditionExpression }) => {
    if (ConditionExpression === 'attribute_not_exists(PK)' && table.has(id(Item))) throw conditionFailed();
    table.set(id(Item), Item);
    return {};
  });
  ddb.on(UpdateCommand).callsFake(({ Key, UpdateExpression, ExpressionAttributeValues, ConditionExpression }) => {
    const current = table.get(id(Key));
    if (ConditionExpression === 'attribute_exists(PK)' && !current) throw conditionFailed();
    const next: Item = { ...(current ?? Key) };
    for (const [, attr, value] of String(UpdateExpression).matchAll(/(\w+) = (:\w+)/g)) next[attr] = ExpressionAttributeValues?.[value];
    table.set(id(Key), next);
    return { Attributes: next };
  });
  ddb.on(QueryCommand).callsFake(({ ExpressionAttributeValues: v, ScanIndexForward, Limit, ExclusiveStartKey }) => {
    const prefix = String(v?.[':conv'] ?? v?.[':msg'] ?? '');
    let items = [...table.values()]
      .filter((i) => i.PK === v?.[':pk'] && String(i.SK).startsWith(prefix))
      .sort((a, b) => String(a.SK).localeCompare(String(b.SK)));
    if (ScanIndexForward === false) items.reverse();
    if (ExclusiveStartKey) items = items.slice(items.findIndex((i) => id(i) === id(ExclusiveStartKey)) + 1);
    const page = Limit ? items.slice(0, Limit) : items;
    const more = Limit !== undefined && items.length > Limit;
    return { Items: page, LastEvaluatedKey: more ? { PK: page[page.length - 1].PK, SK: page[page.length - 1].SK } : undefined };
  });
  ddb.on(DeleteCommand).callsFake(({ Key }) => {
    table.delete(id(Key));
    return {};
  });
  ddb.on(BatchWriteCommand).callsFake(({ RequestItems }) => {
    for (const request of RequestItems?.['stockai-test'] ?? []) table.delete(id(request.DeleteRequest?.Key));
    return { UnprocessedItems: {} };
  });
});

const usage = { inputTokens: 1, outputTokens: 1 };
const quoteCard = (symbol: string): ChatCard => ({
  type: 'quote',
  data: {
    symbol, name: null, price: 1, change: null, changePercent: null, previousClose: null, open: null, high: null, low: null, volume: null,
    marketCap: null, currency: 'IDR', exchange: null, source: 'Yahoo Finance', asOf: 'now', lastUpdated: 'now',
  },
});

async function turn(userId: string, conversation: { id: string } | { title: string }, question: string, answer: string, at: number, cards: ChatCard[] = []) {
  return saveTurn({
    userId,
    conversation,
    question: { text: question, at: new Date(at) },
    answer: { text: answer, cards, model: 'ibm/granite-4-h-small', usage, at: new Date(at + 1500) },
  });
}

describe('conversation ownership (user A vs user B)', () => {
  it('user B can neither read, list, rename nor delete user A\'s conversation', async () => {
    const conv = await turn('user-a', { title: 'Saham bank' }, 'harga BBCA?', 'BBCA di Rp9.875.', Date.UTC(2026, 11, 2, 3));

    await expect(getConversation('user-b', conv.id)).rejects.toMatchObject({ status: 404, message: 'Conversation not found' });
    await expect(getMessages('user-b', conv.id)).rejects.toMatchObject({ status: 404 });
    await expect(renameConversation('user-b', conv.id, 'mine now')).rejects.toMatchObject({ status: 404 });
    await expect(deleteConversation('user-b', conv.id)).rejects.toMatchObject({ status: 404 });
    await expect(turn('user-b', { id: conv.id }, 'inject', 'x', Date.now())).rejects.toMatchObject({ status: 404 });
    expect((await listConversations('user-b')).conversations).toEqual([]);

    // A's data is untouched: same title, both messages, nothing written by B.
    expect((await getConversation('user-a', conv.id)).title).toBe('Saham bank');
    expect((await getMessages('user-a', conv.id)).messages.map((m) => m.text)).toEqual(['harga BBCA?', 'BBCA di Rp9.875.']);
    expect([...table.keys()].filter((k) => k.startsWith('USER#user-b'))).toEqual([]);
  });

  it("rejects a cursor taken from another user's listing", async () => {
    for (let i = 0; i < 21; i++) await turn('user-a', { title: `t${i}` }, 'q', 'a', Date.UTC(2026, 11, 1) + i * 60_000);
    const page = await listConversations('user-a');
    expect(page.nextCursor).toBeTruthy();
    await expect(listConversations('user-b', page.nextCursor ?? undefined)).rejects.toMatchObject({ status: 400, message: 'cursor: invalid' });
    await expect(listConversations('user-a', 'bm90LWpzb24')).rejects.toMatchObject({ status: 400 });
  });
});

describe('saving and reading', () => {
  it('lists newest first, 20 per page, with a cursor to the older ones', async () => {
    for (let i = 0; i < 21; i++) await turn('user-a', { title: `t${i}` }, 'q', 'a', Date.UTC(2026, 11, 1) + i * 60_000);
    const first = await listConversations('user-a');
    expect(first.conversations).toHaveLength(20);
    expect(first.conversations[0].title).toBe('t20');
    const second = await listConversations('user-a', first.nextCursor ?? undefined);
    expect(second.conversations.map((c) => c.title)).toEqual(['t0']);
    expect(second.nextCursor).toBeNull();
  });

  it('appends turns in order, updates the preview and keeps the history text-only', async () => {
    const t0 = Date.UTC(2026, 11, 2, 3);
    const conv = await turn('user-a', { title: 'Saham bank' }, 'harga BBCA?', '**BBCA** di Rp9.875.', t0, [quoteCard('BBCA.JK')]);
    expect(conv.id).toMatch(/^20261202030000000-[0-9a-f]{8}$/);
    const updated = await turn('user-a', { id: conv.id }, 'kalau TLKM gimana?', 'TLKM di Rp2.730.', t0 + 60_000, [quoteCard('TLKM.JK')]);
    expect(updated).toMatchObject({ id: conv.id, title: 'Saham bank', lastMessagePreview: 'TLKM di Rp2.730.' });

    const { messages } = await getMessages('user-a', conv.id);
    expect(messages.map((m) => [m.role, m.text])).toEqual([
      ['user', 'harga BBCA?'], ['assistant', '**BBCA** di Rp9.875.'], ['user', 'kalau TLKM gimana?'], ['assistant', 'TLKM di Rp2.730.'],
    ]);
    expect(messages[1]).toMatchObject({ model: 'ibm/granite-4-h-small', cards: [quoteCard('BBCA.JK')] });

    expect(await recentHistory(conv.id, 3)).toEqual([
      { role: 'assistant', content: '**BBCA** di Rp9.875.' },
      { role: 'user', content: 'kalau TLKM gimana?' },
      { role: 'assistant', content: 'TLKM di Rp2.730.' },
    ]);
  });

  it('an answer in the same millisecond as the question still sorts after it', async () => {
    const at = Date.UTC(2026, 11, 2, 3);
    const conv = await saveTurn({
      userId: 'user-a', conversation: { title: 't' },
      question: { text: 'q', at: new Date(at) },
      answer: { text: 'a', cards: [], model: 'm', usage, at: new Date(at) },
    });
    expect((await getMessages('user-a', conv.id)).messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('renames and deletes (messages first, then the conversation)', async () => {
    const conv = await turn('user-a', { title: 'old' }, 'q', 'a', Date.UTC(2026, 11, 2));
    expect((await renameConversation('user-a', conv.id, 'Bank stocks')).title).toBe('Bank stocks');
    await deleteConversation('user-a', conv.id);
    expect(table.size).toBe(0);
    await expect(getConversation('user-a', conv.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe('saved cards are limited to 50 KB', () => {
  const candles = (n: number): Candle[] =>
    Array.from({ length: n }, (_, i) => ({ t: 1_700_000_000 + i * 86_400, o: 100 + i, h: 101 + i + (i === 77 ? 500 : 0), l: 99 + i - (i === 133 ? 90 : 0), c: 100 + i, v: 1_000_000 + i }));
  const historyCard = (symbol: string, n: number): ChatCard => ({
    type: 'history',
    data: { data: { symbol, currency: 'IDR', exchangeTimezone: 'Asia/Jakarta', range: '1y', interval: '1d', candles: candles(n) }, meta: { source: 'Yahoo Finance', asOf: 'now' } },
  });

  it('thinCandles keeps first, last, highest high and lowest low', () => {
    const all = candles(250);
    const kept = thinCandles(all, 60);
    expect(kept.length).toBeLessThanOrEqual(60);
    expect(kept[0]).toBe(all[0]);
    expect(kept[kept.length - 1]).toBe(all[249]);
    expect(Math.max(...kept.map((c) => c.h))).toBe(Math.max(...all.map((c) => c.h)));
    expect(Math.min(...kept.map((c) => c.l))).toBe(Math.min(...all.map((c) => c.l)));
    expect(kept.map((c) => c.t)).toEqual([...kept.map((c) => c.t)].sort((a, b) => a - b));
    expect(thinCandles(all.slice(0, 10), 60)).toHaveLength(10);
  });

  it('small card sets are saved unchanged', () => {
    const cards = [quoteCard('BBCA.JK'), historyCard('BBCA.JK', 30)];
    expect(trimCards(cards)).toEqual({ cards, omitted: 0 });
  });

  it('large history cards are thinned (with a warning) before anything is dropped', () => {
    const cards = [historyCard('BBCA.JK', 250), historyCard('BBRI.JK', 250), historyCard('TLKM.JK', 250), historyCard('ASII.JK', 250)];
    expect(Buffer.byteLength(JSON.stringify(cards))).toBeGreaterThan(MAX_CARDS_BYTES);
    const { cards: out, omitted } = trimCards(cards);
    expect(omitted).toBe(0);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(MAX_CARDS_BYTES);
    const first = out[0];
    expect(first.type === 'history' && first.data.data.candles.length).toBeLessThanOrEqual(60);
    expect(first.type === 'history' && first.data.meta.warnings).toEqual(['Saved copy keeps 60 of 250 candles']);
  });

  it('drops the largest cards when thinning is not enough, and the saved message says how many', async () => {
    const news: ChatCard = {
      type: 'news',
      data: { news: Array.from({ length: 200 }, (_, i) => ({ id: `${i}`, title: 'x'.repeat(200), description: 'd'.repeat(200), url: 'https://e.x', publishedAt: 'now', source: 's' })), source: 'NewsAPI', asOf: 'now', symbol: 'BBCA.JK' },
    };
    const { cards, omitted } = trimCards([quoteCard('BBCA.JK'), news]);
    expect(omitted).toBe(1);
    expect(cards).toEqual([quoteCard('BBCA.JK')]);

    const conv = await turn('user-a', { title: 't' }, 'q', 'a', Date.UTC(2026, 11, 2), [quoteCard('BBCA.JK'), news]);
    expect((await getMessages('user-a', conv.id)).messages[1]).toMatchObject({ cards: [quoteCard('BBCA.JK')], cardsOmitted: 1 });
  });
});

describe('helpers', () => {
  it('conversation ids sort by creation time', () => {
    const a = newConversationId(new Date(Date.UTC(2026, 11, 2, 3, 0, 0, 5)));
    const b = newConversationId(new Date(Date.UTC(2026, 11, 2, 3, 0, 0, 6)));
    expect(a).toMatch(/^20261202030000005-[0-9a-f]{8}$/);
    expect([b, a].sort()).toEqual([a, b]);
  });
  it('preview strips markdown and shortens', () => {
    expect(preview('**BBCA** naik\n\n- RSI `56`')).toBe('BBCA naik - RSI 56');
    expect(preview('x'.repeat(300))).toHaveLength(120);
  });
});
