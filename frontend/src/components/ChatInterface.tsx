import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ChatCard, ConversationSummary, QuotaStatus } from '@stockai/shared';
import { stockMarketAPI, ChatMessage, StockPrice } from '@/services/stockMarketAPI';
import { API_CONSTANTS } from '@/lib/constants';
import { startsTimeGroup } from '@/lib/time';
import { getConversationMessages, getUsage, toChatMessage } from '@/services/conversations';
import { ApiError } from '@/services/apiClient';
import { Sheet } from '@/components/ui/sheet';
import { ChatComposer } from './ChatComposer';
import { ChatEmptyState } from './ChatEmptyState';
import { ChatHeader } from './ChatHeader';
import { ConversationList } from './ConversationList';
import { AnswerMarkdown } from './AnswerMarkdown';
import { DataSourceBadge } from './DataSourceBadge';
import { HistoryCard } from './HistoryCard';
import { MessageBubble } from './MessageBubble';
import { MessageSkeleton } from './MessageSkeleton';
import { NewsCard } from './NewsCard';
import { PredictionCard } from './PredictionCard';
import { StockCard } from './StockCard';
import { StockSymbolTable } from './StockSymbolTable';
import { TechnicalAnalysisCard } from './TechnicalAnalysisCard';

function MessageData({ data }: { data: NonNullable<ChatMessage['data']> }) {
  const { stockPrice, prediction, technicalAnalysis, news, newsMeta } = data;
  return (
    <div className="mt-3 space-y-3">
      {stockPrice && <StockCard stockPrice={stockPrice} />}
      {prediction && <PredictionCard prediction={prediction} />}
      {technicalAnalysis && <TechnicalAnalysisCard technicalAnalysis={technicalAnalysis} />}
      {news && news.length > 0 && (
        <>
          {news.map((item) => (
            <NewsCard key={item.id} newsItem={item} />
          ))}
          {newsMeta && <DataSourceBadge source={newsMeta.source} asOf={newsMeta.asOf} stale={newsMeta.stale} />}
        </>
      )}
    </div>
  );
}

/** One /v1/chat card with the existing card component; the numbers are the service's, never the model's. */
function ChatCardView({ card }: { card: ChatCard }) {
  switch (card.type) {
    case 'quote': {
      // StockPrice types marketCap as text; the legacy endpoints sent the same number, shown as is.
      const stockPrice: StockPrice = { ...card.data, marketCap: card.data.marketCap === null ? null : String(card.data.marketCap) };
      return <StockCard stockPrice={stockPrice} />;
    }
    case 'technicals':
      return <TechnicalAnalysisCard technicalAnalysis={{ ...card.data, warnings: card.data.warnings ?? [] }} />;
    case 'history':
      return <HistoryCard history={card.data} />;
    case 'news':
      return (
        <div className="space-y-3">
          {card.data.news.slice(0, API_CONSTANTS.MAX_DISPLAY_NEWS).map((item) => (
            <NewsCard key={item.id} newsItem={item} />
          ))}
          <DataSourceBadge source={card.data.source} asOf={card.data.asOf} stale={card.data.stale} />
        </div>
      );
  }
}

/** Cards grouped by type, in order of first appearance: two quotes or two histories form one group. */
function groupByType(cards: ChatCard[]): ChatCard[][] {
  const groups = new Map<ChatCard['type'], ChatCard[]>();
  for (const card of cards) groups.set(card.type, [...(groups.get(card.type) ?? []), card]);
  return [...groups.values()];
}

/** Text first, then cards; same-type cards (e.g. a comparison) share a row from md up, stacked on mobile. */
function MessageCards({ cards }: { cards: ChatCard[] }) {
  return (
    <div className="mt-4 space-y-3">
      {groupByType(cards).map((group) =>
        group.length > 1 ? (
          <div key={group[0].type} data-testid={`card-row-${group[0].type}`} className="grid gap-3 md:grid-cols-2">
            {group.map((card, i) => (
              <ChatCardView key={i} card={card} />
            ))}
          </div>
        ) : (
          <ChatCardView key={group[0].type} card={group[0]} />
        ),
      )}
    </div>
  );
}

// Cards that already print the financial disclaimer themselves.
const CARDS_WITH_DISCLAIMER = new Set<ChatCard['type']>(['technicals']);

/**
 * One muted meta line under an AI answer: the disclaimer when the answer shows data (unless a card in it
 * already has one) and the model that answered. Nothing for answers without data or model.
 */
function AnswerMeta({ cards, model }: { cards?: ChatCard[]; model?: string }) {
  const disclaimer = !!cards?.length && !cards.some((c) => CARDS_WITH_DISCLAIMER.has(c.type));
  if (!disclaimer && !model) return null;
  return (
    <p data-testid="answer-meta" className="mt-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">
      {disclaimer && (
        <>
          Not financial advice · <span lang="id">Bukan nasihat keuangan</span>
        </>
      )}
      {disclaimer && model && ' · '}
      {model && <>Answered by {model}</>}
    </p>
  );
}

