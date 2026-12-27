import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { TopBar } from "./components/layout/TopBar";
import { MarketMenu } from "./components/layout/MarketMenu";
import { TabBar, TABS, type AppTab } from "./components/layout/TabBar";
import { GuidedTour, TOUR_STEPS } from "./components/layout/GuidedTour";
import { PaperTradingPanel } from "./components/panels/PaperTradingPanel";
import { CandleChart, type ChartExtraSeries } from "./components/panels/CandleChart";
import { EventMapPanel } from "./components/panels/EventMapPanel";
import { NewsPanel } from "./components/panels/NewsPanel";
import { ReadingPanel } from "./components/panels/ReadingPanel";
import { OverlayList } from "./components/panels/OverlayList";
import { QuoteCard, QuoteDetail, QuoteSummary } from "./components/panels/QuoteCard";
import { SentimentPanel } from "./components/panels/SentimentPanel";
import { PortfolioPanel } from "./components/panels/PortfolioPanel";
import { ScreenerPanel } from "./components/panels/ScreenerPanel";
import { StrategyPanel } from "./components/panels/StrategyPanel";
import { TutorialWorkbench } from "./components/panels/TutorialWorkbench";
import { Watchlist, itemSymbol } from "./components/panels/Watchlist";
import { LiveSelectedQuote } from "./components/panels/LiveQuote";
import { AnalysisPanel } from "./components/panels/AnalysisPanel";
import { BacktestPanel } from "./components/panels/BacktestPanel";
import { ChartControls } from "./components/panels/ChartControls";
import { IndicatorDetailTable } from "./components/panels/IndicatorDetailTable";
import { MacroPanel } from "./components/panels/MacroPanel";
import { SecFilingsPanel } from "./components/panels/SecFilingsPanel";
import { OverviewPanel } from "./components/panels/OverviewPanel";
import { GlobalFlowCard, TwFlowCard } from "./components/panels/FlowPanel";
import { FundamentalsPanel } from "./components/panels/FundamentalsPanel";
import { SettingsPanel } from "./components/panels/SettingsPanel";
import { AgentPanel } from "./components/panels/AgentPanel";
import { StickyNotesPanel } from "./components/panels/StickyNotesPanel";
import { WorldSummaryPanel } from "./components/panels/WorldSummaryPanel";
import { ShortcutHelp } from "./components/layout/ShortcutHelp";
import {
  hasStoredSettings,
  loadSettings,
  mergeSettings,
  pullSettingsFromBackend,
  saveSettings,
  syncSettingsToBackend,
  type AppSettings,
} from "./lib/settings";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "./components/ui/card";
import { API_BASE, api } from "./lib/api";
import { buildOverlayView } from "./lib/annotations";
import { applyLiveQuote } from "./lib/realtime";
import { STATIC_MODE, loadMeta, type StaticMeta } from "./lib/static";
import { useReadLater } from "./lib/read-later";
import { publishQuote, seedLiveQuotes } from "./lib/live-quotes";
import { CURRENT_VERSION, checkLatestRelease, type VersionResult } from "./lib/version";
import { cn } from "./lib/utils";
import { formatDateTime } from "./lib/format";
import type {
  Bar,
  ConnState,
  EventsPayload,
  Health,
  Indicators,
  ListItem,
  MarketKey,
  NewsMarket,
  NewsPayload,
  OverlaysPayload,
  Quote,
  SentimentPayload,
  Strategy,
  SymbolsPayload,
} from "./types";

/** 僅在 /api/health 尚未回應時使用的市場名稱；正式標籤一律取自後端 markets[].label */
const MARKET_FALLBACK: Record<MarketKey, string> = {
  twse: "台股",
  us: "美股",
  crypto: "加密",
  gold: "黃金",
};

const NEWS_MARKET: Record<MarketKey, NewsMarket | null> = {
  twse: "tw",
  us: "us",
  crypto: null,
  gold: null,
};

const NEWS_TITLE: Record<NewsMarket, string> = {
  tw: "台股新聞",
  us: "美股新聞",
};

const MARKET_ORDER: MarketKey[] = ["twse", "us", "crypto", "gold"];

/** 頁尾顯示的市場狀態順序（含黃金；不同於上方自動輪替用的 MARKET_ORDER） */
const FOOTER_MARKETS: MarketKey[] = ["twse", "us", "crypto", "gold"];

/** 教學頁的免責聲明（與策略面板、逐步教學一致） */
const TUTORIAL_DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

