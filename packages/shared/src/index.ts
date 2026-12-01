// Shared response contracts between frontend and backend (zod schema + inferred type).
// Dates are ISO-8601 strings on the wire; convert at the edges.
//
// Each endpoint has a *data* schema (the payload) and a *response* schema (what is on
// the wire today). Responses are still flat: provenance fields sit next to the data.
// When the `{ data, meta }` envelope lands (S1-04) only the response schemas change;
// the data schemas stay as they are.
import { z } from 'zod';
import { CHAT_MAX_CHARS } from './constants';

// Plain values without zod; the frontend imports them from '@stockai/shared/constants' to keep zod out of its bundle.
export * from './constants';

/** Provenance attached to every data response so the UI can show where numbers came from. */
export const DataMetaSchema = z.object({
  /** Provider that produced the data, e.g. "Yahoo Finance", "NewsAPI". */
  source: z.string(),
  /** ISO timestamp of when the data was valid (provider time, not request time). */
  asOf: z.string(),
  /** True when quotes may be delayed (e.g. 15 min for free data). */
  delayed: z.boolean().optional(),
  /** Caveats about the data, e.g. not enough history for an indicator. */
  warnings: z.array(z.string()).optional(),
  /** Served from the backend cache; asOf is still the provider's data time. */
  cached: z.boolean().optional(),
  /** Expired cache entry served because the provider failed (at most 24 h past its TTL). */
  stale: z.boolean().optional(),
});
export type DataMeta = z.infer<typeof DataMetaSchema>;

// Older frontend code reads `lastUpdated`; it always equals `asOf`.
const LegacyTimestampSchema = z.object({ lastUpdated: z.string() });

export const QuoteSchema = z.object({
  symbol: z.string(),
  name: z.string().nullable(),
  price: z.number(),
  change: z.number().nullable(),
  changePercent: z.number().nullable(),
  previousClose: z.number().nullable(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  volume: z.number().nullable(),
  marketCap: z.number().nullable(),
  currency: z.string(),
  exchange: z.string().nullable(),
});
export type Quote = z.infer<typeof QuoteSchema>;
export const QuoteResponseSchema = QuoteSchema.merge(DataMetaSchema).merge(LegacyTimestampSchema);
export type QuoteResponse = z.infer<typeof QuoteResponseSchema>;

export const TechnicalSignalSchema = z.object({
  id: z.string(),
  severity: z.enum(['bullish', 'bearish']),
  label: z.string(),
});
export type TechnicalSignal = z.infer<typeof TechnicalSignalSchema>;

export const TechnicalsSchema = z.object({
  symbol: z.string(),
  currency: z.string().nullable(),
  price: z.number().nullable(),
  rsi: z.number().nullable(),
  macd: z.object({ macd: z.number().nullable(), signal: z.number().nullable(), histogram: z.number().nullable() }),
  movingAverages: z.object({ sma20: z.number().nullable(), sma50: z.number().nullable(), sma200: z.number().nullable() }),
  support: z.number().nullable(),
  resistance: z.number().nullable(),
  trend: z.enum(['bullish', 'bearish', 'neutral']),
  signals: z.array(TechnicalSignalSchema),
  candlesUsed: z.number(),
  method: z.string(),
});
export type Technicals = z.infer<typeof TechnicalsSchema>;
export const TechnicalsResponseSchema = TechnicalsSchema.merge(DataMetaSchema).merge(LegacyTimestampSchema);
export type TechnicalsResponse = z.infer<typeof TechnicalsResponseSchema>;

export const NewsItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  url: z.string(),
  publishedAt: z.string(),
  source: z.string(),
});
export type NewsItem = z.infer<typeof NewsItemSchema>;
export const NewsSchema = z.object({ news: z.array(NewsItemSchema) });
export type News = z.infer<typeof NewsSchema>;
export const NewsResponseSchema = NewsSchema.merge(DataMetaSchema);
export type NewsResponse = z.infer<typeof NewsResponseSchema>;

/** Qualitative LLM outlook on top of the real price. No price target or confidence (CLAUDE.md rule 4). */
export const ProjectionSchema = z.object({
  symbol: z.string(),
  current: z.number(),
  currency: z.string(),
  timeframe: z.string(),
  reasoning: z.string(),
  risks: z.string().nullable(),
  method: z.literal('llm-explanation'),
  model: z.string(),
});
export type Projection = z.infer<typeof ProjectionSchema>;
export const ProjectionResponseSchema = ProjectionSchema.merge(DataMetaSchema);
export type ProjectionResponse = z.infer<typeof ProjectionResponseSchema>;

/** OHLCV candle; t is the bar open time in epoch seconds (UTC). */
export const CandleSchema = z.object({
  t: z.number(),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
  v: z.number().nullable(),
});
export type Candle = z.infer<typeof CandleSchema>;

