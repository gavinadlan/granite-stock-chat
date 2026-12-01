// IBM watsonx.ai chat client (plain fetch, no SDK). Main chat provider.
// Auth: the API key is exchanged for an IAM bearer token, cached in memory until 5 minutes before it expires.
// Chat: POST {url}/ml/v1/text/chat with native tool calling (`tools` / `tool_calls`); see docs/AI.md.
// Models are tried in order: a 429 (e.g. "consumption_limit_reached" on the shared free Granite pool) or a 5xx
// moves on to the next model, never back to one that failed. So does a model that takes longer than
// `modelTimeoutMs`. The caller's signal bounds the total time (25 s per chat request).
import { log } from '../lib/http';
import { parseArguments, parseToolReply } from './tool-calls';
import { LLMError, type LLMMessage, type LLMProvider, type LLMRequest, type LLMResponse, type ToolCall } from './types';

const IAM_URL = 'https://iam.cloud.ibm.com/identity/token';
// API version date sent as ?version=. Same default as IBM's Node SDK at the time of writing (docs/AI.md).
export const API_VERSION = '2026-10-28';
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
// Longest wait for one model on one step before trying the next; the request deadline still applies.
export const MODEL_TIMEOUT_MS = 10_000;

export interface WatsonxOptions {
  apiKey: string;
  projectId: string;
  url: string;
  /** Models in order of preference; at least one. */
  models: string[];
  fetch?: typeof fetch;
  now?: () => number;
  /** Per-model, per-step time limit (default MODEL_TIMEOUT_MS). */
  modelTimeoutMs?: number;
}

interface WxToolCall {
  id?: string;
  function?: { name?: string; arguments?: unknown };
}

interface WxResponse {
  choices?: { message?: { content?: string | null; tool_calls?: WxToolCall[] }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  /** e.g. license notices for non-IBM models. Logged once per model, never shown to users. */
  system?: { warnings?: { message?: string; id?: string }[] };
}

/** Statuses that mean "this model cannot answer right now, another one might". */
const tryNextModel = (status: number) => status === 429 || status >= 500;

const isAbort = (err: unknown) => err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');

function toWxMessages(system: string, messages: LLMMessage[]): unknown[] {
  return [
    { role: 'system', content: system },
    ...messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          ...(m.content ? { content: m.content } : {}),
          tool_calls: m.toolCalls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        };
      }
      return { role: m.role, content: m.content };
    }),
  ];
}

