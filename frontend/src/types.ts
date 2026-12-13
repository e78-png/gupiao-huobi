export type MarketKey = "twse" | "us" | "crypto";
export type NewsMarket = "tw" | "us";

export interface Quote {
  symbol: string;
  market: string;
  name: string | null;
  price: number | null;
  prev_close: number | null;
  change: number | null;
  change_pct: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  turnover: number | null;
  ts: number | null;
  source: string | null;
  delayed?: boolean | number | null;
  market_label?: string | null;
  as_of?: string | null;
}

export interface ListItem {
  code?: string;
  symbol?: string;
  name: string;
  market?: string;
  quote?: Quote | null;
}

export interface SymbolsPayload {
  twse: ListItem[];
  us: ListItem[];
  crypto: ListItem[];
  intervals: Record<MarketKey, string[]>;
}

export interface Bar {
  ts: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volume: number | null;
}

export interface Indicators {
  ma: Record<string, (number | null)[]>;
  macd: { dif: (number | null)[]; dea: (number | null)[]; hist: (number | null)[] };
  kdj: { k: (number | null)[]; d: (number | null)[]; j: (number | null)[] };
  rsi: { rsi14: (number | null)[] };
}

export interface CandlesPayload {
  symbol: string;
  interval: string;
  bars: Bar[];
  indicators: Indicators | null;
  quote: Quote | null;
}

export interface NewsItem {
  id: string;
  title: string;
  summary: string | null;
  source: string;
  published_at: string | number;
  link: string;
  market: string;
}

export interface NewsPayload {
  market: string;
  count: number;
  /** 後端實際使用的來源清單 */
  sources?: string[];
  items: NewsItem[];
}

export type SentimentKind = "bullish" | "bearish" | "neutral";

export interface SentimentItem {
  id: string;
  created_at: string | number;
  author: string;
  sentiment: SentimentKind;
  body: string;
  likes: number;
  url: string;
}

export interface SentimentPayload {
  symbol: string;
  market: string;
  /** 後端實際使用的社群來源，例如 stocktwits */
  source?: string;
  counts: { bullish: number; bearish: number; neutral: number };
  items: SentimentItem[];
}

export interface EventItem {
  country: string;
  country_name: string;
  lat: number;
  lon: number;
  title: string;
  link: string;
  published_at: string | number;
  count: number;
}

export interface EventsPayload {
  query: string;
  count: number;
  /** 有事件的國家數 */
  countries?: number;
  updated_at?: number;
  items: EventItem[];
}

/** 各市場可用性由 /api/health 帶出 */
export interface MarketStatus {
  status: string;
  label: string;
  delayed?: boolean;
  note?: string | null;
}

export interface HealthCounts {
  quotes?: number;
  quotes_by_market?: Record<string, number>;
  news?: number;
  news_by_market?: Record<string, number>;
  sentiment?: number;
  events?: number;
}

export interface Health {
  status: string;
  markets?: Record<string, MarketStatus>;
  counts?: HealthCounts;
  twse_symbols?: number;
  us_symbols?: number;
  crypto_symbols?: number;
  sse_clients?: number;
  recent_fetches?: unknown[];
}

/** scheduled＝Pages 靜態版（排程更新，不是逐筆即時） */
export type ConnState = "connecting" | "live" | "offline" | "scheduled";

/* ------------------------------------------------------------------ *
 * 投資策略與圖表疊加（2026-12-13 規格）
 * 前端只依规格檔的 schema 解讀後端回傳；抓不到的欄位一律顯示「尚未提供」，
 * 不可寫死任何示範數值。
 * ------------------------------------------------------------------ */

/** 公開出處：書名／論文＋年份＋連結 */
export interface StrategySource {
  label: string;
  author: string | null;
  year: number | null;
  url: string | null;
}

export interface Strategy {
  id: string;
  name: string;
  /** 類型：trend／mean_reversion／momentum／risk／allocation／value… */
  type: string | null;
  /** 適用市場 */
  markets: string[];
  /** 核心原理 */
  principle: string | null;
  /** 進場規則（白話但可機器判定） */
  entryRules: string | null;
  /** 出場規則（白話但可機器判定） */
  exitRules: string | null;
  /** 風險 */
  risk: string | null;
  /** 不適用情況 */
  notApplicable: string | null;
  /** 後端是否提供這個策略的訊號（false＝尚未建置） */
  signalAvailable: boolean;
  /** 尚未建置的原因（後端說明） */
  signalUnavailableReason: string | null;
  /** 一句話說明（教學第 1 步） */
  plain: string | null;
  /** 優點（教學第 3 步） */
  pros: string[];
  /** 缺點（教學第 4 步） */
  cons: string[];
  /** 難度：入門／中階／高階（後端編輯標記） */
  difficulty: string | null;
  /** 風險等級：低／中／高（後端編輯標記） */
  riskLevel: string | null;
  /** 在圖上怎麼看這個策略的訊號 */
  chartHint: string | null;
  /** 常見誤用 */
  commonMistake: string | null;
  sources: StrategySource[];
}

