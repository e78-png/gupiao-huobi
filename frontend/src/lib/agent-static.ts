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
const MAX_HISTORY_MESSAGES = 8;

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
      "各市場資料來源與時效不同：台股上市為 mis.twse.com.tw 官方盤中報價，約 3–5 秒延遲，由後端輪詢；加密貨幣為 Binance WebSocket 逐筆即時；美股為 yfinance 每日收盤資料，非即時；黃金 PAXGUSDT 為 24 小時加密市場報價，GCF 為 COMEX 期貨資料。靜態 GitHub Pages 模式每 15 分鐘抓一次公開來源，不是逐筆即時。",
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
    id: "faq_fundamentals",
    title: "基本面資料來源與欄位",
    tab: "策略",
    text:
      "基本面快照：台股上市用 TWSE OpenAPI BWIBBU_ALL、上櫃用 TPEx OpenAPI、美股用 yfinance；欄位含本益比 pe、股息殖利率 dividend_yield、股價淨值比 pb、資料日期 as_of，並與同市場自選清單中位數比較。低本益比或高殖利率可能是基本面惡化（價值陷阱），不能單獨當買賣依據。",
    keywords: ["基本面", "本益比", "pe", "殖利率", "股息", "股利", "淨值比", "pb", "valuation", "價值", "中位數"],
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
const NEWS_HINT = /(新聞|頭條|news)/i;
const EVENTS_HINT = /(事件|地緣|全球|gdelt)/i;
const FUND_HINT = /(基本面|本益比|殖利率|淨值比|股息|valuation)/i;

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

async function chatCompletion(candidate: Candidate, messages: Record<string, unknown>[], timeoutMs: number) {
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
};

