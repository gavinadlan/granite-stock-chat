import { describe, expect, it } from 'vitest';
import { quotaHint } from './quota';

const resetAt = '2026-12-02T17:00:00.000Z';

describe('quotaHint', () => {
  it('counts the messages left, and never goes below zero', () => {
    expect(quotaHint({ used: 0, limit: 30, resetAt })).toBe('30 of 30 messages left today');
    expect(quotaHint({ used: 29, limit: 30, resetAt })).toBe('1 of 30 messages left today');
    expect(quotaHint({ used: 30, limit: 30, resetAt })).toBe('Daily limit of 30 messages reached · resets 00:00 WIB');
    expect(quotaHint({ used: 31, limit: 30, resetAt })).toBe('Daily limit of 30 messages reached · resets 00:00 WIB');
  });
});
