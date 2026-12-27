"""FastAPI 應用：報價、K 線、新聞、社群情緒、事件地圖、SSE 推播，並可掛載前端靜態檔。"""
from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import logging
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import db, indicators, news_intel, paper
from .providers import translate, worldnews
from .config import (
    BINANCE_REST_INTERVAL_SECONDS,
    CORS_ORIGINS,
    EVENTS_REFRESH_MINUTES,
    FRONTEND_DIST,
    NEWS_REFRESH_MINUTES,
    REALTIME_INTERVAL_SECONDS,
    SEC_FILINGS_REFRESH_MINUTES,
    SENTIMENT_REFRESH_MINUTES,
    ASSET_CATALOG_REFRESH_MINUTES,
    TW_CATALOG_REFRESH_MINUTES,
    TW_FINANCIALS_REFRESH_MINUTES,
    US_REFRESH_MINUTES,
    load_symbols,
)
from .scheduler import EVENT_LABELS, EVENT_QUERY, MarketScheduler, set_default_scheduler
from .sse import broadcaster, sse_message

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
log = logging.getLogger("market.api")

app = FastAPI(title="股鰾貨幣 Web 檢視器 API", version="1.1.0")
app.add_middleware(
    CORSMiddleware,
    # 前後端同源部署時不需要跨來源；分開部署時用 GUP_CORS_ORIGINS 指定。
    allow_origins=CORS_ORIGINS
    or ["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def no_store_api_cache(request, call_next):
    """行情 API 一律禁止快取。

    報價／K 線／策略訊號都是即時計算的內容，瀏覽器或中間代理若回應了舊的快取副本，
    使用者會看到過期的價格卻以為是即時值。這裡對 /api/* 明確標示 no-store，
    靜態資源（前端 dist）則維持瀏覽器預設快取。
    """
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    return response


def _date_to_ms(value: str, end_of_day: bool = False) -> int | None:
    """YYYY-MM-DD → Unix 毫秒（台北時間；end_of_day 取當日 23:59:59）。"""
    raw = (value or "").strip()
    if not raw:
        return None
    try:
        day = datetime.strptime(raw, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail=f"日期格式錯誤：{value}（需 YYYY-MM-DD）")
    tz = timezone(timedelta(hours=8))
    if end_of_day:
        return int(datetime(day.year, day.month, day.day, 23, 59, 59, tzinfo=tz).timestamp() * 1000)
    return int(datetime(day.year, day.month, day.day, tzinfo=tz).timestamp() * 1000)


def _parse_ma_periods(raw: str) -> tuple[int, ...]:
    """解析使用者設定的均線週期（逗號分隔）；沒有就用預設 (5, 20, 60)。"""
    items = [part.strip() for part in (raw or "").split(",") if part.strip()]
    periods: list[int] = []
    for item in items:
        try:
            value = int(item)
        except ValueError:
            continue
        if 2 <= value <= 500 and value not in periods:
            periods.append(value)
    return tuple(periods) if periods else (5, 20, 60)


scheduler = MarketScheduler()
set_default_scheduler(scheduler)


@app.on_event("startup")
async def on_startup() -> None:
    db.init_db()
    await scheduler.start()
    log.info("market scheduler started")


@app.on_event("shutdown")
async def on_shutdown() -> None:
    await scheduler.stop()


@app.get("/healthz")
async def healthz() -> dict:
    """容器／平台的健康檢查端點。

    不碰任何外部資料來源，只回報行程狀態，所以可以設很短的超時。
    """
    return {
        "status": "ok",
        "service": "gupiao-huobi",
        "version": app.version,
        "time": int(datetime.now(timezone.utc).timestamp()),
    }


@app.get("/api/health")
async def health() -> dict:
    cfg = load_symbols()
    quotes = db.get_all_quotes()
    by_market: dict[str, int] = {}
    for row in quotes:
        by_market[row["market"]] = by_market.get(row["market"], 0) + 1
    return {
        "status": "ok",
        "markets": {
            "twse": {
                "status": "available",
                "label": "台股（上市・上櫃・ETF）",
                "delayed": False,
                "note": "上市與上櫃股票、ETF；盤中 3–5 秒延遲，上櫃日線為 yfinance 每日收盤。",
            },
            "us": {
                "status": "available",
                "label": "美股（非即時）",
                "delayed": True,
                "note": "每日收盤資料，非即時",
            },
            "crypto": {"status": "available", "label": "加密貨幣", "delayed": False},
            "gold": {
                "status": "available",
                "label": "黃金（現貨代理／期貨／ETF）",
                "delayed": False,
                "note": "PAXG/XAUT 為 Binance 即時代理價；GC=F/MGC=F 期貨與 GLD/IAU/SGOL/GLDM ETF 為每日收盤價（延遲）。",
            },
        },
        "twse_symbols": len(cfg.get("twse", [])),
        "us_symbols": len(cfg.get("us", [])),
        "crypto_symbols": len(cfg.get("crypto", [])),
        "gold_symbols": len(cfg.get("gold", [])),
        "counts": {
            "quotes": len(quotes),
            "quotes_by_market": by_market,
            "news": db.news_count(),
            "news_by_market": {"tw": db.news_count("tw"), "us": db.news_count("us")},
            "sentiment": db.sentiment_total(),
            "events": db.event_total(),
            "sec_filings": db.sec_filings_total(),
            "news_feeds_healthy": len([row for row in db.list_feed_health("news") if row.get("ok")]),
            "news_feeds_total": len(db.list_feed_health("news")),
        },
        "sse_clients": broadcaster.subscriber_count,
        "recent_fetches": db.recent_logs(8),
    }


@app.get("/api/meta")
async def meta() -> dict:
    """動態設定：市場可用性、更新頻率、新聞來源清單、資料散布邊界。

    前端所有「含數字的說明文字」（更新頻率、延遲、來源數量）都從這裡拿，
    不可在前端寫死。
    """
    cfg = load_symbols()
    from .providers import asset_catalog, gdelt, news as news_provider, tw_catalog

    feeds = news_provider.FEEDS
    catalog_meta = tw_catalog.meta()
    catalog_counts = catalog_meta.get("counts") or {}
    us_catalog_meta = asset_catalog.us_meta()
    crypto_catalog_meta = asset_catalog.crypto_meta()
    gold_catalog_meta = asset_catalog.gold_meta()
    return {
        "markets": {
            "twse": {
                "label": "台股（上市・上櫃・ETF）",
                "status": "available",
                "delayed": False,
                "quote_source": "mis.twse.com.tw（上市 tse／上櫃 otc）",
                "history_source": "www.twse.com.tw/exchangeReport/STOCK_DAY＋yfinance（上櫃 .TWO）",
                "intervals": cfg.get("twse_intervals", ["1d"]),
                "symbol_count": len(cfg.get("twse", [])),
                "catalog_count": catalog_counts.get("total", 0),
                "refresh_seconds": REALTIME_INTERVAL_SECONDS,
                "note": "上市與上櫃股票、ETF；盤中 3–5 秒延遲，上櫃日線為 yfinance 每日收盤（非即時）。",
            },
            "us": {
                "label": "美股（非即時）",
                "status": "available",
                "delayed": True,
                "quote_source": "yfinance（Yahoo Finance 每日收盤）",
                "history_source": "yfinance（Yahoo Finance 每日收盤）",
                "intervals": cfg.get("us_intervals", ["1d"]),
                "symbol_count": len(cfg.get("us", [])),
                "catalog_count": (us_catalog_meta.get("counts") or {}).get("total", 0),
                "refresh_minutes": US_REFRESH_MINUTES,
                "note": "每日收盤資料，非即時；每筆報價附資料時間（as_of）。完整美股目錄可用 /api/symbols/search?market=us 搜尋，選取後即時補抓。",
            },
            "crypto": {
                "label": "加密貨幣",
                "status": "available",
                "delayed": False,
                "quote_source": "Binance WebSocket + REST",
                "history_source": "Binance /api/v3/klines",
                "intervals": cfg.get("crypto_intervals", ["1m", "1h", "1d"]),
                "symbol_count": len(cfg.get("crypto", [])),
                "catalog_count": (crypto_catalog_meta.get("counts") or {}).get("total", 0),
                "refresh_seconds": BINANCE_REST_INTERVAL_SECONDS,
                "note": f"WebSocket tick 毫秒級；REST 快取每 {BINANCE_REST_INTERVAL_SECONDS} 秒。完整 USDT 交易對目錄可用 /api/symbols/search?market=crypto 搜尋，選取後即時補抓。",
            },
            "gold": {
                "label": "黃金（現貨代理／期貨／ETF）",
                "status": "available",
                "delayed": False,
                "quote_source": "data-api.binance.vision（PAXGUSDT／XAUTUSDT）／Yahoo Finance（GC=F／MGC=F／GLD／IAU／SGOL／GLDM）",
                "history_source": "Binance 代幣化黃金日線（PAXG／XAUT）／Yahoo Finance（期貨與黃金 ETF 日線）",
                "intervals": cfg.get("gold_intervals", ["1d"]),
                "symbol_count": len(cfg.get("gold", [])),
                "refresh_seconds": BINANCE_REST_INTERVAL_SECONDS,
                "note": "PAXG／XAUT 為代幣化黃金代理價、非現貨官方報價；期貨與黃金 ETF 為每日收盤資料。",
            },
        },
        "news": {
            "refresh_minutes": NEWS_REFRESH_MINUTES,
            "feed_count": len(feeds),
            "feeds": [
                {"market": f["market"], "source": f["source"], "url": f["url"]} for f in feeds
            ],
            "stores": ["title", "summary", "source", "published_at", "link"],
            "note": "只存標題、摘要、來源、發布時間與原文連結，不存全文。",
        },
        "tw_catalog": {
            "provider": "TWSE OpenAPI／TPEx OpenAPI",
            "refresh_minutes": TW_CATALOG_REFRESH_MINUTES,
            "generated_at": catalog_meta.get("generated_at"),
            "counts": catalog_counts,
            "source": catalog_meta.get("source"),
            "note": "上市股票、上櫃股票、上市／上櫃 ETF 與產業分類；可由 /api/symbols/search 搜尋。",
        },
        "asset_catalogs": {
            "refresh_minutes": ASSET_CATALOG_REFRESH_MINUTES,
            "us": {
                "provider": "SEC company_tickers.json",
                "generated_at": us_catalog_meta.get("generated_at"),
                "counts": us_catalog_meta.get("counts") or {},
                "source": us_catalog_meta.get("source"),
            },
            "crypto": {
                "provider": "Binance exchangeInfo",
                "generated_at": crypto_catalog_meta.get("generated_at"),
                "counts": crypto_catalog_meta.get("counts") or {},
                "source": crypto_catalog_meta.get("source"),
            },
            "gold": {
                "provider": "config/symbols.json",
                "counts": gold_catalog_meta.get("counts") or {},
                "source": gold_catalog_meta.get("source"),
            },
            "note": "完整美股／加密貨幣目錄可用 /api/symbols/search?market=us|crypto 搜尋；選取目錄內標的後由後端即時補抓報價與 K 線。",
        },
        "tw_financials": {
            "provider": "TWSE OpenAPI／TPEx OpenAPI",
            "refresh_minutes": TW_FINANCIALS_REFRESH_MINUTES,
            "monthly_revenue": "t187ap05_L／mopsfin_t187ap05_O",
            "quarterly_statements": "t187ap06_L_*／t187ap07_L_*／mopsfin_t187ap06_O_*／mopsfin_t187ap07_O_*",
            "metrics": "月營收年增／月增、累計年增；營收、毛利率、營益率、淨利率、EPS、年化 ROE、負債比、每股淨值",
            "note": "台股月營收與季度財報關鍵指標；缺值保留 null，不補預設值。",
        },
        "sec_filings": {
            "provider": "SEC EDGAR submissions API",
            "refresh_minutes": SEC_FILINGS_REFRESH_MINUTES,
            "forms": "10-K／10-Q／8-K／20-F／6-K／40-F／S-1／DEF 14A／13F-HR 等",
            "note": "免金鑰官方公開 API；只存申報中繼資料與官方連結，不下載全文。",
        },
        "sentiment": {
            "provider": "stocktwits",
            "refresh_minutes": SENTIMENT_REFRESH_MINUTES,
            "market": "us",
            "note": "Stocktwits API v2（免 key），取代原訂的 X 貼文。",
        },
        "events": {
            "provider": "GDELT DOC 2.0 API",
            "query": EVENT_QUERY,
            "refresh_minutes": EVENTS_REFRESH_MINUTES,
            "min_interval_seconds": gdelt.MIN_INTERVAL_SECONDS,
            "note": "GDELT 限每 5 秒 1 次；事件座標為 Natural Earth 國家中心點。",
        },
        "distribution_boundary": {
            "excluded_feeds": [
                "Google News RSS（授權與 robots.txt 禁止非個人使用）",
                "Yahoo Finance RSS（finance.yahoo.com，授權與 robots.txt 禁止非個人使用）",
            ],
            "included_but_distinct": [
                "Yahoo 股市（tw.stock.yahoo.com）是使用者指定的台股來源，與 Yahoo Finance 不同站",
            ],
            "not_included": ["World Monitor", "Orodruin", "RSSHub 的程式碼與輸出"],
            "storage": "新聞只存標題、摘要、來源、發布時間與連結；不存全文、不轉載全文。",
            "scope": "預設只綁 127.0.0.1；可用 Docker／PaaS 或靜態 Pages 自行部署，但只提供摘要與原文連結，不提供公開資料轉發 API。",
        },
    }


@app.get("/api/symbols")
async def symbols() -> dict:
    from . import query
    from .providers import tw_catalog

    cfg = load_symbols()
    quotes = {q["symbol"]: q for q in db.get_all_quotes()}

    def quote_of(symbol: str) -> dict | None:
        # 與 /api/quote 同一形狀：五檔是解析後的結構，資料時間與延遲標記都補好。
        return query.public_quote(quotes.get(symbol))

    return {
        "twse": [{**s, "quote": quote_of(s["code"])} for s in cfg.get("twse", [])],
        "us": [{**s, "quote": quote_of(s["code"])} for s in cfg.get("us", [])],
        "crypto": [{**s, "quote": quote_of(s["symbol"])} for s in cfg.get("crypto", [])],
        "gold": [{**s, "quote": quote_of(s["symbol"])} for s in cfg.get("gold", [])],
        "intervals": {
            "twse": cfg.get("twse_intervals", ["1d"]),
            "us": cfg.get("us_intervals", ["1d"]),
            "crypto": cfg.get("crypto_intervals", ["1m", "1h", "1d"]),
            "gold": cfg.get("gold_intervals", ["1d"]),
        },
        "catalog": tw_catalog.meta(),
    }


@app.get("/api/symbols/search")
async def symbols_search(
    q: str = Query("", description="代號、名稱或產業關鍵字"),
    exchange: str = Query("", description="twse=上市／tpex=上櫃（僅台股）"),
    category: str = Query("", description="stock=股票／etf=ETF（僅台股）"),
    industry: str = Query("", description="產業代碼或名稱，例如 24 或 半導體（僅台股）"),
    limit: int = Query(50, ge=1, le=200),
    market: str = Query("twse", description="twse｜us｜crypto｜gold｜all"),
) -> dict:
    """搜尋完整市場目錄：台股（上市／上櫃／ETF／產業）、美股（SEC）、加密貨幣（Binance USDT）、黃金。"""
    from . import query

    try:
        return query.search_symbols(
            q, exchange, category, industry, limit, market=market
        )
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/overview")
async def overview() -> dict:
    """四個市場的總覽：所有追蹤標的報價＋30 日走勢＋漲跌家數＋大盤指數。"""
    from . import query

    return query.get_overview()


@app.get("/api/quote")
async def quote(symbol: str = Query(...)) -> dict:
    # 走 query 層，讓 /api/quote 與 CLI／MCP 的 get_quote 回同一個形狀
    # （含 market_label、delayed、as_of 資料時間）。
    from . import query

    try:
        return query.get_quote(symbol)
    except query.QueryError as err:
        if err.kind == "data_not_available":
            key = err.detail.get("symbol")
            market = err.detail.get("market")
            if key and market:
                try:
                    await scheduler.ensure_asset(key, market, need_candles=False)
                    return query.get_quote(symbol)
                except query.QueryError as retry_err:
                    err = retry_err
                except Exception as exc:  # noqa: BLE001
                    log.warning("ensure data failed for %s: %r", key, exc)
        raise HTTPException(status_code=404, detail=err.to_dict()["error"])


@app.get("/api/candles")
async def candles(
    symbol: str = Query(...),
    interval: str = Query("1d"),
    limit: int = Query(300, ge=20, le=1000),
    ma_periods: str = Query(""),
    rsi_period: int = Query(14, ge=2, le=200),
) -> dict:
    """K 線＋指標。ma_periods（逗號分隔）與 rsi_period 由使用者設定決定。"""
    from . import query

    try:
        market = query.market_of(symbol)
        key = query.canonical_symbol(symbol)
    except query.QueryError as err:
        status = 400 if err.kind == "invalid_argument" else 404
        raise HTTPException(status_code=status, detail=err.to_dict()["error"])
    allowed = query.MARKETS[market]["intervals"]
    if interval not in allowed:
        raise HTTPException(
            status_code=400,
            detail=f"{market} 不支援 {interval} 週期，可用：{', '.join(allowed)}",
        )
    periods = _parse_ma_periods(ma_periods)
    try:
        await scheduler.ensure_asset(key, market, need_candles=True, interval=interval)
    except Exception as exc:  # noqa: BLE001
        log.warning("ensure data failed for %s: %r", key, exc)
    bars = db.get_candles(key, interval, limit)
    # 報價走 public_quote：五檔解析成結構、資料時間與延遲標記都補好，
    # 與 /api/quote 回同一個形狀。
    quote = query.public_quote(db.get_quote(key))
    if not bars:
        return {
            "symbol": key,
            "interval": interval,
            "bars": [],
            "indicators": indicators.compute([], periods, rsi_period),
            "quote": quote,
        }
    return {
        "symbol": key,
        "interval": interval,
        "bars": bars,
        "indicators": indicators.compute(bars, periods, rsi_period),
        "quote": quote,
    }


@app.get("/api/news")
async def news(
    market: str = Query("tw"),
    limit: int = Query(50, ge=1, le=200),
) -> dict:
    key = market.strip().lower()
    if key not in ("tw", "us"):
        raise HTTPException(status_code=400, detail=f"未知新聞市場 {market}；可用：tw、us")
    rows = db.list_news(key, min(600, max(limit * 2, limit + 30)))
    annotated = news_intel.annotate_news(rows, market=key)
    items = annotated["items"][:limit]
    return {
        "market": key,
        "count": len(items),
        "raw_count": len(rows),
        "duplicates_merged": annotated["duplicates_merged"],
        "sources": sorted({r["source"] for r in rows if r.get("source")}),
        "items": items,
    }


@app.get("/api/news/sources")
async def news_sources(
    market: str = Query("", description="空字串＝全部；tw｜us"),
) -> dict:
    """新聞 RSS 來源健康：最近一次成功／延遲／HTTP 狀態／錯誤訊息。"""
    from . import query

    try:
        return query.get_news_sources(market)
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/sec-filings")
async def sec_filings(
    symbol: str = Query("", description="美股代號，例如 AAPL"),
    form: str = Query("", description="表單類型，例如 8-K"),
    limit: int = Query(60, ge=1, le=200),
) -> dict:
    """美股 SEC EDGAR 最新重要申報（免金鑰官方公開 API）。"""
    from . import query

    return query.get_sec_filings(symbol or None, form or None, limit)


@app.get("/api/read-later")
async def read_later_get() -> dict:
    """稍後閱讀清單（本機 SQLite；靜態版改存瀏覽器 localStorage）。"""
    items = db.list_read_later()
    return {"count": len(items), "items": items}


def _clean_read_later(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="body 必須是 JSON 物件")
    raw_id = str(payload.get("id") or "").strip()
    title = str(payload.get("title") or "").strip()
    if not raw_id or not title:
        raise HTTPException(status_code=400, detail="收藏需要 id 與 title")
    if len(raw_id) > 300 or len(title) > 500:
        raise HTTPException(status_code=400, detail="收藏內容過長")

    def text(key: str, limit: int) -> str | None:
        value = payload.get(key)
        if value is None:
            return None
        cleaned = str(value).strip()
        return cleaned[:limit] if cleaned else None

    link = text("link", 2000)
    if link and not re.match(r"^https?://", link, re.IGNORECASE):
        link = None
    published_at = payload.get("published_at")
    if published_at is not None:
        try:
            published_at = int(published_at)
        except (TypeError, ValueError):
            published_at = None
    meta_raw = payload.get("meta") if isinstance(payload.get("meta"), list) else []
    meta = [str(item).strip()[:300] for item in meta_raw if str(item).strip()][:20]
    symbols_raw = payload.get("symbols") if isinstance(payload.get("symbols"), list) else []
    symbols = []
    for item in symbols_raw[:20]:
        if not isinstance(item, dict):
            continue
        symbol = str(item.get("symbol") or "").strip()
        if not symbol:
            continue
        symbols.append(
            {
                "symbol": symbol[:40],
                "name": str(item.get("name") or symbol).strip()[:120],
                "market": str(item.get("market") or "").strip()[:20],
            }
        )
    kind = str(payload.get("kind") or "news").strip().lower()
    if kind not in ("news", "world", "event"):
        kind = "news"
    return {
        "id": raw_id,
        "kind": kind,
        "title": title,
        "original_title": text("original_title", 500),
        "summary": text("summary", 5000),
        "source": text("source", 200),
        "published_at": published_at,
        "link": link,
        "market": text("market", 80),
        "meta": meta,
        "symbols": symbols,
    }


@app.post("/api/read-later")
async def read_later_post(payload: dict) -> dict:
    """加入稍後閱讀；同一 id 重複送出時更新內容、保留原收藏順序。"""
    item = db.upsert_read_later(_clean_read_later(payload))
    return {"ok": True, "item": item, "count": len(db.list_read_later())}


@app.delete("/api/read-later/{item_id:path}")
async def read_later_delete(item_id: str) -> dict:
    """從稍後閱讀移除。"""
    deleted = db.delete_read_later(item_id.strip())
    return {"ok": True, "deleted": deleted, "count": len(db.list_read_later())}


@app.get("/api/daily-report")
async def daily_report_get(
    date: str = Query("", description="YYYY-MM-DD；留空＝今日"),
) -> dict:
    """每日日報：今日 SQL 彙整摘要＋已產生日報；可指定日期查看歷史。"""
    from . import daily_report

    try:
        return daily_report.get_payload(date or None)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))


