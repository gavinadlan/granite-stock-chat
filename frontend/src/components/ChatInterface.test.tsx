import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ChatMessage } from '@/services/stockMarketAPI';

const chat = vi.hoisted(() => vi.fn<(messages: ChatMessage[]) => Promise<ChatMessage>>());
// getHistory feeds the StockCard sparkline; it never resolves here, so the card renders without it.
vi.mock('@/services/stockMarketAPI', () => ({ stockMarketAPI: { chat, getHistory: () => new Promise(() => {}) } }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: null, logout: vi.fn() }) }));

import { ChatInterface } from './ChatInterface';

const reply = (extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: crypto.randomUUID(), content: 'Reply', isUser: false, timestamp: new Date(), ...extra });
const composer = () => screen.getByRole('textbox', { name: /ask about a stock/i });
const renderChat = () => render(<ChatInterface />, { wrapper: MemoryRouter });

beforeEach(() => chat.mockReset().mockResolvedValue(reply()));

/** Text of the newest message in the conversation passed to the n-th chat() call. */
const asked = (n = 0) => {
  const conversation = chat.mock.calls[n][0];
  return conversation[conversation.length - 1].content;
};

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

  it('sends the earlier turns with each question', async () => {
    renderChat();
    fireEvent.change(composer(), { target: { value: 'harga BBCA?' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await screen.findByText('Reply');
    fireEvent.change(composer(), { target: { value: 'kalau TLKM gimana?' } });
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(chat.mock.calls[1][0].map((m) => [m.isUser, m.content])).toEqual([
      [true, 'harga BBCA?'],
      [false, 'Reply'],
      [true, 'kalau TLKM gimana?'],
    ]);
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
    expect(screen.getAllByText(/Bukan nasihat keuangan/).length).toBeGreaterThan(1);
    expect(screen.getByText('Answered by meta-llama/llama-3-3-70b-instruct')).toBeInTheDocument();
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
