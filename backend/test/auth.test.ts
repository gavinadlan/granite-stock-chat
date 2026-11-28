import { describe, expect, it } from 'vitest';
import { getUserId } from '../src/lib/auth';
import { HttpError } from '../src/lib/http';
import { handler as projection } from '../src/handlers/projection';

const claims = (c: Record<string, string> | undefined) => ({ requestContext: { authorizer: c && { jwt: { claims: c } } } });

describe('getUserId', () => {
  it('reads sub from the JWT authorizer claims', () => {
    expect(getUserId(claims({ sub: 'abc-123', client_id: 'client', token_use: 'access' }))).toBe('abc-123');
  });
  it.each([
    ['no event', undefined],
    ['no authorizer', claims(undefined)],
    ['no sub', claims({ client_id: 'client' })],
    ['empty sub', claims({ sub: '' })],
  ])('throws an honest 401 with %s', (_, e) => {
    try {
      getUserId(e);
      throw new Error('expected 401');
    } catch (err) {
      expect(err).toBeInstanceOf(HttpError);
      expect(err).toMatchObject({ status: 401, code: 'UNAUTHORIZED', message: 'Sign in to use this feature.' });
    }
  });
});

describe('projection handler', () => {
  it('is protected: 401 before any quote or LLM call without a verified user', async () => {
    const res = await projection({ rawPath: '/v1/projection', queryStringParameters: { symbol: 'AAPL' }, headers: {} }, {});
    expect(res.statusCode).toBe(401);
    expect(res.body).not.toMatch(/stack|token/i);
  });
});