@app.post("/api/daily-report/generate")
async def daily_report_generate() -> dict:
    """重新產生今日日報：SQL 彙整後交給 Agent，失敗時退回規則式日報。"""
    from . import daily_report

    return await daily_report.generate(force=True)


@app.get("/api/paper")
async def paper_get() -> dict:
    """虛擬交易帳戶總覽：現金、持倉損益、委託紀錄與策略統計（模擬，不連券商）。"""
    from . import paper

    return paper.get_payload()


@app.post("/api/paper/orders")
async def paper_order_post(payload: dict) -> dict:
    """送出虛擬委託（市價／限價、買進／賣出、可標記策略）。"""
    from . import paper

    try:
        return paper.place_order(payload)
    except paper.PaperError as err:
        raise HTTPException(
            status_code=400,
            detail={"error": {"kind": err.kind, "message": err.message}},
        )


@app.delete("/api/paper/orders/{order_id}")
async def paper_order_cancel(order_id: str) -> dict:
    """取消虛擬掛單，釋放保留的資金或庫存。"""
    from . import paper

    try:
        return paper.cancel_order(order_id.strip())
    except paper.PaperError as err:
        raise HTTPException(
            status_code=400,
            detail={"error": {"kind": err.kind, "message": err.message}},
        )


class PaperResetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    initial_twd: float = Field(
        default=paper.DEFAULT_TWD,
        ge=paper.MIN_TWD,
        le=paper.MAX_TWD,
        allow_inf_nan=False,
    )
    initial_usd: float = Field(
        default=paper.DEFAULT_USD,
        ge=paper.MIN_USD,
        le=paper.MAX_USD,
        allow_inf_nan=False,
    )

    @field_validator("initial_twd", "initial_usd", mode="before")
    @classmethod
    def _numeric_only(cls, value):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("必須是數字")
        return value


