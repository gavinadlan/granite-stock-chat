import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/lib/config';
import { createProvider } from '../src/llm';
import { transcript } from '../src/llm/replicate';
import { REPAIR_PROMPT, completeWithJsonTools, parseArguments, parseToolReply } from '../src/llm/tool-calls';
import { LLMError, type LLMRequest } from '../src/llm/types';
import { API_VERSION, createWatsonx } from '../src/llm/watsonx';

const usage = { inputTokens: 1, outputTokens: 1 };
const req = (extra: Partial<LLMRequest> = {}): LLMRequest => ({
  system: 'sys',
  messages: [{ role: 'user', content: 'price of AAPL?' }],
  tools: [{ name: 'get_quote', description: 'Quote', parameters: { type: 'object' } }],
  maxTokens: 100,
  temperature: 0,
  ...extra,
});

describe('parseToolReply (JSON protocol)', () => {
  it('reads tool_calls, also inside a ```json fence', () => {
    for (const text of [
      '{"tool_calls":[{"name":"get_quote","arguments":{"symbol":"AAPL"}}]}',
      '```json\n{"tool_calls":[{"name":"get_quote","arguments":{"symbol":"AAPL"}}]}\n```',
    ]) {
      const r = parseToolReply(text);
      expect(r.kind).toBe('tools');
      if (r.kind === 'tools') expect(r.calls.map((c) => [c.name, c.arguments])).toEqual([['get_quote', { symbol: 'AAPL' }]]);
    }
  });
  it("reads Granite's <tool_call> tags, several calls and string arguments", () => {
    const r = parseToolReply('<tool_call>{"name":"get_quote","arguments":"{\\"symbol\\":\\"BBCA\\"}"}</tool_call>\n<tool_call>{"name":"get_quote","arguments":{"symbol":"BBRI"}}</tool_call>');
    expect(r.kind === 'tools' && r.calls.map((c) => c.arguments.symbol)).toEqual(['BBCA', 'BBRI']);
    if (r.kind === 'tools') expect(new Set(r.calls.map((c) => c.id)).size).toBe(2);
  });
  it('treats {"final":true,"answer"} and plain prose as the final answer', () => {
    expect(parseToolReply('{"final":true,"answer":"Done."}')).toEqual({ kind: 'final', text: 'Done.' });
    expect(parseToolReply('AAPL is up today.')).toEqual({ kind: 'final', text: 'AAPL is up today.' });
  });
  it('flags broken JSON as invalid', () => {
    expect(parseToolReply('{"tool_calls":[{"name":"get_quote","arguments":{"symbol":')).toEqual({ kind: 'invalid' });
    expect(parseToolReply('{"tool_calls":[{"arguments":{}}]}')).toEqual({ kind: 'invalid' });
    expect(parseToolReply('<tool_call>{oops}</tool_call>')).toEqual({ kind: 'invalid' });
  });
  it('parseArguments accepts objects and JSON strings only', () => {
    expect(parseArguments('{"symbol":"AAPL"}')).toEqual({ symbol: 'AAPL' });
    expect(parseArguments(undefined)).toEqual({});
    expect(parseArguments('not json')).toBeNull();
    expect(parseArguments('[1]')).toBeNull();
  });
});

describe('completeWithJsonTools (repair)', () => {
  it('re-prompts once when the JSON is broken, then uses the repaired reply', async () => {
    const complete = vi.fn()
      .mockResolvedValueOnce({ text: '{"tool_calls":[{"name":"get_quote"', usage })
      .mockResolvedValueOnce({ text: '{"tool_calls":[{"name":"get_quote","arguments":{"symbol":"AAPL"}}]}', usage });
    const r = await completeWithJsonTools(complete, req());
    expect(r.toolCalls?.[0]).toMatchObject({ name: 'get_quote', arguments: { symbol: 'AAPL' } });
    expect(r.usage).toEqual({ inputTokens: 2, outputTokens: 2 });
    expect(complete.mock.calls[0][0]).toContain('{"tool_calls"');
    expect(complete.mock.calls[1][1].at(-1)).toEqual({ role: 'user', content: REPAIR_PROMPT });
  });
  it('gives up after one repair: no text, no tool calls', async () => {
    const complete = vi.fn().mockResolvedValue({ text: '{broken', usage });
    const r = await completeWithJsonTools(complete, req());
    expect(complete).toHaveBeenCalledTimes(2);
    expect(r.text).toBeUndefined();
    expect(r.toolCalls).toBeUndefined();
  });
  it('without tools the reply is plain text', async () => {
    const complete = vi.fn().mockResolvedValue({ text: 'Hello', usage });
    expect((await completeWithJsonTools(complete, req({ tools: undefined }))).text).toBe('Hello');
  });
});

