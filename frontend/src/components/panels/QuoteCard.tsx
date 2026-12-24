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

  /* 最佳買賣價：後端沒帶五檔就是 null（顯示尚未提供，不填假數字） */
  const book = quote?.order_book ?? null;
  const bestBid = book?.bids?.[0]?.price ?? book?.best_bid ?? null;
  const bestAsk = book?.asks?.[0]?.price ?? book?.best_ask ?? null;
  const bestBidSize = book?.bids?.[0]?.size ?? null;
  const bestAskSize = book?.asks?.[0]?.size ?? null;
  const bookTime = book?.time ?? null;

  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h1
            className={cn(
              "truncate font-bold leading-tight text-fg",
              compact ? "text-secondary" : "text-title sm:text-title",
            )}
          >
            {item?.name ?? MISSING}
          </h1>
          <span className="mono truncate text-label text-fg-3">
            {symbol || MISSING} · {marketLabel}
          </span>
        </div>

        <div className="flex shrink-0 items-baseline gap-2">
          <span
            className={cn(
              "mono tnum rounded-key font-bold leading-none",
              compact ? "text-title" : "text-display",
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
          <span className={"mono tnum font-medium " + changeTone + " text-label"}>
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

      <p className="mono mt-1 text-label leading-relaxed text-fg-3">
        更新 {clockOf(quote?.ts ?? null)} · 資料時間 {asOf} · 來源 {quote?.source ?? MISSING}
        {delayed && note ? " · " + note : ""}
      </p>

      {/* 買賣價：最佳買賣價（來源實際提供時才有數字）；精簡模式沒有買賣價就不佔行 */}
      {(!compact || bestBid !== null || bestAsk !== null) && (
      <div className="mono mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-label">
        <span className="text-fg-3">
          買{" "}
          <span className="tnum font-bold text-up">
            {bestBid === null ? MISSING : num(bestBid, digits)}
          </span>
          {bestBidSize === null ? null : (
            <span className="tnum text-fg-3"> ×{num(bestBidSize, 0)}</span>
          )}
        </span>
        <span className="text-fg-3">
          賣{" "}
          <span className="tnum font-bold text-down">
            {bestAsk === null ? MISSING : num(bestAsk, digits)}
          </span>
          {bestAskSize === null ? null : (
            <span className="tnum text-fg-3"> ×{num(bestAskSize, 0)}</span>
          )}
        </span>
        {bookTime ? <span className="text-fg-3">報價時間 {bookTime}</span> : null}
      </div>
      )}

      <RangeBar quote={quote} digits={digits} />
    </div>
  );
}

/**
 * 盤中高低區間：現價落在「最低～最高」之間的哪裡。
 *
 * 三個數字都來自報價本身（quote.high / low / price）；缺任何一個就不畫，
 * 不會用估的值補。
 */
function RangeBar({
  quote,
  digits,
}: {
  quote: Quote | null;
  digits: number;
}) {
  const price = quote?.price ?? null;
  const high = quote?.high ?? null;
  const low = quote?.low ?? null;
  if (price === null || high === null || low === null || high <= low) return null;

  const ratio = Math.min(1, Math.max(0, (price - low) / (high - low)));
  const percent = Math.round(ratio * 100);
  const rising = (quote?.change ?? 0) >= 0;
  const color = rising ? "var(--color-up)" : "var(--color-down)";

  return (
    <div className="mt-2">
      <div className="flex items-baseline justify-between gap-2 text-label text-fg-3">
        <span className="mono tnum">低 {num(low, digits)}</span>
        <span className="mono tnum">區間位置 {percent}%</span>
        <span className="mono tnum">高 {num(high, digits)}</span>
      </div>
      <div className="relative mt-1 h-1.5 w-full rounded-full bg-ink-800">
        <div
          className="absolute inset-y-0 left-0 rounded-full"
          style={{ width: percent + "%", background: color, opacity: 0.4 }}
        />
        <div
          className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-ink-900"
          style={{ left: percent + "%", background: color }}
        />
      </div>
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
            <dt className="text-label text-fg-3">{cell.label}</dt>
            <dd className="mono tnum truncate text-body text-fg-2" title={cell.value}>
              {cell.value}
            </dd>
          </div>
        ))}
      </dl>

      {hasBar ? (
        <div className="mt-2">
          <div className="flex items-baseline justify-between text-label text-fg-3">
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

      <OrderBookBlock quote={quote} digits={digits} />
    </div>
  );
}

/**
 * 五檔（買賣五檔）。
 *
 * 單位查證（2026-12-13）：TWSE「集中市場交易制度介紹」明文寫「對外揭示撮合後
 * 未成交買賣五檔價量（…10張…）」與「未成交最高五檔買進申報價格與張數」，
 * 因此台股五檔量以「張」顯示是來源明文，不是依數值量級推斷。
 * MIS API 的 f／g 欄位本身沒有標單位，文件依據是上列交易制度頁。
 * 來源：https://www.twse.com.tw/zh/products/system/trading.html
 *
 * 數字全部來自後端實際抓到的來源（目前只有台股 MIS 提供五檔）；沒有資料就寫
 * 「尚未提供」，不用任何示範數字補位。
 */
function OrderBookBlock({
  quote,
  digits,
}: {
  quote: Quote | null;
  digits: number;
}) {
  const book = quote?.order_book ?? null;
  const unit = volumeUnit(quote?.market ?? "", quote?.symbol ?? "");
  const asks = book?.asks ?? [];
  const bids = book?.bids ?? [];

  if (!book || (asks.length === 0 && bids.length === 0)) {
    return (
      <div className="mt-3">
        <p className="text-label font-bold text-fg-3">五檔</p>
        <p className="text-label text-fg-3">尚未提供</p>
      </div>
    );
  }

  const askRows = asks.slice(0, 5);
  const bidRows = bids.slice(0, 5);

  return (
    <div className="mt-3">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-label font-bold tracking-wide text-fg-3">
          五檔（申報張數・單位：{unit}）
        </p>
        {book.time ? (
          <span className="mono text-label text-fg-3">
            報價時間 {book.time}
            {book.date ? " · " + book.date : ""}
          </span>
        ) : null}
      </div>

      <div className="mt-1 grid grid-cols-2 gap-x-4">
        <div className="flex flex-col">
          {askRows.map((level, index) => (
            <div
              key={"ask-" + index}
              className="flex items-baseline justify-between gap-2 border-b border-line py-0.5"
            >
              <span className="text-label text-fg-3">賣{levelLabel(index)}</span>
              <span className="mono tnum text-down">
                {level.price === null ? MISSING : num(level.price, digits)}
              </span>
              <span className="mono tnum w-12 text-right text-fg-3">
                {level.size === null ? MISSING : num(level.size, 0)}
              </span>
            </div>
          ))}
        </div>

        <div className="flex flex-col">
          {bidRows.map((level, index) => (
            <div
              key={"bid-" + index}
              className="flex items-baseline justify-between gap-2 border-b border-line py-0.5"
            >
              <span className="text-label text-fg-3">買{levelLabel(index)}</span>
              <span className="mono tnum text-up">
                {level.price === null ? MISSING : num(level.price, digits)}
              </span>
              <span className="mono tnum w-12 text-right text-fg-3">
                {level.size === null ? MISSING : num(level.size, 0)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 檔位序號：0 → 一、1 → 二 … */
function levelLabel(index: number): string {
  return ["一", "二", "三", "四", "五"][index] ?? String(index + 1);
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
              className="t-fast text-label text-fg-3 underline decoration-dotted underline-offset-2 hover:text-fg-2"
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
