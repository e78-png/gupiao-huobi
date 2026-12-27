"""股鰾貨幣 MCP server（stdio）。

以唯讀查詢本機既有資料與快取為主，沿用 backend/app/query.py 與既有的 provider 設定，
不另寫一套抓取邏輯；只有 get_settings／set_settings 會讀寫前端自訂設定。

啟動：
    python -m app.mcp_server
（stdio 傳輸，stdout 只走 MCP 協定，log 一律寫 stderr）
"""
from __future__ import annotations

import json
import sys

from mcp.server.mcpserver import MCPServer

try:  # mcp 2.x
    from mcp.server.mcpserver.exceptions import ToolError
except ImportError:  # pragma: no cover - mcp 1.x 相容
    ToolError = RuntimeError  # type: ignore[assignment,misc]

from . import query
from . import query as _query
from .query import QueryError

server = MCPServer(
    name="guba-market",
    version="1.0.0",
    instructions=(
        "股鰾貨幣行情查詢（台股上市・上櫃・ETF＋美股＋加密貨幣＋黃金＋新聞＋社群情緒＋全球事件＋總體）。"
        "除 get_settings／set_settings 會讀寫前端設定外，其餘工具都是唯讀查詢，資料來自本機 SQLite 快取"
        "（由啟動股鰾.bat／scripts\\start-all.bat 啟動的後端服務持續寫入）。"
        "美股為 yfinance 每日收盤的非即時資料，介面與回傳都必須標示延遲。"
        "若回傳 data_not_available / market_not_supported / feature_not_available，"
        "代表該資料本輪尚未建置，請直接告知使用者，不要臆測內容。"
    ),
)

FIELD_NOTES_QUOTE = {
    "symbol": "標的代號（台股為 4–6 碼，含上市／上櫃股票與 ETF；加密為幣對）",
    "market": "市場代號：twse=台股（上市・上櫃・ETF）、us=美股、crypto=加密貨幣",
    "price": "最新成交價",
    "prev_close": "昨收價",
    "change": "漲跌價差 = price - prev_close",
    "change_pct": "漲跌幅（%）",
    "open": "當日開盤價",
    "high": "當日最高價",
    "low": "當日最低價",
    "volume": "成交量（台股單位＝張，加密為基幣數量）",
    "source": "資料來源標籤（mis.twse.com.tw / binance.ws / binance.rest）",
    "ts": "報價時間（Unix 毫秒）",
}

FIELD_NOTES_CANDLE = {
    "ts": "K 線起始時間（Unix 毫秒）",
    "open": "開盤價",
    "high": "最高價",
    "low": "最低價",
    "close": "收盤價",
    "volume": "成交量（台股＝張，加密＝基幣數量）",
}

FIELD_NOTES_INDICATOR = {
    "ma": "移動平均線：ma['5']/ma['20']/ma['60']，與 bars 等長",
    "macd": "MACD(12,26,9)：dif 快線、dea 慢線、hist 柱狀體（= (dif-dea)×2）",
    "kdj": "KDJ(9,3,3)：k、d、j",
    "rsi": "RSI：key 為 rsi{期間}（例如 rsi14、rsi24），期間由請求參數決定",
}


def _fail(err: QueryError) -> Exception:
    """把錯誤種類帶進錯誤訊息，讓客戶端看得到明確分類。

    以 ToolError 回傳（isError=true），內容是可直接解析的 JSON：
    {"kind": ..., "kind_label": ..., "message": ..., "detail": {...}}
    """
    payload = err.to_dict()["error"]
    return ToolError(json.dumps(payload, ensure_ascii=False))


@server.tool(
    name="get_quote",
    description=(
        "查單一標的的最新報價（台股上市・上櫃・ETF、美股或加密貨幣）。"
        "回傳欄位：" + "；".join(f"{k}={v}" for k, v in FIELD_NOTES_QUOTE.items())
    ),
)
def get_quote(symbol: str) -> dict:
    """symbol：台股代號（如 2330）或加密幣對（如 BTCUSDT），可加前綴 twse:／crypto:／us:。"""
    try:
        row = query.get_quote(symbol)
    except QueryError as err:
        raise _fail(err)
    return {"symbol": row["symbol"], "quote": row, "fields": FIELD_NOTES_QUOTE}


