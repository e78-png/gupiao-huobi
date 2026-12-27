import type {
  AgentChatPayload,
  AgentChatResponse,
  AgentConfigUpdate,
  AgentConfigView,
  AgentModelsResult,
  AgentTestResult,
  AnalysisPayload,
  CandlesPayload,
  DailyReportPayload,
  EventsPayload,
  FundamentalsPayload,
  GoldPayload,
  GlobalFlowPayload,
  Health,
  ListItem,
  PortfolioPayload,
  MacroPayload,
  ScreenerPayload,
  NewsMarket,
  NewsPayload,
  NewsSourcesPayload,
  OverviewBrief,
  OverviewItem,
  OverviewMarket,
  OverviewPayload,
  PaperOrderInput,
  PaperPayload,
  PaperResetInput,
  ParamTestPayload,
  ReadLaterInput,
  ReadLaterItem,
  ReadLaterPayload,
  SearchSymbolsParams,
  SearchSymbolsPayload,
  SecFilingsPayload,
  SentimentPayload,
  SymbolsPayload,
  TwFlowPayload,
  WorldNewsPayload,
  WorldSummaryPayload,
} from "../types";
import {
  normalizeBacktest,
  normalizeOverlays,
  normalizeSignals,
  normalizeStrategies,
  normalizeTutorial,
} from "./overlays";
import { STATIC_MODE, loadCatalog, loadMeta, loadSymbolFile } from "./static";
import { fetchData } from "./static-data";
import { staticAgentApi } from "./agent-static";
import { staticDailyReport, staticGenerateDailyReport } from "./daily-static";
import {
  localPaperCancel,
  localPaperGet,
  localPaperOrder,
  localPaperReset,
} from "./paper-local";

/** 後端 base；留空＝同源（dev 由 Vite proxy 轉發到 127.0.0.1:8000） */
export const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function getJson<T>(path: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_BASE + path, {
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
  } catch (error) {
    throw new ApiError("無法連線到後端：" + String(error), 0);
  }
  if (!response.ok) {
    throw new ApiError("後端回應 " + response.status, response.status);
  }
  return (await response.json()) as T;
}

async function putJson<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_BASE + path, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch (error) {
    throw new ApiError("無法連線到後端：" + String(error), 0);
  }
  if (!response.ok) {
    throw new ApiError("後端回應 " + response.status, response.status);
  }
  return (await response.json()) as T;
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as {
      detail?: unknown;
      error?: { message?: unknown };
    };
    const detail = data?.detail;
    if (typeof detail === "string") return detail;
    if (detail && typeof detail === "object") {
      const record = detail as Record<string, unknown>;
      const inner = (record.error ?? record) as Record<string, unknown>;
      if (typeof inner?.message === "string") return inner.message;
      if (typeof record.message === "string") return record.message;
    }
    if (typeof data?.error?.message === "string") return data.error.message;
  } catch {
    /* 非 JSON 錯誤頁，退回狀態碼 */
  }
  return "後端回應 " + response.status;
}

