import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "@radix-ui/react-icons";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { API_BASE, api } from "../../lib/api";
import { digitsOf, formatDateTime, num, toneClass } from "../../lib/format";
import { toMillis } from "../../lib/overlays";
import { cn } from "../../lib/utils";
import type { Strategy } from "../../types";

const MISSING = "尚未提供";
const DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

/** 週期選單；目前的 interval 不在清單內時會補上 */
const INTERVALS = ["1d", "1h", "1m"];

/** 參數 key 的中文說明（不確定的一律留原 key，用 mono 顯示） */
const PARAM_LABEL: Record<string, string> = {
  fast: "快線週期",
  slow: "慢線週期",
  window: "計算區間",
  dev: "標準差倍數",
  oversold: "超賣門檻",
  overbought: "超買門檻",
  lookback: "回溯根數",
  skip: "跳過根數",
  target_vol: "目標波動率",
  extreme_mult: "極端波動倍數",
  interval: "投入間隔",
  amount: "每次投入金額",
  levels: "格數",
  step_atr: "格距（ATR 倍數）",
};

const CONTROL =
  "t-fast rounded-key border border-line bg-ink-800 px-2 py-1 text-label text-fg hover:border-line-strong";
const LABEL = "text-label text-fg-3";

/* ------------------------------------------------------------------ *
 * 後端 payload 的讀取層
 * 後端回傳形狀有兩種：原始（snake_case、比率為小數）與前端正規化後
 * （camelCase、比率已是百分比）。兩種都讀，值一律換成「小數比率」，
 * 顯示時再乘 100。
 * ------------------------------------------------------------------ */

type Rec = Record<string, unknown>;

function asRec(value: unknown): Rec | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function pickNum(rec: Rec, keys: string[]): number | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

function pickStr(rec: Rec, keys: string[]): string | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

/** 回傳小數比率：後端給百分比欄位（_pct）時換算回小數 */
function pickRatio(rec: Rec, fractionKeys: string[], pctKeys: string[]): number | null {
  const pct = pickNum(rec, pctKeys);
  if (pct !== null) return pct / 100;
  return pickNum(rec, fractionKeys);
}

function readParams(rec: Rec): Record<string, number> {
  const out: Record<string, number> = {};
  const source = rec.params ?? rec.default_params ?? rec.defaults;
  const map = asRec(source);
  if (!map) return out;
  for (const [key, value] of Object.entries(map)) {
    const parsed = typeof value === "number" ? value : Number(value);
    if (Number.isFinite(parsed)) out[key] = parsed;
  }
  return out;
}

type StrategyView = {
  id: string;
  name: string;
  /** 後端是否提供這個策略的訊號（false＝尚未建置，不可回測） */
  available: boolean;
  /** 這個策略可調參數（由後端帶出，不在前端寫死） */
  params: Record<string, number>;
};

function toStrategyView(rec: Rec): StrategyView {
  const id = typeof rec.id === "string" ? rec.id : "";
  const name = typeof rec.name === "string" && rec.name.trim() !== "" ? rec.name : id;
  const available =
    typeof rec.signalAvailable === "boolean"
      ? rec.signalAvailable
      : typeof rec.signal_available === "boolean"
        ? rec.signal_available
        : true;
  return { id, name, available, params: readParams(rec) };
}

/** 把後端／上層傳來的策略物件轉成面板用的形狀 */
function buildViews(list: Rec[]): StrategyView[] {
  return list
    .map((item) => toStrategyView(item))
    .filter((item) => item.id !== "");
}

type TradeRow = {
  entryTs: number | null;
  entryPrice: number | null;
  exitTs: number | null;
  exitPrice: number | null;
  /** 小數比率（0.05 = 5%） */
  returnPct: number | null;
  barsHeld: number | null;
};

type CurveRow = {
  ts: number;
  equity: number;
  benchmark: number | null;
  drawdown: number | null;
};

type MonthlyRow = {
  month: string;
  /** 小數比率（0.05 = 5%） */
  returnPct: number | null;
};

type BacktestRow = {
  symbol: string | null;
  name: string | null;
  strategy: string | null;
  status: string | null;
  computedAt: number | null;
  barsUsed: number | null;
  dataFrom: number | null;
  dataTo: number | null;
  totalReturn: number | null;
  cagr: number | null;
  sharpe: number | null;
  sortino: number | null;
  calmar: number | null;
  maxDrawdown: number | null;
  maxDrawdownDurationBars: number | null;
  maxDrawdownRecovered: boolean | null;
  volatility: number | null;
  benchmarkReturn: number | null;
  benchmarkMaxDrawdown: number | null;
  excessReturn: number | null;
  beta: number | null;
  tradeCount: number | null;
  winRate: number | null;
  avgTradeReturn: number | null;
  realizedReturn: number | null;
  unrealizedReturn: number | null;
  profitFactor: number | null;
  payoffRatio: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  bestTrade: number | null;
  worstTrade: number | null;
  maxConsecutiveWins: number | null;
  maxConsecutiveLosses: number | null;
  var95: number | null;
  cvar95: number | null;
  hasOpenPosition: boolean;
  position: Rec | null;
  note: string | null;
  reason: string | null;
  disclaimer: string | null;
  method: string | null;
  trades: TradeRow[];
  monthlyReturns: MonthlyRow[];
  equityCurve: CurveRow[];
};

function emptyBacktestRow(): BacktestRow {
  return {
    symbol: null,
    name: null,
    strategy: null,
    status: null,
    computedAt: null,
    barsUsed: null,
    dataFrom: null,
    dataTo: null,
    totalReturn: null,
    cagr: null,
    sharpe: null,
    sortino: null,
    calmar: null,
    maxDrawdown: null,
    maxDrawdownDurationBars: null,
    maxDrawdownRecovered: null,
    volatility: null,
    benchmarkReturn: null,
    benchmarkMaxDrawdown: null,
    excessReturn: null,
    beta: null,
    tradeCount: null,
    winRate: null,
    avgTradeReturn: null,
    realizedReturn: null,
    unrealizedReturn: null,
    profitFactor: null,
    payoffRatio: null,
    avgWin: null,
    avgLoss: null,
    bestTrade: null,
    worstTrade: null,
    maxConsecutiveWins: null,
    maxConsecutiveLosses: null,
    var95: null,
    cvar95: null,
    hasOpenPosition: false,
    position: null,
    note: null,
    reason: null,
    disclaimer: null,
    method: null,
    trades: [],
    monthlyReturns: [],
    equityCurve: [],
  };
}

function readTrades(rec: Rec): TradeRow[] {
  const list = Array.isArray(rec.trades) ? rec.trades : [];
  const rows: TradeRow[] = [];
  for (const item of list) {
    const trade = asRec(item);
    if (!trade) continue;
    rows.push({
      entryTs: toMillis(trade.entry_ts ?? trade.entryTs ?? null),
      entryPrice: pickNum(trade, ["entry_price", "entryPrice"]),
      exitTs: toMillis(trade.exit_ts ?? trade.exitTs ?? null),
      exitPrice: pickNum(trade, ["exit_price", "exitPrice"]),
      returnPct: pickRatio(trade, ["return_pct", "returnPct"], ["return_pct_pct"]),
      barsHeld: pickNum(trade, ["bars_held", "barsHeld"]),
    });
  }
  return rows;
}

