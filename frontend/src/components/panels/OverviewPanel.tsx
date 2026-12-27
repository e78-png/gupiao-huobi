import { memo, useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  BarChartIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DashboardIcon,
  GlobeIcon,
  ReloadIcon,
  StarIcon,
  TokensIcon,
} from "@radix-ui/react-icons";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { digitsOf, formatDateTime, num, signed, toneClass } from "../../lib/format";
import { useLiveQuotesBatched } from "../../lib/live-quotes";
import type {
  MarketKey,
  OverviewBrief,
  OverviewItem,
  OverviewMarket,
  OverviewPayload,
  Quote,
  SymbolsPayload,
} from "../../types";

type Props = {
  /** 即時報價（SSE 推播）：有更新的就疊在總覽快照上 */
  symbols: SymbolsPayload | null;
  onOpen: (market: MarketKey, symbol: string) => void;
  refreshKey?: number;
};

type SortMode = "default" | "change";
type IconType = typeof DashboardIcon;

const MARKET_KEYS: MarketKey[] = ["twse", "us", "gold", "crypto"];

const MARKET_ICONS: Record<MarketKey, IconType> = {
  twse: BarChartIcon,
  us: GlobeIcon,
  gold: StarIcon,
  crypto: TokensIcon,
};

const DOCK_STORAGE_KEY = "guba-huobi:ov-dock";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shortMarketLabel(label: string): string {
  return label === "加密貨幣" ? "加密" : label;
}

