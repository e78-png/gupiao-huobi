import { useEffect, useMemo, useState } from "react";

import { TickerPriceChange } from "../kibo/ticker";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { digitsOf, num, signed } from "../../lib/format";
import { useLiveQuote, useLiveQuotes } from "../../lib/live-quotes";
import type { ListItem, SearchSymbolsPayload } from "../../types";

export function itemSymbol(item: ListItem): string {
  return item.code ?? item.symbol ?? "";
}

export type WatchGroupOption = { id: string; name: string; symbols: string[] };

type Props = {
  items: ListItem[];
  selected: string;
  onSelect: (symbol: string) => void;
  /** 從市場目錄搜尋結果選取（可能不在自選清單內） */
  onPickItem?: (item: ListItem) => void;
  /** 目前市場；啟用該市場完整目錄搜尋（台股另含上市／上櫃／ETF／產業） */
  market?: string;
  /** 自選清單分組（沿用設定面板的分組；空字串＝全部） */
  groups?: WatchGroupOption[];
  activeGroup?: string;
  onGroupChange?: (id: string) => void;
};

type SortKey = "default" | "change";

const SEARCH_PLACEHOLDER: Record<string, string> = {
  twse: "搜尋代號、名稱、產業（如 0050、半導體）",
  us: "搜尋美股代號或公司名稱（如 AAPL、Tesla）",
  crypto: "搜尋幣種代號或名稱（如 BTC、ETH）",
  gold: "搜尋黃金標的（如 PAXG、黃金 ETF）",
};

