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
