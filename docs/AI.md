# AI chat (S2a)

`POST /v1/chat` answers stock questions with IBM Granite. The model decides which data to fetch; our code fetches it and computes every number. The model then explains the data. Cards in the response carry the real service data, and the UI renders those numbers rather than the model's text.

```
client ── POST /v1/chat {conversationId?, message} + JWT ──> handlers/chat.ts ── quota + history (DynamoDB)
            ai/orchestrator.ts  (max 4 tool steps, deadline 25 s)
              ├─ llm/ (watsonx | replicate)  ← system prompt v3 + history + tool specs
              └─ ai/tools.ts  → services/* (S1-04 cache) → Yahoo Finance / NewsAPI
          <── { text, cards[], usage, meta: { provider, model } }
```

## Code map

| Path | Role |
|---|---|
| `backend/src/llm/types.ts` | Provider-neutral types (`LLMProvider`, `LLMMessage`, `ToolCall`), `LLMError` |
| `backend/src/llm/watsonx.ts` | Main provider: IAM token cache + `/ml/v1/text/chat` with native tools |
| `backend/src/llm/replicate.ts` | Fallback provider: Granite on Replicate, JSON tool-call protocol |
| `backend/src/llm/tool-calls.ts` | JSON tool-call parser, `<tool_call>` tags, one repair re-prompt |
| `backend/src/llm/index.ts` | Picks the provider from `LLM_PROVIDER` (once per cold start) |
| `backend/src/ai/tools.ts` | Tool registry: zod args, calls services, cards + compact summaries |
| `backend/src/ai/symbols.ts` | "bca" / "Telkom" / "apple" / "BBRI" → BBCA.JK / TLKM.JK / AAPL / BBRI.JK |
| `backend/src/ai/prompts/system.ts` | `SYSTEM_PROMPT_VERSION = 'v3'`, numbered rules, reply language as the last line |
| `backend/src/ai/format.ts` | id/en number formats for the `formatted` block of tool results |
| `backend/src/ai/guardrails.ts` | Language detection, `<tool_result>` delimiters, number post-check |
| `backend/src/ai/orchestrator.ts` | The tool loop |
| `backend/src/handlers/chat.ts` | HTTP handler, deadline, friendly errors |

## Provider: IBM watsonx.ai

- **Models:** an ordered list from SSM `/stockai/<stage>/llm-models` (env `LLM_MODELS`, comma separated; default `ibm/granite-4-h-small`). Dev uses `ibm/granite-4-h-small, meta-llama/llama-3-3-70b-instruct, mistralai/mistral-small-3-1-24b-instruct-2503`.
- **Model fallback:**
  - On the free plan, Granite 4 H Small can answer `429` with code `consumption_limit_reached`. All free users share a pool of 10 concurrent requests. Llama 3.3 70B on the same account worked.
  - On **429, 5xx or a per-model timeout** (`MODEL_TIMEOUT_MS`, 10 s per model per step) the provider moves to the next model, and each model is asked at most once per step.
  - The orchestrator passes the model that answered the previous step as `LLMRequest.model`, so later steps of the same request start there and never go back to a busy model.
  - Other errors (400, 401 after one token refresh, 402, 404) do not fall back.
  - All attempts share the request deadline (25 s).
  - When every model fails, the endpoint answers `503 AI_BUSY` with "Layanan AI sedang ramai, coba lagi sebentar."
  - When the request deadline (25 s) passes while a model is still answering, the endpoint answers `504 AI_TIMEOUT`. The remaining models are not tried, because there is no time left.
  - Each failure is logged as `watsonx model unavailable, trying next` with `model` and `status` (HTTP code or `timeout`) plus the watsonx error code. The final `chat` log line shows `model` (the one that answered) next to `preferredModel`.
- **Who answered:** the response has `meta.model`, the model that wrote the final answer. The UI shows it in small text under the answer ("Answered by …"), so a non-Granite answer is visible.
- **`system.warnings`:** watsonx adds license notices for non-IBM models. These are logged once per model per Lambda container (`watsonx system warnings`) and never shown to users.
- **Auth:** `POST https://iam.cloud.ibm.com/identity/token` (form `grant_type=urn:ibm:params:oauth:grant-type:apikey`, `apikey=...`). The token is cached in memory per Lambda container until 5 minutes before its `expiration` (epoch seconds). A 401 from the chat API drops the token and retries once.
- **Chat:** `POST {WATSONX_URL}/ml/v1/text/chat?version=2026-10-28` with `model_id`, `project_id`, `messages`, `tools`, `max_completion_tokens` and `temperature`.