describe('replicate transcript', () => {
  it('flattens user, assistant tool calls and tool results', () => {
    const t = transcript([
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_quote', arguments: { symbol: 'AAPL' } }] },
      { role: 'tool', toolCallId: 'c1', name: 'get_quote', content: '<tool_result>{}</tool_result>' },
    ]);
    expect(t).toContain('User: Hi');
    expect(t).toContain('"tool_calls":[{"name":"get_quote"');
    expect(t).toContain('Tool result (get_quote):');
    expect(t.endsWith('Assistant:')).toBe(true);
  });
});

// ---- watsonx --------------------------------------------------------------------------------

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const tokenBody = (expiration: number) => ({ access_token: `tok-${expiration}`, expiration, expires_in: 3600 });
const chatBody = (message: Record<string, unknown>) => ({
  choices: [{ message: { role: 'assistant', ...message }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 12, completion_tokens: 3 },
});

function setup(now: { t: number }) {
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    void init;
    if (String(url).includes('iam.cloud.ibm.com')) return jsonResponse(tokenBody(Math.floor(now.t / 1000) + 3600));
    return jsonResponse(chatBody({ content: 'ok' }));
  });
  const llm = createWatsonx({
    apiKey: 'key', projectId: 'proj', url: 'https://us-south.ml.cloud.ibm.com/', models: ['ibm/granite-4-h-small'],
    fetch: fetchMock as unknown as typeof fetch, now: () => now.t,
  });
  const iamCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('iam')).length;
  return { llm, fetchMock, iamCalls };
}

describe('watsonx provider', () => {
  it('exchanges the API key for an IAM token and reuses it until 5 minutes before expiry', async () => {
    const now = { t: 1_000_000_000_000 };
    const { llm, fetchMock, iamCalls } = setup(now);
    await llm.chat(req());
    await llm.chat(req());
    expect(iamCalls()).toBe(1);

    const [iamUrl, iamInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(iamUrl).toBe('https://iam.cloud.ibm.com/identity/token');
    expect(String(iamInit.body)).toContain('grant_type=urn%3Aibm%3Aparams%3Aoauth%3Agrant-type%3Aapikey');

    now.t += 54 * 60 * 1000; // 6 minutes left: still cached
    await llm.chat(req());
    expect(iamCalls()).toBe(1);
    now.t += 2 * 60 * 1000; // 4 minutes left: refresh
    await llm.chat(req());
    expect(iamCalls()).toBe(2);
  });

  it('sends model, project, system prompt and native tools to /ml/v1/text/chat', async () => {
    const { llm, fetchMock } = setup({ t: 1_000_000_000_000 });
    await llm.chat(req({
      messages: [
        { role: 'user', content: 'AAPL?' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_quote', arguments: { symbol: 'AAPL' } }] },
        { role: 'tool', toolCallId: 'c1', name: 'get_quote', content: 'data' },
      ],
    }));
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe(`https://us-south.ml.cloud.ibm.com/ml/v1/text/chat?version=${API_VERSION}`);
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^Bearer tok-/);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model_id: 'ibm/granite-4-h-small', project_id: 'proj', max_completion_tokens: 100 });
    expect(body.tools[0]).toEqual({ type: 'function', function: { name: 'get_quote', description: 'Quote', parameters: { type: 'object' } } });
    expect(body.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(body.messages[2].tool_calls[0]).toEqual({ id: 'c1', type: 'function', function: { name: 'get_quote', arguments: '{"symbol":"AAPL"}' } });
    expect(body.messages[3]).toEqual({ role: 'tool', tool_call_id: 'c1', content: 'data' });
  });

  it('sends tool_choice_option "required" when asked, and retries once without it if the model rejects it (400)', async () => {
    const { llm, fetchMock } = setup({ t: 1_000_000_000_000 });
    const bodies: Record<string, unknown>[] = [];
    fetchMock.mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('iam')) return jsonResponse(tokenBody(2_000_000_000));
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      return body.tool_choice_option ? jsonResponse({ errors: [{ code: 'invalid_request' }] }, 400) : jsonResponse(chatBody({ content: 'ok' }));
    });
    vi.spyOn(console, 'log').mockImplementationOnce(() => {});
    const r = await llm.chat(req({ toolChoice: 'required' }));
    expect(bodies.map((b) => b.tool_choice_option)).toEqual(['required', undefined]);
    expect(r.text).toBe('ok');

    bodies.length = 0;
    await llm.chat(req({ toolChoice: 'required', tools: undefined }));
    expect(bodies.map((b) => b.tool_choice_option)).toEqual([undefined]);
  });

  it('parses native tool_calls (arguments as a JSON string) and usage', async () => {
    const { llm, fetchMock } = setup({ t: 1_000_000_000_000 });
    fetchMock.mockImplementation(async (url: string | URL | Request) =>
      String(url).includes('iam')
        ? jsonResponse(tokenBody(2_000_000_000))
        : jsonResponse(chatBody({ content: null, tool_calls: [{ id: 'x1', type: 'function', function: { name: 'get_quote', arguments: '{"symbol":"BBCA"}' } }] })),
    );
    const r = await llm.chat(req());
    expect(r.toolCalls).toEqual([{ id: 'x1', name: 'get_quote', arguments: { symbol: 'BBCA' } }]);
    expect(r.usage).toEqual({ inputTokens: 12, outputTokens: 3 });
  });

  it('falls back to <tool_call> text when the model writes calls as content', async () => {
    const { llm, fetchMock } = setup({ t: 1_000_000_000_000 });
    fetchMock.mockImplementation(async (url: string | URL | Request) =>
      String(url).includes('iam')
        ? jsonResponse(tokenBody(2_000_000_000))
        : jsonResponse(chatBody({ content: '<tool_call>{"name":"get_news","arguments":{"symbol":"TLKM"}}</tool_call>' })),
    );
    expect((await llm.chat(req())).toolCalls?.[0]).toMatchObject({ name: 'get_news', arguments: { symbol: 'TLKM' } });
  });

  it('turns HTTP errors and aborts into LLMError (status kept for logs)', async () => {
    const { llm, fetchMock } = setup({ t: 1_000_000_000_000 });
    fetchMock.mockImplementation(async (url: string | URL | Request) => (String(url).includes('iam') ? jsonResponse(tokenBody(2_000_000_000)) : jsonResponse({}, 402)));
    await expect(llm.chat(req())).rejects.toMatchObject({ reason: 'http', status: 402 });

    fetchMock.mockImplementation(async () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); });
    // The request deadline (caller's signal) has passed: a timeout, not a model to skip.
    await expect(createWatsonx({ apiKey: 'k', projectId: 'p', url: 'https://x', models: ['m'], fetch: fetchMock as unknown as typeof fetch }).chat(req({ signal: AbortSignal.abort() })))
      .rejects.toMatchObject({ reason: 'timeout' });
  });
});

