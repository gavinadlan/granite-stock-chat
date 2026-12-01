// Identity of the caller on protected routes. API Gateway's Cognito JWT authorizer has already checked
// the token (signature, exp, iss, aud/client_id); we only read the verified claims it passes on.
import { unauthorized, type HttpEvent } from './http';

/** Cognito user id (`sub`) of the verified caller; 401 when the request carries no verified user. */
export function getUserId(event: HttpEvent | undefined): string {
  const sub = event?.requestContext?.authorizer?.jwt?.claims?.sub;
  if (typeof sub !== 'string' || !sub) throw unauthorized('Sign in to use this feature.');
  return sub;
}
