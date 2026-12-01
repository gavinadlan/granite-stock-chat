// Number formatting for tool results, in the answer's language. The model copies these strings instead of
// formatting numbers itself: Indonesian "Rp6.075", "+2,10%", "143,2 jt"; English "$164.45", "+2.10%", "143.2M".
import type { Language } from './guardrails';

const LOCALE: Record<Language, string> = { id: 'id-ID', en: 'en-US' };
const PREFIX: Record<string, string> = { IDR: 'Rp', USD: '$' };

function num(value: number, lang: Language, decimals: number): string {
  return new Intl.NumberFormat(LOCALE[lang], { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Math.abs(value));
}

const sign = (value: number, signed: boolean) => (value < 0 ? '-' : signed && value > 0 ? '+' : '');

/**
 * Price or price change. IDR has no decimals unless the value has them (IDX prices are whole rupiah); other
 * currencies use 2. Index symbols (^JKSE, ^GSPC) are points, without a currency.
 */
export function formatMoney(value: number | null | undefined, currency: string | null | undefined, lang: Language, opts: { signed?: boolean; symbol?: string } = {}): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const cur = (currency ?? '').toUpperCase();
  const decimals = cur === 'IDR' && Number.isInteger(value) ? 0 : 2;
  const body = num(value, lang, decimals);
  const s = sign(value, opts.signed ?? false);
  if (opts.symbol?.startsWith('^') || !cur) return `${s}${body}`;
  return PREFIX[cur] ? `${s}${PREFIX[cur]}${body}` : `${s}${body} ${cur}`;
}

/** "+2,10%" / "+2.10%"; signed by default. */
export function formatPercent(value: number | null | undefined, lang: Language, signed = true): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return `${sign(value, signed)}${num(value, lang, 2)}%`;
}

/** Plain number, e.g. RSI "56,8" / "56.8". */
export function formatNumber(value: number | null | undefined, lang: Language, decimals = 1): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return `${sign(value, false)}${num(value, lang, decimals)}`;
}

/** Share volume in compact form: "143,2 jt" / "143.2M". */
export function formatVolume(value: number | null | undefined, lang: Language): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return new Intl.NumberFormat(LOCALE[lang], { notation: 'compact', maximumFractionDigits: 1 }).format(value);
}
