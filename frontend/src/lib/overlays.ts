/**
 * 後端回傳的正規化層。
 *
 * 前端依 2026-12-13 規格檔的 schema 解讀資料；為了 tolerate 後端欄位命名的小差異，
 * 這裡只做「別名對應」，不做任何預設值、不補任何示範數字：
 * 抓不到的欄位一律回 null，UI 顯示「尚未提供」。
 */

/** 語意色沿用既有版面：紅＝漲／多方，綠＝跌／空方；琥珀＝目前值強調 */
export const COLOR_UP = "#e5484d";
export const COLOR_DOWN = "#4cc38a";
export const COLOR_ACCENT = "#d9a441";
/** 中性階（歷史水平線、回歸通道） */
export const COLOR_NEUTRAL = "#8a93a5";
export const COLOR_NEUTRAL_DIM = "#5f6879";

export type Rec = Record<string, unknown>;

export function asRecord(value: unknown): Rec | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Rec)
    : null;
}

function pickString(rec: Rec, keys: string[]): string | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return null;
}

function pickNumber(rec: Rec, keys: string[]): number | null {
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

/** 取第一個「有值」的原始欄位（可能是數字或 ISO 字串） */
function pickRaw(rec: Rec, keys: string[]): unknown {
  for (const key of keys) {
    const value = rec[key];
    if (value === null || value === undefined || value === "") continue;
    if (typeof value === "number" || typeof value === "string") return value;
  }
  return null;
}

/** 取文字欄位；若後端給的是字串陣列（例如多條風險），以「；」串接成一段文字 */
function pickText(rec: Rec, keys: string[]): string | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (Array.isArray(value)) {
      const parts = value
        .map((item) =>
          typeof item === "string"
            ? item.trim()
            : pickString(asRecord(item) ?? {}, ["text", "note", "label", "description"]),
        )
        .filter((item): item is string => Boolean(item));
      if (parts.length > 0) return parts.join("；");
    }
  }
  return null;
}

/** 布林欄位：後端可能回 true/false、1/0 或字串。 */
function pickBoolean(rec: Rec, keys: string[]): boolean {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "boolean") return value;
    if (value === 1 || value === "1" || value === "true") return true;
    if (value === 0 || value === "0" || value === "false") return false;
  }
  return false;
}

/** 是否能畫在單一標的的 K 線圖上；缺漏時沿用 signal_available。 */
function pickChartOverlay(rec: Rec): boolean {
  for (const key of ["chart_overlay", "chartOverlay"]) {
    const value = rec[key];
    if (typeof value === "boolean") return value;
    if (value === 0 || value === "0" || value === "false") return false;
    if (value === 1 || value === "1" || value === "true") return true;
  }
  return pickSignalAvailable(rec);
}

/** 後端是否提供這個策略的訊號；欄位缺漏時視為可用（不要把策略藏起來）。 */
function pickSignalAvailable(rec: Rec): boolean {
  for (const key of ["signal_available", "signalAvailable"]) {
    const value = rec[key];
    if (typeof value === "boolean") return value;
    if (value === 1 || value === "1" || value === "true") return true;
    if (value === 0 || value === "0" || value === "false") return false;
  }
  return true;
}

/** 回測 payload 裡的「目前部位」。 */
function normalizeBacktestPosition(rec: Rec): import("../types").BacktestPosition | null {
  const pos = asRecord(rec.position);
  if (!pos) return null;
  return {
    open: pickBoolean(pos, ["open"]),
    entryPrice: pickNumber(pos, ["entry_price"]),
    entryTs: toMillis(pickRaw(pos, ["entry_ts"])),
    lastPrice: pickNumber(pos, ["last_price"]),
    unrealizedPct: pickRatio(pos, ["unrealized_pct"], ["unrealized_return_pct"]),
    entryBasis: pickString(pos, ["entry_basis"]),
    avgCost: pickNumber(pos, ["avg_cost"]),
    lastInvestmentPrice: pickNumber(pos, ["last_investment_price"]),
    installments: pickNumber(pos, ["installments"]),
  };
}

