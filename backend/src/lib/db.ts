// DynamoDB access: one DocumentClient per container plus key builders for the single table.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { HttpError } from './http';

// Short timeouts: the cache must never make a request much slower than calling the provider.
export const db = DynamoDBDocumentClient.from(
  new DynamoDBClient({ maxAttempts: 2, requestHandler: { connectionTimeout: 500, requestTimeout: 1000 } }),
);

export type Key = { PK: string; SK: string };

export const keys = {
  /** Cached provider response, e.g. CACHE#quote#AAPL. Bump SK when the payload shape changes. */
  cache: (kind: string, id: string): Key => ({ PK: `CACHE#${kind}#${id}`, SK: 'v1' }),
  /**
   * A user's conversation. The key holds the owner, so reading it with the caller's sub is the ownership check.
   * Ids start with the creation time, so SK order is creation order (S2-05 sketched CONV#<createdAt>#<id>).
   */
  conversation: (userId: string, id: string): Key => ({ PK: `USER#${userId}`, SK: `CONV#${id}` }),
  /** Messages of one conversation, SK MSG#<createdAtISO>#<messageId> (chronological). */
  messagesPK: (conversationId: string) => `CONV#${conversationId}`,
  /** Daily usage counters of a user, one item per WIB day. */
  quota: (userId: string, day: string): Key => ({ PK: `USER#${userId}`, SK: `QUOTA#${day}` }),
};

/** Table name, or a 503 when unset: user data never silently falls back to "not stored". */
export function requireTable(table: string | undefined): string {
  if (!table) throw new HttpError(503, 'STORAGE_UNAVAILABLE', 'Storage is not configured.');
  return table;
}
