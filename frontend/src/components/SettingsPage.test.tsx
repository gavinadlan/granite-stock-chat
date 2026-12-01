import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { SettingsPage } from './SettingsPage';
import { UserProfile } from './UserProfile';

const getUsage = vi.hoisted(() => vi.fn());
vi.mock('@/services/conversations', () => ({ getUsage }));

vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({
    user: { userId: 'u1', email: 'a@example.com', name: 'A' },
    logout: vi.fn(),
    updateProfile: vi.fn(),
  }),
}));

// Block body on purpose: a function returned from beforeEach is run as teardown, and this mock never resolves.
beforeEach(() => {
  getUsage.mockReset().mockReturnValue(new Promise(() => {}));
});

describe('SettingsPage', () => {
  it("shows today's AI chat usage, or says it is not available", async () => {
    getUsage.mockResolvedValueOnce({ chat: { used: 4, limit: 30, resetAt: '2026-12-02T17:00:00.000Z' } });
    const { unmount } = render(<SettingsPage />, { wrapper: MemoryRouter });
    expect(await screen.findByText('4 of 30 · resets 00:00 WIB')).toBeInTheDocument();
    unmount();
    getUsage.mockRejectedValueOnce(new Error('offline'));
    render(<SettingsPage />, { wrapper: MemoryRouter });
    expect(await screen.findByText('Not available')).toBeInTheDocument();
  });

  it('sends password changes through the real reset flow', () => {
    render(<SettingsPage />, { wrapper: MemoryRouter });
    expect(screen.getByRole('link', { name: /change password/i })).toHaveAttribute('href', '/forgot-password');
  });

  it('hides controls that have no implementation', () => {
    render(<SettingsPage />, { wrapper: MemoryRouter });
    expect(screen.queryByText(/delete account/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/push notifications/i)).not.toBeInTheDocument();
  });
});

describe('UserProfile', () => {
  it('shows no made-up member date', () => {
    render(<UserProfile />, { wrapper: MemoryRouter });
    expect(screen.queryByText(/member since/i)).not.toBeInTheDocument();
  });
});