function pickArray(rec: Rec, keys: string[]): unknown[] {
  for (const key of keys) {
    const value = rec[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

/** 只收純數值參數（例如 weights 這種物件參數不在前端調參表裡）。 */
function pickNumericMap(rec: Rec, keys: string[]): Record<string, number> {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    const out: Record<string, number> = {};
    for (const [name, raw] of Object.entries(value as Rec)) {
      const parsed =
        typeof raw === "number"
          ? raw
          : typeof raw === "string" && raw.trim() !== ""
            ? Number(raw)
            : Number.NaN;
      if (Number.isFinite(parsed)) out[name] = parsed;
    }
    return out;
  }
  return {};
}

/** 時間戳正規化：秒 → 毫秒 */
export function toMillis(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value <= 0) return null;
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) return null;
    return parsed;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 策略
 * ------------------------------------------------------------------ */

const STRATEGY_NAME_KEYS = ["name", "name_zh", "title", "label"];
const STRATEGY_TYPE_KEYS = ["type", "category", "kind", "group"];
const STRATEGY_MARKET_KEYS = ["markets", "applicable_markets", "market", "supported_markets"];
const STRATEGY_PRINCIPLE_KEYS = ["principle", "core", "core_principle", "rationale", "summary", "description"];
const STRATEGY_ENTRY_KEYS = ["entry_rules", "entry_rule", "entry", "entries", "entry_condition"];
const STRATEGY_EXIT_KEYS = ["exit_rules", "exit_rule", "exit", "exits", "exit_condition"];
const STRATEGY_RISK_KEYS = ["risk", "risks", "risk_note", "risk_notes", "risks_note"];
const STRATEGY_NOT_APPLICABLE_KEYS = [
  "not_applicable",
  "not_applicable_cases",
  "inapplicable",
  "unsuitable",
  "limitations",
  "when_not_to_use",
];
const STRATEGY_SOURCE_KEYS = ["sources", "source", "references", "reference", "origin"];
const STRATEGY_PROS_KEYS = ["pros", "advantages", "strengths"];
const STRATEGY_CONS_KEYS = ["cons", "disadvantages", "weaknesses", "drawbacks"];

/** 取字串陣列（教學的優點／缺點）；不是陣列就回空陣列，不補任何示範內容。 */
function pickStringList(rec: Rec, keys: string[]): string[] {
  for (const key of keys) {
    const value = rec[key];
    if (Array.isArray(value)) {
      const parts = value
        .map((item) =>
          typeof item === "string"
            ? item.trim()
            : pickString(asRecord(item) ?? {}, ["text", "note", "label", "description"]),
        )
        .filter((item): item is string => Boolean(item));
      if (parts.length > 0) return parts;
    }
    if (typeof value === "string" && value.trim() !== "") {
      return value
        .split("；")
        .map((item) => item.trim())
        .filter((item) => item !== "");
    }
  }
  return [];
}

function normalizeSource(value: unknown): import("../types").StrategySource | null {
  if (typeof value === "string") {
    const label = value.trim();
    return label ? { label, author: null, year: null, url: null } : null;
  }
  const rec = asRecord(value);
  if (!rec) return null;
  const label = pickString(rec, ["title", "name", "label", "book", "paper", "work"]);
  if (!label) return null;
  return {
    label,
    author: pickString(rec, ["author", "authors", "writer"]),
    year: pickNumber(rec, ["year", "published", "published_year"]),
    url: pickString(rec, ["url", "link", "href"]),
  };
}

/** 出處可能是單一物件（單篇論文／書）或陣列；兩種都接受 */
function pickSourceList(rec: Rec): unknown[] {
  for (const key of STRATEGY_SOURCE_KEYS) {
    const value = rec[key];
    if (Array.isArray(value)) return value;
    if (value && typeof value === "object") return [value];
  }
  return [];
}

/**
 * 比率欄位一律轉成「百分比數值」：後端回傳小數（0.1721 = 17.21%）。
 * 若後端改以 _pct 欄位提供，已是百分比，就不再換算。
 */
function pickRatio(rec: Rec, fractionKeys: string[], pctKeys: string[]): number | null {
  const alreadyPct = pickNumber(rec, pctKeys);
  if (alreadyPct !== null) return alreadyPct;
  const fraction = pickNumber(rec, fractionKeys);
  return fraction === null ? null : fraction * 100;
}

function normalizeStrategy(value: unknown): import("../types").Strategy | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const id = pickString(rec, ["id", "strategy", "strategy_id", "key", "code"]);
  if (!id) return null;
  const markets = pickArray(rec, STRATEGY_MARKET_KEYS)
    .map((item) => (typeof item === "string" ? item.trim() : pickString(asRecord(item) ?? {}, ["name", "market", "label"])))
    .filter((item): item is string => Boolean(item));

  return {
    id,
    name: pickString(rec, STRATEGY_NAME_KEYS) ?? id,
    type: pickString(rec, STRATEGY_TYPE_KEYS),
    markets,
    scope: pickString(rec, ["scope", "strategy_scope"]),
    params: pickNumericMap(rec, ["params", "default_params", "defaults"]),
    principle: pickString(rec, STRATEGY_PRINCIPLE_KEYS),
    entryRules: pickString(rec, STRATEGY_ENTRY_KEYS),
    exitRules: pickString(rec, STRATEGY_EXIT_KEYS),
    risk: pickText(rec, STRATEGY_RISK_KEYS),
    notApplicable: pickText(rec, STRATEGY_NOT_APPLICABLE_KEYS),
    signalAvailable: pickSignalAvailable(rec),
    // 能不能畫在單一 K 線圖上：後端沒回 chart_overlay 時沿用 signalAvailable
    chartOverlay: pickChartOverlay(rec),
    signalUnavailableReason: pickString(rec, ["signal_unavailable_reason", "unavailable_reason"]),
    plain: pickString(rec, ["plain", "plain_language", "one_liner", "summary"]),
    pros: pickStringList(rec, STRATEGY_PROS_KEYS),
    cons: pickStringList(rec, STRATEGY_CONS_KEYS),
    difficulty: pickString(rec, ["difficulty", "level", "complexity"]),
    riskLevel: pickString(rec, ["risk_level", "risk_grade", "risk_rating"]),
    chartHint: pickString(rec, ["chart_hint", "how_to_read", "reading_guide"]),
    commonMistake: pickString(rec, ["common_mistake", "pitfall", "misuse"]),
    sources: pickSourceList(rec)
      .map(normalizeSource)
      .filter((item): item is import("../types").StrategySource => item !== null),
  };
}