@server.tool(
    name="get_candles",
    description=(
        "查標的的 K 線（OHLCV）。interval：台股固定 1d；加密可用 1m／1h／1d。"
        "回傳欄位：" + "；".join(f"{k}={v}" for k, v in FIELD_NOTES_CANDLE.items())
    ),
)
def get_candles(symbol: str, interval: str = "1d", limit: int = 120) -> dict:
    """symbol：標的代號；interval：K 線週期；limit：回傳根數（1–1000）。"""
    try:
        payload = query.get_candles(symbol, interval, limit)
    except QueryError as err:
        raise _fail(err)
    return {
        "symbol": payload["symbol"],
        "interval": payload["interval"],
        "count": len(payload["bars"]),
        "bars": payload["bars"],
        "fields": FIELD_NOTES_CANDLE,
    }


@server.tool(
    name="get_indicators",
    description=(
        "查標的的 K 線與技術指標（MA5/20/60、MACD、KDJ、RSI），指標由後端算好、與 K 線等長。"
        "回傳欄位：" + "；".join(f"{k}={v}" for k, v in FIELD_NOTES_INDICATOR.items())
    ),
)
def get_indicators(symbol: str, interval: str = "1d", limit: int = 120) -> dict:
    """symbol：標的代號；interval：K 線週期；limit：計算根數（1–1000）。"""
    try:
        payload = query.get_indicators(symbol, interval, limit)
    except QueryError as err:
        raise _fail(err)
    return {
        "symbol": payload["symbol"],
        "interval": payload["interval"],
        "count": len(payload["bars"]),
        "bars": payload["bars"],
        "indicators": payload["indicators"],
        "fields": {**FIELD_NOTES_CANDLE, **FIELD_NOTES_INDICATOR},
    }


@server.tool(
    name="list_watchlist",
    description=(
        "列出自選清單（台股上市／上櫃／ETF、美股、加密等設定檔追蹤標的）與各檔最新報價。"
        "market 留空＝全部；填 twse、us 或 crypto＝只看該市場。"
    ),
)
def list_watchlist(market: str = "") -> dict:
    """market：""（全部）／twse（台股）／crypto（加密）。"""
    try:
        payload = query.list_watchlist(market or None)
    except QueryError as err:
        raise _fail(err)
    return {
        "counts": payload["counts"],
        "markets": payload["markets"],
        "watchlist": payload["watchlist"],
        "fields": {
            "symbol": "標的代號",
            "name": "標的名稱",
            "market": "市場代號",
            "price": "最新成交價",
            "change_pct": "漲跌幅（%）",
            "source": "資料來源標籤",
            "cached": "本機快取是否已有這檔報價",
        },
    }


@server.tool(
    name="search_symbols",
    description=(
        "搜尋市場目錄：market 省略或 twse＝台股上市／上櫃／ETF（支援 exchange、category、industry 篩選）；"
        "us＝美股完整目錄（SEC 10,000+ 檔）；crypto＝Binance USDT 現貨；gold＝黃金代理／期貨／ETF；all＝全部。"
        "可用代號、名稱、產業或分類關鍵字搜尋，回傳 items 與 facets。"
    ),
)
def search_symbols(
    query: str = "",
    market: str = "",
    exchange: str = "",
    category: str = "",
    industry: str = "",
    limit: int = 50,
) -> dict:
    """query：關鍵字（如 2330、AAPL、BTC）；market：twse／us／crypto／gold／all；exchange／category／industry 僅台股；limit 1–200。"""
    try:
        payload = _query.search_symbols(
            query,
            exchange=exchange,
            category=category,
            industry=industry,
            limit=limit,
            market=market,
        )
    except QueryError as err:
        raise _fail(err)
    return {
        "query": payload["query"],
        "filters": payload["filters"],
        "count": payload["count"],
        "total": payload["total"],
        "items": payload["items"],
        "facets": payload["facets"],
        "catalog": payload["catalog"],
        "fields": {
            "symbol": "標的代號（台股市場鍵固定為 twse，實際交易所看 exchange）",
            "market": "twse／us／crypto／gold；all 搜尋時逐筆標示",
            "market_label": "市場中文標籤",
            "exchange": "台股 twse=上市、tpex=上櫃；其他市場為交易所代碼",
            "category": "stock=股票、etf=ETF、crypto=加密貨幣",
            "industry": "產業分類（台股股票）",
            "etf_type": "ETF 類型（國內成分／國外成分／債券等）",
            "quote": "本機已快取的報價；尚未快取時為 null",
        },
        "disclaimer": payload["disclaimer"],
    }


