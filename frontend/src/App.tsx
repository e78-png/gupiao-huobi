import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { TopBar } from "./components/layout/TopBar";
import { CandleChart } from "./components/panels/CandleChart";
import { EventMapPanel } from "./components/panels/EventMapPanel";
import { NewsPanel } from "./components/panels/NewsPanel";
import { OverlayList } from "./components/panels/OverlayList";
import { QuoteCard } from "./components/panels/QuoteCard";
import { SentimentPanel } from "./components/panels/SentimentPanel";
import { StrategyPanel } from "./components/panels/StrategyPanel";
import { StrategyTutorial } from "./components/panels/StrategyTutorial";
import { Watchlist, itemSymbol } from "./components/panels/Watchlist";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./components/ui/card";
import { API_BASE, api } from "./lib/api";
import { buildOverlayView } from "./lib/annotations";
import { STATIC_MODE, loadMeta, type StaticMeta } from "./lib/static";
import { CURRENT_VERSION, checkLatestRelease, type VersionResult } from "./lib/version";
import { cn } from "./lib/utils";
import { formatDateTime } from "./lib/format";
import type {
  Bar,
  ConnState,
  EventsPayload,
  Health,
  Indicators,
  MarketKey,
  NewsMarket,
  NewsPayload,
  OverlaysPayload,
  Quote,
  SentimentPayload,
  Strategy,
  StrategyTutorial as StrategyTutorialPayload,
  SymbolsPayload,
} from "./types";

/** 僅在 /api/health 尚未回應時使用的市場名稱；正式標籤一律取自後端 markets[].label */
const MARKET_FALLBACK: Record<MarketKey, string> = {
  twse: "台股",
  us: "美股",
  crypto: "加密",
};

const NEWS_MARKET: Record<MarketKey, NewsMarket | null> = {
  twse: "tw",
  us: "us",
  crypto: null,
};

const NEWS_TITLE: Record<NewsMarket, string> = {
  tw: "台股新聞",
  us: "美股新聞",
};