export function normalizeStrategies(raw: unknown): import("../types").StrategiesPayload {
  const rec = asRecord(raw);
  const list = Array.isArray(raw) ? raw : pickArray(rec ?? {}, ["strategies", "items", "data", "list"]);
  const strategies = list
    .map(normalizeStrategy)
    .filter((item): item is import("../types").Strategy => item !== null);
  const categories = pickArray(rec ?? {}, ["categories", "strategy_categories"])
    .map((item) =>
      typeof item === "string"
        ? item.trim()
        : pickString(asRecord(item) ?? {}, ["category", "key", "id", "type", "label"]),
    )
    .filter((item): item is string => Boolean(item));
  return {
    strategies,
    categories: categories.length > 0 ? categories : undefined,
    updatedAt: rec ? toMillis(pickRaw(rec, ["updated_at", "computed_at", "generated_at"])) : null,
  };
}

/* ------------------------------------------------------------------ *
 * 訊號
 * ------------------------------------------------------------------ */

const SIGNAL_STRATEGY_KEYS = ["strategy", "strategy_id"];
const SIGNAL_STATE_KEYS = ["state", "signal", "action", "side", "status", "position"];
const SIGNAL_REASON_KEYS = ["reason", "explanation", "detail", "why"];
const SIGNAL_BASIS_KEYS = ["basis", "method", "rule", "rule_text"];
const SIGNAL_TS_KEYS = ["ts", "timestamp", "signal_ts", "time"];
const SIGNAL_DATA_TIME_KEYS = ["data_ts", "data_time", "as_of", "bar_ts", "last_bar_ts"];