@server.tool(
    name="check_service_health",
    description=(
        "檢查服務健康狀態：資料庫內容、各市場可用性、後端服務（依 GUP_HOST／GUP_PORT／PORT 設定，"
        "預設 127.0.0.1:8000）是否在線、最近擷取紀錄。"
    ),
)
def check_service_health() -> dict:
    """回傳 database／markets／unbuilt_features／service 四段。"""
    try:
        return query.check_health()
    except QueryError as err:
        raise _fail(err)


@server.tool(
    name="get_news",
    description=(
        "取得新聞列表。market：tw=台股（鉅亨／MoneyDJ／中央社財經／Yahoo 股市）、"
        "us=美股（CNBC／MarketWatch／Investing.com）。"
        "只含標題、摘要、來源、發布時間與原文連結（不存全文）。"
    ),
)
def get_news(market: str = "tw", limit: int = 50) -> dict:
    """market：tw 或 us；limit：回傳筆數（1–200）。"""
    try:
        payload = query.get_news(market, limit)
    except QueryError as err:
        raise _fail(err)
    return {
        "market": payload["market"],
        "count": payload["count"],
        "sources": payload["sources"],
        "items": payload["items"],
        "fields": {
            "title": "新聞標題",
            "summary": "摘要（純文字，不含全文）",
            "source": "來源媒體",
            "published_at": "發布時間（Unix 毫秒）",
            "link": "原文連結",
        },
    }


@server.tool(
    name="get_sentiment",
    description=(
        "取得美股社群情緒（Stocktwits API v2，免 key）。"
        "回傳欄位：counts=多方／空方／中性筆數；items 含作者、情緒標籤、貼文內文、讚數、連結。"
        "只適用美股代號。"
    ),
)
def get_sentiment(symbol: str, limit: int = 30) -> dict:
    """symbol：美股代號（如 AAPL）；limit：回傳筆數（1–100）。"""
    try:
        payload = query.get_sentiment(symbol, limit)
    except QueryError as err:
        raise _fail(err)
    return {
        "symbol": payload["symbol"],
        "source": payload["source"],
        "counts": payload["counts"],
        "items": payload["items"],
        "fields": {
            "author": "貼文作者",
            "sentiment": "bullish=多方／bearish=空方／neutral=中性",
            "body": "貼文內文",
            "likes": "讚數",
            "created_at": "發文時間（Unix 毫秒）",
            "url": "Stocktwits 標的頁連結",
        },
    }


@server.tool(
    name="list_strategies",
    description=(
        "取得投資策略清單：核心原理、可機器判定的進場／出場規則、適用市場、風險、"
        "不適用的情況與公開出處（論文／書籍）。規則是靜態知識，回傳內容不含任何績效數字；"
        "績效請用 run_backtest 實際計算。"
    ),
)
def list_strategies() -> dict:
    """回傳所有策略的規則與出處。"""
    try:
        payload = _query.list_strategies()
    except QueryError as err:
        raise _fail(err)
    return {
        "count": payload["count"],
        "categories": payload["categories"],
        "strategies": payload["strategies"],
        "disclaimer": payload["disclaimer"],
    }


@server.tool(
    name="get_strategy_tutorial",
    description=(
        "取得某個策略在指定標的上的教學步驟：這是什麼策略、核心原理與規則、優點、"
        "缺點與常見誤用、適用與不適用的情況，以及最後一步「在這張圖上怎麼看它的訊號」。"
        "最後一步的訊號、進場價、停損停利與標註數量都由實際 K 線算出，"
        "可直接用來向使用者解釋這個策略；績效數字請另外用 run_backtest 實際計算。"
    ),
)
def get_strategy_tutorial(
    symbol: str,
    strategy: str,
    interval: str = "1d",
    limit: int = 400,
) -> dict:
    """symbol：標的代號；strategy：策略 id；interval：K 線週期；limit：使用的 K 線根數。"""
    try:
        payload = _query.get_strategy_tutorial(symbol, strategy, interval, limit)
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_signals",
    description=(
        "取得各投資策略在該標的目前的訊號（由實際 K 線與指標算出，含判定理由與資料時間）。"
        "strategy 留空＝回傳全部策略。"
    ),
)
def get_signals(symbol: str, strategy: str = "") -> dict:
    """symbol：標的代號；strategy：策略 id（留空＝全部）。"""
    try:
        payload = _query.get_signals(symbol, strategy)
    except QueryError as err:
        raise _fail(err)
    return {
        "symbol": payload["symbol"],
        "market": payload["market"],
        "interval": payload["interval"],
        "signals": payload["signals"],
        "computed_at": payload["computed_at"],
        "data_to": payload["data_to"],
        "disclaimer": payload["disclaimer"],
    }


