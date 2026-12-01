import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/lib/config';
import { handler, type HttpEvent } from '../src/lib/http';
import { SymbolQuerySchema, TimeframeSchema } from '../src/lib/validation';

// HTTP API payload format 2.0: lowercase headers, rawPath without stage, method under requestContext.http.
const event = (query: Record<string, string> | null, extra: Partial<HttpEvent> = {}): HttpEvent => ({
  rawPath: '/v1/quote',
  routeKey: 'GET /v1/quote',
  headers: { origin: 'https://stockai.gavinadlan.my.id' },
  queryStringParameters: query ?? undefined,
  requestContext: { http: { method: 'GET', path: '/v1/quote' } },
  ...extra,
});

describe('handler wrapper', () => {
  const h = handler(async ({ query }) => ({ body: { symbol: query.symbol } }), { querySchema: SymbolQuerySchema, public: true });

  it('validates and normalises the symbol', async () => {
    const res = await h(event({ symbol: ' bbca.jk ' }), {});
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).symbol).toBe('BBCA.JK');
  });
  it('rejects invalid symbols with 400', async () => {
    const res = await h(event({ symbol: 'AAPL;DROP' }), {});
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error.code).toBe('BAD_REQUEST');
  });
  it('leaves CORS to API Gateway: no Access-Control-* headers from the handler', async () => {
    const res = await h(event({ symbol: 'A' }), {});
    expect(Object.keys(res.headers).filter((k) => k.toLowerCase().startsWith('access-control-'))).toEqual([]);
    expect(res.headers.Vary).toBe('Origin');
  });
  it('never leaks stack traces', async () => {
    const boom = handler(async () => { throw new Error('secret internals'); }, { public: true });
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const res = await boom(event(null), { awsRequestId: 'req-1' });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('secret internals');
    expect(JSON.parse(res.body).requestId).toBe('req-1');
  });
});

describe('auth by default', () => {
  const fn = vi.fn(async ({ userId }: { userId: string | null }) => ({ body: { userId } }));
  const protectedHandler = handler(fn);
  const withClaims = (claims: Record<string, string>) => event(null, { requestContext: { http: { method: 'GET' }, authorizer: { jwt: { claims } } } });

  it('passes the verified Cognito sub to the handler', async () => {
    const res = await protectedHandler(withClaims({ sub: 'user-123', client_id: 'abc' }), {});
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ userId: 'user-123' });
  });
  it('answers 401 without claims (route deployed without authorizer) and never runs the handler', async () => {
    fn.mockClear();
    for (const e of [event(null), withClaims({}), withClaims({ sub: '' })]) {
      const res = await protectedHandler(e, {});
      expect(res.statusCode).toBe(401);
      expect(JSON.parse(res.body).error).toEqual({ code: 'UNAUTHORIZED', message: 'Sign in to use this feature.' });
    }
    expect(fn).not.toHaveBeenCalled();
  });
  it('public routes run without a user', async () => {
    const res = await handler(fn, { public: true })(event(null), {});
    expect(JSON.parse(res.body)).toEqual({ userId: null });
  });
});

describe('timeframe', () => {
  it('accepts long and short forms', () => {
    expect(TimeframeSchema.parse('1 week')).toBe('1w');
    expect(TimeframeSchema.parse('3m')).toBe('3m');
    expect(TimeframeSchema.safeParse('5y').success).toBe(false);
  });
});

describe('config', () => {
  it('treats empty secrets as missing', () => {
    const c = loadConfig({ STAGE: 'dev', NEWS_API_KEY: '', TABLE_NAME: '' });
    expect(c.NEWS_API_KEY).toBeUndefined();
    expect(c.TABLE_NAME).toBeUndefined();
    expect(c.LLM_MODEL).toBe('ibm-granite/granite-3.3-8b-instruct');
  });
  it('fails fast without leaking values', () => {
    expect(() => loadConfig({ NEWS_API_KEY: 123 as unknown as string })).toThrow('Invalid environment configuration: STAGE, NEWS_API_KEY');
  });
});