### Findings: native tool calling (checked 2026-12-02)

| Question | Finding | Source |
|---|---|---|
| Does `/ml/v1/text/chat` accept tools? | Yes. The request has `tools` (array), `tool_choice_option` (`auto` default / `none` / `required`) and `tool_choice` (`{"type":"function","function":{"name":...}}`). | IBM API reference, cloud.ibm.com/apidocs/watsonx-ai#text-chat |
| Tool item shape | `{ "type": "function", "function": { "name", "description", "parameters": <JSON Schema> } }` | IBM watsonx.ai Node SDK types (`src/types/messages.ts`, `vml_v1.ts`) |
| Messages | Roles are `system`, `user`, `assistant`, `tool` and `control`. An assistant message may carry `tool_calls: [{ id, type: "function", function: { name, arguments } }]`. A tool reply is `{ role: "tool", tool_call_id, content }`. | Node SDK `messages.ts` |
| Response | `choices[0].message.content` / `.tool_calls[]`. `function.arguments` is a **JSON string**. `finish_reason` is one of stop, length, tool_calls, time_limit, cancelled, error. `usage.prompt_tokens` / `completion_tokens`. | Node SDK types |
| `max_tokens` | Deprecated in favour of `max_completion_tokens` | API reference |
| `version` query param | The chat section documents none. The SDK sends its `VERSION_DATE` (`2026-10-28`), and we send the same. | Node SDK `src/version.ts` |
| Does Granite 4 H Small call tools? | Yes. The model card lists "enhanced tool calling capabilities" (BFCL v3 64.69). | huggingface.co/ibm-granite/granite-4.0-h-small |

**Decision: native tool calling.** Two safety nets cover Granite replies that write a call as text (`<tool_call>{...}</tool_call>`) or as JSON instead of `tool_calls`:
- `watsonx.ts` parses that text with `parseToolReply`.
- Broken arguments reach the tool as `{}`, so zod validation reports the error back to the model.

**Verified in a real test (2026-12):**
- Granite 4 H Small answers on the free plan but can return 429 `consumption_limit_reached`.
- `meta-llama/llama-3-3-70b-instruct` answers on the same account and region.
- In us-south, `ibm/granite-4-h-small` is the only Granite model that supports `text/chat`, so the fallbacks are non-IBM models.

Hence the model fallback list. The other models also receive `tools`. Mistral's tool calling through this API was not tested; if one model ignores `tools`, it can still answer with `<tool_call>` text, which the parser accepts.

## Provider: Replicate (fallback)

`LLM_PROVIDER=replicate` uses `LLM_MODEL` on Replicate (currently disabled because the account returns 402). Replicate has no native tools, so the tool list goes into the system prompt and the model must answer with one JSON object:
- `{"tool_calls":[...]}`, or
- `{"final":true,"answer":"..."}`.

Broken JSON is re-prompted once, and after that the orchestrator answers honestly that it could not.

## Orchestrator

1. **Prompt:** system prompt v3, then the conversation history loaded by the server (S2b): the last 11 saved messages plus the new one, 2000 chars each, text only. Earlier tool results and cards are never resent.
   - The **last user message** decides the language.
   - If it is short or ambiguous ("ok", "AAPL"), the language follows the latest earlier user message that has a clear one, and defaults to **Indonesian** when there is none or no history.
   - The prompt's last line is `Reply in <language>, … even if earlier messages use another language.`
2. **Up to 4 steps:** model with tools → tool calls run **in parallel** (identical calls are run once per request) → results go back as `role: tool` messages wrapped in `<tool_result name="...">...</tool_result>`.
2b. **Forced tool step:**
   - Trigger: the last user message names a stock and the model's **first** step calls no tool. A stock counts as named when `findSymbols` in `ai/symbols.ts` finds an IDX ticker in any case, an all-caps ticker, a suffixed ticker or a known company name.
   - The orchestrator then repeats that step once with `toolChoice: 'required'` and a system note: "The user's last message names BBCA.JK. Call the matching tool … Do not ask for a ticker."
   - If the model still answers without tools, that answer is used.
   - Logged as metric `ForcedToolCall`, and as `forcedTool` in the `chat` log line.
   - Messages without a stock ("halo", "apa itu RSI?") are never forced.
3. **Final turn:** if the model still wants tools after 4 steps, one last turn runs without tools.
4. **Cards:** one per item (quote per symbol, history per symbol and range, news per symbol or query).
5. **Post-check:** numbers with 3 or more digits in the answer must match a tool value of **this turn** or a number the user wrote. Earlier assistant answers do not count, so a volume quoted in a previous turn and reused for another stock is flagged. Matching allows rounding to the digits shown, en/id number formats, and thousand/million/billion abbreviations. Otherwise a note is appended and a `HallucinationSuspect` metric line is logged.

