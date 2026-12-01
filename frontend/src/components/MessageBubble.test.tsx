import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MessageBubble } from './MessageBubble';

describe('MessageBubble', () => {
  it('offers a retry for failed assistant messages', () => {
    const onRetry = vi.fn();
    render(
      <MessageBubble
        message={{ id: '1', content: 'Sorry', isUser: false, timestamp: new Date(), error: { message: 'x', retryText: 'price AAPL' } }}
        onRetry={onRetry}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(onRetry).toHaveBeenCalledWith('price AAPL');
  });

  it('links to sign-in instead of retrying when the session ended (401)', () => {
    render(
      <MemoryRouter>
        <MessageBubble
          message={{ id: '5', content: 'Sign in again', isUser: false, timestamp: new Date(), error: { message: 'x', retryText: 'predict AAPL', signIn: true } }}
          onRetry={() => {}}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link', { name: /sign in again/i })).toHaveAttribute('href', '/login');
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
  });

  it('shows no retry button for normal messages', () => {
    render(<MessageBubble message={{ id: '2', content: 'Hi', isUser: false, timestamp: new Date() }} onRetry={() => {}} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('puts only user messages in a bubble and names the speaker for screen readers', () => {
    render(<MessageBubble message={{ id: '3', content: 'mine', isUser: true, timestamp: new Date() }} />);
    render(<MessageBubble message={{ id: '4', content: 'theirs', isUser: false, timestamp: new Date() }} />);
    expect(screen.getByText('mine')).toHaveClass('bg-muted');
    expect(screen.getByText('theirs')).not.toHaveClass('bg-muted');
    expect(screen.getByText('You:')).toHaveClass('sr-only');
    expect(screen.getByText('StockAI:')).toHaveClass('sr-only');
  });
});