def _is_loopback_host(host: str | None) -> bool:
    if not host:
        return False
    candidate = host.strip().lower()
    if candidate == "localhost":
        return True
    try:
        return ipaddress.ip_address(candidate).is_loopback
    except ValueError:
        return False


def require_paper_reset_access(request: Request) -> None:
    client_host = request.client.host if request.client else ""
    if not _is_loopback_host(client_host):
        raise HTTPException(status_code=403, detail="僅允許本機呼叫虛擬帳戶重設")
    origin = (request.headers.get("origin") or "").strip()
    if not origin:
        return
    parsed = urlsplit(origin)
    if parsed.scheme not in ("http", "https") or not _is_loopback_host(parsed.hostname):
        raise HTTPException(status_code=403, detail="不允許跨來源重設虛擬帳戶")
    host_header = (request.headers.get("host") or "").strip().lower()
    if parsed.netloc.lower() == host_header:
        return
    allowed = {"http://localhost:5173", "http://127.0.0.1:5173"}
    for item in CORS_ORIGINS:
        item_host = urlsplit(item).hostname
        if _is_loopback_host(item_host):
            allowed.add(item.rstrip("/").lower())
    if origin.rstrip("/").lower() not in allowed:
        raise HTTPException(status_code=403, detail="不允許跨來源重設虛擬帳戶")


