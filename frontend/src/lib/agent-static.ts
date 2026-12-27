/**
 * GitHub Pages 靜態版的 AI 諮詢代理（瀏覽器直連）。
 *
 * 沒有後端可代為保管金鑰或執行工具查詢，因此：
 * - 預設順序呼叫免金鑰、且允許 CORS 的公開端點：Kilo Auto Free → LLM7.io → OVHcloud。
 * - 自填的金鑰只存在這個瀏覽器的 localStorage，只送往所選端點，不進版本庫。
 * - 行情與訊號取自頁面快照 JSON（每 15 分鐘更新），只放進提示詞，不做後端工具查詢。
 * - 端點全失敗時退回內建知識模式，用 FAQ 與快照回答。
 */
import type {
  AgentChatPayload,
  AgentChatResponse,
  AgentConfigUpdate,
  AgentConfigView,
  AgentModelsResult,
  AgentPreset,
  AgentSource,
  AgentTestResult,
} from "../types";
import { fetchData, loadMeta, loadSymbolFile, type StaticMeta } from "./static";

export const STATIC_DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。";

const STORAGE_KEY = "gup-agent-config-v1";
const MAX_MESSAGE_CHARS = 2000;
const MAX_HISTORY_MESSAGES = 6;
const CHAT_MAX_TOKENS = 900;
const STATIC_CHAT_CACHE_TTL = 15 * 60 * 1000;
const STATIC_CHAT_CACHE_MAX = 32;
const FALLBACK_SOURCE: AgentSource = { label: "股鰾專案內建知識", kind: "knowledge", tab: "總覽" };
const STATIC_CHAT_CACHE = new Map<string, { at: number; response: AgentChatResponse }>();

export const STATIC_AGENT_PRESETS: AgentPreset[] = [
  {
    id: "auto",
    label: "自動（免費雲端優先）",
    description:
      "免設定跨裝置可用：瀏覽器依序嘗試 Kilo Auto Free、LLM7.io、OVHcloud 匿名端點；全部失敗才退回內建知識模式。",
    base_url: "",
    model: "",
    needs_key: false,
    local: true,
  },
  {
    id: "free",
    label: "免費雲端 API（免金鑰）",
    description:
      "只使用免金鑰公開端點（Kilo Auto Free、LLM7.io、OVHcloud 匿名）；任何裝置連網即可用，限流時退回內建知識。",
    base_url: "",
    model: "",
    needs_key: false,
    local: true,
  },
  {
    id: "kilo",
    label: "Kilo Code（免費模型，可填 Key）",
    description: "Kilo Gateway 的 kilo-auto/free 免金鑰即可用，會自動輪替免費模型；填 API Key 可使用更多模型。",
    base_url: "https://api.kilo.ai/api/gateway",
    model: "kilo-auto/free",
    needs_key: false,
  },
  {
    id: "llm7",
    label: "LLM7.io（免金鑰，可填 Key）",
    description: "LLM7.io 公開端點免金鑰即可用；免費額度依 IP 限流，填入 API Key 可提高額度。",
    base_url: "https://api.llm7.io/v1",
    model: "gpt-oss:20b",
    needs_key: false,
  },
  {
    id: "ovhcloud",
    label: "OVHcloud AI Endpoints（匿名）",
    description: "OVHcloud 公開 open-weight 模型端點，匿名免金鑰（約 2 RPM/IP/模型）；填入 API Key 可提高限額。",
    base_url: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    model: "gpt-oss-120b",
    needs_key: false,
  },
  {
    id: "custom",
    label: "自訂 OpenAI 相容端點（需支援 CORS）",
    description:
      "任何允許本頁跨來源呼叫的 OpenAI 相容端點；靜態版由瀏覽器直接連線，金鑰只留在這個瀏覽器。",
    base_url: "",
    model: "",
    needs_key: false,
    auto_model: true,
  },
];

const PRESET_BY_ID = new Map(STATIC_AGENT_PRESETS.map((preset) => [preset.id, preset]));

type StoredProfile = { base_url: string; model: string; api_key: string };
type StoredConfig = { provider: string; profiles: Record<string, StoredProfile> };

type Candidate = {
  provider: string;
  label: string;
  base_url: string;
  model: string;
  api_key: string;
};

const PUBLIC_FREE_CANDIDATES: Candidate[] = [
  {
    provider: "kilo",
    label: "Kilo Auto Free（免金鑰）",
    base_url: "https://api.kilo.ai/api/gateway",
    model: "kilo-auto/free",
    api_key: "",
  },
  {
    provider: "llm7",
    label: "LLM7.io（免金鑰）",
    base_url: "https://api.llm7.io/v1",
    model: "gpt-oss:20b",
    api_key: "",
  },
  {
    provider: "ovhcloud",
    label: "OVHcloud AI Endpoints（匿名）",
    base_url: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    model: "gpt-oss-120b",
    api_key: "",
  },
];