const MARKET_ORDER: MarketKey[] = ["twse", "us", "crypto"];

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  const [market, setMarket] = useState<MarketKey>("twse");
  const [symbols, setSymbols] = useState<SymbolsPayload | null>(null);
  const [selected, setSelected] = useState<Record<MarketKey, string>>({
    twse: "",
    us: "",
    crypto: "",
  });
  const [intervals, setIntervals] = useState<Record<MarketKey, string>>({
    twse: "1d",
    us: "1d",
    crypto: "1d",
  });
  const [candles, setCandles] = useState<{
    bars: Bar[];
    indicators: Indicators | null;
    quote: Quote | null;
  } | null>(null);
  const [candlesError, setCandlesError] = useState<string | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [conn, setConn] = useState<ConnState>("connecting");
  const [news, setNews] = useState<NewsPayload | null>(null);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [sentiment, setSentiment] = useState<SentimentPayload | null>(null);
  const [sentimentError, setSentimentError] = useState<string | null>(null);
  const [events, setEvents] = useState<EventsPayload | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);

  /* Pages 靜態版：快照的 meta（資料時間、更新頻率、來源狀態）與離線狀態 */
  const [staticMeta, setStaticMeta] = useState<StaticMeta | null>(null);
  const [offline, setOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  const [version, setVersion] = useState<VersionResult>({
    state: "checking",
    latest: null,
    url: null,
    publishedAt: null,
    message: null,
  });

  /* 投資策略與圖表疊加 */
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [strategiesError, setStrategiesError] = useState<string | null>(null);
  const [strategiesLoading, setStrategiesLoading] = useState(true);
  const [strategiesUpdatedAt, setStrategiesUpdatedAt] = useState<number | null>(null);
  const [activeStrategies, setActiveStrategies] = useState<string[]>([]);
  // 使用者自己調整過開關後，就不再自動套用預設（避免蓋掉使用者的選擇）
  const strategiesTouched = useRef(false);
  const [overlays, setOverlays] = useState<OverlaysPayload | null>(null);
  const [overlaysError, setOverlaysError] = useState<string | null>(null);
  const [overlaysLoading, setOverlaysLoading] = useState(false);
  const [hoveredAnnotationId, setHoveredAnnotationId] = useState<string | null>(null);

  /* 策略套用到圖表時的轉場動畫（token 每次套用遞增） */
  const [pulse, setPulse] = useState<{ strategyId: string; token: number } | null>(null);
  const pulseToken = useRef(0);

  /* 動效：尊重使用者的 prefers-reduced-motion，也可以手動關閉 */
  const [motionEnabled, setMotionEnabled] = useState(() => {
    if (typeof window === "undefined") return true;
    const saved = window.localStorage.getItem("gupiao-huobi:motion");
    if (saved === "off") return false;
    if (saved === "on") return true;
    return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  /* 教學模式 */
  const [tutorialStrategyId, setTutorialStrategyId] = useState<string | null>(null);
  const [tutorial, setTutorial] = useState<StrategyTutorialPayload | null>(null);
  const [tutorialLoading, setTutorialLoading] = useState(false);
  const [tutorialError, setTutorialError] = useState<string | null>(null);
  const [tutorialStep, setTutorialStep] = useState(0);

  const items = symbols?.[market] ?? [];
  const currentSymbol = selected[market];
  const currentItem = items.find((item) => itemSymbol(item) === currentSymbol) ?? null;
  const quote = candles?.quote ?? currentItem?.quote ?? null;
  const intervalOptions = symbols?.intervals?.[market] ?? ["1d"];
  const newsMarket = NEWS_MARKET[market];

  const marketRef = useRef(market);
  const symbolRef = useRef(selected);
  marketRef.current = market;
  symbolRef.current = selected;

  const applyQuote = useCallback((quote: Quote) => {
    setSymbols((prev) => {
      if (!prev) return prev;
      let changed = false;
      const next: SymbolsPayload = { ...prev };
      MARKET_ORDER.forEach((key) => {
        const list = prev[key] ?? [];
        const index = list.findIndex((item) => itemSymbol(item) === quote.symbol);
        if (index >= 0) {
          const copy = list.slice();
          copy[index] = { ...copy[index], quote };
          next[key] = copy;
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, []);

  /* 初始載入：標的清單 */
  useEffect(() => {
    let alive = true;
    api
      .symbols()
      .then((data) => {
        if (!alive) return;
        setSymbols(data);
        setSelected((prev) => {
          const next = { ...prev };
          MARKET_ORDER.forEach((key) => {
            if (next[key]) return;
            const first = (data[key] ?? [])[0];
            if (first) next[key] = itemSymbol(first);
          });
          return next;
        });
      })
      .catch((error) => {
        if (alive) setFatal(message(error));
      });
    return () => {
      alive = false;
    };
  }, []);

  /* 後端連線狀態 */
  useEffect(() => {
    let alive = true;
    const load = () => {
      api
        .health()
        .then((data) => {
          if (!alive) return;
          setHealth(data);
          setConn(STATIC_MODE ? "scheduled" : "live");
        })
        .catch(() => {
          if (alive) setConn("offline");
        });
    };
    void load();
    const timer = setInterval(load, STATIC_MODE ? 300000 : 15000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  /* Pages 靜態版：讀快照 meta（資料時間、更新頻率、來源狀態） */
  useEffect(() => {
    if (!STATIC_MODE) return;
    let alive = true;
    loadMeta()
      .then((meta) => {
        if (alive) setStaticMeta(meta);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  /* 離線狀態：離線時要明確說出來，不讓舊資料看起來像即時 */
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  /* 版本更新檢查：有新版／已是最新／查詢失敗三種狀態分開處理。
     載入時自動檢查一次，另外提供「重新檢查」按鈕讓使用者隨時再查。 */
  const runVersionCheck = useCallback(() => {
    setVersion({ state: "checking", latest: null, url: null, publishedAt: null, message: null });
    checkLatestRelease()
      .then((result) => setVersion(result))
      .catch(() =>
        setVersion({
          state: "failed",
          latest: null,
          url: null,
          publishedAt: null,
          message: "查詢 GitHub Releases 失敗",
        }),
      );
  }, []);

  useEffect(() => {
    runVersionCheck();
  }, [runVersionCheck]);

  /* SSE：報價即時更新，新聞／情緒／事件用事件觸發重抓 */
  useEffect(() => {
    // Pages 靜態版沒有後端長連線；資料由排程快照提供，不開 EventSource。
    if (STATIC_MODE) return;
    let source: EventSource | null = null;
    try {
      source = new EventSource(API_BASE + "/api/stream");
    } catch {
      setConn("offline");
      return;
    }

    source.addEventListener("hello", () => setConn("live"));
    source.addEventListener("quote", (event) => {
      try {
        applyQuote(JSON.parse((event as MessageEvent).data) as Quote);
      } catch {
        /* 忽略壞掉的 payload */
      }
    });
    source.addEventListener("news", () => {
      const target = NEWS_MARKET[marketRef.current];
      if (!target) return;
      api
        .news(target)
        .then((data) => setNews(data))
        .catch(() => undefined);
    });
    source.addEventListener("sentiment", () => {
      if (marketRef.current !== "us") return;
      const symbol = symbolRef.current.us;
      if (!symbol) return;
      api
        .sentiment(symbol)
        .then((data) => setSentiment(data))
        .catch(() => undefined);
    });
    source.addEventListener("events", () => {
      api
        .events()
        .then((data) => setEvents(data))
        .catch(() => undefined);
    });
    source.onerror = () => setConn("offline");

    return () => {
      source?.close();
    };
  }, [applyQuote]);

  /* K 線 */
  useEffect(() => {
    const symbol = selected[market];
    if (!symbol) return;
    let alive = true;
    setCandlesError(null);
    api
      .candles(symbol, intervals[market])
      .then((data) => {
        if (!alive) return;
        setCandles({
          bars: data.bars ?? [],
          indicators: data.indicators ?? null,
          quote: data.quote ?? null,
        });
        if (data.quote) applyQuote(data.quote);
      })
      .catch((error) => {
        if (!alive) return;
        setCandles(null);
        setCandlesError(message(error));
      });
    return () => {
      alive = false;
    };
  }, [market, selected, intervals, applyQuote]);

  /* 新聞 */
  useEffect(() => {
    const target = NEWS_MARKET[market];
    if (!target) {
      setNews(null);
      setNewsError(null);
      return;
    }
    let alive = true;
    setNewsError(null);
    api
      .news(target)
      .then((data) => {
        if (alive) setNews(data);
      })
      .catch((error) => {
        if (alive) {
          setNews(null);
          setNewsError(message(error));
        }
      });
    return () => {
      alive = false;
    };
  }, [market]);

  /* 社群情緒（美股） */
  useEffect(() => {
    if (market !== "us") {
      setSentiment(null);
      setSentimentError(null);
      return;
    }
    const symbol = selected.us;
    if (!symbol) return;
    let alive = true;
    setSentimentError(null);
    api
      .sentiment(symbol)
      .then((data) => {
        if (alive) setSentiment(data);
      })
      .catch((error) => {
        if (alive) {
          setSentiment(null);
          setSentimentError(message(error));
        }
      });
    return () => {
      alive = false;
    };
  }, [market, selected]);

  /* 策略清單（靜態規則＋出處；不含任何績效數字） */
  useEffect(() => {
    let alive = true;
    setStrategiesLoading(true);
    api
      .strategies()
      .then((data) => {
        if (!alive) return;
        setStrategies(data.strategies);
        setStrategiesUpdatedAt(data.updatedAt);
        setStrategiesError(null);
        setStrategiesLoading(false);
        // 預設就開啟可用的策略（尚未建置的那兩個不開），
        // 讓使用者一進來就能在圖上看到判讀結果。
        if (!strategiesTouched.current) {
          const available = data.strategies
            .filter((item) => item.signalAvailable)
            .map((item) => item.id);
          setActiveStrategies(available);
        }
      })
      .catch((error) => {
        if (!alive) return;
        setStrategies([]);
        setStrategiesError(message(error));
        setStrategiesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  /* 圖表疊加標註（依目前標的與週期） */
  useEffect(() => {
    const symbol = selected[market];
    if (!symbol) return;
    let alive = true;
    setOverlaysLoading(true);
    setOverlaysError(null);
    api
      .overlays(symbol, intervals[market])
      .then((data) => {
        if (!alive) return;
        setOverlays(data);
        setOverlaysLoading(false);
      })
      .catch((error) => {
        if (!alive) return;
        setOverlays(null);
        setOverlaysError(message(error));
        setOverlaysLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [market, selected, intervals]);

  /* 教學內容：依實際 K 線算出最後一步的訊號與價位 */
  useEffect(() => {
    if (!tutorialStrategyId || !currentSymbol) {
      setTutorial(null);
      return;
    }
    let alive = true;
    setTutorialLoading(true);
    setTutorialError(null);
    setTutorialStep(0);
    api
      .tutorial(currentSymbol, tutorialStrategyId, intervals[market])
      .then((data) => {
        if (!alive) return;
        setTutorial(data);
        setTutorialLoading(false);
      })
      .catch((error) => {
        if (!alive) return;
        setTutorial(null);
        setTutorialError(message(error));
        setTutorialLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tutorialStrategyId, currentSymbol, intervals[market]]);

  /* 教學目前這一步要強化的圖上標註 */
  const chartHighlight = useMemo(() => {
    const focus = tutorial?.steps[tutorialStep]?.focus;
    if (!focus) return null;
    return {
      strategyId: focus.strategyId,
      annotationId: focus.annotationId,
    };
  }, [tutorial, tutorialStep]);

  /* 全球事件地圖 */
  useEffect(() => {
    let alive = true;
    api
      .events()
      .then((data) => {
        if (alive) setEvents(data);
      })
      .catch((error) => {
        if (alive) {
          setEvents(null);
          setEventsError(message(error));
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  /* 策略 id → 名稱（圖上標註要標出是哪一个策略產生的） */
  const strategyNames = useMemo(() => {
    const map: Record<string, string> = {};
    strategies.forEach((strategy) => {
      map[strategy.id] = strategy.name;
    });
    return map;
  }, [strategies]);

  const strategyLookup = useMemo(() => {
    return (id: string): string | null => strategyNames[id] ?? null;
  }, [strategyNames]);

  const annotations = useMemo(
    () => buildOverlayView(overlays, activeStrategies, strategyLookup).annotations,
    [overlays, activeStrategies, strategyLookup],
  );

  const toggleStrategy = useCallback(
    (id: string) => {
      strategiesTouched.current = true;
      const wasOn = activeStrategies.includes(id);
      if (!wasOn) {
        // 套用時讓圖上那組標註短暫發光，形成「套用到圖表」的轉場
        pulseToken.current += 1;
        setPulse({ strategyId: id, token: pulseToken.current });
      }
      setActiveStrategies((prev) =>
        prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
      );
    },
    [activeStrategies],
  );

  /* 開啟教學：順手把這個策略套到圖表（使用者明確點了教學），並捲到 K 線圖 */
  const openTutorial = useCallback((id: string) => {
    strategiesTouched.current = true;
    setTutorialStrategyId(id);
    setTutorialStep(0);
    pulseToken.current += 1;
    setPulse({ strategyId: id, token: pulseToken.current });
    setActiveStrategies((prev) => (prev.includes(id) ? prev : [...prev, id]));
    window.setTimeout(() => {
      document.getElementById("kline-card")?.scrollIntoView({ block: "start" });
    }, 60);
  }, []);

  const closeTutorial = useCallback(() => {
    setTutorialStrategyId(null);
    setTutorial(null);
    setTutorialError(null);
    setTutorialStep(0);
  }, []);

  const toggleMotion = useCallback(() => {
    setMotionEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("gupiao-huobi:motion", next ? "on" : "off");
      } catch {
        /* localStorage 不可用時忽略：動效只是偏好，不是功能 */
      }
      return next;
    });
  }, []);

  /* 全部開啟／全部關閉（只針對後端有提供訊號的策略） */
  const setAllStrategies = useCallback((enabled: boolean) => {
    strategiesTouched.current = true;
    setActiveStrategies(
      enabled
        ? strategies.filter((item) => item.signalAvailable).map((item) => item.id)
        : [],
    );
  }, [strategies]);

  /* 市場可用性與延遲說明一律取自 /api/health */
  const marketStatus = health?.markets?.[market];
  const marketLabel = marketStatus?.label ?? MARKET_FALLBACK[market];
  const marketDelayed = Boolean(marketStatus?.delayed);
  const marketNote = marketStatus?.note ?? null;

  return (
    <div
      className={cn("min-h-screen", tutorialStrategyId && "lg:pr-[420px]")}
      data-motion={motionEnabled ? "on" : "off"}
    >
      <TopBar market={market} onMarketChange={setMarket} conn={conn} health={health} />

      {STATIC_MODE ? (
        <div className="border-b border-line bg-ink-900 px-3 py-2 sm:px-6">
          <div className="mx-auto w-full max-w-[1600px]">
            <p className="text-[11px] leading-relaxed text-fg-3">
              <span className="font-bold text-accent">GitHub Pages 版</span>
              ：資料由 GitHub Actions 排程每 {staticMeta?.update_interval_minutes ?? "—"} 分鐘抓取一次，
              資料時間{" "}
              {formatDateTime(staticMeta?.generated_at ?? null) === "—"
                ? "尚未提供"
                : formatDateTime(staticMeta?.generated_at ?? null)}
              ；這是排程更新、不是逐筆即時，美股為每日收盤資料。
            </p>
            {staticMeta?.sources ? (
              <p className="mt-1 text-[11px] text-fg-3">
                來源狀態：{" "}
                {Object.entries(staticMeta.sources)
                  .map(
                    ([name, status]) =>
                      name +
                      "：" +
                      (status?.status === "available"
                        ? "可用"
                        : "抓不到（" + (status?.detail ?? "原因未提供") + "）"),
                  )
                  .join("　")}
              </p>
            ) : null}
            {offline ? (
              <p className="mt-1 text-[11px] font-bold text-up">
                目前離線：抓不到新的快照，畫面上的資料時間就是最後一次成功抓取的時間。
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <main className="mx-auto w-full max-w-[1600px] px-3 py-4 sm:px-6 sm:py-5">
        {fatal ? (
          <Card className="mb-4">
            <CardHeader>
              <CardTitle>後端尚未啟動</CardTitle>
              <CardDescription>{fatal}</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-fg-3">
                請在 backend 目錄啟動服務（127.0.0.1:8000）後重新整理
              </p>
            </CardContent>
          </Card>
        ) : null}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[264px_minmax(0,1fr)] lg:gap-5">
          <Watchlist
            items={items}
            selected={currentSymbol}
            marketLabel={marketLabel}
            delayed={marketDelayed}
            note={marketNote}
            onSelect={(symbol) =>
              setSelected((prev) => ({ ...prev, [market]: symbol }))
            }
          />

          <div className="flex min-w-0 flex-col gap-4">
            <QuoteCard
              item={currentItem}
              quote={quote}
              marketLabel={marketLabel}
              symbol={currentSymbol}
              delayed={marketDelayed}
              note={marketNote}
            />

            <Card className="rise" id="kline-card">
              <CardHeader className="flex-wrap gap-3">
                <div className="flex min-w-0 flex-col">
                  <CardTitle>K 線</CardTitle>
                  <CardDescription className="mono">
                    {candlesError
                      ? "載入失敗"
                      : (candles?.bars.length ?? 0) + " 根 " + intervals[market] + " K 線"}
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {intervalOptions.map((interval) => (
                    <button
                      key={interval}
                      type="button"
                      onClick={() =>
                        setIntervals((prev) => ({ ...prev, [market]: interval }))
                      }
                      aria-pressed={intervals[market] === interval}
                      className={cn(
                        "t-fast rounded-[6px] px-3 py-1 text-xs font-medium",
                        intervals[market] === interval
                          ? "bg-ink-800 text-accent shadow-[inset_0_0_0_1px_rgba(238,240,245,0.08)]"
                          : "text-fg-3 hover:text-fg-2",
                      )}
                    >
                      {interval}
                    </button>
                  ))}
                </div>
              </CardHeader>

              <CardContent>
                {candlesError ? (
                  <p className="py-6 text-xs text-fg-3">{candlesError}</p>
                ) : candles && candles.bars.length > 0 ? (
                  <CandleChart
                    bars={candles.bars}
                    indicators={candles.indicators}
                    interval={intervals[market]}
                    overlays={overlays}
                    activeStrategies={activeStrategies}
                    strategyNames={strategyNames}
                    hoveredAnnotationId={hoveredAnnotationId}
                    highlight={chartHighlight}
                    pulse={pulse}
                    motionEnabled={motionEnabled}
                  />
                ) : (
                  <p className="py-6 text-xs text-fg-3">尚未提供</p>
                )}
              </CardContent>
            </Card>

            <OverlayList
              annotations={annotations}
              overlays={overlays}
              error={overlaysError}
              loading={overlaysLoading}
              activeCount={activeStrategies.length}
              hoveredId={hoveredAnnotationId}
              onHover={setHoveredAnnotationId}
              focusId={chartHighlight?.annotationId ?? null}
            />

            <StrategyPanel
              strategies={strategies}
              strategiesError={strategiesError}
              strategiesLoading={strategiesLoading}
              strategiesUpdatedAt={strategiesUpdatedAt}
              symbol={currentSymbol}
              interval={intervals[market]}
              active={activeStrategies}
              onToggle={toggleStrategy}
              onSetAll={setAllStrategies}
              onOpenTutorial={openTutorial}
              motionEnabled={motionEnabled}
              onToggleMotion={toggleMotion}
            />

            <div
              className={cn(
                "grid grid-cols-1 gap-4",
                market === "us" ? "xl:grid-cols-2" : "xl:grid-cols-1",
              )}
            >
              {newsMarket ? (
                <NewsPanel
                  payload={news}
                  error={newsError}
                  loading={news === null && newsError === null}
                  title={NEWS_TITLE[newsMarket]}
                />
              ) : null}

              {market === "us" ? (
                <SentimentPanel
                  payload={sentiment}
                  error={sentimentError}
                  loading={sentiment === null && sentimentError === null}
                  symbol={currentSymbol}
                />
              ) : null}
            </div>

            <EventMapPanel
              payload={events}
              error={eventsError}
              loading={events === null && eventsError === null}
            />
          </div>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-[1600px] px-3 pb-8 pt-2 sm:px-6">
        <p className="border-t border-line pt-4 text-xs text-fg-3">
          介面設計方法：
          <a
            href="https://github.com/heydamir/unslop"
            target="_blank"
            rel="noopener noreferrer"
            className="t-fast text-fg-2 hover:text-accent"
          >
            unslop
          </a>
          by Damir Sokolovsky（CC BY 4.0）· 元件出處與授權見 frontend/UI-SOURCES.md
        </p>

        {health ? (
          <p className="mono mt-1 text-[11px] text-fg-3">
            後端：{health.status} ·{" "}
            {MARKET_ORDER.map((key) => {
              const status = health.markets?.[key];
              return (
                <span key={key} className="mr-3">
                  {status?.label ?? MARKET_FALLBACK[key]}：
                  {status?.status ?? "尚未提供"}
                  {status?.delayed ? "（延遲）" : ""}
                </span>
              );
            })}
          </p>
        ) : null}

        {health?.counts ? (
          <p className="mono mt-1 text-[11px] text-fg-3">
            報價 {health.counts.quotes ?? 0} · 新聞 {health.counts.news ?? 0} · 情緒{" "}
            {health.counts.sentiment ?? 0} · 事件 {health.counts.events ?? 0}
          </p>
        ) : null}

        <p className="mono mt-1 text-[11px] text-fg-3">
          版本 {CURRENT_VERSION}　
          {version.state === "checking" ? (
            "檢查版本中…"
          ) : version.state === "up-to-date" ? (
            "已是最新版本（" + (version.latest ?? CURRENT_VERSION) + "）"
          ) : version.state === "outdated" ? (
            <>
              有新版 {version.latest ?? ""}
              {version.url ? (
                <a
                  href={version.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="t-fast ml-1 text-accent hover:underline"
                >
                  前往下載
                </a>
              ) : null}
            </>
          ) : (
            "版本檢查失敗：" + (version.message ?? "查不到 GitHub Releases")
          )}
          <button
            type="button"
            onClick={runVersionCheck}
            className="t-fast ml-2 underline decoration-dotted underline-offset-2 hover:text-accent"
          >
            重新檢查
          </button>
        </p>
      </footer>

      {tutorialStrategyId ? (
        <StrategyTutorial
          payload={tutorial}
          loading={tutorialLoading}
          error={tutorialError}
          stepIndex={tutorialStep}
          onStepChange={setTutorialStep}
          onClose={closeTutorial}
          motionEnabled={motionEnabled}
        />
      ) : null}
    </div>
  );
}
