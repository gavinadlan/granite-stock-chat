// Stock data access + (temporary) keyword-based chat routing.
// All data comes from our backend (see apiClient.ts). When data is unavailable
// we say so; we never fabricate prices, indicators, predictions or news.
// Chat goes to the LLM orchestrator (POST /v1/chat); the keyword router below is only its fallback.
import type { ChatCard, ChatRequest, ChatResponse, HistoryInterval, HistoryRange, HistoryResponse, QuotaStatus } from '@stockai/shared';
import { CHAT_MAX_CHARS } from '@stockai/shared/constants';
import { apiGet, apiPost, ApiError } from './apiClient';
import { formatSymbol } from '@/lib/symbolUtils';
import { API_CONSTANTS } from '@/lib/constants';

/** Where a piece of data came from and when it was valid. */
export interface DataProvenance {
  source: string;
  asOf: string;
  delayed?: boolean;
  /** Old cached data served because the provider failed (backend meta.stale). */
  stale?: boolean;
}

export interface StockPrice extends DataProvenance {
  symbol: string;
  name?: string | null;
  price: number;
  change: number | null;
  changePercent: number | null;
  previousClose?: number | null;
  volume: number | null;
  marketCap: string | null;
  currency: string;
  /** Provider exchange code, e.g. NMS or JKT. */
  exchange?: string | null;
  lastUpdated: string;
}

export interface Prediction extends DataProvenance {
  symbol: string;
  currentPrice: number;
  currency: string;
  timeframe: string;
  /** Qualitative factors written by the model. No price target, no confidence number. */
  reasoning: string;
  risks: string | null;
  model?: string;
  lastUpdated: string;
}

export interface TechnicalSignal {
  id: string;
  severity: 'bullish' | 'bearish' | 'info';
  label: string;
}

export interface TechnicalAnalysis extends DataProvenance {
  symbol: string;
  currency: string | null;
  rsi: number | null;
  macd: { macd: number | null; signal: number | null; histogram: number | null };
  movingAverages: { sma20: number | null; sma50: number | null; sma200: number | null };
  support: number | null;
  resistance: number | null;
  trend: string;
  signals: TechnicalSignal[];
  warnings: string[];
  /** Number of daily candles the indicators were computed from. */
  candlesUsed?: number | null;
  /** How the indicators were computed, written by the backend. */
  method?: string;
  lastUpdated: string;
}

export interface NewsItem {
  id: string;
  title: string;
  description: string;
  url: string;
  publishedAt: string;
  source: string;
}

export interface NewsResult extends DataProvenance {
  news: NewsItem[];
}

export interface ChatMessage {
  id: string;
  content: string;
  isUser: boolean;
  timestamp: Date;
  /** Data cards from /v1/chat: real service data, rendered with the existing card components. */
  cards?: ChatCard[];
  /** Model that wrote a /v1/chat answer; may be a fallback model when Granite is busy. */
  model?: string;
  /** Short note shown above the answer, e.g. that the AI was busy and this is the basic keyword answer. */
  notice?: string;
  /** Set when the request failed; the UI offers a retry with `retryText`, or sign-in when `signIn` is set. */
  error?: {
    message: string;
    retryText: string;
    signIn?: boolean;
    /** Retrying cannot help (e.g. the daily quota is used up): no "Try again" button. */
    final?: boolean;
    /** API error code, e.g. QUOTA_EXCEEDED. */
    code?: string;
  };
  data?: {
    stockPrice?: StockPrice;
    prediction?: Prediction;
    technicalAnalysis?: TechnicalAnalysis;
    news?: NewsItem[];
    newsMeta?: DataProvenance;
  };
}

interface BackendPrediction extends DataProvenance {
  symbol: string;
  current: number;
  currency: string;
  timeframe: string;
  reasoning: string;
  risks: string | null;
  model?: string;
}

export const AI_BUSY_NOTICE = 'AI sedang ramai, ini jawaban data dasar.';

// Above API Gateway's 30 s limit, so the backend's own timeout answer (504) arrives first.
const CHAT_TIMEOUT_MS = 35_000;

/** Answer to one chat message, plus where the server saved it and the quota left (absent for fallback answers). */
export interface ChatReply {
  message: ChatMessage;
  conversation?: ChatResponse['conversation'];
  quota?: QuotaStatus;
}

class StockMarketAPI {
  getStockPrice(symbol: string): Promise<StockPrice> {
    return apiGet<StockPrice>('/stock-price', { symbol: formatSymbol(symbol) });
  }

  async getStockPrediction(symbol: string, timeframe = '1w'): Promise<Prediction> {
    const p = await apiGet<BackendPrediction>('/ai-prediction', { symbol: formatSymbol(symbol), timeframe });
    return {
      symbol: p.symbol,
      currentPrice: p.current,
      currency: p.currency,
      timeframe: p.timeframe,
      reasoning: p.reasoning,
      risks: p.risks,
      model: p.model,
      source: p.source,
      asOf: p.asOf,
      lastUpdated: p.asOf,
    };
  }

  /** OHLCV candles in the `{ data, meta }` envelope; meta.warnings notes downsampling or coarser bars. */
  getHistory(symbol: string, range: HistoryRange, interval: HistoryInterval): Promise<HistoryResponse> {
    return apiGet<HistoryResponse>('/v1/history', { symbol: formatSymbol(symbol), range, interval });
  }

