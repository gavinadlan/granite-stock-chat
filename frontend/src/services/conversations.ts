// Saved conversations and the daily chat quota of the signed-in user (backend S2b).
import type { ConversationListResponse, MessagesResponse, StoredMessage, UsageResponse } from '@stockai/shared';
import type { ChatMessage } from './stockMarketAPI';
import { apiDelete, apiGet } from './apiClient';

export const listConversations = (cursor?: string) => apiGet<ConversationListResponse>('/v1/conversations', { cursor });

export const getConversationMessages = (id: string) => apiGet<MessagesResponse>(`/v1/conversations/${encodeURIComponent(id)}/messages`);

export const deleteConversation = (id: string) => apiDelete<{ deleted: true }>(`/v1/conversations/${encodeURIComponent(id)}`);

export const getUsage = () => apiGet<UsageResponse>('/v1/me/usage');

/** A saved message as a chat bubble; assistant answers keep their cards and model. */
export function toChatMessage(m: StoredMessage): ChatMessage {
  const omitted = m.cardsOmitted
    ? `${m.cardsOmitted} data card${m.cardsOmitted > 1 ? 's' : ''} from this answer ${m.cardsOmitted > 1 ? 'were' : 'was'} not saved.`
    : undefined;
  return {
    id: m.id,
    content: m.text,
    isUser: m.role === 'user',
    timestamp: new Date(m.createdAt),
    ...(m.role === 'assistant' ? { cards: m.cards ?? [], model: m.model, notice: omitted } : {}),
  };
}