const STATIC_FAQS: { id: string; title: string; tab: string; text: string; keywords: string[] }[] = [
  {
    id: "faq_realtime",
    title: "資料即時性與延遲",
    tab: "總覽",
    text:
      "各市場資料來源與時效不同：台股（上市・上櫃・ETF）盤中為 mis.twse.com.tw 官方報價，約 3–5 秒延遲，由後端輪詢（上櫃日線為 yfinance .TWO 每日收盤）；加密貨幣為 Binance WebSocket 逐筆即時；美股為 yfinance 每日收盤資料，非即時；黃金 PAXGUSDT／XAUTUSDT 為 Binance 24 小時現貨代理報價，GCF／MGC 為 COMEX 期貨、GLD／IAU／SGOL／GLDM 為黃金 ETF 每日收盤（yfinance）。靜態 GitHub Pages 模式每 15 分鐘抓一次公開來源，不是逐筆即時。",
    keywords: ["即時", "實時", "延遲", "多久", "更新", "頻率", "美股", "台股", "盤中", "收盤", "yfinance", "websocket"],
  },
  {
    id: "faq_static",
    title: "靜態模式與常駐後端差異",
    tab: "總覽",
    text:
      "本專案有兩種執行方式：常駐本機版有 Python FastAPI 後端、排程與 SQLite，AI 諮詢可用工具查詢完整資料；靜態版由 GitHub Actions 每 15 分鐘產出快照 JSON，沒有後端，但右下角 AI 諮詢仍可在瀏覽器直接呼叫免金鑰免費雲端端點（Kilo Auto Free、LLM7.io、OVHcloud）或自填 API Key，行情以頁面快照為準。",
    keywords: ["靜態", "github pages", "static", "部署", "docker", "後端", "常駐", "離線", "啟動"],
  },
  {
    id: "faq_backtest",
    title: "回測績效怎麼解讀",
    tab: "策略",
    text:
      "回測是用歷史 K 線依策略規則模擬進出場的結果。重點指標：總報酬／CAGR（累積與年化報酬）、最大回撤（權益曲線從高點滑落的最大幅度）、Sharpe／Sortino（每承擔一單位風險換到多少報酬）、交易次數、勝率與平均每筆報酬。限制：目前回測未計手續費、交易稅、滑價、股利與資金成本；不同期間、參數與標的結果差很多，過去績效不代表未來。",
    keywords: ["回測", "backtest", "績效", "報酬", "年化", "cagr", "夏普", "sharpe", "sortino", "回撤", "drawdown", "勝率", "手續費", "滑價"],
  },
  {
    id: "faq_signal",
    title: "策略訊號如何計算與顯示",
    tab: "策略",
    text:
      "訊號不是寫死的：後端讀取實際 K 線，依 strategies.py 的規則即時計算，每筆訊號附 reason（為什麼持有或空手）、事件標記（進出場點）與資料時間 data_to。圖上標記、進出場價位、教學頁每一步數值都出自同一套計算；持倉中會顯示進場價、停損／停利與未實現報酬。本專案只提供判讀，不做自動下單。",
    keywords: ["訊號", "signal", "進場", "出場", "持倉", "空手", "標記", "停損", "停利", "怎麼算", "reason"],
  },
  {
    id: "faq_portfolio",
    title: "資產配置與再平衡",
    tab: "策略",
    text:
      "「資產配置與再平衡」是組合層級策略，不是單一標的技術訊號。做法是先設定台股、美股、黃金、加密貨幣等市場的目標權重，用 180 日視窗計算目前權重；偏離目標超過門檻時提示再平衡方向。目的在維持風險比例，不是預測漲跌；未計匯率與交易成本。",
    keywords: ["資產配置", "配置", "再平衡", "rebalance", "權重", "組合", "偏離", "門檻", "目標比例"],
  },
  {
    id: "faq_screener",
    title: "機會雷達（多因子篩選）怎麼看",
    tab: "策略",
    text:
      "機會雷達是跨市場（台股、美股、加密貨幣、黃金）的規則式多因子排名，分數 0–100。因子權重：趨勢 30%、動能 30%、量能 15%、風險 15%、基本面 10%；缺資料的因子不計入並把其餘權重重新歸一化。每檔會標出燈號（例如強勢趨勢、偏多整理、區間整理、偏弱、超賣觀察、強勢高波動）、亮點與風險提醒。評分只是研究排序，不是預測，也不構成投資建議；靜態快照版不含基本面與黃金標的。",
    keywords: ["機會雷達", "多因子", "選股", "篩選", "強勢股", "評分", "排名", "screener"],
  },
  {
    id: "faq_fundamentals",
    title: "基本面資料來源與欄位",
    tab: "策略",
    text:
      "基本面快照：台股上市用 TWSE OpenAPI BWIBBU_ALL、上櫃用 TPEx OpenAPI、美股用 yfinance；欄位含本益比 pe、股息殖利率 dividend_yield、股價淨值比 pb、資料日期 as_of，並與同市場自選清單中位數比較。台股另從 TWSE／TPEx OpenAPI 抓月營收（當月營收、月增、年增、累計年增）與季報（營收、毛利率、營益率、淨利率、EPS、年化 ROE、負債比、每股淨值）；金融／證券業欄位不同，缺值保留 null 不補預設值。低本益比或高殖利率可能是基本面惡化（價值陷阱），不能單獨當買賣依據。",
    keywords: ["基本面", "本益比", "pe", "殖利率", "股息", "股利", "淨值比", "pb", "valuation", "價值", "中位數", "月營收", "營收", "毛利率", "營益率", "淨利率", "每股盈餘", "eps", "roe", "負債比"],
  },
  {
    id: "faq_news_events",
    title: "新聞、全球事件與社群情緒來源",
    tab: "事件",
    text:
      "台股新聞：鉅亨、MoneyDJ、中央社財經、Yahoo 股市等 RSS；美股新聞：RSS 來源。全球事件：GDELT DOC 2.0 API（免 key，限每 5 秒 1 次），主題含 economy／geopolitics／politics／tech／markets／crypto／taiwan。美股社群情緒：Stocktwits API v2（免 key）。新聞與事件為輔助資訊，標題可能與實際行情無直接因果。",
    keywords: ["新聞", "news", "事件", "event", "gdelt", "地緣", "政治", "情緒", "sentiment", "stocktwits", "rss", "頭條"],
  },
  {
    id: "faq_tools",
    title: "CLI、MCP 與 API 的使用方式",
    tab: "總覽",
    text:
      "除了網頁介面，本機／容器版還提供：CLI（scripts/cli.bat 或 python -m app.cli）可查詢行情、K 線、新聞、事件、策略訊號與回測，search 可用 --market 指定 twse／us／crypto／gold／all 搜尋完整市場目錄；MCP server（backend/app/mcp_server.py）提供 24 個唯讀工具（含 search_symbols，支援 market 參數）；HTTP API 含 /api/health、/api/overview、/api/quote?symbol=2330、/api/symbols/search?market=us&q=AAPL、/api/strategies、/api/signals、/api/backtest 等，AI 諮詢在 /api/agent/chat。所有工具都是唯讀，不會修改資料庫或下單。靜態 GitHub Pages 版沒有這些後端端點與工具查詢。",
    keywords: ["cli", "mcp", "api", "指令", "工具", "自動化", "串接", "端點", "endpoint", "agent", "諮詢"],
  },
  {
    id: "faq_strategy_list",
    title: "專案內建策略有哪些",
    tab: "策略",
    text:
      "本專案有 10 個策略：均線交叉（sma_cross）、唐奇安通道突破（donchian_breakout）、布林均值回歸（bollinger_reversion）、RSI 超賣回歸（rsi_reversion）、12-1 動能（momentum_12_1）、波動率目標（volatility_target）、定期定額（dca）、網格交易（grid_trading）、資產配置與再平衡（rebalance_allocation，組合層級）、價值與股息（value_dividend，基本面）。每個策略都有白話說明、進出場規則、優缺點、難度、風險等級與公開文獻出處。",
    keywords: ["策略", "有哪些", "清單", "列表", "strategy", "差別", "推薦", "哪個", "入門", "種類"],
  },
  {
    id: "faq_risk",
    title: "風險提示與使用範圍",
    tab: "總覽",
    text:
      "本專案定位是輔助判讀工具，不是投資建議，也不做自動下單。所有訊號、回測與基本面比較都可能出錯或過時；資料來源（TWSE、yfinance、Binance、GDELT、Stocktwits 等）各有延遲、限流與授權限制。任何決策與風險由使用者自行承擔。介面固定顯示：「" +
      STATIC_DISCLAIMER +
      "」。",
    keywords: ["風險", "免責", "投資建議", "下單", "自動交易", "安全", "可靠", "準嗎", "保證", "獲利", "虧損"],
  },
  {
    id: "faq_grid_dca",
    title: "網格交易與定期定額的差別",
    tab: "策略",
    text:
      "定期定額（dca）：每隔固定 N 根 K 線投入固定金額，進場價採加權平均成本，重點是攤平進場時點，適合長線定期投入。網格交易（grid_trading）：在參考價上下鋪等距價格格，跌一格買、漲一格賣，重點是震盪區間價差，單邊下跌會一路加倉。兩者都不是保本策略；定期定額怕長期單邊下跌，網格怕趨勢單邊行情與交易成本侵蝕。",
    keywords: ["網格", "grid", "定期定額", "dca", "分批", "攤平", "加碼", "成本", "差別", "定額"],
  },
  {
    id: "faq_setup",
    title: "下載後怎麼啟動與設定 AI",
    tab: "總覽",
    text:
      "本機安裝需求：Python 3.11+（專案以 3.14 開發）與 Node.js 20.19+／22.12+（含 npm，用來建置前端）。Windows 可用 scripts\\install-deps.bat 與 scripts\\start-all.bat 一鍵安裝啟動；macOS／Linux 用 scripts/install-deps.sh 與 scripts/start-all.sh，或直接用 Docker（docker compose up -d）。後端預設 http://127.0.0.1:8000，首次啟動會自動建立 data/market.db，不需任何 API Key。AI 諮詢預設自動使用免金鑰免費雲端端點（Kilo Auto Free、LLM7.io、OVHcloud），任何裝置連網即可用；全部失敗才退回內建知識模式。也可在「模型」設定選免費額度供應商或填自己的 API Key。靜態 Pages 版沒有後端，改由瀏覽器直連免費端點，金鑰只存在該瀏覽器。",
    keywords: ["安裝", "啟動", "下載", "執行", "怎麼用", "設定", "docker", "python", "node", "8000", "api key", "金鑰"],
  },
  {
    id: "faq_ai_free",
    title: "免費 AI 端點與金鑰安全",
    tab: "總覽",
    text:
      "靜態版與自動模式的免費雲端順序：Kilo Auto Free（免金鑰、支援工具呼叫）→ LLM7.io（免金鑰，額度依 IP 限流）→ OVHcloud AI Endpoints（匿名，約 2 RPM/IP/模型）。免費端點可能限流、排隊或臨時調整模型，失敗時會自動換下一個，最後退回內建知識。常駐版自填金鑰只存本機 SQLite；靜態版金鑰只存瀏覽器 localStorage，不隨設定匯出、不會顯示在畫面上。",
    keywords: ["免費", "金鑰", "api key", "llm7", "kilo", "ovh", "ovhcloud", "限流", "cors", "模型", "供應商", "安全"],
  },
  {
    id: "faq_data_sources",
    title: "各市場資料來源與更新頻率",
    tab: "總覽",
    text:
      "・台股：本機版上市盤中報價取自 mis.twse.com.tw（約 3–5 秒延遲、後端每 3 秒輪詢）；日線與基本面前往 TWSE／TPEx OpenAPI；目錄約 2,380 檔。\n・美股：報價、日線與基本面由 yfinance 取得，每日收盤為準、非即時；完整目錄來自 SEC company_tickers.json（約 10,300 檔），搜尋選取非自選標的時即時補抓日線。\n・加密貨幣：Binance WebSocket 逐筆即時；完整目錄為 Binance 全部 USDT 現貨交易對（約 540 檔）；黃金 PAXGUSDT／XAUTUSDT 為 24 小時加密市場代理報價，GCF／MGC 期貨與 GLD／IAU／SGOL／GLDM 等 ETF 為 yfinance 收盤資料。\n・新聞與事件：台股與美股 RSS、GDELT DOC 2.0 全球事件、Stocktwits 美股情緒（並行抓取全部美股自選標的，選填 Reddit OAuth 補充）。\n・靜態 GitHub Pages 版：由 GitHub Actions 每 15 分鐘產出快照 JSON，行情、訊號、新聞與事件都是快照，不是逐筆即時；catalog.json 收錄完整市場目錄供搜尋。",
    keywords: ["資料來源", "來源", "更新頻率", "排程", "twse", "tpex", "mis", "yfinance", "binance", "paxg", "xaut", "gcf", "gld", "gdelt", "stocktwits", "rss", "抓資料"],
  },
  {
    id: "faq_analysis",
    title: "技術面綜合分析怎麼看",
    tab: "分析",
    text:
      "「技術面綜合分析」由實際 K 線計算五個面向，每個結論都附依據、失效條件與資料期間：\n・趨勢：MA5／MA20／MA60 排列與斜率，判斷偏多、偏空或區間。\n・動能：RSI(14)、MACD(12,26,9) 與近 20 根報酬。\n・波動：ATR(14) 與 20 日年化已實現波動。\n・支撐壓力：近 120 根 K 線的分形高低點。\n・量價關係：最新成交量相對 20 日均量與近 5 根價格變化。\n結論是規則化輔助判讀，不是預測；各面向可能互相矛盾，需一起看失效條件。靜態版沒有後端分析工具，需到「分析」分頁查看或改用本機版。",
    keywords: ["技術分析", "技術面", "綜合分析", "支撐", "壓力", "atr", "macd", "rsi", "均線", "量價", "分析", "趨勢", "動能", "波動"],
  },
  {
    id: "faq_overview",
    title: "市場總覽與風向球",
    tab: "總覽",
    text:
      "「總覽」整合台股、美股、加密貨幣與黃金的市場狀態：每個市場顯示上漲／下跌／平盤家數、平均漲跌幅、市場風向球（基準指數或代表標的）與領漲／領跌清單。台股為盤中即時（約 3–5 秒延遲）；美股、黃金等可能延遲或為收盤資料。總覽是觀察市場廣度與資金方向的入口，不代表個股買賣建議。",
    keywords: ["總覽", "市場總覽", "大盤", "風向球", "漲跌家數", "上漲家數", "下跌家數", "領漲", "領跌", "盤勢", "市場廣度", "overview"],
  },
  {
    id: "faq_symbols",
    title: "支援哪些標的與代號",
    tab: "總覽",
    text:
      "本專案支援：\n・台股：完整目錄涵蓋上市／上櫃股票與 ETF（約 2,380 檔，如 2330 台積電、2317 鴻海、2454 聯發科、6488 環球晶、0050 元大台灣50）；backend/config/symbols.json 另有預設自選清單（100 檔）。靜態版搜尋快照的 catalog.json，單檔分析仍以快照收錄標的為主。\n・美股：完整目錄來自 SEC company_tickers.json（約 10,300 檔，如 AAPL、MSFT、NVDA、TSLA、XEL、SPY、QQQ）與指數 TWII、SPX、IXIC、DJI、SOX、VIX；自選清單預設約 118 檔熱門個股與 ETF。\n・加密貨幣：完整目錄為 Binance 全部 USDT 現貨交易對（約 540 檔，如 BTCUSDT、ETHUSDT、SOLUSDT、FETUSDT）；自選清單預設 70 檔。黃金含 PAXGUSDT、XAUTUSDT 現貨代理、GCF／MGC 期貨與 GLD／IAU／SGOL／GLDM 等 ETF。\n・輸入中文名稱（台積電、比特幣、黃金）也能辨識；目錄內未收錄於自選清單的標的，常駐版選取後會即時補抓報價與 K 線。",
    keywords: ["標的", "代號", "股票代碼", "支援", "哪些股票", "清單", "symbols", "2330", "台積電", "比特幣", "黃金", "指數", "paxg", "xaut", "gcf", "gld"],
  },
];

