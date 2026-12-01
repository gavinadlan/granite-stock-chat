// Single entry point for calling the StockAI backend.
// Third-party APIs are NEVER called from the browser: keys would leak.
import { fetchAuthSession } from 'aws-amplify/auth';

const BASE_URL = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
const DEFAULT_TIMEOUT_MS = 30000;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function authHeader(): Promise<Record<string, string>> {
  try {
    const session = await fetchAuthSession();
    const token = session.tokens?.accessToken?.toString();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export function apiGet<T>(
  path: string,
  params: Record<string, string | undefined> = {},
  { timeoutMs = DEFAULT_TIMEOUT_MS }: { timeoutMs?: number } = {},
): Promise<T> {
  return request<T>('GET', path, params, undefined, timeoutMs);
}

/** JSON POST to our backend (e.g. /v1/chat). */
export function apiPost<T>(path: string, body: unknown, { timeoutMs = DEFAULT_TIMEOUT_MS }: { timeoutMs?: number } = {}): Promise<T> {
  return request<T>('POST', path, {}, body, timeoutMs);
}

export function apiDelete<T>(path: string): Promise<T> {
  return request<T>('DELETE', path, {}, undefined, DEFAULT_TIMEOUT_MS);
}

async function request<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  params: Record<string, string | undefined>,
  body: unknown,
  timeoutMs: number,
): Promise<T> {
  if (!BASE_URL) {
    throw new ApiError('VITE_API_URL is not configured', 'CONFIG', 0);
  }
  const query = new URLSearchParams(
    Object.entries(params).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1] !== ''),
  ).toString();
  const url = `${BASE_URL}${path}${query ? `?${query}` : ''}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    const headers: Record<string, string> = { Accept: 'application/json', ...(await authHeader()) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    res = await fetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
  } catch (err) {
    const timedOut = err instanceof DOMException && err.name === 'AbortError';
    throw new ApiError(timedOut ? 'The request timed out.' : 'Network error. Check your connection.', timedOut ? 'TIMEOUT' : 'NETWORK', 0);
  } finally {
    clearTimeout(timer);
  }

  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    // non-JSON body (e.g. gateway error page)
  }
  // The gateway's JWT authorizer answers 401/403 with a bare {"message"}; say what the user can do instead.
  if (res.status === 401) throw new ApiError('Your session has ended. Sign in again to use this feature.', 'UNAUTHORIZED', 401);
  if (res.status === 403) throw new ApiError('Your account does not have access to this feature.', 'FORBIDDEN', 403);
  if (!res.ok) {
    const err = (payload as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(err?.message || `Request failed (HTTP ${res.status})`, err?.code || 'HTTP_ERROR', res.status);
  }
  return payload as T;
}
