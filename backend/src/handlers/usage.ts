// GET /v1/me/usage: today's chat quota of the signed-in user (Cognito JWT authorizer).
import type { UsageResponse } from '@stockai/shared';
import { handler as httpHandler, unauthorized } from '../lib/http';
import { chatUsage } from '../services/quota';

export const handler = httpHandler(async ({ userId }) => {
  if (!userId) throw unauthorized('Sign in to use this feature.');
  const body: UsageResponse = { chat: await chatUsage(userId) };
  return { body };
});