function readMonthly(rec: Rec, scaled: boolean): MonthlyRow[] {
  const list = Array.isArray(rec.monthlyReturns)
    ? rec.monthlyReturns
    : Array.isArray(rec.monthly_returns)
      ? rec.monthly_returns
      : [];
  const rows: MonthlyRow[] = [];
  for (const item of list) {
    const row = asRec(item);
    if (!row) continue;
    const month = pickStr(row, ["month", "period"]);
    if (!month) continue;
    let value: number | null;
    if (scaled) {
      const pctValue = pickNum(row, ["returnPct"]);
      value = pctValue === null ? null : pctValue / 100;
    } else {
      const fraction = pickNum(row, ["return"]);
      const pctValue = pickNum(row, ["return_pct", "returnPct"]);
      value = fraction ?? (pctValue === null ? null : pctValue / 100);
    }
    rows.push({ month, returnPct: value });
  }
  return rows;
}

function readCurve(rec: Rec): CurveRow[] {
  const list = Array.isArray(rec.equityCurve)
    ? rec.equityCurve
    : Array.isArray(rec.equity_curve)
      ? rec.equity_curve
      : [];
  const rows: CurveRow[] = [];
  for (const item of list) {
    const point = asRec(item);
    if (!point) continue;
    const ts = toMillis(point.ts ?? point.time ?? null);
    const equity = pickNum(point, ["equity", "value"]);
    if (ts === null || equity === null) continue;
    rows.push({
      ts,
      equity,
      benchmark: pickNum(point, ["benchmark", "bench"]),
      drawdown: pickNum(point, ["drawdown"]),
    });
  }
  return rows;
}

function pickBoolOrNull(rec: Rec, keys: string[]): boolean | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "boolean") return value;
    if (value === 1 || value === "1" || value === "true") return true;
    if (value === 0 || value === "0" || value === "false") return false;
  }
  return null;
}

/** 把兩種 payload 形狀都讀成同一個結構（比率一律小數） */
function normalizeBacktestRow(raw: unknown): BacktestRow {
  const row = emptyBacktestRow();
  const rec = asRec(raw);
  if (!rec) return row;

  const stats = asRec(rec.stats);
  /* 有 stats＝前端正規化後的形狀（比率已是百分比）；沒有＝後端原始形狀（小數） */
  const source = stats ?? rec;
  const scaled = stats !== null;
  const ratio = (fractionKeys: string[], pctKeys: string[]) => {
    const value = pickRatio(source, fractionKeys, pctKeys);
    if (value === null) return null;
    return scaled ? value / 100 : value;
  };

  row.symbol = pickStr(rec, ["symbol"]);
  row.name = pickStr(rec, ["name"]);
  row.strategy = pickStr(rec, ["strategy", "strategy_id"]);
  row.status = pickStr(rec, ["status"]);
  row.computedAt = toMillis(rec.computed_at ?? rec.computedAt ?? null);
  row.barsUsed = pickNum(rec, ["bars_used", "barsUsed", "bars"]);
  row.dataFrom = toMillis(rec.data_from ?? rec.dataFrom ?? null);
  row.dataTo = toMillis(rec.data_to ?? rec.dataTo ?? null);
  row.totalReturn = ratio(["total_return", "totalReturn"], ["total_return_pct"]);
  row.cagr = ratio(["cagr"], ["cagr_pct"]);
  row.sharpe = pickNum(source, ["sharpe", "sharpe_ratio"]);
  row.sortino = pickNum(source, ["sortino"]);
  row.calmar = pickNum(source, ["calmar"]);
  row.maxDrawdown = ratio(["max_drawdown", "maxDrawdown"], ["max_drawdown_pct"]);
  row.maxDrawdownDurationBars = pickNum(source, [
    "max_drawdown_duration_bars",
    "maxDrawdownDurationBars",
  ]);
  row.maxDrawdownRecovered = pickBoolOrNull(source, [
    "max_drawdown_recovered",
    "maxDrawdownRecovered",
  ]);
  row.volatility = ratio(["volatility"], ["volatility_pct"]);
  row.benchmarkReturn = ratio(
    ["benchmark_return", "benchmarkReturn"],
    ["benchmark_return_pct"],
  );
  row.benchmarkMaxDrawdown = ratio(
    ["benchmark_max_drawdown", "benchmarkMaxDrawdown"],
    ["benchmark_max_drawdown_pct"],
  );
  row.excessReturn = ratio(["excess_return", "excessReturn"], ["excess_return_pct"]);
  row.beta = pickNum(source, ["beta"]);
  row.tradeCount = pickNum(source, ["trade_count", "tradeCount", "trades"]);
  row.winRate = ratio(["win_rate", "winRate"], ["win_rate_pct"]);
  row.avgTradeReturn = ratio(["avg_trade_return", "avgTradeReturn"], ["avg_trade_return_pct"]);
  row.realizedReturn = ratio(["realized_return", "realizedReturn"], ["realized_return_pct"]);
  row.unrealizedReturn = ratio(
    ["unrealized_return", "unrealizedReturn"],
    ["unrealized_return_pct"],
  );
  row.profitFactor = pickNum(source, ["profit_factor", "profitFactor"]);
  row.payoffRatio = pickNum(source, ["payoff_ratio", "payoffRatio"]);
  row.avgWin = ratio(["avg_win", "avgWin"], ["avg_win_pct", "avg_win_return_pct"]);
  row.avgLoss = ratio(["avg_loss", "avgLoss"], ["avg_loss_pct", "avg_loss_return_pct"]);
  row.bestTrade = ratio(
    ["best_trade", "bestTrade"],
    ["best_trade_pct", "best_trade_return_pct"],
  );
  row.worstTrade = ratio(
    ["worst_trade", "worstTrade"],
    ["worst_trade_pct", "worst_trade_return_pct"],
  );
  row.maxConsecutiveWins = pickNum(source, [
    "max_consecutive_wins",
    "maxConsecutiveWins",
  ]);
  row.maxConsecutiveLosses = pickNum(source, [
    "max_consecutive_losses",
    "maxConsecutiveLosses",
  ]);
  row.var95 = ratio(["var_95", "var95"], ["var_95_pct", "var95_pct"]);
  row.cvar95 = ratio(["cvar_95", "cvar95"], ["cvar_95_pct", "cvar95_pct"]);
  row.hasOpenPosition =
    rec.has_open_position === true ||
    rec.hasOpenPosition === true ||
    (asRec(rec.position)?.open === true);
  row.position = asRec(rec.position);
  row.note = pickStr(rec, ["note"]);
  row.reason = pickStr(rec, ["reason"]);
  row.disclaimer = pickStr(rec, ["disclaimer"]);
  row.method = pickStr(rec, ["method"]);
  row.trades = readTrades(rec);
  row.monthlyReturns = readMonthly(rec, scaled);
  row.equityCurve = readCurve(rec);
  return row;
}

