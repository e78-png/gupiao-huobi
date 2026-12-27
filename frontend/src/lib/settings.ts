import { api } from "./api";

/**
 * 使用者設定（2026-12-13 規格）
 *
 * 目標：使用者在介面上看得到的每一個選項都能調，而且會被記住。
 * 儲存位置：本機 localStorage（STORAGE_KEY），可選擇同步到後端 /api/settings。
 *
 * 設計原則：
 * - 讀寫一律經過 mergeSettings / normalizeSettings，任何壞掉的 JSON 或
 *   過期的欄位都退回預設值，不讓整個 app 壞掉。
 * - 匯出檔是「版本＋匯出時間＋設定本體」，匯入時重新合併回預設值。
 */

export type ChartType = "candle" | "line";
export type Density = "compact" | "comfortable";
export type ThemeName = "dark" | "contrast" | "light";
export type WatchGroup = { id: string; name: string; symbols: string[] };

export type AppSettings = {
  version: number;
  watchlist: {
    /** 自選清單分組 */
    groups: WatchGroup[];
    /** 目前使用的分組 id */
    activeGroup: string;
    /** 自選清單排序（symbol 陣列） */
    order: string[];
  };
  chart: {
    type: ChartType;
    grid: boolean;
    crosshairLegend: boolean;
    volume: boolean;
    /** 每個市場的週期預設 */
    intervals: Record<string, string>;
  };
  indicators: {
    /** 例如 [20] */
    maPeriods: number[];
    /** 例如 ["ma","rsi"] */
    enabled: string[];
    rsiPeriod: number;
    rsiOversold: number;
    rsiOverbought: number;
    bollPeriod: number;
    bollDev: number;
  };
  strategies: {
    /** 已套用的策略 id */
    active: string[];
    /** 策略 id → 參數覆寫 */
    params: Record<string, Record<string, number>>;
  };
  data: {
    autoRefresh: boolean;
    refreshSeconds: number;
    /** 啟用的資料來源 id */
    sources: string[];
  };
  defaults: {
    /** twse / us / crypto / gold */
    market: string;
    symbol: string;
    tab: string;
  };
  layout: {
    density: Density;
    theme: ThemeName;
    /** 各面板收合狀態 */
    panels: Record<string, boolean>;
  };
};

/** localStorage key（含版本，避免舊格式污染） */
export const STORAGE_KEY = "gupiao-huobi:settings:v1";

/** 設定格式版本；升版時用 mergeSettings 把新欄位補進舊設定 */
export const SETTINGS_VERSION = 1;

export const DEFAULT_SETTINGS: AppSettings = {
  version: SETTINGS_VERSION,
  watchlist: {
    groups: [
      { id: "default", name: "預設清單", symbols: [] },
      { id: "watch", name: "我的最愛", symbols: [] },
    ],
    activeGroup: "default",
    order: [],
  },
  chart: {
    type: "candle",
    grid: true,
    crosshairLegend: true,
    volume: false,
    intervals: { twse: "1d", us: "1d", crypto: "1d", gold: "1d" },
  },
  indicators: {
    maPeriods: [],
    enabled: [],
    rsiPeriod: 14,
    rsiOversold: 30,
    rsiOverbought: 70,
    bollPeriod: 20,
    bollDev: 2,
  },
  strategies: {
    active: [],
    params: {},
  },
  data: {
    autoRefresh: true,
    refreshSeconds: 15,
    sources: ["twse", "us", "crypto", "gold", "news", "sentiment", "events", "macro"],
  },
  defaults: {
    market: "twse",
    symbol: "",
    tab: "quote",
  },
  layout: {
    density: "comfortable",
    theme: "dark",
    panels: {
      watchlist: true,
      quote: true,
      chart: true,
      analysis: true,
      news: true,
      detail: true,
      fundamentals: true,
      /* left＝左側標的清單整欄；right＝右側分析／新聞整欄。
         收合後圖表會佔滿可用寬度與高度。 */
      left: true,
      right: true,
    },
  },
};

/**
 * 各策略的預設參數（對應後端 app/strategies.py 的 params）。
 * 只放純數值參數；像 rebalance_allocation 的 weights 是物件，不在這裡調。
 * 沒有列在這裡的策略 → 介面顯示「此策略沒有可調參數」。
 */
