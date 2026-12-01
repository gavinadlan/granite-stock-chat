import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ChatMessage, ChatReply } from '@/services/stockMarketAPI';

const chat = vi.hoisted(() => vi.fn<(text: string, conversationId?: string) => Promise<ChatReply>>());
const api = vi.hoisted(() => ({ getUsage: vi.fn(), listConversations: vi.fn(), getConversationMessages: vi.fn(), deleteConversation: vi.fn() }));
// getHistory feeds the StockCard sparkline; it never resolves here, so the card renders without it.
vi.mock('@/services/stockMarketAPI', () => ({ stockMarketAPI: { chat, getHistory: () => new Promise(() => {}) } }));
vi.mock('@/services/conversations', async (original) => ({ ...(await original<typeof import('@/services/conversations')>()), ...api }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }));

import { ChatInterface } from './ChatInterface';

const CONV = '20261202101530123-1a2b3c4d';
const RESET = '2026-12-02T17:00:00.000Z';
const reply = (extra: Partial<ChatMessage> = {}, more: Omit<ChatReply, 'message'> = {}): ChatReply => ({
  message: { id: crypto.randomUUID(), content: 'Reply', isUser: false, timestamp: new Date(), ...extra },
  ...more,
});
const composer = () => screen.getByRole('textbox', { name: /ask about a stock/i });
const renderChat = () => render(<ChatInterface />, { wrapper: MemoryRouter });

beforeEach(() => {
  chat.mockReset().mockResolvedValue(reply());
  Object.values(api).forEach((f) => f.mockReset());
  api.getUsage.mockResolvedValue({ chat: { used: 2, limit: 30, resetAt: RESET } });
  api.listConversations.mockResolvedValue({ conversations: [], nextCursor: null });
});

/** Message text of the n-th chat() call. */
const asked = (n = 0) => chat.mock.calls[n][0];