/** 近 30 日走勢：整欄寬度自適應（preserveAspectRatio none），線寬不隨容器縮放。 */
function Sparkline({ points, className }: { points: number[]; className?: string }) {
  if (points.length < 2) return null;
  const W = 100;
  const H = 28;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min;
  const step = W / (points.length - 1);
  const y = (value: number) =>
    span === 0 ? H / 2 : H - 2 - ((value - min) / span) * (H - 4);
  const line = points
    .map((value, index) => `${index === 0 ? "M" : "L"}${(index * step).toFixed(2)},${y(value).toFixed(2)}`)
    .join(" ");
  const area = `${line} L${W},${H} L0,${H} Z`;
  const color =
    span === 0
      ? "var(--color-fg-3)"
      : points[points.length - 1] >= points[0]
        ? "var(--color-up)"
        : "var(--color-down)";
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <path d={area} fill={color} opacity="0.12" />
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function BreadthBar({ adv, flat, dec }: { adv: number; flat: number; dec: number }) {
  const total = adv + flat + dec;
  if (total === 0) {
    return <div className="h-1.5 w-full rounded-full bg-ink-800" aria-hidden="true" />;
  }
  return (
    <div
      className="flex h-1.5 w-full overflow-hidden rounded-full bg-ink-800"
      aria-hidden="true"
    >
      {adv > 0 ? (
        <span className="h-full" style={{ width: `${(adv / total) * 100}%`, backgroundColor: "var(--color-up)" }} />
      ) : null}
      {flat > 0 ? (
        <span
          className="h-full"
          style={{
            width: `${(flat / total) * 100}%`,
            backgroundColor: "var(--color-fg-3)",
            opacity: 0.45,
          }}
        />
      ) : null}
      {dec > 0 ? (
        <span className="h-full" style={{ width: `${(dec / total) * 100}%`, backgroundColor: "var(--color-down)" }} />
      ) : null}
    </div>
  );
}

function BriefRow({
  label,
  items,
  marketKey,
  onOpen,
}: {
  label: string;
  items: OverviewBrief[];
  marketKey: MarketKey;
  onOpen: (market: MarketKey, symbol: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className="shrink-0 text-label font-bold text-fg-3">{label}</span>
      {items.map((item) => (
        <button
          key={item.symbol}
          type="button"
          onClick={() => onOpen(marketKey, item.symbol)}
          title={`${item.name}（${item.symbol}）`}
          className="t-fast flex min-w-0 items-baseline gap-1 rounded-[4px] text-label hover:underline"
        >
          <span className="max-w-[96px] truncate text-fg-2">{item.name}</span>
          <span className={cn("mono tnum shrink-0 font-semibold", toneClass(item.change_pct))}>
            {signed(item.change_pct, 2)}%
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * 頂部區域切換列：黏在頁首下方，圖示＋名稱＋平均漲跌幅，可收合成純圖示。
 * 手機在頁首下方（top-14）；桌機在分頁列下方（top-[97px]）。
 */
function RegionDock({
  markets,
  collapsed,
  active,
  onToggle,
  onJump,
}: {
  markets: OverviewMarket[];
  collapsed: boolean;
  active: string;
  onToggle: () => void;
  onJump: (key: MarketKey | "top") => void;
}) {
  const byKey = new Map(markets.map((market) => [market.key, market]));
  const items: { key: MarketKey | "top"; label: string; icon: IconType; avg: number | null }[] = [
    { key: "top", label: "總覽", icon: DashboardIcon, avg: null },
    ...MARKET_KEYS.map((key) => {
      const market = byKey.get(key);
      return {
        key,
        label: shortMarketLabel(market?.label ?? key),
        icon: MARKET_ICONS[key],
        avg: market?.avg_change_pct ?? null,
      };
    }),
  ];

  return (
    <div className="sticky top-14 z-30 -mx-3 border-b border-line bg-ink-950/90 backdrop-blur sm:-mx-6 md:top-[97px]">
      <div
        className={cn(
          "mx-auto flex w-full max-w-[1600px] items-center gap-2 px-3 sm:px-6",
          collapsed ? "py-1" : "py-1.5",
        )}
      >
        <div
          className="-mb-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pb-1 sm:gap-1.5"
          role="tablist"
          aria-label="總覽區域"
        >
          {items.map((item) => {
            const Icon = item.icon;
            const isActive = active === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onJump(item.key)}
                title={collapsed ? item.label : undefined}
                className={cn(
                  "t-fast inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 text-label sm:gap-1.5 sm:px-2.5",
                  isActive
                    ? "border-accent/60 bg-accent-soft font-semibold text-accent"
                    : "border-line bg-ink-900/70 text-fg-2 hover:border-line-strong hover:text-fg",
                )}
              >
                <Icon aria-hidden className="size-3.5 shrink-0" />
                {!collapsed ? (
                  <>
                    <span>{item.label}</span>
                    {item.avg !== null ? (
                      <span
                        className={cn(
                          "mono tnum hidden sm:inline",
                          !isActive && toneClass(item.avg),
                        )}
                      >
                        {signed(item.avg, 2)}%
                      </span>
                    ) : null}
                  </>
                ) : null}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-label={collapsed ? "展開區域標籤" : "收合區域標籤"}
          title={collapsed ? "展開區域標籤" : "收合區域標籤"}
          className="t-fast inline-flex shrink-0 items-center gap-1 rounded-full border border-line px-1.5 py-1 text-label text-fg-3 hover:border-line-strong hover:text-fg sm:px-2"
        >
          {collapsed ? (
            <ChevronDownIcon aria-hidden className="size-3.5" />
          ) : (
            <ChevronUpIcon aria-hidden className="size-3.5" />
          )}
          <span className="hidden sm:inline">{collapsed ? "展開" : "收合"}</span>
        </button>
      </div>
    </div>
  );
}

function SummaryCard({
  market,
  onJump,
  onOpen,
}: {
  market: OverviewMarket;
  onJump: () => void;
  onOpen: (market: MarketKey, symbol: string) => void;
}) {
  const main = market.benchmarks[0] ?? null;
  const rest = market.benchmarks.slice(1);
  const Icon = MARKET_ICONS[market.key];
  return (
    <Card className="rise flex min-w-0 flex-col">
      <div className="flex items-start justify-between gap-2 border-b border-line px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="flex items-center gap-1.5 text-secondary font-bold text-fg">
              <Icon aria-hidden className="size-4 shrink-0 text-fg-3" />
              {market.label}
            </h3>
            <span className="mono rounded-key bg-ink-800 px-1.5 py-0.5 text-label text-fg-3">
              {market.covered}/{market.count} 檔
            </span>
          </div>
          <p className="mt-0.5 truncate text-label text-fg-3">{market.sub}</p>
        </div>
        <button
          type="button"
          onClick={onJump}
          className="t-fast shrink-0 rounded-[6px] px-1.5 py-0.5 text-label text-fg-3 hover:text-accent"
        >
          看全部 ↓
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-2.5 px-3.5 py-2.5">
        {main ? (
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-label text-fg-2">
                {main.name}
                {main.delayed ? <span className="ml-1 text-fg-3">· 收盤</span> : null}
              </p>
              <p className="mono tnum mt-1 text-display-sm font-semibold leading-none text-fg">
                {num(main.price, digitsOf(main.price))}
              </p>
              <p
                className={cn(
                  "mono tnum mt-1.5 text-label font-semibold",
                  toneClass(main.change_pct),
                )}
              >
                {signed(main.change, digitsOf(main.price))}（{signed(main.change_pct, 2)}%）
              </p>
            </div>
            <Sparkline points={main.spark} className="h-[38px] w-[38%] max-w-[132px] shrink-0" />
          </div>
        ) : (
          <p className="text-label text-fg-3">尚無大盤指數資料</p>
        )}

        {rest.length > 0 ? (
          <div className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-line pt-2">
            {rest.map((bench) => (
              <div
                key={bench.id}
                className="flex min-w-0 flex-col"
                title={bench.name + (bench.as_of ? " · " + bench.as_of : "")}
              >
                <span className="truncate text-label text-fg-3">{bench.name}</span>
                <span className="mono tnum flex items-baseline gap-1.5 text-label text-fg-2">
                  <span className="truncate">{num(bench.price, digitsOf(bench.price))}</span>
                  <span className={cn("shrink-0", toneClass(bench.change_pct))}>
                    {signed(bench.change_pct, 2)}%
                  </span>
                </span>
              </div>
            ))}
          </div>
        ) : null}

        <div className="mt-auto flex flex-col gap-1.5 border-t border-line pt-2.5">
          <BreadthBar
            adv={market.advancers}
            flat={market.unchanged}
            dec={market.decliners}
          />
          <div className="mono flex items-baseline justify-between gap-2 text-label">
            <span className="text-up">▲ {market.advancers}</span>
            <span className="text-fg-3">平 {market.unchanged}</span>
            <span className="text-down">▼ {market.decliners}</span>
            <span className={cn("ml-auto font-semibold", toneClass(market.avg_change_pct))}>
              平均 {signed(market.avg_change_pct, 2)}%
            </span>
          </div>
        </div>

        {/* 最強／最弱：手機放在區域區塊裡看，卡片上只留桌機版，避免首屏被撐高 */}
        {market.count > 3 && (market.leaders.length > 0 || market.laggards.length > 0) ? (
          <div className="hidden flex-col gap-1 border-t border-line pt-2 sm:flex">
            <BriefRow
              label="最強"
              items={market.leaders}
              marketKey={market.key}
              onOpen={onOpen}
            />
            <BriefRow
              label="最弱"
              items={market.laggards}
              marketKey={market.key}
              onOpen={onOpen}
            />
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/** 漲跌熱度：|漲跌幅| 到 5% 為滿格；漲紅跌綠，平盤透明。 */
function heatStyle(pct: number | null): CSSProperties {
  if (pct === null || pct === undefined || pct === 0) return {};
  const strength = Math.min(Math.abs(pct) / 5, 1);
  const token = pct > 0 ? "--color-up" : "--color-down";
  return {
    backgroundColor: `color-mix(in srgb, var(${token}) ${(4 + strength * 18).toFixed(1)}%, transparent)`,
    borderColor: `color-mix(in srgb, var(${token}) ${(16 + strength * 34).toFixed(1)}%, var(--color-line))`,
  };
}

function tileLabels(
  marketKey: MarketKey,
  item: OverviewItem,
): { primary: string; secondary: string } {
  if (marketKey === "twse") return { primary: item.name, secondary: item.symbol };
  if (marketKey === "crypto") {
    return { primary: item.symbol.replace(/USDT$/, ""), secondary: item.name };
  }
  return { primary: item.symbol, secondary: item.name };
}

function HeatTileInner({
  marketKey,
  item,
  onOpen,
}: {
  marketKey: MarketKey;
  item: OverviewItem;
  onOpen: (market: MarketKey, symbol: string) => void;
}) {
  const { primary, secondary } = tileLabels(marketKey, item);
  const hasPrice = item.price !== null;
  const tooltip =
    `${item.name}（${item.symbol}）` +
    (hasPrice ? `　${num(item.price, digitsOf(item.price))}` : "") +
    (item.change_pct !== null ? `　${signed(item.change_pct, 2)}%` : "") +
    (item.as_of ? `\n${item.as_of}` : "") +
    (item.source ? ` · ${item.source}` : "") +
    (item.delayed ? "（延遲）" : "");
  return (
    <button
      type="button"
      onClick={() => onOpen(marketKey, item.symbol)}
      title={tooltip}
      aria-label={`${item.name} ${item.symbol} 行情`}
      className="t-fast flex min-w-0 flex-col gap-1.5 rounded-control border px-2.5 py-2 text-left hover:z-10 hover:brightness-110 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      style={heatStyle(item.change_pct)}
    >
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-label font-semibold text-fg">{primary}</span>
        <span
          className={cn(
            "truncate text-label text-fg-3",
            marketKey === "twse" && "mono",
          )}
        >
          {secondary}
        </span>
      </div>

      <div className="flex min-w-0 items-baseline justify-between gap-1">
        <span className="mono tnum truncate text-secondary font-semibold leading-none text-fg">
          {num(item.price, digitsOf(item.price))}
        </span>
      </div>

      <div className="flex min-w-0 items-baseline justify-between gap-1">
        <span
          className={cn(
            "mono tnum text-label font-semibold",
            hasPrice ? toneClass(item.change_pct) : "text-fg-3",
          )}
        >
          {hasPrice ? signed(item.change_pct, 2) + "%" : "尚未提供"}
        </span>
        {hasPrice && item.change !== null ? (
          <span className="mono tnum truncate text-label text-fg-3">
            {signed(item.change, digitsOf(item.price))}
          </span>
        ) : null}
      </div>

      <div className="mt-auto h-[26px] w-full">
        {item.spark.length >= 2 ? (
          <Sparkline points={item.spark} className="h-[26px] w-full" />
        ) : (
          <span className="mono flex h-full items-center text-label text-fg-3">—</span>
        )}
      </div>
    </button>
  );
}

/* 整份報價每秒合併一次，但實際有跳動的磚只占少數；比較顯示欄位與走勢端點，沒變就不重畫 */
const HeatTile = memo(
  HeatTileInner,
  (prev, next) => {
    if (prev.marketKey !== next.marketKey || prev.onOpen !== next.onOpen) return false;
    const a = prev.item;
    const b = next.item;
    if (
      a.symbol !== b.symbol ||
      a.name !== b.name ||
      a.price !== b.price ||
      a.change !== b.change ||
      a.change_pct !== b.change_pct ||
      a.as_of !== b.as_of ||
      a.source !== b.source ||
      a.delayed !== b.delayed ||
      a.spark.length !== b.spark.length
    ) {
      return false;
    }
    for (let index = 0; index < a.spark.length; index += 1) {
      if (a.spark[index] !== b.spark[index]) return false;
    }
    return true;
  },
);

function MarketSection({
  market,
  sortMode,
  onOpen,
}: {
  market: OverviewMarket;
  sortMode: SortMode;
  onOpen: (market: MarketKey, symbol: string) => void;
}) {
  const Icon = MARKET_ICONS[market.key];
  const items = useMemo(() => {
    if (sortMode === "default") return market.items;
    return market.items.slice().sort((a, b) => {
      if (a.change_pct === null && b.change_pct === null) return 0;
      if (a.change_pct === null) return 1;
      if (b.change_pct === null) return -1;
      return b.change_pct - a.change_pct;
    });
  }, [market.items, sortMode]);

  return (
    <section
      id={`ov-${market.key}`}
      className="flex scroll-mt-[108px] flex-col gap-2.5 md:scroll-mt-[150px]"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h2 className="flex items-center gap-2 text-title font-bold text-fg">
            <Icon aria-hidden className="size-5 shrink-0 text-fg-3" />
            {market.label}
          </h2>
          <span className="text-label text-fg-3">{market.sub}</span>
          <span className="mono rounded-key bg-ink-800 px-1.5 py-0.5 text-label text-fg-3">
            {market.covered}/{market.count} 檔
          </span>
          {market.delayed ? (
            <span className="rounded-key border border-line px-1.5 py-0.5 text-label text-fg-3">
              非即時
            </span>
          ) : null}
        </div>
        <div className="mono flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-label">
          <span className="text-up">上漲 {market.advancers}</span>
          <span className="text-fg-3">平盤 {market.unchanged}</span>
          <span className="text-down">下跌 {market.decliners}</span>
          <span className={cn("font-semibold", toneClass(market.avg_change_pct))}>
            平均 {signed(market.avg_change_pct, 2)}%
          </span>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8">
        {items.map((item) => (
          <HeatTile key={item.symbol} marketKey={market.key} item={item} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

function mergeLive(item: OverviewItem, live: Quote | undefined): OverviewItem {
  if (!live || live.price === null || live.price === undefined) return item;
  const liveTs = live.ts ?? null;
  if (liveTs !== null && item.ts !== null && liveTs < item.ts) return item;
  const spark = item.spark.slice();
  if (spark.length > 0) spark[spark.length - 1] = live.price;
  return {
    ...item,
    price: live.price,
    prev_close: live.prev_close ?? item.prev_close,
    change: live.change ?? item.change,
    change_pct: live.change_pct ?? item.change_pct,
    volume: live.volume ?? item.volume,
    ts: liveTs ?? item.ts,
    as_of: live.as_of ?? item.as_of,
    source: live.source ?? item.source,
    delayed: live.delayed !== null && live.delayed !== undefined ? Boolean(live.delayed) : item.delayed,
    spark,
  };
}

export function OverviewPanel({ symbols, onOpen, refreshKey = 0 }: Props) {
  const [payload, setPayload] = useState<OverviewPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const [sortMode, setSortMode] = useState<SortMode>("default");
  const [activeSection, setActiveSection] = useState<string>("top");
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(DOCK_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api
      .overview()
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setError(null);
        setLoading(false);
      })
      .catch((err) => {
        if (!alive) return;
        setError(message(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tick, refreshKey]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);

  /* 即時報價：SSE 推播進外部 store，這裡把比較新的蓋到總覽快照上；
     數百個磚整頁重畫成本高，所以每秒同步一次就好 */
  const liveQuotes = useLiveQuotesBatched();
  const liveMap = useMemo(() => {
    const map: Record<string, Quote> = {};
    if (symbols) {
      MARKET_KEYS.forEach((key) => {
        (symbols[key] ?? []).forEach((item) => {
          if (item.quote) map[item.quote.symbol] = item.quote;
        });
      });
    }
    Object.assign(map, liveQuotes);
    return map;
  }, [symbols, liveQuotes]);

  const markets = useMemo<OverviewMarket[]>(() => {
    if (!payload) return [];
    return payload.markets.map((market) => {
      const items = market.items.map((item) => mergeLive(item, liveMap[item.symbol]));
      const bySymbol = new Map(items.map((item) => [item.symbol, item]));
      const pcts = items
        .map((item) => item.change_pct)
        .filter((value): value is number => value !== null);
      const ranked = items
        .filter((item) => item.change_pct !== null)
        .slice()
        .sort((a, b) => (b.change_pct ?? 0) - (a.change_pct ?? 0));
      const brief = (item: OverviewItem): OverviewBrief => ({
        symbol: item.symbol,
        name: item.name,
        price: item.price,
        change_pct: item.change_pct,
      });
      const benchmarks = market.benchmarks.map((bench) => {
        const liveItem = bySymbol.get(bench.id);
        if (!liveItem) return bench;
        return {
          ...bench,
          price: liveItem.price,
          change: liveItem.change,
          change_pct: liveItem.change_pct,
          as_of: liveItem.as_of,
          source: liveItem.source,
          delayed: liveItem.delayed,
          spark: liveItem.spark,
        };
      });
      return {
        ...market,
        items,
        benchmarks,
        covered: items.filter((item) => item.price !== null).length,
        advancers: pcts.filter((value) => value > 0).length,
        decliners: pcts.filter((value) => value < 0).length,
        unchanged: pcts.filter((value) => value === 0).length,
        avg_change_pct: pcts.length
          ? Math.round((pcts.reduce((sum, value) => sum + value, 0) / pcts.length) * 100) / 100
          : null,
        leaders: ranked.slice(0, 3).map(brief),
        laggards: ranked
          .slice(-3)
          .reverse()
          .map(brief),
      };
    });
  }, [payload, liveMap]);

  /* 捲動時高亮目前所在的區域（供頂部區域切換列顯示） */
  const hasPayload = payload !== null;
  useEffect(() => {
    if (!hasPayload) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const desktop = window.matchMedia("(min-width: 768px)").matches;
      const threshold = desktop ? 155 : 114;
      let current = "top";
      for (const key of MARKET_KEYS) {
        const el = document.getElementById("ov-" + key);
        if (el && el.getBoundingClientRect().top <= threshold) current = key;
      }
      setActiveSection((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [hasPayload]);

  const jumpTo = (key: MarketKey | "top") => {
    setActiveSection(key);
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduce ? "auto" : "smooth";
    if (key === "top") {
      window.scrollTo({ top: 0, behavior });
      return;
    }
    document.getElementById("ov-" + key)?.scrollIntoView({ behavior, block: "start" });
  };

  const toggleDock = () => {
    setDockCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(DOCK_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* localStorage 不可用時忽略：收合狀態只是偏好 */
      }
      return next;
    });
  };

  if (loading && !payload) {
    return (
      <Card className="rise">
        <CardContent className="py-10 text-center text-label text-fg-3">
          總覽資料載入中…
        </CardContent>
      </Card>
    );
  }

  if (!payload || markets.length === 0) {
    return (
      <Card className="rise">
        <CardHeader>
          <div>
            <CardTitle>市場總覽</CardTitle>
            <CardDescription>台股・美股・黃金・加密貨幣</CardDescription>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          <p className="text-label text-fg-3">
            {error ? "總覽載入失敗：" + error : "尚未提供總覽資料"}
          </p>
          <button
            type="button"
            onClick={() => setTick((value) => value + 1)}
            className="t-fast rounded-key border border-line px-3 py-1.5 text-label text-fg-2 hover:border-line-strong hover:text-fg"
          >
            重試
          </button>
        </CardContent>
      </Card>
    );
  }

  const totalTracked = markets.reduce((sum, market) => sum + market.count, 0);
  const totalCovered = markets.reduce((sum, market) => sum + market.covered, 0);
  const updatedFull = formatDateTime(payload.updated_at);
  const updatedShort = updatedFull === "—" ? updatedFull : updatedFull.slice(-5);

  return (
    <div className="flex flex-col gap-3 sm:gap-4">
      <RegionDock
        markets={markets}
        collapsed={dockCollapsed}
        active={activeSection}
        onToggle={toggleDock}
        onJump={jumpTo}
      />

      <Card className="rise">
        <div className="flex items-center justify-between gap-2 px-3.5 py-2 sm:px-4">
          <div className="flex min-w-0 flex-col">
            <h2 className="text-body font-bold text-fg sm:text-secondary">市場總覽</h2>
            <span className="mono truncate text-label text-fg-3">
              <span className="sm:hidden">
                {totalCovered}/{totalTracked} 檔 · {updatedShort} 更新
              </span>
              <span className="hidden sm:inline">
                {totalTracked} 檔標的（{totalCovered} 有報價）· 更新 {formatDateTime(payload.updated_at)}
              </span>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <div
              className="flex rounded-key border border-line p-0.5"
              role="group"
              aria-label="排序方式"
            >
              {(["default", "change"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setSortMode(mode)}
                  aria-pressed={sortMode === mode}
                  title={mode === "default" ? "依市場預設順序" : "依漲跌幅由高到低"}
                  className={cn(
                    "t-fast rounded-[4px] px-2 py-0.5 text-label",
                    sortMode === mode
                      ? "bg-ink-800 font-semibold text-accent"
                      : "text-fg-3 hover:text-fg-2",
                  )}
                >
                  {mode === "default" ? "預設" : "依漲跌"}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setTick((value) => value + 1)}
              disabled={loading}
              title="重新整理"
              aria-label="重新整理"
              className="t-fast inline-flex items-center gap-1 rounded-key border border-line px-2 py-1 text-label text-fg-2 hover:border-line-strong hover:text-fg disabled:opacity-60"
            >
              <ReloadIcon aria-hidden className={cn("size-3.5", loading && "animate-spin")} />
              <span className="hidden sm:inline">{loading ? "更新中" : "重新整理"}</span>
            </button>
          </div>
        </div>
        {error ? (
          <p className="border-t border-line px-4 py-1.5 text-label text-up">
            更新總覽失敗（顯示上次結果）：{error}
          </p>
        ) : null}
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {markets.map((market) => (
          <SummaryCard
            key={market.key}
            market={market}
            onJump={() => jumpTo(market.key)}
            onOpen={onOpen}
          />
        ))}
      </div>

      {markets.map((market) => (
        <MarketSection
          key={market.key}
          market={market}
          sortMode={sortMode}
          onOpen={onOpen}
        />
      ))}

      <Card>
        <CardContent className="flex flex-col gap-1 py-2.5">
          <p className="text-label leading-relaxed text-fg-3">{payload.note}</p>
          {payload.sources.length > 0 ? (
            <ul className="flex flex-col gap-0.5 text-label text-fg-3">
              {payload.sources.map((source) => (
                <li key={source}>· {source}</li>
              ))}
            </ul>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
