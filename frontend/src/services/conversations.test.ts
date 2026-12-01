import { describe, expect, it } from 'vitest';
import { toChatMessage } from './conversations';

describe('toChatMessage', () => {
  it('maps saved messages to chat bubbles; answers keep cards and model, and say when cards were not saved', () => {
    expect(toChatMessage({ id: 'u', role: 'user', text: 'harga BBCA?', createdAt: '2026-12-02T03:00:00Z' })).toEqual({
      id: 'u', content: 'harga BBCA?', isUser: true, timestamp: new Date('2026-12-02T03:00:00Z'),
    });
    expect(toChatMessage({ id: 'a', role: 'assistant', text: 'BBCA naik.', createdAt: '2026-12-02T03:00:02Z', model: 'm', cardsOmitted: 2 })).toMatchObject({
      isUser: false, cards: [], model: 'm', notice: '2 data cards from this answer were not saved.',
    });
  });
});