function normalizeSignal(value: unknown): import("../types").StrategySignal | null {
  const rec = asRecord(value);
  if (!rec) return null;
  return {
    strategy: pickString(rec, SIGNAL_STRATEGY_KEYS),
    state: pickString(rec, SIGNAL_STATE_KEYS),
    reason: pickString(rec, SIGNAL_REASON_KEYS),
    basis: pickString(rec, SIGNAL_BASIS_KEYS),
    ts: toMillis(pickRaw(rec, SIGNAL_TS_KEYS)),
    dataTime: toMillis(pickRaw(rec, SIGNAL_DATA_TIME_KEYS)),
  };
}

export function normalizeSignals(raw: unknown): import("../types").SignalsPayload {
  if (Array.isArray(raw)) {
    return {
      signals: raw
        .map(normalizeSignal)
        .filter((item): item is import("../types").StrategySignal => item !== null),
      updatedAt: null,
    };
  }
  const rec = asRecord(raw);
  if (!rec) return { signals: [], updatedAt: null };
  const nested = pickArray(rec, ["signals", "items", "data", "list"]);
  const source = nested.length > 0 ? nested : rec.strategy || rec.strategy_id ? [rec] : [];
  return {
    signals: source
      .map(normalizeSignal)
      .filter((item): item is import("../types").StrategySignal => item !== null),
    updatedAt: toMillis(pickRaw(rec, ["updated_at", "computed_at", "generated_at"])),
  };
}

/* ------------------------------------------------------------------ *
 * 圖表疊加
 * ------------------------------------------------------------------ */

const STRATEGY_TAG_KEYS = ["strategy", "strategy_id", "from_strategy", "source_strategy"];

function pickStrategyTag(rec: Rec): string | null {
  return pickString(rec, STRATEGY_TAG_KEYS);
}

export function normalizeOverlays(raw: unknown): import("../types").OverlaysPayload {
  const rec = asRecord(raw) ?? {};
  const levels = pickArray(rec, ["levels", "prices", "price_levels"]).map((item) => {
    const row = asRecord(item) ?? {};
    return {
      id: pickString(row, ["id"]) ?? "level-" + String(pickNumber(row, ["value"]) ?? ""),
      kind: pickString(row, ["kind", "type", "role"]),
      label: pickString(row, ["label", "name", "title"]),
      value: pickNumber(row, ["value", "price", "level"]),
      sourceTs: toMillis(pickRaw(row, ["source_ts", "ts", "timestamp"])),
      reason: pickString(row, ["reason", "explanation"]),
      method: pickString(row, ["method", "basis", "formula"]),
      strategyId: pickStrategyTag(row),
    };
  });

  const trendlines = pickArray(rec, ["trendlines", "channels", "lines"]).map((item) => {
    const row = asRecord(item) ?? {};
    return {
      id: pickString(row, ["id"]) ?? "trend-" + String(pickNumber(row, ["upper"]) ?? ""),
      label: pickString(row, ["label", "name", "title"]),
      upper: pickNumber(row, ["upper", "upper_value", "high"]),
      lower: pickNumber(row, ["lower", "lower_value", "low"]),
      slopePerBar: pickNumber(row, ["slope_per_bar", "slope"]),
      startTs: toMillis(pickRaw(row, ["start_ts", "from_ts"])),
      endTs: toMillis(pickRaw(row, ["end_ts", "to_ts"])),
      reason: pickString(row, ["reason", "explanation"]),
      method: pickString(row, ["method", "basis", "formula"]),
      strategyId: pickStrategyTag(row),
    };
  });

  const events = pickArray(rec, ["events", "crosses"]).map((item) => {
    const row = asRecord(item) ?? {};
    const basis = asRecord(row.basis);
    return {
      id: pickString(row, ["id"]) ?? "event-" + String(toMillis(pickNumber(row, ["ts"])) ?? ""),
      type: pickString(row, ["type", "kind"]),
      ts: toMillis(pickRaw(row, ["ts", "timestamp", "time"])),
      price: pickNumber(row, ["price", "value", "close"]),
      label: pickString(row, ["label", "name", "title"]),
      reason: pickString(row, ["reason", "explanation"]),
      basis: basis,
      strategyId: pickStrategyTag(row),
    };
  });

  const positions = pickArray(rec, ["positions"]).map((item) => {
    const row = asRecord(item) ?? {};
    const strategy = pickString(row, ["strategy", "strategy_id"]);
    return {
      strategy,
      state: pickString(row, ["state", "status", "position"]),
      entryTs: toMillis(pickRaw(row, ["entry_ts", "ts", "timestamp"])),
      entryPrice: pickNumber(row, ["entry_price", "entry", "price"]),
      stopLoss: pickNumber(row, ["stop_loss", "stop", "stop_price"]),
      takeProfit: pickNumber(row, ["take_profit", "target", "take_profit_price"]),
      atr: pickNumber(row, ["atr", "atr_value"]),
      reason: pickString(row, ["reason", "explanation"]),
      strategyId: strategy ?? pickStrategyTag(row),
    };
  });

  const markers = pickArray(rec, ["markers", "trades"]).map((item) => {
    const row = asRecord(item) ?? {};
    return {
      ts: toMillis(pickRaw(row, ["ts", "timestamp", "time"])),
      side: pickString(row, ["side", "kind", "type", "direction"]),
      price: pickNumber(row, ["price", "value", "close"]),
      label: pickString(row, ["label", "name", "title"]),
      reason: pickString(row, ["reason", "explanation"]),
      strategyId: pickStrategyTag(row),
    };
  });

  return {
    symbol: pickString(rec, ["symbol"]),
    market: pickString(rec, ["market"]),
    interval: pickString(rec, ["interval"]),
    barsUsed: pickNumber(rec, ["bars_used", "bars", "count"]),
    dataFrom: toMillis(pickRaw(rec, ["data_from", "from_ts", "start_ts"])),
    dataTo: toMillis(pickRaw(rec, ["data_to", "to_ts", "end_ts"])),
    computedAt: toMillis(pickRaw(rec, ["computed_at", "calculated_at", "generated_at"])),
    levels,
    trendlines,
    events,
    positions,
    markers,
  };
}