describe('watsonx model fallback', () => {
  const MODELS = ['ibm/granite-4-h-small', 'meta-llama/llama-3-3-70b-instruct', 'mistralai/mistral-small-3-1-24b-instruct-2503'];
  const busy = () => jsonResponse({ errors: [{ code: 'consumption_limit_reached', message: 'limit' }], status_code: 429 }, 429);

  /** Chat replies per model id; IAM always succeeds. Returns the model ids in call order. */
  type Responder = () => Response | 'hang';
  function fallbackSetup(byModel: Record<string, Responder>, modelTimeoutMs?: number) {
    const asked: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('iam')) return jsonResponse(tokenBody(2_000_000_000));
      const model = JSON.parse(String(init?.body)).model_id as string;
      asked.push(model);
      const reply = byModel[model]();
      if (reply !== 'hang') return reply;
      // A model that never answers: settles only when the request's signal aborts, like fetch.
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    });
    const llm = createWatsonx({
      apiKey: 'k', projectId: 'p', url: 'https://x', models: MODELS, fetch: fetchMock as unknown as typeof fetch, now: () => 1_000_000_000_000, modelTimeoutMs,
    });
    return { llm, asked };
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('moves to the next model on 429 and on 5xx, in list order, once each', async () => {
    const { llm, asked } = fallbackSetup({
      [MODELS[0]]: busy,
      [MODELS[1]]: () => jsonResponse({ errors: [{ code: 'internal' }] }, 503),
      [MODELS[2]]: () => jsonResponse(chatBody({ content: 'ok' })),
    });
    const r = await llm.chat(req());
    expect(asked).toEqual(MODELS);
    expect(r).toMatchObject({ text: 'ok', model: MODELS[2] });
  });

  it('answers with the first model that works and reports it', async () => {
    const { llm, asked } = fallbackSetup({ [MODELS[0]]: busy, [MODELS[1]]: () => jsonResponse(chatBody({ content: 'ok' })), [MODELS[2]]: busy });
    expect((await llm.chat(req())).model).toBe(MODELS[1]);
    expect(asked).toEqual(MODELS.slice(0, 2));
  });

  it('starts at the hinted model so a busy model is not asked again in the same request', async () => {
    const { llm, asked } = fallbackSetup({ [MODELS[0]]: busy, [MODELS[1]]: () => jsonResponse(chatBody({ content: 'ok' })), [MODELS[2]]: busy });
    await llm.chat(req({ model: MODELS[1] }));
    expect(asked).toEqual([MODELS[1]]);
    await llm.chat(req({ model: 'unknown-model' }));
    expect(asked.slice(1)).toEqual(MODELS.slice(0, 2));
  });

  it('moves on when one model is too slow (per-model timeout)', async () => {
    const { llm, asked } = fallbackSetup({ [MODELS[0]]: () => 'hang', [MODELS[1]]: () => jsonResponse(chatBody({ content: 'ok' })), [MODELS[2]]: busy }, 20);
    const r = await llm.chat(req({ signal: AbortSignal.timeout(5_000) }));
    expect(r.model).toBe(MODELS[1]);
    expect(asked).toEqual(MODELS.slice(0, 2));
  });

  it('every model slow or busy is "busy" (503), not a crash', async () => {
    const { llm, asked } = fallbackSetup({ [MODELS[0]]: () => 'hang', [MODELS[1]]: busy, [MODELS[2]]: () => 'hang' }, 20);
    const err = await llm.chat(req({ signal: AbortSignal.timeout(5_000) })).catch((e: unknown) => e);
    expect(err).toMatchObject({ reason: 'busy' });
    expect((err as Error).message).toMatch(/granite-4-h-small: timeout; .*llama.*: HTTP 429 consumption_limit_reached; .*mistral.*: timeout/);
    expect(asked).toEqual(MODELS);
  });

  it('stops at the total deadline without trying the remaining models', async () => {
    const { llm, asked } = fallbackSetup({ [MODELS[0]]: () => 'hang', [MODELS[1]]: () => jsonResponse(chatBody({ content: 'ok' })), [MODELS[2]]: busy }, 5_000);
    await expect(llm.chat(req({ signal: AbortSignal.timeout(30) }))).rejects.toMatchObject({ reason: 'timeout' });
    expect(asked).toEqual([MODELS[0]]);
  });

  it('throws LLMError busy when every model is busy', async () => {
    const { llm, asked } = fallbackSetup({ [MODELS[0]]: busy, [MODELS[1]]: busy, [MODELS[2]]: () => jsonResponse({}, 500) });
    const err = await llm.chat(req()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LLMError);
    expect(err).toMatchObject({ reason: 'busy' });
    expect((err as Error).message).toContain('consumption_limit_reached');
    expect(asked).toEqual(MODELS);
  });

  it('does not fall back on other client errors (400, 402, 404)', async () => {
    for (const status of [400, 402, 404]) {
      const { llm, asked } = fallbackSetup({ [MODELS[0]]: () => jsonResponse({}, status), [MODELS[1]]: () => jsonResponse(chatBody({ content: 'ok' })), [MODELS[2]]: busy });
      await expect(llm.chat(req())).rejects.toMatchObject({ reason: 'http', status });
      expect(asked).toEqual([MODELS[0]]);
    }
  });

  it('logs system.warnings once per model and never puts them in the answer', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const withWarning = () => jsonResponse({ ...chatBody({ content: 'Jawaban.' }), system: { warnings: [{ message: 'This model is a Non-IBM Product governed by a third-party license' }] } });
    const { llm } = fallbackSetup({ [MODELS[0]]: busy, [MODELS[1]]: withWarning, [MODELS[2]]: busy });
    const first = await llm.chat(req());
    await llm.chat(req());
    expect(first.text).toBe('Jawaban.');
    expect(log.mock.calls.filter(([line]) => String(line).includes('watsonx system warnings'))).toHaveLength(1);
  });
});

