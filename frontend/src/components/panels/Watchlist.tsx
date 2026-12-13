import { Card, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { TickerPriceChange } from "../kibo/ticker";
import { cn } from "../../lib/utils";
import { digitsOf, num } from "../../lib/format";
import type { ListItem } from "../../types";

export function itemSymbol(item: ListItem): string {
  return item.code ?? item.symbol ?? "";
}

type Props = {
  items: ListItem[];
  selected: string;
  onSelect: (symbol: string) => void;
  marketLabel: string;
  /** 該市場是否為延遲資料，旗標由 /api/health 帶出 */
  delayed: boolean;
  /** 後端帶的延遲說明文字 */
  note: string | null;
};

export function Watchlist({ items, selected, onSelect, marketLabel, delayed, note }: Props) {
  return (
    <Card className="rise overflow-hidden lg:sticky lg:top-[76px]">
      <CardHeader className="px-4 py-3">
        <CardTitle>自選清單</CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <span className="mono">{items.length} 檔 · {marketLabel}</span>
          {delayed ? (
            <span
              className="rounded-key bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent"
              title={note ?? undefined}
            >
              延遲
            </span>
          ) : null}
        </CardDescription>
      </CardHeader>

      <div className="max-h-[220px] overflow-y-auto lg:max-h-[520px]">
        {items.length === 0 ? (
          <p className="px-4 py-3 text-xs text-fg-3">尚未提供</p>
        ) : (
          items.map((item) => {
            const symbol = itemSymbol(item);
            const quote = item.quote ?? null;
            const active = symbol === selected;
            const digits = digitsOf(quote?.price ?? null);
            const changePct = quote?.change_pct ?? null;

            return (
              <button
                key={symbol}
                type="button"
                onClick={() => onSelect(symbol)}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "flex h-11 w-full items-center justify-between gap-3 border-b border-line px-4 text-left t-fast",
                  active
                    ? "bg-ink-800 shadow-[inset_2px_0_0_#d9a441]"
                    : "hover:bg-ink-800",
                )}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[13px] font-medium leading-tight text-fg">
                    {item.name}
                  </span>
                  <span className="flex items-center gap-2 text-[11px] leading-tight text-fg-3">
                    <span className="mono">{symbol}</span>
                    <span className="truncate">{quote?.source ?? "尚未提供"}</span>
                    {delayed ? (
                      <span
                        className="shrink-0 rounded-key bg-accent-soft px-1.5 text-[10px] font-medium text-accent"
                        title={note ?? undefined}
                      >
                        延遲
                      </span>
                    ) : null}
                  </span>
                </span>

                <span className="flex shrink-0 flex-col items-end">
                  <span className="mono tnum text-[13px] font-medium leading-tight text-fg">
                    {quote?.price === null || quote?.price === undefined
                      ? "尚未提供"
                      : num(quote.price, digits)}
                  </span>
                  {changePct === null ? (
                    <span className="text-[11px] leading-tight text-fg-3">尚未提供</span>
                  ) : (
                    <TickerPriceChange
                      change={changePct}
                      isPercent
                      className="text-[11px] leading-tight"
                    />
                  )}
                </span>
              </button>
            );
          })
        )}
      </div>
    </Card>
  );
}