const SYMBOL_ALIASES: Record<string, string[]> = {
  "2330": ["台積電", "台積", "tsmc"],
  "2317": ["鴻海", "foxconn"],
  "2454": ["聯發科", "mediatek"],
  "2308": ["台達電"],
  "2603": ["長榮"],
  "2609": ["陽明"],
  BTCUSDT: ["比特幣", "bitcoin", "btc"],
  ETHUSDT: ["以太幣", "以太坊", "ethereum", "eth"],
  SOLUSDT: ["solana", "sol"],
  PAXGUSDT: ["黃金", "金價", "黃金價格", "gold", "paxg"],
  XAUTUSDT: ["xaut", "tether gold"],
  GCF: ["gcf", "黃金期貨", "comex 黃金"],
  GLD: ["gld", "黃金 etf"],
  AAPL: ["蘋果", "apple"],
  NVDA: ["輝達", "英偉達", "nvidia"],
  TSLA: ["特斯拉", "tesla"],
  MSFT: ["微軟", "microsoft"],
  SPY: ["標普500", "s&p500", "s&p 500", "sp500"],
  QQQ: ["納斯達克100", "nasdaq100"],
  TWII: ["加權指數", "台股大盤", "大盤"],
  VIX: ["恐慌指數", "vix"],
};

const QUOTE_HINT = /(價格|股價|報價|現價|多少|漲跌|漲幅|跌幅|收盤|行情|走勢|price|quote)/i;
const RULE_LIVE_HINT = /(價格|股價|報價|現價|漲跌|漲幅|跌幅|收盤|行情|走勢|price|quote)/i;
const NEWS_HINT = /(新聞|頭條|news)/i;
const EVENTS_HINT = /(事件|地緣|全球|gdelt)/i;
const FUND_HINT = /(基本面|本益比|殖利率|淨值比|股息|valuation|財報)/i;
const RULE_HINT = /(規則|是什麼|什麼是|怎麼算|如何計算|原理|說明|教學|優缺點|風險|差別|定義|介紹|意思|適用|如何運作)/;
const CONCEPT_HINT = /(規則|是什麼|什麼是|怎麼算|如何計算|原理|說明|教學|優缺點|風險|差別|定義|介紹|意思|適用|如何運作|怎麼看|怎麼解讀|有哪些|欄位|代表|意義|解讀|怎麼用)/;
const NOW_HINT = /(現在|目前|當前|今天|最新|近期|這檔|這支|這隻|這一個|該股|手上|持股)/;
const CTX_REF = /(這檔|這支|這隻|這一個|該股|它|這家公司|這家)/;
const MARKET_SUBJECT = /(美股|台股|大盤|市場|加密|比特幣|黃金|油價|日股|陸股|港股|全球)/;
const OVERVIEW_SUBJECT = /(美股|台股|大盤|市場|加密|虛擬貨幣|比特幣|黃金|日股|陸股|港股)/;
const BROAD_MARKET_HINT = /(行情|股市|盤中|盤後)/;
const SIGNAL_HINT = /(訊號|signal|進場|出場|持倉|空手|該買|可以買|能買|值得買|買點|賣點|持有|看多|看空|方向|策略怎麼看)/i;
const ANALYSIS_HINT = /(技術分析|技術面|綜合分析|支撐|壓力|量價|atr|macd|analy|trend|momentum)/i;
const BACKTEST_HINT = /(回測|backtest|績效|年化|cagr|夏普|sharpe|sortino|勝率|最大回撤)/i;
const OVERVIEW_HINT = /(總覽|大盤|市場如何|市場狀況|市場概況|漲跌家數|風向球|overview|盤勢|市場廣度)/i;
const SCREENER_HINT = /(機會雷達|多因子|選股|篩選|強勢股|弱勢股|強勢標的|潛力股|評分最高|分數最高|綜合評分|掃描市場|觀察名單|選股名單)/i;

function screenerHint(message: string): boolean {
  return SCREENER_HINT.test(message) || /(排名|排行)/.test(message) && /(評分|分數|標的|股票|強勢|多因子)/.test(message);
}

function detectScreenerMarket(message: string): string {
  const hits: string[] = [];
  if (/(台股|台積電|台灣|上市櫃|上市|上櫃|twse|taiwan)/i.test(message)) hits.push("twse");
  if (/(美股|美國|nasdaq|s&p|道瓊|那斯達克|nyse)/i.test(message)) hits.push("us");
  if (/(加密|虛擬貨幣|比特幣|比特|btc|eth|crypto)/i.test(message)) hits.push("crypto");
  if (/(黃金|gold|xau|paxg)/i.test(message)) hits.push("gold");
  return hits.length === 1 ? hits[0] : "all";
}

function screenerMarketLabel(market: string): string {
  return market === "twse" ? "台股" : market === "us" ? "美股" : market === "crypto" ? "加密" : market === "gold" ? "黃金" : "跨市場";
}

const STRATEGY_ALIASES: Record<string, string[]> = {
  sma_cross: ["均線交叉", "均線", "移動平均", "sma", "sma_cross", "黃金交叉", "死亡交叉", "ma20", "ma60"],
  donchian_breakout: ["唐奇安", "通道突破", "突破策略", "donchian", "donchian_breakout", "創新高", "突破上緣", "突破"],
  bollinger_reversion: ["布林", "布林通道", "bollinger", "bollinger_reversion", "回歸中軌", "均值回歸"],
  rsi_reversion: ["rsi", "rsi_reversion", "超賣", "超買", "相對強弱"],
  momentum_12_1: ["動能", "momentum", "momentum_12_1", "12-1", "動能策略"],
  volatility_target: ["波動率目標", "volatility_target", "volatility target", "目標波動", "波動率控制", "波動率"],
  dca: ["定期定額", "dca", "平均成本", "分批投入"],
  grid_trading: ["網格", "網格交易", "grid_trading", "grid"],
  rebalance_allocation: ["再平衡", "資產配置", "rebalance_allocation", "rebalance", "配置策略"],
  value_dividend: ["value_dividend", "價值股", "價值策略", "高股息", "價值與股息", "價值"],
};

type StaticStrategy = { id: string; name: string; raw: Record<string, unknown> };

function listStrategies(meta: StaticMeta | null): StaticStrategy[] {
  const items = Array.isArray(meta?.strategies) ? meta.strategies : [];
  const out: StaticStrategy[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const id = String(raw.id || "").trim();
    if (!id) continue;
    out.push({ id, name: String(raw.name || id).trim(), raw });
  }
  return out;
}