@server.tool(
    name="get_overlays",
    description=(
        "取得 K 線圖疊加判讀：支撐壓力價位、趨勢線回歸通道、進場／出場與停損停利價位、"
        "買賣與交叉標記。每個標註都含 reason（數值＋時間）與 method／basis（計算依據）。"
    ),
)
def get_overlays(symbol: str, interval: str = "1d", limit: int = 300, strategies: str = "") -> dict:
    """symbol：標的代號；interval：K 線週期；strategies：逗號分隔的策略 id（空白＝全部）。

    positions 內的進場價與 run_backtest 的成交價是同一個數字（訊號收盤產生、下一根開盤成交）。
    """
    try:
        payload = _query.get_overlays(symbol, interval, limit, strategies)
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="run_backtest",
    description=(
        "用本機實際 K 線回測指定策略，回傳總報酬、年化、夏普、最大回撤、勝率與交易筆數，"
        "並附資料期間與計算時間。未計手續費與滑價。"
        "若資料期間結束時仍有未平倉部位，has_open_position 為 true、position 會帶進場價與浮動損益，"
        "realized_return 與 unrealized_return 分開列，win_rate 為 null（未平倉不計勝率）。"
    ),
)
def run_backtest(symbol: str, strategy: str, interval: str = "1d", limit: int = 400) -> dict:
    """symbol：標的代號；strategy：策略 id；interval：K 線週期；limit：使用的 K 線根數。"""
    try:
        payload = _query.run_backtest(symbol, strategy, interval, limit)
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_events",
    description=(
        "取得全球新聞事件（GDELT DOC 2.0 API，免 key，限每 5 秒 1 次）。"
        "回傳依國家分組的事件（count=該國筆數、lat/lon=國家中心點）與原始文章列表。"
    ),
)
def get_events(query: str = "economy", limit: int = 100) -> dict:
    """query：GDELT 關鍵字（預設 economy）；limit：回傳文章筆數（1–250）。"""
    try:
        # 參數名 query 會遮蔽同名模組，這裡用別名呼叫
        payload = _query.get_events(query, limit)
    except QueryError as err:
        raise _fail(err)
    return {
        "query": payload["query"],
        "count": payload["count"],
        "countries": payload["countries"],
        "items": payload["items"],
        "articles": payload["articles"],
        "fields": {
            "country": "國家代碼（ISO 3166-1 alpha-2）",
            "country_name": "國家名稱",
            "lat": "國家中心點緯度",
            "lon": "國家中心點經度",
            "count": "該國家的新聞筆數",
            "title": "新聞標題",
            "link": "原文連結",
            "published_at": "發布時間（Unix 毫秒）",
        },
    }