/* ------------------------------------------------------------------ *
 * 回測統計
 * ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ *
 * 策略教學
 * ------------------------------------------------------------------ */

function normalizeTutorialBullet(value: unknown): import("../types").TutorialBullet | null {
  const rec = asRecord(value);
  if (!rec) {
    return typeof value === "string" && value.trim() !== ""
      ? { label: "", text: value.trim() }
      : null;
  }
  const text = pickString(rec, ["text", "note", "description", "value"]);
  if (!text) return null;
  return { label: pickString(rec, ["label", "title", "name"]) ?? "", text };
}

function normalizeTutorialStep(value: unknown): import("../types").TutorialStep | null {
  const rec = asRecord(value);
  if (!rec) return null;
  const focusRec = asRecord(rec.focus);
  return {
    key: pickString(rec, ["key", "id", "step"]) ?? "",
    title: pickString(rec, ["title", "name", "heading"]) ?? "",
    body: pickText(rec, ["body", "content", "text", "description"]),
    bullets: pickArray(rec, ["bullets", "items", "points"])
      .map(normalizeTutorialBullet)
      .filter((item): item is import("../types").TutorialBullet => item !== null),
    focus: focusRec
      ? {
          strategyId: pickString(focusRec, ["strategy_id", "strategy", "strategyId"]),
          annotationId: pickString(focusRec, ["annotation_id", "annotation", "annotationId"]),
        }
      : null,
    source: pickString(rec, ["source", "origin", "provenance"]),
  };
}

