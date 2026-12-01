# 📚 API Documentation

## Stock Market Chatbot API

This document describes the API endpoints for the Stock Market Chatbot backend.

## Base URL

- **Development**: `http://localhost:3001` (serverless-offline)
- **Deployed**: `https://<api-id>.execute-api.us-east-1.amazonaws.com` (API Gateway HTTP API, `$default` stage: no `/dev` or `/prod` prefix; each stage has its own API id).
  Custom domain `api.stockai.gavinadlan.my.id` is S1-02b.

## Authentication

Market data is public. Endpoints that cost money per call (the LLM projection and chat) need a Cognito token:

```
Authorization: Bearer <Cognito access token>
```

API Gateway's JWT authorizer (`cognitoJwt`) checks the signature, `exp`, `iss`
(`https://cognito-idp.us-east-1.amazonaws.com/<UserPoolId>`) and that `aud` (ID token) or `client_id`
(access token, what the frontend sends) equals the app client id. Without a valid token the gateway answers
`401 {"message":"Unauthorized"}` before the Lambda runs. Handlers are protected by default too: a route
deployed without the authorizer answers `401 { "error": { "code": "UNAUTHORIZED" } }`.

Future endpoints (watchlist, alerts) are protected too.

> serverless-offline does not verify JWTs unless started with `--ignoreJWTSignature`, so protected routes
> answer 401 locally. Test them on the dev stage.

## Endpoints

Every endpoint is served under `/v1` and, until S1-10, also under its legacy path.
Both paths run the same handler and return the same body and query parameters.

| `/v1` path | Legacy alias | Auth |
|---|---|---|
| `GET /v1/quote` | `GET /stock-price` | Public |
| `GET /v1/projection` | `GET /ai-prediction` | Cognito JWT |
| `GET /v1/technicals` | `GET /technical-analysis` | Public |
| `GET /v1/history` | (none) | Public |
| `GET /v1/news` | `GET /market-news` | Public |
| `GET /v1/health` | `GET /health` | Public |
| `POST /v1/chat` | (none) | Cognito JWT |
| `GET/PATCH/DELETE /v1/conversations…` | (none) | Cognito JWT |
| `GET /v1/me/usage` | (none) | Cognito JWT |

Response shapes are defined as zod schemas in `packages/shared/src/index.ts`.

### Server cache (`meta.cached`, `meta.stale`)

Quote, technicals, news and history are read through a DynamoDB cache (table `stockai-<stage>`, key `CACHE#<kind>#<id>`).
Provenance fields sit at the top level of quote, technicals and news, and in `meta` for history.

| Field | Meaning |
|---|---|
| `cached` | `true` when the body came from the cache instead of the provider. |
| `stale` | Only present (`true`) when the provider failed and an expired entry was served, at most 24 h past its TTL. |
| `asOf` | Always the provider's data time, never the time the entry was cached. |

| Data | TTL | Cache key id |
|---|---|---|
| Quote | 30 s while the exchange trades (NYSE/Nasdaq, IDX), 15 min when closed; unknown markets 30 s | `AAPL` |
| History | 2 min for `1m`/`5m`/`15m`/`1h`, 6 h for `1d`/`1wk` | `AAPL#1mo#1d` |
| Technicals | 5 min | `AAPL` |
| News | 15 min; empty lists are not cached | `S:AAPL` or `Q:<query>` |

Errors are never cached, and 4xx answers (bad symbol, not found) are never replaced by stale data.
If DynamoDB is unavailable the request is served from the provider.

### 1. Stock Price

Get real-time stock price information.

**Endpoint**: `GET /stock-price`

**Parameters**:
- `symbol` (required): Stock symbol (e.g., AAPL, TSLA, MSFT)

**Example Request**:
```bash
curl "http://localhost:3001/stock-price?symbol=AAPL"
```

**Example Response**:
```json
{
  "symbol": "AAPL",
  "price": 175.43,
  "change": 2.15,
  "changePercent": 1.24,
  "volume": 45678900,
  "high": 176.50,
  "low": 173.20,
  "open": 174.80,
  "previousClose": 173.28
}
```

