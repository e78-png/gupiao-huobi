import { useEffect, useRef, useState } from "react";

import { Badge } from "../ui/badge";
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
};

function volumeUnit(market: string, symbol: string): string {
  if (market === "twse") return "張";
  if (market === "crypto") return symbol.replace(/USDT$/, "") || "基幣";
  return "股";
}

const MISSING = "尚未提供";

export function QuoteCard({ item, quote, marketLabel, symbol, delayed, note }: Props) {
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

  const cells: { label: string; value: string }[] = [
    { label: "開盤", value: quote?.open === null || quote?.open === undefined ? MISSING : num(quote.open, digits) },
    { label: "最高", value: quote?.high === null || quote?.high === undefined ? MISSING : num(quote.high, digits) },
    { label: "最低", value: quote?.low === null || quote?.low === undefined ? MISSING : num(quote.low, digits) },
    {
      label: "昨收",
      value: quote?.prev_close === null || quote?.prev_close === undefined ? MISSING : num(quote.prev_close, digits),
    },
    {
      label: "成交量（" + volumeUnit(quote?.market ?? "", symbol) + "）",
      value: quote?.volume === null || quote?.volume === undefined ? MISSING : num(quote.volume, 0),
    },
    {
      label: "資料時間",
      // as_of 是後端直接給的顯示字串（例如「2026-12-11（美東收盤）」），不當成時間戳解析
      value: quote?.as_of
        ? quote.as_of
        : formatDateTime(quote?.ts ?? null) === "—"
          ? MISSING
          : formatDateTime(quote?.ts ?? null),
    },
    { label: "資料來源", value: quote?.source ?? MISSING },
  ];

  return (
    <Card className="rise">
      <CardHeader className="flex-wrap">
        <div className="flex min-w-0 flex-wrap items-baseline gap-2">
          <h1 className="truncate text-xl font-bold leading-tight text-fg sm:text-2xl">
            {item?.name ?? MISSING}
          </h1>
          <span className="mono rounded-key bg-ink-800 px-2 py-0.5 text-xs text-fg-3">
            {symbol || MISSING}
          </span>
          <span className="text-xs text-fg-3">{marketLabel}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {delayed ? (
            <Badge variant="accent" title={note ?? undefined}>
              {note ?? MISSING}
            </Badge>
          ) : null}
        </div>
      </CardHeader>

      <CardContent>
        <div className="flex flex-wrap items-baseline gap-4">
          <span
            className={cn(
              "mono tnum rounded-key text-3xl font-bold leading-none",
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

        <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-control bg-line sm:grid-cols-4 xl:grid-cols-7">
          {cells.map((cell) => (
            <div key={cell.label} className="min-w-0 bg-ink-900 px-4 py-3">
              <span className="block text-xs text-fg-3">{cell.label}</span>
              <span
                className={
                  "mono tnum block text-[13px] font-medium text-fg " +
                  (cell.label === "資料時間" ? "whitespace-nowrap" : "truncate")
                }
                title={cell.value}
              >
                {cell.value}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