@app.post("/api/paper/reset")
async def paper_reset(
    body: PaperResetRequest,
    _access: None = Depends(require_paper_reset_access),
) -> dict:
    """重設虛擬帳戶（限本機或受信任本機來源）；只接受初始現金欄位。"""
    try:
        return paper.reset_account(body.model_dump())
    except paper.PaperError as err:
        raise HTTPException(
            status_code=400,
            detail={"error": {"kind": err.kind, "message": err.message}},
        )


@app.get("/api/sentiment")
async def sentiment(
    symbol: str = Query(...),
    limit: int = Query(30, ge=1, le=100),
) -> dict:
    key = symbol.upper()
    rows = db.list_sentiment(key, limit)
    counts = db.sentiment_counts(key)
    for row in rows:
        row["url"] = f"https://stocktwits.com/{key}"
    return {
        "symbol": key,
        "market": "us",
        "source": "stocktwits",
        "counts": counts,
        "symbols": db.sentiment_symbols(),
        "items": rows,
    }


@app.get("/api/events")
async def events(
    query: str = Query("economy"),
    limit: int = Query(100, ge=1, le=250),
) -> dict:
    rows = db.list_events(query.strip() or "economy", limit)
    grouped: dict[str, dict] = {}
    for row in rows:
        code = row.get("country") or ""
        entry = grouped.setdefault(
            code,
            {
                "country": code,
                "country_name": row.get("country_name") or code,
                "lat": row.get("lat"),
                "lon": row.get("lon"),
                "count": 0,
                "title": row.get("title"),
                "link": row.get("link"),
                "published_at": row.get("published_at"),
            },
        )
        entry["count"] += 1
    items = sorted(grouped.values(), key=lambda x: (-x["count"], x["country"]))
    key = query.strip() or "economy"
    return {
        "query": key,
        "label": EVENT_LABELS.get(key, key),
        "count": len(rows),
        "countries": len(items),
        "updated_at": db.events_updated_at(key),
        "categories": [
            {**row, "label": EVENT_LABELS.get(row["query"], row["query"])}
            for row in db.event_categories()
        ],
        "items": items,
        "articles": rows,
    }


