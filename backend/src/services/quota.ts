// Daily chat quota per user (S2-09). One counter item per user per WIB day, incremented atomically with a
// condition, so parallel requests can never go past the limit. Days run 00:00-24:00 WIB (UTC+7, no DST),
// the time the app shows everywhere else.
import type { QuotaStatus } from '@stockai/shared';
import { GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { config } from '../lib/config';
import { db, keys, requireTable } from '../lib/db';
import { HttpError, log } from '../lib/http';

const WIB_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
/** Counters disappear (DynamoDB TTL) a few days after their day ends. */
const KEEP_DAYS = 3;

/** WIB calendar day of `now` ("2026-12-02") and when the next one starts (ISO, UTC). */
export function quotaDay(now: Date): { day: string; resetAt: string } {
  const wib = new Date(now.getTime() + WIB_OFFSET_MS);
  const day = wib.toISOString().slice(0, 10);
  const nextMidnightWib = Date.parse(`${day}T00:00:00Z`) + DAY_MS - WIB_OFFSET_MS;
  return { day, resetAt: new Date(nextMidnightWib).toISOString() };
}

const quotaExceeded = (limit: number, resetAt: string) =>
  new HttpError(
    429,
    'QUOTA_EXCEEDED',
    `You have used all ${limit} chat messages for today. The limit resets at 00:00 WIB.`,
    { resetAt },
  );

/**
 * Count one chat message for `userId`, or throw 429 QUOTA_EXCEEDED (with resetAt) when the day's limit is used up.
 * Returns the status after counting this message.
 */
export async function consumeChat(userId: string, now = new Date()): Promise<QuotaStatus & { day: string }> {
  const table = requireTable(config.TABLE_NAME);
  const limit = config.FREE_CHAT_DAILY;
  const { day, resetAt } = quotaDay(now);
  try {
    const { Attributes } = await db.send(
      new UpdateCommand({
        TableName: table,
        Key: keys.quota(userId, day),
        UpdateExpression: 'ADD #count :one SET #ttl = :ttl',
        ConditionExpression: 'attribute_not_exists(#count) OR #count < :limit',
        ExpressionAttributeNames: { '#count': 'chatCount', '#ttl': 'ttl' },
        ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':ttl': Math.ceil(Date.parse(resetAt) / 1000) + KEEP_DAYS * 86400 },
        ReturnValues: 'UPDATED_NEW',
      }),
    );
    return { used: Number(Attributes?.chatCount ?? 1), limit, resetAt, day };
  } catch (err) {
    if (err instanceof Error && err.name === 'ConditionalCheckFailedException') throw quotaExceeded(limit, resetAt);
    throw err;
  }
}

/**
 * Give back a message that produced no answer (AI busy, timeout, provider down), so retries during an outage do
 * not use up the day. Best effort: a failure is logged, never shown.
 */
export async function refundChat(userId: string, day: string): Promise<void> {
  try {
    await db.send(
      new UpdateCommand({
        TableName: requireTable(config.TABLE_NAME),
        Key: keys.quota(userId, day),
        UpdateExpression: 'ADD #count :minusOne',
        ConditionExpression: '#count > :zero',
        ExpressionAttributeNames: { '#count': 'chatCount' },
        ExpressionAttributeValues: { ':minusOne': -1, ':zero': 0 },
      }),
    );
  } catch (err) {
    log('error', 'quota refund failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

/** Today's usage without counting anything (GET /v1/me/usage). */
export async function chatUsage(userId: string, now = new Date()): Promise<QuotaStatus> {
  const { day, resetAt } = quotaDay(now);
  const { Item } = await db.send(new GetCommand({ TableName: requireTable(config.TABLE_NAME), Key: keys.quota(userId, day) }));
  return { used: Number(Item?.chatCount ?? 0), limit: config.FREE_CHAT_DAILY, resetAt };
}
