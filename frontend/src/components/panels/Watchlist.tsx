import { useMemo, useState } from "react";

import { TickerPriceChange } from "../kibo/ticker";
import { cn } from "../../lib/utils";
import { digitsOf, num, signed } from "../../lib/format";
import type { ListItem } from "../../types";

export function itemSymbol(item: ListItem): string {
  return item.code ?? item.symbol ?? "";
}

export type WatchGroupOption = { id: string; name: string; symbols: string[] };

type Props = {
  items: ListItem[];
  selected: string;
  onSelect: (symbol: string) => void;
  /** 自選清單分組（沿用設定面板的分組；空字串＝全部） */
  groups?: WatchGroupOption[];
  activeGroup?: string;
  onGroupChange?: (id: string) => void;
};

type SortKey = "default" | "change";

/**
 * 標的清單。
 *
 * 對照 TradingView Watchlist（Symbol／Last／Chg／Chg% 四欄 + 群組折疊）、
 * Binance 右欄（搜尋框 + 標籤頁）與 CMoney 個股頁（搜尋框）後補上：
 * 搜尋框、分組頁籤、欄位表頭與漲跌額；排序可切「漲跌」。
 */
export function Watchlist({
  items,
  selected,
  onSelect,
  groups,
  activeGroup,
  onGroupChange,
}: Props) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("default");

  const visibleGroups = useMemo(() => {
    const list = (groups ?? []).filter((group) => group.symbols.length > 0);
    return list.length > 0 ? [{ id: "", name: "全部", symbols: [] }, ...list] : [];
  }, [groups]);

  const group = visibleGroups.find((item) => item.id === (activeGroup ?? "")) ?? null;

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    let out = items.filter((item) => {
      const symbol = itemSymbol(item);
      if (group && group.symbols.length > 0 && !group.symbols.includes(symbol)) return false;
      if (!needle) return true;
      return (
        (item.name ?? "").toLowerCase().includes(needle) ||
        symbol.toLowerCase().includes(needle)
      );
    });
    if (sort === "change") {
      out = [...out].sort((a, b) => {
        const av = a.quote?.change_pct ?? null;
        const bv = b.quote?.change_pct ?? null;
        if (av === null) return 1;
        if (bv === null) return -1;
        return bv - av;
      });
    }
    return out;
  }, [items, query, sort, group]);

  return (
    <div className="flex flex-col">
      {/* 搜尋 + 排序 */}
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜尋名稱或代號"
          aria-label="搜尋標的"
          className="mono min-w-0 flex-1 rounded-[6px] border border-line bg-ink-900 px-2 py-1 text-label text-fg placeholder:text-fg-3"
        />
        <button
          type="button"
          onClick={() => setSort((prev) => (prev === "change" ? "default" : "change"))}
          aria-pressed={sort === "change"}
          title="依漲跌幅排序"
          className={cn(
            "t-fast shrink-0 rounded-[6px] border px-1.5 py-1 text-label",
            sort === "change"
              ? "border-accent/50 bg-accent-soft text-accent"
              : "border-line text-fg-3 hover:text-fg-2",
          )}
        >
          漲跌
        </button>
      </div>

      {/* 分組頁籤 */}
      {visibleGroups.length > 1 ? (
        <div
          className="scroll-compact flex gap-1 overflow-x-auto border-b border-line px-3 py-1.5"
          data-scroll-area="watchlist-groups"
        >
          {visibleGroups.map((item) => (
            <button
              key={item.id || "all"}
              type="button"
              onClick={() => onGroupChange?.(item.id)}
              aria-pressed={(activeGroup ?? "") === item.id}
              className={cn(
                "t-fast shrink-0 rounded-[6px] border px-2 py-0.5 text-label",
                (activeGroup ?? "") === item.id
                  ? "border-accent/50 bg-accent-soft text-accent"
                  : "border-line text-fg-3 hover:text-fg-2",
              )}
            >
              {item.name}
              {item.symbols.length > 0 ? " " + item.symbols.length : ""}
            </button>
          ))}
        </div>
      ) : null}

      {/* 欄位表頭 */}
      <div className="flex items-baseline justify-between gap-3 border-b border-line px-4 py-1.5 text-label text-fg-3">
        <span>標的</span>
        <span className="flex shrink-0 gap-2">
          <span>最新</span>
          <span className="w-[62px] text-right">漲跌</span>
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="px-4 py-3 text-label text-fg-3">
          {items.length === 0 ? "尚未提供" : "沒有符合的標的"}
        </p>
      ) : null}

      {rows.map((item) => {
        const symbol = itemSymbol(item);
        const quote = item.quote ?? null;
        const active = symbol === selected;
        const digits = digitsOf(quote?.price ?? null);
        const changePct = quote?.change_pct ?? null;
        const change = quote?.change ?? null;

        return (
          <button
            key={symbol}
            type="button"
            onClick={() => onSelect(symbol)}
            aria-current={active ? "true" : undefined}
            className={cn(
              "t-fast flex w-full items-center justify-between gap-3 border-b border-line/60 px-4 py-2 text-left",
              active ? "bg-ink-800 shadow-[inset_2px_0_0_#d9a441]" : "hover:bg-ink-800",
            )}
          >
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-body font-medium leading-tight text-fg">
                {item.name}
              </span>
              <span className="mono truncate text-label leading-tight text-fg-3">{symbol}</span>
            </span>

            <span className="flex shrink-0 items-baseline gap-2">
              <span className="mono tnum text-body font-medium leading-tight text-fg">
                {quote?.price === null || quote?.price === undefined
                  ? "尚未提供"
                  : num(quote.price, digits)}
              </span>
              <span className="flex w-[62px] flex-col items-end">
                {change === null || change === undefined ? (
                  <span className="text-label leading-tight text-fg-3">尚未提供</span>
                ) : (
                  <span className="mono tnum text-label leading-tight text-fg-2">
                    {signed(change, digits)}
                  </span>
                )}
                {changePct === null ? (
                  <span className="text-label leading-tight text-fg-3">尚未提供</span>
                ) : (
                  <TickerPriceChange
                    change={changePct}
                    isPercent
                    className="text-label leading-tight"
                  />
                )}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
