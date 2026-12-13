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
};

/**
 * 標的清單。
 *
 * 舊版每一列都印出資料來源與「延遲」徽章，32 列就是 32 份重複噪音；
 * 現在只留名稱、代號、價格與漲跌，來源與延遲說明在報價區顯示一次就好。
 */
export function Watchlist({ items, selected, onSelect }: Props) {
  if (items.length === 0) {
    return <p className="px-4 py-3 text-xs text-fg-3">尚未提供</p>;
  }

  return (
    <div className="flex flex-col">
      {items.map((item) => {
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
              "t-fast flex w-full items-center justify-between gap-3 border-b border-line/60 px-4 py-2.5 text-left",
              active ? "bg-ink-800 shadow-[inset_2px_0_0_#d9a441]" : "hover:bg-ink-800",
            )}
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[13px] font-medium leading-tight text-fg">
                {item.name}
              </span>
              <span className="mono truncate text-[11px] leading-tight text-fg-3">{symbol}</span>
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
      })}
    </div>
  );
}