@app.get("/api/world-news")
async def world_news(
    category: str = Query("", description="空字串＝全部類別"),
    limit: int = Query(60, ge=1, le=250),
    offset: int = Query(0, ge=0),
) -> dict:
    """國外／美國新聞便條紙：原文＋譯文，13 個類別。"""
    key = category.strip()
    rows = db.list_world_news(key or None, limit, offset)
    items = news_intel.annotate_world(rows)
    return {
        "count": len(items),
        "raw_count": len(rows),
        "category": key or "all",
        "engine": translate.engine(),
        "updated_at": db.world_news_updated_at(),
        "categories": db.world_news_categories(),
        "available_categories": worldnews.categories(),
        "items": items,
    }


@app.get("/api/strategies")
async def strategies() -> dict:
    """策略清單（靜態規則、出處、風險；不含任何績效數字）。"""
    from . import query

    return query.list_strategies()


async def _ensure_symbol_data(symbol: str, interval: str = "1d") -> None:
    """目錄搜尋選到的標的在讀取分析前先即時補抓，避免與 /api/candles 競態。"""
    from . import query

    try:
        market = query.market_of(symbol)
        key = query.canonical_symbol(symbol)
    except query.QueryError:
        return
    if interval not in query.MARKETS[market]["intervals"]:
        return
    try:
        await scheduler.ensure_asset(key, market, need_candles=True, interval=interval)
    except Exception as exc:  # noqa: BLE001
        log.warning("ensure data failed for %s: %r", key, exc)


