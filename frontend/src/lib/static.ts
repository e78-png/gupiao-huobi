/**
 * GitHub Pages 版（靜態快照）的資料層。
 *
 * Pages 版沒有後端 API：資料由 GitHub Actions 排程抓取後寫成 JSON，
 * 前端改讀這些 JSON。**JSON 的形狀與 /api/… 完全一致**，所以正規化層不用改。
 *
 * 規則：
 * - 抓不到快照檔就丟錯（介面顯示「尚未提供」＋原因），絕不以假資料頂替。
 * - 快照不進任何快取（service worker 對 /data/ 一律 network-only），
 *   離線時抓不到就顯示離線／資料時間，不會看到舊資料卻以為是即時。
 */
import type {
  BacktestPayload,
  EventsPayload,
  Health,
  NewsMarket,
  NewsPayload,
  SentimentPayload,
  StrategiesPayload,
  StrategyTutorial,
  SymbolsPayload,
} from "../types";

/** 是否為 Pages 靜態版（建置時以 VITE_STATIC_DATA=1 開啟）。 */
export const STATIC_MODE = import.meta.env.VITE_STATIC_DATA === "1";

/** 快照 JSON 的根路徑（GitHub Pages 部署在子路徑時用相對路徑）。 */
export const DATA_BASE = (import.meta.env.VITE_DATA_BASE ?? "./data").replace(/\/+$/, "");

export interface StaticMeta {
  generated_at?: number;
  started_at?: number;
  duration_ms?: number;
  mode?: string;
  update_interval_minutes?: number;
  note?: string;
  disclaimer?: string;
  markets?: Record<string, unknown>;
  sources?: Record<string, { status?: string; detail?: string }>;
  counts?: Record<string, unknown>;
  symbols?: Record<
    string,
    {
      code?: string;
      symbol?: string;
      name?: string;
      market?: string;
      exchange?: string;
      exchange_label?: string;
      category?: string;
      category_label?: string;
      industry_code?: string;
      industry?: string;
      etf_type?: string;
    }[]
  >;
  intervals?: Record<string, string[]>;
  watchlist?: Record<string, Record<string, unknown>[]>;
  strategies?: unknown[];
  [key: string]: unknown;
}

export async function fetchData(path: string): Promise<Record<string, unknown>> {
  const url = DATA_BASE + path;
  let response: Response;
  try {
    response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
  } catch (error) {
    throw new Error(
      "無法取得靜態快照（離線或檔案不存在）：" + path + "　" + String(error),
    );
  }
  if (!response.ok) {
    throw new Error("靜態快照不存在（HTTP " + response.status + "）：" + path);
  }
  return (await response.json()) as Record<string, unknown>;
}

export interface StaticCatalog {
  generated_at?: number;
  counts?: Record<string, number>;
  note?: string;
  markets?: Record<
    string,
    {
      meta?: Record<string, unknown>;
      items?: Record<string, unknown>[];
    }
  >;
}

let catalogPromise: Promise<StaticCatalog> | null = null;

/** 讀取完整市場目錄（catalog.json；靜態版搜尋用）。 */
export function loadCatalog(): Promise<StaticCatalog> {
  if (!catalogPromise) {
    catalogPromise = fetchData("/catalog.json").then((data) => data as StaticCatalog);
  }
  return catalogPromise;
}

let metaPromise: Promise<StaticMeta> | null = null;

/** 讀取快照的 meta.json（市場狀態、來源狀態、資料時間、更新頻率）。 */
export function loadMeta(): Promise<StaticMeta> {
  if (!metaPromise) {
    metaPromise = fetchData("/meta.json").then((data) => data as StaticMeta);
  }
  return metaPromise;
}

const fileCache = new Map<string, Promise<Record<string, unknown>>>();

/** 讀取單一標的的快照檔。 */
export function loadSymbolFile(symbol: string): Promise<Record<string, unknown>> {
  const key = symbol.toUpperCase();
  let promise = fileCache.get(key);
  if (!promise) {
    promise = fetchData("/symbol/" + encodeURIComponent(key) + ".json");
    fileCache.set(key, promise);
  }
  return promise;
}

export type { Health, SymbolsPayload, NewsPayload, SentimentPayload, EventsPayload, StrategiesPayload, BacktestPayload, StrategyTutorial, NewsMarket };