**Response Fields**:
- `symbol`: Stock symbol
- `price`: Current price
- `change`: Price change from previous close
- `changePercent`: Percentage change
- `volume`: Trading volume
- `high`: Day's high price
- `low`: Day's low price
- `open`: Opening price
- `previousClose`: Previous closing price

---

### 2. AI Outlook

Qualitative outlook written by IBM Granite on top of the real current price.
The model is not asked for a price target, percentage forecast, confidence number or
buy/sell recommendation (those would be invented figures).

**Endpoint**: `GET /ai-prediction`

**Parameters**:
- `symbol` (required): Stock symbol
- `timeframe` (optional): `1d`, `1w` (default), `1m`, `3m`

**Example Request**:
```bash
curl "http://localhost:3001/ai-prediction?symbol=TSLA&timeframe=1w"
```

**Example Response**:
```json
{
  "symbol": "TSLA",
  "current": 245.67,
  "currency": "USD",
  "timeframe": "1 week",
  "reasoning": "Earnings expectations and interest-rate news often move large growth stocks.",
  "risks": "Results can differ sharply from expectations.",
  "method": "llm-explanation",
  "model": "ibm-granite/granite-3.3-8b-instruct",
  "source": "Yahoo Finance + ibm-granite/granite-3.3-8b-instruct",
  "asOf": "2026-10-23T14:30:00.000Z"
}
```

**Errors**: `503` when the AI provider is unavailable or times out; `502 AI_BAD_RESPONSE` when its answer cannot be used.
A statistical projection computed from real data arrives in Sprint 1 (S1-08).

---

### 3. Technical Analysis

Get technical analysis indicators for a stock.

**Endpoint**: `GET /technical-analysis`

**Parameters**:
- `symbol` (required): Stock symbol

**Example Request**:
```bash
curl "http://localhost:3001/technical-analysis?symbol=MSFT"
```

**Example Response**:
```json
{
  "symbol": "MSFT",
  "movingAverages": {
    "sma20": 340.25,
    "sma50": 335.80,
    "sma200": 320.45
  },
  "rsi": 65.4,
  "macd": {
    "macd": 2.15,
    "signal": 1.85,
    "histogram": 0.30
  },
  "support": 325.50,
  "resistance": 350.75,
  "trend": "bullish",
  "analysis": {
    "summary": "Technical analysis for MSFT shows bullish trend with RSI at 65.4.",
    "recommendation": "Consider buying on dips"
  }
}
```

**Response Fields**:
- `symbol`: Stock symbol
- `movingAverages`: Moving average values
  - `sma20`: 20-day simple moving average
  - `sma50`: 50-day simple moving average
  - `sma200`: 200-day simple moving average
- `rsi`: Relative Strength Index (0-100)
- `macd`: MACD indicators
  - `macd`: MACD line
  - `signal`: Signal line
  - `histogram`: MACD histogram
- `support`: Support level
- `resistance`: Resistance level
- `trend`: Overall trend (bullish/bearish/neutral)
- `analysis`: Analysis summary and recommendation

---

### 4. Market News

Get latest market news related to stocks.

**Endpoint**: `GET /market-news`

**Parameters**:
- `query` (optional): Search query (default: "stock market")
- `symbol` (optional): Specific stock symbol

**Example Request**:
```bash
curl "http://localhost:3001/market-news?query=stock%20market"
curl "http://localhost:3001/market-news?symbol=AAPL"
```

**Example Response**:
```json
[
  {
    "title": "Apple Reports Strong Q4 Earnings Beat Expectations",
    "source": "Bloomberg",
    "time": "2h ago",
    "url": "https://example.com/news/apple-earnings",
    "description": "Apple Inc. reported better-than-expected quarterly earnings..."
  },
  {
    "title": "Tesla Announces New Gigafactory in Mexico",
    "source": "Reuters",
    "time": "4h ago",
    "url": "https://example.com/news/tesla-gigafactory",
    "description": "Tesla Inc. announced plans to build a new Gigafactory..."
  }
]
```

**Response Fields**:
- `title`: News article title
- `source`: News source
- `time`: Time ago (e.g., "2h ago", "1d ago")
- `url`: Article URL
- `description`: Article description