function detectSymbols(message: string, context: { symbol?: string } | undefined, meta: StaticMeta | null): string[] {
  const found: string[] = [];
  const add = (value: string) => {
    const clean = value.trim().toUpperCase();
    if (clean && !found.includes(clean)) found.push(clean);
  };
  if (context?.symbol) add(context.symbol);
  const lowered = message.toLowerCase();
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
      if (name.length >= 2 && message.includes(name)) add(code);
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
  let meta: StaticMeta | null = null;
  try {
    meta = await loadMeta();
  } catch {
    meta = null;
  }
  if (meta) {
    if (meta.generated_at) textLines.push(`靜態快照產生時間：${formatTime(meta.generated_at)}（每 15 分鐘更新，非逐筆即時）`);
    const strategies = Array.isArray(meta.strategies) ? meta.strategies : [];
    for (const item of strategies.slice(0, 12)) {
      if (!item || typeof item !== "object") continue;
      const s = item as Record<string, unknown>;
      const name = String(s.name || s.id || "").trim();
      if (!name) continue;
      strategyLines.push(
        [
          `${name}（id=${String(s.id || "")}）`,
          s.plain ? `白話：${String(s.plain).slice(0, 180)}` : "",
          s.entry_rule ? `進場：${String(s.entry_rule).slice(0, 140)}` : "",
          s.exit_rule ? `出場：${String(s.exit_rule).slice(0, 140)}` : "",
          s.risks ? `風險：${String(s.risks).slice(0, 180)}` : "",
        ]
          .filter(Boolean)
          .join("；"),
      );
    }
  }
  const symbols = detectSymbols(message, context, meta);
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
        sources.push({ label: `靜態快照報價 ${q.symbol}${q.name ? ` ${q.name}` : ""}`.trim(), kind: "data", tab: "報價" });
      }
      const signals = file.signals && typeof file.signals === "object" ? (file.signals as Record<string, unknown>) : null;
      const list = signals && Array.isArray(signals.signals) ? signals.signals : [];
      if (list.length) {
        const bits: string[] = [];
        for (const entry of list.slice(0, 3)) {
          if (!entry || typeof entry !== "object") continue;
          const s = entry as Record<string, unknown>;
          bits.push(
            `${String(s.name || s.strategy || s.strategy_id || "策略")}：方向 ${String(s.direction || s.status || "—")}｜${String(s.reason || "").slice(0, 120)}`,
          );
        }
        if (bits.length) {
          textLines.push(`快照訊號 ${symbol}：${bits.join("；")}`);
          sources.push({ label: `靜態快照訊號 ${symbol}`, kind: "data", tab: "策略" });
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
  return { textLines, sources, quotes, strategyLines, newsLines };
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

function faqKnowledgeText(): string {
  return STATIC_FAQS.map((faq) => `### ${faq.title}\n${faq.text}`).join("\n\n");
}

function findStrategyByMessage(message: string, meta: StaticMeta | null): string {
  const strategies = Array.isArray(meta?.strategies) ? meta.strategies : [];
  const lowered = message.toLowerCase();
  for (const item of strategies) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    const id = String(s.id || "").toLowerCase();
    const name = String(s.name || "");
    if ((id && lowered.includes(id)) || (name && message.includes(name))) {
      return [
        `**${String(s.name || id)}（${id}）**`,
        s.plain ? `・白話說明：${String(s.plain)}` : "",
        s.principle ? `・核心原理：${String(s.principle)}` : "",
        s.entry_rule ? `・進場規則：${String(s.entry_rule)}` : "",
        s.exit_rule ? `・出場規則：${String(s.exit_rule)}` : "",
        s.risks ? `・風險提醒：${String(s.risks)}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    }
  }
  return "";
}

function buildSystemPrompt(
  knowledge: string,
  snapshot: SnapshotContext,
  context: { symbol?: string; market?: string; tab?: string } | undefined,
): string {
  const parts = [
    "你是「股鰾」專案內建的諮詢代理（GitHub Pages 靜態版），只根據本專案提供的知識與快照資料回答問題。",
    "規則：",
    "1. 使用繁體中文，先給結論再看細節，回答精簡（通常 150–450 字），不要編造專案沒有的資料或數字。",
    "2. 下方【專案知識】與【預載快照資料】才是事實來源；資料不足或查不到時直接說明，不要猜測即時數字。",
    "3. 目前是靜態版：沒有後端查詢工具，行情、訊號與新聞來自每 15 分鐘更新的頁面快照，不是逐筆即時；美股為每日收盤。提到數字時要說明資料時間。",
    `4. 每次回答最後固定附一句：「${STATIC_DISCLAIMER}」`,
    "5. 不要提供下單指令或保證獲利；不要把這個助理說成投顧。",
    "6. 若使用者要求即時資料或後端才有的事件、基本面、回測工具查詢，請說明靜態版限制並建議改用本機後端版或查看對應分頁。",
  ];
  if (context && (context.symbol || context.tab)) {
    const bits: string[] = [];
    if (context.symbol) bits.push(`標的 ${context.symbol}`);
    if (context.market) bits.push(`市場 ${context.market}`);
    if (context.tab) bits.push(`分頁 ${context.tab}`);
    parts.push(`【使用者目前畫面】${bits.join("、")}`);
  }
  if (snapshot.textLines.length || snapshot.newsLines.length) {
    parts.push("【預載快照資料】\n" + [...snapshot.textLines, ...snapshot.newsLines].join("\n"));
  }
  if (snapshot.strategyLines.length) {
    parts.push("【策略摘要】\n" + snapshot.strategyLines.join("\n"));
  }
  parts.push("【專案知識】\n" + knowledge);
  return parts.join("\n\n");
}

function normalizeHistory(history: AgentChatPayload["history"]): { role: string; content: string }[] {
  if (!Array.isArray(history)) return [];
  const out: { role: string; content: string }[] = [];
  for (const item of history.slice(-MAX_HISTORY_MESSAGES)) {
    if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
    if (typeof item.content !== "string" || !item.content.trim()) continue;
    out.push({ role: item.role, content: item.content.trim().slice(0, 3000) });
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
  if (strategy) sections.push(strategy);
  if (NEWS_HINT.test(message) && snapshot.newsLines.length) {
    sections.push("**快照新聞**\n" + snapshot.newsLines.map((line) => `・${line}`).join("\n"));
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
    const knowledge = faqKnowledgeText();
    const sources = [...snapshot.sources];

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
          const reply = await chatCompletion(candidate, baseMessages, eff.autoScope ? 30000 : 45000);
          let answer = contentOf(reply).trim();
          if (!answer) answer = "模型沒有回傳可讀的最終回答，請稍後再試或改用其他模型。";
          if (!answer.includes(STATIC_DISCLAIMER)) answer += `\n\n${STATIC_DISCLAIMER}`;
          return {
            answer,
            engine: "llm",
            provider: candidate.provider,
            model: candidate.model,
            label: candidate.label,
            sources,
            tool_calls: [],
            notice: staticNotice(),
            disclaimer: STATIC_DISCLAIMER,
            computed_at: Date.now(),
          };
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