function aliasHit(alias: string, text: string): boolean {
  const token = alias.trim().toLowerCase();
  if (!token) return false;
  if (/^[a-z0-9_-]+$/.test(token)) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9_])${escaped}(?![a-z0-9_])`).test(text);
  }
  return text.includes(token);
}

function detectStrategyIds(message: string, meta: StaticMeta | null): string[] {
  const lowered = (message || "").toLowerCase();
  const byId = new Map(listStrategies(meta).map((s) => [s.id, s]));
  const found: string[] = [];
  for (const id of Object.keys(STRATEGY_ALIASES)) {
    const info = byId.get(id);
    const aliases = new Set<string>([id, ...(info ? [info.name, info.name.split("（")[0]] : []), ...(STRATEGY_ALIASES[id] || [])]);
    for (const alias of Array.from(aliases).sort((a, b) => b.length - a.length)) {
      if (aliasHit(alias, lowered)) {
        found.push(id);
        break;
      }
    }
  }
  return found.slice(0, 2);
}

function isRuleQuestion(message: string, strategyIds: string[]): boolean {
  if (!strategyIds.length) return false;
  if (NOW_HINT.test(message)) return false;
  if (!RULE_HINT.test(message)) return false;
  const liveOverride =
    RULE_LIVE_HINT.test(message) ||
    FUND_HINT.test(message) ||
    BACKTEST_HINT.test(message) ||
    NEWS_HINT.test(message) ||
    EVENTS_HINT.test(message) ||
    OVERVIEW_HINT.test(message);
  return !liveOverride;
}

function resolveTargetSymbols(
  message: string,
  explicitSymbols: string[],
  ruleOnly: boolean,
  context: { symbol?: string } | undefined,
): string[] {
  if (ruleOnly) return [];
  if (explicitSymbols.length) return explicitSymbols.slice(0, 2);
  const ctxSymbol = String(context?.symbol || "").trim().toUpperCase();
  if (!ctxSymbol) return [];
  if ((MARKET_SUBJECT.test(message) || BROAD_MARKET_HINT.test(message)) && !CTX_REF.test(message)) return [];
  const ctxRef = CTX_REF.test(message);
  if (!ctxRef && !NOW_HINT.test(message) && CONCEPT_HINT.test(message)) return [];
  const liveWords =
    RULE_LIVE_HINT.test(message) ||
    SIGNAL_HINT.test(message) ||
    ANALYSIS_HINT.test(message) ||
    BACKTEST_HINT.test(message) ||
    /分析|技術/.test(message) ||
    FUND_HINT.test(message);
  if (CTX_REF.test(message) || liveWords) return [ctxSymbol];
  return [];
}

function normalizeBase(url: string): string {
  let text = (url || "").trim();
  if (text.endsWith("/chat/completions")) text = text.slice(0, -"/chat/completions".length);
  if (text.endsWith("/models")) text = text.slice(0, -"/models".length);
  return text.replace(/\/+$/, "");
}

function validateBase(url: string): string {
  const cleaned = normalizeBase(url);
  if (!cleaned) return "";
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error("API Base URL 格式不正確");
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new Error("API Base URL 必須是 http:// 或 https:// 開頭的完整網址");
  }
  if (parsed.username || parsed.password) {
    throw new Error("API Base URL 不可包含帳號或密碼，請改用 API Key 欄位");
  }
  return cleaned;
}

function maskKey(key: string): string | null {
  if (!key) return null;
  if (key.length <= 6) return "•".repeat(key.length);
  return `${key.slice(0, 3)}••••${key.slice(-2)}`;
}

function presetFor(provider: string): AgentPreset {
  return PRESET_BY_ID.get(provider) ?? PRESET_BY_ID.get("custom")!;
}

function readStored(): StoredConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { provider: "auto", profiles: {} };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return { provider: "auto", profiles: {} };
    const obj = parsed as Record<string, unknown>;
    const provider = typeof obj.provider === "string" && PRESET_BY_ID.has(obj.provider) ? obj.provider : "auto";
    const profiles: Record<string, StoredProfile> = {};
    const rawProfiles = obj.profiles;
    if (rawProfiles && typeof rawProfiles === "object") {
      for (const [pid, value] of Object.entries(rawProfiles as Record<string, unknown>)) {
        if (!PRESET_BY_ID.has(pid) || !value || typeof value !== "object") continue;
        const p = value as Record<string, unknown>;
        profiles[pid] = {
          base_url: typeof p.base_url === "string" ? p.base_url : "",
          model: typeof p.model === "string" ? p.model : "",
          api_key: typeof p.api_key === "string" ? p.api_key : "",
        };
      }
    }
    return { provider, profiles };
  } catch {
    return { provider: "auto", profiles: {} };
  }
}

function writeStored(config: StoredConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    throw new Error("無法寫入瀏覽器 localStorage（可能處於私密模式或空間不足）");
  }
}

function isAutoScope(provider: string): boolean {
  return provider === "auto" || provider === "free";
}

function viewFrom(stored: StoredConfig): AgentConfigView {
  const provider = PRESET_BY_ID.has(stored.provider) ? stored.provider : "auto";
  const preset = presetFor(provider);
  const profile = stored.profiles[provider] ?? { base_url: "", model: "", api_key: "" };
  const baseUrl = isAutoScope(provider) ? "" : profile.base_url || preset.base_url || "";
  const model = isAutoScope(provider) ? "" : profile.model || preset.model || "";
  const apiKey = isAutoScope(provider) ? "" : profile.api_key;
  const hasKey = Boolean(apiKey);
  let resolved: AgentConfigView["resolved"];
  if (isAutoScope(provider)) {
    resolved = {
      mode: "llm",
      provider: "free-cloud",
      label: preset.label,
      base_url: "",
      model: "",
      note:
        "靜態版在瀏覽器直接依序嘗試 Kilo Auto Free → LLM7.io → OVHcloud，全部失敗才退回內建知識回答；行情取自頁面快照，非逐筆即時。",
    };
  } else {
    const needsKey = Boolean(preset.needs_key);
    const autoModel = Boolean(preset.auto_model || preset.local);
    const ready = Boolean(baseUrl && (model || autoModel) && (!needsKey || hasKey));
    resolved = {
      mode: ready ? "llm" : "builtin",
      provider,
      label: `${preset.label}${model ? `（${model}）` : ""}`,
      base_url: baseUrl,
      model,
      note: hasKey
        ? "金鑰只存在這個瀏覽器的 localStorage，僅送往所選端點。"
        : needsKey
          ? "此供應商需要 API Key，尚未設定時會使用內建知識模式。"
          : "免金鑰即可使用；若端點限流或失敗，會退回內建知識模式。",
    };
  }
  return {
    runtime: "browser",
    provider,
    base_url: baseUrl,
    model,
    has_api_key: hasKey,
    api_key_hint: maskKey(apiKey),
    keys_saved: Object.keys(stored.profiles).filter((pid) => Boolean(stored.profiles[pid]?.api_key)),
    updated_at: 0,
    presets: STATIC_AGENT_PRESETS,
    resolved,
    env: { active: false, provider: "", base_url: "", model: "", has_api_key: false },
    detected_local: [],
    detected_free: isAutoScope(provider)
      ? PUBLIC_FREE_CANDIDATES.map((c) => ({
          label: c.label,
          provider: c.provider,
          base_url: c.base_url,
          model: c.model,
          local: false,
        }))
      : [],
    disclaimer: STATIC_DISCLAIMER,
  };
}

type EffectiveProvider = {
  provider: string;
  preset: AgentPreset;
  baseUrl: string;
  model: string;
  apiKey: string;
  needsKey: boolean;
  autoScope: boolean;
};

function effectiveFromPayload(payload: AgentConfigUpdate | undefined, stored: StoredConfig): EffectiveProvider {
  const provider =
    payload?.provider && PRESET_BY_ID.has(payload.provider)
      ? payload.provider
      : PRESET_BY_ID.has(stored.provider)
        ? stored.provider
        : "custom";
  const preset = presetFor(provider);
  const autoScope = isAutoScope(provider);
  if (autoScope) {
    return { provider, preset, baseUrl: "", model: "", apiKey: "", needsKey: false, autoScope };
  }
  const existing = stored.profiles[provider] ?? { base_url: "", model: "", api_key: "" };
  const hasPayload = Boolean(payload);
  const baseUrl = hasPayload
    ? validateBase(String(payload?.base_url ?? "")) || preset.base_url || ""
    : existing.base_url || preset.base_url || "";
  const model = hasPayload
    ? String(payload?.model ?? "").trim() || preset.model || ""
    : existing.model || preset.model || "";
  let apiKey = existing.api_key;
  if (payload?.clear_api_key) apiKey = "";
  const incoming = String(payload?.api_key ?? "").trim();
  if (incoming && !incoming.includes("•")) apiKey = incoming;
  return {
    provider,
    preset,
    baseUrl,
    model,
    apiKey,
    needsKey: Boolean(preset.needs_key),
    autoScope,
  };
}

function persistFromPayload(payload: AgentConfigUpdate): AgentConfigView {
  if (!payload || typeof payload !== "object") throw new Error("設定必須是 JSON 物件");
  const provider = String(payload.provider || "").trim();
  if (!provider) throw new Error("缺少 provider");
  if (!PRESET_BY_ID.has(provider)) throw new Error(`未知供應商 ${provider}`);
  const preset = presetFor(provider);
  const stored = readStored();
  const profiles: Record<string, StoredProfile> = { ...stored.profiles };
  if (!isAutoScope(provider)) {
    const existing = stored.profiles[provider] ?? { base_url: "", model: "", api_key: "" };
    let apiKey = existing.api_key;
    const incoming = String(payload.api_key ?? "").trim();
    if (incoming && !incoming.includes("•")) {
      if (incoming.length > 4096) throw new Error("API Key 長度過長");
      apiKey = incoming;
    }
    if (payload.clear_api_key) apiKey = "";
    const baseUrl = validateBase(String(payload.base_url ?? "").trim()) || preset.base_url || "";
    const model = String(payload.model ?? "").trim() || preset.model || "";
    if (!baseUrl) throw new Error("請填寫 API Base URL");
    if (!model && !(preset.auto_model || preset.local)) throw new Error("請填寫模型名稱");
    if (model.length > 200) throw new Error("模型名稱過長");
    profiles[provider] = { base_url: baseUrl, model, api_key: apiKey };
  }
  const next: StoredConfig = { provider, profiles };
  writeStored(next);
  return viewFrom(next);
}

function extractErrorMessage(text: string, fallback: string): string {
  const raw = (text || "").trim();
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      const err = obj.error;
      if (err && typeof err === "object") {
        const e = err as Record<string, unknown>;
        const message = String(e.message || e.type || "").trim();
        if (message) return message.slice(0, 240);
      } else if (typeof err === "string" && err.trim()) {
        return err.trim().slice(0, 240);
      }
      const message = String(obj.message || obj.detail || "").trim();
      if (message) return message.slice(0, 240);
    }
  } catch {
    // 不是 JSON，直接截斷原文
  }
  return raw.replace(/\s+/g, " ").slice(0, 240);
}

async function requestJson(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`連線模型服務逾時（${Math.round(timeoutMs / 1000)} 秒）`);
    }
    throw new Error(`無法連線到模型服務（可能是網路、CORS 或端點暫時不可用）：${String(error)}`);
  } finally {
    window.clearTimeout(timer);
  }
  const text = await response.text();
  if (!response.ok) {
    const detail = extractErrorMessage(text, "");
    throw new Error(`模型服務回應 HTTP ${response.status}${detail ? `：${detail}` : ""}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("模型服務回傳非 JSON 內容（請確認 Base URL 是 OpenAI 相容端點）");
  }
}