/** 兩個來源合併：前者的 null 欄位用後者補上 */
function mergeBacktestRow(primary: BacktestRow, fallback: BacktestRow): BacktestRow {
  const merged: BacktestRow = {
    symbol: primary.symbol ?? fallback.symbol,
    name: primary.name ?? fallback.name,
    strategy: primary.strategy ?? fallback.strategy,
    status: primary.status ?? fallback.status,
    computedAt: primary.computedAt ?? fallback.computedAt,
    barsUsed: primary.barsUsed ?? fallback.barsUsed,
    dataFrom: primary.dataFrom ?? fallback.dataFrom,
    dataTo: primary.dataTo ?? fallback.dataTo,
    totalReturn: primary.totalReturn ?? fallback.totalReturn,
    cagr: primary.cagr ?? fallback.cagr,
    sharpe: primary.sharpe ?? fallback.sharpe,
    sortino: primary.sortino ?? fallback.sortino,
    calmar: primary.calmar ?? fallback.calmar,
    maxDrawdown: primary.maxDrawdown ?? fallback.maxDrawdown,
    maxDrawdownDurationBars:
      primary.maxDrawdownDurationBars ?? fallback.maxDrawdownDurationBars,
    maxDrawdownRecovered: primary.maxDrawdownRecovered ?? fallback.maxDrawdownRecovered,
    volatility: primary.volatility ?? fallback.volatility,
    benchmarkReturn: primary.benchmarkReturn ?? fallback.benchmarkReturn,
    benchmarkMaxDrawdown: primary.benchmarkMaxDrawdown ?? fallback.benchmarkMaxDrawdown,
    excessReturn: primary.excessReturn ?? fallback.excessReturn,
    beta: primary.beta ?? fallback.beta,
    tradeCount: primary.tradeCount ?? fallback.tradeCount,
    winRate: primary.winRate ?? fallback.winRate,
    avgTradeReturn: primary.avgTradeReturn ?? fallback.avgTradeReturn,
    realizedReturn: primary.realizedReturn ?? fallback.realizedReturn,
    unrealizedReturn: primary.unrealizedReturn ?? fallback.unrealizedReturn,
    profitFactor: primary.profitFactor ?? fallback.profitFactor,
    payoffRatio: primary.payoffRatio ?? fallback.payoffRatio,
    avgWin: primary.avgWin ?? fallback.avgWin,
    avgLoss: primary.avgLoss ?? fallback.avgLoss,
    bestTrade: primary.bestTrade ?? fallback.bestTrade,
    worstTrade: primary.worstTrade ?? fallback.worstTrade,
    maxConsecutiveWins: primary.maxConsecutiveWins ?? fallback.maxConsecutiveWins,
    maxConsecutiveLosses: primary.maxConsecutiveLosses ?? fallback.maxConsecutiveLosses,
    var95: primary.var95 ?? fallback.var95,
    cvar95: primary.cvar95 ?? fallback.cvar95,
    hasOpenPosition: primary.hasOpenPosition || fallback.hasOpenPosition,
    position: primary.position ?? fallback.position,
    note: primary.note ?? fallback.note,
    reason: primary.reason ?? fallback.reason,
    disclaimer: primary.disclaimer ?? fallback.disclaimer,
    method: primary.method ?? fallback.method,
    trades: primary.trades.length > 0 ? primary.trades : fallback.trades,
    monthlyReturns:
      primary.monthlyReturns.length > 0 ? primary.monthlyReturns : fallback.monthlyReturns,
    equityCurve: primary.equityCurve.length > 0 ? primary.equityCurve : fallback.equityCurve,
  };
  return merged;
}

type ParamRow = {
  params: Record<string, number>;
  status: string | null;
  totalReturn: number | null;
  cagr: number | null;
  sharpe: number | null;
  maxDrawdown: number | null;
  winRate: number | null;
  tradeCount: number | null;
  reason: string | null;
};

function normalizeParamRow(raw: unknown): ParamRow | null {
  const rec = asRec(raw);
  if (!rec) return null;
  const params: Record<string, number> = {};
  const map = asRec(rec.params);
  if (map) {
    for (const [key, value] of Object.entries(map)) {
      const parsed = typeof value === "number" ? value : Number(value);
      if (Number.isFinite(parsed)) params[key] = parsed;
    }
  }
  return {
    params,
    status: pickStr(rec, ["status"]),
    totalReturn: pickRatio(rec, ["total_return", "totalReturn"], ["total_return_pct"]),
    cagr: pickRatio(rec, ["cagr"], ["cagr_pct"]),
    sharpe: pickNum(rec, ["sharpe", "sharpe_ratio"]),
    maxDrawdown: pickRatio(rec, ["max_drawdown", "maxDrawdown"], ["max_drawdown_pct"]),
    winRate: pickRatio(rec, ["win_rate", "winRate"], ["win_rate_pct"]),
    tradeCount: pickNum(rec, ["trade_count", "tradeCount", "trades"]),
    reason: pickStr(rec, ["reason"]),
  };
}

/* ------------------------------------------------------------------ *
 * 直接讀原始端點（只在 api 層沒帶出完整統計時才補資料）
 * ------------------------------------------------------------------ */

