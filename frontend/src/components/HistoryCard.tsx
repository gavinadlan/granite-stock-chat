import type { HistoryResponse } from '@stockai/shared';
import { PriceChange } from '@/components/ui/price-change';
import { CHART_RANGES, candleName, sparklinePath } from '@/lib/chart';
import { formatPrice } from '@/lib/currencyUtils';
import { DataCard, DataCardFooter, DataRow } from './DataCard';
import { DataSourceBadge } from './DataSourceBadge';

const W = 320;
const H = 72;

/** Price performance over a range, from the candles /v1/chat returned (no extra request). */
export function HistoryCard({ history }: { history: HistoryResponse }) {
  const { symbol, currency, range, interval, candles } = history.data;
  const label = CHART_RANGES.find((r) => r.range === range)?.label ?? range;
  const cur = currency ?? '';
  const first = candles[0];
  const last = candles[candles.length - 1];
  const path = sparklinePath(candles.map((c) => c.c), W, H, 2);
  const high = candles.length ? Math.max(...candles.map((c) => c.h)) : null;
  const low = candles.length ? Math.min(...candles.map((c) => c.l)) : null;
  const change = first && last ? last.c - first.c : null;
  const changePercent = change !== null && first.c ? (change / first.c) * 100 : null;

  return (
    <DataCard label={`${symbol} price history, ${label}`}>
      <header className="flex items-baseline justify-between gap-3">
        <h3 className="text-[17px] font-semibold">{symbol}</h3>
        <span className="text-sm text-muted-foreground">{label}</span>
      </header>
      {path && (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-[72px] w-full text-muted-foreground" preserveAspectRatio="none" aria-hidden="true">
          <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
      <dl className="space-y-1.5 text-sm">
        <DataRow label="Change">
          <PriceChange change={change} changePercent={changePercent} currency={cur} symbol={symbol} />
        </DataRow>
        <DataRow label="Last close">{last ? formatPrice(last.c, cur, symbol) : '—'}</DataRow>
        <DataRow label="High">{high === null ? '—' : formatPrice(high, cur, symbol)}</DataRow>
        <DataRow label="Low">{low === null ? '—' : formatPrice(low, cur, symbol)}</DataRow>
      </dl>
      <DataCardFooter>
        <DataSourceBadge source={history.meta.source} asOf={history.meta.asOf} stale={history.meta.stale} candles={candleName(interval) ?? undefined} />
      </DataCardFooter>
    </DataCard>
  );
}