export function createWatsonx(opts: WatsonxOptions): LLMProvider {
  if (!opts.models.length) throw new LLMError('config', 'watsonx needs at least one model');
  const doFetch = opts.fetch ?? fetch;
  const warned = new Set<string>();
  const now = opts.now ?? Date.now;
  const base = opts.url.replace(/\/+$/, '');
  let token: { value: string; refreshAt: number } | null = null;

  async function getToken(signal?: AbortSignal): Promise<string> {
    if (token && now() < token.refreshAt) return token.value;
    const res = await doFetch(IAM_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'urn:ibm:params:oauth:grant-type:apikey', apikey: opts.apiKey }).toString(),
      signal,
    });
    if (!res.ok) throw new LLMError('http', `IBM IAM token request failed (HTTP ${res.status})`, res.status);
    const body = (await res.json()) as { access_token?: string; expiration?: number; expires_in?: number };
    if (!body.access_token) throw new LLMError('bad_response', 'IBM IAM response has no access_token');
    // `expiration` is epoch seconds; fall back to expires_in (seconds from now), then to one hour.
    const expiresAt = body.expiration ? body.expiration * 1000 : now() + (body.expires_in ?? 3600) * 1000;
    token = { value: body.access_token, refreshAt: expiresAt - TOKEN_MARGIN_MS };
    return token.value;
  }

  async function callModel(model: string, req: LLMRequest): Promise<Response> {
    const required = req.toolChoice === 'required' && !!req.tools?.length;
    const res = await callModelOnce(model, req, required);
    if (res.status !== 400 || !required) return res;
    // tool_choice_option "required" is documented, but IBM's SDK notes it as not yet supported everywhere:
    // if this model rejects it, ask once more without it (the orchestrator's system note still asks for a tool).
    log('info', 'watsonx rejected tool_choice_option=required, retrying without', { model });
    return callModelOnce(model, req, false);
  }

  async function callModelOnce(model: string, req: LLMRequest, required: boolean): Promise<Response> {
    const send = async (accessToken: string) =>
      doFetch(`${base}/ml/v1/text/chat?version=${API_VERSION}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          model_id: model,
          project_id: opts.projectId,
          messages: toWxMessages(req.system, req.messages),
          ...(req.tools?.length
            ? { tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) }
            : {}),
          ...(required ? { tool_choice_option: 'required' } : {}),
          max_completion_tokens: req.maxTokens,
          temperature: req.temperature,
        }),
        signal: req.signal,
      });
    const res = await send(await getToken(req.signal));
    if (res.status !== 401) return res;
    // Token revoked or clock skew: fetch a fresh one once.
    token = null;
    return send(await getToken(req.signal));
  }

  function toResponse(model: string, body: WxResponse): LLMResponse {
    const warnings = body.system?.warnings ?? [];
    if (warnings.length && !warned.has(model)) {
      warned.add(model);
      log('info', 'watsonx system warnings', { model, warnings: warnings.map((w) => w.message ?? w.id) });
    }
    const message = body.choices?.[0]?.message;
    if (!message) throw new LLMError('bad_response', `watsonx response from ${model} has no choices`);
    const usage = { inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0 };

    if (message.tool_calls?.length) {
      const toolCalls: ToolCall[] = [];
      for (const c of message.tool_calls) {
        const args = parseArguments(c.function?.arguments);
        // A call with broken arguments is passed on with an empty object; tool validation then reports it to the model.
        if (c.function?.name) toolCalls.push({ id: c.id || `call_${toolCalls.length}`, name: c.function.name, arguments: args ?? {} });
      }
      if (toolCalls.length) return { toolCalls, text: message.content || undefined, usage, model };
    }
    // Some models write calls as text (<tool_call>{...}</tool_call>) instead of tool_calls.
    const parsed = parseToolReply(message.content ?? '');
    if (parsed.kind === 'tools') return { toolCalls: parsed.calls, usage, model };
    return { text: parsed.kind === 'final' ? parsed.text : undefined, usage, model };
  }

  async function chat(req: LLMRequest): Promise<LLMResponse> {
    // Start at the model that answered the previous step of this request, so a failed model is not retried.
    const from = Math.max(0, req.model ? opts.models.indexOf(req.model) : 0);
    const failures: string[] = [];
    try {
      for (const model of opts.models.slice(from)) {
        const timer = AbortSignal.timeout(opts.modelTimeoutMs ?? MODEL_TIMEOUT_MS);
        const signal = req.signal ? AbortSignal.any([req.signal, timer]) : timer;
        let res: Response;
        let body: WxResponse | undefined;
        try {
          res = await callModel(model, { ...req, signal });
          if (res.ok) body = (await res.json()) as WxResponse;
        } catch (err) {
          // Only this model's timer fired: the request deadline has time left, so try the next model.
          if (isAbort(err) && !req.signal?.aborted) {
            failures.push(`${model}: timeout`);
            log('info', 'watsonx model unavailable, trying next', { model, status: 'timeout' });
            continue;
          }
          throw err;
        }
        if (body) return toResponse(model, body);
        const code = await errorCode(res);
        if (!tryNextModel(res.status)) throw new LLMError('http', `watsonx ${model} failed (HTTP ${res.status}${code ? ` ${code}` : ''})`, res.status);
        failures.push(`${model}: HTTP ${res.status}${code ? ` ${code}` : ''}`);
        log('info', 'watsonx model unavailable, trying next', { model, status: res.status, code });
      }
      throw new LLMError('busy', `all watsonx models failed (${failures.join('; ')})`, 429);
    } catch (err) {
      if (err instanceof LLMError) throw err;
      if (isAbort(err)) {
        throw new LLMError('timeout', `watsonx request aborted (deadline)${failures.length ? ` after ${failures.join('; ')}` : ''}`);
      }
      throw new LLMError('http', `watsonx request failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
  }

  return { name: 'watsonx', model: opts.models[0], chat };
}

/** watsonx error code from the body, e.g. "consumption_limit_reached"; for logs only. */
async function errorCode(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { errors?: { code?: string }[]; code?: string };
    return body.errors?.[0]?.code ?? body.code;
  } catch {
    return undefined;
  }
}