async function fetchRawStrategyParams(): Promise<Record<string, Record<string, number>>> {
  const response = await fetch(API_BASE + "/api/strategies", {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("後端回應 " + response.status);
  const data: unknown = await response.json();
  const list = Array.isArray(data)
    ? data
    : (asRec(data)?.strategies as unknown[]) ?? [];
  const map: Record<string, Record<string, number>> = {};
  for (const item of list) {
    const rec = asRec(item);
    if (!rec) continue;
    const id = typeof rec.id === "string" ? rec.id : "";
    if (id) map[id] = readParams(rec);
  }
  return map;
}

async function fetchRawBacktest(
  symbol: string,
  strategy: string,
  interval: string,
  limit: number,
  params: Record<string, number>,
): Promise<unknown> {
  const query = new URLSearchParams({
    symbol,
    strategy,
    interval,
    limit: String(limit),
  });
  if (Object.keys(params).length > 0) query.set("params", JSON.stringify(params));
  const response = await fetch(API_BASE + "/api/backtest?" + query.toString(), {
    headers: { Accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("後端回應 " + response.status);
  return (await response.json()) as unknown;
}

/* ------------------------------------------------------------------ *
 * 顯示用格式化（比率 → 百分比）
 * ------------------------------------------------------------------ */

function pct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return MISSING;
  return num(value * 100, 2) + "%";
}

function pctTone(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "text-fg-3";
  return toneClass(value);
}

const CURVE_STRATEGY = "#d9a441";
const CURVE_BENCHMARK = "#7c6cf0";
const CURVE_DOWN = "#4cc38a";
const CURVE_GRID = "#2a3140";

function linePath(
  values: (number | null)[],
  yOf: (value: number) => number,
  width: number,
  padX: number,
): string {
  const n = values.length;
  if (n < 2) return "";
  let d = "";
  let pen = false;
  values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) {
      pen = false;
      return;
    }
    const x = padX + (index / (n - 1)) * (width - padX * 2);
    const y = yOf(value);
    d += (pen ? " L " : " M ") + x.toFixed(1) + " " + y.toFixed(1);
    pen = true;
  });
  return d.trim();
}

function EquityCurveChart({ points }: { points: CurveRow[] }) {
  if (points.length < 2) {
    return (
      <p className="mt-3 text-label text-fg-3">權益曲線 {MISSING}（資料點不足）</p>
    );
  }
  const width = 640;
  const height = 170;
  const ddHeight = 46;
  const padX = 6;
  const padY = 10;
  const strategy = points.map((point) => point.equity);
  const benchmarkRaw = points.map((point) => point.benchmark);
  const benchmarkValues = benchmarkRaw.filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
  const all = [...strategy, ...benchmarkValues].filter((value) => Number.isFinite(value));
  if (all.length === 0) {
    return (
      <p className="mt-3 text-label text-fg-3">權益曲線 {MISSING}</p>
    );
  }
  const actualMin = Math.min(...all);
  const actualMax = Math.max(...all);
  const span = Math.max(1e-6, actualMax - actualMin);
  const min = actualMin - span * 0.08;
  const max = actualMax + span * 0.08;
  const yOf = (value: number) =>
    padY + ((max - value) / (max - min)) * (height - padY * 2);
  const strategyPath = linePath(strategy, yOf, width, padX);
  const benchmarkPath = linePath(benchmarkRaw, yOf, width, padX);

  const ddRaw = points.map((point) => point.drawdown);
  const ddValues = ddRaw.filter(
    (value): value is number => value !== null && Number.isFinite(value),
  );
  const hasDd = ddValues.length > 1;
  const ddMin = hasDd ? Math.min(-0.001, Math.min(...ddValues)) : -0.001;
  const ddY = (value: number) =>
    padY + (value / ddMin) * (ddHeight - padY * 2);
  const ddPath = hasDd ? linePath(ddRaw, ddY, width, padX) : "";
  const ddArea =
    hasDd && ddPath
      ? `${ddPath} L ${(width - padX).toFixed(1)} ${padY} L ${padX} ${padY} Z`
      : "";

  return (
    <div className="mt-3 rounded-key border border-line bg-ink-900/50 px-3 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-label font-bold text-fg-2">權益曲線 vs 買進持有</h4>
        <div className="flex flex-wrap items-center gap-3 text-label text-fg-3">
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block h-0.5 w-4 rounded-full"
              style={{ backgroundColor: CURVE_STRATEGY }}
            />
            策略
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block h-0.5 w-4 rounded-full"
              style={{ backgroundColor: CURVE_BENCHMARK }}
            />
            買進持有
          </span>
          <span className="mono tnum">
            {formatDateTime(points[0].ts)} ～ {formatDateTime(points[points.length - 1].ts)}
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mt-2 h-44 w-full"
        role="img"
        aria-label="回測權益曲線與買進持有基準比較"
      >
        {[0.25, 0.5, 0.75].map((ratio) => {
          const y = padY + ratio * (height - padY * 2);
          return (
            <line
              key={ratio}
              x1={padX}
              x2={width - padX}
              y1={y}
              y2={y}
              stroke={CURVE_GRID}
              strokeWidth="1"
              strokeDasharray="3 4"
            />
          );
        })}
        {benchmarkPath ? (
          <path
            d={benchmarkPath}
            fill="none"
            stroke={CURVE_BENCHMARK}
            strokeWidth="1.6"
            strokeDasharray="5 4"
            strokeLinejoin="round"
          />
        ) : null}
        <path
          d={strategyPath}
          fill="none"
          stroke={CURVE_STRATEGY}
          strokeWidth="2.2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
      <div className="mono tnum flex items-center justify-between text-label text-fg-3">
        <span>高 {num(actualMax, 3)}</span>
        <span>正規化起始 1.000</span>
        <span>低 {num(actualMin, 3)}</span>
      </div>

      {hasDd ? (
        <>
          <div className="mt-2 flex items-center justify-between text-label text-fg-3">
            <span>回撤曲線</span>
            <span className="mono tnum">最深 {pct(ddMin)}</span>
          </div>
          <svg
            viewBox={`0 0 ${width} ${ddHeight}`}
            className="mt-1 h-12 w-full"
            role="img"
            aria-label="回測回撤曲線"
          >
            <path d={ddArea} fill="rgba(76,195,138,0.22)" stroke="none" />
            <path d={ddPath} fill="none" stroke={CURVE_DOWN} strokeWidth="1.4" />
          </svg>
        </>
      ) : null}
    </div>
  );
}

function MonthlyHeatmap({ rows }: { rows: MonthlyRow[] }) {
  if (rows.length === 0) {
    return <p className="mt-2 text-label text-fg-3">月度報酬 {MISSING}</p>;
  }
  const recent = rows.slice(-24);
  const maxAbs = Math.max(
    0.005,
    ...recent.map((item) => Math.abs(item.returnPct ?? 0)),
  );
  return (
    <div className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
      {recent.map((item) => {
        const value = item.returnPct;
        const intensity =
          value === null || !Number.isFinite(value)
            ? 0
            : Math.min(1, Math.abs(value) / maxAbs);
        const alpha = 0.08 + intensity * 0.28;
        const background =
          value === null || value === 0
            ? undefined
            : value > 0
              ? `rgba(229,72,77,${alpha.toFixed(3)})`
              : `rgba(76,195,138,${alpha.toFixed(3)})`;
        return (
          <div
            key={item.month}
            title={item.month + " " + pct(value)}
            className="flex min-w-0 flex-col gap-0.5 rounded-[5px] border border-line bg-ink-800/60 px-2 py-1.5"
            style={{ backgroundColor: background }}
          >
            <span className="mono text-label text-fg-3">{item.month.slice(2)}</span>
            <span
              className={cn(
                "mono tnum truncate text-label font-bold",
                value === null || !Number.isFinite(value)
                  ? "text-fg-3"
                  : toneClass(value),
              )}
            >
              {value === null
                ? "—"
                : (value > 0 ? "+" : "") + num(value * 100, 2) + "%"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export type BacktestPanelProps = {
  symbol: string;
  /** 預設 "1d" */
  interval?: string;
  /** 從上層傳入（api.strategies() 的結果）；沒傳就自己抓 */
  strategies?: Strategy[];
  refreshKey?: number;
};

/**
 * 回測與參數測試：使用者直接在介面上選策略、調參數、按執行。
 * 所有數字都來自實際 K 線（/api/backtest、/api/param-test），前端不寫死任何數值。
 */
export function BacktestPanel({
  symbol,
  interval = "1d",
  strategies,
  refreshKey = 0,
}: BacktestPanelProps) {
  const [collapsed, setCollapsed] = useState(false);

  const [views, setViews] = useState<StrategyView[]>(() =>
    buildViews((strategies ?? []) as unknown as Rec[]),
  );
  const [strategiesError, setStrategiesError] = useState<string | null>(null);

  const [intervalSel, setIntervalSel] = useState(interval);
  const [limitText, setLimitText] = useState("400");
  const [strategyId, setStrategyId] = useState("");
  const [paramMode, setParamMode] = useState<"default" | "custom">("default");
  const [customParams, setCustomParams] = useState<Record<string, string>>({});

  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ row: BacktestRow | null; error: string | null } | null>(
    null,
  );

  const [testParam, setTestParam] = useState("");
  const [testValues, setTestValues] = useState("");
  const [paramRows, setParamRows] = useState<ParamRow[] | null>(null);
  const [paramError, setParamError] = useState<string | null>(null);
  const [paramRunning, setParamRunning] = useState(false);

  const ranOnce = useRef(false);
  const runRef = useRef<() => void>(() => undefined);

  /* 策略清單有變（新增策略或參數改了）就重新整理 */
  const strategyKey = useMemo(
    () =>
      strategies
        ? strategies
            .map((item) => {
              const rec = item as unknown as Rec;
              const params = readParams(rec);
              const paramText = Object.entries(params)
                .map(([key, value]) => key + "=" + value)
                .join(",");
              return String(rec.id ?? "") + "|" + paramText;
            })
            .join(",")
        : "",
    [strategies],
  );

  /* 策略清單：上層有傳就用上層的，沒有就自己抓 */
  useEffect(() => {
    let alive = true;
    const source = strategies;

    const apply = async (list: StrategyView[]) => {
      if (!alive) return;
      setViews(list);
      /* 參數由後端帶出；若上層傳來的物件沒有參數，再讀一次原始端點補上 */
      if (!list.some((item) => Object.keys(item.params).length === 0)) return;
      try {
        const raw = await fetchRawStrategyParams();
        if (!alive) return;
        setViews((prev) =>
          prev.map((item) => ({
            ...item,
            params: Object.keys(item.params).length > 0 ? item.params : (raw[item.id] ?? {}),
          })),
        );
      } catch {
        /* 讀不到就沿用原樣（介面會顯示「尚未提供」） */
      }
    };

    if (source && source.length > 0) {
      void apply(buildViews(source as unknown as Rec[]));
      return () => {
        alive = false;
      };
    }

    setStrategiesError(null);
    (api.strategies() as Promise<unknown>)
      .then((data) => {
        const rec = asRec(data);
        const list = Array.isArray(data)
          ? (data as Rec[])
          : ((rec?.strategies as Rec[]) ?? []);
        void apply(buildViews(list));
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setViews([]);
        setStrategiesError(err instanceof Error ? err.message : String(err));
      });

    return () => {
      alive = false;
    };
  }, [strategyKey]);

  const available = useMemo(() => views.filter((item) => item.available), [views]);
  const current = useMemo(
    () => views.find((item) => item.id === strategyId) ?? null,
    [views, strategyId],
  );

  /* 選到的策略不存在或沒有訊號時，改選第一個可回測的策略 */
  useEffect(() => {
    if (available.length === 0) {
      setStrategyId("");
      return;
    }
    if (!available.some((item) => item.id === strategyId)) {
      setStrategyId(available[0].id);
    }
  }, [available, strategyId]);

  /* 換策略時，自訂參數回到後端給的預設值 */
  useEffect(() => {
    if (!current) return;
    const next: Record<string, string> = {};
    for (const [key, value] of Object.entries(current.params)) next[key] = String(value);
    setCustomParams(next);
  }, [current]);

  /* 預設參數 = 後端帶出的值；自訂參數 = 預設值覆蓋使用者輸入 */
  const effectiveParams = useMemo(() => {
    const base: Record<string, number> = { ...(current?.params ?? {}) };
    if (paramMode !== "custom") return base;
    for (const [key, raw] of Object.entries(customParams)) {
      const parsed = Number(raw);
      if (raw.trim() !== "" && Number.isFinite(parsed)) base[key] = parsed;
    }
    return base;
  }, [current, paramMode, customParams]);

  const limit = Number(limitText);
  const limitValue = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 400;

  async function runBacktest() {
    if (!strategyId) return;
    ranOnce.current = true;
    setRunning(true);
    setResult(null);
    try {
      const call = api.backtest as unknown as (
        symbol: string,
        strategy: string,
        interval: string,
        limit?: number,
        params?: Record<string, number>,
      ) => Promise<unknown>;
      const payload = await call(symbol, strategyId, intervalSel, limitValue, effectiveParams);
      let row = normalizeBacktestRow(payload);
      /* api 層若只給了正規化後的統計（沒有交易明細／年化／波動），補讀原始端點 */
      if (row.trades.length === 0 && row.cagr === null && row.sortino === null) {
        try {
          const raw = await fetchRawBacktest(
            symbol,
            strategyId,
            intervalSel,
            limitValue,
            effectiveParams,
          );
          row = mergeBacktestRow(row, normalizeBacktestRow(raw));
        } catch {
          /* 補不到就顯示已有的統計 */
        }
      }
      setResult({ row, error: null });
    } catch (err: unknown) {
      setResult({
        row: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRunning(false);
    }
  }
  runRef.current = runBacktest;

  useEffect(() => {
    if (ranOnce.current) runRef.current();
  }, [refreshKey]);

  async function runParamTest() {
    if (!strategyId || !testParam) return;
    const values = testValues
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "")
      .map((item) => Number(item))
      .filter((item) => Number.isFinite(item));
    if (values.length === 0) {
      setParamRows(null);
      setParamError("請先輸入至少一個測試值（例如 5,10,20,30）");
      return;
    }
    setParamRunning(true);
    setParamError(null);
    try {
      const call = api.paramTest as unknown as (
        symbol: string,
        strategy: string,
        param: string,
        values: number[],
        interval?: string,
        limit?: number,
        baseParams?: Record<string, number>,
      ) => Promise<unknown>;
      const payload = await call(
        symbol,
        strategyId,
        testParam,
        values,
        intervalSel,
        limitValue,
        effectiveParams,
      );
      const rec = asRec(payload);
      const rows = Array.isArray(rec?.rows) ? (rec.rows as unknown[]) : [];
      setParamRows(rows.map(normalizeParamRow).filter((row): row is ParamRow => row !== null));
    } catch (err: unknown) {
      setParamRows(null);
      setParamError(err instanceof Error ? err.message : String(err));
    } finally {
      setParamRunning(false);
    }
  }

  const row = result?.row ?? null;
  const trades = row?.trades ?? [];
  const truncated =
    row !== null && row.tradeCount !== null && row.tradeCount > trades.length;

  const bestRowIndex = useMemo(() => {
    if (!paramRows) return -1;
    let best = -1;
    let bestValue = Number.NEGATIVE_INFINITY;
    paramRows.forEach((item, index) => {
      if (item.totalReturn === null) return;
      if (item.totalReturn > bestValue) {
        bestValue = item.totalReturn;
        best = index;
      }
    });
    return best;
  }, [paramRows]);

  const intervals = useMemo(() => {
    const list = [...INTERVALS];
    if (intervalSel && !list.includes(intervalSel)) list.unshift(intervalSel);
    return list;
  }, [intervalSel]);

  const paramKeys = Object.keys(current?.params ?? {});

  return (
    <Card className="rise" data-tour="strategy-backtest">
      <CardHeader className="flex-wrap gap-3">
        <div className="flex min-w-0 flex-col">
          <CardTitle>回測與參數測試</CardTitle>
          <CardDescription className="mono">
            {symbol || MISSING} · {intervalSel} · 資料根數 {limitValue}
            {current ? " · " + current.id : ""}
          </CardDescription>
        </div>

        <button
          type="button"
          onClick={() => setCollapsed((prev) => !prev)}
          aria-expanded={!collapsed}
          className="t-fast flex items-center gap-1 rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
        >
          {collapsed ? <ChevronRightIcon aria-hidden className="size-3" /> : <ChevronDownIcon aria-hidden className="size-3" />}
          {collapsed ? "展開" : "收合"}
        </button>
      </CardHeader>

      {!collapsed ? (
        <CardContent>
          <p className="mb-3 rounded-key bg-accent-soft px-3 py-2 text-label font-medium text-accent">
            {row?.disclaimer?.trim() ? row.disclaimer : DISCLAIMER}
          </p>

          {/* 表單 */}
          <section className="rounded-key border border-line px-3 py-3">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="flex flex-col gap-1">
                <span className={LABEL}>標的</span>
                <p className="mono tnum rounded-key border border-line bg-ink-800 px-2 py-1 text-label text-fg">
                  {symbol || MISSING}
                </p>
              </div>

              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor="bt-interval">
                  週期
                </label>
                <select
                  id="bt-interval"
                  className={CONTROL}
                  value={intervalSel}
                  onChange={(event) => setIntervalSel(event.target.value)}
                >
                  {intervals.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor="bt-limit">
                  資料根數
                </label>
                <input
                  id="bt-limit"
                  type="number"
                  min={30}
                  max={1000}
                  step={10}
                  value={limitText}
                  onChange={(event) => setLimitText(event.target.value)}
                  className={CONTROL + " mono tnum"}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor="bt-strategy">
                  策略
                </label>
                <select
                  id="bt-strategy"
                  className={CONTROL}
                  value={strategyId}
                  onChange={(event) => setStrategyId(event.target.value)}
                  disabled={available.length === 0}
                >
                  {available.length === 0 ? (
                    <option value="">{MISSING}</option>
                  ) : (
                    available.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}（{item.id}）
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>

            {strategiesError ? (
              <p className="mt-2 text-label text-fg-3">策略清單載入失敗：{strategiesError}</p>
            ) : views.length > 0 && available.length === 0 ? (
              <p className="mt-2 text-label text-fg-3">
                目前沒有可回測的策略（後端尚未建置這些策略的訊號）。
              </p>
            ) : null}

            {/* 策略參數 */}
            <div className="mt-3 border-t border-line pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className={LABEL}>策略參數</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setParamMode("default")}
                    aria-pressed={paramMode === "default"}
                    className={
                      "t-fast rounded-key border px-2 py-1 text-label " +
                      (paramMode === "default"
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-line text-fg-3 hover:text-fg-2")
                    }
                  >
                    使用預設參數
                  </button>
                  <button
                    type="button"
                    onClick={() => setParamMode("custom")}
                    aria-pressed={paramMode === "custom"}
                    className={
                      "t-fast rounded-key border px-2 py-1 text-label " +
                      (paramMode === "custom"
                        ? "border-accent bg-accent-soft text-accent"
                        : "border-line text-fg-3 hover:text-fg-2")
                    }
                  >
                    自訂參數
                  </button>
                </div>
              </div>

              {paramKeys.length === 0 ? (
                <p className="mt-2 text-label text-fg-3">
                  {current ? "這個策略沒有可調參數" : "尚未選擇策略"}
                </p>
              ) : (
                <div className="mt-2 grid grid-cols-2 gap-3 lg:grid-cols-4">
                  {paramKeys.map((key) => (
                    <div key={key} className="flex flex-col gap-1">
                      <label className={LABEL} htmlFor={"bt-param-" + key}>
                        <span className="mono">{key}</span>
                        {PARAM_LABEL[key] ? " · " + PARAM_LABEL[key] : ""}
                      </label>
                      <input
                        id={"bt-param-" + key}
                        type="number"
                        step="any"
                        disabled={paramMode !== "custom"}
                        value={customParams[key] ?? ""}
                        onChange={(event) =>
                          setCustomParams((prev) => ({
                            ...prev,
                            [key]: event.target.value,
                          }))
                        }
                        className={CONTROL + " mono tnum disabled:opacity-50"}
                      />
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void runBacktest()}
                  disabled={running || !strategyId}
                  className="t-fast rounded-key border border-accent/50 bg-accent-soft px-3 py-1.5 text-label font-bold text-accent disabled:opacity-40"
                >
                  {running ? "計算中…" : "執行回測"}
                </button>
                <span className="text-label text-fg-3">
                  以下數字皆由 {symbol} 的實際 {intervalSel} K 線（{limitValue} 根）算出。
                </span>
              </div>
            </div>
          </section>

          {/* 回測統計 */}
          {result?.error ? (
            <p className="mt-3 rounded-key border border-line px-3 py-2 text-label text-fg-3">
              {result.error}（回測統計 {MISSING}）
            </p>
          ) : !row ? (
            <p className="mt-3 text-label text-fg-3">
              {running ? "計算中…" : "尚未執行回測"}
            </p>
          ) : (
            <>
              <section className="mt-3 rounded-key border border-line px-3 py-3">
                <h3 className="text-label font-bold text-fg-2">
                  回測統計
                  {row.strategy ? " · " + row.strategy : ""}
                  {row.status ? " · " + row.status : ""}
                </h3>

                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                  {[
                    { label: "總報酬", value: pct(row.totalReturn), tone: pctTone(row.totalReturn) },
                    { label: "年化", value: pct(row.cagr), tone: pctTone(row.cagr) },
                    {
                      label: "Calmar",
                      value: row.calmar === null ? MISSING : num(row.calmar, 2),
                      tone: "text-fg",
                    },
                    {
                      label: "夏普",
                      value: row.sharpe === null ? MISSING : num(row.sharpe, 2),
                      tone: "text-fg",
                    },
                    {
                      label: "Sortino",
                      value: row.sortino === null ? MISSING : num(row.sortino, 2),
                      tone: "text-fg",
                    },
                    {
                      label: "買進持有",
                      value: pct(row.benchmarkReturn),
                      tone: pctTone(row.benchmarkReturn),
                    },
                    {
                      label: "超額報酬",
                      value: pct(row.excessReturn),
                      tone: pctTone(row.excessReturn),
                    },
                    {
                      label: "最大回撤",
                      value: pct(row.maxDrawdown),
                      tone: pctTone(row.maxDrawdown),
                    },
                    {
                      label: "回撤期間",
                      value:
                        row.maxDrawdownDurationBars === null
                          ? MISSING
                          : num(row.maxDrawdownDurationBars, 0) + " 根",
                      tone: "text-fg-2",
                      sub:
                        row.maxDrawdownRecovered === null
                          ? undefined
                          : row.maxDrawdownRecovered
                            ? "已收復高點"
                            : "尚未收復高點",
                    },
                    { label: "波動率", value: pct(row.volatility), tone: "text-fg-2" },
                    {
                      label: "勝率",
                      value: row.winRate === null ? "—" : pct(row.winRate),
                      tone: "text-fg",
                      sub: row.winRate === null ? "無已平倉交易" : undefined,
                    },
                    {
                      label: "交易筆數",
                      value:
                        row.tradeCount === null
                          ? MISSING
                          : num(row.tradeCount, 0) + " 筆",
                      tone: "text-fg-2",
                    },
                    {
                      label: "平均每筆報酬",
                      value: pct(row.avgTradeReturn),
                      tone: pctTone(row.avgTradeReturn),
                    },
                    {
                      label: "獲利因子",
                      value: row.profitFactor === null ? MISSING : num(row.profitFactor, 2),
                      tone: "text-fg",
                    },
                    {
                      label: "賠率",
                      value: row.payoffRatio === null ? MISSING : num(row.payoffRatio, 2),
                      tone: "text-fg",
                    },
                    {
                      label: "VaR 95",
                      value: pct(row.var95),
                      tone: pctTone(row.var95),
                    },
                    {
                      label: "CVaR 95",
                      value: pct(row.cvar95),
                      tone: pctTone(row.cvar95),
                    },
                    {
                      label: "已平倉報酬",
                      value: pct(row.realizedReturn),
                      tone: pctTone(row.realizedReturn),
                    },
                    {
                      label: "未平倉浮動",
                      value: pct(row.unrealizedReturn),
                      tone: pctTone(row.unrealizedReturn),
                    },
                    {
                      label: "資料根數",
                      value: row.barsUsed === null ? MISSING : num(row.barsUsed, 0),
                      tone: "text-fg-2",
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="flex min-w-0 flex-col gap-0.5 rounded-control border border-line bg-ink-900/70 px-2.5 py-1.5"
                    >
                      <span className="truncate text-label text-fg-3">{item.label}</span>
                      <span
                        className={cn(
                          "mono tnum truncate text-body font-bold leading-tight",
                          item.tone,
                        )}
                      >
                        {item.value}
                      </span>
                      {item.sub ? (
                        <span className="truncate text-label text-fg-3">{item.sub}</span>
                      ) : null}
                    </div>
                  ))}
                </div>

                <EquityCurveChart points={row.equityCurve} />

                <div className="mt-3 rounded-key border border-line bg-ink-900/50 px-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-label font-bold text-fg-2">月度報酬</h4>
                    <span className="mono text-label text-fg-3">
                      {row.monthlyReturns.length > 0
                        ? "最近 " + Math.min(24, row.monthlyReturns.length) + " 個月 · 台北時間月結"
                        : "台北時間月結"}
                    </span>
                  </div>
                  <MonthlyHeatmap rows={row.monthlyReturns} />
                </div>

                {row.benchmarkReturn !== null || row.beta !== null ? (
                  <p className="mono tnum mt-2 text-label text-fg-3">
                    基準買進持有最大回撤 {pct(row.benchmarkMaxDrawdown)} · Beta{" "}
                    {row.beta === null ? MISSING : num(row.beta, 2)}
                    {row.tradeCount !== null && row.tradeCount > 0
                      ? " · 最佳交易 " +
                        pct(row.bestTrade) +
                        " · 最差交易 " +
                        pct(row.worstTrade) +
                        " · 最大連勝 " +
                        (row.maxConsecutiveWins === null
                          ? MISSING
                          : num(row.maxConsecutiveWins, 0)) +
                        " · 最大連敗 " +
                        (row.maxConsecutiveLosses === null
                          ? MISSING
                          : num(row.maxConsecutiveLosses, 0))
                      : ""}
                  </p>
                ) : null}

                <p className="mono tnum mt-2 text-label text-fg-3">
                  資料期間{" "}
                  {formatDateTime(row.dataFrom) === "—" || formatDateTime(row.dataTo) === "—"
                    ? MISSING
                    : formatDateTime(row.dataFrom) + " ～ " + formatDateTime(row.dataTo)}
                  {" · 計算時間 "}
                  {formatDateTime(row.computedAt) === "—"
                    ? MISSING
                    : formatDateTime(row.computedAt)}
                </p>

                {row.note ? (
                  <p className="mt-2 text-label leading-relaxed text-fg-3">備註：{row.note}</p>
                ) : null}
                {row.reason ? (
                  <p className="mt-1 text-label leading-relaxed text-fg-2">{row.reason}</p>
                ) : null}
                {row.method ? (
                  <p className="mt-1 text-label leading-relaxed text-fg-3">
                    計算方法：{row.method}
                  </p>
                ) : null}
                {row.hasOpenPosition ? (
                  <p className="mt-2 text-label text-fg-3">
                    資料期間結束時仍有未平倉部位（未平倉不計入勝率，總報酬含未實現損益）。
                  </p>
                ) : null}
              </section>

              {/* 交易明細 */}
              <section className="mt-3 rounded-key border border-line px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-label font-bold text-fg-2">交易明細</h3>
                  <p className="mono text-label text-fg-3">
                    {trades.length === 0
                      ? MISSING
                      : truncated
                        ? "僅顯示最近 " + trades.length + " 筆（共 " + num(row?.tradeCount ?? 0, 0) + " 筆）"
                        : "共 " + trades.length + " 筆"}
                  </p>
                </div>

                {trades.length === 0 ? (
                  <p className="mt-2 text-label text-fg-3">{MISSING}</p>
                ) : (
                  <div className="scroll-area scroll-compact mt-2 max-h-[320px] overflow-auto" data-scroll-area="backtest-trades">
                    <table className="w-full border-collapse text-label">
                      <thead className="sticky top-0 bg-ink-900">
                        <tr className="border-b border-line text-left text-label text-fg-3">
                          <th className="py-1 pr-3 text-left font-medium">進場時間</th>
                          <th className="py-1 px-3 text-right font-medium">進場價</th>
                          <th className="py-1 px-3 text-left font-medium">出場時間</th>
                          <th className="py-1 px-3 text-right font-medium">出場價</th>
                          <th className="py-1 px-3 text-right font-medium">報酬</th>
                          <th className="py-1 pl-3 text-right font-medium">持有根數</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trades.map((trade, index) => (
                          <tr key={index} className="border-b border-line last:border-b-0">
                            <td className="mono tnum whitespace-nowrap py-1 pr-3 text-left text-fg-2">
                              {formatDateTime(trade.entryTs) === "—"
                                ? MISSING
                                : formatDateTime(trade.entryTs)}
                            </td>
                            <td className="mono tnum whitespace-nowrap py-1 px-3 text-right text-fg-2">
                              {trade.entryPrice === null ? MISSING : num(trade.entryPrice, 2)}
                            </td>
                            <td className="mono tnum whitespace-nowrap py-1 px-3 text-left text-fg-2">
                              {formatDateTime(trade.exitTs) === "—"
                                ? MISSING
                                : formatDateTime(trade.exitTs)}
                            </td>
                            <td className="mono tnum whitespace-nowrap py-1 px-3 text-right text-fg-2">
                              {trade.exitPrice === null ? MISSING : num(trade.exitPrice, 2)}
                            </td>
                            <td className={"mono tnum whitespace-nowrap py-1 px-3 text-right " + pctTone(trade.returnPct)}>
                              {pct(trade.returnPct)}
                            </td>
                            <td className="mono tnum whitespace-nowrap py-1 pl-3 text-right text-fg-2">
                              {trade.barsHeld === null ? MISSING : num(trade.barsHeld, 0)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}

          {/* 參數測試 */}
          <section className="mt-3 rounded-key border border-line px-3 py-3">
            <h3 className="text-label font-bold text-fg-2">參數測試</h3>

            <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor="pt-param">
                  要測的參數
                </label>
                <select
                  id="pt-param"
                  className={CONTROL}
                  value={testParam}
                  onChange={(event) => setTestParam(event.target.value)}
                  disabled={paramKeys.length === 0}
                >
                  <option value="">{paramKeys.length === 0 ? MISSING : "請選擇"}</option>
                  {paramKeys.map((key) => (
                    <option key={key} value={key}>
                      {key}
                      {PARAM_LABEL[key] ? " · " + PARAM_LABEL[key] : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label className={LABEL} htmlFor="pt-values">
                  測試值（逗號分隔）
                </label>
                <input
                  id="pt-values"
                  type="text"
                  placeholder="5,10,20,30"
                  value={testValues}
                  onChange={(event) => setTestValues(event.target.value)}
                  className={CONTROL + " mono"}
                />
              </div>

              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => void runParamTest()}
                  disabled={paramRunning || !testParam || !strategyId}
                  className="t-fast rounded-key border border-line-strong px-3 py-1.5 text-label text-fg-2 hover:border-accent/60 hover:text-accent disabled:opacity-40"
                >
                  {paramRunning ? "計算中…" : "執行參數測試"}
                </button>
              </div>
            </div>

            {paramError ? (
              <p className="mt-2 text-label text-fg-3">{paramError}</p>
            ) : !paramRows ? (
              <p className="mt-2 text-label text-fg-3">
                {paramRunning ? "計算中…" : "尚未執行參數測試"}
              </p>
            ) : paramRows.length === 0 ? (
              <p className="mt-2 text-label text-fg-3">{MISSING}</p>
            ) : (
              <>
                <p className="mono mt-2 text-label text-fg-3">
                  同一組基準參數下比較 {testParam} 的不同取值（數字皆由實際 {intervalSel} K 線算出）。琥珀色列＝這組的最佳值，並以左側色條標示。
                </p>
                <div className="scroll-area scroll-compact mt-2 max-h-[320px] overflow-auto" data-scroll-area="backtest-params">
                  <table className="w-full border-collapse text-label">
                    <thead className="sticky top-0 bg-ink-900">
                      <tr className="border-b border-line text-left text-label text-fg-3">
                        <th className="py-1 pr-3 text-right font-medium">{testParam}</th>
                        <th className="py-1 px-3 text-left font-medium">全部參數</th>
                        <th className="py-1 px-3 text-right font-medium">總報酬</th>
                        <th className="py-1 px-3 text-right font-medium">年化</th>
                        <th className="py-1 px-3 text-right font-medium">夏普</th>
                        <th className="py-1 px-3 text-right font-medium">最大回撤</th>
                        <th className="py-1 px-3 text-right font-medium">勝率</th>
                        <th className="py-1 pl-3 text-right font-medium">交易筆數</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paramRows.map((item, index) => {
                        const isBest = index === bestRowIndex;
                        const paramText = Object.entries(item.params)
                          .map(([key, value]) => key + "=" + value)
                          .join(" ");
                        return (
                          <tr
                            key={index}
                            className={
                              "border-b border-line last:border-b-0" +
                              (isBest ? " border-l-2 border-l-accent bg-accent-soft" : " border-l-2 border-l-transparent")
                            }
                          >
                            <td className="mono tnum whitespace-nowrap py-1 pr-3 text-right text-fg">
                              {item.params[testParam] !== undefined
                                ? num(
                                    item.params[testParam],
                                    Number.isInteger(item.params[testParam])
                                      ? 0
                                      : digitsOf(item.params[testParam]),
                                  )
                                : MISSING}
                            </td>
                            <td className="mono whitespace-nowrap py-1 px-3 text-left text-label text-fg-3">
                              {paramText || MISSING}
                            </td>
                            <td className={"mono tnum whitespace-nowrap py-1 px-3 text-right " + pctTone(item.totalReturn)}>
                              {pct(item.totalReturn)}
                            </td>
                            <td className={"mono tnum whitespace-nowrap py-1 px-3 text-right " + pctTone(item.cagr)}>
                              {pct(item.cagr)}
                            </td>
                            <td className="mono tnum whitespace-nowrap py-1 px-3 text-right text-fg-2">
                              {item.sharpe === null ? MISSING : num(item.sharpe, 2)}
                            </td>
                            <td className={"mono tnum whitespace-nowrap py-1 px-3 text-right " + pctTone(item.maxDrawdown)}>
                              {pct(item.maxDrawdown)}
                            </td>
                            <td className="mono tnum whitespace-nowrap py-1 px-3 text-right text-fg-2">
                              {item.winRate === null ? MISSING : pct(item.winRate)}
                            </td>
                            <td className="mono tnum whitespace-nowrap py-1 pl-3 text-right text-fg-2">
                              {item.tradeCount === null
                                ? MISSING
                                : num(item.tradeCount, 0) + " 筆"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {paramRows.some((item) => item.reason) ? (
                  <ul className="mt-2 space-y-1">
                    {paramRows
                      .filter((item) => item.reason)
                      .map((item, index) => (
                        <li key={index} className="text-label text-fg-3">
                          {Object.entries(item.params)
                            .map(([key, value]) => key + "=" + value)
                            .join(" ")}
                          ：{item.reason}
                        </li>
                      ))}
                  </ul>
                ) : null}
              </>
            )}
          </section>
        </CardContent>
      ) : null}
    </Card>
  );
}