export function normalizeTutorial(raw: unknown): import("../types").StrategyTutorial {
  const rec = asRecord(raw) ?? {};
  return {
    symbol: pickString(rec, ["symbol"]),
    market: pickString(rec, ["market"]),
    interval: pickString(rec, ["interval"]),
    strategy: pickString(rec, ["strategy", "strategy_id", "id"]),
    name: pickString(rec, ["name", "title"]),
    difficulty: pickString(rec, ["difficulty", "level"]),
    riskLevel: pickString(rec, ["risk_level", "risk_grade"]),
    steps: pickArray(rec, ["steps", "items", "sections"])
      .map(normalizeTutorialStep)
      .filter((item): item is import("../types").TutorialStep => item !== null),
    barsUsed: pickNumber(rec, ["bars_used", "bars", "count"]),
    dataFrom: toMillis(pickRaw(rec, ["data_from", "from_ts", "start_ts"])),
    dataTo: toMillis(pickRaw(rec, ["data_to", "to_ts", "end_ts"])),
    computedAt: toMillis(pickRaw(rec, ["computed_at", "calculated_at", "generated_at"])),
    disclaimer: pickString(rec, ["disclaimer"]),
  };
}

function pickNullableBoolean(rec: Rec, keys: string[]): boolean | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "boolean") return value;
    if (value === 1 || value === "1" || value === "true") return true;
    if (value === 0 || value === "0" || value === "false") return false;
  }
  return null;
}

