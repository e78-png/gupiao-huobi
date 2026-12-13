import { useEffect, useRef, useState } from "react";

import { Card, CardContent, CardHeader } from "../ui/card";
import { cn } from "../../lib/utils";
import { digitsOf, formatDateTime, num, signed } from "../../lib/format";
import type { ListItem, Quote } from "../../types";

type BaseProps = {
  item: ListItem | null;
  quote: Quote | null;
  marketLabel: string;
  symbol: string;
  /** 是否延遲資料，旗標由 /api/health 帶出 */
  delayed: boolean;
  /** 後端帶的延遲說明文字 */
  note: string | null;
};

export type QuoteCardProps = BaseProps & {
  /** 受控模式：詳細數據的展開狀態（桌機面板用） */
  detailOpen?: boolean;
  onDetailChange?: (open: boolean) => void;
  /** 手機精簡模式：只留一行報價，明細移到圖表下方 */
  compact?: boolean;
  /** 近 20 根 K 線平均成交量（由實際 K 線算出） */
  avgVolume?: number | null;
};

export function volumeUnit(market: string, symbol: string): string {
  if (market === "twse") return "張";
  if (market === "crypto") return symbol.replace(/USDT$/, "") || "基幣";
  return "股";
}

const MISSING = "尚未提供";

/** 最後更新時刻（時:分:秒），讓人一眼看出這是即時還是多少分鐘前的資料 */
function clockOf(ts?: number | null): string {
  if (!ts) return MISSING;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
}

/**
 * 報價摘要列。
 *
 * 對照 TradingView（symbol + 大數字 + 漲跌 + Market closed + Last update）、
 * Binance（symbol + 大數字 + 24h 統計一列）與 CMoney（股價｜漲跌｜漲幅 一列）後改成：
 * 名稱與代號在左、價格與漲跌幅在右，最下面一行固定放「更新時刻 / 資料時間 / 來源」。
 */
export function QuoteSummary({
  item,
  quote,
  marketLabel,
  symbol,
  delayed,
  note,
  compact,
}: BaseProps & { compact?: boolean }) {
  const [flash, setFlash] = useState(false);
  const previous = useRef<number | null>(null);

  const price = quote?.price ?? null;
  const digits = digitsOf(price);

  useEffect(() => {
    if (previous.current !== null && price !== null && previous.current !== price) {
      setFlash(true);
      const timer = setTimeout(() => setFlash(false), 420);
      previous.current = price;
      return () => clearTimeout(timer);
    }
    previous.current = price;
  }, [price]);

  const changeTone =
    quote?.change === null || quote?.change === undefined || quote.change === 0
      ? "text-fg-3"
      : quote.change > 0
        ? "text-up"
        : "text-down";

  const asOf =
    quote?.as_of && quote.as_of.length > 0
      ? quote.as_of
      : formatDateTime(quote?.ts ?? null) === "—"
        ? MISSING
        : formatDateTime(quote?.ts ?? null);

  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h1
            className={cn(
              "truncate font-bold leading-tight text-fg",
              compact ? "text-[15px]" : "text-lg sm:text-xl",
            )}
          >
            {item?.name ?? MISSING}
          </h1>
          <span className="mono truncate text-[11px] text-fg-3">
            {symbol || MISSING} · {marketLabel}
          </span>
        </div>

        <div className="flex shrink-0 items-baseline gap-2">
          <span
            className={cn(
              "mono tnum rounded-key font-bold leading-none",
              compact ? "text-[22px]" : "text-[32px] sm:text-4xl",
              flash && "flash",
              quote?.change === null || quote?.change === undefined || quote.change === 0
                ? "text-fg"
                : quote.change > 0
                  ? "text-up"
                  : "text-down",
            )}
          >
            {price === null ? MISSING : num(price, digits)}
          </span>
          <span className={"mono tnum font-medium " + changeTone + " text-[12px]"}>
            {quote?.change === null || quote?.change === undefined
              ? MISSING
              : signed(quote.change, digits)}
            {" "}
            {quote?.change_pct === null || quote?.change_pct === undefined
              ? MISSING
              : signed(quote.change_pct, 2) + "%"}
          </span>
        </div>
      </div>

      <p className="mono mt-1 text-[11px] leading-relaxed text-fg-3">
        更新 {clockOf(quote?.ts ?? null)} · 資料時間 {asOf} · 來源 {quote?.source ?? MISSING}
        {delayed && note ? " · " + note : ""}
      </p>
    </div>
  );
}

