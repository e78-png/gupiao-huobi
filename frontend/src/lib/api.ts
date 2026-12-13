import type {
  CandlesPayload,
  EventsPayload,
  Health,
  NewsMarket,
  NewsPayload,
  SentimentPayload,
  SymbolsPayload,
} from "../types";
import {
  normalizeBacktest,
  normalizeOverlays,
  normalizeSignals,
  normalizeStrategies,
  normalizeTutorial,
} from "./overlays";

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

export const api = {
  health: () => getJson<Health>("/api/health"),
  symbols: () => getJson<SymbolsPayload>("/api/symbols"),
  candles: (symbol: string, interval: string, limit = 300) =>
    getJson<CandlesPayload>(
      "/api/candles?symbol=" +
        encodeURIComponent(symbol) +
        "&interval=" +
        encodeURIComponent(interval) +
        "&limit=" +
        limit,
    ),
  news: (market: NewsMarket, limit = 50) =>
    getJson<NewsPayload>("/api/news?market=" + market + "&limit=" + limit),
  sentiment: (symbol: string, limit = 30) =>
    getJson<SentimentPayload>(
      "/api/sentiment?symbol=" + encodeURIComponent(symbol) + "&limit=" + limit,
    ),
  events: (query = "economy", limit = 100) =>
    getJson<EventsPayload>(
      "/api/events?query=" + encodeURIComponent(query) + "&limit=" + limit,
    ),

  /* 投資策略與圖表疊加（2026-12-13 規格） */
  strategies: async () =>
    normalizeStrategies(await getJson<unknown>("/api/strategies")),
  signals: async (symbol: string, strategy?: string) =>
    normalizeSignals(
      await getJson<unknown>(
        "/api/signals?symbol=" +
          encodeURIComponent(symbol) +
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
  backtest: async (symbol: string, strategy: string, interval: string, limit = 300) =>
    normalizeBacktest(
      await getJson<unknown>(
        "/api/backtest?symbol=" +
          encodeURIComponent(symbol) +
          "&strategy=" +
          encodeURIComponent(strategy) +
          "&interval=" +
          encodeURIComponent(interval) +
          "&limit=" +
          limit,
      ),
    ),
};