---

### 5. Price History (candles)

Public endpoint (no auth). Returns OHLCV candles from Yahoo Finance.

**Endpoint**: `GET /v1/history`

**Parameters**:
- `symbol` (required): Stock symbol, e.g. `AAPL`, `BBCA.JK`
- `range` (optional, default `1mo`): `1d`, `5d`, `1mo`, `3mo`, `6mo`, `1y`, `5y`, `max`
- `interval` (optional, default `1d`): `1m`, `5m`, `15m`, `1h`, `1d`, `1wk`

Allowed combinations follow Yahoo limits: `1m` up to `5d`, `5m`/`15m` up to `1mo`, `1h` up to `1y`; `1d` and `1wk` accept any range. Other combinations return `400 BAD_REQUEST` naming the allowed ranges.

**Example Request**:
```bash
curl "http://localhost:3001/v1/history?symbol=AAPL&range=5d&interval=1h"
```

**Example Response** (values illustrative):
```json
{
  "data": {
    "symbol": "AAPL",
    "currency": "USD",
    "exchangeTimezone": "America/New_York",
    "range": "5d",
    "interval": "1h",
    "candles": [{ "t": 1732804200, "o": 234.1, "h": 235.0, "l": 233.8, "c": 234.6, "v": 1200000 }]
  },
  "meta": { "source": "Yahoo Finance", "asOf": "2026-11-27T20:30:00.000Z", "delayed": true, "warnings": [] }
}
```

**Notes**:
- `t` is the bar open time in epoch seconds (UTC). Bars with missing prices are dropped; candles are ascending.
- At most 2000 candles. Longer series are downsampled by merging consecutive bars (open/high/low/close kept, volume summed) and `meta.warnings` says so.
- `exchangeTimezone` is `null` when the provider omits it.
- `data.interval` is the bar size Yahoo actually served (can be `1mo`/`3mo`, coarser than requested); `meta.warnings` says when it differs. `range=max` is fetched as an explicit period so daily/weekly bars are kept, then downsampled.
- No candles available returns `503 PROVIDER_UNAVAILABLE`; unknown symbol returns `404 NOT_FOUND`.
- `Cache-Control: public, max-age=60` for intraday intervals, `300` for `1d`/`1wk`.

### 6. Chat (AI)

Signed-in users only. IBM Granite answers with data fetched by tools. Every number in `cards` comes from the
services above; the model only explains. Design, providers and guardrails: [AI.md](AI.md).

**Endpoint**: `POST /v1/chat`

**Body** (`ChatRequestSchema`): `{ "conversationId"?: string, "message": string }`.
- `message` is 1 to 2000 characters, and the body is at most 64 KB (`413`).
- The server keeps the history. With `conversationId` (from an earlier response) it loads the last 11 messages of that conversation; without it, a new conversation starts and gets an automatic title.
- A `conversationId` that is unknown or belongs to another user answers `404` and costs no quota.

```bash
curl -X POST "$API/v1/chat" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"conversationId":"20261202030000000-1a2b3c4d","message":"kalau TLKM gimana?"}'
```

**Response** (`ChatResponseSchema`, values illustrative):
```json
{
  "text": "TLKM di Rp2.730, naik 0,7% (data Yahoo Finance, tertunda).",
  "cards": [{ "type": "quote", "data": { "symbol": "TLKM.JK", "price": 2730, "currency": "IDR", "source": "Yahoo Finance", "asOf": "2026-11-27T09:00:00.000Z" } }],
  "usage": { "inputTokens": 1830, "outputTokens": 64 },
  "meta": { "provider": "watsonx", "model": "ibm/granite-4-h-small" },
  "conversation": { "id": "20261202030000000-1a2b3c4d", "title": "Saham bank" },
  "quota": { "used": 4, "limit": 30, "resetAt": "2026-12-02T17:00:00.000Z" }
}
```

`cards[].type` is `quote`, `technicals`, `history` or `news`, and `data` is the matching endpoint response
unchanged (`news` adds `symbol` or `query`). `meta.model` is the model that actually answered; it can be a
fallback model (e.g. Llama) when Granite is busy. `Cache-Control: no-store`.

