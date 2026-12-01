// Turns what a user (or the model) wrote into a Yahoo symbol: "bca" / "Bank BCA" -> BBCA.JK, "apple" -> AAPL,
// "bbri" -> BBRI.JK. Only a fixed alias list: an unknown name stays as typed and the service reports "not found".
import { IDX_TICKERS } from '@stockai/shared';

/** Common company names and nicknames, lowercase. */
const ALIASES: Record<string, string> = {
  // Indonesia
  'bca': 'BBCA.JK', 'bank bca': 'BBCA.JK', 'bank central asia': 'BBCA.JK',
  'bri': 'BBRI.JK', 'bank bri': 'BBRI.JK', 'bank rakyat indonesia': 'BBRI.JK',
  'mandiri': 'BMRI.JK', 'bank mandiri': 'BMRI.JK',
  'bni': 'BBNI.JK', 'bank bni': 'BBNI.JK', 'bank negara indonesia': 'BBNI.JK',
  'bsi': 'BRIS.JK', 'bank syariah indonesia': 'BRIS.JK',
  'telkom': 'TLKM.JK', 'telkom indonesia': 'TLKM.JK',
  'astra': 'ASII.JK', 'astra international': 'ASII.JK',
  'goto': 'GOTO.JK', 'gojek': 'GOTO.JK', 'tokopedia': 'GOTO.JK',
  'unilever indonesia': 'UNVR.JK',
  'indofood': 'INDF.JK', 'indofood cbp': 'ICBP.JK',
  'antam': 'ANTM.JK', 'aneka tambang': 'ANTM.JK',
  'indosat': 'ISAT.JK', 'xl': 'EXCL.JK', 'xl axiata': 'EXCL.JK',
  'adaro': 'ADRO.JK', 'bukit asam': 'PTBA.JK', 'vale indonesia': 'INCO.JK',
  'gudang garam': 'GGRM.JK', 'sampoerna': 'HMSP.JK', 'kalbe': 'KLBF.JK', 'kalbe farma': 'KLBF.JK',
  'ihsg': '^JKSE', 'jci': '^JKSE', 'jakarta composite': '^JKSE',
  // US
  'apple': 'AAPL', 'microsoft': 'MSFT', 'google': 'GOOGL', 'alphabet': 'GOOGL', 'amazon': 'AMZN',
  'meta': 'META', 'facebook': 'META', 'nvidia': 'NVDA', 'tesla': 'TSLA', 'netflix': 'NFLX',
  'intel': 'INTC', 'amd': 'AMD', 'berkshire': 'BRK-B', 'berkshire hathaway': 'BRK-B',
  's&p 500': '^GSPC', 'sp500': '^GSPC', 'nasdaq': '^IXIC', 'dow jones': '^DJI',
};

/** Best Yahoo symbol for `input`; uppercase passthrough when nothing matches. */
export function normalizeSymbol(input: string): string {
  const raw = input.trim().replace(/\s+/g, ' ');
  const lower = raw.toLowerCase().replace(/\b(saham|stock|shares|inc|corp|tbk|pt)\b\.?/g, '').replace(/\s+/g, ' ').trim();
  const alias = ALIASES[lower] ?? ALIASES[raw.toLowerCase()];
  if (alias) return alias;
  const upper = (lower || raw).toUpperCase().replace(/\s+/g, '');
  return IDX_TICKERS.has(upper) ? `${upper}.JK` : upper;
}

// All-caps words that are not tickers (indicators, currencies, filler).
const NOT_TICKERS = new Set(
  `I A AI OK US USA PT TBK RSI MACD SMA EMA ATH YTD IPO ETF EPS PER PBV ROE DER USD IDR EUR JPY SGD IDX NYSE
   BEI OJK BI CEO CFO GDP CPI FED API PDF`.split(/\s+/),
);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Longest names first so "bank central asia" wins over "bca" inside other text.
const ALIAS_PATTERN = new RegExp(`(?:^|[^a-z0-9&])(${Object.keys(ALIASES).sort((a, b) => b.length - a.length).map(escape).join('|')})(?=$|[^a-z0-9&])`, 'g');

/**
 * Stocks a message clearly names, as Yahoo symbols: IDX tickers in any case ("bbca"), suffixed tickers
 * ("BBCA.JK", "BRK-B"), all-caps tickers ("NVDA's"), and known company names ("Telkom", "apple").
 * Used to decide whether the model must call a tool; empty for messages like "halo".
 */
export function findSymbols(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.toLowerCase().matchAll(ALIAS_PATTERN)) found.add(ALIASES[m[1]]);
  for (const m of text.matchAll(/\b([A-Za-z]{1,5})(?:([.-])([A-Za-z]{1,2}))?\b/g)) {
    const [token, base, sep, suffix] = m;
    const upperBase = base.toUpperCase();
    if (sep) {
      if (/^[A-Z]+$/.test(base) || suffix.toLowerCase() === 'jk') found.add(token.toUpperCase());
    } else if (IDX_TICKERS.has(upperBase)) {
      found.add(`${upperBase}.JK`);
    } else if (base === upperBase && base.length >= 2 && !NOT_TICKERS.has(base) && !ALIASES[base.toLowerCase()]) {
      // All-caps word that is not a known name (BCA is handled above as an alias of BBCA.JK).
      found.add(base);
    }
  }
  return [...found];
}