@server.tool(
    name="get_gold",
    description=(
        "取得黃金（XAU/USD）報價：PAXGUSDT 即時代理價（Binance）與 COMEX GC=F 期貨價（Yahoo）。"
        "每個來源都附實際延遲分鐘數、資料時間與來源標籤；抓不到就回錯誤，不回假數值。"
    ),
)
def get_gold() -> dict:
    """回傳黃金報價、來源與延遲。"""
    try:
        payload = _query.get_gold()
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_macro",
    description=(
        "取得美國總體經濟指標：公債殖利率曲線（1M～30Y）、利差與通膨預期、聯邦基金利率、"
        "失業率／就業率／勞動參與率、就業與失業人數、非農就業總數與 12 個產業分項、"
        "WTI／Brent 油價、零售汽油與天然氣。資料來自 FRED 公開 CSV（免金鑰），"
        "每個序列附最新值、前期變化、近一年比較、資料期與實際落後天數。"
    ),
)
def get_macro() -> dict:
    """回傳總體指標序列。"""
    try:
        payload = _query.get_macro()
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_overview",
    description=(
        "取得市場總覽：台股、美股、黃金、加密貨幣四個市場的所有追蹤標的"
        "（最新價、漲跌幅、近 30 日收盤走勢）＋各市場上漲／下跌家數、平均漲跌幅、"
        "領漲領跌、大盤風向球（台股加權指數、S&P 500／納斯達克／道瓊／費半／VIX、PAXG／GC、BTC 等）。"
    ),
)
def get_overview() -> dict:
    """回傳四市場總覽。"""
    try:
        payload = _query.get_overview()
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_analysis",
    description=(
        "取得某標的的分析結論：趨勢／動能／波動／支撐壓力／量價五個面向。"
        "每條結論都含白話判斷、依據（數值與時間區間）與失效條件；數字全由實際 K 線算出。"
    ),
)
def get_analysis(symbol: str, interval: str = "1d", limit: int = 300) -> dict:
    """symbol：標的代號；interval：K 線週期；limit：使用的 K 線根數。"""
    try:
        payload = _query.get_analysis(symbol, interval, limit)
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="run_param_test",
    description=(
        "參數測試：同一策略用不同參數並排回測比較。"
        "回傳每一組參數的總報酬、年化、夏普、最大回撤、勝率與交易筆數（全部由實際 K 線算出）。"
        "values 用逗號分隔，例如 \"5,10,20,30\"。"
    ),
)
def run_param_test(
    symbol: str,
    strategy: str,
    param: str,
    values: str,
    interval: str = "1d",
    limit: int = 400,
    base_params: str = "",
) -> dict:
    """symbol：標的；strategy：策略 id；param：要測的參數名；values：逗號分隔的測試值。"""
    parsed: dict = {}
    if base_params.strip():
        try:
            loaded = json.loads(base_params)
        except (TypeError, ValueError):
            raise ToolError("base_params 必須是 JSON 物件") from None
        if not isinstance(loaded, dict):
            raise ToolError("base_params 必須是 JSON 物件") from None
        parsed = loaded
    items = [item.strip() for item in (values or "").split(",") if item.strip()]
    try:
        payload = _query.run_param_test(
            symbol, strategy, param, items, interval, limit, parsed
        )
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_world_summary",
    description=(
        "取得世界局勢摘要（GDELT DOC 2.0 事件資料的本機彙整）："
        "國家分布與占比、時間軸、關鍵詞統計與最新標題。"
    ),
)
def get_world_summary(query: str = "economy", limit: int = 100) -> dict:
    """query：GDELT 關鍵字（預設 economy）；limit：彙整的文章筆數。"""
    try:
        payload = _query.get_world_summary(query, limit)
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_settings",
    description=(
        "讀取本機儲存的使用者自訂設定（自選清單、圖表、指標、策略參數、資料來源、版面與主題）。"
        "回傳 {settings: {...}, updated_at: Unix 毫秒}。"
    ),
)
def get_settings() -> dict:
    """回傳目前設定。"""
    try:
        return _query.get_settings()
    except QueryError as err:
        raise _fail(err)


@server.tool(
    name="set_settings",
    description=(
        "寫入使用者自訂設定到本機 SQLite（會覆蓋整份設定）。"
        "settings 是 JSON 物件；建議先 get_settings 取得現況再修改後回寫。"
    ),
)
def set_settings(settings: dict) -> dict:
    """settings：完整設定物件（會覆蓋既有設定）。"""
    if not isinstance(settings, dict):
        raise ToolError("settings 必須是 JSON 物件") from None
    try:
        return _query.save_settings(settings)
    except QueryError as err:
        raise _fail(err)
    except ValueError as exc:
        raise ToolError(str(exc)) from None


@server.tool(
    name="get_portfolio_allocation",
    description=(
        "取得組合層級策略的跨市場配置：目標權重、目前權重、偏離（drift）與是否需要再平衡，"
        "並附期間模擬報酬、最大回撤、再平衡次數與資料期間。"
        "所有數字由自選清單各市場的實際日線等權籃子算出，不含交易成本與匯率。"
    ),
)
def get_portfolio_allocation(strategy: str = "rebalance_allocation", lookback: int = 180) -> dict:
    """strategy：組合層級策略 id（目前為 rebalance_allocation）；lookback：回看交易日數。"""
    try:
        payload = _query.get_portfolio(strategy, lookback)
    except QueryError as err:
        raise _fail(err)
    return payload


@server.tool(
    name="get_fundamentals",
    description=(
        "取得單一標的基本面：本益比、股息殖利率、股價淨值比、資料日期與來源，"
        "以及同市場自選清單的中位數與逐檔比較表；台股另含月營收（年增／月增／累計年增）"
        "與季度財報關鍵指標（營收、毛利率、營益率、淨利率、EPS、年化 ROE、負債比、每股淨值）。"
        "來源為 TWSE／TPEx OpenAPI 與 yfinance；抓不到的欄位回 null，不填預設值。"
    ),
)
def get_fundamentals(symbol: str) -> dict:
    """symbol：標的代號（台股或美股）。"""
    try:
        payload = _query.get_fundamentals(symbol)
    except QueryError as err:
        raise _fail(err)
    return payload


def main() -> None:
    try:
        server.run("stdio")
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main())