/** 教學步驟裡的一條重點 */
export interface TutorialBullet {
  label: string;
  text: string;
}

/** 教學步驟要在圖上強化的對象 */
export interface TutorialFocus {
  strategyId: string | null;
  annotationId: string | null;
}

export interface TutorialStep {
  key: string;
  title: string;
  body: string | null;
  bullets: TutorialBullet[];
  focus: TutorialFocus | null;
  /** 這個步驟的內容來源（靜態教學內容／實際 K 線計算） */
  source: string | null;
}

export interface StrategyTutorial {
  symbol: string | null;
  market: string | null;
  interval: string | null;
  strategy: string | null;
  name: string | null;
  difficulty: string | null;
  riskLevel: string | null;
  steps: TutorialStep[];
  barsUsed: number | null;
  dataFrom: number | null;
  dataTo: number | null;
  computedAt: number | null;
  disclaimer: string | null;
}

export interface StrategiesPayload {
  strategies: Strategy[];
  /** 後端資料時間（若後端提供） */
  updatedAt: number | null;
}

/** 單一策略在目前標的的目前訊號 */
export interface StrategySignal {
  strategy: string | null;
  /** 訊號狀態（buy／sell／hold／in_position／out…） */
  state: string | null;
  reason: string | null;
  basis: string | null;
  /** 訊號時間 */
  ts: number | null;
  /** 資料時間（K 線涵蓋到哪一根） */
  dataTime: number | null;
}

export interface SignalsPayload {
  signals: StrategySignal[];
  updatedAt: number | null;
}

export interface OverlayLevel {
  id: string;
  /** support／resistance */
  kind: string | null;
  label: string | null;
  value: number | null;
  /** 這個水平線取自哪一根 K 線 */
  sourceTs: number | null;
  reason: string | null;
  method: string | null;
  /** 產生此標註的策略（後端未標則為 null＝共用標註） */
  strategyId: string | null;
}

export interface OverlayTrendline {
  id: string;
  label: string | null;
  upper: number | null;
  lower: number | null;
  slopePerBar: number | null;
  startTs: number | null;
  endTs: number | null;
  reason: string | null;
  method: string | null;
  strategyId: string | null;
}

export interface OverlayEvent {
  id: string;
  type: string | null;
  ts: number | null;
  price: number | null;
  label: string | null;
  reason: string | null;
  /** 計算依據（fast／slow…） */
  basis: Record<string, unknown> | null;
  strategyId: string | null;
}

export interface OverlayPosition {
  strategy: string | null;
  state: string | null;
  entryTs: number | null;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  atr: number | null;
  reason: string | null;
  strategyId: string | null;
}

export interface OverlayMarker {
  ts: number | null;
  side: string | null;
  price: number | null;
  label: string | null;
  reason: string | null;
  strategyId: string | null;
}

export interface OverlaysPayload {
  symbol: string | null;
  market: string | null;
  interval: string | null;
  barsUsed: number | null;
  /** 資料涵蓋起點 */
  dataFrom: number | null;
  /** 資料涵蓋到哪一根 K 線 */
  dataTo: number | null;
  /** 計算時間 */
  computedAt: number | null;
  levels: OverlayLevel[];
  trendlines: OverlayTrendline[];
  events: OverlayEvent[];
  positions: OverlayPosition[];
  markers: OverlayMarker[];
}

export interface BacktestStats {
  /** 累積報酬（%，含未平倉部位的浮動損益） */
  totalReturn: number | null;
  sharpe: number | null;
  /** 最大回撤（%） */
  maxDrawdown: number | null;
  /** 勝率（%）；沒有已平倉交易時為 null */
  winRate: number | null;
  /** 已平倉交易筆數 */
  trades: number | null;
  /** 已平倉部分的報酬（%） */
  realizedReturn: number | null;
  /** 未平倉部位的浮動損益（%） */
  unrealizedReturn: number | null;
}

export interface BacktestPosition {
  open: boolean;
  /** 進場價（與圖上標註同一套成交邏輯算出來） */
  entryPrice: number | null;
  entryTs: number | null;
  lastPrice: number | null;
  unrealizedPct: number | null;
  entryBasis: string | null;
  avgCost: number | null;
  lastInvestmentPrice: number | null;
  installments: number | null;
}

export interface BacktestPayload {
  symbol: string | null;
  strategy: string | null;
  interval: string | null;
  bars: number | null;
  dataFrom: number | null;
  dataTo: number | null;
  computedAt: number | null;
  stats: BacktestStats;
  /** 資料期間結束時是否還有未平倉部位 */
  hasOpenPosition: boolean;
  position: BacktestPosition | null;
  /** 計算方法出處（若後端提供） */
  method: string | null;
}