/**
 * 報價明細：開／高／低／昨收／成交量一列橫排，加上「成交量 vs 20 日均量」比較條。
 * 參考 CMoney 個股頁的一列欄位與 TradingView 的 Avg. volume 條。
 */
export function QuoteDetail({
  quote,
  symbol,
  avgVolume,
}: {
  quote: Quote | null;
  symbol: string;
  avgVolume?: number | null;
}) {
  const digits = digitsOf(quote?.price ?? null);
  const unit = volumeUnit(quote?.market ?? "", symbol);
  const cells: { label: string; value: string }[] = [
    {
      label: "開盤",
      value:
        quote?.open === null || quote?.open === undefined ? MISSING : num(quote.open, digits),
    },
    {
      label: "最高",
      value:
        quote?.high === null || quote?.high === undefined ? MISSING : num(quote.high, digits),
    },
    {
      label: "最低",
      value:
        quote?.low === null || quote?.low === undefined ? MISSING : num(quote.low, digits),
    },
    {
      label: "昨收",
      value:
        quote?.prev_close === null || quote?.prev_close === undefined
          ? MISSING
          : num(quote.prev_close, digits),
    },
    {
      label: "成交量（" + unit + "）",
      value: quote?.volume === null || quote?.volume === undefined ? MISSING : num(quote.volume, 0),
    },
  ];

  const volume = quote?.volume ?? null;
  const hasBar =
    volume !== null && avgVolume !== null && avgVolume !== undefined && avgVolume > 0;
  const ratio = hasBar ? Math.min(100, (volume / (avgVolume as number)) * 100) : 0;

  return (
    <div className="mt-2">
      <dl className="grid grid-cols-3 gap-x-3 gap-y-2 sm:grid-cols-5">
        {cells.map((cell) => (
          <div key={cell.label} className="min-w-0 border-l border-line pl-2 first:border-l-0 first:pl-0">
            <dt className="text-[11px] text-fg-3">{cell.label}</dt>
            <dd className="mono tnum truncate text-[13px] text-fg-2" title={cell.value}>
              {cell.value}
            </dd>
          </div>
        ))}
      </dl>

      {hasBar ? (
        <div className="mt-2">
          <div className="flex items-baseline justify-between text-[11px] text-fg-3">
            <span>量能</span>
            <span className="mono tnum">
              20 日均量 {num(avgVolume as number, 0)}
            </span>
          </div>
          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-ink-800">
            <div
              className="h-full rounded-full"
              style={{
                width: ratio.toFixed(1) + "%",
                background:
                  quote && quote.change !== null && quote.change !== undefined && quote.change > 0
                    ? "var(--color-up)"
                    : "var(--color-down)",
              }}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * 報價區（桌機）。手機版改用 QuoteSummary（compact）+ 圖表 + QuoteDetail，
 * 讓首屏就能看到圖表。
 */
export function QuoteCard({
  item,
  quote,
  marketLabel,
  symbol,
  delayed,
  note,
  detailOpen,
  onDetailChange,
  compact,
  avgVolume,
}: QuoteCardProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = detailOpen ?? internalOpen;
  const toggleDetail = () => {
    if (onDetailChange) onDetailChange(!open);
    else setInternalOpen(!open);
  };

  return (
    <Card className="rise">
      <CardHeader className="gap-1 px-4 py-3 sm:px-5">
        <div className="flex w-full flex-col">
          <QuoteSummary
            item={item}
            quote={quote}
            marketLabel={marketLabel}
            symbol={symbol}
            delayed={delayed}
            note={note}
            compact={compact}
          />

          <div className="mt-1">
            <button
              type="button"
              onClick={toggleDetail}
              aria-expanded={open}
              className="t-fast text-[11px] text-fg-3 underline decoration-dotted underline-offset-2 hover:text-fg-2"
            >
              {open ? "收起明細" : "明細"}
            </button>
          </div>
        </div>
      </CardHeader>

      {open ? (
        <CardContent className="px-4 pb-3 sm:px-5">
          <QuoteDetail quote={quote} symbol={symbol} avgVolume={avgVolume} />
        </CardContent>
      ) : null}
    </Card>
  );
}