export function ChatInterface() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [searchParams] = useSearchParams();
  // Landing page links prefill the composer with ?q=; the user still presses send.
  const [inputValue, setInputValue] = useState(() => searchParams.get('q') ?? '');
  const [isLoading, setIsLoading] = useState(false);
  const [stocksOpen, setStocksOpen] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(false);
  // The server keeps the history: only the id of the open conversation is sent with each message.
  const [conversation, setConversation] = useState<{ id: string; title: string } | null>(null);
  const [quota, setQuota] = useState<QuotaStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const scroller = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let stale = false;
    getUsage().then(
      (u) => !stale && setQuota(u.chat),
      () => undefined, // the counter is a hint; the chat still works without it
    );
    return () => {
      stale = true;
    };
  }, []);

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: reduceMotion ? 'auto' : 'smooth' });
  }, [messages, isLoading]);

  const handleSendMessage = async (override?: string) => {
    const text = (override ?? inputValue).trim();
    if (!text || isLoading) return;

    const userMessage: ChatMessage = { id: crypto.randomUUID(), content: text, isUser: true, timestamp: new Date() };
    setMessages((prev) => [...prev, userMessage]);
    if (override === undefined) setInputValue('');
    setIsLoading(true);
    composer.current?.focus();

    try {
      const reply = await stockMarketAPI.chat(text, conversation?.id);
      setMessages((prev) => [...prev, reply.message]);
      if (reply.conversation) setConversation(reply.conversation);
      if (reply.quota) setQuota(reply.quota);
      if (reply.message.error?.code === 'QUOTA_EXCEEDED') setQuota((q) => (q ? { ...q, used: q.limit } : q));
    } catch (error) {
      console.error('Error processing message:', error);
      const errorMessage: ChatMessage = {
        id: crypto.randomUUID(),
        content: 'Sorry, I encountered an error processing your request. Please try again.',
        isUser: false,
        timestamp: new Date(),
        error: { message: 'Unexpected error.', retryText: text },
      };
      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      setIsLoading(false);
    }
  };

  const startNewChat = () => {
    setConversation(null);
    setMessages([]);
    setLoadError(null);
    setChatsOpen(false);
    requestAnimationFrame(() => composer.current?.focus());
  };

  const openConversation = async (c: ConversationSummary) => {
    setChatsOpen(false);
    setLoadError(null);
    setIsLoading(true);
    try {
      const page = await getConversationMessages(c.id);
      setConversation({ id: page.conversation.id, title: page.conversation.title });
      setMessages(page.messages.map(toChatMessage));
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Could not open this chat.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSelectSymbol = (symbol: string) => {
    setInputValue(`What's the price of ${symbol}?`);
    setStocksOpen(false);
    // Closing the dialog returns focus to the "Stocks" button; move it on afterwards.
    requestAnimationFrame(() => composer.current?.focus());
  };

  return (
    <div className="flex h-dvh flex-col bg-background">
      <ChatHeader
        title={conversation?.title || messages[0]?.content || 'New chat'}
        stocksOpen={stocksOpen}
        onOpenStocks={() => setStocksOpen(true)}
        chatsOpen={chatsOpen}
        onOpenChats={() => setChatsOpen(true)}
      />

      <main ref={scroller} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full max-w-[760px] flex-col px-4">
          {loadError && (
            <p role="alert" className="mt-6 text-sm">
              {loadError}
            </p>
          )}
          {messages.length === 0 && !isLoading && <ChatEmptyState onSelect={(text) => handleSendMessage(text)} />}

          <div role="log" aria-live="polite" aria-label="Conversation" className={messages.length ? 'flex-1 space-y-6 py-6' : ''}>
            {messages.map((message, i) => (
              <div key={message.id} className="space-y-6">
                {startsTimeGroup(messages[i - 1]?.timestamp, message.timestamp) && (
                  <time dateTime={message.timestamp.toISOString()} className="block text-center text-sm text-muted-foreground">
                    {message.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                )}
                <div>
                  {message.notice && <p className="mb-1 text-xs text-muted-foreground">{message.notice}</p>}
                  <MessageBubble
                    message={message}
                    onRetry={(text) => handleSendMessage(text)}
                    // AI answers are markdown; keyword fallback and error texts stay plain.
                    body={message.model ? <AnswerMarkdown text={message.content} /> : undefined}
                  />
                  {message.data && <MessageData data={message.data} />}
                  {message.cards && message.cards.length > 0 && <MessageCards cards={message.cards} />}
                  <AnswerMeta cards={message.cards} model={message.model} />
                </div>
              </div>
            ))}
            {isLoading && <MessageSkeleton />}
          </div>

          <ChatComposer ref={composer} value={inputValue} onChange={setInputValue} onSend={() => handleSendMessage()} busy={isLoading} quota={quota} />
        </div>
      </main>

      <Sheet open={chatsOpen} onOpenChange={setChatsOpen} title="Chats">
        <ConversationList
          activeId={conversation?.id ?? null}
          onOpen={openConversation}
          onNew={startNewChat}
          onDeleted={() => {
            setConversation(null);
            setMessages([]);
          }}
        />
      </Sheet>

      <Sheet open={stocksOpen} onOpenChange={setStocksOpen} title="Stocks">
        <StockSymbolTable onSelectSymbol={handleSelectSymbol} />
      </Sheet>
    </div>
  );
}