const BOARD_FALLBACK = [
  { key: "twse_stock", label: "上市股票", exchange: "twse", category: "stock", count: 0 },
  { key: "tpex_stock", label: "上櫃股票", exchange: "tpex", category: "stock", count: 0 },
  { key: "twse_etf", label: "上市 ETF", exchange: "twse", category: "etf", count: 0 },
  { key: "tpex_etf", label: "上櫃 ETF", exchange: "tpex", category: "etf", count: 0 },
];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function itemMeta(item: ListItem): string {
  return [
    item.exchange_label,
    item.category_label,
    item.category === "etf" ? item.etf_type : item.industry,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 單列只訂閱自己的代號：其他標的跳動不會讓整張清單重畫 */
function WatchRow({
  item,
  active,
  showMeta,
  onPick,
}: {
  item: ListItem;
  active: boolean;
  showMeta: boolean;
  onPick: () => void;
}) {
  const symbol = itemSymbol(item);
  const live = useLiveQuote(symbol);
  const quote = live ?? item.quote ?? null;
  const digits = digitsOf(quote?.price ?? null);
  const changePct = quote?.change_pct ?? null;
  const change = quote?.change ?? null;
  const meta = showMeta ? itemMeta(item) : "";

  return (
    <button
      type="button"
      onClick={onPick}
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
        <span className="mono truncate text-label leading-tight text-fg-3">
          {symbol}
          {meta ? <span className="ml-1.5 font-sans text-fg-3">{meta}</span> : null}
        </span>
      </span>

      <span className="flex shrink-0 items-baseline gap-2">
        <span className="mono tnum text-body font-medium leading-tight text-fg">
          {quote?.price === null || quote?.price === undefined
            ? "尚未提供"
            : num(quote.price, digits)}
        </span>
        <span className="flex w-[62px] flex-col items-end">
          {change === null || change === undefined ? (
            <span className="text-label leading-tight text-fg-3">—</span>
          ) : (
            <span className="mono tnum text-label leading-tight text-fg-2">
              {signed(change, digits)}
            </span>
          )}
          {changePct === null ? (
            <span className="text-label leading-tight text-fg-3">—</span>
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
}

/**
 * 標的清單。
 *
 * 對照 TradingView Watchlist（Symbol／Last／Chg／Chg% 四欄 + 群組折疊）、
 * Binance 右欄（搜尋框 + 標籤頁）與 CMoney 個股頁（搜尋框）後補上：
 * 搜尋框、分組頁籤、欄位表頭與漲跌額；排序可切「漲跌」。
 * 台股市場搜尋改走後端目錄，可用代號／名稱並依上市、上櫃、ETF、產業分類篩選。
 */
export function Watchlist({
  items,
  selected,
  onSelect,
  onPickItem,
  market,
  groups,
  activeGroup,
  onGroupChange,
}: Props) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("default");
  const [boardKey, setBoardKey] = useState("");
  const [industry, setIndustry] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [catalog, setCatalog] = useState<SearchSymbolsPayload | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const catalogSearch = ["twse", "us", "crypto", "gold"].includes(market ?? "");
  const twCatalog = market === "twse";
  const [boardExchange, boardCategory] = boardKey ? boardKey.split("_") : ["", ""];
  const trimmedQuery = query.trim();
  const searchActive =
    catalogSearch &&
    (twCatalog
      ? Boolean(trimmedQuery) || Boolean(boardKey) || Boolean(industry)
      : Boolean(trimmedQuery));

  useEffect(() => {
    setQuery("");
    setDebouncedQuery("");
    setBoardKey("");
    setIndustry("");
    setCatalog(null);
    setSearchError(null);
  }, [market]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(trimmedQuery), 220);
    return () => window.clearTimeout(timer);
  }, [trimmedQuery]);

  // 台股即使還沒輸入關鍵字也先取一次 facets，讓分類與產業選單有實際筆數可選；
  // 其他市場等輸入關鍵字才查目錄，避免一次列出整份清單。
  useEffect(() => {
    if (!catalogSearch || (!twCatalog && !debouncedQuery)) {
      setCatalog(null);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let alive = true;
    setSearching(true);
    setSearchError(null);
    api
      .searchSymbols({
        query: debouncedQuery,
        market,
        exchange: twCatalog ? boardExchange : "",
        category: twCatalog ? boardCategory : "",
        industry: twCatalog && boardCategory !== "etf" ? industry : "",
        limit: 200,
      })
      .then((data) => {
        if (!alive) return;
        setCatalog(data);
      })
      .catch((error) => {
        if (!alive) return;
        setCatalog(null);
        setSearchError(errorText(error));
      })
      .finally(() => {
        if (alive) setSearching(false);
      });
    return () => {
      alive = false;
    };
  }, [
    catalogSearch,
    twCatalog,
    market,
    debouncedQuery,
    boardExchange,
    boardCategory,
    industry,
  ]);

  const visibleGroups = useMemo(() => {
    const list = (groups ?? []).filter((group) => group.symbols.length > 0);
    return list.length > 0 ? [{ id: "", name: "全部", symbols: [] }, ...list] : [];
  }, [groups]);

  const group = visibleGroups.find((item) => item.id === (activeGroup ?? "")) ?? null;
  // 只有依漲跌排序時才需要整張清單跟著報價重排；預設排序由各列自己訂閱
  const liveQuotes = useLiveQuotes(sort === "change" && !searchActive);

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
        const av = (liveQuotes[itemSymbol(a)] ?? a.quote)?.change_pct ?? null;
        const bv = (liveQuotes[itemSymbol(b)] ?? b.quote)?.change_pct ?? null;
        if (av === null) return 1;
        if (bv === null) return -1;
        return bv - av;
      });
    }
    return out;
  }, [items, query, sort, group, liveQuotes]);

  const boards = catalog?.facets.boards?.length ? catalog.facets.boards : BOARD_FALLBACK;
  const industries = catalog?.facets.industries ?? [];
  const pending =
    searchActive && (searching || trimmedQuery !== debouncedQuery);
  const searchRows = catalog?.items ?? [];
  const shownRows = searchActive ? searchRows : rows;

  return (
    <div className="flex flex-col">
      {/* 搜尋 + 排序 */}
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={
            catalogSearch
              ? SEARCH_PLACEHOLDER[market ?? ""] ?? "搜尋名稱或代號"
              : "搜尋名稱或代號"
          }
          aria-label="搜尋標的"
          className="mono min-w-0 flex-1 rounded-[6px] border border-line bg-ink-900 px-2 py-1 text-label text-fg placeholder:text-fg-3"
        />
        {!searchActive ? (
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
        ) : null}
      </div>

      {/* 台股目錄：市場／分類篩選 */}
      {twCatalog ? (
        <div className="border-b border-line">
          <div
            className="scroll-compact flex gap-1 overflow-x-auto px-3 py-1.5"
            data-scroll-area="watchlist-boards"
          >
            <button
              type="button"
              onClick={() => {
                setBoardKey("");
                setIndustry("");
              }}
              aria-pressed={!boardKey && !industry}
              className={cn(
                "t-fast shrink-0 rounded-[6px] border px-2 py-0.5 text-label",
                !boardKey && !industry
                  ? "border-accent/50 bg-accent-soft text-accent"
                  : "border-line text-fg-3 hover:text-fg-2",
              )}
            >
              全部
              {catalog?.facets.total ? " " + catalog.facets.total : ""}
            </button>
            {boards.map((board) => (
              <button
                key={board.key}
                type="button"
                onClick={() => {
                  setBoardKey(board.key);
                  if (board.category === "etf") setIndustry("");
                }}
                aria-pressed={boardKey === board.key}
                className={cn(
                  "t-fast shrink-0 rounded-[6px] border px-2 py-0.5 text-label",
                  boardKey === board.key
                    ? "border-accent/50 bg-accent-soft text-accent"
                    : "border-line text-fg-3 hover:text-fg-2",
                )}
              >
                {board.label}
                {board.count ? " " + board.count : ""}
              </button>
            ))}
          </div>
          {boardCategory !== "etf" && industries.length > 0 ? (
            <div className="px-3 pb-1.5">
              <select
                value={industry}
                onChange={(event) => setIndustry(event.target.value)}
                aria-label="產業分類"
                className="w-full rounded-[6px] border border-line bg-ink-900 px-2 py-1 text-label text-fg"
              >
                <option value="">產業分類：全部</option>
                {industries.map((row) => (
                  <option key={`${row.code}-${row.name}`} value={row.code || row.name}>
                    {row.code ? row.code + " " : ""}
                    {row.name}（{row.count}）
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 分組頁籤（只作用於自選清單，搜尋台股目錄時不套用） */}
      {!searchActive && !twCatalog ? (
        <p className="border-b border-line px-3 py-1.5 text-label text-fg-3">
          {market === "us"
            ? "輸入代號或公司名稱可搜尋完整美股目錄（SEC 10,000+ 檔，選取後即時補抓日線）"
            : market === "crypto"
              ? "輸入幣種代號可搜尋 Binance 全部 USDT 現貨交易對（選取後即時補抓報價與 K 線）"
              : "輸入代號可搜尋黃金現貨代理、期貨與黃金 ETF 目錄"}
        </p>
      ) : null}

      {!searchActive && visibleGroups.length > 1 ? (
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
        <span>
          {searchActive && catalog
            ? `搜尋結果 ${catalog.total}${catalog.total > catalog.count ? "（顯示前 " + catalog.count + " 筆）" : ""}`
            : "標的"}
        </span>
        <span className="flex shrink-0 gap-2">
          <span>最新</span>
          <span className="w-[62px] text-right">漲跌</span>
        </span>
      </div>

      {searchActive && pending ? (
        <p className="px-4 py-3 text-label text-fg-3">搜尋中…</p>
      ) : null}

      {searchActive && !pending && searchError ? (
        <p className="px-4 py-3 text-label text-down">搜尋失敗：{searchError}</p>
      ) : null}

      {!pending && shownRows.length === 0 ? (
        <p className="px-3 py-3 text-label text-fg-3">
          {searchActive ? "沒有符合的標的（可改用代號或放寬分類）" : items.length === 0 ? "尚未提供" : "沒有符合的標的"}
        </p>
      ) : null}

      {!pending
        ? shownRows.map((item) => {
            const symbol = itemSymbol(item);
            return (
              <WatchRow
                key={symbol}
                item={item}
                active={symbol === selected}
                showMeta={catalogSearch}
                onPick={() =>
                  searchActive
                    ? onPickItem
                      ? onPickItem(item)
                      : onSelect(symbol)
                    : onSelect(symbol)
                }
              />
            );
          })
        : null}

      {searchActive && !pending && catalog && catalog.total > catalog.count ? (
        <p className="px-3 py-2 text-label text-fg-3">
          共 {catalog.total} 筆，僅顯示前 {catalog.count} 筆；輸入代號或名稱可縮小範圍。
        </p>
      ) : null}
    </div>
  );
}
