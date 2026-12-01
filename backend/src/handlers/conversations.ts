// Saved conversations of the signed-in user (Cognito JWT authorizer on every route):
//   GET    /v1/conversations?cursor=              newest first, 20 per page
//   GET    /v1/conversations/{id}/messages?cursor= latest 50, oldest first
//   PATCH  /v1/conversations/{id}                  { title }
//   DELETE /v1/conversations/{id}
// One function, routed by the HTTP API route key. Someone else's id answers 404, like a missing one.
import { ConversationIdSchema, RenameConversationRequestSchema } from '@stockai/shared';
import { z } from 'zod';
import { handler as httpHandler, notFound, unauthorized, type LambdaHandler } from '../lib/http';
import { deleteConversation, getMessages, listConversations, renameConversation } from '../services/conversations';

const CursorQuery = z.object({ cursor: z.string().max(2048).regex(/^[A-Za-z0-9_-]+$/, 'invalid cursor').optional() });
const IdPath = z.object({ id: ConversationIdSchema });

const user = (userId: string | null): string => {
  if (!userId) throw unauthorized('Sign in to use this feature.');
  return userId;
};

const list = httpHandler(async ({ userId, query }) => ({ body: await listConversations(user(userId), query.cursor) }), {
  querySchema: CursorQuery,
});

const messages = httpHandler(async ({ userId, params, query }) => ({ body: await getMessages(user(userId), params.id, query.cursor) }), {
  pathSchema: IdPath,
  querySchema: CursorQuery,
});

const rename = httpHandler(
  async ({ userId, params, body }) => ({ body: { conversation: await renameConversation(user(userId), params.id, body.title) } }),
  { pathSchema: IdPath, bodySchema: RenameConversationRequestSchema },
);

const remove = httpHandler(
  async ({ userId, params }) => {
    await deleteConversation(user(userId), params.id);
    return { body: { deleted: true } };
  },
  { pathSchema: IdPath },
);

const unknownRoute = httpHandler(async () => {
  throw notFound('Route not found');
});

const routes: Record<string, LambdaHandler> = {
  'GET /v1/conversations': list,
  'GET /v1/conversations/{id}/messages': messages,
  'PATCH /v1/conversations/{id}': rename,
  'DELETE /v1/conversations/{id}': remove,
};

export const handler: LambdaHandler = (event, context) => (routes[event?.routeKey ?? ''] ?? unknownRoute)(event, context);