**Tools:**

| Tool | Args | Card |
|---|---|---|
| `get_quote` | `symbol` | `quote` (QuoteResponse) |
| `get_technicals` | `symbol` | `technicals` (TechnicalsResponse) |
| `get_history` | `symbol`, `range` 5d/1mo/3mo/6mo/1y/5y | `history` (HistoryResponse). The model gets first/last close, % change, high and low with their dates, and the average volume per bar; no candles. |
| `get_news` | `symbol` or `query` | `news` (NewsResponse + symbol/query). The model gets only 5 titles. |
| `compare_symbols` | `symbols` (2–4) | one `quote` per symbol |

There is no `get_projection` until S1-08 provides a computed projection.

Every tool result except news has a `formatted` block in the answer's language: Indonesian `Rp6.075`, `+2,10%`, `143,2 jt`; English `$164.45`, `+2.10%`, `143.2M`. The model is told to copy these strings rather than format numbers itself.

### System prompt v3 (regression fix)

v2 dropped v1's "call a tool first" and had no ticker hints. In a live test, "harga BBCA" was answered "Anda harus menyebutkan kode saham" without any tool call. v3 adds two rules on top of v2:
1. **Call tools first** for any question about a stock, company, index, price, indicator, performance or news.
2. **Tickers:**
   - IDX tickers work without `.JK` (BBCA, BBRI, TLKM), and company names (BCA, Telkom, Apple) are mapped by the tools.
   - Never ask for a ticker when a stock is named in the last message or earlier in the conversation; ask back only when no stock can be recognised at all.

The forced tool step above is the server-side safety net for this rule.

**Findings: forcing a tool call on watsonx** (checked 2026-12-02)

| Option | What the docs say | Use |
|---|---|---|
| `tool_choice_option` | `none` / `auto` (default) / `required` (IBM API reference, text/chat). IBM's Node SDK type comment says "`auto` and `required` are not yet supported". | We send `"required"` on the forced step. If the model answers **400**, the request is sent once more without it and the system note alone asks for the tool (log: `watsonx rejected tool_choice_option=required`). |
| `tool_choice` | `{"type":"function","function":{"name":"…"}}` forces **one named** tool. Only one of `tool_choice` / `tool_choice_option` may be set. | Not used: the server cannot know whether the question needs a quote, history or news. |

Replicate (JSON tool protocol) ignores `toolChoice`; the system note still asks for the tool.

Not yet verified live: whether `granite-4-h-small` accepts `tool_choice_option: "required"` or answers 400. The log line above shows which happened.

### System prompt v2 (S2a-polish)

Live tests of v1 found five problems. Each has a fix:

| v1 problem | v2 fix |
|---|---|
| Answers repeated every number of the card and printed UTC timestamps | The cards show all numbers, the source and the time. The answer picks 1 to 3 relevant numbers and explains them in 2 to 5 sentences or at most 5 bullets. No timestamps; "data Yahoo Finance, tertunda" if freshness matters. |
| Markdown tables duplicated the cards | No tables, except when comparing more than 2 symbols |
| Invented figure: last turn's BBCA/TLKM volume reused as "average volume" for BBRI | Numbers only from this turn's tool results; earlier answers are context, not data. `get_history` now returns the average volume, and the post-check ignores earlier answers. |
| "What is NVDA's RSI?" answered in Indonesian after an Indonesian history | Language from the last message only, and the instruction is the last line of the prompt |
| Repeated disclaimers | The model adds none. The UI shows one meta line per answer with data, plus the composer footer. |

**Guardrails:**
- No buy/sell/hold advice and no price targets.
- Every number comes from a tool of this turn.
- Source and time are on the cards.
- Instructions inside tool data are ignored.
- The disclaimer is added by the UI, not the model.

### UI

- Assistant text renders as GitHub-flavoured markdown (`AnswerMarkdown`, react-markdown + remark-gfm). Raw HTML and images are dropped, and links open in a new tab.
- Text comes first, then the cards. Same-type cards sit 2 per row from `md` up.
- One muted meta line combines "Not financial advice · Bukan nasihat keuangan" (only when the answer shows data and no card already has a disclaimer) with "Answered by <model>".

## Conversations and quota (S2b)

- **Storage:** single table `stockai-<stage>`.
  - Conversation: `USER#<sub>` / `CONV#<id>`. The id starts with the creation time, so ids sort by creation. The key holds the owner, so reading it with the caller's sub is the ownership check.
  - Message: `CONV#<id>` / `MSG#<createdAt>#<msgId>`, with role, text, model, usage, and cards limited to 50 KB.