export const STRATEGY_PARAM_DEFAULTS: Record<string, Record<string, number>> = {
  sma_cross: { fast: 20, slow: 60 },
  donchian_breakout: { window: 20 },
  bollinger_reversion: { window: 20, dev: 2 },
  rsi_reversion: { window: 14, oversold: 30, overbought: 70 },
  momentum_12_1: { lookback: 60, skip: 5 },
  volatility_target: { window: 20, target_vol: 0.15, extreme_mult: 2 },
  dca: { interval: 20, amount: 10000 },
  grid_trading: { levels: 5, step_atr: 1 },
  rebalance_allocation: { drift: 0.05, interval: 20 },
  value_dividend: { pe_percentile: 0.5, dividend_yield: 0.04 },
};

/* ------------------------------------------------------------------ *
 * 型別檢查與正規化
 * ------------------------------------------------------------------ */

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pickString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function pickNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function pickStringArray(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  return value.filter((item): item is string => typeof item === "string");
}

function pickNumberArray(value: unknown, fallback: number[]): number[] {
  if (!Array.isArray(value)) return fallback;
  return value.filter(
    (item): item is number => typeof item === "number" && Number.isFinite(item),
  );
}

function pickStringMap(
  value: unknown,
  fallback: Record<string, string>,
): Record<string, string> {
  if (!isPlainObject(value)) return { ...fallback };
  const out: Record<string, string> = { ...fallback };
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

function pickBooleanMap(
  value: unknown,
  fallback: Record<string, boolean>,
): Record<string, boolean> {
  if (!isPlainObject(value)) return { ...fallback };
  const out: Record<string, boolean> = { ...fallback };
  for (const key of Object.keys(value)) {
    const item = value[key];
    if (typeof item === "boolean") out[key] = item;
  }
  return out;
}

/** 策略參數覆寫：策略 id → 參數名 → 數值 */
function pickStrategyParams(
  value: unknown,
): Record<string, Record<string, number>> {
  if (!isPlainObject(value)) return {};
  const out: Record<string, Record<string, number>> = {};
  for (const id of Object.keys(value)) {
    const raw = value[id];
    if (!isPlainObject(raw)) continue;
    const params: Record<string, number> = {};
    for (const key of Object.keys(raw)) {
      const item = raw[key];
      if (typeof item === "number" && Number.isFinite(item)) params[key] = item;
    }
    out[id] = params;
  }
  return out;
}

function pickGroups(value: unknown, fallback: WatchGroup[]): WatchGroup[] {
  if (!Array.isArray(value)) return fallback.map((group) => ({ ...group, symbols: [...group.symbols] }));
  const out: WatchGroup[] = [];
  for (const raw of value) {
    if (!isPlainObject(raw)) continue;
    const id = typeof raw.id === "string" && raw.id ? raw.id : null;
    if (!id) continue;
    out.push({
      id,
      name: typeof raw.name === "string" && raw.name ? raw.name : id,
      symbols: pickStringArray(raw.symbols, []),
    });
  }
  return out.length > 0 ? out : fallback.map((group) => ({ ...group, symbols: [...group.symbols] }));
}

/**
 * 把任意輸入正規化成 AppSettings：型別不符就退回預設值。
 * 所有讀取路徑（localStorage、匯入檔、後端同步）都走這裡。
 */
export function normalizeSettings(value: unknown): AppSettings {
  const raw: Record<string, unknown> = isPlainObject(value) ? value : {};
  const watchlist: Record<string, unknown> = isPlainObject(raw.watchlist)
    ? raw.watchlist
    : {};
  const chart: Record<string, unknown> = isPlainObject(raw.chart) ? raw.chart : {};
  const indicators: Record<string, unknown> = isPlainObject(raw.indicators)
    ? raw.indicators
    : {};
  const strategies: Record<string, unknown> = isPlainObject(raw.strategies)
    ? raw.strategies
    : {};
  const data: Record<string, unknown> = isPlainObject(raw.data) ? raw.data : {};
  const defaults: Record<string, unknown> = isPlainObject(raw.defaults)
    ? raw.defaults
    : {};
  const layout: Record<string, unknown> = isPlainObject(raw.layout) ? raw.layout : {};

  const chartType = typeof chart.type === "string" ? chart.type : "";
  const density = typeof layout.density === "string" ? layout.density : "";
  const theme = typeof layout.theme === "string" ? layout.theme : "";

  const groups = pickGroups(watchlist.groups, DEFAULT_SETTINGS.watchlist.groups);
  const activeGroup = pickString(
    watchlist.activeGroup,
    DEFAULT_SETTINGS.watchlist.activeGroup,
  );
  const activeExists = groups.some((group) => group.id === activeGroup);

  return {
    version: pickNumber(raw.version, SETTINGS_VERSION),
    watchlist: {
      groups,
      activeGroup: activeExists ? activeGroup : groups[0]?.id ?? activeGroup,
      order: pickStringArray(watchlist.order, []),
    },
    chart: {
      type: chartType === "line" ? "line" : "candle",
      grid: pickBoolean(chart.grid, DEFAULT_SETTINGS.chart.grid),
      crosshairLegend: pickBoolean(
        chart.crosshairLegend,
        DEFAULT_SETTINGS.chart.crosshairLegend,
      ),
      volume: pickBoolean(chart.volume, DEFAULT_SETTINGS.chart.volume),
      intervals: pickStringMap(chart.intervals, DEFAULT_SETTINGS.chart.intervals),
    },
    indicators: {
      maPeriods: pickNumberArray(indicators.maPeriods, []),
      enabled: pickStringArray(indicators.enabled, []),
      rsiPeriod: pickNumber(indicators.rsiPeriod, DEFAULT_SETTINGS.indicators.rsiPeriod),
      rsiOversold: pickNumber(
        indicators.rsiOversold,
        DEFAULT_SETTINGS.indicators.rsiOversold,
      ),
      rsiOverbought: pickNumber(
        indicators.rsiOverbought,
        DEFAULT_SETTINGS.indicators.rsiOverbought,
      ),
      bollPeriod: pickNumber(indicators.bollPeriod, DEFAULT_SETTINGS.indicators.bollPeriod),
      bollDev: pickNumber(indicators.bollDev, DEFAULT_SETTINGS.indicators.bollDev),
    },
    strategies: {
      active: pickStringArray(strategies.active, []),
      params: pickStrategyParams(strategies.params),
    },
    data: {
      autoRefresh: pickBoolean(data.autoRefresh, DEFAULT_SETTINGS.data.autoRefresh),
      refreshSeconds: pickNumber(
        data.refreshSeconds,
        DEFAULT_SETTINGS.data.refreshSeconds,
      ),
      sources: pickStringArray(data.sources, DEFAULT_SETTINGS.data.sources),
    },
    defaults: {
      market: pickString(defaults.market, DEFAULT_SETTINGS.defaults.market),
      symbol: pickString(defaults.symbol, DEFAULT_SETTINGS.defaults.symbol),
      tab: pickString(defaults.tab, DEFAULT_SETTINGS.defaults.tab),
    },
    layout: {
      density: density === "compact" ? "compact" : "comfortable",
      theme: theme === "contrast" || theme === "light" ? theme : "dark",
      panels: pickBooleanMap(layout.panels, DEFAULT_SETTINGS.layout.panels),
    },
  };
}

/* ------------------------------------------------------------------ *
 * 深度合併
 * ------------------------------------------------------------------ */

/**
 * 允許任意 key 的字典（key 不是我方定義的，例如市場代號、策略 id）。
 * 這些位置的 patch 會以 key 為單位合併，而不是整塊取代。
 */
const OPEN_MAP_PATHS = new Set(["chart.intervals", "layout.panels", "strategies.params"]);

function isOpenMapPath(path: string): boolean {
  if (OPEN_MAP_PATHS.has(path)) return true;
  // strategies.params.<策略 id> 底下是參數名 → 也是開放字典
  return path.startsWith("strategies.params.") && path.split(".").length === 3;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function mergeValue(base: unknown, patch: unknown, path: string): unknown {
  if (patch === undefined) return base;

  if (isPlainObject(base) && isPlainObject(patch)) {
    const out: Record<string, unknown> = { ...base };
    const open = isOpenMapPath(path);
    for (const key of Object.keys(patch)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      // 封閉結構：只接受已存在的欄位，匯入舊檔或手改檔不會塞進未知欄位
      if (!open && !(key in base)) continue;
      out[key] = mergeValue(base[key], patch[key], path ? path + "." + key : key);
    }
    return out;
  }

  if (Array.isArray(patch)) return patch.slice();
  if (isPlainObject(patch)) return patch;
  return patch;
}

/**
 * 把 patch（型別不明的物件）合併進 base，並回傳正規化後的 AppSettings。
 * 陣列整塊取代、物件逐鍵合併、其餘值直接覆蓋。
 */
export function mergeSettings(base: AppSettings, patch: unknown): AppSettings {
  const safeBase = normalizeSettings(base);
  const merged = mergeValue(safeBase, patch, "") as Record<string, unknown>;
  return normalizeSettings(merged);
}

/* ------------------------------------------------------------------ *
 * 本機儲存
 * ------------------------------------------------------------------ */

function cloneSettings(settings: AppSettings): AppSettings {
  return JSON.parse(JSON.stringify(settings)) as AppSettings;
}

function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 讀本機設定；壞掉的 JSON 或無權限時安靜地退回預設值。 */
export function loadSettings(): AppSettings {
  const store = storage();
  if (!store) return cloneSettings(DEFAULT_SETTINGS);
  let raw: string | null = null;
  try {
    raw = store.getItem(STORAGE_KEY);
  } catch {
    return cloneSettings(DEFAULT_SETTINGS);
  }
  if (!raw) return cloneSettings(DEFAULT_SETTINGS);
  try {
    return mergeSettings(DEFAULT_SETTINGS, JSON.parse(raw));
  } catch {
    return cloneSettings(DEFAULT_SETTINGS);
  }
}

/** 本機是否已經存過設定（決定合併時本機與後端誰優先）。 */
export function hasStoredSettings(): boolean {
  const store = storage();
  if (!store) return false;
  try {
    return Boolean(store.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
}

/** 寫本機設定；配額不足或隱私模式擋寫時安靜地忽略。 */
export function saveSettings(settings: AppSettings): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(normalizeSettings(settings)));
  } catch {
    /* 寫不進去就只是不記得，不要讓 app 壞掉 */
  }
}

/** 還原預設值，並立刻寫回本機儲存。 */
export function resetSettings(): AppSettings {
  const fresh = cloneSettings(DEFAULT_SETTINGS);
  saveSettings(fresh);
  return fresh;
}

/* ------------------------------------------------------------------ *
 * 匯出／匯入
 * ------------------------------------------------------------------ */

export type SettingsExportFile = {
  app: string;
  version: number;
  exportedAt: string;
  settings: AppSettings;
};

/** 匯出成 JSON 字串（含版本與匯出時間）。 */
export function exportSettings(settings: AppSettings): string {
  const payload: SettingsExportFile = {
    app: "gupiao-huobi",
    version: SETTINGS_VERSION,
    exportedAt: new Date().toISOString(),
    settings: normalizeSettings(settings),
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * 匯入 JSON 字串：解析後合併回預設值。
 * 格式錯誤（不是 JSON、或不是物件）會丟 Error。
 */
export function importSettings(raw: string): AppSettings {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("設定檔不是有效的 JSON");
  }
  if (!isPlainObject(parsed)) {
    throw new Error("設定檔格式不正確");
  }
  // 匯出檔包在 settings 欄位裡；手動編輯的純設定物件也接受
  const body = isPlainObject(parsed.settings) ? parsed.settings : parsed;
  return mergeSettings(DEFAULT_SETTINGS, body);
}

/* ------------------------------------------------------------------ *
 * 後端同步（失敗一律靜默，不讓後端離線時整個 app 壞掉）
 * ------------------------------------------------------------------ */

/** PUT /api/settings；後端離線或回錯時安靜地忽略。 */
export async function syncSettingsToBackend(settings: AppSettings): Promise<void> {
  try {
    await api.saveSettings(normalizeSettings(settings) as unknown as Record<string, unknown>);
  } catch {
    /* 靜默：後端只是備份，失敗不影響本機設定 */
  }
}

/** GET /api/settings；沒有設定或抓不到時回傳 null。 */
export async function pullSettingsFromBackend(): Promise<AppSettings | null> {
  try {
    const payload = await api.getSettings();
    if (!payload || !isPlainObject(payload.settings)) return null;
    if (Object.keys(payload.settings).length === 0) return null;
    return mergeSettings(DEFAULT_SETTINGS, payload.settings);
  } catch {
    return null;
  }
}
