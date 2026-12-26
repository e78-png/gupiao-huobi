import { useEffect, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon, ReloadIcon } from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { digitsOf, formatDateTime, num, signed, toneClass } from "../../lib/format";
import { cn } from "../../lib/utils";
import type {
  MarketKey,
  ScreenerFactorDef,
  ScreenerItem,
  ScreenerPayload,
} from "../../types";

const MISSING = "尚未提供";
const DEFAULT_DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

type FilterMarket = "all" | MarketKey;

const FILTERS: { key: FilterMarket; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "twse", label: "台股" },
  { key: "us", label: "美股" },
  { key: "crypto", label: "加密" },
  { key: "gold", label: "黃金" },
];

const FALLBACK_FACTORS: ScreenerFactorDef[] = [
  { key: "trend", label: "趨勢", weight: 0.3 },
  { key: "momentum", label: "動能", weight: 0.3 },
  { key: "volume", label: "量能", weight: 0.15 },
  { key: "risk", label: "風險", weight: 0.15 },
  { key: "fundamentals", label: "基本面", weight: 0.1 },
];

const MARKET_LABEL: Record<string, string> = {
  twse: "台股",
  us: "美股",
  crypto: "加密",
  gold: "黃金",
};

function setupVariant(setup: string): "accent" | "outline" | "muted" {
  if (setup.includes("強勢") || setup.includes("偏多")) return "accent";
  if (setup.includes("超賣") || setup.includes("區間")) return "outline";
  return "muted";
}

function factorTone(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "text-fg-3";
  if (value >= 70) return "text-accent";
  if (value >= 45) return "text-fg-2";
  return "text-fg-3";
}

function factorTitle(def: ScreenerFactorDef, value: number | null | undefined): string {
  const label =
    def.key === "risk" ? "風險（分數越高＝風險越低）" : def.label;
  const shown =
    value === null || value === undefined ? "—" : num(value, 1) + " / 100";
  return label + "：" + shown + "（權重 " + Math.round(def.weight * 100) + "%）";
}