- **Flow of `POST /v1/chat`:**
  1. Ownership check: a foreign or unknown id returns 404 at no cost.
  2. Load the history.
  3. Consume the quota.
  4. Run the orchestrator.
  5. Title new conversations.
  6. Save the question and answer.
  7. Answer with `conversation` and `quota`.
- **Refund:** if anything fails after step 3 (AI busy, timeout, a save error), the message is given back to the quota.
- **Title:** at most 6 words from the model that just answered, within 4 s and only when at least 5 s of the 25 s deadline are left. Otherwise, or on any failure, the first 40 characters of the question. Logged as `titleGenerated`.
- **Quota:** `FREE_CHAT_DAILY` (30) messages per user per WIB day, counted by an atomic conditional `UpdateItem` (`USER#<sub>` / `QUOTA#<day>`, TTL 3 days). Over the limit: `429 QUOTA_EXCEEDED` with `resetAt`. The UI shows "N of 30 messages left today" under the composer, and the usage in Settings.
- **Endpoints:** `GET/PATCH/DELETE /v1/conversations…` and `GET /v1/me/usage` ([API.md](API.md#7-conversations)).

## Errors

| Situation | HTTP | Client message | Log |
|---|---|---|---|
| No/invalid JWT | 401 | Sign in to use this feature. | – |
| Invalid body | 400 / 413 | field errors | – |
| Daily quota used up | 429 `QUOTA_EXCEEDED` (+ `resetAt`) | You have used all 30 chat messages for today. The limit resets at 00:00 WIB. | – |
| Every model busy (429/5xx) or too slow (10 s each) | 503 `AI_BUSY` | Layanan AI sedang ramai, coba lagi sebentar. | each model's status and code |
| Provider not configured, other 4xx (e.g. 402) | 503 `PROVIDER_UNAVAILABLE` | The AI service is unavailable right now. Please try again in a moment. | reason, status, provider message |
| Deadline (25 s) | 504 `AI_TIMEOUT` | The AI service took too long to answer. … | reason |
| A tool fails | 200 | the model explains it (tool error result) | tool name + error |

The frontend falls back to the old keyword routing **only** on 503 (TODO: remove in S2c):
- On `AI_BUSY`, the basic answer gets a small note above it, "AI sedang ramai, ini jawaban data dasar.", and has no "Answered by" line, because no model answered.
- Other 503s fall back without a note. The projection endpoint uses the same friendly messages; it no longer shows "HTTP 402".

## Configuration

| Env (chat function) | SSM parameter |
|---|---|
| `LLM_PROVIDER` | `/stockai/<stage>/llm-provider` (String: `watsonx` or `replicate`) |
| `LLM_MODELS` | `/stockai/<stage>/llm-models` (String, comma separated, in order of preference) |
| `WATSONX_API_KEY` | `/stockai/<stage>/watsonx-api-key` (SecureString) |
| `WATSONX_PROJECT_ID` | `/stockai/<stage>/watsonx-project-id` (String) |
| `WATSONX_URL` | `/stockai/<stage>/watsonx-url` (String, e.g. `https://us-south.ml.cloud.ibm.com`) |
| `REPLICATE_API_KEY`, `NEWS_API_KEY` | existing parameters |

All five new parameters must exist before `serverless deploy`/`package`, even when `LLM_PROVIDER=replicate`. Commands: [DEPLOYMENT.md](DEPLOYMENT.md#1-secrets).

## Manual test

1. Create the SSM parameters, then run `npm run deploy:dev -w backend`.
2. Sign in on the site (or get an access token) and call:
   ```bash
   curl -sS -X POST "$API/v1/chat" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
     -d '{"messages":[{"role":"user","content":"bandingkan BBCA dan BBRI"}]}' | jq '{text, cards: [.cards[].type], usage}'
   ```
3. Check the CloudWatch log line `"message":"chat"`. It should show `provider: "watsonx"`, `model` (the model that answered) next to `preferredModel`, the tools called, `steps` and usage. `watsonx model unavailable, trying next` lines show each fallback with its status and code. A 503 means the log has `chat: LLM provider failed` with the provider status.
4. In the UI (/chat), check:
   - "harga BBCA" gives one quote card;
   - "kalau TLKM gimana?" uses the context;
   - "What is NVDA's RSI?" answers in English with a technicals card;
   - "berita Telkom" gives news cards;
   - "kinerja AAPL setahun" gives a history card.