function pickList(rec: Rec, keys: string[]): unknown[] {
  for (const key of keys) {
    const value = rec[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

export function normalizeBacktest(raw: unknown): import("../types").BacktestPayload {
  const rec = asRecord(raw) ?? {};
  const statsRec = asRecord(rec.stats) ?? asRecord(rec.metrics) ?? asRecord(rec.performance) ?? rec;
  const monthlyReturns = pickList(rec, ["monthly_returns", "monthlyReturns"])
    .map((item): import("../types").BacktestMonthlyReturn | null => {
      const row = asRecord(item);
      if (!row) return null;
      const month = pickString(row, ["month", "period"]);
      if (!month) return null;
      const pctValue = pickNumber(row, ["return_pct", "returnPct"]);
      const fraction = pickNumber(row, ["return"]);
      const returnPct = pctValue ?? (fraction === null ? null : fraction * 100);
      return returnPct === null ? null : { month, returnPct };
    })
    .filter((item): item is import("../types").BacktestMonthlyReturn => item !== null);
  const equityCurve = pickList(rec, ["equity_curve", "equityCurve"])
    .map((item): import("../types").BacktestCurvePoint | null => {
      const point = asRecord(item);
      if (!point) return null;
      const ts = toMillis(pickRaw(point, ["ts", "time", "timestamp"]));
      const equity = pickNumber(point, ["equity", "value"]);
      if (ts === null || equity === null) return null;
      return {
        ts,
        equity,
        benchmark: pickNumber(point, ["benchmark", "bench"]),
        drawdown: pickNumber(point, ["drawdown"]),
      };
    })
    .filter((item): item is import("../types").BacktestCurvePoint => item !== null);
  const trades = pickList(rec, ["trades"])
    .map((item): import("../types").BacktestTrade | null => {
      const trade = asRecord(item);
      if (!trade) return null;
      const entryTs = toMillis(pickRaw(trade, ["entry_ts", "entryTs"]));
      const exitTs = toMillis(pickRaw(trade, ["exit_ts", "exitTs"]));
      const entryPrice = pickNumber(trade, ["entry_price", "entryPrice"]);
      const exitPrice = pickNumber(trade, ["exit_price", "exitPrice"]);
      const returnPct = pickNumber(trade, ["return_pct", "returnPct"]);
      const barsHeld = pickNumber(trade, ["bars_held", "barsHeld"]);
      if (
        entryTs === null ||
        exitTs === null ||
        entryPrice === null ||
        exitPrice === null ||
        returnPct === null
      ) {
        return null;
      }
      return {
        entry_ts: entryTs,
        entry_price: entryPrice,
        exit_ts: exitTs,
        exit_price: exitPrice,
        return_pct: returnPct,
        bars_held: barsHeld ?? 0,
      };
    })
    .filter((item): item is import("../types").BacktestTrade => item !== null);
  return {
    symbol: pickString(rec, ["symbol"]),
    strategy: pickString(rec, ["strategy", "strategy_id"]),
    interval: pickString(rec, ["interval"]),
    bars: pickNumber(rec, ["bars", "bars_used", "count"]),
    dataFrom: toMillis(pickRaw(rec, ["data_from", "from_ts", "start_ts", "period_start"])),
    dataTo: toMillis(pickRaw(rec, ["data_to", "to_ts", "end_ts", "period_end"])),
    computedAt: toMillis(pickRaw(rec, ["computed_at", "calculated_at", "generated_at"])),
    stats: {
      totalReturn: pickRatio(statsRec, ["total_return", "cumulative_return", "return"], ["return_pct", "total_return_pct"]),
      cagr: pickRatio(statsRec, ["cagr"], ["cagr_pct"]),
      sharpe: pickNumber(statsRec, ["sharpe", "sharpe_ratio"]),
      sortino: pickNumber(statsRec, ["sortino"]),
      volatility: pickRatio(statsRec, ["volatility"], ["volatility_pct"]),
      calmar: pickNumber(statsRec, ["calmar"]),
      maxDrawdown: pickRatio(statsRec, ["max_drawdown", "max_dd", "drawdown"], ["max_drawdown_pct"]),
      maxDrawdownDurationBars: pickNumber(statsRec, ["max_drawdown_duration_bars", "maxDrawdownDurationBars"]),
      maxDrawdownRecovered: pickNullableBoolean(statsRec, ["max_drawdown_recovered", "maxDrawdownRecovered"]),
      benchmarkReturn: pickRatio(statsRec, ["benchmark_return", "benchmarkReturn"], ["benchmark_return_pct"]),
      benchmarkMaxDrawdown: pickRatio(statsRec, ["benchmark_max_drawdown", "benchmarkMaxDrawdown"], ["benchmark_max_drawdown_pct"]),
      excessReturn: pickRatio(statsRec, ["excess_return", "excessReturn"], ["excess_return_pct"]),
      beta: pickNumber(statsRec, ["beta"]),
      winRate: pickRatio(statsRec, ["win_rate", "winning_rate"], ["win_rate_pct"]),
      trades: pickNumber(statsRec, ["trades", "trade_count", "n_trades", "num_trades"]),
      avgTradeReturn: pickRatio(statsRec, ["avg_trade_return", "avgTradeReturn"], ["avg_trade_return_pct"]),
      realizedReturn: pickRatio(statsRec, ["realized_return"], ["realized_return_pct"]),
      unrealizedReturn: pickRatio(statsRec, ["unrealized_return"], ["unrealized_return_pct"]),
      profitFactor: pickNumber(statsRec, ["profit_factor", "profitFactor"]),
      payoffRatio: pickNumber(statsRec, ["payoff_ratio", "payoffRatio"]),
      avgWin: pickRatio(statsRec, ["avg_win", "avgWin"], ["avg_win_pct", "avg_win_return_pct"]),
      avgLoss: pickRatio(statsRec, ["avg_loss", "avgLoss"], ["avg_loss_pct", "avg_loss_return_pct"]),
      bestTrade: pickRatio(statsRec, ["best_trade", "bestTrade"], ["best_trade_pct", "best_trade_return_pct"]),
      worstTrade: pickRatio(statsRec, ["worst_trade", "worstTrade"], ["worst_trade_pct", "worst_trade_return_pct"]),
      maxConsecutiveWins: pickNumber(statsRec, ["max_consecutive_wins", "maxConsecutiveWins"]),
      maxConsecutiveLosses: pickNumber(statsRec, ["max_consecutive_losses", "maxConsecutiveLosses"]),
      var95: pickRatio(statsRec, ["var_95", "var95"], ["var_95_pct", "var95_pct"]),
      cvar95: pickRatio(statsRec, ["cvar_95", "cvar95"], ["cvar_95_pct", "cvar95_pct"]),
    },
    monthlyReturns,
    equityCurve,
    trades,
    hasOpenPosition: pickBoolean(rec, ["has_open_position"]),
    position: normalizeBacktestPosition(rec),
    method: pickString(rec, ["method", "formula", "note", "notes", "basis"]),
    status: pickString(rec, ["status"]),
    reason: pickString(rec, ["reason", "message", "detail"]),
  };
}
