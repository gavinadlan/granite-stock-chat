import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

vi.mock('../src/lib/config', async (original) => {
  const mod = await original<typeof import('../src/lib/config')>();
  return { ...mod, config: { ...mod.config, TABLE_NAME: 'stockai-test', FREE_CHAT_DAILY: 3 } };
});

import { chatUsage, consumeChat, quotaDay, refundChat } from '../src/services/quota';

const ddb = mockClient(DynamoDBDocumentClient);
const counters = new Map<string, number>();
const key = (k: Record<string, unknown> | undefined) => `${k?.PK}|${k?.SK}`;

beforeEach(() => {
  counters.clear();
  ddb.reset();
  // Honours the condition like DynamoDB: the count never passes :limit, and never drops below 0.
  ddb.on(UpdateCommand).callsFake(({ Key, ExpressionAttributeValues: v }) => {
    const count = counters.get(key(Key));
    if (v?.[':limit'] !== undefined) {
      if (count !== undefined && count >= Number(v[':limit'])) throw Object.assign(new Error('failed'), { name: 'ConditionalCheckFailedException' });
      counters.set(key(Key), (count ?? 0) + 1);
      return { Attributes: { chatCount: (count ?? 0) + 1 } };
    }
    if (!count) throw Object.assign(new Error('failed'), { name: 'ConditionalCheckFailedException' });
    counters.set(key(Key), count - 1);
    return {};
  });
  ddb.on(GetCommand).callsFake(({ Key }) => ({ Item: counters.has(key(Key)) ? { chatCount: counters.get(key(Key)) } : undefined }));
});

const at = (iso: string) => new Date(iso);

describe('quotaDay (00:00 WIB)', () => {
  it('uses the WIB calendar day and the next WIB midnight', () => {
    expect(quotaDay(at('2026-12-02T16:59:59.999Z'))).toEqual({ day: '2026-12-02', resetAt: '2026-12-02T17:00:00.000Z' });
    expect(quotaDay(at('2026-12-02T17:00:00.000Z'))).toEqual({ day: '2026-12-03', resetAt: '2026-12-03T17:00:00.000Z' });
    expect(quotaDay(at('2026-12-31T20:00:00.000Z'))).toEqual({ day: '2027-01-01', resetAt: '2027-01-01T17:00:00.000Z' });
  });
});

describe('consumeChat (limit 3)', () => {
  const now = at('2026-12-02T03:00:00Z');

  it('limit-1 and limit pass, limit+1 is an honest 429 with resetAt', async () => {
    expect(await consumeChat('user-a', now)).toMatchObject({ used: 1, limit: 3 });
    expect(await consumeChat('user-a', now)).toMatchObject({ used: 2 }); // limit - 1
    expect(await consumeChat('user-a', now)).toMatchObject({ used: 3, resetAt: '2026-12-02T17:00:00.000Z' }); // limit
    await expect(consumeChat('user-a', now)).rejects.toMatchObject({ // limit + 1
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message: 'You have used all 3 chat messages for today. The limit resets at 00:00 WIB.',
      details: { resetAt: '2026-12-02T17:00:00.000Z' },
    });
    expect(counters.get('USER#user-a|QUOTA#2026-12-02')).toBe(3);
  });

  it('writes one atomic conditional update on USER#<sub> / QUOTA#<day> with a TTL', async () => {
    await consumeChat('user-a', now);
    const input = ddb.commandCalls(UpdateCommand)[0].args[0].input;
    expect(input).toMatchObject({
      Key: { PK: 'USER#user-a', SK: 'QUOTA#2026-12-02' },
      UpdateExpression: 'ADD #count :one SET #ttl = :ttl',
      ConditionExpression: 'attribute_not_exists(#count) OR #count < :limit',
    });
    expect(input.ExpressionAttributeValues?.[':ttl']).toBe(Date.parse('2026-12-02T17:00:00Z') / 1000 + 3 * 86400);
  });

  it('counts per user and per day', async () => {
    for (let i = 0; i < 3; i++) await consumeChat('user-a', now);
    expect(await consumeChat('user-b', now)).toMatchObject({ used: 1 });
    expect(await consumeChat('user-a', at('2026-12-02T17:00:01Z'))).toMatchObject({ used: 1 });
  });

  it('refund gives one message back, never below zero, and usage reads without counting', async () => {
    for (let i = 0; i < 3; i++) await consumeChat('user-a', now);
    await refundChat('user-a', '2026-12-02');
    expect(await chatUsage('user-a', now)).toEqual({ used: 2, limit: 3, resetAt: '2026-12-02T17:00:00.000Z' });
    expect(await consumeChat('user-a', now)).toMatchObject({ used: 3 });

    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    await refundChat('user-z', '2026-12-02'); // nothing to refund: logged, not thrown
    expect(await chatUsage('user-z', now)).toMatchObject({ used: 0 });
  });
});