function FactorBars({
  item,
  defs,
}: {
  item: ScreenerItem;
  defs: ScreenerFactorDef[];
}) {
  return (
    <div className="grid grid-cols-5 gap-1.5">
      {defs.map((def) => {
        const value = item.factors[def.key];
        const numeric =
          typeof value === "number" && Number.isFinite(value) ? value : null;
        return (
          <div
            key={def.key}
            className="flex min-w-0 flex-col gap-1"
            title={factorTitle(def, numeric)}
          >
            <div className="flex min-w-0 items-center justify-between gap-1">
              <span className="truncate text-label text-fg-3">
                {def.key === "fundamentals" ? "基本" : def.label}
              </span>
              <span className={cn("mono tnum text-label", factorTone(numeric))}>
                {numeric === null ? "—" : num(numeric, 0)}
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-ink-800">
              {numeric === null ? null : (
                <div
                  className="h-full rounded-full bg-accent/80"
                  style={{ width: Math.max(0, Math.min(100, numeric)) + "%" }}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Tag({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: "muted" | "risk";
}) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center break-words rounded-key border px-1.5 py-0.5 text-label leading-snug",
        tone === "risk"
          ? "border-down/30 bg-down/10 text-down"
          : "border-line bg-ink-800/60 text-fg-3",
      )}
    >
      {children}
    </span>
  );
}

function FactorDefs(payload: ScreenerPayload | null): ScreenerFactorDef[] {
  return payload && payload.factors.length > 0
    ? payload.factors
    : FALLBACK_FACTORS;
}

function itemTitle(item: ScreenerItem, defs: ScreenerFactorDef[]): string {
  return (
    item.name +
    "（" +
    (item.market_label || MARKET_LABEL[item.market] || item.market) +
    " " +
    item.symbol +
    "）\n" +
    defs
      .map((def) => factorTitle(def, item.factors[def.key]))
      .join("\n") +
    "\n亮點：" +
    item.highlights.join("、") +
    (item.risk_flags.length > 0 ? "\n風險：" + item.risk_flags.join("、") : "")
  );
}

export type ScreenerPanelProps = {
  onOpen: (market: MarketKey, symbol: string) => void;
  refreshKey?: number;
};

export function ScreenerPanel({ onOpen, refreshKey = 0 }: ScreenerPanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [market, setMarket] = useState<FilterMarket>("all");
  const [reload, setReload] = useState(0);
  const [payload, setPayload] = useState<ScreenerPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setPayload(null);
    api
      .screener(market, 60)
      .then((data) => {
        if (!alive) return;
        setPayload(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setPayload(null);
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [market, refreshKey, reload]);

  const defs = FactorDefs(payload);
  const items = payload?.items ?? [];
  const featured = items.slice(0, 3);
  const generated = payload ? formatDateTime(payload.generated_at) : "—";

  return (
    <Card className="rise" data-tour="strategy-screener">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>機會雷達</CardTitle>
          <CardDescription className="mono">
            多因子透明評分 · 趨勢／動能／量能／風險／基本面
            {payload
              ? " · 共 " + payload.total + " 檔 · 顯示 " + payload.showing + " 檔"
              : payload === null && loading
                ? " · 載入中"
                : ""}
          </CardDescription>
        </div>

        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          className="t-fast flex items-center gap-1 rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
        >
          {collapsed ? (
            <ChevronRightIcon aria-hidden className="size-3" />
          ) : (
            <ChevronDownIcon aria-hidden className="size-3" />
          )}
          {collapsed ? "展開" : "收合"}
        </button>
      </CardHeader>

      {!collapsed ? (
        <CardContent className="flex flex-col gap-3">
          <p className="rounded-key bg-accent-soft px-3 py-2 text-label font-medium text-accent">
            {payload?.disclaimer?.trim() ? payload.disclaimer : DEFAULT_DISCLAIMER}
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="市場篩選">
              {FILTERS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setMarket(item.key)}
                  aria-pressed={market === item.key}
                  className={cn(
                    "t-fast rounded-key border px-2.5 py-1 text-label",
                    market === item.key
                      ? "border-accent bg-accent-soft font-bold text-accent"
                      : "border-line text-fg-3 hover:border-line-strong hover:text-fg-2",
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setReload((value) => value + 1)}
              disabled={loading}
              className="t-fast flex items-center gap-1.5 rounded-key border border-line px-2.5 py-1 text-label text-fg-2 hover:border-line-strong hover:text-fg disabled:opacity-50"
            >
              <ReloadIcon aria-hidden className={cn("size-3", loading && "animate-spin")} />
              重新整理
            </button>
          </div>

          {error ? (
            <p className="rounded-key border border-line px-3 py-2 text-label text-fg-3">
              {error}（機會雷達 {MISSING}）
            </p>
          ) : loading && !payload ? (
            <p className="text-label text-fg-3">正在計算多因子排名…</p>
          ) : !payload ? null : items.length === 0 ? (
            <p className="rounded-key border border-line px-3 py-2 text-label text-fg-3">
              這個市場目前沒有可評分的標的（需要至少 70 根有效日線）。
            </p>
          ) : (
            <>
              {featured.length > 0 ? (
                <section aria-label="機會雷達前三名">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-label font-bold text-fg-2">焦點前三</h3>
                    <span className="mono tnum text-label text-fg-3">
                      分數 0–100 · 點擊查看標的
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-2.5 lg:grid-cols-3">
                    {featured.map((item, index) => (
                      <button
                        key={item.market + ":" + item.symbol}
                        type="button"
                        title={itemTitle(item, defs)}
                        onClick={() => onOpen(item.market as MarketKey, item.symbol)}
                        className="t-fast group flex min-w-0 flex-col gap-2 rounded-key border border-line bg-ink-800/40 p-3 text-left hover:border-accent/50 hover:bg-ink-800/70 focus-visible:border-accent focus-visible:outline-none"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="mono tnum rounded-key border border-accent/40 bg-accent-soft px-1.5 py-0.5 text-label font-bold text-accent">
                              #{index + 1}
                            </span>
                            <Badge variant="muted">
                              {item.market_label || MARKET_LABEL[item.market] || item.market}
                            </Badge>
                            <Badge variant={setupVariant(item.setup)}>{item.setup}</Badge>
                          </div>
                          <span className="mono tnum shrink-0 text-title font-bold leading-none text-accent">
                            {num(item.score, 1)}
                          </span>
                        </div>

                        <div className="flex min-w-0 items-end justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-body font-bold text-fg">
                              {item.name}
                            </div>
                            <div className="mono truncate text-label text-fg-3">
                              {item.symbol}
                            </div>
                          </div>
                          <div className="shrink-0 text-right">
                            <div className="mono tnum text-body font-bold text-fg">
                              {item.metrics.price === null
                                ? MISSING
                                : num(item.metrics.price, digitsOf(item.metrics.price))}
                            </div>
                            <div
                              className={cn(
                                "mono tnum text-label",
                                toneClass(item.metrics.change_pct),
                              )}
                            >
                              {item.metrics.change_pct === null
                                ? MISSING
                                : signed(item.metrics.change_pct, 2) + "%"}
                            </div>
                          </div>
                        </div>

                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-800">
                          <div
                            className="h-full rounded-full bg-accent"
                            style={{
                              width: Math.max(0, Math.min(100, item.score)) + "%",
                            }}
                          />
                        </div>

                        <FactorBars item={item} defs={defs} />

                        <div className="flex flex-wrap gap-1">
                          {item.highlights.slice(0, 3).map((text) => (
                            <Tag key={"h:" + text}>{text}</Tag>
                          ))}
                          {item.risk_flags.slice(0, 2).map((text) => (
                            <Tag key={"r:" + text} tone="risk">
                              {text}
                            </Tag>
                          ))}
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {/* 手機版：卡片清單 */}
              <section className="flex flex-col gap-2 md:hidden" aria-label="機會雷達排名清單">
                {items.map((item, index) => (
                  <button
                    key={item.market + ":" + item.symbol}
                    type="button"
                    title={itemTitle(item, defs)}
                    onClick={() => onOpen(item.market as MarketKey, item.symbol)}
                    className="t-fast flex min-w-0 flex-col gap-2 rounded-key border border-line bg-ink-800/30 p-3 text-left hover:border-accent/40 focus-visible:border-accent focus-visible:outline-none"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="mono tnum w-7 shrink-0 text-label text-fg-3">
                          #{index + 1}
                        </span>
                        <span className="truncate text-body font-bold text-fg">
                          {item.name}
                        </span>
                        <span className="mono shrink-0 text-label text-fg-3">
                          {item.symbol}
                        </span>
                      </div>
                      <span className="mono tnum shrink-0 text-body font-bold text-accent">
                        {num(item.score, 1)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="muted">
                        {item.market_label || MARKET_LABEL[item.market] || item.market}
                      </Badge>
                      <Badge variant={setupVariant(item.setup)}>{item.setup}</Badge>
                      <span className="mono tnum ml-auto text-label text-fg-2">
                        {item.metrics.price === null
                          ? MISSING
                          : num(item.metrics.price, digitsOf(item.metrics.price))}
                      </span>
                      <span
                        className={cn(
                          "mono tnum text-label",
                          toneClass(item.metrics.change_pct),
                        )}
                      >
                        {item.metrics.change_pct === null
                          ? MISSING
                          : signed(item.metrics.change_pct, 2) + "%"}
                      </span>
                    </div>
                    <FactorBars item={item} defs={defs} />
                    <div className="flex flex-wrap gap-1">
                      {item.highlights.slice(0, 2).map((text) => (
                        <Tag key={"h:" + text}>{text}</Tag>
                      ))}
                      {item.risk_flags.slice(0, 2).map((text) => (
                        <Tag key={"r:" + text} tone="risk">
                          {text}
                        </Tag>
                      ))}
                    </div>
                  </button>
                ))}
              </section>

              {/* 桌面版：排名表格 */}
              <section className="hidden md:block" aria-label="機會雷達排名表格">
                <div className="scroll-area overflow-x-auto">
                  <table className="w-full min-w-[900px] border-collapse text-label">
                    <thead>
                      <tr className="border-b border-line text-left text-label text-fg-3">
                        <th className="py-1.5 pr-2 text-right font-medium">#</th>
                        <th className="py-1.5 px-2 font-medium">標的</th>
                        <th className="py-1.5 px-2 text-right font-medium">價格／漲跌</th>
                        <th className="py-1.5 px-2 font-medium">評分</th>
                        <th className="py-1.5 px-2 font-medium">因子（趨勢／動能／量能／風險／基本面）</th>
                        <th className="py-1.5 px-2 font-medium">訊號與標籤</th>
                        <th className="py-1.5 pl-2 text-right font-medium">查看</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, index) => (
                        <tr
                          key={item.market + ":" + item.symbol}
                          tabIndex={0}
                          role="button"
                          title={itemTitle(item, defs)}
                          onClick={() => onOpen(item.market as MarketKey, item.symbol)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              onOpen(item.market as MarketKey, item.symbol);
                            }
                          }}
                          className="t-fast group cursor-pointer border-b border-line align-top last:border-b-0 hover:bg-ink-800/50 focus-visible:bg-ink-800/60 focus-visible:outline-none"
                        >
                          <td className="mono tnum py-2 pr-2 text-right text-fg-3">
                            {index + 1}
                          </td>
                          <td className="max-w-[220px] py-2 px-2">
                            <div className="truncate font-medium text-fg">{item.name}</div>
                            <div className="mt-0.5 flex items-center gap-1.5">
                              <span className="mono text-label text-fg-3">{item.symbol}</span>
                              <Badge variant="muted">
                                {item.market_label || MARKET_LABEL[item.market] || item.market}
                              </Badge>
                            </div>
                          </td>
                          <td className="mono tnum whitespace-nowrap py-2 px-2 text-right">
                            <div className="text-fg-2">
                              {item.metrics.price === null
                                ? MISSING
                                : num(item.metrics.price, digitsOf(item.metrics.price))}
                            </div>
                            <div className={cn("text-label", toneClass(item.metrics.change_pct))}>
                              {item.metrics.change_pct === null
                                ? MISSING
                                : signed(item.metrics.change_pct, 2) + "%"}
                            </div>
                          </td>
                          <td className="py-2 px-2">
                            <div className="flex items-center gap-2">
                              <span className="mono tnum w-10 text-body font-bold text-accent">
                                {num(item.score, 1)}
                              </span>
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-ink-800">
                                <div
                                  className="h-full rounded-full bg-accent"
                                  style={{
                                    width: Math.max(0, Math.min(100, item.score)) + "%",
                                  }}
                                />
                              </div>
                            </div>
                          </td>
                          <td className="min-w-[220px] py-2 px-2">
                            <FactorBars item={item} defs={defs} />
                          </td>
                          <td className="min-w-[220px] py-2 px-2">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant={setupVariant(item.setup)}>{item.setup}</Badge>
                              {item.highlights.slice(0, 2).map((text) => (
                                <Tag key={"h:" + text}>{text}</Tag>
                              ))}
                              {item.highlights.length > 2 ? (
                                <span className="text-label text-fg-3">
                                  +{item.highlights.length - 2}
                                </span>
                              ) : null}
                              {item.risk_flags.slice(0, 2).map((text) => (
                                <Tag key={"r:" + text} tone="risk">
                                  {text}
                                </Tag>
                              ))}
                              {item.risk_flags.length > 2 ? (
                                <span className="text-label text-fg-3">
                                  +{item.risk_flags.length - 2}
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="whitespace-nowrap py-2 pl-2 text-right text-fg-3">
                            <span className="inline-flex items-center gap-0.5 group-hover:text-accent">
                              查看
                              <ChevronRightIcon aria-hidden className="size-3" />
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {payload ? (
            <div className="flex flex-col gap-1 border-t border-line pt-2 text-label leading-relaxed text-fg-3">
              {payload.warnings.length > 0 ? (
                <ul className="flex flex-col gap-0.5">
                  {payload.warnings.map((warning) => (
                    <li key={warning}>・{warning}</li>
                  ))}
                </ul>
              ) : null}
              <p>{payload.method}</p>
              <p className="mono tnum">
                資料時間 {generated === "—" ? MISSING : generated}
                {" · 來源 "}
                {payload.source === "snapshot" ? "排程快照" : "本機後端"}
              </p>
            </div>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}