async function fetchModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const base = normalizeBase(baseUrl);
  if (!base) throw new Error("尚未設定 API Base URL");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const payload = await requestJson(`${base}/models`, { headers }, 12000);
  const ids: string[] = [];
  if (payload && typeof payload === "object") {
    const data = (payload as Record<string, unknown>).data;
    if (Array.isArray(data)) {
      for (const item of data) {
        if (item && typeof item === "object") {
          const id = (item as Record<string, unknown>).id;
          if (typeof id === "string" && id.trim()) ids.push(id.trim());
        }
      }
    }
  }
  return ids.slice(0, 300);
}

function pickModel(ids: string[]): string {
  if (!ids.length) return "";
  const skip = ["embed", "whisper", "draft", "mtp", "rerank", "moderation"];
  const usable = ids.filter((id) => !skip.some((word) => id.toLowerCase().includes(word)));
  const free = usable.find((id) => id.toLowerCase().includes("free"));
  return free || usable[0] || ids[0];
}

async function resolveCandidateModel(candidate: Candidate): Promise<Candidate> {
  if (candidate.model) return candidate;
  const ids = await fetchModels(candidate.base_url, candidate.api_key);
  const model = pickModel(ids);
  if (!model) throw new Error("尚未指定模型，且服務的 /models 沒有可用模型");
  return { ...candidate, model };
}

function candidateFromEffective(eff: EffectiveProvider): Candidate {
  return {
    provider: eff.provider,
    label: eff.preset.label || eff.provider,
    base_url: eff.baseUrl,
    model: eff.model,
    api_key: eff.apiKey,
  };
}

function contentOf(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") parts.push(item);
      else if (item && typeof item === "object") {
        const text = (item as Record<string, unknown>).text;
        if (typeof text === "string") parts.push(text);
      }
    }
    return parts.join("");
  }
  return "";
}