describe('createProvider', () => {
  it('picks the provider from LLM_PROVIDER and fails clearly without credentials', () => {
    expect(() => createProvider(loadConfig({ STAGE: 't' }))).toThrow(LLMError);
    expect(createProvider(loadConfig({ STAGE: 't', WATSONX_API_KEY: 'k', WATSONX_PROJECT_ID: 'p', WATSONX_URL: 'https://us-south.ml.cloud.ibm.com' })).name).toBe('watsonx');
    expect(createProvider(loadConfig({ STAGE: 't', LLM_PROVIDER: 'replicate', REPLICATE_API_KEY: 'r' })).name).toBe('replicate');
    expect(() => loadConfig({ STAGE: 't', LLM_PROVIDER: 'openai' })).toThrow(/LLM_PROVIDER/);
  });
  it('reads LLM_MODELS as an ordered, comma separated list with Granite as the default', () => {
    expect(loadConfig({ STAGE: 't', LLM_MODELS: ' ibm/granite-4-h-small, meta-llama/llama-3-3-70b-instruct ,,' }).LLM_MODELS)
      .toEqual(['ibm/granite-4-h-small', 'meta-llama/llama-3-3-70b-instruct']);
    expect(loadConfig({ STAGE: 't' }).LLM_MODELS).toEqual(['ibm/granite-4-h-small']);
    expect(loadConfig({ STAGE: 't', LLM_MODELS: '' }).LLM_MODELS).toEqual(['ibm/granite-4-h-small']);
  });
});