/** 可收合的面板外框（桌機看盤工作站用）。 */
function Panel({
  title,
  panelKey,
  open,
  onToggle,
  children,
  className,
  bare,
  hideHeaderOnMobile,
}: {
  title: string;
  panelKey: string;
  open: boolean;
  onToggle: (key: string) => void;
  children: ReactNode;
  className?: string;
  /** true＝外層不加邊框（內部元件自己就是卡片） */
  bare?: boolean;
  /** 手機精簡：xl 以下不顯示面板標題列（內容自己看得到是什麼） */
  hideHeaderOnMobile?: boolean;
}) {
  return (
    <section
      className={cn(
        "min-w-0",
        bare ? "" : "rounded-panel border border-line bg-ink-900",
        className,
      )}
    >
      <header
        className={cn(
          "flex items-center justify-between gap-2 border-b border-line px-3 py-1.5",
          hideHeaderOnMobile && "hidden xl:flex",
        )}
      >
        <h2 className="text-label font-bold text-fg-3">{title}</h2>
        <button
          type="button"
          onClick={() => onToggle(panelKey)}
          aria-expanded={open}
          className="t-fast rounded-[6px] px-1.5 py-0.5 text-label text-fg-3 hover:text-fg-2"
        >
          {open ? "收合" : "展開"}
        </button>
      </header>
      {open ? <div className="min-w-0">{children}</div> : null}
    </section>
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function App() {
  /* 使用者自訂設定：localStorage ＋ 後端 SQLite，兩邊都會記住 */
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [market, setMarket] = useState<MarketKey>(() => {
    const wanted = settings.defaults.market;
    return MARKET_ORDER.includes(wanted as MarketKey) ? (wanted as MarketKey) : "twse";
  });
  /* 資料重抓計數：切換標的或週期後，分析／回測等面板重新計算 */
  const [refreshKey, setRefreshKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutOpen, setShortcutOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(true);
  /* 主要分頁：一次只顯示一頁，可使用者在設定裡指定的預設分頁 */
  const [tab, setTab] = useState<AppTab>(() => {
    const wanted = settings.defaults.tab;
    return TABS.some((item) => item.key === wanted) ? (wanted as AppTab) : "overview";
  });
  const readLater = useReadLater();
  /* 手機：標的清單改由底部面板開啟（拇指可及） */
  const [symbolSheetOpen, setSymbolSheetOpen] = useState(false);
  /* 手機：圖表控制列預設收合，避免長控制列把圖表擠出首屏 */
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);
  const [symbols, setSymbols] = useState<SymbolsPayload | null>(null);
  /** 從市場目錄搜尋選取、但不在自選清單內的標的中繼資料（key＝market:symbol） */
  const [pickedItems, setPickedItems] = useState<Record<string, ListItem>>({});
  const [selected, setSelected] = useState<Record<MarketKey, string>>({
    twse: "",
    us: "",
    crypto: "",
    gold: "",
  });
  const [intervals, setIntervals] = useState<Record<MarketKey, string>>(() => ({
    twse: settings.chart.intervals.twse || "1d",
    us: settings.chart.intervals.us || "1d",
    crypto: settings.chart.intervals.crypto || "1d",
    gold: settings.chart.intervals.gold || "1d",
  }));
  const [candles, setCandles] = useState<{
    symbol: string;
    bars: Bar[];
    indicators: Indicators | null;
    quote: Quote | null;
  } | null>(null);
  const [candlesError, setCandlesError] = useState<string | null>(null);
  /** K 線重抓計數：SSE 的 candles 事件與定時器都會推到它 */
  const [candlesTick, setCandlesTick] = useState(0);
  const [health, setHealth] = useState<Health | null>(null);
  const [conn, setConn] = useState<ConnState>("connecting");
  const [news, setNews] = useState<NewsPayload | null>(null);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [sentiment, setSentiment] = useState<SentimentPayload | null>(null);
  const [sentimentError, setSentimentError] = useState<string | null>(null);
  const [events, setEvents] = useState<EventsPayload | null>(null);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [eventCategory, setEventCategory] = useState("economy");
  /** SSE 回呼綁定時只建立一次，靠 ref 拿目前選到的事件分類 */
  const eventCategoryRef = useRef("economy");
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
  const [strategyCategories, setStrategyCategories] = useState<string[]>([]);
  const [strategiesError, setStrategiesError] = useState<string | null>(null);
  const [strategiesLoading, setStrategiesLoading] = useState(true);
  const [strategiesUpdatedAt, setStrategiesUpdatedAt] = useState<number | null>(null);
  const [activeStrategies, setActiveStrategies] = useState<string[]>(
    () => settings.strategies.active,
  );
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

  /* 教學模式：獨立視圖，不動主圖的預設顯示 */
  const [tutorialStrategyId, setTutorialStrategyId] = useState<string | null>(null);
  /* 手把手導覽：高光特寫＋黑色遮罩，逐步帶看每個重點 */
  const [guidedOpen, setGuidedOpen] = useState(false);

  /* 手機標的底部面板：還能不能往下滑（只用來決定提示文字，不影響版面） */
  const [sheetHint, setSheetHint] = useState(false);
  const sheetScrollRef = useRef<HTMLDivElement | null>(null);
  const updateSheetHint = useCallback(() => {
    const el = sheetScrollRef.current;
    if (!el) return;
    setSheetHint(el.scrollHeight - el.scrollTop - el.clientHeight > 12);
  }, []);
  useEffect(() => {
    if (!symbolSheetOpen) {
      setSheetHint(false);
      return;
    }
    const timer = window.setTimeout(updateSheetHint, 180);
    return () => window.clearTimeout(timer);
  }, [symbolSheetOpen, updateSheetHint]);

  const items = symbols?.[market] ?? [];
  const currentSymbol = selected[market];
  const currentItem =
    items.find((item) => itemSymbol(item) === currentSymbol) ??
    pickedItems[`${market}:${currentSymbol}`] ??
    null;
  const symbolIntervals = symbols?.intervals;
  const intervalOptions = symbolIntervals?.[market] ?? ["1d"];
  const quoteFallback = candles?.quote ?? currentItem?.quote ?? null;
  const newsMarket = NEWS_MARKET[market];

  const marketRef = useRef(market);
  const symbolRef = useRef(selected);
  const settingsRef = useRef(settings);
  const intervalsRef = useRef(intervals);
  const candlesErrorRef = useRef(candlesError);
  marketRef.current = market;
  symbolRef.current = selected;
  settingsRef.current = settings;
  intervalsRef.current = intervals;
  candlesErrorRef.current = candlesError;

  /* 初始載入：標的清單 */
  useEffect(() => {
    let alive = true;
    api
      .symbols()
      .then((data) => {
        if (!alive) return;
        seedLiveQuotes(
          MARKET_ORDER.flatMap((key) =>
            (data[key] ?? []).map((item) => item.quote).filter((quote): quote is Quote => Boolean(quote)),
          ),
        );
        setSymbols(data);
        setSelected((prev) => {
          const next = { ...prev };
          const defaults = settingsRef.current.defaults;
          MARKET_ORDER.forEach((key) => {
            if (next[key]) return;
            const list = data[key] ?? [];
            const preferred =
              key === defaults.market && defaults.symbol
                ? list.find((item) => itemSymbol(item) === defaults.symbol)
                : undefined;
            const first = preferred ?? list[0];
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
    setVersion({
      state: "checking",
      latest: null,
      url: null,
      publishedAt: null,
      message: null,
      checkedAt: null,
      stale: false,
      fromCache: false,
    });
    // 6 小時內用快取、60 秒內重複點不會再打 GitHub；失敗才有機會顯示上次結果
    checkLatestRelease()
      .then((result) => setVersion(result))
      .catch(() =>
        setVersion({
          state: "failed",
          latest: null,
          url: null,
          publishedAt: null,
          message: "目前無法連到 GitHub，稍後再試",
          checkedAt: Date.now(),
          stale: false,
          fromCache: false,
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
        publishQuote(JSON.parse((event as MessageEvent).data) as Quote);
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
        .events(eventCategoryRef.current)
        .then((data) => setEvents(data))
        .catch(() => undefined);
    });
    // 後端排程把新的 K 線寫進資料庫時會廣播，圖表立刻跟著重算。
    // 只理目前選到的那一檔與週期；其他市場／標的的廣播不要一直重抓整頁 K 線。
    source.addEventListener("candles", (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          symbol?: string;
          interval?: string;
        };
        const currentMarket = marketRef.current;
        if (!payload.symbol || payload.symbol !== symbolRef.current[currentMarket]) return;
        if (payload.interval && payload.interval !== intervalsRef.current[currentMarket]) return;
        setCandlesTick((tick) => tick + 1);
      } catch {
        /* 忽略壞掉的 payload */
      }
    });
    source.onerror = () => setConn("offline");

    return () => {
      source?.close();
    };
  }, []);

  /* K 線 */
  useEffect(() => {
    const symbol = selected[market];
    if (!symbol) return;
    let alive = true;
    if (candlesErrorRef.current !== null) setCandlesError(null);
    api
      .candles(
        symbol,
        intervals[market],
        300,
        settings.indicators.maPeriods,
        settings.indicators.rsiPeriod,
      )
      .then((data) => {
        if (!alive) return;
        setCandles({
          symbol,
          bars: data.bars ?? [],
          indicators: data.indicators ?? null,
          quote: data.quote ?? null,
        });
        if (data.quote) publishQuote(data.quote);
      })
      .catch((error) => {
        if (!alive) return;
        setCandles(null);
        setCandlesError(message(error));
      });
    return () => {
      alive = false;
    };
  }, [
    market,
    selected,
    intervals,
    settings.indicators.maPeriods,
    settings.indicators.rsiPeriod,
    candlesTick,
  ]);

  /* K 線保底重抓：SSE 斷線或後端排程還沒跑到時，依設定頻率補抓 */
  useEffect(() => {
    if (!settings.data.autoRefresh) return;
    const seconds = Math.max(5, settings.data.refreshSeconds);
    const timer = window.setInterval(() => setCandlesTick((tick) => tick + 1), seconds * 1000);
    return () => window.clearInterval(timer);
  }, [settings.data.autoRefresh, settings.data.refreshSeconds]);

  /* 設定裡改各市場預設週期時同步到目前週期；該市場不支援的值退回第一個可用週期。
     只依賴 symbols.intervals，避免高頻報價或其他 symbols 欄位變動時白跑迴圈；
     passive effect 內只在真的有變時才 setState，避免多餘排程。 */
  useEffect(() => {
    const prev = intervalsRef.current;
    const next: Record<MarketKey, string> = { ...prev };
    let changed = false;
    for (const key of MARKET_ORDER) {
      const allowed = symbolIntervals?.[key];
      const wanted = settings.chart.intervals[key] || "1d";
      const valid =
        allowed && allowed.length > 0 && !allowed.includes(wanted) ? allowed[0] : wanted;
      if (valid && next[key] !== valid) {
        next[key] = valid;
        changed = true;
      }
    }
    if (changed) setIntervals(next);
  }, [settings.chart.intervals, symbolIntervals]);

  /* 設定面板增刪已套用策略時，同步回圖表疊加狀態 */
  const activeStrategiesRef = useRef(activeStrategies);
  activeStrategiesRef.current = activeStrategies;
  useEffect(() => {
    const next = settings.strategies.active;
    const prev = activeStrategiesRef.current;
    const same = prev.length === next.length && prev.every((item, index) => item === next[index]);
    if (!same) setActiveStrategies(next);
  }, [settings.strategies.active]);

  /* 新聞（新聞分頁與行情分頁的新聞快訊需要時才抓） */
  useEffect(() => {
    if (tab !== "news" && tab !== "quote") return;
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
  }, [market, tab]);

  /* 社群情緒（美股；只在新聞分頁需要時才抓） */
  useEffect(() => {
    if (tab !== "news") return;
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
  }, [market, selected, tab]);

  /* 策略清單（靜態規則＋出處；不含任何績效數字） */
  useEffect(() => {
    if (tab !== "strategy" && tab !== "tutorial" && tab !== "paper") return;
    let alive = true;
    setStrategiesLoading(true);
    api
      .strategies()
      .then((data) => {
        if (!alive) return;
        setStrategies(data.strategies);
        setStrategyCategories(data.categories ?? []);
        setStrategiesUpdatedAt(data.updatedAt);
        setStrategiesError(null);
        setStrategiesLoading(false);
        // 策略預設不套用：圖上先乾淨，使用者在「策略」分頁主動套用才會出現標註。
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
  }, [tab]);

  /* 圖表疊加標註（依目前標的與週期）；沒有套用策略時不需要抓 */
  useEffect(() => {
    const symbol = selected[market];
    if (!symbol) return;
    if (activeStrategies.length === 0) {
      setOverlays(null);
      setOverlaysError(null);
      setOverlaysLoading(false);
      return;
    }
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
  }, [market, selected, intervals, activeStrategies]);

  /* 全球事件地圖（只在事件分頁需要時才抓） */
  useEffect(() => {
    if (tab !== "events") return;
    let alive = true;
    api
      .events(eventCategory)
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
  }, [tab, eventCategory]);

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
      const wasOn = activeStrategies.includes(id);
      if (!wasOn) {
        // 套用時讓圖上那組標註短暫發光，形成「套用到圖表」的轉場
        pulseToken.current += 1;
        setPulse({ strategyId: id, token: pulseToken.current });
      }
      const next = wasOn
        ? activeStrategies.filter((item) => item !== id)
        : [...activeStrategies, id];
      setActiveStrategies(next);
      setSettings((prev) => ({
        ...prev,
        strategies: { ...prev.strategies, active: next },
      }));
    },
    [activeStrategies],
  );

  /* 開啟教學：進入獨立教學視圖；主圖維持使用者原本的設定不動 */
  const openTutorial = useCallback((id: string) => {
    setTutorialStrategyId(id);
  }, []);

  /* 總覽頁點卡片：切到對應市場、選定標的並打開行情分頁 */
  const openMarketSymbol = useCallback((nextMarket: MarketKey, symbol: string) => {
    setMarket(nextMarket);
    setSelected((prev) => ({ ...prev, [nextMarket]: symbol }));
    setTab("quote");
    window.scrollTo({ top: 0, behavior: "auto" });
  }, []);

  /* 選標的：桌機直接換；手機在底部面板裡選完就關閉面板 */
  const selectSymbol = useCallback(
    (symbol: string, item?: ListItem) => {
      setSelected((prev) => ({ ...prev, [market]: symbol }));
      if (item) {
        setPickedItems((prev) => ({ ...prev, [`${market}:${symbol}`]: item }));
      }
      setSymbolSheetOpen(false);
    },
    [market],
  );

  /* 快捷鍵：切換清單中的標的 */
  const moveSymbol = useCallback(
    (delta: number) => {
      if (items.length === 0) return;
      const index = items.findIndex((item) => itemSymbol(item) === currentSymbol);
      const next = (index + delta + items.length) % items.length;
      setSelected((prev) => ({ ...prev, [market]: itemSymbol(items[next]) }));
    },
    [items, currentSymbol, market],
  );

  const selectInterval = useCallback((key: MarketKey, value: string) => {
    setIntervals((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
    setSettings((prev) => ({
      ...prev,
      chart: {
        ...prev.chart,
        intervals: { ...prev.chart.intervals, [key]: value },
      },
    }));
  }, []);

  /* 快捷鍵：切換 K 線週期 */
  const moveInterval = useCallback(
    (delta: number) => {
      if (intervalOptions.length === 0) return;
      const index = intervalOptions.indexOf(intervals[market]);
      const next = (index + delta + intervalOptions.length) % intervalOptions.length;
      selectInterval(market, intervalOptions[next]);
    },
    [intervalOptions, intervals, market, selectInterval],
  );

  const closeTutorial = useCallback(() => {
    setTutorialStrategyId(null);
  }, []);

  const openGuidedTour = useCallback(() => {
    setTutorialStrategyId(null);
    setSymbolSheetOpen(false);
    setSettingsOpen(false);
    setShortcutOpen(false);
    setAgentOpen(false);
    setGuidedOpen(true);
    window.scrollTo({ top: 0, behavior: "auto" });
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
    const next = enabled
      ? strategies.filter((item) => item.signalAvailable && item.chartOverlay).map((item) => item.id)
      : [];
    setActiveStrategies(next);
    setSettings((prev) => ({
      ...prev,
      strategies: { ...prev.strategies, active: next },
    }));
  }, [strategies]);

  /* 面板收合狀態存在設定裡（面板 key：watchlist／chart／analysis／news／detail，
     以及整欄的 left／right）。整欄收合後圖表會長高、佔滿可用寬度。 */
  const panels = settings.layout.panels;
  const togglePanel = useCallback((key: string) => {
    setSettings((prev) => ({
      ...prev,
      layout: {
        ...prev.layout,
        panels: {
          ...prev.layout.panels,
          [key]: !(prev.layout.panels[key] ?? true),
        },
      },
    }));
  }, []);

  /* 左欄（標的清單）與右欄（分析／新聞）可完全收合 */
  const leftOpen = panels.left !== false;
  const rightOpen = panels.right !== false;
  const chartFill = !leftOpen || !rightOpen;
  const quoteGridClass = leftOpen
    ? rightOpen
      ? "xl:grid-cols-[272px_minmax(0,1fr)_320px]"
      : "xl:grid-cols-[272px_minmax(0,1fr)]"
    : rightOpen
      ? "xl:grid-cols-[minmax(0,1fr)_320px]"
      : "xl:grid-cols-[minmax(0,1fr)]";

  /* 圖上最多疊兩種指標（均線、布林通道）；其餘移到圖下方的明細表 */
  const chartIndicatorIds = useMemo<("ma" | "boll")[]>(() => {
    const enabled = settings.indicators.enabled;
    return enabled.filter((id): id is "ma" | "boll" => id === "ma" || id === "boll").slice(0, 2);
  }, [settings.indicators.enabled]);

  const detailIndicatorIds = useMemo(() => {
    const enabled = settings.indicators.enabled;
    const onChart = enabled.filter((id): id is "ma" | "boll" => id === "ma" || id === "boll").slice(0, 2);
    return enabled.filter((id) => !(onChart as string[]).includes(id));
  }, [settings.indicators.enabled]);

  /* 近 20 根 K 線平均成交量：由實際 K 線算出，供報價區的量能比較條使用 */
  const avgVolume = useMemo(() => {
    const bars = candles?.bars ?? [];
    const recent = bars
      .slice(-20)
      .map((bar) => bar.volume)
      .filter((value): value is number => typeof value === "number" && value > 0);
    if (recent.length === 0) return null;
    return recent.reduce((sum, value) => sum + value, 0) / recent.length;
  }, [candles]);

  /* 布林通道：由實際收盤價算出的中軌與上下軌（後端目前只提供 MA/MACD/KDJ/RSI） */
  const extraSeries = useMemo<ChartExtraSeries[]>(() => {
    const bars = candles?.bars ?? [];
    if (!settings.indicators.enabled.includes("boll") || bars.length === 0) return [];
    const period = Math.max(2, Math.round(settings.indicators.bollPeriod));
    const dev = settings.indicators.bollDev;
    const closes = bars.map((bar) => bar.close);
    const upper: (number | null)[] = [];
    const mid: (number | null)[] = [];
    const lower: (number | null)[] = [];
    for (let i = 0; i < closes.length; i += 1) {
      if (i < period - 1) {
        upper.push(null);
        mid.push(null);
        lower.push(null);
        continue;
      }
      const window = closes
        .slice(i - period + 1, i + 1)
        .filter((value): value is number => typeof value === "number");
      if (window.length < period) {
        upper.push(null);
        mid.push(null);
        lower.push(null);
        continue;
      }
      const mean = window.reduce((acc, value) => acc + value, 0) / window.length;
      const variance =
        window.reduce((acc, value) => acc + (value - mean) ** 2, 0) / window.length;
      const sd = Math.sqrt(variance);
      upper.push(mean + dev * sd);
      mid.push(mean);
      lower.push(mean - dev * sd);
    }
    return [
      { id: "boll-upper", label: "布林上軌", color: "#6f7a90", values: upper },
      { id: "boll-mid", label: "布林中軌", color: "#d9a441", values: mid },
      { id: "boll-lower", label: "布林下軌", color: "#6f7a90", values: lower },
    ];
  }, [candles, settings.indicators.enabled, settings.indicators.bollPeriod, settings.indicators.bollDev]);

  /* 市場可用性與延遲說明一律取自 /api/health */
  const marketStatus = health?.markets?.[market];
  const marketLabel = marketStatus?.label ?? MARKET_FALLBACK[market];
  const marketDelayed = Boolean(marketStatus?.delayed);
  const marketNote = marketStatus?.note ?? null;

  /* 各市場檔數：由 /api/health 帶出，不寫死 */
  const marketCounts = useMemo(() => {
    const byMarket = health?.counts?.quotes_by_market ?? {};
    return {
      twse: byMarket.twse ?? health?.twse_symbols,
      us: byMarket.us ?? health?.us_symbols,
      crypto: byMarket.crypto ?? health?.crypto_symbols,
      gold: byMarket.gold ?? health?.gold_symbols,
    };
  }, [health]);

  useEffect(() => {
    setRefreshKey((value) => value + 1);
  }, [currentSymbol, market, intervals]);

  /* 設定：啟動時從後端合併一份（CLI／MCP 也共用這份），變動時寫回本機與後端 */
  useEffect(() => {
    let alive = true;
    // 本機 localStorage 優先：後端只是鏡像，只補本機沒有的欄位。
    // 否則後端存的舊值會蓋掉使用者在介面上剛做的切換。
    const localWins = hasStoredSettings();
    pullSettingsFromBackend()
      .then((remote) => {
        if (!alive || !remote) return;
        setSettings((prev) => (localWins ? mergeSettings(remote, prev) : remote));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    saveSettings(settings);
    const timer = window.setTimeout(() => {
      syncSettingsToBackend(settings).catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [settings]);

  /* 鍵盤快捷鍵（桌機）：分頁、切標的、切週期、收合面板、開設定 */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (guidedOpen) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable
        ) {
          return;
        }
      }
      if (event.key === "?") {
        setShortcutOpen((prev) => !prev);
        return;
      }
      const key = event.key.toLowerCase();
      const digit = "1234567890".indexOf(event.key);
      if (digit >= 0 && digit < TABS.length) {
        setTab(TABS[digit].key);
        event.preventDefault();
        return;
      }
      if (key === "t") {
        setTab("tutorial");
        return;
      }
      if (key === "m") {
        setTab("paper");
        return;
      }
      if (key === "j" || event.key === "ArrowDown") {
        moveSymbol(1);
        return;
      }
      if (key === "k" || event.key === "ArrowUp") {
        moveSymbol(-1);
        return;
      }
      if (event.key === "[") {
        moveInterval(-1);
        return;
      }
      if (event.key === "]") {
        moveInterval(1);
        return;
      }
      if (key === "i") {
        togglePanel("controls");
        return;
      }
      if (key === "a") {
        togglePanel("analysis");
        return;
      }
      if (key === "n") {
        togglePanel("news");
        return;
      }
      if (key === "c") {
        setAgentOpen((prev) => !prev);
        return;
      }
      if (key === "s") {
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moveSymbol, moveInterval, togglePanel, guidedOpen]);

  /* 主題與動效同時掛到 <html>：頁面層級的捲動條、背景與 focus 外框才會跟著換色 */
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.layout.theme;
    root.dataset.motion = motionEnabled ? "on" : "off";
  }, [settings.layout.theme, motionEnabled]);

  return (
    <div
      className={cn("min-h-screen", tutorialStrategyId && "lg:pr-[420px]")}
      data-motion={motionEnabled ? "on" : "off"}
      data-theme={settings.layout.theme}
      data-density={settings.layout.density}
    >
      <TopBar
        conn={conn}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenShortcuts={() => setShortcutOpen(true)}
        onOpenAgent={() => setAgentOpen((prev) => !prev)}
        onOpenTour={openGuidedTour}
      />

      {STATIC_MODE ? (
        <div className="border-b border-line bg-ink-900 px-3 py-2 sm:px-6">
          <div className="mx-auto w-full max-w-[1600px]">
            <p className="text-label leading-relaxed text-fg-3">
              <span className="font-bold text-accent">GitHub Pages 版</span>
              ：資料由 GitHub Actions 排程每 {staticMeta?.update_interval_minutes ?? "—"} 分鐘抓取一次，
              資料時間{" "}
              {formatDateTime(staticMeta?.generated_at ?? null) === "—"
                ? "尚未提供"
                : formatDateTime(staticMeta?.generated_at ?? null)}
              ；這是排程更新、不是逐筆即時，美股為每日收盤資料。
            </p>
            {staticMeta?.sources ? (
              <p className="mt-1 text-label text-fg-3">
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
              <p className="mt-1 text-label font-bold text-up">
                目前離線：抓不到新的快照，畫面上的資料時間就是最後一次成功抓取的時間。
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <TabBar value={tab} onChange={setTab} readLaterCount={readLater.items.length} />

      <main className="grid-field mx-auto w-full max-w-[1600px] px-3 pb-24 pt-2 sm:px-6 sm:pt-4 md:pb-10">
        {fatal ? (
          <Card className="mb-4">
            <CardHeader>
              <CardTitle>後端尚未啟動</CardTitle>
              <CardDescription>{fatal}</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-label text-fg-3">
                請在 backend 目錄啟動服務（127.0.0.1:8000）後重新整理
              </p>
            </CardContent>
          </Card>
        ) : null}

        {tab === "overview" ? (
          <div data-tour="overview-root">
            <OverviewPanel symbols={symbols} onOpen={openMarketSymbol} />
          </div>
        ) : null}

        {tab === "quote" ? (
          <div
            className={"grid grid-cols-1 gap-4 " + quoteGridClass}
            style={{ gap: settings.layout.density === "compact" ? 10 : 16 }}
          >
            {/* 左欄：目前市場的標的清單（桌機看盤工作站）；收合後不佔欄位 */}
            {leftOpen ? (
            <aside className="hidden xl:block" data-tour="quote-watchlist">
              <Panel
                title="標的清單"
                panelKey="watchlist"
                open={panels.watchlist !== false}
                onToggle={togglePanel}
              >
                <div className="p-2">
                  <MarketMenu
                    market={market}
                    onChange={setMarket}
                    counts={marketCounts}
                  />
                </div>
                <div
                  className="scroll-area max-h-[calc(100vh-330px)] overflow-y-auto"
                  data-scroll-area="watchlist"
                >
                  <Watchlist
                    items={items}
                    selected={currentSymbol}
                    onSelect={(symbol) => selectSymbol(symbol)}
                    onPickItem={(item) => selectSymbol(itemSymbol(item), item)}
                    market={market}
                    groups={settings.watchlist.groups}
                    activeGroup={settings.watchlist.activeGroup}
                    onGroupChange={(id) =>
                      setSettings((prev) => ({
                        ...prev,
                        watchlist: { ...prev.watchlist, activeGroup: id },
                      }))
                    }
                  />
                </div>
              </Panel>
            </aside>
            ) : null}

            {/* 中欄：報價與主圖 */}
            <div className="flex min-w-0 flex-col gap-2.5 sm:gap-4">
              {/* 桌機：左／右欄收合入口（收合後圖表會變大） */}
              <div className="hidden items-center gap-2 xl:flex">
                <button
                  type="button"
                  onClick={() => togglePanel("left")}
                  aria-pressed={leftOpen}
                  className={cn(
                    "t-fast rounded-[6px] border px-2 py-1 text-label",
                    leftOpen
                      ? "border-line text-fg-3 hover:text-fg-2"
                      : "border-accent/50 bg-accent-soft text-accent",
                  )}
                >
                  標的清單 {leftOpen ? "顯示中" : "已收合"}
                </button>
                <button
                  type="button"
                  onClick={() => togglePanel("right")}
                  aria-pressed={rightOpen}
                  className={cn(
                    "t-fast rounded-[6px] border px-2 py-1 text-label",
                    rightOpen
                      ? "border-line text-fg-3 hover:text-fg-2"
                      : "border-accent/50 bg-accent-soft text-accent",
                  )}
                >
                  分析與新聞 {rightOpen ? "顯示中" : "已收合"}
                </button>
                <span className="text-label text-fg-3">
                  {chartFill ? "左右欄已收合，圖表已放大" : "收合左右欄可讓圖表佔滿畫面"}
                </span>
              </div>

              {/* 手機：市場＋標的（拇指可及） */}
              <div className="flex items-center gap-2 xl:hidden">
                <MarketMenu
                  market={market}
                  onChange={setMarket}
                  counts={marketCounts}
                  className="w-[124px] shrink-0"
                />
                <button
                  type="button"
                  onClick={() => setSymbolSheetOpen(true)}
                  className="t-fast flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-key border border-line px-3 text-secondary text-fg"
                >
                  <span className="truncate">{currentItem?.name ?? "選擇標的"}</span>
                  <span aria-hidden className="text-label text-fg-3">
                    ▼
                  </span>
                </button>
              </div>

              {/* 桌機：報價＋明細一張卡；手機：只留精簡一行，明細移到圖表下方，首屏留給圖表 */}
              <div className="hidden xl:block" data-tour="quote-quote">
                <LiveSelectedQuote symbol={currentSymbol} fallback={quoteFallback}>
                  {(quote) => (
                    <QuoteCard
                      item={currentItem}
                      quote={quote}
                      marketLabel={marketLabel}
                      symbol={currentSymbol}
                      delayed={marketDelayed}
                      note={marketNote}
                      avgVolume={avgVolume}
                      detailOpen={panels.detail !== false}
                      onDetailChange={(open) =>
                        setSettings((prev) => ({
                          ...prev,
                          layout: {
                            ...prev.layout,
                            panels: { ...prev.layout.panels, detail: open },
                          },
                        }))
                      }
                    />
                  )}
                </LiveSelectedQuote>
              </div>
              <div className="xl:hidden" data-tour="quote-quote">
                <Card className="rise">
                  <CardContent className="px-3 py-2">
                    <LiveSelectedQuote symbol={currentSymbol} fallback={quoteFallback}>
                      {(quote) => (
                        <QuoteSummary
                          item={currentItem}
                          quote={quote}
                          marketLabel={marketLabel}
                          symbol={currentSymbol}
                          delayed={marketDelayed}
                          note={marketNote}
                          compact
                        />
                      )}
                    </LiveSelectedQuote>
                  </CardContent>
                </Card>
              </div>

              <div data-tour="quote-chart">
              <Panel
                title="走勢圖"
                panelKey="chart"
                className="tick-frame"
                hideHeaderOnMobile
                open={panels.chart !== false}
                onToggle={togglePanel}
              >
                <div className="flex flex-wrap items-center gap-2 border-b border-line px-2.5 py-1.5 sm:px-3 sm:py-2">
                  {intervalOptions.map((interval) => (
                    <button
                      key={interval}
                      type="button"
                      onClick={() => selectInterval(market, interval)}
                      aria-pressed={intervals[market] === interval}
                      className={cn(
                        "t-fast rounded-[6px] px-3 py-1 text-label font-medium",
                        intervals[market] === interval
                          ? "bg-ink-800 text-accent shadow-[inset_0_0_0_1px_rgba(238,240,245,0.08)]"
                          : "text-fg-3 hover:text-fg-2",
                      )}
                    >
                      {interval}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setSettings((prev) => ({
                        ...prev,
                        chart: { ...prev.chart, volume: !prev.chart.volume },
                      }))
                    }
                    aria-pressed={settings.chart.volume}
                    title="成交量副圖"
                    className={cn(
                      "t-fast ml-auto rounded-[6px] border px-2 py-0.5 text-label",
                      settings.chart.volume
                        ? "border-accent/50 bg-accent-soft text-accent"
                        : "border-line text-fg-3 hover:text-fg-2",
                    )}
                  >
                    量
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSettings((prev) => ({
                        ...prev,
                        chart: {
                          ...prev.chart,
                          crosshairLegend: !prev.chart.crosshairLegend,
                        },
                      }))
                    }
                    aria-pressed={settings.chart.crosshairLegend}
                    title="十字游標讀數"
                    className={cn(
                      "t-fast rounded-[6px] border px-2 py-0.5 text-label",
                      settings.chart.crosshairLegend
                        ? "border-accent/50 bg-accent-soft text-accent"
                        : "border-line text-fg-3 hover:text-fg-2",
                    )}
                  >
                    游標
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileControlsOpen((value) => !value)}
                    aria-pressed={mobileControlsOpen}
                    title="指標設定"
                    className={cn(
                      "t-fast rounded-[6px] border px-2 py-0.5 text-label xl:hidden",
                      mobileControlsOpen
                        ? "border-accent/50 bg-accent-soft text-accent"
                        : "border-line text-fg-3 hover:text-fg-2",
                    )}
                  >
                    指標
                  </button>
                  <button
                    type="button"
                    onClick={() => togglePanel("controls")}
                    aria-pressed={panels.controls !== false}
                    title="指標設定"
                    className={cn(
                      "t-fast hidden rounded-[6px] border px-2 py-0.5 text-label xl:inline",
                      panels.controls !== false
                        ? "border-accent/50 bg-accent-soft text-accent"
                        : "border-line text-fg-3 hover:text-fg-2",
                    )}
                  >
                    指標
                  </button>
                  <span className="mono hidden text-label text-fg-3 sm:inline">
                    {candlesError
                      ? "載入失敗"
                      : (candles?.bars.length ?? 0) + " 根 " + intervals[market] + " K 線"}
                  </span>
                </div>

                {panels.controls !== false || mobileControlsOpen ? (
                  <div
                    className={cn(
                      "border-b border-line px-3 py-2",
                      mobileControlsOpen ? "" : "hidden xl:block",
                    )}
                    data-tour="quote-controls"
                  >
                    <ChartControls
                      chartType={settings.chart.type}
                      onChartType={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          chart: { ...prev.chart, type: value },
                        }))
                      }
                      showGrid={settings.chart.grid}
                      onShowGrid={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          chart: { ...prev.chart, grid: value },
                        }))
                      }
                      showVolume={settings.chart.volume}
                      onShowVolume={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          chart: { ...prev.chart, volume: value },
                        }))
                      }
                      maPeriods={settings.indicators.maPeriods}
                      onMaPeriods={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          indicators: { ...prev.indicators, maPeriods: value },
                        }))
                      }
                      activeIndicators={settings.indicators.enabled}
                      onActiveIndicators={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          indicators: { ...prev.indicators, enabled: value },
                        }))
                      }
                      chartIndicatorIds={chartIndicatorIds}
                      rsiPeriod={settings.indicators.rsiPeriod}
                      onRsiPeriod={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          indicators: { ...prev.indicators, rsiPeriod: value },
                        }))
                      }
                      rsiOversold={settings.indicators.rsiOversold}
                      onRsiOversold={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          indicators: { ...prev.indicators, rsiOversold: value },
                        }))
                      }
                      rsiOverbought={settings.indicators.rsiOverbought}
                      onRsiOverbought={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          indicators: { ...prev.indicators, rsiOverbought: value },
                        }))
                      }
                      bollPeriod={settings.indicators.bollPeriod}
                      onBollPeriod={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          indicators: { ...prev.indicators, bollPeriod: value },
                        }))
                      }
                      bollDev={settings.indicators.bollDev}
                      onBollDev={(value) =>
                        setSettings((prev) => ({
                          ...prev,
                          indicators: { ...prev.indicators, bollDev: value },
                        }))
                      }
                    />
                  </div>
                ) : null}

                <div className="px-2 sm:px-3">
                  {candlesError ? (
                    <p className="py-6 text-label text-fg-3">{candlesError}</p>
                  ) : candles && candles.bars.length > 0 ? (
                    /* 報價走一步，最後一根 K 線也跟著走；換股時代號對不上就先不疊，免得新價蓋到舊線 */
                    <LiveSelectedQuote symbol={currentSymbol} fallback={quoteFallback}>
                      {(quote) => (
                        <CandleChart
                          bars={
                            quote && candles.symbol === quote.symbol
                              ? applyLiveQuote(candles.bars, quote) ?? []
                              : candles.bars
                          }
                          indicators={candles.indicators}
                          interval={intervals[market]}
                          overlays={overlays}
                          activeStrategies={activeStrategies}
                          strategyNames={strategyNames}
                          hoveredAnnotationId={hoveredAnnotationId}
                          pulse={pulse}
                          motionEnabled={motionEnabled}
                          chartType={settings.chart.type}
                          showGrid={settings.chart.grid}
                          showVolume={settings.chart.volume}
                          showCrosshairLegend={settings.chart.crosshairLegend}
                          maPeriods={settings.indicators.maPeriods}
                          extraSeries={extraSeries}
                          theme={settings.layout.theme}
                          fill={chartFill}
                        />
                      )}
                    </LiveSelectedQuote>
                  ) : (
                    <p className="py-6 text-label text-fg-3">尚未提供</p>
                  )}
                </div>

                {detailIndicatorIds.length > 0 ? (
                  <div className="px-3 pb-3">
                    <IndicatorDetailTable
                      indicators={candles?.indicators ?? null}
                      detailIndicatorIds={detailIndicatorIds}
                      bars={candles?.bars ?? []}
                    />
                  </div>
                ) : null}

                {activeStrategies.length > 0 ? (
                  <p className="mono border-t border-line px-3 py-2 text-label text-fg-3">
                    圖上已套用 {activeStrategies.length} 個策略的標註（於「策略」分頁管理）
                  </p>
                ) : null}
              </Panel>
              </div>

              <Panel
                title="基本面"
                panelKey="fundamentals"
                open={panels.fundamentals !== false}
                onToggle={togglePanel}
              >
                <FundamentalsPanel
                  symbol={currentSymbol}
                  market={market}
                  refreshKey={refreshKey}
                />
              </Panel>

              {/* 手機：報價明細放到圖表下方，首屏留給圖表 */}
              <div className="xl:hidden">
                <div className="rounded-panel border border-line bg-ink-900 px-4 py-3">
                  <p className="mb-1 text-label font-bold text-fg-3">報價明細</p>
                  <LiveSelectedQuote symbol={currentSymbol} fallback={quoteFallback}>
                    {(quote) => (
                      <QuoteDetail
                        quote={quote}
                        symbol={currentSymbol}
                        avgVolume={avgVolume}
                      />
                    )}
                  </LiveSelectedQuote>
                </div>
              </div>
            </div>

            {/* 右欄：分析與新聞快訊；收合後不佔欄位 */}
            {rightOpen ? (
            <aside className="flex min-w-0 flex-col gap-4" data-tour="quote-analysis">
              <Panel
                title="分析"
                panelKey="analysis"
                bare
                open={panels.analysis !== false}
                onToggle={togglePanel}
              >
                <div
                  className="scroll-area max-h-[72vh] overflow-y-auto xl:max-h-none xl:overflow-visible"
                  data-scroll-area="analysis"
                >
                  <AnalysisPanel
                    symbol={currentSymbol}
                    interval={intervals[market]}
                    showCollapse={false}
                  />
                </div>
              </Panel>

              <Panel
                title="新聞快訊"
                panelKey="news"
                bare
                open={panels.news !== false}
                onToggle={togglePanel}
              >
                <NewsPanel
                  payload={news}
                  error={newsError}
                  loading={newsMarket !== null && news === null && newsError === null}
                  title={newsMarket ? NEWS_TITLE[newsMarket] : "新聞"}
                  onOpenSymbol={openMarketSymbol}
                />
              </Panel>
            </aside>
            ) : null}
          </div>
        ) : null}

        {tab === "strategy" ? (
          <div className="flex flex-col gap-4" data-tour="strategy-root">
            <ScreenerPanel onOpen={openMarketSymbol} refreshKey={refreshKey} />

            <PortfolioPanel refreshKey={refreshKey} />

            <StrategyPanel
              strategies={strategies}
              strategiesError={strategiesError}
              strategiesLoading={strategiesLoading}
              strategiesUpdatedAt={strategiesUpdatedAt}
              symbol={currentSymbol}
              market={market}
              categories={strategyCategories}
              interval={intervals[market]}
              active={activeStrategies}
              onToggle={toggleStrategy}
              onSetAll={setAllStrategies}
              onOpenTutorial={openTutorial}
              motionEnabled={motionEnabled}
              onToggleMotion={toggleMotion}
            />

            <BacktestPanel
              symbol={currentSymbol}
              market={market}
              interval={intervals[market]}
              intervals={intervalOptions}
              strategies={strategies}
              refreshKey={refreshKey}
            />

            {activeStrategies.length > 0 ? (
              <OverlayList
                annotations={annotations}
                overlays={overlays}
                error={overlaysError}
                loading={overlaysLoading}
                activeCount={activeStrategies.length}
                hoveredId={hoveredAnnotationId}
                onHover={setHoveredAnnotationId}
                focusId={null}
              />
            ) : null}
          </div>
        ) : null}

        {tab === "paper" ? (
          <PaperTradingPanel
            symbols={symbols}
            strategies={strategies}
            currentSymbol={currentSymbol}
            refreshKey={refreshKey}
          />
        ) : null}

        {tab === "news" ? (
          <div
            className={cn(
              "grid grid-cols-1 gap-4",
              market === "us" && "xl:grid-cols-[minmax(0,1fr)_340px]",
            )}
          >
            {newsMarket ? (
              <NewsPanel
                payload={news}
                error={newsError}
                loading={news === null && newsError === null}
                title={NEWS_TITLE[newsMarket]}
                variant="board"
                onOpenSymbol={openMarketSymbol}
              />
            ) : (
              <Card>
                <CardContent>
                  <p className="text-label text-fg-3">
                    這個市場目前沒有提供新聞資料（新聞來源涵蓋台股與美股）。
                  </p>
                </CardContent>
              </Card>
            )}

            {market === "us" ? (
              <SentimentPanel
                payload={sentiment}
                error={sentimentError}
                loading={sentiment === null && sentimentError === null}
                symbol={currentSymbol}
              />
            ) : null}
          </div>
        ) : null}

        {tab === "reading" ? <ReadingPanel onOpenSymbol={openMarketSymbol} /> : null}

        {tab === "events" ? (
          <div className="flex flex-col gap-4" data-tour="events-root">
            <WorldSummaryPanel query={eventCategory} refreshKey={refreshKey} />
            <EventMapPanel
              payload={events}
              error={eventsError}
              loading={events === null && eventsError === null}
              category={eventCategory}
              onCategoryChange={(value) => {
                eventCategoryRef.current = value;
                setEventCategory(value);
              }}
            />
          </div>
        ) : null}

        {tab === "macro" ? (
          <div className="flex flex-col gap-4" data-tour="macro-root">
            <MacroPanel refreshKey={refreshKey} />
            <SecFilingsPanel refreshKey={refreshKey} />
          </div>
        ) : null}

        {tab === "world" ? (
          <div className="flex flex-col gap-4" data-tour="world-root">
            <StickyNotesPanel refreshKey={refreshKey} />
          </div>
        ) : null}

        {tab === "flow" ? (
          <div className="flex flex-col gap-4" data-tour="flow-root">
            <GlobalFlowCard refreshKey={refreshKey} />
            <TwFlowCard
              refreshKey={refreshKey}
              symbol={selected.twse}
              onPick={(code) =>
                setSelected((prev) => ({ ...prev, twse: code }))
              }
            />
          </div>
        ) : null}

        {tab === "tutorial" ? (
          <div className="flex flex-col gap-4">
          <Card className="rise" data-tour="tutorial-guided">
            <CardHeader className="flex-wrap gap-3">
              <div className="flex min-w-0 flex-col">
                <CardTitle>手把手導覽</CardTitle>
                <CardDescription className="mono">
                  逐步高光特寫整個系統 · 可隨時重播
                </CardDescription>
              </div>
              <button
                type="button"
                onClick={openGuidedTour}
                className="t-fast rounded-control border border-accent bg-accent px-3 py-1.5 text-label font-bold text-ink-950 hover:opacity-90"
              >
                重新播放導覽
              </button>
            </CardHeader>
            <CardContent>
              <p className="text-body leading-relaxed text-fg-2">
                第一次使用或想複習某個功能？按「重新播放導覽」會用黑色遮罩壓暗其他區域、把目前要看的重點打光特寫，
                每一步都有上下一步與進度，會自動切到對應分頁並捲到該區塊；每一步都寫了怎麼操作、會看到什麼。
              </p>
              <p className="mt-2 text-label leading-relaxed text-fg-3">
                導覽共 {TOUR_STEPS.length} 步，涵蓋分頁列、總覽、行情與圖表指標、策略雷達／配置／回測、
                虛擬交易完整下單流程與策略測試、新聞／閱讀／事件／總經／世界／資金流、AI 諮詢與教學。
                想自己操作時直接按「略過導覽」即可。
              </p>
            </CardContent>
          </Card>

          <Card className="rise" data-tour="tutorial-strategy-list">
            <CardHeader className="flex-wrap gap-3">
              <div className="flex min-w-0 flex-col">
                <CardTitle>逐步教學</CardTitle>
                <CardDescription className="mono">
                  {strategiesError
                    ? "載入失敗"
                    : strategiesLoading && strategies.length === 0
                      ? "載入中"
                      : strategies.length + " 個策略 · 選一個開始"}
                </CardDescription>
              </div>
            </CardHeader>

            <CardContent>
              <p className="mb-3 rounded-key bg-accent-soft px-3 py-2 text-label font-medium text-accent">
                {TUTORIAL_DISCLAIMER}
              </p>

              {strategiesError ? (
                <p className="py-4 text-label text-fg-3">
                  {strategiesError}（策略清單 尚未提供）
                </p>
              ) : strategies.length === 0 ? (
                <p className="py-4 text-label text-fg-3">
                  {strategiesLoading ? "載入中" : "尚未提供"}
                </p>
              ) : (
                <ul className="flex flex-col">
                  {strategies.map((strategy) => (
                    <li
                      key={strategy.id}
                      className="flex flex-wrap items-start justify-between gap-3 border-b border-line py-3 last:border-b-0"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-body font-bold text-fg">{strategy.name}</p>
                        <p className="mono text-label text-fg-3">{strategy.id}</p>
                        {strategy.plain ? (
                          <p className="mt-1 text-label leading-relaxed text-fg-2">
                            {strategy.plain}
                          </p>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        onClick={() => openTutorial(strategy.id)}
                        className="t-fast shrink-0 rounded-key border border-accent/50 bg-accent-soft px-3 py-1.5 text-label font-bold text-accent"
                      >
                        開始教學
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
          </div>
        ) : null}
      </main>

      <p className="mono mx-auto hidden w-full max-w-[1600px] px-3 pt-3 text-label text-fg-3 sm:px-6 xl:block">
        快捷鍵　1-0 切換前 10 個分頁 · T 教學 · M 模擬交易 · J/K 或 ↑↓ 切標的 · [ ] 切週期 · I 指標列 · A 分析 · N 新聞 · S 設定 · ? 完整說明
      </p>

      <footer className="mx-auto w-full max-w-[1600px] px-3 pb-8 pt-2 sm:px-6">
        <p className="border-t border-line pt-4 text-label text-fg-3">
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
          <p className="mono mt-1 text-label text-fg-3">
            後端：{health.status} ·{" "}
            {FOOTER_MARKETS.map((key) => {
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
          <p className="mono mt-1 text-label text-fg-3">
            報價 {health.counts.quotes ?? 0} · 新聞 {health.counts.news ?? 0} · 情緒{" "}
            {health.counts.sentiment ?? 0} · 事件 {health.counts.events ?? 0}
          </p>
        ) : null}

        <p className="mono mt-1 text-label text-fg-3" data-version-line="">
          版本 {CURRENT_VERSION}
          <span aria-hidden>　·　</span>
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
          {version.state !== "checking" && version.checkedAt ? (
            <span data-version-meta="" className={version.stale ? "text-accent" : undefined}>
              {version.stale && version.message ? "　·　" + version.message : ""}
              {"（" + formatDateTime(version.checkedAt) + " 檢查" + (version.fromCache ? "・快取" : "") + "）"}
            </span>
          ) : null}
          <button
            type="button"
            onClick={runVersionCheck}
            className="t-fast ml-2 underline decoration-dotted underline-offset-2 hover:text-accent"
          >
            重新檢查
          </button>
        </p>
      </footer>

      {/* 手機：標的清單（底部面板，拇指可及） */}
      {symbolSheetOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="關閉標的清單"
            onClick={() => setSymbolSheetOpen(false)}
            className="absolute inset-0 bg-black/55"
          />
          <div className="absolute inset-x-0 bottom-0 flex max-h-[72vh] flex-col rounded-t-panel border-t border-line-strong bg-ink-900">
            {/* 可下滑暗示：拖曳把手畫在標題列的上緣留白裡，不佔用版面、不擋內容 */}
            <span
              aria-hidden
              data-sheet-handle=""
              className="pointer-events-none absolute left-1/2 top-1 h-1 w-9 -translate-x-1/2 rounded-full bg-line-strong"
            />
            <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
              <h2 className="text-secondary font-bold text-fg">{marketLabel} 標的</h2>
              <div className="flex items-center gap-2">
                {sheetHint ? (
                  <span data-sheet-hint="" className="mono text-label text-fg-3">
                    往下滑還有更多
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={() => setSymbolSheetOpen(false)}
                  className="t-fast rounded-[6px] px-2 py-1 text-label text-fg-3 hover:text-fg-2"
                >
                  關閉
                </button>
              </div>
            </header>
            <div
              ref={sheetScrollRef}
              onScroll={updateSheetHint}
              className="scroll-area overflow-y-auto"
              data-scroll-area="symbol-sheet"
            >
              <Watchlist
                items={items}
                selected={currentSymbol}
                onSelect={(symbol) => selectSymbol(symbol)}
                onPickItem={(item) => selectSymbol(itemSymbol(item), item)}
                market={market}
                groups={settings.watchlist.groups}
                activeGroup={settings.watchlist.activeGroup}
                onGroupChange={(id) =>
                  setSettings((prev) => ({
                    ...prev,
                    watchlist: { ...prev.watchlist, activeGroup: id },
                  }))
                }
              />
            </div>
          </div>
        </div>
      ) : null}

      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={setSettings}
      />

      <AgentPanel
        open={agentOpen}
        onOpen={() => setAgentOpen(true)}
        onClose={() => setAgentOpen(false)}
        context={{ symbol: currentSymbol, market, tab }}
      />

      <ShortcutHelp open={shortcutOpen} onClose={() => setShortcutOpen(false)} />

      <GuidedTour
        open={guidedOpen}
        onClose={() => setGuidedOpen(false)}
        tab={tab}
        onTabChange={setTab}
      />

      {tutorialStrategyId ? (
        <TutorialWorkbench
          symbol={currentSymbol}
          market={market}
          interval={intervals[market]}
          strategies={strategies}
          strategyId={tutorialStrategyId}
          onStrategyChange={setTutorialStrategyId}
          bars={candles?.bars ?? []}
          loading={candles === null && candlesError === null}
          error={candlesError}
          motionEnabled={motionEnabled}
          theme={settings.layout.theme}
          showGrid={settings.chart.grid}
          dataTo={candles?.bars.length ? candles.bars[candles.bars.length - 1].ts : null}
          onClose={closeTutorial}
        />
      ) : null}
    </div>
  );
}
