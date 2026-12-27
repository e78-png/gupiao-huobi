export type MarketKey = "twse" | "us" | "crypto" | "gold";
export type NewsMarket = "tw" | "us";

/** 五檔的一個價位 */
export interface OrderBookLevel {
  price: number | null;
  /** 數量；台股為申報張數（TWSE 交易制度：五檔以「張」揭示） */
  size: number | null;
}

/**
 * 五檔（買賣五檔）。
 *
 * 資料來自後端實際抓到的來源（目前只有台股 MIS 提供）；抓不到就是 null，
 * 前端顯示「尚未提供」，不填任何示範數值。
 */
export interface OrderBook {
  /** 賣五檔；index 0 ＝ 賣一（最接近現價） */
  asks: OrderBookLevel[];
  /** 買五檔；index 0 ＝ 買一（最接近現價） */
  bids: OrderBookLevel[];
  best_bid: number | null;
  best_ask: number | null;
  /** 來源提供的報價時間（HH:MM:SS） */
  time: string | null;
  /** 來源提供的報價日期（YYYYMMDD） */
  date: string | null;
}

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
  /** 五檔；沒有資料就是 null */
  order_book?: OrderBook | null;
}

export interface ListItem {
  code?: string;
  symbol?: string;
  name: string;
  market?: string;
  quote?: Quote | null;
  /** 台股實際交易所：twse=上市、tpex=上櫃 */
  exchange?: string;
  exchange_label?: string;
  /** 台股分類：stock=股票、etf=ETF */
  category?: string;
  category_label?: string;
  industry_code?: string;
  industry?: string;
  etf_type?: string;
  market_label?: string;
  base_asset?: string;
  quote_asset?: string;
}

export interface SymbolsPayload {
  twse: ListItem[];
  us: ListItem[];
  crypto: ListItem[];
  /** 黃金：PAXG／XAUT 現貨代理＋期貨＋黃金 ETF */
  gold: ListItem[];
  intervals: Record<MarketKey, string[]>;
}

export interface SearchBoardFacet {
  key: string;
  label: string;
  exchange: "twse" | "tpex" | string;
  category: "stock" | "etf" | string;
  count: number;
}

export interface SearchIndustryFacet {
  code: string;
  name: string;
  count: number;
}

export interface SearchSymbolsPayload {
  query: string;
  filters: {
    market?: string;
    exchange: string;
    category: string;
    industry: string;
    limit: number;
  };
  count: number;
  total: number;
  items: ListItem[];
  facets: {
    total: number;
    exchange: { key: string; label: string; count: number }[];
    category: { key: string; label: string; count: number }[];
    boards: SearchBoardFacet[];
    industries: SearchIndustryFacet[];
  };
  catalog?: Record<string, unknown> | null;
  disclaimer?: string;
}

export interface SearchSymbolsParams {
  query?: string;
  /** twse｜us｜crypto｜gold｜all（省略＝台股） */
  market?: string;
  exchange?: string;
  category?: string;
  industry?: string;
  limit?: number;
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
  /** key 為 rsi{期間}（例如 rsi14），期間由使用者設定決定 */
  rsi: Record<string, (number | null)[]>;
}

export interface CandlesPayload {
  symbol: string;
  interval: string;
  bars: Bar[];
  indicators: Indicators | null;
  quote: Quote | null;
}

export interface NewsSymbolTag {
  symbol: string;
  name: string;
  market: "twse" | "us" | string;
}

export interface NewsItem {
  id: string;
  title: string;
  summary: string | null;
  source: string;
  published_at: string | number;
  link: string;
  market: string;
  /** 同事件跨來源合併數（1＝僅單一來源） */
  cluster_size?: number;
  /** 代表列以外仍有報導的來源名稱 */
  also_sources?: string[];
  /** 標題／摘要命中的自選清單個股 */
  symbols?: NewsSymbolTag[];
}

export interface NewsPayload {
  market: string;
  count: number;
  /** 後端實際使用的來源清單 */
  sources?: string[];
  /** 合併前的原始則數與被合併的重複數 */
  raw_count?: number;
  duplicates_merged?: number;
  items: NewsItem[];
}