async function sendJson<T>(
  method: "POST" | "PUT",
  path: string,
  body: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_BASE + path, {
      method,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch (error) {
    throw new ApiError("無法連線到後端：" + String(error), 0);
  }
  if (!response.ok) {
    throw new ApiError(await readErrorMessage(response), response.status);
  }
  return (await response.json()) as T;
}

async function deleteJson<T>(path: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(API_BASE + path, {
      method: "DELETE",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
  } catch (error) {
    throw new ApiError("無法連線到後端：" + String(error), 0);
  }
  if (!response.ok) {
    throw new ApiError(await readErrorMessage(response), response.status);
  }
  return (await response.json()) as T;
}

/** 本機版：直接打後端 API。 */
const liveApi = {
  health: () => getJson<Health>("/api/health"),
  symbols: () => getJson<SymbolsPayload>("/api/symbols"),
  searchSymbols: (params: SearchSymbolsParams = {}) => {
    const parts: string[] = [];
    if (params.query) parts.push("q=" + encodeURIComponent(params.query));
    if (params.market) parts.push("market=" + encodeURIComponent(params.market));
    if (params.exchange) parts.push("exchange=" + encodeURIComponent(params.exchange));
    if (params.category) parts.push("category=" + encodeURIComponent(params.category));
    if (params.industry) parts.push("industry=" + encodeURIComponent(params.industry));
    if (params.limit) parts.push("limit=" + encodeURIComponent(String(params.limit)));
    return getJson<SearchSymbolsPayload>(
      "/api/symbols/search" + (parts.length ? "?" + parts.join("&") : ""),
    );
  },
  overview: () => getJson<OverviewPayload>("/api/overview"),
  candles: (
    symbol: string,
    interval: string,
    limit = 300,
    maPeriods: number[] = [],
    rsiPeriod = 14,
  ) =>
    getJson<CandlesPayload>(
      "/api/candles?symbol=" +
        encodeURIComponent(symbol) +
        "&interval=" +
        encodeURIComponent(interval) +
        "&limit=" +
        limit +
        "&ma_periods=" +
        encodeURIComponent(maPeriods.join(",")) +
        "&rsi_period=" +
        encodeURIComponent(String(rsiPeriod)),
    ),
  news: (market: NewsMarket, limit = 50) =>
    getJson<NewsPayload>(
      "/api/news?market=" + encodeURIComponent(market) + "&limit=" + limit,
    ),
  newsSources: (market = "") =>
    getJson<NewsSourcesPayload>(
      "/api/news/sources" + (market ? "?market=" + encodeURIComponent(market) : ""),
    ),
  secFilings: (symbol = "", form = "", limit = 60) => {
    const parts = ["limit=" + limit];
    if (symbol) parts.push("symbol=" + encodeURIComponent(symbol));
    if (form) parts.push("form=" + encodeURIComponent(form));
    return getJson<SecFilingsPayload>("/api/sec-filings?" + parts.join("&"));
  },
  sentiment: (symbol: string, limit = 30) =>
    getJson<SentimentPayload>(
      "/api/sentiment?symbol=" + encodeURIComponent(symbol) + "&limit=" + limit,
    ),
  events: (query = "economy", limit = 100) =>
    getJson<EventsPayload>(
      "/api/events?query=" + encodeURIComponent(query) + "&limit=" + limit,
    ),

  /* 國外／美國新聞便條紙 */
  worldNews: (category = "", limit = 60) =>
    getJson<WorldNewsPayload>(
      "/api/world-news?category=" +
        encodeURIComponent(category) +
        "&limit=" +
        limit,
    ),

  /* 2026-12-13 擴充：黃金、總體、分析、參數測試、世界局勢摘要、設定 */

  gold: () => getJson<GoldPayload>("/api/gold"),
  macro: () => getJson<MacroPayload>("/api/macro"),

  /* 全球資金流（FRED／CNN 恐懼貪婪／Binance 資金費率）與台股三大法人 */

  globalFlow: () => getJson<GlobalFlowPayload>("/api/global-flow"),
  twFlow: (code?: string | null) =>
    getJson<TwFlowPayload>(
      "/api/tw-flow" + (code ? "?code=" + encodeURIComponent(code) : ""),
    ),
  analysis: (symbol: string, interval = "1d", limit = 300) =>
    getJson<AnalysisPayload>(
      "/api/analysis?symbol=" +
        encodeURIComponent(symbol) +
        "&interval=" +
        encodeURIComponent(interval) +
        "&limit=" +
        limit,
    ),
  screener: (market = "all", limit = 60) =>
    getJson<ScreenerPayload>(
      "/api/screener?market=" +
        encodeURIComponent(market) +
        "&limit=" +
        limit,
    ),
  paramTest: (
    symbol: string,
    strategy: string,
    param: string,
    values: number[],
    interval = "1d",
    limit = 400,
    baseParams: Record<string, number> = {},
  ) =>
    getJson<ParamTestPayload>(
      "/api/param-test?symbol=" +
        encodeURIComponent(symbol) +
        "&strategy=" +
        encodeURIComponent(strategy) +
        "&param=" +
        encodeURIComponent(param) +
        "&values=" +
        encodeURIComponent(values.join(",")) +
        "&interval=" +
        encodeURIComponent(interval) +
        "&limit=" +
        limit +
        "&base_params=" +
        encodeURIComponent(JSON.stringify(baseParams)),
    ),
  worldSummary: (query = "economy", limit = 100) =>
    getJson<WorldSummaryPayload>(
      "/api/world-summary?query=" + encodeURIComponent(query) + "&limit=" + limit,
    ),
  getSettings: () =>
    getJson<{ settings: Record<string, unknown>; updated_at: number }>("/api/settings"),
  saveSettings: (settings: Record<string, unknown>) =>
    putJson<{ ok: boolean; updated_at: number }>("/api/settings", { settings }),

  /* 投資策略與圖表疊加（2026-12-13 規格） */
  strategies: async () =>
    normalizeStrategies(await getJson<unknown>("/api/strategies")),
  signals: async (symbol: string, strategy?: string, interval = "1d") =>
    normalizeSignals(
      await getJson<unknown>(
        "/api/signals?symbol=" +
          encodeURIComponent(symbol) +
          "&interval=" +
          encodeURIComponent(interval) +
          (strategy ? "&strategy=" + encodeURIComponent(strategy) : ""),
      ),
    ),
  overlays: async (symbol: string, interval: string, limit = 300) =>
    normalizeOverlays(
      await getJson<unknown>(
        "/api/overlays?symbol=" +
          encodeURIComponent(symbol) +
          "&interval=" +
          encodeURIComponent(interval) +
          "&limit=" +
          limit,
      ),
    ),
  backtest: async (
    symbol: string,
    strategy: string,
    interval: string,
    limit = 300,
    params: Record<string, number> = {},
  ) =>
    normalizeBacktest(
      await getJson<unknown>(
        "/api/backtest?symbol=" +
          encodeURIComponent(symbol) +
          "&strategy=" +
          encodeURIComponent(strategy) +
          "&interval=" +
          encodeURIComponent(interval) +
          "&limit=" +
          limit +
          "&params=" +
          encodeURIComponent(Object.keys(params).length > 0 ? JSON.stringify(params) : ""),
      ),
    ),
  tutorial: async (symbol: string, strategy: string, interval: string, limit = 400) =>
    normalizeTutorial(
      await getJson<unknown>(
        "/api/tutorial?symbol=" +
          encodeURIComponent(symbol) +
          "&strategy=" +
          encodeURIComponent(strategy) +
          "&interval=" +
          encodeURIComponent(interval) +
          "&limit=" +
          limit,
      ),
    ),

  /* 2026-12-13 缺口補完：跨市場配置與基本面 */
  portfolio: (strategy = "rebalance_allocation", lookback = 180) =>
    getJson<PortfolioPayload>(
      "/api/portfolio?strategy=" +
        encodeURIComponent(strategy) +
        "&lookback=" +
        lookback,
    ),
  fundamentals: (symbol: string) =>
    getJson<FundamentalsPayload>("/api/fundamentals?symbol=" + encodeURIComponent(symbol)),

  /* 專案諮詢代理（本機後端） */
  agentConfig: () => getJson<AgentConfigView>("/api/agent/config"),
  saveAgentConfig: (payload: AgentConfigUpdate) =>
    sendJson<AgentConfigView>("PUT", "/api/agent/config", payload),
  testAgent: (payload: AgentConfigUpdate) =>
    sendJson<AgentTestResult>("POST", "/api/agent/test", payload),
  agentModels: (payload: AgentConfigUpdate) =>
    sendJson<AgentModelsResult>("POST", "/api/agent/models", payload),
  agentChat: (payload: AgentChatPayload) =>
    sendJson<AgentChatResponse>("POST", "/api/agent/chat", payload),

  /* 閱讀分頁：稍後閱讀與每日日報 */
  readLater: () => getJson<ReadLaterPayload>("/api/read-later"),
  saveReadLater: (item: ReadLaterInput) =>
    sendJson<{ ok: boolean; item: ReadLaterItem; count: number }>(
      "POST",
      "/api/read-later",
      item,
    ),
  deleteReadLater: (id: string) =>
    deleteJson<{ ok: boolean; deleted: boolean; count: number }>(
      "/api/read-later/" + encodeURIComponent(id),
    ),
  dailyReport: (date = "") =>
    getJson<DailyReportPayload>(
      "/api/daily-report" + (date ? "?date=" + encodeURIComponent(date) : ""),
    ),
  generateDailyReport: () =>
    sendJson<DailyReportPayload>("POST", "/api/daily-report/generate", {}),

  /* 虛擬交易（模擬，不連券商） */
  paper: () => getJson<PaperPayload>("/api/paper"),
  placePaperOrder: (input: PaperOrderInput) =>
    sendJson<PaperPayload>("POST", "/api/paper/orders", input),
  cancelPaperOrder: (id: string) =>
    deleteJson<PaperPayload>("/api/paper/orders/" + encodeURIComponent(id)),
  resetPaper: (input: PaperResetInput) =>
    sendJson<PaperPayload>("POST", "/api/paper/reset", input),
};

const READ_LATER_STORAGE_KEY = "gupiao-read-later-v1";

function readLocalReadLater(): ReadLaterItem[] {
  try {
    const raw = localStorage.getItem(READ_LATER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as Record<string, unknown>[])
      .filter((row) => row && typeof row.id === "string" && typeof row.title === "string")
      .map((row): ReadLaterItem => {
        const kind =
          row.kind === "world" || row.kind === "event" || row.kind === "news"
            ? row.kind
            : "news";
        return {
          id: String(row.id),
          kind,
          title: String(row.title),
          original_title: typeof row.original_title === "string" ? row.original_title : null,
          summary: typeof row.summary === "string" ? row.summary : null,
          source: typeof row.source === "string" ? row.source : null,
          published_at: typeof row.published_at === "number" ? row.published_at : null,
          link:
            typeof row.link === "string" && /^https?:\/\//i.test(row.link)
              ? row.link
              : null,
          market: typeof row.market === "string" ? row.market : null,
          meta: Array.isArray(row.meta) ? (row.meta as string[]).map(String) : [],
          symbols: Array.isArray(row.symbols)
            ? (row.symbols as ReadLaterItem["symbols"])
            : [],
          saved_at: typeof row.saved_at === "number" ? row.saved_at : 0,
        };
      })
      .sort((a, b) => b.saved_at - a.saved_at || a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

function writeLocalReadLater(items: ReadLaterItem[]): void {
  try {
    localStorage.setItem(READ_LATER_STORAGE_KEY, JSON.stringify(items));
  } catch {
    throw new ApiError("無法寫入瀏覽器 localStorage（可能處於私密模式或空間不足）。", 0);
  }
}

export type ApiClient = typeof liveApi;

/**
 * Pages 靜態版：讀 GitHub Actions 產出的 JSON 快照。
 *
 * 快照 JSON 的形狀與 /api/… 一致，所以同樣走正規化層；
 * 抓不到就是抓不到（下 ApiError），介面顯示「尚未提供」與原因。
 */
const staticApi: ApiClient = {
  health: async (): Promise<Health> => {
    const meta = await loadMeta();
    const symbols = meta.symbols ?? {};
    const markets = (meta.markets ?? {}) as Record<string, unknown>;
    return {
      status: "ok",
      markets: markets as Health["markets"],
      counts: meta.counts as Health["counts"],
      twse_symbols: (symbols.twse ?? []).length,
      us_symbols: (symbols.us ?? []).length,
      crypto_symbols: (symbols.crypto ?? []).length,
      gold_symbols: (symbols.gold ?? []).length,
      sse_clients: 0,
    };
  },
  symbols: async (): Promise<SymbolsPayload> => {
    const meta = await loadMeta();
    const symbols = meta.symbols ?? {};
    const watch = meta.watchlist ?? {};
    const quoteOf = (market: string, code: string) => {
      const rows = (watch[market] ?? []) as Record<string, unknown>[];
      return rows.find((row) => row.symbol === code) ?? null;
    };
    const pick = (market: string) =>
      (symbols[market] ?? []).map((item) => ({
        ...item,
        code: item.code ?? item.symbol,
        symbol: item.symbol ?? item.code,
        name: item.name ?? item.code ?? item.symbol ?? "",
        market: item.market ?? market,
        quote: quoteOf(market, item.code ?? item.symbol ?? "") as never,
      }));
    return {
      twse: pick("twse") as never,
      us: pick("us") as never,
      crypto: pick("crypto") as never,
      gold: pick("gold") as never,
      intervals: (meta.intervals ?? {
        twse: ["1d"],
        us: ["1d"],
        crypto: ["1d"],
        gold: ["1d"],
      }) as never,
    };
  },
  searchSymbols: async (params: SearchSymbolsParams = {}): Promise<SearchSymbolsPayload> => {
    const meta = await loadMeta();
    const marketAliases: Record<string, string> = {
      "": "twse",
      tw: "twse",
      tse: "twse",
      twse: "twse",
      us: "us",
      usa: "us",
      gold: "gold",
      xau: "gold",
      crypto: "crypto",
      binance: "crypto",
      all: "all",
    };
    const marketRaw = (params.market ?? "").trim().toLowerCase();
    const marketKey = marketAliases[marketRaw];
    if (!marketKey) {
      throw new Error(`market 只接受 twse、us、crypto、gold 或 all，收到 ${params.market}`);
    }
    const exchange = (params.exchange ?? "").trim().toLowerCase();
    const category = (params.category ?? "").trim().toLowerCase();
    const industryRaw = (params.industry ?? "").trim();
    if (marketKey !== "twse" && (exchange || category || industryRaw)) {
      throw new Error("exchange／category／industry 篩選僅適用台股目錄");
    }
    const limit = Math.max(1, Math.min(params.limit ?? 50, 200));
    const needle = (params.query ?? "").trim().toLowerCase();
    const tokens = needle.split(/\s+/).filter(Boolean);
    const variantsOf = (value: string) => [
      ...new Set([value, value.replaceAll(".", "-"), value.replaceAll("-", ".")]),
    ];
    const tokenVariants = tokens.map(variantsOf);
    const needleVariants = variantsOf(needle);
    const marketLabels: Record<string, string> = {
      twse: "台股",
      us: "美股",
      gold: "黃金",
      crypto: "加密貨幣",
    };
    const marketOrder: Record<string, number> = { twse: 0, us: 1, gold: 2, crypto: 3 };

    let catalogMarkets: Record<
      string,
      { meta?: Record<string, unknown>; items?: Record<string, unknown>[] }
    > = {};
    try {
      const catalog = await loadCatalog();
      catalogMarkets = catalog.markets ?? {};
    } catch (error) {
      if (marketKey !== "twse") throw error;
    }
    const rowsFor = (key: string): Record<string, unknown>[] => {
      const fromCatalog = catalogMarkets[key]?.items;
      if (Array.isArray(fromCatalog) && fromCatalog.length > 0) return fromCatalog;
      const fallback = meta.symbols?.[key];
      return Array.isArray(fallback) ? (fallback as unknown as Record<string, unknown>[]) : [];
    };
    const entries: [string, Record<string, unknown>][] = [];
    if (marketKey === "all") {
      for (const key of ["twse", "us", "gold", "crypto"]) {
        for (const row of rowsFor(key)) entries.push([key, row]);
      }
    } else {
      for (const row of rowsFor(marketKey)) entries.push([marketKey, row]);
    }
    if (!entries.length) {
      throw new Error(`${marketLabels[marketKey] ?? "標的"}目錄尚未載入；請先產生 catalog.json`);
    }

    const matchesIndustry = (item: Record<string, unknown>) => {
      if (!industryRaw) return true;
      if (item.category !== "stock") return false;
      if (/^\d+$/.test(industryRaw)) {
        return (
          String(item.industry_code ?? "").padStart(2, "0") === industryRaw.padStart(2, "0")
        );
      }
      return String(item.industry ?? "").toLowerCase().includes(industryRaw.toLowerCase());
    };
    const matches = (
      item: Record<string, unknown>,
      key: string,
      options: { skipCategory?: boolean; skipIndustry?: boolean } = {},
    ) => {
      if (key === "twse") {
        if (exchange && item.exchange !== exchange) return false;
        if (!options.skipCategory && category && item.category !== category) return false;
        if (!options.skipIndustry && !matchesIndustry(item)) return false;
      }
      if (!tokens.length) return true;
      const hay = [
        item.code,
        item.symbol,
        item.name,
        item.exchange_label,
        item.category_label,
        item.industry,
        item.industry_code,
        item.etf_type,
        item.base_asset,
        item.quote_asset,
        item.market_label,
        marketLabels[key],
      ]
        .map((value) => String(value ?? "").toLowerCase())
        .join(" ");
      return tokenVariants.every((group) => group.some((token) => hay.includes(token)));
    };
    const scoreOf = (item: Record<string, unknown>) => {
      if (!needle) return 0;
      const code = String(item.code ?? item.symbol ?? "").toLowerCase();
      const name = String(item.name ?? "").toLowerCase();
      let score = 0;
      if (needleVariants.includes(code)) score += 1000;
      else if (needleVariants.some((variant) => code.startsWith(variant))) score += 500;
      else if (needleVariants.some((variant) => code.includes(variant))) score += 200;
      if (name === needle) score += 800;
      else if (name.startsWith(needle)) score += 300;
      else if (name.includes(needle)) score += 150;
      if (item.category === "stock") score += 5;
      return score;
    };
    const matched = entries
      .filter(([key, item]) => matches(item, key))
      .map(([key, item]) => ({ key, item, score: scoreOf(item) }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          (marketOrder[a.key] ?? 9) - (marketOrder[b.key] ?? 9) ||
          String(a.item.code ?? a.item.symbol ?? "").localeCompare(
            String(b.item.code ?? b.item.symbol ?? ""),
          ),
      );

    const quoteFor = (key: string, code: string, name: string) => {
      const watchRows = (meta.watchlist?.[key] ?? []) as Record<string, unknown>[];
      const quoteRow = watchRows.find(
        (row) => row.symbol === code || row.code === code,
      );
      if (!quoteRow) return null;
      return {
        symbol: code,
        market: key,
        name,
        price: quoteRow.price ?? null,
        prev_close: quoteRow.prev_close ?? null,
        change: quoteRow.change ?? null,
        change_pct: quoteRow.change_pct ?? null,
        open: quoteRow.open ?? null,
        high: quoteRow.high ?? null,
        low: quoteRow.low ?? null,
        volume: quoteRow.volume ?? null,
        turnover: quoteRow.turnover ?? null,
        ts: quoteRow.ts ?? null,
        source: quoteRow.source ?? null,
        delayed: quoteRow.delayed ?? null,
        as_of: quoteRow.as_of ?? null,
      };
    };
    const items = matched.slice(0, limit).map(({ key, item }) => {
      const code = String(item.code ?? item.symbol ?? "");
      const name = String(item.name ?? code);
      return {
        ...item,
        code,
        symbol: code,
        name,
        market: key,
        market_label: item.market_label ?? marketLabels[key] ?? key,
        quote: quoteFor(key, code, name),
      } as ListItem;
    });

    const rows = entries.map(([, row]) => row);
    let facets: SearchSymbolsPayload["facets"];
    if (marketKey === "twse") {
      const boardOrder: [string, string, string][] = [
        ["twse", "stock", "上市股票"],
        ["tpex", "stock", "上櫃股票"],
        ["twse", "etf", "上市 ETF"],
        ["tpex", "etf", "上櫃 ETF"],
      ];
      const industryCounts = new Map<string, { code: string; name: string; count: number }>();
      rows.forEach((raw) => {
        if (raw.category !== "stock") return;
        if (!matches(raw, "twse", { skipCategory: true, skipIndustry: true })) return;
        const code = String(raw.industry_code ?? "");
        const name = String(raw.industry ?? "未分類");
        const key = code + "|" + name;
        const entry = industryCounts.get(key) ?? { code, name, count: 0 };
        entry.count += 1;
        industryCounts.set(key, entry);
      });
      facets = {
        total: rows.length,
        exchange: [
          { key: "twse", label: "上市", count: rows.filter((r) => r.exchange === "twse").length },
          { key: "tpex", label: "上櫃", count: rows.filter((r) => r.exchange === "tpex").length },
        ],
        category: [
          { key: "stock", label: "股票", count: rows.filter((r) => r.category === "stock").length },
          { key: "etf", label: "ETF", count: rows.filter((r) => r.category === "etf").length },
        ],
        boards: boardOrder.map(([ex, cat, label]) => ({
          key: ex + "_" + cat,
          label,
          exchange: ex,
          category: cat,
          count: rows.filter((r) => r.exchange === ex && r.category === cat).length,
        })),
        industries: [...industryCounts.values()].sort((a, b) =>
          a.code.localeCompare(b.code),
        ),
      };
    } else if (marketKey === "all") {
      const orderedKeys = ["twse", "us", "gold", "crypto"].filter((key) =>
        entries.some(([entryKey]) => entryKey === key),
      );
      const facetRows = orderedKeys.map((key) => ({
        key,
        label: marketLabels[key] ?? key,
        count: entries.filter(([entryKey]) => entryKey === key).length,
      }));
      facets = {
        total: rows.length,
        exchange: facetRows,
        category: facetRows,
        boards: [],
        industries: [],
      };
    } else {
      const byExchange = new Map<string, { key: string; label: string; count: number }>();
      const byCategory = new Map<string, { key: string; label: string; count: number }>();
      rows.forEach((row) => {
        const exKey = String(row.exchange ?? "");
        const exLabel = String(row.exchange_label ?? exKey);
        const ex = byExchange.get(exKey) ?? { key: exKey, label: exLabel, count: 0 };
        ex.count += 1;
        byExchange.set(exKey, ex);
        const catKey = String(row.category ?? "");
        const catLabel = String(row.category_label ?? catKey);
        const cat = byCategory.get(catKey) ?? { key: catKey, label: catLabel, count: 0 };
        cat.count += 1;
        byCategory.set(catKey, cat);
      });
      facets = {
        total: rows.length,
        exchange: [...byExchange.values()].sort((a, b) => a.key.localeCompare(b.key)),
        category: [...byCategory.values()].sort((a, b) => a.key.localeCompare(b.key)),
        boards: [],
        industries: [],
      };
    }

    return {
      query: params.query ?? "",
      filters: {
        market: marketKey,
        exchange,
        category,
        industry: industryRaw,
        limit,
      },
      count: items.length,
      total: matched.length,
      items,
      facets,
      catalog:
        marketKey === "all"
          ? { counts: Object.fromEntries(entries.reduce((acc, [key]) => {
              acc.set(key, (acc.get(key) ?? 0) + 1);
              return acc;
            }, new Map<string, number>())) }
          : (catalogMarkets[marketKey]?.meta ?? null),
      disclaimer: "輔助判讀・非投資建議；本專案不做自動下單。",
    };
  },
  overview: async (): Promise<OverviewPayload> => {
    try {
      const snapshot = await fetchData("/overview.json");
      if (Array.isArray(snapshot.markets) && snapshot.markets.length > 0) {
        return snapshot as unknown as OverviewPayload;
      }
    } catch {
      /* 舊版快照沒有 overview.json 時，用 meta 與自選清單自行組裝 */
    }
    const meta = await loadMeta();
    const symbols = meta.symbols ?? {};
    const watch = meta.watchlist ?? {};
    const quoteOf = (market: string, code: string) => {
      const rows = (watch[market] ?? []) as Record<string, unknown>[];
      return rows.find((row) => row.symbol === code) ?? null;
    };
    const numOrNull = (value: unknown) =>
      typeof value === "number" && Number.isFinite(value) ? value : null;
    const defs: { key: OverviewMarket["key"]; label: string; sub: string }[] = [
      { key: "twse", label: "台股", sub: "排程快照" },
      { key: "us", label: "美股", sub: "排程快照" },
      { key: "gold", label: "黃金", sub: "排程快照" },
      { key: "crypto", label: "加密貨幣", sub: "排程快照" },
    ];
    const markets: OverviewMarket[] = defs.map((def) => {
      const raw = (symbols[def.key] ?? []) as Record<string, unknown>[];
      const items: OverviewItem[] = raw.map((entry) => {
        const symbol = String(entry.code ?? entry.symbol ?? "");
        const q = quoteOf(def.key, symbol);
        return {
          symbol,
          name: String(entry.name ?? symbol),
          price: numOrNull(q?.price),
          prev_close: numOrNull(q?.prev_close),
          change: numOrNull(q?.change),
          change_pct: numOrNull(q?.change_pct),
          volume: numOrNull(q?.volume),
          ts: numOrNull(q?.ts),
          as_of: typeof q?.as_of === "string" ? q.as_of : null,
          source: typeof q?.source === "string" ? q.source : null,
          delayed: true,
          spark: [],
        };
      });
      const priced = items.filter((item) => item.price !== null);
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
      return {
        key: def.key,
        label: def.label,
        sub: def.sub,
        delayed: true,
        count: items.length,
        covered: priced.length,
        advancers: pcts.filter((value) => value > 0).length,
        decliners: pcts.filter((value) => value < 0).length,
        unchanged: pcts.filter((value) => value === 0).length,
        avg_change_pct: pcts.length
          ? Math.round((pcts.reduce((sum, value) => sum + value, 0) / pcts.length) * 100) / 100
          : null,
        benchmarks: [],
        leaders: ranked.slice(0, 3).map(brief),
        laggards: ranked
          .slice(-3)
          .reverse()
          .map(brief),
        items,
      };
    });
    return {
      markets,
      updated_at: Number(meta.generated_at ?? 0),
      note: "GitHub Pages 版為排程快照，非逐筆即時。",
      sources: [],
    };
  },
  candles: async (symbol: string, interval: string) => {
    const file = await loadSymbolFile(symbol);
    return {
      symbol,
      interval,
      bars: (file.bars ?? []) as never,
      indicators: (file.indicators ?? null) as never,
      quote: (file.quote ?? null) as never,
    };
  },
  news: async (market: NewsMarket, limit = 50) => {
    const data = await fetchData("/news-" + market + ".json");
    const items = ((data.items ?? []) as unknown[]).slice(0, limit);
    return {
      market,
      count: items.length,
      raw_count: data.raw_count,
      duplicates_merged: data.duplicates_merged,
      sources: (data.sources ?? []) as string[],
      items,
    } as unknown as NewsPayload;
  },
  newsSources: async () => {
    const data = await fetchData("/news-sources.json");
    return data as unknown as NewsSourcesPayload;
  },
  secFilings: async (symbol = "", form = "", limit = 60) => {
    const data = (await fetchData("/sec-filings.json")) as unknown as SecFilingsPayload;
    const all = (data.items ?? []) as SecFilingsPayload["items"];
    const items = all
      .filter(
        (item) =>
          (!symbol || item.symbol.toUpperCase() === symbol.toUpperCase()) &&
          (!form || item.form.toUpperCase() === form.toUpperCase()),
      )
      .slice(0, limit);
    return {
      ...data,
      count: items.length,
      symbol: symbol || null,
      form: form || null,
      items,
    };
  },
  sentiment: async (symbol: string, limit = 30) => {
    const data = await fetchData("/sentiment.json");
    const all = (data.items ?? []) as Record<string, unknown>[];
    const items = all
      .filter((row) => String(row.symbol ?? "").toUpperCase() === symbol.toUpperCase())
      .slice(0, limit);
    const counts = { bullish: 0, bearish: 0, neutral: 0 };
    items.forEach((row) => {
      const kind = row.sentiment;
      if (kind === "bullish" || kind === "bearish" || kind === "neutral") {
        counts[kind] += 1;
      }
    });
    return {
      symbol: symbol.toUpperCase(),
      market: "us",
      source: "stocktwits",
      counts,
      items,
    } as unknown as SentimentPayload;
  },
  events: async (query = "economy", limit = 100) => {
    const data = await fetchData("/events.json");
    const key = (query || "economy").trim() || "economy";
    const categories = Array.isArray(data.categories)
      ? (data.categories as NonNullable<EventsPayload["categories"]>)
      : [];
    const allArticles = Array.isArray(data.articles)
      ? (data.articles as Record<string, unknown>[])
      : [];
    const articles = allArticles.filter(
      (row) => String(row.query ?? "economy") === key,
    );
    const grouped = new Map<string, Record<string, unknown>>();
    articles.forEach((row) => {
      const code = String(row.country ?? "");
      const entry = grouped.get(code) ?? {
        country: code,
        country_name: row.country_name ?? code,
        lat: row.lat ?? null,
        lon: row.lon ?? null,
        count: 0,
        title: row.title ?? null,
        link: row.link ?? null,
        published_at: row.published_at ?? null,
      };
      entry.count = Number(entry.count ?? 0) + 1;
      grouped.set(code, entry);
    });
    const snapshotItems = Array.isArray(data.items) ? (data.items as unknown[]) : [];
    const items =
      key === "economy" && snapshotItems.length > 0
        ? snapshotItems
        : [...grouped.values()].sort(
            (a, b) =>
              Number(b.count ?? 0) - Number(a.count ?? 0) ||
              String(a.country ?? "").localeCompare(String(b.country ?? "")),
          );
    const category = categories.find((item) => item.query === key);
    return {
      query: key,
      label:
        category?.label ??
        (key === "economy" && typeof data.label === "string" ? data.label : key),
      categories,
      count: articles.length || (key === "economy" ? Number(data.count ?? 0) : 0),
      countries: items.length,
      updated_at: Number(data.updated_at ?? 0),
      items: items.slice(0, limit),
      articles: articles.slice(0, limit),
    } as unknown as EventsPayload;
  },
  worldNews: async (category = "", limit = 60): Promise<WorldNewsPayload> => {
    const data = await fetchData("/world-news.json");
    const all = Array.isArray(data.items)
      ? (data.items as WorldNewsPayload["items"])
      : [];
    const key = category.trim();
    const filtered = key ? all.filter((item) => String(item.category ?? "") === key) : all;
    return {
      count: filtered.length,
      raw_count: typeof data.raw_count === "number" ? data.raw_count : undefined,
      category: key || "all",
      engine: typeof data.engine === "string" ? data.engine : "none",
      updated_at: typeof data.updated_at === "number" ? data.updated_at : null,
      note: typeof data.note === "string" ? data.note : undefined,
      categories: Array.isArray(data.categories)
        ? (data.categories as WorldNewsPayload["categories"])
        : [],
      available_categories: Array.isArray(data.available_categories)
        ? (data.available_categories as WorldNewsPayload["available_categories"])
        : [],
      items: filtered.slice(0, limit),
    };
  },
  globalFlow: async (): Promise<GlobalFlowPayload> => {
    throw new ApiError(
      "靜態版沒有全球資金流（FRED 利率／恐懼貪婪／資金費率需本機後端）。",
      404,
    );
  },
  twFlow: async (_code?: string | null): Promise<TwFlowPayload> => {
    throw new ApiError("靜態版沒有台股三大法人買賣超（需本機後端）。", 404);
  },
  gold: async (): Promise<GoldPayload> => {
    throw new ApiError("靜態版沒有黃金即時報價（請看總覽與行情頁的黃金快照）。", 404);
  },
  macro: async () => {
    throw new ApiError("靜態版沒有總體經濟指標（需本機後端）。", 404);
  },
  analysis: async () => {
    throw new ApiError("靜態版沒有分析結論（需本機後端）。", 404);
  },
  paramTest: async (
    _symbol: string,
    _strategy: string,
    _param: string,
    _values: number[],
    _interval = "1d",
    _limit = 400,
    _baseParams: Record<string, number> = {},
  ): Promise<ParamTestPayload> => {
    throw new ApiError("靜態版沒有參數測試（需本機後端逐組回測）。", 404);
  },
  screener: async (market = "all", limit = 60): Promise<ScreenerPayload> => {
    const data = await fetchData("/screener.json");
    const all = Array.isArray(data.items) ? (data.items as Record<string, unknown>[]) : [];
    const filtered =
      market && market !== "all"
        ? all.filter((item) => item.market === market)
        : all;
    const shown = filtered.slice(0, limit);
    return {
      generated_at: Number(data.generated_at ?? 0),
      source: typeof data.source === "string" ? data.source : "snapshot",
      universe: market,
      total: filtered.length,
      showing: shown.length,
      counts: (data.counts ?? {}) as Record<string, number>,
      factors: Array.isArray(data.factors)
        ? (data.factors as ScreenerPayload["factors"])
        : [],
      items: shown as unknown as ScreenerPayload["items"],
      method: typeof data.method === "string" ? data.method : "",
      warnings: Array.isArray(data.warnings) ? (data.warnings as string[]) : [],
      disclaimer: typeof data.disclaimer === "string" ? data.disclaimer : "",
    };
  },
  worldSummary: async () => {
    throw new ApiError("靜態版沒有世界局勢摘要（需本機後端）。", 404);
  },
  getSettings: async () => ({ settings: {}, updated_at: 0 }),
  saveSettings: async () => ({ ok: false, updated_at: 0 }),

  strategies: async () => normalizeStrategies(await loadMeta()),
  signals: async (symbol: string, strategy?: string, interval = "1d") => {
    if (interval !== "1d") {
      throw new ApiError("靜態版只有日線訊號快照，請切回 1d。", 404);
    }
    const normalized = normalizeSignals((await loadSymbolFile(symbol)).signals);
    if (!strategy) return normalized;
    return {
      ...normalized,
      signals: normalized.signals.filter((item) => item.strategy === strategy),
    };
  },
  overlays: async (symbol: string, interval: string) => {
    if (interval !== "1d") {
      throw new ApiError("靜態版只有日線圖表疊加快照，請切回 1d。", 404);
    }
    return normalizeOverlays((await loadSymbolFile(symbol)).overlays);
  },
  backtest: async (symbol: string, strategy: string, interval: string) => {
    if (interval !== "1d") {
      throw new ApiError("靜態版只有日線回測快照，請切回 1d。", 404);
    }
    const file = await loadSymbolFile(symbol);
    const payload = ((file.backtests ?? {}) as Record<string, unknown>)[strategy];
    if (!payload) {
      throw new ApiError(
        "此標的沒有這個策略的回測快照（不適用此市場、基本面策略或尚未提供）",
        404,
      );
    }
    return normalizeBacktest(payload);
  },
  /**
   * 靜態版沒有後端計算：明確回「尚未提供」的說明，不偽造權重或基本面數字。
   * 組合與基本面都需要後端排程抓資料與逐日模擬。
   */
  portfolio: async (_strategy?: string, _lookback?: number): Promise<PortfolioPayload> => ({
    strategy: "rebalance_allocation",
    name: "資產配置與再平衡",
    scope: "portfolio",
    symbol: "PORTFOLIO",
    market: "portfolio",
    interval: "1d",
    computed_at: 0,
    status: "not_available",
    direction: "flat",
    reason: "靜態版（Pages）不含後端組合模擬；請在本機後端版查看跨市場權重。",
    events: [],
    values: {},
    markets: [],
    warnings: [],
    method: "",
    disclaimer: "輔助判讀・非投資建議；本專案不做自動下單。",
    data_from: null,
    data_to: null,
    bars_used: null,
  }),
  fundamentals: async (symbol: string): Promise<FundamentalsPayload> => {
    throw new ApiError(
      "靜態版（Pages）不含基本面快照、台股月營收與季度財報；請在本機後端版查看 " +
        symbol +
        " 的本益比、殖利率、月營收與季報指標。",
      404,
    );
  },
  tutorial: async (symbol: string, strategy: string, interval: string) => {
    if (interval !== "1d") {
      throw new ApiError("靜態版只有日線教學快照，請切回 1d。", 404);
    }
    const file = await loadSymbolFile(symbol);
    const payload = ((file.tutorials ?? {}) as Record<string, unknown>)[strategy];
    if (!payload) {
      throw new ApiError(
        "此標的沒有這個策略的教學快照（不適用此市場或尚未提供）",
        404,
      );
    }
    return normalizeTutorial(payload);
  },

  /* 靜態版由瀏覽器直連免金鑰免費端點；金鑰只存在此瀏覽器的 localStorage */
  agentConfig: () => staticAgentApi.agentConfig(),
  saveAgentConfig: (payload: AgentConfigUpdate) => staticAgentApi.saveAgentConfig(payload),
  testAgent: (payload: AgentConfigUpdate) => staticAgentApi.testAgent(payload),
  agentModels: (payload: AgentConfigUpdate) => staticAgentApi.agentModels(payload),
  agentChat: (payload: AgentChatPayload) => staticAgentApi.agentChat(payload),

  /* 靜態版稍後閱讀存在瀏覽器 localStorage；日報由快照 JSON 規則彙整 */
  readLater: async (): Promise<ReadLaterPayload> => {
    const items = readLocalReadLater();
    return { count: items.length, items };
  },
  saveReadLater: async (input: ReadLaterInput) => {
    const items = readLocalReadLater();
    const existing = items.find((item) => item.id === input.id);
    const item: ReadLaterItem = {
      ...input,
      kind: input.kind ?? "news",
      link: input.link && /^https?:\/\//i.test(input.link) ? input.link : null,
      meta: input.meta ?? [],
      symbols: input.symbols ?? [],
      saved_at: existing?.saved_at ?? Date.now(),
    };
    const next = [item, ...items.filter((row) => row.id !== item.id)].sort(
      (a, b) => b.saved_at - a.saved_at || a.id.localeCompare(b.id),
    );
    writeLocalReadLater(next);
    return { ok: true, item, count: next.length };
  },
  deleteReadLater: async (id: string) => {
    const items = readLocalReadLater();
    const next = items.filter((row) => row.id !== id);
    writeLocalReadLater(next);
    return { ok: true, deleted: next.length !== items.length, count: next.length };
  },
  dailyReport: (date = "") => staticDailyReport(date || undefined),
  generateDailyReport: () => staticGenerateDailyReport(),

  /* 靜態版虛擬交易存在 localStorage；價格取快照最新報價 */
  paper: () => localPaperGet(),
  placePaperOrder: (input: PaperOrderInput) => localPaperOrder(input),
  cancelPaperOrder: (id: string) => localPaperCancel(id),
  resetPaper: (input: PaperResetInput) => localPaperReset(input),
};

export const api: ApiClient = STATIC_MODE ? staticApi : liveApi;