@app.get("/api/signals")
async def signals(
    symbol: str = Query(...),
    strategy: str = Query(""),
    interval: str = Query("1d"),
) -> dict:
    """各策略在該標的目前的訊號（由實際 K 線算出）。"""
    from . import query

    await _ensure_symbol_data(symbol, interval)
    try:
        return query.get_signals(symbol, strategy, interval)
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/overlays")
async def overlays(
    symbol: str = Query(...),
    interval: str = Query("1d"),
    limit: int = Query(300, ge=30, le=1000),
    strategies: str = Query(""),
) -> dict:
    """K 線圖疊加標註：支撐壓力、趨勢線、進出場與停損停利、買賣標記。"""
    from . import query

    await _ensure_symbol_data(symbol, interval)
    try:
        return query.get_overlays(symbol, interval, limit, strategies)
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/backtest")
async def backtest(
    symbol: str = Query(...),
    strategy: str = Query(...),
    interval: str = Query("1d"),
    limit: int = Query(400, ge=30, le=1000),
    params: str = Query(""),
    from_date: str = Query(""),
    to_date: str = Query(""),
) -> dict:
    """用實際 K 線回測策略（統計皆由資料算出，含資料期間與計算時間）。

    params：JSON 物件，覆寫策略參數（例如 {"fast": 10}）。
    from_date／to_date：YYYY-MM-DD，限定回測期間。
    """
    from . import query

    overrides: dict = {}
    if params.strip():
        try:
            parsed = json.loads(params)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="params 必須是 JSON 物件")
        if not isinstance(parsed, dict):
            raise HTTPException(status_code=400, detail="params 必須是 JSON 物件")
        overrides = parsed
    from_ts = _date_to_ms(from_date)
    to_ts = _date_to_ms(to_date, end_of_day=True)
    await _ensure_symbol_data(symbol, interval)
    try:
        return query.run_backtest(
            symbol, strategy, interval, limit, overrides, from_ts, to_ts
        )
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/tutorial")
async def tutorial(
    symbol: str = Query(...),
    strategy: str = Query(...),
    interval: str = Query("1d"),
    limit: int = Query(400, ge=30, le=1000),
) -> dict:
    """策略教學：這是什麼／核心原理／優點／缺點／適用情況／在這張圖上怎麼看訊號。

    前四步是靜態說明（strategies.py ＋ knowledge.py）；
    最後一步的訊號、進場價與標註數量都由實際 K 線算出。
    """
    from . import query

    await _ensure_symbol_data(symbol, interval)
    try:
        return query.get_strategy_tutorial(symbol, strategy, interval, limit)
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/portfolio")
async def portfolio(
    strategy: str = Query("rebalance_allocation"),
    lookback: int = Query(180, ge=30, le=600),
) -> dict:
    """組合層級策略：跨市場目標權重、目前權重、偏離與再平衡判定（由實際日線算出）。"""
    from . import query

    try:
        return query.get_portfolio(strategy, lookback)
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/fundamentals")
async def fundamentals(symbol: str = Query(...)) -> dict:
    """單一標的基本面：估值快照、台股月營收、季度財報關鍵指標與同市場橫斷面表。"""
    from . import query

    try:
        return query.get_fundamentals(symbol)
    except query.QueryError as err:
        raise HTTPException(status_code=404, detail=err.to_dict()["error"])


