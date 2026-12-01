import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ listConversations: vi.fn(), deleteConversation: vi.fn() }));
vi.mock('@/services/conversations', () => api);

import { ConversationList } from './ConversationList';

const conv = (id: string, title: string) => ({ id, title, createdAt: '2026-12-02T03:00:00Z', updatedAt: '2026-12-02T03:00:00Z', lastMessagePreview: `preview ${title}` });
const A = '20261202030000000-aaaaaaaa';
const B = '20261202020000000-bbbbbbbb';

const props = () => ({ activeId: A, onOpen: vi.fn(), onNew: vi.fn(), onDeleted: vi.fn() });

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.listConversations.mockResolvedValue({ conversations: [conv(A, 'Saham bank'), conv(B, 'Teknologi AS')], nextCursor: null });
  api.deleteConversation.mockResolvedValue({ deleted: true });
});

describe('ConversationList', () => {
  it('lists saved chats newest first, marks the open one and opens on click', async () => {
    const p = props();
    render(<ConversationList {...p} />);
    const open = await screen.findByRole('button', { name: /^Saham bank/ });
    expect(open).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('button', { name: /^Teknologi AS/ })).not.toHaveAttribute('aria-current');
    fireEvent.click(screen.getByRole('button', { name: /^Teknologi AS/ }));
    expect(p.onOpen).toHaveBeenCalledWith(conv(B, 'Teknologi AS'));
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(p.onNew).toHaveBeenCalled();
  });

  it('asks before deleting, and tells the chat when the open conversation is gone', async () => {
    const p = props();
    render(<ConversationList {...p} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Saham bank' }));
    expect(screen.getByText('Delete this chat? This cannot be undone.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.deleteConversation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete Saham bank' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Saham bank/ })).not.toBeInTheDocument());
    expect(api.deleteConversation).toHaveBeenCalledWith(A);
    expect(p.onDeleted).toHaveBeenCalledWith(A);
  });

  it('shows empty and error states, and pages to older chats', async () => {
    api.listConversations.mockResolvedValueOnce({ conversations: [], nextCursor: null });
    const { unmount } = render(<ConversationList {...props()} />);
    expect(await screen.findByText('No saved chats yet.')).toBeInTheDocument();
    unmount();

    api.listConversations.mockRejectedValueOnce(new Error('offline'));
    const second = render(<ConversationList {...props()} />);
    expect(await screen.findByText('Could not load your chats.')).toBeInTheDocument();
    second.unmount();

    api.listConversations
      .mockResolvedValueOnce({ conversations: [conv(A, 'Saham bank')], nextCursor: 'next-1' })
      .mockResolvedValueOnce({ conversations: [conv(B, 'Teknologi AS')], nextCursor: null });
    render(<ConversationList {...props()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show older chats' }));
    expect(await screen.findByRole('button', { name: /^Teknologi AS/ })).toBeInTheDocument();
    expect(api.listConversations).toHaveBeenLastCalledWith('next-1');
    expect(screen.queryByRole('button', { name: 'Show older chats' })).not.toBeInTheDocument();
  });
});
