import type { Bar, Quote } from "../types";

/**
 * 把 SSE 推送的報價疊進 K 線，圖上最後一根就是「現在」。
 *
 * 后端（backend/app）推的 quote 與 /api/candles 回的 bars 都是 snake_case
 * （change_pct / prev_close / ts），所以这里直接沿用，不另外转camelCase。
 *
 * 規則：
 * - 最后一根的 ts 若是今天，就更新它；否则新开一根。
 *   这样盘中图不会越拉越长，收盘后自动长出新的一根。
 * - 没有报价（盘前、查不到、断线）就回原数组，图停在最后一根已收的 K 线，
 *   不补假价位。
 */

function isToday(ts: number): boolean {
  const d = new Date(ts);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

/** 用报价更新 K 线；没有报价就原样回传 */
export function applyLiveQuote(bars: Bar[] | null, quote: Quote | null): Bar[] | null {
  if (!bars || bars.length === 0) return bars;
  if (!quote || typeof quote.price !== "number" || !Number.isFinite(quote.price)) return bars;

  const price = quote.price;
  const high = quote.high ?? price;
  const low = quote.low ?? price;
  const next = bars.slice();
  const last = { ...next[next.length - 1] };

  if (typeof last.ts === "number" && isToday(last.ts)) {
    last.close = price;
    last.high = Math.max(last.high ?? high, high);
    last.low = Math.min(last.low ?? low, low);
    if (typeof quote.volume === "number") last.volume = quote.volume;
    next[next.length - 1] = last;
  } else {
    next.push({
      ts: Date.now(),
      open: price,
      high,
      low,
      close: price,
      volume: typeof quote.volume === "number" ? quote.volume : null,
    });
  }

  return next;
}