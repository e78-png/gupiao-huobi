import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import type { Quote } from "../types";

type Listener = () => void;

let quotes: Record<string, Quote> = {};
const allListeners = new Set<Listener>();
const symbolListeners = new Map<string, Set<Listener>>();

function subscribeAll(listener: Listener): () => void {
  allListeners.add(listener);
  return () => {
    allListeners.delete(listener);
  };
}

function subscribeSymbol(symbol: string | null | undefined, listener: Listener): () => void {
  if (!symbol) return () => {};
  let set = symbolListeners.get(symbol);
  if (!set) {
    set = new Set();
    symbolListeners.set(symbol, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) symbolListeners.delete(symbol);
  };
}

function getQuotes(): Record<string, Quote> {
  return quotes;
}

/** 初始清單帶的報價先寫進 store，之後 SSE 推播只要更新有變的標的 */
export function seedLiveQuotes(list: Quote[]): void {
  if (list.length === 0) return;
  const next = { ...quotes };
  let changed = false;
  list.forEach((quote) => {
    if (quote && quote.symbol) {
      next[quote.symbol] = quote;
      changed = true;
    }
  });
  if (changed) quotes = next;
}

/**
 * SSE 高頻報價只更新這個外部 store，不進 App 的 state。
 * 榜單每一列、目前標的報價各自訂閱自己的代號，其他標的跳動不會重畫整個頁面。
 */
export function publishQuote(quote: Quote): void {
  if (!quote || !quote.symbol) return;
  quotes = { ...quotes, [quote.symbol]: quote };
  allListeners.forEach((listener) => listener());
  symbolListeners.get(quote.symbol)?.forEach((listener) => listener());
}

export function useLiveQuote(symbol: string | null | undefined): Quote | null {
  const subscribe = useCallback(
    (listener: Listener) => subscribeSymbol(symbol, listener),
    [symbol],
  );
  const getSnapshot = useCallback(
    () => (symbol ? quotes[symbol] ?? null : null),
    [symbol],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 需要整份市場報價快照時才訂閱（例如自選清單依漲跌排序）；enabled=false 時不隨報價重畫 */
export function useLiveQuotes(enabled = true): Record<string, Quote> {
  const subscribe = useCallback(
    (listener: Listener) => (enabled ? subscribeAll(listener) : () => {}),
    [enabled],
  );
  return useSyncExternalStore(subscribe, getQuotes, getQuotes);
}

/**
 * 大畫面的整份報價快照：每 intervalMs 才同步一次。
 * 總覽有數百個磚、模擬交易有數百個選項，跟著每秒十幾次推播重畫會把主執行緒吃滿；
 * 改成固定節奏更新，畫面仍是即時報價但重畫次數降到每秒一次。
 */
export function useLiveQuotesBatched(intervalMs = 1000): Record<string, Quote> {
  const [snapshot, setSnapshot] = useState<Record<string, Quote>>(getQuotes);
  useEffect(() => {
    const sync = () => setSnapshot((prev) => (prev === quotes ? prev : quotes));
    sync();
    const timer = window.setInterval(sync, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return snapshot;
}
