// Shared HTTP helpers for Lambda handlers (API Gateway HTTP API, payload format 2.0):
// validation, consistent JSON responses, auth by default and error handling that never leaks stack traces.
// CORS is answered by API Gateway (provider.httpApi.cors in serverless.yml); handlers add no CORS headers,
// because a second Access-Control-Allow-Origin makes browsers reject the response.
import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda';
import type { z } from 'zod';
import { getUserId } from './auth';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    /** machine-readable error code, e.g. "NOT_FOUND" */
    readonly code: string,
    /** safe, user-facing message */
    message: string,
    /** extra safe fields for the error body, e.g. { resetAt } with QUOTA_EXCEEDED */
    readonly details: Record<string, string | number> = {},
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new HttpError(400, 'BAD_REQUEST', message);
export const unauthorized = (message: string) => new HttpError(401, 'UNAUTHORIZED', message);
export const notFound = (message: string) => new HttpError(404, 'NOT_FOUND', message);
export const unavailable = (message: string) => new HttpError(503, 'PROVIDER_UNAVAILABLE', message);

// Friendly messages for LLM failures; provider details (status codes, 402, ...) are logged, never sent.
export const AI_UNAVAILABLE = 'The AI service is unavailable right now. Please try again in a moment.';
export const AI_TIMEOUT = 'The AI service took too long to answer. Please try again in a moment.';
export const AI_BUSY = 'Layanan AI sedang ramai, coba lagi sebentar.';

type Claims = Record<string, string | number | boolean | string[] | undefined>;

/** The parts of an HTTP API (v2) event we read. Header names arrive lowercase; paths have no stage prefix. */
export interface HttpEvent {
  headers?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined> | null;
  /** e.g. { id } for /v1/conversations/{id} */
  pathParameters?: Record<string, string | undefined> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
  rawPath?: string;
  /** e.g. "GET /v1/quote" */
  routeKey?: string;
  requestContext?: {
    http?: { method?: string; path?: string };
    /** Set by the Cognito JWT authorizer on protected routes. */
    authorizer?: { jwt?: { claims?: Claims } };
  };
}

type Headers = Record<string, string>;
export type HttpResult = APIGatewayProxyStructuredResultV2 & { statusCode: number; headers: Headers; body: string };

function json(statusCode: number, body: unknown, extraHeaders: Headers = {}): HttpResult {
  // Vary: responses may be cached by browsers and API Gateway adds origin-specific CORS headers.
  return { statusCode, headers: { 'Content-Type': 'application/json', Vary: 'Origin', ...extraHeaders }, body: JSON.stringify(body) };
}

export function log(level: 'info' | 'error', message: string, fields: Record<string, unknown> = {}): void {
  // Structured JSON logs (CloudWatch friendly). Never log secrets or tokens.
  console[level === 'error' ? 'error' : 'log'](JSON.stringify({ level, message, ...fields }));
}

function formatZodError(error: z.ZodError, root = 'query'): string {
  return error.issues.map((i) => `${i.path.length ? i.path.join('.') : root}: ${i.message}`).join('; ');
}

/** Largest JSON body accepted (bytes); API Gateway allows more, our routes never need it. */
export const MAX_BODY_BYTES = 64 * 1024;

function parseBody(event: HttpEvent): unknown {
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : event.body ?? '';
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  try {
    return JSON.parse(raw);
  } catch {
    throw badRequest('Request body must be valid JSON');
  }
}

export interface HandlerResult {
  status?: number;
  body: unknown;
  cacheSeconds?: number;
}

type QueryParams = Record<string, string | undefined>;

export type LambdaHandler = (event: HttpEvent, context?: Partial<Context>) => Promise<HttpResult>;

interface HandlerOptions<S, B, P> {
  querySchema?: S;
  /** Path parameters schema, e.g. z.object({ id: ConversationIdSchema }). */
  pathSchema?: P;
  /** JSON body schema (POST routes). Validated after auth, so an anonymous caller gets 401, not 400. */
  bodySchema?: B;
  /** Route without authorizer. Default false: the handler answers 401 unless API Gateway verified a user. */
  public?: boolean;
}

/** Wrap a handler function: auth (unless public), query validation, logging and safe error bodies. */
export function handler<
  S extends z.ZodTypeAny = z.ZodType<QueryParams>,
  B extends z.ZodTypeAny = z.ZodType<undefined>,
  P extends z.ZodTypeAny = z.ZodType<undefined>,
>(
  fn: (ctx: {
    event: HttpEvent;
    query: z.output<S>;
    body: z.output<B>;
    params: z.output<P>;
    requestId: string;
    userId: string | null;
  }) => Promise<HandlerResult>,
  options: HandlerOptions<S, B, P> = {},
): LambdaHandler {
  return async (event, context) => {
    const requestId = context?.awsRequestId || randomUUID();
    const started = Date.now();
    const route = event?.routeKey || event?.rawPath;
    try {
      const userId = options.public ? null : getUserId(event);
      const raw: QueryParams = event?.queryStringParameters ?? {};
      let query = raw as z.output<S>; // no schema: the raw query string map is the query
      if (options.querySchema) {
        const parsed = options.querySchema.safeParse(raw);
        if (!parsed.success) throw badRequest(formatZodError(parsed.error));
        query = parsed.data;
      }
      let params = undefined as z.output<P>; // no schema: handlers without path parameters never read them
      if (options.pathSchema) {
        const parsed = options.pathSchema.safeParse(event?.pathParameters ?? {});
        if (!parsed.success) throw badRequest(formatZodError(parsed.error, 'path'));
        params = parsed.data;
      }
      let body = undefined as z.output<B>; // no schema: handlers without a body never read it
      if (options.bodySchema) {
        const parsed = options.bodySchema.safeParse(parseBody(event));
        if (!parsed.success) throw badRequest(formatZodError(parsed.error, 'body'));
        body = parsed.data;
      }
      const result = await fn({ event, query, body, params, requestId, userId });
      const extra: Headers = result.cacheSeconds
        ? { 'Cache-Control': `public, max-age=${result.cacheSeconds}` }
        : { 'Cache-Control': 'no-store' };
      log('info', 'request', { requestId, route, status: result.status || 200, ms: Date.now() - started });
      return json(result.status || 200, result.body, extra);
    } catch (err) {
      if (err instanceof HttpError) {
        log(err.status >= 500 ? 'error' : 'info', 'request failed', {
          requestId, route, status: err.status, code: err.code, error: err.message, ms: Date.now() - started,
        });
        return json(err.status, { error: { code: err.code, message: err.message, ...err.details }, requestId });
      }
      const e = err instanceof Error ? err : undefined;
      log('error', 'unhandled error', { requestId, route, error: e?.message, stack: e?.stack });
      return json(500, { error: { code: 'INTERNAL', message: 'Internal server error' }, requestId });
    }
  };
}
