import { useEffect, useRef, useState } from "react";

import { Card, CardContent, CardHeader } from "../ui/card";
import { cn } from "../../lib/utils";
import { digitsOf, formatDateTime, num, signed } from "../../lib/format";
import type { ListItem, Quote } from "../../types";

type Props = {
  item: ListItem | null;
  quote: Quote | null;
  marketLabel: string;
  symbol: string;
  /** 是否延遲資料，旗標由 /api/health 帶出 */
  delayed: boolean;
  /** 後端帶的延遲說明文字 */
  note: string | null;
  /** 受控模式：詳細數據的展開狀態（桌機面板用） */
  detailOpen?: boolean;
  onDetailChange?: (open: boolean) => void;
};

function volumeUnit(market: string, symbol: string): string {
  if (market === "twse") return "張";
  if (market === "crypto") return symbol.replace(/USDT$/, "") || "基幣";
  return "股";
}

const MISSING = "尚未提供";

/**
 * 報價區。
 *
 * 舊版是「價格 + 七格數字方塊（開高低收／成交量／資料時間／資料來源）」，
 * 第一屏的視覺重點被稀釋；現在第一屏只留價格與漲跌，
 * 其餘（開高低收、成交量、資料時間、來源）收在一行小字裡，
 * 資料時間與來源另外固定顯示，展開「詳細數據」才看得到其餘欄位。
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
}: Props) {
  const [flash, setFlash] = useState(false);
  const [internalOpen, setInternalOpen] = useState(false);
  const open = detailOpen ?? internalOpen;
  const toggleDetail = () => {
    if (onDetailChange) onDetailChange(!open);
    else setInternalOpen(!open);
  };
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

  const detailCells: { label: string; value: string }[] = [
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
      label: "成交量（" + volumeUnit(quote?.market ?? "", symbol) + "）",
      value: quote?.volume === null || quote?.volume === undefined ? MISSING : num(quote.volume, 0),
    },
  ];

  return (
    <Card className="rise">
      <CardHeader className="gap-1 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          <h1 className="truncate text-lg font-bold leading-tight text-fg sm:text-xl">
            {item?.name ?? MISSING}
          </h1>
          <span className="mono text-xs text-fg-3">
            {symbol || MISSING} · {marketLabel}
          </span>
        </div>
      </CardHeader>

      <CardContent className="px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span
            className={cn(
              "mono tnum rounded-key text-[32px] font-bold leading-none sm:text-4xl",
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
          <span className={"mono tnum text-sm font-medium " + changeTone}>
            {quote?.change === null || quote?.change === undefined
              ? MISSING
              : signed(quote.change, digits)}
            {"  "}
            {quote?.change_pct === null || quote?.change_pct === undefined
              ? MISSING
              : signed(quote.change_pct, 2) + "%"}
          </span>
        </div>

        <p className="mono mt-2 text-[11px] leading-relaxed text-fg-3">
          資料時間 {asOf} · 來源 {quote?.source ?? MISSING}
          {delayed && note ? " · " + note : ""}
        </p>

        <div className="mt-2">
          <button
            type="button"
            onClick={toggleDetail}
            aria-expanded={open}
            className="t-fast text-[11px] text-fg-3 underline decoration-dotted underline-offset-2 hover:text-fg-2"
          >
            {open ? "收起詳細數據" : "詳細數據"}
          </button>

          {open ? (
            <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3 xl:grid-cols-5">
              {detailCells.map((cell) => (
                <div key={cell.label} className="min-w-0">
                  <dt className="text-[11px] text-fg-3">{cell.label}</dt>
                  <dd className="mono tnum truncate text-[13px] text-fg-2" title={cell.value}>
                    {cell.value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
