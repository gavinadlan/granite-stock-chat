import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ConversationSummary } from '@stockai/shared';
import { Button } from '@/components/ui/button';
import { formatRelativeTime } from '@/lib/time';
import { cn } from '@/lib/utils';
import { ApiError } from '@/services/apiClient';
import { deleteConversation, listConversations } from '@/services/conversations';

interface ConversationListProps {
  /** Conversation shown in the chat, highlighted in the list. */
  activeId: string | null;
  onOpen: (conversation: ConversationSummary) => void;
  onNew: () => void;
  /** Called after the active conversation was deleted. */
  onDeleted: (id: string) => void;
}

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; items: ConversationSummary[]; nextCursor: string | null };

/** Saved conversations, newest first. Simple list for now; the full sidebar comes with the new chat UI (S2c). */
export function ConversationList({ activeId, onOpen, onNew, onDeleted }: ConversationListProps) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const fetchPage = useCallback(async (cursor?: string) => {
    try {
      const page = await listConversations(cursor);
      setLoad((prev) => ({
        status: 'ready',
        items: cursor && prev.status === 'ready' ? [...prev.items, ...page.conversations] : page.conversations,
        nextCursor: page.nextCursor,
      }));
    } catch (err) {
      setLoad({ status: 'error', message: err instanceof ApiError ? err.message : 'Could not load your chats.' });
    }
  }, []);

  useEffect(() => {
    fetchPage();
  }, [fetchPage]);

  const remove = async (id: string) => {
    setBusy(id);
    try {
      await deleteConversation(id);
      setLoad((prev) => (prev.status === 'ready' ? { ...prev, items: prev.items.filter((c) => c.id !== id) } : prev));
      if (id === activeId) onDeleted(id);
    } catch (err) {
      setLoad({ status: 'error', message: err instanceof ApiError ? err.message : 'Could not delete the chat.' });
    } finally {
      setBusy(null);
      setConfirming(null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b p-3">
        <Button variant="outline" className="h-11 w-full justify-start" onClick={onNew}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          New chat
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {load.status === 'loading' && <p className="p-2 text-sm text-muted-foreground">Loading chats…</p>}
        {load.status === 'error' && (
          <div className="space-y-2 p-2">
            <p className="text-sm">{load.message}</p>
            <Button variant="outline" size="sm" onClick={() => fetchPage()}>
              Try again
            </Button>
          </div>
        )}
        {load.status === 'ready' && load.items.length === 0 && <p className="p-2 text-sm text-muted-foreground">No saved chats yet.</p>}
        {load.status === 'ready' && load.items.length > 0 && (
          <ul aria-label="Saved chats" className="space-y-1">
            {load.items.map((c) => (
              <li key={c.id} className={cn('rounded-control', c.id === activeId && 'bg-muted')}>
                {confirming === c.id ? (
                  <div className="flex flex-wrap items-center gap-2 p-2" role="group" aria-label={`Delete ${c.title}?`}>
                    <span className="min-w-0 flex-1 text-sm">Delete this chat? This cannot be undone.</span>
                    <Button variant="destructive" size="sm" disabled={busy === c.id} onClick={() => remove(c.id)}>
                      Delete
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirming(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center">
                    <button
                      type="button"
                      aria-current={c.id === activeId ? 'true' : undefined}
                      onClick={() => onOpen(c)}
                      className="min-h-11 min-w-0 flex-1 rounded-control px-2 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="block truncate font-medium">{c.title || 'Untitled chat'}</span>
                      <span className="block truncate text-sm text-muted-foreground">
                        {formatRelativeTime(c.updatedAt) ?? ''}
                        {c.lastMessagePreview && ` · ${c.lastMessagePreview}`}
                      </span>
                    </button>
                    <Button variant="ghost" size="icon" className="h-11 w-11 flex-shrink-0" aria-label={`Delete ${c.title || 'chat'}`} onClick={() => setConfirming(c.id)}>
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {load.status === 'ready' && load.nextCursor && (
          <Button variant="ghost" className="mt-2 w-full" onClick={() => fetchPage(load.nextCursor ?? undefined)}>
            Show older chats
          </Button>
        )}
      </div>
    </div>
  );
}