  getTechnicalAnalysis(symbol: string): Promise<TechnicalAnalysis> {
    return apiGet<TechnicalAnalysis>('/technical-analysis', { symbol: formatSymbol(symbol) });
  }

  getMarketNews(symbol: string): Promise<NewsResult> {
    return apiGet<NewsResult>('/market-news', { symbol: formatSymbol(symbol) });
  }

  /**
   * Answer one message with the AI orchestrator. The server keeps the history: pass the conversation id from the
   * previous reply, or none to start a new conversation. Falls back to keyword routing only when the AI service
   * is down (503); those basic answers are not saved.
   */
  async chat(text: string, conversationId?: string): Promise<ChatReply> {
    const question = text.trim().slice(0, CHAT_MAX_CHARS);
    const base = { id: crypto.randomUUID(), isUser: false, timestamp: new Date() };
    const body: ChatRequest = { message: question, ...(conversationId ? { conversationId } : {}) };
    try {
      const res = await apiPost<ChatResponse>('/v1/chat', body, { timeoutMs: CHAT_TIMEOUT_MS });
      return { message: { ...base, content: res.text, cards: res.cards, model: res.meta.model }, conversation: res.conversation, quota: res.quota };
    } catch (err) {
      // TODO(S2c): remove this fallback together with processMessage once streaming chat ships.
      if (err instanceof ApiError && err.status === 503) {
        const basic = await this.processMessage(question);
        // Every model was busy: say so, so the basic answer is not mistaken for an AI answer.
        return { message: err.code === 'AI_BUSY' ? { ...basic, notice: AI_BUSY_NOTICE } : basic };
      }
      const reason = err instanceof ApiError ? err.message : 'Unexpected error.';
      const code = err instanceof ApiError ? err.code : undefined;
      return {
        message: {
          ...base,
          content: `Sorry, I couldn't answer that. ${reason}`,
          error: { message: reason, retryText: question, signIn: err instanceof ApiError && err.status === 401, final: code === 'QUOTA_EXCEEDED', code },
        },
      };
    }
  }

  /** Keyword routing, kept as the fallback of chat() while the AI service is unavailable. TODO(S2c): remove. */
  async processMessage(message: string): Promise<ChatMessage> {
    const base = { id: `${Date.now()}`, isUser: false, timestamp: new Date() };
    const lower = message.toLowerCase();
    const symbol = this.extractSymbol(message);

    if (!symbol) {
      return {
        ...base,
        content:
          "I can help with stock prices, AI outlooks, technical analysis and news. Mention a ticker in capitals, e.g. 'What's the price of AAPL?' or 'Technical analysis BBCA'.",
      };
    }

    const fail = (what: string, err: unknown): ChatMessage => {
      const reason = err instanceof ApiError ? err.message : 'Unexpected error.';
      return {
        ...base,
        content: `Sorry, I couldn't get ${what} for ${symbol}. ${reason}`,
        error: { message: reason, retryText: message, signIn: err instanceof ApiError && err.status === 401 },
      };
    };

    try {
      if (/predict|forecast|prediksi|proyeksi/.test(lower)) {
        const prediction = await this.getStockPrediction(symbol);
        return { ...base, content: `Here's an AI outlook for ${prediction.symbol}:`, data: { prediction } };
      }
      if (/news|berita/.test(lower)) {
        const result = await this.getMarketNews(symbol);
        if (!result.news.length) return { ...base, content: `No recent news found for ${symbol}.` };
        return {
          ...base,
          content: `Here's the latest news for ${symbol}:`,
          data: { news: result.news.slice(0, API_CONSTANTS.MAX_DISPLAY_NEWS), newsMeta: result },
        };
      }
      if (/technical|analysis|analisis|teknikal|rsi|macd/.test(lower)) {
        const technicalAnalysis = await this.getTechnicalAnalysis(symbol);
        return { ...base, content: `Here's the technical analysis for ${technicalAnalysis.symbol}:`, data: { technicalAnalysis } };
      }
      const stockPrice = await this.getStockPrice(symbol);
      return { ...base, content: `Here's the current price for ${stockPrice.symbol}:`, data: { stockPrice } };
    } catch (err) {
      const what = /predict|forecast|prediksi|proyeksi/.test(lower)
        ? 'an AI outlook'
        : /news|berita/.test(lower)
          ? 'news'
          : /technical|analysis|analisis|teknikal|rsi|macd/.test(lower)
            ? 'technical analysis'
            : 'the price';
      return fail(what, err);
    }
  }

  /** Extracts the first ticker-looking token (e.g. AAPL, BBCA, BBCA.JK, BRK-B). */
  extractSymbol(message: string): string | null {
    const NOT_TICKERS = new Set(['I', 'A', 'AI', 'RSI', 'MACD', 'SMA', 'EMA', 'USD', 'IDR', 'IDX', 'OK']);
    for (const m of message.matchAll(/\b([A-Z]{1,5}(?:[.-][A-Z]{1,2})?)\b/g)) {
      if (!NOT_TICKERS.has(m[1])) return m[1];
    }
    return null;
  }
}

export const stockMarketAPI = new StockMarketAPI();
