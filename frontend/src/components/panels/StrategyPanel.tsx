import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Cross2Icon,
  InfoCircledIcon,
  PlayIcon,
} from "@radix-ui/react-icons";

import { Badge } from "../ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { formatDateTime, num } from "../../lib/format";
import type {
  BacktestPayload,
  FundamentalsPayload,
  Strategy,
  StrategySignal,
  SignalsPayload,
} from "../../types";

const MISSING = "尚未提供";
const DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

const TYPE_LABEL: Record<string, string> = {
  trend: "趨勢",
  mean_reversion: "均值回歸",
  momentum: "動能",
  risk: "風險控制",
  allocation: "部位配置",
  value: "價值",
};

const TYPE_COLOR: Record<string, string> = {
  trend: "#5b9bd5",
  mean_reversion: "#3aa6a0",
  momentum: "#d96c4e",
  risk: "#c9a227",
  allocation: "#d9a441",
  value: "#7c6cf0",
};

function typeColor(type: string | null | undefined): string {
  return (type && TYPE_COLOR[type]) || "#8a93a6";
}

const MARKET_LABEL: Record<string, string> = {
  twse: "台股（上市・上櫃・ETF）",
  us: "美股",
  crypto: "加密貨幣",
  gold: "黃金",
};

const STATE_LABEL: Record<string, string> = {
  // 後端 status 的四種值
  signal: "持倉訊號",
  flat: "無訊號",
  insufficient_data: "資料不足",
  not_available: "尚未提供",
  // 其他介面沿用的說法
  buy: "偏多",
  long: "偏多",
  bullish: "偏多",
  in_position: "持有中",
  hold: "持有",
  sell: "偏空",
  short: "偏空",
  bearish: "偏空",
  out: "空手",
  none: "無訊號",
  neutral: "中立",
};

/** 難度 → 徽章外觀（入門＝中性、中階＝琥珀淡、高階＝琥珀實） */
const DIFFICULTY_CLASS: Record<string, string> = {
  入門: "border-line-strong text-fg-3",
  中階: "border-accent/40 text-accent",
  高階: "border-accent bg-accent-soft text-accent",
};

/** 風險等級 → 徽章外觀；文字本身已經說明等級，不靠顏色判讀 */
const RISK_CLASS: Record<string, string> = {
  低: "border-line-strong text-fg-3",
  中: "border-line-strong text-fg-2",
  高: "border-accent/60 text-accent",
};

function stateTone(state: string | null): "up" | "down" | "muted" | "accent" {
  if (!state) return "muted";
  const key = state.toLowerCase();
  if (key.includes("buy") || key.includes("long") || key.includes("bull")) return "up";
  if (key.includes("sell") || key.includes("short") || key.includes("bear")) return "down";
  if (key.includes("in_position") || key.includes("hold") || key === "signal") return "accent";
  return "muted";
}

function signalOf(signals: SignalsPayload | null, id: string): StrategySignal | null {
  if (!signals) return null;
  return signals.signals.find((item) => item.strategy === id) ?? null;
}

type BacktestState = { payload: BacktestPayload | null; error: string | null };

type Props = {
  strategies: Strategy[];
  /** 後端策略分類清單（供篩選；沒有就由策略的 type 推導） */
  categories?: string[];
  strategiesError: string | null;
  strategiesLoading: boolean;
  strategiesUpdatedAt: number | null;
  market: string;
  symbol: string;
  interval: string;
  /** 目前開啟的策略 id */
  active: string[];
  onToggle: (id: string) => void;
  /** 全部開啟／全部關閉（只含後端有提供訊號的策略） */
  onSetAll: (enabled: boolean) => void;
  /** 開啟教學模式（逐步引導） */
  onOpenTutorial: (id: string) => void;
  /** 動效是否啟用（尊重 prefers-reduced-motion，使用者也可手動關閉） */
  motionEnabled: boolean;
  onToggleMotion: () => void;
};

