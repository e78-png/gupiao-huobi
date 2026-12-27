import type { ReactNode } from "react";

import { useLiveQuote } from "../../lib/live-quotes";
import type { Quote } from "../../types";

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