describe('ChatInterface', () => {
  it('sends an example, hides the empty state and returns focus to the composer', async () => {
    renderChat();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('New chat');
    fireEvent.click(screen.getByRole('button', { name: 'Technical analysis BBCA.JK' }));

    expect(asked()).toBe('Technical analysis BBCA.JK');
    expect(screen.queryByText(/what do you want to check/i)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Technical analysis BBCA.JK');
    expect(screen.getByText('Fetching data…')).toBeInTheDocument();
    expect(composer()).toHaveFocus();

    expect(await screen.findByText('Reply')).toBeInTheDocument();
    expect(screen.queryByText('Fetching data…')).not.toBeInTheDocument();
  });

  it('works with the keyboard alone and clears the composer', async () => {
    renderChat();
    fireEvent.change(composer(), { target: { value: 'AAPL price' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(asked()).toBe('AAPL price');
    expect(composer()).toHaveValue('');
    await screen.findByText('Reply');
  });

  it('announces messages in a polite live region', () => {
    renderChat();
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });

  it('shows an honest error with retry when the backend is down', async () => {
    chat.mockResolvedValueOnce(
      reply({ content: "Sorry, I couldn't get the price for AAPL. Network error.", error: { message: 'Network error.', retryText: 'AAPL price' } }),
    );
    renderChat();
    fireEvent.change(composer(), { target: { value: 'AAPL price' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: /try again/i }));
    expect(chat).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    await screen.findByText('Reply');
  });

  it('offers a retry when processing throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    chat.mockRejectedValueOnce(new Error('boom'));
    renderChat();
    fireEvent.change(composer(), { target: { value: 'AAPL price' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(await screen.findByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.queryByText(/boom/)).not.toBeInTheDocument();
  });

  it('picks a stock from the searchable sheet', async () => {
    renderChat();
    fireEvent.click(screen.getByRole('button', { name: 'Stocks' }));
    const sheet = screen.getByRole('dialog', { name: 'Stocks' });
    fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: 'intel' } });
    fireEvent.click(within(sheet).getByRole('button', { name: /INTC/ }));
    expect(composer()).toHaveValue("What's the price of INTC?");
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(composer()).toHaveFocus());
    expect(chat).not.toHaveBeenCalled();
  });

  it('sends only the new message plus the conversation id from the first reply; shows its title and the quota', async () => {
    chat.mockResolvedValueOnce(reply({ model: 'm' }, { conversation: { id: CONV, title: 'Harga BBCA' }, quota: { used: 3, limit: 30, resetAt: RESET } }));
    renderChat();
    expect(await screen.findByTestId('quota-hint')).toHaveTextContent('28 of 30 messages left today');
    fireEvent.change(composer(), { target: { value: 'harga BBCA?' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await screen.findByText('Reply');
    expect(chat.mock.calls[0]).toEqual(['harga BBCA?', undefined]);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Harga BBCA');
    expect(screen.getByTestId('quota-hint')).toHaveTextContent('27 of 30 messages left today');

    fireEvent.change(composer(), { target: { value: 'kalau TLKM gimana?' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(chat.mock.calls[1]).toEqual(['kalau TLKM gimana?', CONV]);
  });

  it('quota used up: honest message, no retry button, and the hint says so', async () => {
    chat.mockResolvedValueOnce(reply({
      content: "Sorry, I couldn't answer that. You have used all 30 chat messages for today. The limit resets at 00:00 WIB.",
      error: { message: 'x', retryText: 'harga BBCA', final: true, code: 'QUOTA_EXCEEDED' },
    }));
    renderChat();
    await screen.findByTestId('quota-hint');
    fireEvent.change(composer(), { target: { value: 'harga BBCA' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(await screen.findByText(/used all 30 chat messages/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
    expect(screen.getByTestId('quota-hint')).toHaveTextContent('Daily limit of 30 messages reached · resets 00:00 WIB');
  });

  it('opens a saved chat from the Chats sheet, then continues it', async () => {
    api.listConversations.mockResolvedValue({
      conversations: [{ id: CONV, title: 'Saham bank', createdAt: '2026-12-02T03:00:00Z', updatedAt: '2026-12-02T03:01:00Z', lastMessagePreview: 'BBCA di Rp9.875.' }],
      nextCursor: null,
    });
    api.getConversationMessages.mockResolvedValue({
      conversation: { id: CONV, title: 'Saham bank', createdAt: 'c', updatedAt: 'u', lastMessagePreview: 'p' },
      messages: [
        { id: 'm1', role: 'user', text: 'harga BBCA?', createdAt: '2026-12-02T03:00:00Z' },
        { id: 'm2', role: 'assistant', text: 'BBCA di **Rp9.875**.', createdAt: '2026-12-02T03:00:02Z', model: 'ibm/granite-4-h-small', cards: [] },
      ],
      nextCursor: null,
    });
    renderChat();
    fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
    const sheet = screen.getByRole('dialog', { name: 'Chats' });
    fireEvent.click(await within(sheet).findByRole('button', { name: /^Saham bank/ }));

    expect((await screen.findByText('Rp9.875')).tagName).toBe('STRONG');
    expect(api.getConversationMessages).toHaveBeenCalledWith(CONV);
    expect(screen.getByText('harga BBCA?')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Saham bank');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.change(composer(), { target: { value: 'kalau TLKM gimana?' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await waitFor(() => expect(chat).toHaveBeenCalledWith('kalau TLKM gimana?', CONV));
  });

  it('"New chat" clears the conversation, so the next message starts a new one', async () => {
    chat.mockResolvedValueOnce(reply({}, { conversation: { id: CONV, title: 'Harga BBCA' } }));
    renderChat();
    fireEvent.change(composer(), { target: { value: 'harga BBCA?' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await screen.findByText('Reply');

    fireEvent.click(screen.getByRole('button', { name: 'Chats' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Chats' })).getByRole('button', { name: 'New chat' }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('New chat');
    expect(screen.queryByText('Reply')).not.toBeInTheDocument();

    fireEvent.change(composer(), { target: { value: 'halo' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await waitFor(() => expect(chat).toHaveBeenLastCalledWith('halo', undefined));
  });

  it('renders the AI answer as markdown, keyword answers as plain text', async () => {
    chat.mockResolvedValueOnce(reply({ content: 'BBCA **naik** tipis.', model: 'ibm/granite-4-h-small' }));
    renderChat();
    fireEvent.change(composer(), { target: { value: 'harga BBCA' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect((await screen.findByText('naik')).tagName).toBe('STRONG');
    // No cards: no disclaimer, only the model.
    expect(screen.getByTestId('answer-meta')).toHaveTextContent(/^Answered by ibm\/granite-4-h-small$/);

    chat.mockResolvedValueOnce(reply({ content: 'Plain **text**' }));
    fireEvent.change(composer(), { target: { value: 'AAPL' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    expect(await screen.findByText('Plain **text**')).toBeInTheDocument();
  });

  it('shows two cards of one type side by side and no extra disclaimer next to a technicals card', async () => {
    const asOf = '2026-11-27T09:00:00.000Z';
    const history = (symbol: string) => ({
      type: 'history' as const,
      data: {
        data: { symbol, currency: 'IDR', exchangeTimezone: 'Asia/Jakarta', range: '1mo' as const, interval: '1d' as const, candles: [
          { t: 1_764_000_000, o: 1, h: 2, l: 1, c: 1, v: 1 }, { t: 1_764_086_400, o: 1, h: 2, l: 1, c: 2, v: 1 },
        ] },
        meta: { source: 'Yahoo Finance', asOf },
      },
    });
    const technicals = {
      type: 'technicals' as const,
      data: {
        symbol: 'BBCA.JK', currency: 'IDR', price: 9875, rsi: 55, macd: { macd: 1, signal: 1, histogram: 0 },
        movingAverages: { sma20: 1, sma50: 1, sma200: null }, support: 1, resistance: 2, trend: 'neutral' as const,
        signals: [], candlesUsed: 250, method: 'RSI(14)', source: 'Yahoo Finance', asOf, lastUpdated: asOf, warnings: [],
      },
    };
    chat.mockResolvedValueOnce(reply({ content: 'Perbandingan sebulan.', model: 'm', cards: [history('BBCA.JK'), history('BBRI.JK'), technicals] }));
    renderChat();
    fireEvent.change(composer(), { target: { value: 'bandingkan BBCA dan BBRI sebulan' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });

    const row = await screen.findByTestId('card-row-history');
    expect(row).toHaveClass('grid', 'md:grid-cols-2');
    expect(within(row).getAllByRole('article')).toHaveLength(2);
    // The technicals card prints the disclaimer itself, so the meta line only names the model.
    expect(screen.getByTestId('answer-meta')).toHaveTextContent(/^Answered by m$/);
  });

  it('shows the busy notice above a basic fallback answer, without "Answered by"', async () => {
    chat.mockResolvedValueOnce(reply({ content: "Here's the current price for AAPL:", notice: 'AI sedang ramai, ini jawaban data dasar.' }));
    renderChat();
    fireEvent.change(composer(), { target: { value: 'price of AAPL' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });

    const notice = await screen.findByText('AI sedang ramai, ini jawaban data dasar.');
    const answer = screen.getByText("Here's the current price for AAPL:");
    expect(notice.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/Answered by/)).not.toBeInTheDocument();
  });

  it('renders /v1/chat cards with the existing card components and a UI disclaimer', async () => {
    const asOf = '2026-11-27T09:00:00.000Z';
    chat.mockResolvedValueOnce(reply({
      content: 'BBCA naik tipis hari ini.',
      model: 'meta-llama/llama-3-3-70b-instruct',
      cards: [
        {
          type: 'quote',
          data: {
            symbol: 'BBCA.JK', name: 'Bank Central Asia', price: 9875, change: 25, changePercent: 0.25, previousClose: 9850,
            open: 9850, high: 9900, low: 9825, volume: 1000, marketCap: null, currency: 'IDR', exchange: 'JKT',
            source: 'Yahoo Finance', asOf, lastUpdated: asOf,
          },
        },
        {
          type: 'history',
          data: {
            data: { symbol: 'BBCA.JK', currency: 'IDR', exchangeTimezone: 'Asia/Jakarta', range: '1mo', interval: '1d', candles: [
              { t: 1_764_000_000, o: 9500, h: 9600, l: 9400, c: 9500, v: 1 },
              { t: 1_764_086_400, o: 9500, h: 9950, l: 9500, c: 9875, v: 1 },
            ] },
            meta: { source: 'Yahoo Finance', asOf },
          },
        },
        {
          type: 'news',
          data: { news: [{ id: 'n1', title: 'BCA posts record profit', description: '', url: 'https://example.com/a', publishedAt: asOf, source: 'Kontan' }], source: 'NewsAPI', asOf, symbol: 'BBCA.JK' },
        },
      ],
    }));
    renderChat();
    fireEvent.change(composer(), { target: { value: 'gimana BBCA?' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });

    expect(await screen.findByText('BBCA naik tipis hari ini.')).toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'BBCA.JK price history, 1M' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /BCA posts record profit/ })).toHaveAttribute('href', 'https://example.com/a');
    expect(screen.getAllByText(/Bank Central Asia/).length).toBeGreaterThan(0);
    // One meta line: disclaimer + model, muted; the composer footer keeps its own disclaimer.
    const meta = screen.getByTestId('answer-meta');
    expect(meta).toHaveTextContent('Not financial advice · Bukan nasihat keuangan · Answered by meta-llama/llama-3-3-70b-instruct');
    expect(meta).toHaveClass('text-muted-foreground');
    // Text first, then the cards.
    const answer = screen.getByText('BBCA naik tipis hari ini.');
    const card = screen.getByRole('article', { name: 'BBCA.JK price history, 1M' });
    expect(answer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('prefills the composer from ?q= without sending', () => {
    render(
      <MemoryRouter initialEntries={['/chat?q=News%20about%20TSLA']}>
        <ChatInterface />
      </MemoryRouter>,
    );
    expect(composer()).toHaveValue('News about TSLA');
    expect(chat).not.toHaveBeenCalled();
  });
});