@app.get("/api/gold")
async def gold() -> dict:
    """黃金：PAXG／XAUT 現貨代理＋COMEX 期貨＋黃金 ETF，含各來源實際延遲。"""
    from . import query

    return query.get_gold()


@app.get("/api/macro")
async def macro() -> dict:
    """總體經濟指標：美國失業率、非農就業人數（含實際落後天數）。"""
    from . import query

    return query.get_macro()


@app.get("/api/global-flow")
async def global_flow() -> dict:
    """全球資金流：FRED 總經序列、CNN 恐慌貪婪、幣圈資金費率。"""
    from . import query

    return query.get_global_flow()


@app.get("/api/tw-flow")
async def tw_flow(
    code: str | None = Query(None, description="股號；給定時回該股歷史"),
    date: str | None = Query(None, description="YYYY-MM-DD；預設最新交易日"),
    limit: int = Query(60, ge=5, le=500),
) -> dict:
    """台股資金流：三大法人淨額、融資融券與估值。"""
    from . import query

    return query.get_tw_flow(code, date, limit)


@app.get("/api/analysis")
async def analysis(
    symbol: str = Query(...),
    interval: str = Query("1d"),
    limit: int = Query(300, ge=30, le=1000),
) -> dict:
    """分析結論：趨勢／動能／波動／支撐壓力／量價，含依據與失效條件。"""
    from . import query

    await _ensure_symbol_data(symbol, interval)
    try:
        return query.get_analysis(symbol, interval, limit)
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/screener")
async def screener(
    market: str = Query("all", description="all｜twse｜us｜crypto｜gold"),
    limit: int = Query(60, ge=1, le=200),
) -> dict:
    """機會雷達：跨市場多因子透明評分排名（規則式研究參考）。"""
    from . import screener as screener_mod

    try:
        return screener_mod.screen_universe(market, limit)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))