**Errors**: none of these messages contain provider details such as status codes.

| Status | Code | When |
|---|---|---|
| 400 | `BAD_REQUEST` | Invalid body |
| 401 | | No token |
| 404 | `NOT_FOUND` | Unknown or foreign `conversationId` |
| 429 | `QUOTA_EXCEEDED` | Daily quota used up. The body has `error.resetAt`. |
| 503 | `AI_BUSY` | Every model in the fallback list is busy (429/5xx) |
| 503 | `PROVIDER_UNAVAILABLE` | The AI provider is down or not configured |
| 504 | `AI_TIMEOUT` | The answer takes longer than 25 s |

A message that gets no answer (5xx) is given back to the quota.

**Daily quota**:
- `FREE_CHAT_DAILY` messages (default 30) per user per day.
- The day runs 00:00 to 24:00 WIB, so `resetAt` is 17:00 UTC.
- The counter is an atomic conditional `UpdateItem` on `USER#<sub>` / `QUOTA#<yyyy-mm-dd>` and expires 3 days after its day.

### 7. Conversations

Signed-in users only. Every route reads `USER#<caller>/CONV#<id>` first, so another user's conversation is
a plain `404`. Ids look like `20261202030000000-1a2b3c4d`: the UTC creation time, then 8 hex characters.

| Route | Result |
|---|---|
| `GET /v1/conversations?cursor=` | `{ conversations: [{ id, title, createdAt, updatedAt, lastMessagePreview }], nextCursor }`, newest first, 20 per page |
| `GET /v1/conversations/{id}/messages?cursor=` | `{ conversation, messages: [{ id, role, text, createdAt, cards?, cardsOmitted?, model? }], nextCursor }`, the latest 50, oldest first; `nextCursor` pages to older ones |
| `PATCH /v1/conversations/{id}` body `{ title }` (1 to 80 chars) | `{ conversation }` |
| `DELETE /v1/conversations/{id}` | `{ deleted: true }`. The messages are deleted first and the conversation last, so a failed delete can be retried. |

**Cursors** are opaque. A cursor from another user's listing answers `400`.

**Saved answer cards** are limited to 50 KB per message:
- Large history cards are first thinned to 60 real candles. First, last, highest and lowest are kept, so the card's change, high and low stay exact, and `meta.warnings` says so.
- If that is not enough, the largest cards are left out and `cardsOmitted` gives the count.

### 8. Usage

`GET /v1/me/usage` (signed-in) returns `{ chat: { used, limit, resetAt } }` for today, without counting anything.

---

## Error Responses

All endpoints return appropriate HTTP status codes and error messages.

**Example Error Response**:
```json
{
  "error": "Symbol parameter is required",
  "statusCode": 400
}
```

**Common Error Codes**:
- `400`: Bad Request - Missing or invalid parameters
- `401`: Missing, expired or invalid token on a protected route (body has no details)
- `403`: Token valid but not allowed
- `429`: Throttled by API Gateway (see Rate Limits)
- `500`: Internal Server Error - Server-side error

---

## Rate Limits

Default route throttling on the HTTP API stage: burst 50, rate 20 requests/second. Excess requests get `429`.
These limits are **global for the stage** (all clients together), not per IP or per user. Per-IP limits need
AWS WAF and are deferred.

---

## CORS

CORS is answered by API Gateway (`provider.httpApi.cors` in `backend/serverless.yml`): origins from
`custom.allowedOrigins.<stage>` only (never `*`), headers `Content-Type` and `Authorization`, methods `GET`,
`POST`, `PATCH`, `DELETE` and `OPTIONS`, preflight cached 10 minutes. Handlers send no `Access-Control-*` headers, so the header is
never duplicated.

---

## Data Sources

The API uses multiple data sources with automatic fallback:

1. **Primary**: Yahoo Finance (direct scraping)
2. **Secondary**: Alpha Vantage API
3. **Tertiary**: RapidAPI Yahoo Finance
4. **Fallback**: Mock data

---

## Support

For API support and questions, please refer to the main project documentation or create an issue in the repository.