async function chatCompletion(
  candidate: Candidate,
  messages: Record<string, unknown>[],
  timeoutMs: number,
  maxTokens: number = CHAT_MAX_TOKENS,
) {
  const base = normalizeBase(candidate.base_url);
  if (!base) throw new Error("模型服務缺少 Base URL");
  if (!candidate.model) throw new Error("尚未指定模型");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (candidate.api_key) headers.Authorization = `Bearer ${candidate.api_key}`;
  const payload = await requestJson(
    `${base}/chat/completions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: candidate.model,
        messages,
        temperature: 0.2,
        max_tokens: maxTokens,
        stream: false,
      }),
    },
    timeoutMs,
  );
  if (!payload || typeof payload !== "object") throw new Error("模型服務回傳格式不完整");
  const choices = (payload as Record<string, unknown>).choices;
  if (!Array.isArray(choices) || !choices.length) throw new Error("模型服務沒有回傳 choices");
  const first = choices[0];
  const message = first && typeof first === "object" ? (first as Record<string, unknown>).message : null;
  if (!message || typeof message !== "object") throw new Error("模型服務回傳格式不完整（缺少 message）");
  return message as Record<string, unknown>;
}

function formatTime(ts: unknown): string {
  const number = typeof ts === "number" ? ts : Number(ts);
  if (!Number.isFinite(number) || number <= 0) return "—";
  const ms = number > 1e12 ? number : number * 1000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-TW", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

type SnapshotQuote = {
  symbol: string;
  name: string;
  price: unknown;
  change: unknown;
  changePct: unknown;
  asOf: string;
  source: string;
  delayed: boolean;
};

type SnapshotContext = {
  textLines: string[];
  sources: AgentSource[];
  quotes: SnapshotQuote[];
  strategyLines: string[];
  newsLines: string[];
  screenerLines: string[];
  overviewLines: string[];
  wantsOverview: boolean;
};

const STATIC_OVERVIEW_MARKETS: { key: string; label: string; benchmarks: string[] }[] = [
  { key: "twse", label: "台股", benchmarks: ["TWII"] },
  { key: "us", label: "美股", benchmarks: ["SPX", "IXIC", "DJI", "SOX", "VIX"] },
  { key: "gold", label: "黃金", benchmarks: ["PAXGUSDT", "GCF"] },
  { key: "crypto", label: "加密貨幣", benchmarks: ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT"] },
];

function formatOverviewNumber(value: unknown): string {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return "—";
  return number.toLocaleString("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function signedPct(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function buildStaticOverviewLines(meta: StaticMeta | null): string[] {
  const watch = meta?.watchlist ?? {};
  const lines: string[] = [];
  for (const def of STATIC_OVERVIEW_MARKETS) {
    const rows = Array.isArray(watch[def.key]) ? watch[def.key] : [];
    const items: {
      symbol: string;
      name: string;
      price: number | null;
      changePct: number | null;
      delayed: boolean;
    }[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const rec = row as Record<string, unknown>;
      const symbol = String(rec.symbol ?? rec.code ?? "").trim().toUpperCase();
      if (!symbol) continue;
      const price = typeof rec.price === "number" && Number.isFinite(rec.price) ? rec.price : null;
      const rawPct = rec.change_pct ?? rec.changePct;
      const changePct = typeof rawPct === "number" && Number.isFinite(rawPct) ? rawPct : null;
      items.push({
        symbol,
        name: String(rec.name ?? symbol),
        price,
        changePct,
        delayed: Boolean(rec.delayed),
      });
    }
    const pcts = items.map((item) => item.changePct).filter((value): value is number => value !== null);
    if (!items.length) continue;
    const leaders = items
      .filter((item) => item.changePct !== null)
      .slice()
      .sort((a, b) => (b.changePct ?? 0) - (a.changePct ?? 0));
    const laggards = leaders.slice(-3).reverse();
    const benches = items.filter((item) => def.benchmarks.includes(item.symbol));
    const delayed = items.every((item) => item.delayed) ? "（延遲／非即時）" : "";
    const parts = [
      `${def.label}${delayed}：${items.length} 檔`,
      `漲 ${pcts.filter((p) => p > 0).length} 跌 ${pcts.filter((p) => p < 0).length} 平 ${pcts.filter((p) => p === 0).length}`,
    ];
    if (pcts.length) {
      const avg = pcts.reduce((sum, value) => sum + value, 0) / pcts.length;
      parts.push(`平均 ${signedPct(avg)}`);
    }
    if (benches.length) {
      parts.push(
        `風向球 ${benches
          .map((b) => `${b.name} ${formatOverviewNumber(b.price)}（${b.changePct !== null ? signedPct(b.changePct) : "—"}）`)
          .join("、")}`,
      );
    }
    if (leaders.length) {
      parts.push(
        `領漲 ${leaders
          .slice(0, 3)
          .map((item) => `${item.name} ${item.changePct !== null ? signedPct(item.changePct) : "—"}`)
          .join("、")}`,
      );
    }
    if (laggards.length) {
      parts.push(
        `領跌 ${laggards
          .map((item) => `${item.name} ${item.changePct !== null ? signedPct(item.changePct) : "—"}`)
          .join("、")}`,
      );
    }
    lines.push(parts.join("，"));
  }
  return lines;
}

function detectSymbols(message: string, meta: StaticMeta | null): string[] {
  const found: string[] = [];
  const add = (value: string) => {
    const clean = value.trim().toUpperCase();
    if (clean && !found.includes(clean)) found.push(clean);
  };
  const cleanedMessage = message.replace(/黃金交叉/g, " ");
  const lowered = cleanedMessage.toLowerCase();
  for (const [symbol, aliases] of Object.entries(SYMBOL_ALIASES)) {
    if (aliases.some((alias) => lowered.includes(alias.toLowerCase()))) add(symbol);
  }
  for (const match of message.matchAll(/(?<!\d)(\d{4})(?!\d)/g)) add(match[1]);
  const symbols = meta?.symbols ?? {};
  for (const list of Object.values(symbols)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const code = String(rec.code || rec.symbol || "").trim();
      const name = String(rec.name || "").trim();
      if (!code) continue;
      if (name.length >= 2 && cleanedMessage.includes(name)) add(code);
    }
  }
  return found.slice(0, 2);
}

async function loadSnapshotContext(
  message: string,
  context: { symbol?: string; market?: string; tab?: string } | undefined,
): Promise<SnapshotContext> {
  const textLines: string[] = [];
  const sources: AgentSource[] = [];
  const quotes: SnapshotQuote[] = [];
  const strategyLines: string[] = [];
  const newsLines: string[] = [];
  const screenerLines: string[] = [];
  const overviewLines: string[] = [];
  let meta: StaticMeta | null = null;
  try {
    meta = await loadMeta();
  } catch {
    meta = null;
  }
  const strategyIds = detectStrategyIds(message, meta);
  const ruleOnly = isRuleQuestion(message, strategyIds);
  const explicitSymbols = detectSymbols(message, meta);
  const symbols = resolveTargetSymbols(message, explicitSymbols, ruleOnly, context);
  const wantsOverview =
    !ruleOnly &&
    (OVERVIEW_HINT.test(message) ||
      (symbols.length === 0 &&
        !CTX_REF.test(message) &&
        !NEWS_HINT.test(message) &&
        !EVENTS_HINT.test(message) &&
        !screenerHint(message) &&
        (OVERVIEW_SUBJECT.test(message) || BROAD_MARKET_HINT.test(message))));
  const strategyById = new Map(listStrategies(meta).map((item) => [item.id, item]));
  for (const id of strategyIds) {
    const info = strategyById.get(id);
    if (!info) continue;
    const s = info.raw;
    strategyLines.push(
      [
        `${info.name}（id=${info.id}）`,
        s.plain ? `白話：${String(s.plain).slice(0, 180)}` : "",
        s.entry_rule ? `進場：${String(s.entry_rule).slice(0, 140)}` : "",
        s.exit_rule ? `出場：${String(s.exit_rule).slice(0, 140)}` : "",
        s.risks ? `風險：${String(s.risks).slice(0, 180)}` : "",
      ]
        .filter(Boolean)
        .join("；"),
    );
    const label = info.name || info.id;
    if (!sources.some((source) => source.label === label)) {
      sources.push({ label, kind: "strategy", tab: "策略" });
    }
  }
  const hasLiveData =
    symbols.length > 0 || NEWS_HINT.test(message) || EVENTS_HINT.test(message) || screenerHint(message) || wantsOverview;
  if (meta?.generated_at && hasLiveData) {
    textLines.push(`靜態快照產生時間：${formatTime(meta.generated_at)}（每 15 分鐘更新，非逐筆即時）`);
  }
  if (wantsOverview && meta) {
    overviewLines.push(...buildStaticOverviewLines(meta));
    if (overviewLines.length) {
      sources.push({ label: "靜態快照市場總覽", kind: "data", tab: "總覽" });
    }
  }
  const wantsSignals = SIGNAL_HINT.test(message) || (strategyIds.length > 0 && symbols.length > 0);
  for (const symbol of symbols) {
    try {
      const file = await loadSymbolFile(symbol);
      const quote = file.quote && typeof file.quote === "object" ? (file.quote as Record<string, unknown>) : null;
      if (quote) {
        const q: SnapshotQuote = {
          symbol: String(quote.symbol || symbol),
          name: String(quote.name || ""),
          price: quote.price,
          change: quote.change,
          changePct: quote.change_pct ?? quote.changePct,
          asOf: formatTime(quote.ts),
          source: String(quote.source || "—"),
          delayed: Boolean(quote.delayed),
        };
        quotes.push(q);
        textLines.push(
          `報價 ${q.symbol}${q.name ? ` ${q.name}` : ""}：價格 ${q.price ?? "—"}（漲跌 ${q.change ?? "—"}，${q.changePct ?? "—"}%）；資料時間 ${q.asOf}；來源 ${q.source}${q.delayed ? "（延遲）" : ""}`,
        );
        const label = `靜態快照報價 ${q.symbol}${q.name ? ` ${q.name}` : ""}`.trim();
        if (!sources.some((source) => source.label === label)) {
          sources.push({ label, kind: "data", tab: "報價" });
        }
      }
      if (wantsSignals) {
        const signals = file.signals && typeof file.signals === "object" ? (file.signals as Record<string, unknown>) : null;
        const rawList = signals && Array.isArray(signals.signals) ? signals.signals : [];
        const wanted = new Set(strategyIds);
        const list = wanted.size
          ? rawList.filter((entry) => {
              if (!entry || typeof entry !== "object") return false;
              const rec = entry as Record<string, unknown>;
              const sid = String(rec.strategy_id || rec.strategy || rec.id || "");
              return Array.from(wanted).some((id) => sid === id || sid.includes(id));
            })
          : rawList;
        const bits: string[] = [];
        for (const entry of list.slice(0, 3)) {
          if (!entry || typeof entry !== "object") continue;
          const s = entry as Record<string, unknown>;
          const reason = String(s.reason || "").replace(/\s+/g, " ").trim().slice(0, 120);
          bits.push(
            `${String(s.name || s.strategy || s.strategy_id || "策略")}：方向 ${String(s.direction || s.status || "—")}${reason ? `｜${reason}` : ""}`,
          );
        }
        if (bits.length) {
          textLines.push(`快照訊號 ${symbol}${strategyIds.length ? `（${strategyIds.join("、")}）` : ""}：${bits.join("；")}`);
          const label = `靜態快照訊號 ${symbol}${strategyIds.length ? `／${strategyIds[0]}` : ""}`;
          if (!sources.some((source) => source.label === label)) {
            sources.push({ label, kind: "data", tab: "策略" });
          }
        }
      }
    } catch {
      // 該標的沒有快照檔，略過
    }
  }
  if (NEWS_HINT.test(message)) {
    const market =
      /(美股|美國|nasdaq|s&p|道瓊|那斯達克)/i.test(message) ||
      symbols.some((symbol) => /^[A-Z]{1,5}$/.test(symbol) && !symbol.endsWith("USDT") && symbol !== "TWII" && symbol !== "VIX")
        ? "us"
        : "tw";
    try {
      const payload = await fetchData(market === "us" ? "/news-us.json" : "/news-tw.json");
      const items = Array.isArray(payload.items) ? payload.items : [];
      const titles: string[] = [];
      for (const item of items.slice(0, 5)) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.title === "string" && rec.title.trim()) {
          titles.push(`${formatTime(rec.published_at)}｜${String(rec.source || "—")}：${rec.title.trim()}`);
        }
      }
      if (titles.length) {
        newsLines.push(`快照${market === "us" ? "美股" : "台股"}新聞（前 5 則）：` + titles.join("；"));
        sources.push({ label: market === "us" ? "靜態快照美股新聞" : "靜態快照台股新聞", kind: "data", tab: "新聞" });
      }
    } catch {
      // 沒有新聞快照
    }
  }
  if (EVENTS_HINT.test(message)) {
    try {
      const payload = await fetchData("/events.json");
      const count = Number(payload.count ?? 0);
      const countries = Array.isArray(payload.countries) ? payload.countries.slice(0, 5) : [];
      const names: string[] = [];
      for (const c of countries) {
        if (!c || typeof c !== "object") continue;
        const rec = c as Record<string, unknown>;
        const label = String(rec.country_name || rec.country || rec.name || "").trim();
        if (label) names.push(`${label} ${rec.count ?? ""}`.trim());
      }
      if (count || names.length) {
        textLines.push(`快照全球事件：${count} 筆${names.length ? `；熱點 ${names.join("、")}` : ""}`);
        sources.push({ label: "靜態快照全球事件", kind: "data", tab: "事件" });
      }
    } catch {
      // 沒有事件快照
    }
  }
  if (screenerHint(message)) {
    const market = detectScreenerMarket(message);
    try {
      const payload = await fetchData("/screener.json");
      const rawItems = Array.isArray(payload.items) ? payload.items : [];
      const items = rawItems.filter((item): item is Record<string, unknown> => {
        if (!item || typeof item !== "object") return false;
        const rec = item as Record<string, unknown>;
        return market === "all" || String(rec.market || "") === market;
      });
      if (items.length) {
        const top = items.slice(0, 5).map((rec, index) => {
          const factors = rec.factors && typeof rec.factors === "object" ? (rec.factors as Record<string, unknown>) : {};
          const factorNames: Record<string, string> = {
            trend: "趨勢",
            momentum: "動能",
            volume: "量能",
            risk: "風險",
            fundamentals: "基本面",
          };
          const factorBits = Object.entries(factors)
            .filter(([, value]) => typeof value === "number" && Number.isFinite(value))
            .map(([key, value]) => `${factorNames[key] || key} ${Math.round(Number(value))}`);
          const highlights = Array.isArray(rec.highlights) ? rec.highlights.map(String).slice(0, 2) : [];
          const risks = Array.isArray(rec.risk_flags) ? rec.risk_flags.map(String).slice(0, 2) : [];
          return (
            `#${index + 1} ${String(rec.symbol || "")}${rec.name ? ` ${String(rec.name)}` : ""}` +
            `（${String(rec.market_label || rec.market || "")}）分數 ${typeof rec.score === "number" ? rec.score.toFixed(1) : "—"}｜${String(rec.setup || "—")}` +
            `${factorBits.length ? `｜因子 ${factorBits.join("、")}` : ""}` +
            `${highlights.length ? `｜亮點 ${highlights.join("、")}` : ""}` +
            `${risks.length ? `｜風險 ${risks.join("、")}` : ""}`
          );
        });
        const label = screenerMarketLabel(market);
        const generated = payload.generated_at ? formatTime(payload.generated_at) : "—";
        const warnings = Array.isArray(payload.warnings) ? payload.warnings.map(String).slice(0, 2) : [];
        const totalCount = market === "all" ? Number(payload.total ?? items.length) : items.length;
        const header =
          `機會雷達（${label}，共 ${totalCount} 檔，快照時間 ${generated}，非即時）` +
          `${warnings.length ? `；提醒：${warnings.join("；")}` : ""}：`;
        screenerLines.push(header + top.join("；"));
        if (typeof payload.method === "string" && payload.method.trim()) {
          screenerLines.push(`評分方法：${payload.method.trim().slice(0, 260)}`);
        }
        const sourceLabel = `靜態快照機會雷達（${label}）`;
        if (!sources.some((source) => source.label === sourceLabel)) {
          sources.push({ label: sourceLabel, kind: "data", tab: "策略" });
        }
      }
    } catch {
      // 沒有機會雷達快照
    }
  }
  return { textLines, sources, quotes, strategyLines, newsLines, screenerLines, overviewLines, wantsOverview };
}