@app.get("/api/param-test")
async def param_test(
    symbol: str = Query(...),
    strategy: str = Query(...),
    param: str = Query(...),
    values: str = Query(...),
    interval: str = Query("1d"),
    limit: int = Query(400, ge=30, le=1000),
    base_params: str = Query(""),
) -> dict:
    """參數測試：同一策略不同參數並排比較（數字由實際 K 線算出）。"""
    from . import query

    raw_values = [item.strip() for item in (values or "").split(",") if item.strip()]
    base: dict = {}
    if base_params.strip():
        try:
            parsed = json.loads(base_params)
        except (TypeError, ValueError):
            raise HTTPException(status_code=400, detail="base_params 必須是 JSON 物件")
        if not isinstance(parsed, dict):
            raise HTTPException(status_code=400, detail="base_params 必須是 JSON 物件")
        base = parsed
    await _ensure_symbol_data(symbol, interval)
    try:
        return query.run_param_test(
            symbol, strategy, param, raw_values, interval, limit, base
        )
    except query.QueryError as err:
        raise HTTPException(status_code=400, detail=err.to_dict()["error"])


@app.get("/api/world-summary")
async def world_summary(
    query: str = Query("economy"),
    limit: int = Query(100, ge=1, le=250),
) -> dict:
    """世界局勢摘要（GDELT 事件資料的彙整）。"""
    from . import query as query_layer

    try:
        return query_layer.get_world_summary(query, limit)
    except query_layer.QueryError as err:
        raise HTTPException(status_code=404, detail=err.to_dict()["error"])


@app.get("/api/settings")
async def settings_get() -> dict:
    """讀取使用者自訂設定（本機 SQLite）。"""
    from . import query as query_layer

    return query_layer.get_settings()


@app.put("/api/settings")
async def settings_put(payload: dict) -> dict:
    """寫入使用者自訂設定（本機 SQLite）。"""
    from . import query as query_layer

    settings = payload.get("settings") if isinstance(payload, dict) else None
    if not isinstance(settings, dict):
        raise HTTPException(status_code=400, detail="body 必須是 {settings: {...}}")
    try:
        return query_layer.save_settings(settings)
    except ValueError as err:
        raise HTTPException(status_code=400, detail=str(err))


def _agent_http_error(err) -> HTTPException:
    status = 400 if err.kind == "invalid_argument" else 502
    return HTTPException(status_code=status, detail=err.to_dict())


@app.get("/api/agent/config")
async def agent_config_get() -> dict:
    """諮詢代理設定狀態（金鑰只回遮罩，不回傳明文）。"""
    from . import agent

    try:
        return await agent.describe_config()
    except agent.AgentError as err:
        raise _agent_http_error(err) from err


@app.put("/api/agent/config")
async def agent_config_put(payload: dict) -> dict:
    from . import agent

    try:
        return await agent.save_config(payload)
    except agent.AgentError as err:
        raise _agent_http_error(err) from err


@app.post("/api/agent/test")
async def agent_test(payload: dict) -> dict:
    from . import agent

    try:
        return await agent.test_config(payload)
    except agent.AgentError as err:
        raise _agent_http_error(err) from err


@app.post("/api/agent/models")
async def agent_models(payload: dict) -> dict:
    from . import agent

    try:
        return await agent.list_models(payload)
    except agent.AgentError as err:
        raise _agent_http_error(err) from err


@app.post("/api/agent/chat")
async def agent_chat(payload: dict) -> dict:
    """以專案知識與唯讀查詢回答問題；工具呼叫不修改資料、不下單。"""
    from . import agent

    try:
        return await agent.chat(payload)
    except agent.AgentError as err:
        raise _agent_http_error(err) from err


@app.get("/api/stream")
async def stream():
    async def generator():
        queue = broadcaster.subscribe()
        try:
            yield sse_message("hello", {"status": "connected"})
            while True:
                try:
                    event, payload = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                yield sse_message(event, payload)
        finally:
            broadcaster.unsubscribe(queue)

    return StreamingResponse(
        generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
    log.info("serving frontend from %s", FRONTEND_DIST)
