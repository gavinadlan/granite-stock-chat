// Saved conversations (S2-05) in the single table:
//   conversation  PK USER#<sub>   SK CONV#<id>                 title, createdAt, updatedAt, lastMessagePreview
//   message       PK CONV#<id>    SK MSG#<createdAt>#<msgId>   role, text, cards (JSON, <= 50 KB), model, usage
// Every read or write of a conversation first reads USER#<caller>/CONV#<id>: another user's id is simply "not found".
import { randomBytes, randomUUID } from 'node:crypto';
import {
  CHAT_MAX_CHARS,
  type Candle,
  type ChatCard,
  type ChatMessageInput,
  type ConversationListResponse,
  type ConversationSummary,
  type MessagesResponse,
  type StoredMessage,
} from '@stockai/shared';
import { BatchWriteCommand, DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { config } from '../lib/config';
import { db, keys, requireTable } from '../lib/db';
import { badRequest, log, notFound } from '../lib/http';

export const MAX_CARDS_BYTES = 50 * 1024;
/** Candles kept per history card when a saved message must shrink. */
export const THIN_CANDLES_TO = 60;
const PAGE_CONVERSATIONS = 20;
const PAGE_MESSAGES = 50;
const PREVIEW_CHARS = 120;

const conversationNotFound = () => notFound('Conversation not found');
const isConditionFailure = (err: unknown) => err instanceof Error && err.name === 'ConditionalCheckFailedException';
const table = () => requireTable(config.TABLE_NAME);

/** "20261202101530123-1a2b3c4d": UTC creation time to the ms, then 8 random hex chars. Sorts by creation. */
export function newConversationId(now: Date): string {
  return `${now.toISOString().replace(/\D/g, '').slice(0, 17)}-${randomBytes(4).toString('hex')}`;
}

// ---- cards: at most 50 KB per saved message (pure) ------------------------------------------------

/**
 * Keep at most `max` real candles: the first, the last, the highest high, the lowest low and evenly spaced ones
 * in between. Change, high and low shown by the history card stay exact; only the line gets coarser.
 */
export function thinCandles(candles: Candle[], max: number): Candle[] {
  if (candles.length <= max) return candles;
  const index = (pick: (a: Candle, b: Candle) => boolean) => candles.reduce((best, c, i) => (pick(c, candles[best]) ? i : best), 0);
  const keep = new Set([0, candles.length - 1, index((a, b) => a.h > b.h), index((a, b) => a.l < b.l)]);
  const step = (candles.length - 1) / (max - 1);
  for (let i = 0; i < max && keep.size < max; i++) keep.add(Math.round(i * step));
  return [...keep].sort((a, b) => a - b).map((i) => candles[i]);
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Cards as saved: unchanged when small; otherwise history cards are thinned, then the largest cards dropped. */
export function trimCards(cards: ChatCard[], maxBytes = MAX_CARDS_BYTES): { cards: ChatCard[]; omitted: number } {
  if (bytes(cards) <= maxBytes) return { cards, omitted: 0 };
  const out: ChatCard[] = cards.map((card) => {
    if (card.type !== 'history' || card.data.data.candles.length <= THIN_CANDLES_TO) return card;
    const { candles } = card.data.data;
    const kept = thinCandles(candles, THIN_CANDLES_TO);
    const warning = `Saved copy keeps ${kept.length} of ${candles.length} candles`;
    return {
      type: 'history',
      data: { data: { ...card.data.data, candles: kept }, meta: { ...card.data.meta, warnings: [...(card.data.meta.warnings ?? []), warning] } },
    };
  });
  while (out.length && bytes(out) > maxBytes) {
    const largest = out.reduce((best, c, i) => (bytes(c) > bytes(out[best]) ? i : best), 0);
    out.splice(largest, 1);
  }
  return { cards: out, omitted: cards.length - out.length };
}

/** Plain text preview for the conversation list (markdown marks removed). */
export function preview(text: string): string {
  const plain = text.replace(/[*_`#>|]+/g, '').replace(/\s+/g, ' ').trim();
  return plain.length > PREVIEW_CHARS ? `${plain.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : plain;
}

// ---- cursors: opaque to clients, checked against the caller's partition --------------------------

const encodeCursor = (key: Record<string, unknown> | undefined) =>
  key ? Buffer.from(JSON.stringify(key)).toString('base64url') : null;

function decodeCursor(cursor: string | undefined, pk: string, skPrefix: string): Record<string, string> | undefined {
  if (!cursor) return undefined;
  try {
    const key = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
    // A cursor from another user's (or another conversation's) listing is rejected, not followed.
    if (key.PK === pk && typeof key.SK === 'string' && key.SK.startsWith(skPrefix) && Object.keys(key).length === 2) {
      return { PK: key.PK, SK: key.SK };
    }
  } catch {
    // fall through
  }
  throw badRequest('cursor: invalid');
}

// ---- reads --------------------------------------------------------------------------------------------

function toSummary(item: Record<string, unknown>): ConversationSummary {
  return {
    id: String(item.id),
    title: String(item.title ?? ''),
    createdAt: String(item.createdAt),
    updatedAt: String(item.updatedAt),
    lastMessagePreview: String(item.lastMessagePreview ?? ''),
  };
}

/** The caller's conversation, or 404 (also for an id that belongs to someone else). */
export async function getConversation(userId: string, id: string): Promise<ConversationSummary> {
  const { Item } = await db.send(new GetCommand({ TableName: table(), Key: keys.conversation(userId, id), ConsistentRead: true }));
  if (!Item) throw conversationNotFound();
  return toSummary(Item);
}

export async function listConversations(userId: string, cursor?: string): Promise<ConversationListResponse> {
  const pk = keys.conversation(userId, '').PK;
  const res = await db.send(
    new QueryCommand({
      TableName: table(),
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :conv)',
      ExpressionAttributeValues: { ':pk': pk, ':conv': 'CONV#' },
      ScanIndexForward: false,
      Limit: PAGE_CONVERSATIONS,
      ExclusiveStartKey: decodeCursor(cursor, pk, 'CONV#'),
    }),
  );
  return { conversations: (res.Items ?? []).map(toSummary), nextCursor: encodeCursor(res.LastEvaluatedKey) };
}

function toMessage(item: Record<string, unknown>): StoredMessage {
  const message: StoredMessage = {
    id: String(item.id),
    role: item.role === 'user' ? 'user' : 'assistant',
    text: String(item.text ?? ''),
    createdAt: String(item.createdAt),
  };
  if (typeof item.cards === 'string') message.cards = JSON.parse(item.cards) as ChatCard[];
  if (typeof item.cardsOmitted === 'number' && item.cardsOmitted > 0) message.cardsOmitted = item.cardsOmitted;
  if (typeof item.model === 'string') message.model = item.model;
  return message;
}

async function queryMessages(conversationId: string, limit: number, cursor?: string) {
  const pk = keys.messagesPK(conversationId);
  return db.send(
    new QueryCommand({
      TableName: table(),
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :msg)',
      ExpressionAttributeValues: { ':pk': pk, ':msg': 'MSG#' },
      ScanIndexForward: false, // newest first; callers reverse
      Limit: limit,
      ExclusiveStartKey: decodeCursor(cursor, pk, 'MSG#'),
    }),
  );
}

/** Latest messages of the caller's conversation, oldest first; `nextCursor` pages to older ones. */
export async function getMessages(userId: string, id: string, cursor?: string): Promise<MessagesResponse> {
  const conversation = await getConversation(userId, id);
  const res = await queryMessages(id, PAGE_MESSAGES, cursor);
  return {
    conversation,
    messages: (res.Items ?? []).map(toMessage).reverse(),
    nextCursor: encodeCursor(res.LastEvaluatedKey),
  };
}

/**
 * The last `count` messages as model input (text only: cards and tool data of earlier turns are never resent).
 * Call after getConversation, which checks ownership.
 */
export async function recentHistory(conversationId: string, count: number): Promise<ChatMessageInput[]> {
  const res = await queryMessages(conversationId, count);
  return (res.Items ?? [])
    .map(toMessage)
    .reverse()
    .map((m) => ({ role: m.role, content: m.text.slice(0, CHAT_MAX_CHARS) }))
    .filter((m) => m.content.trim());
}

// ---- writes -------------------------------------------------------------------------------------------

export interface TurnToSave {
  userId: string;
  /** Existing conversation (ownership already checked) or a new one with its title. */
  conversation: { id: string } | { title: string };
  question: { text: string; at: Date };
  answer: { text: string; cards: ChatCard[]; model: string; usage: { inputTokens: number; outputTokens: number }; at: Date };
}

/** Save one question and its answer; creates the conversation when new. Returns the conversation. */
export async function saveTurn(turn: TurnToSave): Promise<ConversationSummary> {
  const TableName = table();
  const { userId, question, answer } = turn;
  // Same-millisecond answers (cached data, fast models) must still sort after the question.
  const answerAt = new Date(Math.max(answer.at.getTime(), question.at.getTime() + 1)).toISOString();
  const lastMessagePreview = preview(answer.text);

  let summary: ConversationSummary;
  if ('id' in turn.conversation) {
    try {
      const { Attributes } = await db.send(
        new UpdateCommand({
          TableName,
          Key: keys.conversation(userId, turn.conversation.id),
          UpdateExpression: 'SET updatedAt = :at, lastMessagePreview = :preview',
          ConditionExpression: 'attribute_exists(PK)', // deleted meanwhile: do not write orphan messages
          ExpressionAttributeValues: { ':at': answerAt, ':preview': lastMessagePreview },
          ReturnValues: 'ALL_NEW',
        }),
      );
      summary = toSummary(Attributes ?? {});
    } catch (err) {
      if (isConditionFailure(err)) throw conversationNotFound();
      throw err;
    }
  } else {
    const id = newConversationId(question.at);
    summary = { id, title: turn.conversation.title, createdAt: question.at.toISOString(), updatedAt: answerAt, lastMessagePreview };
    await db.send(
      new PutCommand({
        TableName,
        Item: { ...keys.conversation(userId, id), type: 'conversation', ...summary },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  }

  const pk = keys.messagesPK(summary.id);
  const userMessageId = randomUUID();
  const answerMessageId = randomUUID();
  const { cards, omitted } = trimCards(answer.cards);
  await Promise.all([
    db.send(
      new PutCommand({
        TableName,
        Item: { PK: pk, SK: `MSG#${question.at.toISOString()}#${userMessageId}`, type: 'message', id: userMessageId, role: 'user', text: question.text, createdAt: question.at.toISOString() },
      }),
    ),
    db.send(
      new PutCommand({
        TableName,
        Item: {
          PK: pk, SK: `MSG#${answerAt}#${answerMessageId}`, type: 'message', id: answerMessageId, role: 'assistant', text: answer.text,
          createdAt: answerAt, model: answer.model, usage: answer.usage,
          ...(cards.length ? { cards: JSON.stringify(cards) } : {}),
          ...(omitted ? { cardsOmitted: omitted } : {}),
        },
      }),
    ),
  ]);
  return summary;
}

export async function renameConversation(userId: string, id: string, title: string): Promise<ConversationSummary> {
  try {
    const { Attributes } = await db.send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.conversation(userId, id),
        UpdateExpression: 'SET title = :title',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':title': title },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return toSummary(Attributes ?? {});
  } catch (err) {
    if (isConditionFailure(err)) throw conversationNotFound();
    throw err;
  }
}

const BATCH = 25;

/**
 * Delete the caller's conversation and all its messages. Messages go first, the conversation last, so a failure
 * halfway leaves a conversation the user can still see and delete again.
 */
export async function deleteConversation(userId: string, id: string): Promise<void> {
  const TableName = table();
  await getConversation(userId, id);
  const pk = keys.messagesPK(id);
  let start: Record<string, unknown> | undefined;
  do {
    const page = await db.send(
      new QueryCommand({
        TableName,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': pk },
        ProjectionExpression: 'PK, SK',
        ExclusiveStartKey: start,
      }),
    );
    const items = page.Items ?? [];
    for (let i = 0; i < items.length; i += BATCH) {
      let requests = items.slice(i, i + BATCH).map((Key) => ({ DeleteRequest: { Key } }));
      for (let attempt = 0; requests.length; attempt++) {
        if (attempt === 3) {
          log('error', 'conversation delete: unprocessed items left', { count: requests.length });
          throw new Error('Could not delete all messages');
        }
        const res = await db.send(new BatchWriteCommand({ RequestItems: { [TableName]: requests } }));
        requests = (res.UnprocessedItems?.[TableName] ?? []) as typeof requests;
      }
    }
    start = page.LastEvaluatedKey;
  } while (start);
  await db.send(new DeleteCommand({ TableName, Key: keys.conversation(userId, id) }));
}