function scoreFaq(message: string): { faq: (typeof STATIC_FAQS)[number]; score: number }[] {
  const lowered = message.toLowerCase();
  return STATIC_FAQS.map((faq) => {
    let score = 0;
    if (faq.id === "faq_ai_free" && /免費|金鑰|api key|模型|供應商|llm7|kilo|ovh/i.test(lowered)) score += 3;
    if (faq.id === "faq_static" && /靜態|pages|static|後端/.test(lowered)) score += 3;
    for (const keyword of faq.keywords) {
      if (lowered.includes(keyword.toLowerCase())) score += keyword.length >= 3 ? 2 : 1;
    }
    return { faq, score };
  })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);
}

function selectFaqs(message: string) {
  return scoreFaq(message)
    .slice(0, 3)
    .map((item) => item.faq);
}

function faqKnowledgeText(faqs: typeof STATIC_FAQS): string {
  return faqs.map((faq) => `### ${faq.title}\n${faq.text}`).join("\n\n");
}

function findStrategyByMessage(message: string, meta: StaticMeta | null): { text: string; label: string } | null {
  const strategyIds = detectStrategyIds(message, meta);
  const byId = new Map(listStrategies(meta).map((item) => [item.id, item]));
  for (const id of strategyIds) {
    const info = byId.get(id);
    if (!info) continue;
    const s = info.raw;
    return {
      label: info.name || info.id,
      text: [
        `**${info.name}（${info.id}）**`,
        s.plain ? `・白話說明：${String(s.plain)}` : "",
        s.principle ? `・核心原理：${String(s.principle)}` : "",
        s.entry_rule ? `・進場規則：${String(s.entry_rule)}` : "",
        s.exit_rule ? `・出場規則：${String(s.exit_rule)}` : "",
        s.risks ? `・風險提醒：${String(s.risks)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  return null;
}

function buildSystemPrompt(
  knowledge: string,
  snapshot: SnapshotContext,
  context: { symbol?: string; market?: string; tab?: string } | undefined,
): string {
  const parts = [
    "你是「股鰾」專案內建的諮詢代理（GitHub Pages 靜態版），只根據本專案提供的知識與快照資料回答問題。",
    "規則：",
    "1. 使用繁體中文，先給結論再看細節，回答精簡（通常 150–400 字），不要編造專案沒有的資料或數字。",
    "2. 下方【專案知識】與【預載快照資料】才是事實來源；資料不足或查不到時直接說明，不要猜測即時數字。",
    "3. 目前是靜態版：沒有後端查詢工具，行情、訊號與新聞來自每 15 分鐘更新的頁面快照，不是逐筆即時；美股為每日收盤。提到數字時要說明資料時間。若使用者問的是整體市場／今日行情且未指定個股，請依市場總覽回答，不要只回答目前畫面標的。",
    `4. 每次回答最後固定附一句：「${STATIC_DISCLAIMER}」`,
    "5. 不要提供下單指令或保證獲利；不要把這個助理說成投顧。",
    "6. 若使用者要求即時資料或後端才有的事件、基本面、回測工具查詢，請說明靜態版限制並建議改用本機後端版或查看對應分頁。",
    "7. 不要用條列方式另外整理參考來源；系統會自動在回答下方附上來源標籤。",
  ];
  if (context && (context.symbol || context.tab)) {
    const bits: string[] = [];
    if (context.symbol) bits.push(`標的 ${context.symbol}`);
    if (context.market) bits.push(`市場 ${context.market}`);
    if (context.tab) bits.push(`分頁 ${context.tab}`);
    parts.push(`【使用者目前畫面】${bits.join("、")}`);
  }
  if (
    snapshot.textLines.length ||
    snapshot.overviewLines.length ||
    snapshot.newsLines.length ||
    snapshot.screenerLines.length
  ) {
    parts.push(
      "【預載快照資料】\n" +
        [...snapshot.textLines, ...snapshot.overviewLines, ...snapshot.newsLines, ...snapshot.screenerLines].join("\n"),
    );
  }
  if (snapshot.strategyLines.length) {
    parts.push("【策略摘要】\n" + snapshot.strategyLines.join("\n"));
  }
  if (knowledge) {
    parts.push("【專案知識】\n" + knowledge);
  }
  return parts.join("\n\n");
}

function normalizeHistory(history: AgentChatPayload["history"]): { role: string; content: string }[] {
  if (!Array.isArray(history)) return [];
  const out: { role: string; content: string }[] = [];
  for (const item of history.slice(-MAX_HISTORY_MESSAGES)) {
    if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
    if (typeof item.content !== "string" || !item.content.trim()) continue;
    const cleaned = item.content.replace(STATIC_DISCLAIMER, "").trim();
    if (!cleaned) continue;
    out.push({ role: item.role, content: cleaned.slice(0, item.role === "user" ? 700 : 1200) });
  }
  return out;
}

function buildBuiltinAnswer(
  message: string,
  snapshot: SnapshotContext,
  sourcesInput: AgentSource[],
  meta: StaticMeta | null,
  notice: string,
): AgentChatResponse {
  const sections: string[] = [];
  const sources: AgentSource[] = [...sourcesInput];
  if (snapshot.wantsOverview) {
    if (snapshot.overviewLines.length) {
      const generated = meta?.generated_at ? `（快照時間 ${formatTime(meta.generated_at)}，非逐筆即時）` : "";
      sections.push(
        `**市場總覽${generated}**\n` +
          snapshot.overviewLines.map((line) => `・${line}`).join("\n") +
          "\n・台股為盤中即時（約 3–5 秒延遲）；美股為每日收盤非即時；靜態快照每 15 分鐘更新。個股細節請補上代號查詢。",
      );
      if (!sources.some((source) => source.label === "靜態快照市場總覽")) {
        sources.push({ label: "靜態快照市場總覽", kind: "data", tab: "總覽" });
      }
    } else {
      sections.push("目前靜態快照沒有市場總覽資料，請查看「總覽」分頁或改用本機後端版。");
    }
  }
  if (QUOTE_HINT.test(message) && snapshot.quotes.length) {
    for (const quote of snapshot.quotes.slice(0, 2)) {
      sections.push(
        `**${quote.symbol}${quote.name ? ` ${quote.name}` : ""}**\n` +
          `・價格：${quote.price ?? "—"}（漲跌 ${quote.change ?? "—"}，${quote.changePct ?? "—"}%）\n` +
          `・資料時間：${quote.asOf}；來源：${quote.source}${quote.delayed ? "（延遲資料）" : ""}`,
      );
    }
  }
  if (FUND_HINT.test(message)) {
    sections.push("靜態版快照不含完整基本面（本益比、殖利率、淨值比）；這些資料需要本機／容器後端的排程查詢，請改用本機版查看「策略」分頁。");
  }
  const strategy = findStrategyByMessage(message, meta);
  if (strategy) {
    sections.push(strategy.text);
    if (!sources.some((source) => source.label === strategy.label)) {
      sources.push({ label: strategy.label, kind: "strategy", tab: "策略" });
    }
  }
  if (NEWS_HINT.test(message) && snapshot.newsLines.length) {
    sections.push("**快照新聞**\n" + snapshot.newsLines.map((line) => `・${line}`).join("\n"));
  }
  if (screenerHint(message)) {
    if (snapshot.screenerLines.length) {
      sections.push("**機會雷達（靜態快照）**\n" + snapshot.screenerLines.map((line) => `・${line}`).join("\n"));
      sections.push("此為多因子規則排序的靜態名單，非即時、非預測，也不構成投資建議；完整因子與排序請看「策略」分頁的機會雷達。");
    } else {
      sections.push("靜態版目前沒有機會雷達快照（screener.json）；請改看「策略」分頁，或改用本機後端版的即時機會雷達。");
    }
  }
  const matched = scoreFaq(message).slice(0, 3);
  for (const item of matched) {
    if (sections.length >= 3 && !strategy) break;
    const lines = item.faq.text.split("\n").slice(0, 8).join("\n");
    sections.push(`**${item.faq.title}**\n${lines}`);
    if (!sources.some((source) => source.label === item.faq.title)) {
      sources.push({ label: item.faq.title, kind: "knowledge", tab: item.faq.tab });
    }
  }
  if (!sections.length) {
    sections.push(
      "我可以回答這套專案怎麼用、資料來源與延遲、10 個策略的規則與風險、回測解讀、資產配置，以及台股／美股／加密貨幣／黃金的快照報價與策略訊號。\n" +
        "請試著輸入完整問題，例如「台積電現在價格多少？」「均線交叉策略怎麼看？」「為什麼美股不是即時資料？」",
    );
  }
  if (!sources.length) sources.push({ ...FALLBACK_SOURCE });
  return {
    answer: sections.join("\n\n") + `\n\n${STATIC_DISCLAIMER}`,
    engine: "builtin",
    provider: null,
    model: null,
    label: "內建知識模式",
    sources,
    tool_calls: [],
    notice,
    disclaimer: STATIC_DISCLAIMER,
    computed_at: Date.now(),
  };
}

function staticNotice(): string {
  return "靜態版：瀏覽器直連免費端點；行情與訊號取自頁面快照（每 15 分鐘更新），無後端工具查詢。";
}

function normalizedError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const staticAgentApi = {
  async agentConfig(): Promise<AgentConfigView> {
    return viewFrom(readStored());
  },

  async saveAgentConfig(payload: AgentConfigUpdate): Promise<AgentConfigView> {
    return persistFromPayload(payload);
  },

  async testAgent(payload: AgentConfigUpdate): Promise<AgentTestResult> {
    const stored = readStored();
    const eff = effectiveFromPayload(payload, stored);
    if (eff.needsKey && !eff.apiKey) {
      return { ok: false, kind: "provider_auth", error: "此供應商需要 API Key，請先填入。" };
    }
    let candidates: Candidate[];
    if (eff.autoScope) {
      candidates = PUBLIC_FREE_CANDIDATES.map((c) => ({ ...c }));
    } else {
      if (!eff.baseUrl) return { ok: false, kind: "invalid_argument", error: "請先填寫 API Base URL" };
      candidates = [candidateFromEffective(eff)];
    }
    const errors: string[] = [];
    for (const rawCandidate of candidates) {
      const started = performance.now();
      try {
        const candidate = await resolveCandidateModel(rawCandidate);
        const message = await chatCompletion(
          candidate,
          [
            { role: "system", content: "你是股鰾專案諮詢助理的連線測試。請只回覆：連線成功" },
            { role: "user", content: "請回覆連線成功。" },
          ],
          eff.autoScope ? 25000 : 40000,
          160,
        );
        const text = contentOf(message).trim() || "（模型回覆空白）";
        return {
          ok: true,
          engine: "llm",
          provider: candidate.provider,
          label: candidate.label,
          base_url: candidate.base_url,
          model: candidate.model,
          preview: text.slice(0, 120),
          latency_ms: Math.round(performance.now() - started),
          notice: "靜態版由瀏覽器直接連線模型端點。",
        };
      } catch (error) {
        errors.push(`${rawCandidate.label}: ${normalizedError(error)}`);
      }
    }
    return {
      ok: false,
      kind: "provider_error",
      error: errors.join("；").slice(0, 500) || "模型服務連線失敗",
    };
  },

  async agentModels(payload: AgentConfigUpdate): Promise<AgentModelsResult> {
    const stored = readStored();
    const eff = effectiveFromPayload(payload, stored);
    if (eff.autoScope) {
      return {
        models: PUBLIC_FREE_CANDIDATES.map((c) => c.model),
        current: PUBLIC_FREE_CANDIDATES[0]?.model ?? null,
        candidates: PUBLIC_FREE_CANDIDATES.map((c) => ({
          label: c.label,
          base_url: c.base_url,
          model: c.model,
          source: c.provider,
        })),
        notice: "自動模式會依序嘗試上方免費端點；限流或失敗時自動換下一個。",
      };
    }
    if (!eff.baseUrl) throw new Error("請先填寫 API Base URL");
    const ids = await fetchModels(eff.baseUrl, eff.apiKey);
    return {
      models: ids,
      current: eff.model || pickModel(ids) || null,
      notice: ids.length ? null : "服務沒有回傳可用模型，請手動填寫模型名稱。",
    };
  },

  async agentChat(payload: AgentChatPayload): Promise<AgentChatResponse> {
    const message = String(payload?.message || "").trim();
    if (!message) throw new Error("請輸入問題");
    if (message.length > MAX_MESSAGE_CHARS) throw new Error(`問題過長（上限 ${MAX_MESSAGE_CHARS} 字）`);
    const context = payload?.context;
    const history = normalizeHistory(payload?.history);
    const stored = readStored();
    const eff = effectiveFromPayload(undefined, stored);
    const snapshot = await loadSnapshotContext(message, context);
    const matchedFaqs = selectFaqs(message);
    const knowledge = faqKnowledgeText(matchedFaqs);
    const sources: AgentSource[] = snapshot.sources.map((source) => ({ ...source }));
    for (const faq of matchedFaqs) {
      if (!sources.some((source) => source.label === faq.title)) {
        sources.push({ label: faq.title, kind: "knowledge", tab: faq.tab });
      }
    }
    if (!sources.length) sources.push({ ...FALLBACK_SOURCE });
    const knowledgeOnly =
      snapshot.textLines.length === 0 &&
      snapshot.overviewLines.length === 0 &&
      !snapshot.wantsOverview &&
      snapshot.newsLines.length === 0 &&
      snapshot.quotes.length === 0 &&
      snapshot.screenerLines.length === 0;

    const errors: string[] = [];
    if (!eff.autoScope && eff.needsKey && !eff.apiKey) {
      errors.push("尚未設定 API Key");
    } else if (!eff.autoScope && !eff.baseUrl) {
      errors.push("尚未設定 API Base URL");
    } else {
      let candidates: Candidate[];
      if (eff.autoScope) {
        candidates = PUBLIC_FREE_CANDIDATES.map((c) => ({ ...c }));
      } else {
        candidates = [candidateFromEffective(eff)];
      }
      const systemPrompt = buildSystemPrompt(knowledge, snapshot, context);
      const baseMessages: Record<string, unknown>[] = [
        { role: "system", content: systemPrompt },
        ...history,
        { role: "user", content: message },
      ];
      for (const rawCandidate of candidates) {
        try {
          const candidate = await resolveCandidateModel(rawCandidate);
          const cacheKey = knowledgeOnly
            ? JSON.stringify([
                "kb",
                candidate.provider,
                candidate.model,
                candidate.label,
                message,
                history,
                matchedFaqs.map((faq) => faq.id),
                snapshot.strategyLines,
                snapshot.screenerLines,
              ])
            : "";
          if (cacheKey) {
            const cached = STATIC_CHAT_CACHE.get(cacheKey);
            if (cached && Date.now() - cached.at <= STATIC_CHAT_CACHE_TTL) {
              return {
                ...cached.response,
                sources: cached.response.sources.map((source) => ({ ...source })),
                computed_at: Date.now(),
              };
            }
            if (cached) STATIC_CHAT_CACHE.delete(cacheKey);
          }
          const reply = await chatCompletion(candidate, baseMessages, eff.autoScope ? 30000 : 45000);
          let answer = contentOf(reply).trim();
          if (!answer) throw new Error("模型服務回傳空白回答");
          if (!answer.includes(STATIC_DISCLAIMER)) answer += `\n\n${STATIC_DISCLAIMER}`;
          const response: AgentChatResponse = {
            answer,
            engine: "llm",
            provider: candidate.provider,
            model: candidate.model,
            label: candidate.label,
            sources: sources.map((source) => ({ ...source })),
            tool_calls: [],
            notice: staticNotice(),
            disclaimer: STATIC_DISCLAIMER,
            computed_at: Date.now(),
          };
          if (cacheKey) {
            STATIC_CHAT_CACHE.set(cacheKey, { at: Date.now(), response });
            while (STATIC_CHAT_CACHE.size > STATIC_CHAT_CACHE_MAX) {
              const oldest = STATIC_CHAT_CACHE.keys().next().value;
              if (oldest === undefined) break;
              STATIC_CHAT_CACHE.delete(oldest);
            }
          }
          return response;
        } catch (error) {
          errors.push(`${rawCandidate.label}：${normalizedError(error)}`);
        }
      }
    }

    let meta: StaticMeta | null = null;
    try {
      meta = await loadMeta();
    } catch {
      meta = null;
    }
    const failure = errors.length ? `免費模型端點呼叫失敗（${errors.join("；").slice(0, 300)}），已改用內建知識模式。` : "";
    const builtinNotice = "目前使用內建知識模式（靜態版免費端點限流或未設定）。在「模型」可改選其他免費端點或填入自己的 API Key。";
    return buildBuiltinAnswer(message, snapshot, sources, meta, [failure, builtinNotice].filter(Boolean).join(" "));
  },
};
