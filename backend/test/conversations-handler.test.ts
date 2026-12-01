import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound, type HttpEvent } from '../src/lib/http';

const svc = vi.hoisted(() => ({
  listConversations: vi.fn(), getMessages: vi.fn(), renameConversation: vi.fn(), deleteConversation: vi.fn(), chatUsage: vi.fn(),
}));
vi.mock('../src/services/conversations', () => svc);
vi.mock('../src/services/quota', () => ({ chatUsage: svc.chatUsage }));

import { handler } from '../src/handlers/conversations';
import { handler as usageHandler } from '../src/handlers/usage';

const CONV = '20261202101530123-1a2b3c4d';
const event = (routeKey: string, { id, query, body, auth = true }: { id?: string; query?: Record<string, string>; body?: unknown; auth?: boolean } = {}): HttpEvent => ({
  routeKey,
  rawPath: routeKey.split(' ')[1],
  pathParameters: id === undefined ? undefined : { id },
  queryStringParameters: query,
  body: body === undefined ? undefined : JSON.stringify(body),
  requestContext: { http: { method: routeKey.split(' ')[0] }, ...(auth ? { authorizer: { jwt: { claims: { sub: 'user-a' } } } } : {}) },
});
const parse = (res: { body: string }) => JSON.parse(res.body);

beforeEach(() => {
  Object.values(svc).forEach((f) => f.mockReset());
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('/v1/conversations routes', () => {
  it('require a signed-in user', async () => {
    for (const route of ['GET /v1/conversations', 'GET /v1/conversations/{id}/messages', 'PATCH /v1/conversations/{id}', 'DELETE /v1/conversations/{id}']) {
      const res = await handler(event(route, { id: CONV, body: { title: 't' }, auth: false }));
      expect(res.statusCode).toBe(401);
    }
    expect(Object.values(svc).every((f) => f.mock.calls.length === 0)).toBe(true);
  });

  it('list passes the caller and the cursor', async () => {
    svc.listConversations.mockResolvedValue({ conversations: [], nextCursor: null });
    const res = await handler(event('GET /v1/conversations', { query: { cursor: 'abc_-1' } }));
    expect(res.statusCode).toBe(200);
    expect(svc.listConversations).toHaveBeenCalledWith('user-a', 'abc_-1');
    expect((await handler(event('GET /v1/conversations', { query: { cursor: 'a b' } }))).statusCode).toBe(400);
  });

  it('messages, rename and delete validate the id and act as the caller', async () => {
    svc.getMessages.mockResolvedValue({ conversation: {}, messages: [], nextCursor: null });
    svc.renameConversation.mockResolvedValue({ id: CONV, title: 'Bank stocks' });
    svc.deleteConversation.mockResolvedValue(undefined);

    expect((await handler(event('GET /v1/conversations/{id}/messages', { id: CONV }))).statusCode).toBe(200);
    expect(svc.getMessages).toHaveBeenCalledWith('user-a', CONV, undefined);

    const renamed = await handler(event('PATCH /v1/conversations/{id}', { id: CONV, body: { title: '  Bank stocks ' } }));
    expect(parse(renamed)).toEqual({ conversation: { id: CONV, title: 'Bank stocks' } });
    expect(svc.renameConversation).toHaveBeenCalledWith('user-a', CONV, 'Bank stocks');

    expect(parse(await handler(event('DELETE /v1/conversations/{id}', { id: CONV })))).toEqual({ deleted: true });
    expect(svc.deleteConversation).toHaveBeenCalledWith('user-a', CONV);

    for (const bad of ['CONV#x', '../USER#user-b', '20261202101530123-ZZZZZZZZ']) {
      expect((await handler(event('DELETE /v1/conversations/{id}', { id: bad }))).statusCode).toBe(400);
    }
    expect((await handler(event('PATCH /v1/conversations/{id}', { id: CONV, body: { title: '' } }))).statusCode).toBe(400);
    expect((await handler(event('PATCH /v1/conversations/{id}', { id: CONV, body: { title: 'x'.repeat(81) } }))).statusCode).toBe(400);
  });

  it("someone else's conversation is a plain 404", async () => {
    svc.getMessages.mockRejectedValue(notFound('Conversation not found'));
    const res = await handler(event('GET /v1/conversations/{id}/messages', { id: CONV }));
    expect(res.statusCode).toBe(404);
    expect(parse(res).error).toEqual({ code: 'NOT_FOUND', message: 'Conversation not found' });
  });

  it('unknown routes are 404', async () => {
    expect((await handler(event('PUT /v1/conversations/{id}', { id: CONV }))).statusCode).toBe(404);
  });
});

describe('GET /v1/me/usage', () => {
  it("returns today's chat quota of the caller", async () => {
    svc.chatUsage.mockResolvedValue({ used: 4, limit: 30, resetAt: '2026-12-02T17:00:00.000Z' });
    const res = await usageHandler(event('GET /v1/me/usage'));
    expect(parse(res)).toEqual({ chat: { used: 4, limit: 30, resetAt: '2026-12-02T17:00:00.000Z' } });
    expect(svc.chatUsage).toHaveBeenCalledWith('user-a');
    expect((await usageHandler(event('GET /v1/me/usage', { auth: false }))).statusCode).toBe(401);
  });
});
