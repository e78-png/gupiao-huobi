import { useMemo, type ComponentProps, type ReactNode } from "react";

import { useLiveQuote } from "../../lib/live-quotes";
import { applyLiveQuote } from "../../lib/realtime";
import type { Bar, Quote } from "../../types";
import { CandleChart } from "./CandleChart";

type Props = {
  symbol: string;
  /** API／K 線回應帶回的報價；即時 store 還沒有這個標的時先用它 */
  fallback: Quote | null;
  children: (quote: Quote | null) => ReactNode;
};

/**
 * 只訂閱目前選取標的的即時報價。
 * SSE 推播其他標的時不會重畫整個 App；只有這個標的跳動才更新報價卡與最後一根 K 線。
 */
export function LiveSelectedQuote({ symbol, fallback, children }: Props) {
  const live = useLiveQuote(symbol);
  const raw = live ?? fallback;
  const quote = raw && raw.symbol === symbol ? raw : null;
  return <>{children(quote)}</>;
}

type CandleChartProps = Omit<ComponentProps<typeof CandleChart>, "bars">;

type LiveCandleChartProps = CandleChartProps & {
  symbol: string;
  fallback: Quote | null;
  candles: { symbol: string; bars: Bar[] };
};

/**
 * K 線圖專用的即時報價包裝：bars 只在這個標的的報價或 K 線資料變動時重算，
 * 避免健康檢查、hover 等非報價重畫觸發 CandleChart 的 setData 與縮放重設。
 */
export function LiveCandleChart({
  symbol,
  fallback,
  candles,
  ...chartProps
}: LiveCandleChartProps) {
  const live = useLiveQuote(symbol);
  const raw = live ?? fallback;
  const quote = raw && raw.symbol === symbol ? raw : null;
  const bars = useMemo(
    () =>
      quote && candles.symbol === quote.symbol
        ? applyLiveQuote(candles.bars, quote) ?? []
        : candles.bars,
    [candles, quote],
  );
  return <CandleChart bars={bars} {...chartProps} />;
}