export const HistoryRangeSchema = z.enum(['1d', '5d', '1mo', '3mo', '6mo', '1y', '5y', 'max']);
export type HistoryRange = z.infer<typeof HistoryRangeSchema>;
export const HistoryIntervalSchema = z.enum(['1m', '5m', '15m', '1h', '1d', '1wk']);
export type HistoryInterval = z.infer<typeof HistoryIntervalSchema>;
/** Bar size actually returned; can be coarser than the requested interval. */
export const HistoryGranularitySchema = z.enum([...HistoryIntervalSchema.options, '1mo', '3mo']);
export type HistoryGranularity = z.infer<typeof HistoryGranularitySchema>;

export const HistorySchema = z.object({
  symbol: z.string(),
  currency: z.string().nullable(),
  /** IANA zone of the exchange, e.g. "America/New_York"; null when the provider omits it. */
  exchangeTimezone: z.string().nullable(),
  range: HistoryRangeSchema,
  /** Bar size the provider actually served (see meta.warnings when it differs from the request). */
  interval: HistoryGranularitySchema,
  candles: z.array(CandleSchema),
});
export type History = z.infer<typeof HistorySchema>;
// First endpoint on the `{ data, meta }` envelope; the others follow in S1-04.
export const HistoryResponseSchema = z.object({ data: HistorySchema, meta: DataMetaSchema });
export type HistoryResponse = z.infer<typeof HistoryResponseSchema>;

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  stage: z.string(),
  time: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ApiErrorBodySchema = z.object({
  /** `resetAt` (ISO) comes with QUOTA_EXCEEDED: when the daily chat quota starts again. */
  error: z.object({ code: z.string(), message: z.string(), resetAt: z.string().optional() }),
  requestId: z.string().optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBodySchema>;

// ---- Chat (POST /v1/chat) ------------------------------------------------------------------------

/** Daily chat quota; the day resets at 00:00 WIB (Asia/Jakarta). */
export const QuotaStatusSchema = z.object({ used: z.number(), limit: z.number(), resetAt: z.string() });
export type QuotaStatus = z.infer<typeof QuotaStatusSchema>;

export const ChatMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(CHAT_MAX_CHARS),
});
export type ChatMessageInput = z.infer<typeof ChatMessageSchema>;

/** Conversation id: creation time (UTC, ms, digits only) + 8 hex chars, so ids sort by creation. */
export const ConversationIdSchema = z.string().regex(/^\d{17}-[0-9a-f]{8}$/, 'invalid conversation id');

/**
 * One new user message. The server keeps the history (S2b): with `conversationId` it loads the earlier turns,
 * without it a new conversation starts.
 */
export const ChatRequestSchema = z.object({
  conversationId: ConversationIdSchema.optional(),
  message: z.string().trim().min(1).max(CHAT_MAX_CHARS),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/** Data cards carry the service response unchanged: the UI renders real numbers, never LLM text. */
export const ChatCardSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('quote'), data: QuoteResponseSchema }),
  z.object({ type: z.literal('technicals'), data: TechnicalsResponseSchema }),
  z.object({ type: z.literal('history'), data: HistoryResponseSchema }),
  z.object({ type: z.literal('news'), data: NewsResponseSchema.extend({ symbol: z.string().optional(), query: z.string().optional() }) }),
]);
export type ChatCard = z.infer<typeof ChatCardSchema>;

export const ChatResponseSchema = z.object({
  text: z.string(),
  cards: z.array(ChatCardSchema),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }),
  /** Who answered: the UI shows the model, which may be a fallback (not Granite) when Granite is busy. */
  meta: z.object({ provider: z.string(), model: z.string() }),
  /** Where the turn was saved; new conversations get an automatic title. */
  conversation: z.object({ id: ConversationIdSchema, title: z.string() }),
  quota: QuotaStatusSchema,
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

// ---- Conversations (GET/PATCH/DELETE /v1/conversations...) ---------------------------------------

export const ConversationSummarySchema = z.object({
  id: ConversationIdSchema,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastMessagePreview: z.string(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export const ConversationListResponseSchema = z.object({
  conversations: z.array(ConversationSummarySchema),
  /** Pass as `cursor` for the next (older) page; null on the last page. */
  nextCursor: z.string().nullable(),
});
export type ConversationListResponse = z.infer<typeof ConversationListResponseSchema>;

export const StoredMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  createdAt: z.string(),
  cards: z.array(ChatCardSchema).optional(),
  /** Cards left out because the saved copy is limited to 50 KB. */
  cardsOmitted: z.number().optional(),
  model: z.string().optional(),
});
export type StoredMessage = z.infer<typeof StoredMessageSchema>;

export const MessagesResponseSchema = z.object({
  conversation: ConversationSummarySchema,
  /** Oldest first. */
  messages: z.array(StoredMessageSchema),
  /** Pass as `cursor` for older messages; null when there are none. */
  nextCursor: z.string().nullable(),
});
export type MessagesResponse = z.infer<typeof MessagesResponseSchema>;

export const RenameConversationRequestSchema = z.object({ title: z.string().trim().min(1).max(80) });

export const UsageResponseSchema = z.object({ chat: QuotaStatusSchema });
export type UsageResponse = z.infer<typeof UsageResponseSchema>;