export function StrategyPanel({
  strategies,
  categories,
  strategiesError,
  strategiesLoading,
  strategiesUpdatedAt,
  market,
  symbol,
  interval,
  active,
  onToggle,
  onSetAll,
  onOpenTutorial,
  motionEnabled,
  onToggleMotion,
}: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState("");
  const [teachingMode, setTeachingMode] = useState(false);
  /* 剛套用到圖表的策略：卡片短促閃一下作為回饋 */
  const [flashId, setFlashId] = useState<string | null>(null);
  const prevActive = useRef<string[]>(active);
  const [signals, setSignals] = useState<SignalsPayload | null>(null);
  const [signalsError, setSignalsError] = useState<string | null>(null);
  const [backtests, setBacktests] = useState<Record<string, BacktestState>>({});
  /* 基本面策略（價值與殖利率）展開時，才抓同市場的本益比／殖利率表 */
  const [fundamentals, setFundamentals] = useState<FundamentalsPayload | null>(null);
  const [fundamentalsError, setFundamentalsError] = useState<string | null>(null);

  const marketApplicable = (strategy: Strategy) =>
    strategy.markets.length === 0 || strategy.markets.includes(market);

  /* 目前訊號：整個標的一次取回，展開時不必再打後端；週期變了要重算 */
  useEffect(() => {
    if (!symbol) {
      setSignals(null);
      setSignalsError(null);
      return;
    }
    let alive = true;
    setSignalsError(null);
    setSignals(null);
    api
      .signals(symbol, undefined, interval)
      .then((data) => {
        if (alive) setSignals(data);
      })
      .catch((error) => {
        if (!alive) return;
        setSignals(null);
        setSignalsError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      alive = false;
    };
  }, [symbol, interval, market]);

  const expandedStrategy = expanded
    ? strategies.find((item) => item.id === expanded) ?? null
    : null;
  const expandedEligible = Boolean(
    expandedStrategy &&
      expandedStrategy.signalAvailable &&
      expandedStrategy.scope !== "portfolio" &&
      expandedStrategy.id !== "value_dividend" &&
      marketApplicable(expandedStrategy),
  );
  const backtestKey = expanded ? `${market}|${symbol}|${interval}|${expanded}` : "";

  /* 回測統計：展開單一策略時才計算；快取依市場／標的／週期／策略區分 */
  useEffect(() => {
    if (!expanded || !symbol || !expandedEligible) return;
    if (backtests[backtestKey]) return;
    let alive = true;
    api
      .backtest(symbol, expanded, interval)
      .then((payload) => {
        if (!alive) return;
        setBacktests((prev) => ({ ...prev, [backtestKey]: { payload, error: null } }));
      })
      .catch((error) => {
        if (!alive) return;
        setBacktests((prev) => ({
          ...prev,
          [backtestKey]: {
            payload: null,
            error: error instanceof Error ? error.message : String(error),
          },
        }));
      });
    return () => {
      alive = false;
    };
  }, [expanded, symbol, interval, market, expandedEligible, backtestKey, backtests]);

  useEffect(() => {
    if (expanded !== "value_dividend" || !symbol) {
      setFundamentals(null);
      setFundamentalsError(null);
      return;
    }
    let alive = true;
    setFundamentalsError(null);
    api
      .fundamentals(symbol)
      .then((data) => {
        if (alive) setFundamentals(data);
      })
      .catch((error) => {
        if (!alive) return;
        setFundamentals(null);
        setFundamentalsError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      alive = false;
    };
  }, [expanded, symbol]);

  /* 偵測新套用的策略 → 卡片閃動回饋 */
  useEffect(() => {
    const added = active.find((id) => !prevActive.current.includes(id));
    prevActive.current = active;
    if (!added) return;
    setFlashId(added);
    const timer = window.setTimeout(() => setFlashId(null), 700);
    return () => window.clearTimeout(timer);
  }, [active]);

  const updated = formatDateTime(strategiesUpdatedAt);

  const categoryKeys = useMemo(() => {
    const seen: string[] = [];
    const add = (value: string | null | undefined) => {
      if (value && !seen.includes(value)) seen.push(value);
    };
    (categories ?? []).forEach(add);
    strategies.forEach((strategy) => add(strategy.type));
    return seen;
  }, [categories, strategies]);

  useEffect(() => {
    if (categoryFilter && !categoryKeys.includes(categoryFilter)) setCategoryFilter("");
  }, [categoryFilter, categoryKeys]);

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    strategies.forEach((strategy) => {
      const key = strategy.type ?? "";
      map[key] = (map[key] ?? 0) + 1;
    });
    return map;
  }, [strategies]);

  const allRows = useMemo(
    () =>
      strategies.map((strategy) => {
        const signal = signalOf(signals, strategy.id);
        return { strategy, signal };
      }),
    [strategies, signals],
  );

  const rows = useMemo(
    () =>
      categoryFilter
        ? allRows.filter((row) => row.strategy.type === categoryFilter)
        : allRows,
    [allRows, categoryFilter],
  );

  const expandedRow = allRows.find((row) => row.strategy.id === expanded) ?? null;
  const expandedBacktest = expanded ? backtests[`${market}|${symbol}|${interval}|${expanded}`] : undefined;
  const expandedApplies = expandedRow ? marketApplicable(expandedRow.strategy) : true;

  return (
    <Card className="rise" data-tour="strategy-list">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>投資策略</CardTitle>
          <CardDescription className="mono">
            {strategiesError
              ? "載入失敗"
              : strategiesLoading && strategies.length === 0
                ? "載入中"
                : strategies.length + " 個策略 · 計算時間 " + (updated === "—" ? MISSING : updated)}
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="mono text-label text-fg-3">已開啟 {active.length} 個</span>
          <button
            type="button"
            onClick={() => onSetAll(true)}
            className="t-fast rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
          >
            全部開啟
          </button>
          <button
            type="button"
            onClick={() => onSetAll(false)}
            className="t-fast rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
          >
            全部關閉
          </button>
          <button
            type="button"
            onClick={() => setTeachingMode((prev) => !prev)}
            aria-pressed={teachingMode}
            className={cn(
              "t-fast rounded-[6px] px-2 py-1 text-label",
              teachingMode
                ? "bg-accent-soft text-accent"
                : "text-fg-3 hover:text-fg-2",
            )}
          >
            教學模式
          </button>
          <button
            type="button"
            onClick={onToggleMotion}
            aria-pressed={motionEnabled}
            className={cn(
              "t-fast rounded-[6px] px-2 py-1 text-label",
              motionEnabled ? "text-fg-3 hover:text-fg-2" : "bg-ink-800 text-fg-2",
            )}
          >
            動效{ motionEnabled ? "開" : "關"}
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            className="t-fast flex items-center gap-1 rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
          >
            {collapsed ? <ChevronRightIcon aria-hidden className="size-3" /> : <ChevronDownIcon aria-hidden className="size-3" />}
            {collapsed ? "展開" : "收合"}
          </button>
        </div>
      </CardHeader>

      {!collapsed ? (
        <CardContent>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
            <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-3 py-2">
              <span className="text-label text-fg-3">策略總數</span>
              <span className="mono tnum text-title font-bold leading-tight text-fg">
                {strategies.length}
              </span>
              <span className="truncate text-label text-fg-3">目前標的可用訊號</span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-3 py-2">
              <span className="text-label text-fg-3">持倉訊號</span>
              <span className="mono tnum text-title font-bold leading-tight text-accent">
                {allRows.filter((row) => row.signal?.state?.toLowerCase() === "signal").length}
              </span>
              <span className="truncate text-label text-fg-3">其餘為無訊號／資料不足</span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-3 py-2">
              <span className="text-label text-fg-3">已套用圖表</span>
              <span className="mono tnum text-title font-bold leading-tight text-fg">
                {active.length}
              </span>
              <span className="truncate text-label text-fg-3">圖上顯示對應標註</span>
            </div>
            <div className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-3 py-2">
              <span className="text-label text-fg-3">教學模式</span>
              <span
                className={cn(
                  "text-title font-bold leading-tight",
                  teachingMode ? "text-accent" : "text-fg-2",
                )}
              >
                {teachingMode ? "開" : "關"}
              </span>
              <span className="truncate text-label text-fg-3">
                {symbol ? "目前標的 " + symbol : MISSING}
              </span>
            </div>
          </div>
          <p className="mb-3 rounded-key bg-accent-soft px-3 py-2 text-label font-medium text-accent">
            {DISCLAIMER}
          </p>

          {strategies.length > 0 ? (
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setCategoryFilter("")}
                aria-pressed={categoryFilter === ""}
                className={cn(
                  "t-fast rounded-full border px-2.5 py-1 text-label",
                  categoryFilter === ""
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-line text-fg-3 hover:text-fg-2",
                )}
              >
                全部 <span className="mono">{strategies.length}</span>
              </button>
              {categoryKeys.map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setCategoryFilter(key)}
                  aria-pressed={categoryFilter === key}
                  className={cn(
                    "t-fast rounded-full border px-2.5 py-1 text-label",
                    categoryFilter === key
                      ? "border-accent bg-accent-soft text-accent"
                      : "border-line text-fg-3 hover:text-fg-2",
                  )}
                >
                  {TYPE_LABEL[key] ?? key}{" "}
                  <span className="mono">{categoryCounts[key] ?? 0}</span>
                </button>
              ))}
            </div>
          ) : null}

          {strategiesError ? (
            <p className="py-4 text-label text-fg-3">
              {strategiesError}（策略清單 {MISSING}）
            </p>
          ) : strategies.length === 0 ? (
            <p className="py-4 text-label text-fg-3">
              {strategiesLoading ? "載入中" : MISSING}
            </p>
          ) : (
            <>
              {teachingMode ? (
                <p className="mb-3 rounded-key border border-line px-3 py-2 text-label text-fg-2">
                  教學模式：每張卡片直接顯示這個策略的說明、優點與缺點；想逐步引導請按卡片上的「教學」，
                  會開啟分步說明並在圖上標出對應的標註。
                </p>
              ) : null}

              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {rows.map(({ strategy, signal }) => {
                  const isActive = active.includes(strategy.id);
                  const isOpen = expanded === strategy.id;
                  const applies = marketApplicable(strategy);
                  // 能不能套用到圖表由 chartOverlay 與市場適用性決定；基本面策略有訊號但沒有逐日標註
                  const available = strategy.chartOverlay && applies;
                  const hasSignal = strategy.signalAvailable && applies;
                  const signalTone = stateTone(applies ? signal?.state ?? null : null);

                  return (
                    <li key={strategy.id}>
                      <article
                        className={cn(
                          "strategy-card flex h-full flex-col gap-2.5 rounded-panel border p-3.5",
                          isActive && "strategy-card--on",
                          !hasSignal && "strategy-card--off",
                          flashId === strategy.id && "strategy-card--flash",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2">
                            <span
                              aria-hidden
                              className="mt-1.5 size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: typeColor(strategy.type) }}
                            />
                            <div className="min-w-0">
                              <h3 className="truncate text-body font-bold text-fg">
                                {strategy.name}
                              </h3>
                              <p className="mono truncate text-label text-fg-3">{strategy.id}</p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onToggle(strategy.id)}
                            disabled={!available}
                            aria-pressed={isActive}
                            aria-label={
                              available
                                ? (isActive ? "從圖表移除 " : "套用到圖表 ") + strategy.name
                                : "不在單一標的的 K 線圖上標註：" + strategy.name
                            }
                            title={
                              available
                                ? isActive
                                  ? "已套用到圖表，點一下移除"
                                  : "套用到圖表"
                                : strategy.signalUnavailableReason ??
                                  "這個策略的判定在策略卡（或跨市場配置面板），不在單一標的的 K 線圖上標註"
                            }
                            className={cn(
                              "t-fast flex shrink-0 items-center gap-1 rounded-key border px-2 py-1 text-label font-bold",
                              isActive
                                ? "border-accent bg-accent-soft text-accent"
                                : "border-line-strong text-fg-3 hover:border-accent/60 hover:text-accent",
                              !available && "cursor-not-allowed opacity-40",
                            )}
                          >
                            {isActive ? <CheckIcon aria-hidden /> : null}
                            {isActive ? "已套用" : "套用"}
                          </button>
                        </div>

                        <div className="flex flex-wrap gap-1">
                          <Badge
                            variant="outline"
                            style={{
                              borderColor: typeColor(strategy.type) + "66",
                              color: typeColor(strategy.type),
                            }}
                          >
                            {strategy.type ? TYPE_LABEL[strategy.type] ?? strategy.type : MISSING}
                          </Badge>
                          {strategy.difficulty ? (
                            <Badge
                              variant="outline"
                              className={DIFFICULTY_CLASS[strategy.difficulty] ?? ""}
                            >
                              難度 {strategy.difficulty}
                            </Badge>
                          ) : null}
                          {strategy.riskLevel ? (
                            <Badge
                              variant="outline"
                              className={RISK_CLASS[strategy.riskLevel] ?? ""}
                            >
                              風險 {strategy.riskLevel}
                            </Badge>
                          ) : null}
                          {strategy.markets.map((item) => (
                            <Badge key={item} variant="outline">
                              {MARKET_LABEL[item] ?? item}
                            </Badge>
                          ))}
                          {!applies ? (
                            <Badge variant="outline" className="border-accent/60 text-accent">
                              不適用{MARKET_LABEL[market] ?? market}
                            </Badge>
                          ) : null}
                        </div>

                        {strategy.plain ? (
                          <p className="text-label leading-relaxed text-fg-2">{strategy.plain}</p>
                        ) : null}

                        {teachingMode ? (
                          <div className="grid grid-cols-1 gap-2 border-t border-line pt-2 sm:grid-cols-2">
                            <div>
                              <p className="text-label font-bold text-fg-2">優點</p>
                              <ul className="mt-1 space-y-1">
                                {(strategy.pros.length > 0 ? strategy.pros : [MISSING]).map(
                                  (item, index) => (
                                    <li key={index} className="text-label text-fg-3">
                                      ・{item}
                                    </li>
                                  ),
                                )}
                              </ul>
                            </div>
                            <div>
                              <p className="text-label font-bold text-fg-2">缺點</p>
                              <ul className="mt-1 space-y-1">
                                {(strategy.cons.length > 0 ? strategy.cons : [MISSING]).map(
                                  (item, index) => (
                                    <li key={index} className="text-label text-fg-3">
                                      ・{item}
                                    </li>
                                  ),
                                )}
                              </ul>
                            </div>
                          </div>
                        ) : null}

                        {strategy.signalUnavailableReason ? (
                          <p className="text-label text-fg-3">{strategy.signalUnavailableReason}</p>
                        ) : null}
                        {applies &&
                        signal?.state?.toLowerCase() === "not_available" &&
                        signal.reason &&
                        signal.reason !== strategy.signalUnavailableReason ? (
                          <p className="text-label text-fg-3">{signal.reason}</p>
                        ) : null}

                        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-2">
                          <Badge variant={signalTone} className="text-label">
                            <span
                              aria-hidden
                              className={cn(
                                "mr-1 inline-block size-1.5 rounded-full",
                                signalTone === "up"
                                  ? "bg-up"
                                  : signalTone === "down"
                                    ? "bg-down"
                                    : signalTone === "accent"
                                      ? "bg-accent"
                                      : "bg-fg-3",
                              )}
                            />
                            {!applies
                              ? "不適用此市場"
                              : signal?.state
                                ? STATE_LABEL[signal.state.toLowerCase()] ?? signal.state
                                : signalsError
                                  ? "訊號載入失敗"
                                  : MISSING}
                          </Badge>
                          <button
                            type="button"
                            onClick={() => onOpenTutorial(strategy.id)}
                            disabled={!applies}
                            title={
                              applies
                                ? "開啟逐步教學"
                                : "此策略不適用於目前市場"
                            }
                            className="t-fast flex items-center gap-1 rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-fg-3"
                          >
                            <PlayIcon aria-hidden />
                            教學
                          </button>
                          <button
                            type="button"
                            onClick={() => setExpanded(isOpen ? null : strategy.id)}
                            aria-expanded={isOpen}
                            className="t-fast flex items-center gap-1 rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
                          >
                            {isOpen ? <ChevronDownIcon aria-hidden className="size-3" /> : <ChevronRightIcon aria-hidden className="size-3" />}
                            {isOpen ? "收合" : "詳細"}
                          </button>
                        </div>
                      </article>
                    </li>
                  );
                })}
              </ul>

              {expandedRow ? (
                <section className="mt-4 rounded-key border border-line p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-body font-bold text-fg">
                      {expandedRow.strategy.name}　
                      <span className="mono text-label font-normal text-fg-3">
                        {expandedRow.strategy.id}
                      </span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => setExpanded(null)}
                      aria-label="收合詳細內容"
                      className="t-fast rounded-[6px] p-1 text-fg-3 hover:text-fg-2"
                    >
                      <Cross2Icon aria-hidden />
                    </button>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
                    <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 text-label">
                      <dt className="text-fg-3">核心原理</dt>
                      <dd className="text-fg-2">{expandedRow.strategy.principle ?? MISSING}</dd>

                      <dt className="text-fg-3">進場規則</dt>
                      <dd className="text-fg-2">{expandedRow.strategy.entryRules ?? MISSING}</dd>

                      <dt className="text-fg-3">出場規則</dt>
                      <dd className="text-fg-2">{expandedRow.strategy.exitRules ?? MISSING}</dd>

                      <dt className="text-fg-3">適用市場</dt>
                      <dd className="text-fg-2">
                        {expandedRow.strategy.markets.length > 0
                          ? expandedRow.strategy.markets
                              .map((item) => MARKET_LABEL[item] ?? item)
                              .join("／")
                          : MISSING}
                      </dd>

                      <dt className="text-fg-3">風險</dt>
                      <dd className="text-fg-2">{expandedRow.strategy.risk ?? MISSING}</dd>

                      <dt className="text-fg-3">不適用情況</dt>
                      <dd className="text-fg-2">{expandedRow.strategy.notApplicable ?? MISSING}</dd>

                      <dt className="text-fg-3">看圖方式</dt>
                      <dd className="text-fg-2">{expandedRow.strategy.chartHint ?? MISSING}</dd>

                      <dt className="text-fg-3">常見誤用</dt>
                      <dd className="text-fg-2">{expandedRow.strategy.commonMistake ?? MISSING}</dd>

                      <dt className="text-fg-3">公開出處</dt>
                      <dd className="flex flex-col gap-1 text-fg-2">
                        {expandedRow.strategy.sources.length === 0 ? (
                          <span>{MISSING}</span>
                        ) : (
                          expandedRow.strategy.sources.map((source) => (
                            <span key={source.label}>
                              {source.label}
                              {source.author ? "，" + source.author : ""}
                              {source.year ? "（" + source.year + "）" : ""}
                              {source.url ? (
                                <a
                                  href={source.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="t-fast ml-1 text-accent hover:underline"
                                >
                                  連結
                                </a>
                              ) : null}
                            </span>
                          ))
                        )}
                      </dd>
                    </dl>

                    <div className="flex flex-col gap-3">
                      <div className="rounded-key border border-line px-3 py-2">
                        <p className="text-label font-medium text-fg">目前訊號</p>
                        <p className="mt-1 text-label text-fg-2">
                          {expandedRow.signal?.state
                            ? STATE_LABEL[expandedRow.signal.state.toLowerCase()] ??
                              expandedRow.signal.state
                            : MISSING}
                          {expandedRow.signal?.reason ? "：" + expandedRow.signal.reason : ""}
                        </p>
                        <p className="mono mt-1 text-label text-fg-3">
                          資料時間{" "}
                          {formatDateTime(
                            expandedRow.signal?.dataTime ?? expandedRow.signal?.ts ?? null,
                          ) === "—"
                            ? MISSING
                            : formatDateTime(
                                expandedRow.signal?.dataTime ?? expandedRow.signal?.ts ?? null,
                              )}
                        </p>
                      </div>

                      {expandedRow.strategy.id === "value_dividend" ? (
                        <div className="rounded-key border border-line px-3 py-2">
                          <p className="text-label font-medium text-fg">基本面（同市場自選清單）</p>
                          {fundamentalsError ? (
                            <p className="mt-1 text-label text-fg-3">
                              {fundamentalsError}（基本面 {MISSING}）
                            </p>
                          ) : !fundamentals ? (
                            <p className="mt-1 text-label text-fg-3">載入中</p>
                          ) : (
                            <>
                              <p className="mono tnum mt-1 text-label text-fg-3">
                                中位數本益比{" "}
                                {fundamentals.peer_table.median_pe === null
                                  ? MISSING
                                  : num(fundamentals.peer_table.median_pe, 2)}
                                {" · 有效樣本 "}
                                {fundamentals.peer_table.pe_sample} 檔
                                {" · 資料日期 "}
                                {fundamentals.fundamentals.as_of ?? MISSING}
                              </p>
                              <div className="mt-2 max-h-64 overflow-auto">
                                <table className="w-full border-collapse text-label">
                                  <caption className="sr-only">
                                    同市場自選清單的本益比、殖利率與股價淨值比
                                  </caption>
                                  <thead>
                                    <tr className="border-b border-line text-fg-3">
                                      <th scope="col" className="py-1 pr-2 text-left font-medium">
                                        代號
                                      </th>
                                      <th scope="col" className="py-1 pr-2 text-left font-medium">
                                        名稱
                                      </th>
                                      <th scope="col" className="py-1 pr-2 text-right font-medium">
                                        本益比
                                      </th>
                                      <th scope="col" className="py-1 pr-2 text-right font-medium">
                                        殖利率
                                      </th>
                                      <th scope="col" className="py-1 text-right font-medium">
                                        淨值比
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {fundamentals.peer_table.items.map((row) => (
                                      <tr
                                        key={row.symbol}
                                        className={cn(
                                          "border-b border-line last:border-b-0",
                                          row.symbol === fundamentals.symbol && "bg-ink-800",
                                        )}
                                      >
                                        <td className="mono py-1 pr-2 text-fg-2">{row.symbol}</td>
                                        <td className="py-1 pr-2 text-fg-3">
                                          {row.name ?? MISSING}
                                        </td>
                                        <td className="mono tnum py-1 pr-2 text-right text-fg-2">
                                          {row.pe === null ? MISSING : num(row.pe, 2)}
                                        </td>
                                        <td className="mono tnum py-1 pr-2 text-right text-fg-2">
                                          {row.dividend_yield === null
                                            ? MISSING
                                            : num(row.dividend_yield, 2) + "%"}
                                        </td>
                                        <td className="mono tnum py-1 text-right text-fg-2">
                                          {row.pb === null ? MISSING : num(row.pb, 2)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              <p className="mono mt-1 text-label text-fg-3">
                                來源 {fundamentals.fundamentals.source ?? MISSING}
                                {" · 中位數只納入本益比為正的值；虧損股不列入排序。"}
                              </p>
                            </>
                          )}
                        </div>
                      ) : null}

                      <div className="rounded-key border border-line px-3 py-2">
                        <p className="text-label font-medium text-fg">
                          回測統計（{symbol} · {interval}）
                        </p>

                        {expandedRow && !expandedApplies ? (
                          <p className="mt-1 text-label text-fg-3">
                            此策略不適用於{MARKET_LABEL[market] ?? market}市場（適用：
                            {expandedRow.strategy.markets
                              .map((item) => MARKET_LABEL[item] ?? item)
                              .join("／") || MISSING}
                            ）。
                          </p>
                        ) : expandedRow?.strategy.scope === "portfolio" ? (
                          <p className="mt-1 text-label text-fg-3">
                            組合層級策略（跨市場權重與再平衡）不提供單一標的回測；請看上方「跨市場配置」面板。
                          </p>
                        ) : expandedRow?.strategy.id === "value_dividend" ? (
                          <p className="mt-1 text-label text-fg-3">
                            價值與殖利率策略沒有歷史基本面序列，不提供回測；目前訊號與基本面表如上。
                          </p>
                        ) : expandedBacktest?.error ? (
                          <p className="mt-1 text-label text-fg-3">
                            {expandedBacktest.error}（回測統計 {MISSING}）
                          </p>
                        ) : !expandedBacktest?.payload ? (
                          <p className="mt-1 text-label text-fg-3">計算中</p>
                        ) : expandedBacktest.payload.status === "not_available" ? (
                          <p className="mt-1 text-label text-fg-3">
                            {expandedBacktest.payload.reason ?? "此策略不提供回測。"}
                            （回測統計 {MISSING}）
                          </p>
                        ) : (
                          <>
                            <dl className="mono tnum mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-label text-fg-2">
                              <dt className="text-fg-3">累積報酬</dt>
                              <dd>
                                {expandedBacktest.payload.stats.totalReturn === null
                                  ? MISSING
                                  : num(expandedBacktest.payload.stats.totalReturn, 2) + "%"}
                              </dd>
                              <dt className="text-fg-3">Sharpe</dt>
                              <dd>
                                {expandedBacktest.payload.stats.sharpe === null
                                  ? MISSING
                                  : num(expandedBacktest.payload.stats.sharpe, 2)}
                              </dd>
                              <dt className="text-fg-3">最大回撤</dt>
                              <dd>
                                {expandedBacktest.payload.stats.maxDrawdown === null
                                  ? MISSING
                                  : num(expandedBacktest.payload.stats.maxDrawdown, 2) + "%"}
                              </dd>
                              <dt className="text-fg-3">勝率</dt>
                              <dd>
                                {expandedBacktest.payload.stats.winRate === null
                                  ? "—（無已平倉交易）"
                                  : num(expandedBacktest.payload.stats.winRate, 2) + "%"}
                              </dd>
                              <dt className="text-fg-3">已平倉交易</dt>
                              <dd>
                                {expandedBacktest.payload.stats.trades === null
                                  ? MISSING
                                  : num(expandedBacktest.payload.stats.trades, 0) + " 筆"}
                              </dd>
                            </dl>
                            {expandedBacktest.payload.hasOpenPosition ? (
                              <div className="mt-2 rounded-key bg-ink-800 px-3 py-2">
                                <p className="text-label font-bold text-fg-2">
                                  尚有未平倉部位（未平倉不計入勝率，總報酬含未實現損益）
                                </p>
                                <p className="mono tnum mt-1 text-label text-fg-3">
                                  進場時間{" "}
                                  {formatDateTime(expandedBacktest.payload.position?.entryTs ?? null) ===
                                  "—"
                                    ? MISSING
                                    : formatDateTime(
                                        expandedBacktest.payload.position?.entryTs ?? null,
                                      )}
                                  {" · 進場價 "}
                                  {expandedBacktest.payload.position?.entryPrice === null ||
                                  expandedBacktest.payload.position?.entryPrice === undefined
                                    ? MISSING
                                    : num(expandedBacktest.payload.position.entryPrice, 2)}
                                  {" · 最新價 "}
                                  {expandedBacktest.payload.position?.lastPrice === null ||
                                  expandedBacktest.payload.position?.lastPrice === undefined
                                    ? MISSING
                                    : num(expandedBacktest.payload.position.lastPrice, 2)}
                                  {" · 浮動損益 "}
                                  {expandedBacktest.payload.position?.unrealizedPct === null ||
                                  expandedBacktest.payload.position?.unrealizedPct === undefined
                                    ? MISSING
                                    : num(expandedBacktest.payload.position.unrealizedPct, 2) + "%"}
                                </p>
                                {expandedBacktest.payload.position?.lastInvestmentPrice ? (
                                  <p className="mono tnum mt-1 text-label text-fg-3">
                                    最近一次投入成交價{" "}
                                    {num(expandedBacktest.payload.position.lastInvestmentPrice, 2)}
                                    {"（共 "}
                                    {expandedBacktest.payload.position.installments ?? 0}
                                    {" 次投入，加權平均成本 "}
                                    {num(expandedBacktest.payload.position.avgCost ?? 0, 2)}
                                    {"）"}
                                  </p>
                                ) : null}
                                <p className="mono tnum mt-1 text-label text-fg-3">
                                  已平倉報酬{" "}
                                  {expandedBacktest.payload.stats.realizedReturn === null
                                    ? MISSING
                                    : num(expandedBacktest.payload.stats.realizedReturn, 2) + "%"}
                                  {" · 未平倉浮動 "}
                                  {expandedBacktest.payload.stats.unrealizedReturn === null
                                    ? MISSING
                                    : num(expandedBacktest.payload.stats.unrealizedReturn, 2) + "%"}
                                </p>
                              </div>
                            ) : null}
                            <p className="mono mt-1 text-label text-fg-3">
                              資料期間{" "}
                              {formatDateTime(expandedBacktest.payload.dataFrom) === "—" ||
                              formatDateTime(expandedBacktest.payload.dataTo) === "—"
                                ? MISSING
                                : formatDateTime(expandedBacktest.payload.dataFrom) +
                                  " ～ " +
                                  formatDateTime(expandedBacktest.payload.dataTo)}
                              {" · 計算時間 "}
                              {formatDateTime(expandedBacktest.payload.computedAt) === "—"
                                ? MISSING
                                : formatDateTime(expandedBacktest.payload.computedAt)}
                            </p>
                            {expandedBacktest.payload.method ? (
                              <p className="mt-1 text-label text-fg-3">
                                計算方法：{expandedBacktest.payload.method}
                              </p>
                            ) : null}
                          </>
                        )}
                      </div>

                      <div className="rounded-key border border-line px-3 py-2">
                        <p className="flex items-center gap-1 text-label font-medium text-fg">
                          <InfoCircledIcon aria-hidden />
                          教學
                        </p>
                        <p className="mt-1 text-label text-fg-2">
                          {expandedRow.strategy.plain ?? MISSING}
                        </p>
                        <button
                          type="button"
                          onClick={() => onOpenTutorial(expandedRow.strategy.id)}
                          className="t-fast mt-2 flex items-center gap-1 rounded-[6px] border border-line-strong px-2 py-1 text-label text-fg-2 hover:border-accent/60 hover:text-accent"
                        >
                          <PlayIcon aria-hidden />
                          開啟逐步教學
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              ) : null}
            </>
          )}
        </CardContent>
      ) : null}
    </Card>
  );
}