/** 新聞 RSS 單一來源最近一次抓取狀態 */
export interface NewsFeedHealth {
  market: string;
  source: string;
  url: string;
  ok: boolean;
  items: number;
  latency_ms: number | null;
  http_status: number | null;
  error: string | null;
  not_modified: boolean;
  checked_at: number | null;
  last_success_at: number | null;
}

export interface NewsSourcesPayload {
  updated_at: number | null;
  summary: {
    total: number;
    ok: number;
    failed: number;
    not_modified: number;
  };
  feeds: NewsFeedHealth[];
}

/* ---------- 美股 SEC EDGAR 申報 ---------- */

export interface SecFilingItem {
  accession: string;
  symbol: string;
  cik: string | null;
  company: string | null;
  form: string;
  filing_date: string;
  report_date: string | null;
  description: string | null;
  link: string;
  fetched_at: number | null;
}

export interface SecFilingsPayload {
  count: number;
  total: number;
  updated_at: number | null;
  symbol: string | null;
  form: string | null;
  symbols: { symbol: string; company: string | null; count: number; latest_date: string }[];
  forms: { form: string; count: number }[];
  items: SecFilingItem[];
  note: string;
  sources?: { id: string; label: string; key_required: boolean }[];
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
  /** 本機已收錄情緒資料的代號（情緒只抓固定美股清單） */
  symbols?: string[];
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

export interface EventCategory {
  query: string;
  label: string;
  count: number;
  updated_at?: number | null;
}

export interface EventsPayload {
  query: string;
  /** 分类的中文标签，后端未提供时退回 query 本身 */
  label?: string;
  /** 已有资料的所有分类，供前端选单使用 */
  categories?: EventCategory[];
  count: number;
  /** 有事件的国家数 */
  countries?: number;
  updated_at?: number;
  items: EventItem[];
  /** 逐篇事件。地图按国家聚合，没有国家的事件（例如 crypto）只能靠这个列出来 */
  articles?: EventItem[];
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
  gold_symbols?: number;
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
  /** 策略層級：single_symbol（單一標的）／portfolio（跨市場配置） */
  scope: string | null;
  /** 預設可調參數（純數值；後端 Strategy.params；weights 等物件不列入） */
  params: Record<string, number>;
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
  /** 是否能畫在單一標的的 K 線圖上（組合／基本面策略為 false） */
  chartOverlay: boolean;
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
  /** 後端策略分類清單（例如 trend／mean_reversion…） */
  categories?: string[];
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
  /** 是否在價格軸顯示標籤；false＝只畫線（教學示範用來避免標籤互相蓋住） */
  axisLabel?: boolean | null;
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
  cagr: number | null;
  sharpe: number | null;
  sortino: number | null;
  volatility: number | null;
  /** 年化報酬／最大回撤（倍數） */
  calmar: number | null;
  /** 最大回撤（%） */
  maxDrawdown: number | null;
  /** 最大回撤最長水下期間（K 線根數） */
  maxDrawdownDurationBars: number | null;
  maxDrawdownRecovered: boolean | null;
  /** 買進持有基準報酬（%） */
  benchmarkReturn: number | null;
  benchmarkMaxDrawdown: number | null;
  /** 策略報酬 − 買進持有報酬（百分點） */
  excessReturn: number | null;
  beta: number | null;
  /** 勝率（%）；沒有已平倉交易時為 null */
  winRate: number | null;
  /** 已平倉交易筆數 */
  trades: number | null;
  /** 平均每筆已平倉交易報酬（%） */
  avgTradeReturn: number | null;
  /** 已平倉部分的報酬（%） */
  realizedReturn: number | null;
  /** 未平倉部位的浮動損益（%） */
  unrealizedReturn: number | null;
  /** 已平倉交易品質（報酬為 %） */
  profitFactor: number | null;
  payoffRatio: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  bestTrade: number | null;
  worstTrade: number | null;
  maxConsecutiveWins: number | null;
  maxConsecutiveLosses: number | null;
  /** 歷史模擬 95% VaR／CVaR（單根報酬，%） */
  var95: number | null;
  cvar95: number | null;
}

export interface BacktestCurvePoint {
  ts: number;
  /** 策略正規化權益（起始 1.0） */
  equity: number;
  /** 買進持有基準（起始 1.0）；後端未提供時為 null */
  benchmark: number | null;
  /** 策略回撤（小數，-0.1 = -10%）；後端未提供時為 null */
  drawdown: number | null;
}

export interface BacktestMonthlyReturn {
  /** YYYY-MM（台北時間月結） */
  month: string;
  /** 月報酬（%） */
  returnPct: number;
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
  monthlyReturns: BacktestMonthlyReturn[];
  equityCurve: BacktestCurvePoint[];
  /** 已平倉交易明細（最多最近 20 筆） */
  trades: BacktestTrade[];
  /** 資料期間結束時是否還有未平倉部位 */
  hasOpenPosition: boolean;
  position: BacktestPosition | null;
  /** 計算方法出處（若後端提供） */
  method: string | null;
  /** 後端狀態：flat／signal／not_available…（沒有回傳就是 null） */
  status: string | null;
  /** 後端說明（例如為什麼無法回測） */
  reason: string | null;
}

/* ------------------------------------------------------------------ *
 * 組合層級：跨市場配置與再平衡
 * ------------------------------------------------------------------ */

export interface PortfolioMarketRow {
  market: string;
  label: string;
  symbols: string[];
  symbol_count: number;
  target_weight: number | null;
  current_weight: number | null;
  drift: number | null;
  breach: boolean;
  window_return: number | null;
  suggested_trade: number | null;
}

export interface PortfolioValues {
  target_weights?: Record<string, number>;
  current_weights?: Record<string, number>;
  drift?: Record<string, number>;
  drift_threshold?: number;
  rebalance_interval?: number;
  rebalance_count?: number;
  portfolio_return?: number;
  max_drawdown?: number;
  window_bars?: number;
  window_from?: number;
  window_to?: number;
  lookback?: number;
}

export interface PortfolioPayload {
  strategy: string;
  name: string;
  scope: string;
  symbol: string;
  market: string;
  interval: string;
  computed_at: number;
  status: string;
  direction: string;
  reason: string;
  events: unknown[];
  values: PortfolioValues;
  markets: PortfolioMarketRow[];
  warnings: string[];
  method: string;
  disclaimer: string;
  data_from: number | null;
  data_to: number | null;
  bars_used: number | null;
}

/* ------------------------------------------------------------------ *
 * 基本面：本益比／股息殖利率／股價淨值比
 * ------------------------------------------------------------------ */

export interface FundamentalsRow {
  symbol: string;
  name: string | null;
  pe: number | null;
  dividend_yield: number | null;
  pb: number | null;
  as_of: string | null;
  source: string | null;
}

export interface PeerRow extends FundamentalsRow {
  pe_vs_median_pct: number | null;
}

export interface PeerTable {
  market: string;
  market_label: string;
  count: number;
  pe_sample: number;
  median_pe: number | null;
  median_dividend_yield: number | null;
  items: PeerRow[];
}

export interface MonthlyRevenueRow {
  symbol: string;
  name: string | null;
  period: string;
  market: string | null;
  industry: string | null;
  revenue_billion: number | null;
  mom_pct: number | null;
  yoy_pct: number | null;
  cum_revenue_billion: number | null;
  cum_yoy_pct: number | null;
  as_of: string | null;
  source: string | null;
  fetched_at: number | null;
}

export interface SourceRef {
  id: string;
  label: string;
  key_required?: boolean;
}

export interface MonthlyRevenuePayload {
  available: boolean;
  latest: MonthlyRevenueRow | null;
  history: MonthlyRevenueRow[];
  unit: string;
  sources: SourceRef[];
  note?: string;
}

export interface FinancialRow {
  symbol: string;
  name: string | null;
  year: number;
  season: number;
  period: string;
  period_label: string;
  statement_type: string | null;
  statement_label: string | null;
  revenue_billion: number | null;
  gross_profit_billion: number | null;
  gross_margin_pct: number | null;
  operating_income_billion: number | null;
  operating_margin_pct: number | null;
  pretax_income_billion: number | null;
  net_income_billion: number | null;
  parent_net_income_billion: number | null;
  net_margin_pct: number | null;
  eps: number | null;
  total_assets_billion: number | null;
  total_liabilities_billion: number | null;
  total_equity_billion: number | null;
  debt_ratio_pct: number | null;
  book_value_per_share: number | null;
  roe_annualized_pct: number | null;
  as_of: string | null;
  source: string | null;
  fetched_at: number | null;
}

export interface FinancialsPayload {
  available: boolean;
  latest: FinancialRow | null;
  history: FinancialRow[];
  unit: string;
  sources: SourceRef[];
  note?: string;
  notes?: string[];
  formula?: string;
}

export interface FundamentalsPayload {
  symbol: string;
  market: string;
  market_label: string;
  fundamentals: {
    pe: number | null;
    dividend_yield: number | null;
    pb: number | null;
    as_of: string | null;
    source: string | null;
    fetched_at: number | null;
  };
  monthly_revenue: MonthlyRevenuePayload;
  financials: FinancialsPayload;
  peer_table: PeerTable;
  computed_at: number;
  disclaimer: string;
}



/* ------------------------------------------------------------------ *
 * 2026-12-13 擴充：分析結論、參數測試、黃金、總體、世界局勢摘要
 * ------------------------------------------------------------------ */

/** 分析結論：白話結論＋依據＋失效條件（不只講好話） */
export interface AnalysisConclusion {
  /** 面向的主題：趨勢／動能／波動／支撐壓力／量價 */
  topic: string;
  /** 偏向：偏多／偏空／中性／震盪 */
  stance: string;
  /** 白話結論 */
  text: string;
  /** 依據：每條都含具體數值與區間 */
  evidence: string[];
  /** 反面條件：什麼情況下這個判斷會失效 */
  invalidation: string;
  /** 計算依據說明（用哪個指標、哪幾根 K 線） */
  basis: string;
}

export interface AnalysisPayload {
  symbol: string;
  name: string | null;
  market: string;
  interval: string;
  bars_used: number;
  data_from: number | null;
  data_to: number | null;
  computed_at: number;
  /** 一句話總結 */
  summary: string;
  conclusions: AnalysisConclusion[];
  /** 原始數值（前端明細表用） */
  metrics: Record<string, number | string | null>;
  disclaimer: string;
}

/** 參數測試的一列：一組參數跑出來的實際結果 */
export interface ParamTestRow {
  params: Record<string, number>;
  status: string;
  total_return: number | null;
  cagr: number | null;
  sharpe: number | null;
  max_drawdown: number | null;
  win_rate: number | null;
  trade_count: number | null;
  reason: string | null;
}

export interface ParamTestPayload {
  symbol: string;
  strategy: string;
  param: string;
  interval: string;
  rows: ParamTestRow[];
  computed_at: number;
  disclaimer: string;
}

/** 黃金報價來源與其實際延遲（現貨代理／期貨／ETF） */
export interface GoldSource {
  symbol: string;
  name: string;
  source: string;
  delayed: boolean;
  /** 實際落後幾分鐘（由資料時間算出） */
  delay_minutes: number | null;
  as_of: string | null;
  note: string;
}

export interface GoldPayload {
  label: string;
  quotes: Quote[];
  sources: GoldSource[];
  updated_at: number;
  note: string;
}

/** 總體經濟指標序列 */
export interface MacroSeries {
  id: string;
  name: string;
  unit: string;
  /** 顯示小數位數（由後端目錄決定：比率 1 位、千人 0 位…） */
  digits: number;
  frequency: string;
  /** 所屬分組：yield_curve／rates／employment／payrolls／energy */
  group: string;
  latest: number | null;
  latest_period: string | null;
  previous: number | null;
  change: number | null;
  change_pct: number | null;
  /** 近三期平均變化（月頻＝3 個月平均月增） */
  change_avg_3: number | null;
  /** 約一個月前／一年前的值（日頻按日期回推、月頻按月份回推） */
  value_1m_ago: number | null;
  value_1y_ago: number | null;
  change_yoy: number | null;
  as_of: string | null;
  source: string;
  /** 實際落後幾天（資料期與發布期的落差） */
  delay_days: number | null;
  note: string;
  history: { period: string; value: number }[];
}

export interface MacroGroup {
  key: string;
  label: string;
  note: string;
}

export interface MacroPayload {
  series: MacroSeries[];
  groups: MacroGroup[];
  updated_at: number;
  note: string;
  sources: { id: string; label: string; url: string; key_required: boolean }[];
}

/** 世界局勢摘要（GDELT 事件地圖的摘要層） */
export interface WorldSummaryPayload {
  query: string;
  count: number;
  countries: number;
  updated_at: number | null;
  top_countries: {
    country: string;
    country_name: string;
    count: number;
    share: number;
  }[];
  timeline: { period: string; count: number }[];
  keywords: { word: string; count: number }[];
  headlines: {
    title: string;
    country: string;
    country_name: string;
    published_at: number;
    link: string;
  }[];
  note: string;
}

/** 回測的一筆進出明細 */
export interface BacktestTrade {
  entry_ts: number;
  entry_price: number;
  exit_ts: number;
  exit_price: number;
  return_pct: number;
  bars_held: number;
}

/* ------------------------------------------------------------------ *
 * 機會雷達：跨市場多因子透明評分
 * ------------------------------------------------------------------ */

export interface ScreenerFactorDef {
  key: string;
  label: string;
  weight: number;
}

export interface ScreenerMetrics {
  price: number | null;
  change_pct: number | null;
  ret5_pct: number | null;
  ret20_pct: number | null;
  ret60_pct: number | null;
  rsi14: number | null;
  macd_hist: number | null;
  ma20: number | null;
  ma60: number | null;
  atr_pct: number | null;
  vol_ratio: number | null;
  vol_trend: number | null;
  max_drawdown_60_pct: number | null;
  distance_from_high_60_pct: number | null;
  realized_vol_annual_pct: number | null;
  volume: number | null;
  pe: number | null;
  pb: number | null;
  dividend_yield_pct: number | null;
}

export interface ScreenerItem {
  symbol: string;
  name: string;
  market: string;
  market_label: string;
  /** 綜合分數 0–100 */
  score: number;
  setup: string;
  /** 五個因子分數（缺資料為 null） */
  factors: Record<string, number | null>;
  /** 實際採用的歸一化權重 */
  weights: Record<string, number>;
  highlights: string[];
  risk_flags: string[];
  metrics: ScreenerMetrics;
  as_of: number | null;
  bars: number;
}

export interface ScreenerPayload {
  generated_at: number;
  source: string;
  universe: string;
  total: number;
  showing: number;
  counts: Record<string, number>;
  factors: ScreenerFactorDef[];
  items: ScreenerItem[];
  method: string;
  warnings: string[];
  disclaimer: string;
}

/** 全球資金流：FRED 序列最新值＋歷史 */
export interface GlobalFlowSeries {
  id: string;
  name: string;
  unit: string;
  note: string;
  latest: number | null;
  previous: number | null;
  change: number | null;
  as_of: string | null;
  history: { point: string; value: number }[];
}

export interface GlobalFlowPayload {
  fred: GlobalFlowSeries[];
  fear_greed: {
    series: string;
    point: string;
    value: number;
    label: string;
    updated_at: number;
  } | null;
  funding: {
    series: string;
    point: string;
    value: number;
    label: string;
    updated_at: number;
  } | null;
  errors: string[];
  updated_at: number;
  note: string;
  sources: { id: string; label: string; key_required: boolean }[];
}

/** 台股资金流一列：三大法人＋融资融券＋估值 */
export interface TwFlowRow {
  trade_date: string;
  code: string;
  name: string | null;
  foreign_net: number | null;
  trust_net: number | null;
  dealer_net: number | null;
  total_net: number | null;
  margin_balance: number | null;
  short_balance: number | null;
  margin_buy: number | null;
  short_buy: number | null;
  pe: number | null;
  pb: number | null;
  dividend_yield: number | null;
  updated_at: number;
}

export interface TwFlowPayload {
  code: string | null;
  trade_date: string | null;
  name?: string | null;
  rows?: TwFlowRow[];
  history?: TwFlowRow[];
  updated_at: number;
  note: string;
  sources: { id: string; label: string; key_required: boolean }[];
}

/** 國外／美國新聞便條紙（signal-brief 的 120 個 feed） */
export interface WorldNewsItem {
  id: string;
  title: string;
  /** 譯文。cn 類別本來就是中文，後端會留空 */
  title_zh?: string | null;
  link: string;
  summary?: string | null;
  source?: string | null;
  category: string;
  weight: number;
  style?: string | null;
  lang: string;
  published_at?: number | null;
  /** 同事件跨來源合併數與其他來源（後端近似重複合併） */
  cluster_size?: number;
  also_sources?: string[];
}

export interface WorldNewsCategory {
  category: string;
  count: number;
  updated_at?: number | null;
}

export interface WorldNewsPayload {
  count: number;
  raw_count?: number;
  category: string;
  /** 實際使用的翻譯軌：gemini／gtx／argos／none */
  engine: string;
  updated_at?: number | null;
  note?: string;
  categories: WorldNewsCategory[];
  available_categories: { category: string; feeds: number }[];
  items: WorldNewsItem[];
}

/* ------------------------------------------------------------------ *
 * 市場總覽：台股／美股／黃金／加密貨幣一眼看完
 * ------------------------------------------------------------------ */

/** 大盤風向球（加權指數、美股指數、PAXG／GC、BTC…） */
export interface OverviewBenchmark {
  id: string;
  name: string;
  price: number | null;
  change: number | null;
  change_pct: number | null;
  as_of: string | null;
  source: string | null;
  delayed: boolean;
  /** 近 30 日收盤（舊→新） */
  spark: number[];
}

export interface OverviewItem {
  symbol: string;
  name: string;
  price: number | null;
  prev_close: number | null;
  change: number | null;
  change_pct: number | null;
  volume: number | null;
  ts: number | null;
  as_of: string | null;
  source: string | null;
  delayed: boolean;
  /** 近 30 日收盤（舊→新） */
  spark: number[];
}

export interface OverviewBrief {
  symbol: string;
  name: string;
  price: number | null;
  change_pct: number | null;
}

export interface OverviewMarket {
  key: MarketKey;
  label: string;
  sub: string;
  delayed: boolean;
  count: number;
  /** 已有報價的檔數 */
  covered: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  avg_change_pct: number | null;
  benchmarks: OverviewBenchmark[];
  /** 領漲前三（強→弱） */
  leaders: OverviewBrief[];
  /** 領跌前三（弱→強） */
  laggards: OverviewBrief[];
  items: OverviewItem[];
}

export interface OverviewPayload {
  markets: OverviewMarket[];
  updated_at: number;
  note: string;
  sources: string[];
}

/* ------------------------------------------------------------------ *
 * 專案諮詢代理（/api/agent/*）
 * ------------------------------------------------------------------ */

export interface AgentPreset {
  id: string;
  label: string;
  description?: string;
  base_url?: string;
  model?: string;
  needs_key?: boolean;
  local?: boolean;
  auto_model?: boolean;
  env_key?: string;
}

export interface AgentResolved {
  mode: "llm" | "builtin";
  provider?: string;
  label: string;
  base_url?: string;
  model?: string;
  note?: string;
}

export interface AgentDetectedLocal {
  label: string;
  base_url: string;
  model: string;
  free: boolean;
}

export interface AgentDetectedFree {
  label: string;
  provider: string;
  base_url: string;
  model: string;
  local: boolean;
}

export interface AgentConfigView {
  runtime?: "server" | "browser";
  provider: string;
  base_url: string;
  model: string;
  has_api_key: boolean;
  api_key_hint: string | null;
  keys_saved: string[];
  updated_at: number;
  presets: AgentPreset[];
  resolved: AgentResolved;
  env: {
    active: boolean;
    provider: string;
    base_url: string;
    model: string;
    has_api_key: boolean;
  };
  detected_local: AgentDetectedLocal[];
  detected_free?: AgentDetectedFree[];
  disclaimer: string;
}

export interface AgentConfigUpdate {
  provider: string;
  base_url?: string;
  model?: string;
  api_key?: string;
  clear_api_key?: boolean;
}

export interface AgentSource {
  label: string;
  kind?: string;
  tab?: string;
}

export interface AgentToolTrace {
  name: string;
  args?: Record<string, unknown>;
  ok: boolean;
  summary?: string;
}

export interface AgentChatPayload {
  message: string;
  history?: { role: "user" | "assistant"; content: string }[];
  context?: { symbol?: string; market?: string; tab?: string };
}

export interface AgentChatResponse {
  answer: string;
  engine: "llm" | "builtin";
  provider?: string | null;
  model?: string | null;
  label: string;
  sources: AgentSource[];
  tool_calls: AgentToolTrace[];
  notice?: string | null;
  disclaimer: string;
  computed_at: number;
}

export interface AgentModelsResult {
  models: string[];
  current?: string | null;
  notice?: string | null;
  candidates?: { label: string; base_url: string; model: string; source: string }[];
}

export interface AgentTestResult {
  ok: boolean;
  engine?: string;
  provider?: string | null;
  label?: string;
  base_url?: string;
  model?: string;
  preview?: string;
  latency_ms?: number;
  notice?: string | null;
  error?: string;
  kind?: string;
}

/* ---------- 閱讀分頁：稍後閱讀與每日日報 ---------- */

export type ReadLaterKind = "news" | "world" | "event";

export interface ReadLaterSymbol {
  symbol: string;
  name?: string;
  market?: string;
}

export interface ReadLaterInput {
  id: string;
  kind?: ReadLaterKind;
  title: string;
  original_title?: string | null;
  summary?: string | null;
  source?: string | null;
  published_at?: number | null;
  link?: string | null;
  market?: string | null;
  meta?: string[];
  symbols?: ReadLaterSymbol[];
}

export interface ReadLaterItem extends ReadLaterInput {
  kind: ReadLaterKind;
  meta: string[];
  symbols: ReadLaterSymbol[];
  saved_at: number;
}

export interface ReadLaterPayload {
  count: number;
  items: ReadLaterItem[];
}

export interface DailyReportMarketRow {
  symbol: string;
  name: string;
  price: number | null;
  change_pct: number | null;
  as_of?: string | null;
  delayed?: boolean;
}

export interface DailyReportSymbolCount {
  symbol: string;
  name: string;
  market: string;
  count: number;
}

export interface DailyReportNewsRow {
  id: string;
  title: string;
  summary?: string | null;
  source?: string | null;
  published_at?: number | null;
  link?: string | null;
  cluster_size?: number;
  also_sources?: string[];
  symbols?: ReadLaterSymbol[];
}

export interface DailyReportWorldRow {
  id: string;
  title: string;
  original_title?: string | null;
  source?: string | null;
  category?: string | null;
  published_at?: number | null;
  link?: string | null;
  cluster_size?: number;
  also_sources?: string[];
}

export interface DailyReportSecRow {
  accession: string;
  symbol: string;
  company?: string | null;
  form: string;
  filing_date: string;
  description?: string | null;
  link?: string | null;
}

export interface DailyReportDigest {
  date: string;
  window_start: number;
  window_end: number;
  window_label: string;
  generated_at: number;
  counts: {
    tw: { raw: number; events: number; merged: number };
    us: { raw: number; events: number; merged: number };
    world: { raw: number; events: number };
    sec: number;
  };
  symbols: {
    tw: DailyReportSymbolCount[];
    us: DailyReportSymbolCount[];
  };
  tw: DailyReportNewsRow[];
  us: DailyReportNewsRow[];
  world: DailyReportWorldRow[];
  world_categories: { category: string; count: number }[];
  sec: DailyReportSecRow[];
  indices: DailyReportMarketRow[];
  movers: Record<string, DailyReportMarketRow[]>;
}

export interface DailyReport {
  report_date: string;
  generated_at: number;
  engine: "llm" | "rules" | string;
  label: string;
  provider?: string | null;
  model?: string | null;
  answer: string;
  sources: AgentSource[];
  notice?: string | null;
  disclaimer: string;
  digest: DailyReportDigest | null;
}

export interface DailyReportHistoryItem {
  date: string;
  generated_at: number;
  engine?: string | null;
  label?: string | null;
  preview: string;
}

export interface DailyReportPayload {
  date: string;
  is_today: boolean;
  generated: boolean;
  report: DailyReport | null;
  digest: DailyReportDigest | null;
  history: DailyReportHistoryItem[];
}

/* ------------------------------------------------------------------ *
 * 虛擬交易（紙上交易模擬；不連券商、不下真實委託）
 * ------------------------------------------------------------------ */

export type PaperSide = "buy" | "sell";
export type PaperOrderType = "market" | "limit";
export type PaperOrderStatus = "pending" | "filled" | "cancelled" | "rejected";

export interface PaperAccount {
  cash_twd: number;
  cash_usd: number;
  initial_twd: number;
  initial_usd: number;
  reserved_twd: number;
  reserved_usd: number;
  available_twd: number;
  available_usd: number;
  created_at: number;
  reset_at: number;
}

export interface PaperFx {
  usd_twd: number | null;
  point: string | null;
  source: string;
}

export interface PaperSummary {
  cash_twd: number;
  cash_usd: number;
  market_value_twd: number;
  market_value_usd: number;
  equity_twd: number;
  equity_usd: number;
  equity_total_twd: number | null;
  initial_total_twd: number | null;
  total_return_twd: number | null;
  total_return_pct: number | null;
  unrealized_twd: number;
  unrealized_usd: number;
  realized_twd: number;
  realized_usd: number;
  fees_twd: number;
  fees_usd: number;
  taxes_twd: number;
  taxes_usd: number;
  missing_quotes: string[];
}

export interface PaperPosition {
  symbol: string;
  name: string;
  market: string;
  strategy: string;
  strategy_name: string;
  currency: string;
  quantity: number;
  avg_cost: number;
  price: number | null;
  cost_basis: number;
  market_value: number | null;
  unrealized_pnl: number | null;
  unrealized_pct: number | null;
  realized_pnl: number;
  quote_as_of: string | null;
  quote_source: string | null;
  delayed: boolean;
  change_pct: number | null;
}

export interface PaperOrder {
  id: string;
  ts: number;
  updated_at: number | null;
  market: string;
  symbol: string;
  name: string | null;
  side: PaperSide;
  order_type: PaperOrderType;
  quantity: number;
  limit_price: number | null;
  status: PaperOrderStatus;
  filled_price: number | null;
  filled_qty: number;
  gross: number | null;
  fee: number;
  tax: number;
  currency: string;
  strategy: string;
  strategy_name: string | null;
  realized_pnl: number | null;
  note: string | null;
  quote_price: number | null;
  quote_ts: number | null;
  quote_source: string | null;
  quote_as_of: string | null;
}

export interface PaperStrategyStat {
  strategy: string;
  name: string;
  buys: number;
  sells: number;
  filled_orders: number;
  pending_orders: number;
  open_positions: number;
  fees_twd: number;
  fees_usd: number;
  taxes_twd: number;
  taxes_usd: number;
  realized_twd: number;
  realized_usd: number;
  unrealized_twd: number;
  unrealized_usd: number;
  realized_total_twd: number | null;
  unrealized_total_twd: number | null;
  total_pnl_twd: number | null;
}

export interface PaperFeeRule {
  market: string;
  label: string;
  currency: string;
  unit: string;
  description: string;
}

export interface PaperPayload {
  ok: boolean;
  mode: string;
  account: PaperAccount;
  fx: PaperFx;
  summary: PaperSummary;
  positions: PaperPosition[];
  orders: PaperOrder[];
  strategy_stats: PaperStrategyStat[];
  fee_schedule: PaperFeeRule[];
  method: string;
  disclaimer: string;
  updated_at: number;
  order?: PaperOrder;
  message?: string;
}

export interface PaperOrderInput {
  symbol: string;
  market?: string;
  name?: string;
  side: PaperSide;
  order_type: PaperOrderType;
  quantity: number;
  limit_price?: number | null;
  strategy?: string;
  strategy_name?: string;
}

export interface PaperResetInput {
  initial_twd?: number;
  initial_usd?: number;
}
