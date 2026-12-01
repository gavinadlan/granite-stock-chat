import { describe, expect, it } from 'vitest';
import { formatMoney, formatNumber, formatPercent, formatVolume } from '../src/ai/format';

describe('answer number formats', () => {
  it('money follows the answer language', () => {
    expect(formatMoney(6075, 'IDR', 'id')).toBe('Rp6.075');
    expect(formatMoney(6075, 'IDR', 'en')).toBe('Rp6,075');
    expect(formatMoney(164.45, 'USD', 'en')).toBe('$164.45');
    expect(formatMoney(164.45, 'USD', 'id')).toBe('$164,45');
    expect(formatMoney(6075.5, 'IDR', 'id')).toBe('Rp6.075,50');
    expect(formatMoney(12.3, 'EUR', 'en')).toBe('12.30 EUR');
    expect(formatMoney(7120.55, 'IDR', 'id', { symbol: '^JKSE' })).toBe('7.120,55');
  });
  it('signed changes and percentages', () => {
    expect(formatMoney(25, 'IDR', 'id', { signed: true })).toBe('+Rp25');
    expect(formatMoney(-1.5, 'USD', 'en', { signed: true })).toBe('-$1.50');
    expect(formatPercent(2.1, 'id')).toBe('+2,10%');
    expect(formatPercent(2.1, 'en')).toBe('+2.10%');
    expect(formatPercent(-0.456, 'en')).toBe('-0.46%');
    expect(formatPercent(0, 'en')).toBe('0.00%');
  });
  it('volume is compact, RSI has one decimal, missing values stay null', () => {
    expect(formatVolume(143_200_000, 'en')).toBe('143.2M');
    expect(formatVolume(143_200_000, 'id')).toMatch(/^143,2\s?jt$/);
    expect(formatNumber(56.78, 'id')).toBe('56,8');
    expect(formatMoney(null, 'IDR', 'id')).toBeNull();
    expect(formatPercent(undefined, 'en')).toBeNull();
    expect(formatVolume(Number.NaN, 'en')).toBeNull();
  });
});
