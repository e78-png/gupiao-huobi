"""唯讀查詢層：CLI 與 MCP 共用。

只讀本機 SQLite 快取與既有 provider 設定，不改動資料邏輯；
所有失敗都丟 QueryError，並帶明確的錯誤種類（error kind），不回空值假裝成功。
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone
from typing import Any

from . import db
from .config import load_symbols

# 市場支援狀態：只列這一輪真的做出來的
MARKETS: dict[str, dict[str, Any]] = {
    "twse": {
        "status": "available",
        "label": "台股（上市）",
        "quote_source": "mis.twse.com.tw",
        "history_source": "www.twse.com.tw/exchangeReport/STOCK_DAY",
        "intervals": ["1d"],
        "delayed": False,
    },
    "us": {
        "status": "available",
        "label": "美股（非即時）",
        "quote_source": "yfinance（Yahoo Finance 每日收盤）",
        "history_source": "yfinance（Yahoo Finance 每日收盤）",
        "intervals": ["1d"],
        "delayed": True,
        "note": "免費非即時資料：每日收盤價，介面必須標示延遲。",
    },
    "crypto": {
        "status": "available",
        "label": "加密貨幣",
        "quote_source": "Binance WebSocket + REST",
        "history_source": "Binance /api/v3/klines",
        "intervals": ["1m", "1h", "1d"],
        "delayed": False,
    },
}

# 尚未建置的資料功能（本輪新聞已建置；X 貼文依使用者決定不做，改用 Stocktwits）
UNBUILT_FEATURES: dict[str, str] = {}

ERROR_KINDS = {
    "symbol_not_found": "查無此標的",
    "market_not_supported": "該市場尚未建置",
    "feature_not_available": "該資料功能尚未建置",
    "data_not_available": "本機快取尚未有這筆資料",
    "invalid_argument": "參數不合法",
    "service_unreachable": "後端服務未連線",
    "database_error": "資料庫存取失敗",
}


class QueryError(Exception):
    """帶明確錯誤種類的查詢失敗。"""

    def __init__(self, kind: str, message: str, detail: dict | None = None) -> None:
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.detail = detail or {}

    def to_dict(self) -> dict:
        return {
            "ok": False,
            "error": {
                "kind": self.kind,
                "kind_label": ERROR_KINDS.get(self.kind, self.kind),
                "message": self.message,
                "detail": self.detail,
            },
        }


def _cfg() -> dict:
    return load_symbols()


def _us_codes() -> set[str]:
    return {s["code"].upper() for s in _cfg().get("us", [])}


def market_of(symbol: str) -> str:
    """推斷標的所屬市場；不支援的市場直接丟明確錯誤。"""
    raw = (symbol or "").strip()
    if not raw:
        raise QueryError("invalid_argument", "symbol 不可為空")
    cfg = _cfg()
    upper = raw.upper()
    if ":" in upper:
        prefix, _, rest = upper.partition(":")
        prefix = prefix.lower()
        rest = rest.strip()
        if prefix in ("twse", "tse", "tw"):
            if rest in {s["code"] for s in cfg.get("twse", [])}:
                return "twse"
            raise QueryError("symbol_not_found", f"自選清單中沒有台股代號 {rest}")
        if prefix in ("crypto", "binance", "usdt"):
            if rest in {s["symbol"] for s in cfg.get("crypto", [])}:
                return "crypto"
            raise QueryError("symbol_not_found", f"自選清單中沒有加密標的 {rest}")
        if prefix in ("us", "usa", "nyse", "nasdaq"):
            if rest in _us_codes():
                return "us"
            raise QueryError(
                "symbol_not_found",
                f"自選清單中沒有美股代號 {rest}",
                {"market": "us", "symbol": rest},
            )
        raise QueryError("invalid_argument", f"未知的市場前綴 {prefix}（可用：twse、crypto、us）")

    if upper in {s["symbol"] for s in cfg.get("crypto", [])}:
        return "crypto"
    if upper in {s["code"] for s in cfg.get("twse", [])}:
        return "twse"
    if upper in _us_codes():
        return "us"
    if raw.isalpha() and raw.isascii() and raw.isupper():
        raise QueryError(
            "symbol_not_found",
            f"自選清單中沒有美股代號 {raw}（可用：{', '.join(sorted(_us_codes()))}）",
            {"market": "us", "symbol": raw},
        )
    raise QueryError(
        "symbol_not_found",
        f"查無標的 {raw}；可先執行 watchlist 看可用清單",
        {"symbol": raw},
    )


def canonical_symbol(symbol: str) -> str:
    market = market_of(symbol)
    cfg = _cfg()
    if market == "crypto":
        return symbol.strip().upper()
    if market == "us":
        return symbol.strip().upper()
    return symbol.strip()


def list_watchlist(market: str | None = None) -> dict:
    """自選清單 ＋ 本機快取的最新報價。"""
    cfg = _cfg()
    if market and market not in MARKETS:
        raise QueryError(
            "invalid_argument",
            f"未知市場 {market}；可用：{', '.join(sorted(MARKETS))}",
        )
    if market and MARKETS[market]["status"] != "available":
        raise QueryError(
            "market_not_supported",
            MARKETS[market].get("reason", f"{market} 尚未建置"),
            {"market": market},
        )
    quotes = {q["symbol"]: q for q in db.get_all_quotes()}
    out: dict[str, list[dict]] = {}
    for key in ("twse", "us", "crypto"):
        if market and key != market:
            continue
        rows = []
        for item in cfg.get(key, []):
            symbol = item["code"] if key in ("twse", "us") else item["symbol"]
            quote = quotes.get(symbol)
            rows.append(
                {
                    "symbol": symbol,
                    "name": item.get("name") or symbol,
                    "market": key,
                    "price": quote["price"] if quote else None,
                    "change_pct": quote["change_pct"] if quote else None,
                    "source": quote["source"] if quote else None,
                    "delayed": bool(quote["delayed"]) if quote and quote.get("delayed") is not None else bool(MARKETS[key].get("delayed")),
                    "as_of": quote.get("as_of") if quote else None,
                    "cached": bool(quote),
                }
            )
        out[key] = rows
    return {
        "markets": {k: v for k, v in MARKETS.items()},
        "watchlist": out,
        "counts": {k: len(v) for k, v in out.items()},
    }


def quote_as_of(row: dict) -> str | None:
    """報價的資料時間。

    美股是每日收盤資料（provider 已經寫好 as_of 字串）；台股／加密沒有 as_of，
    用報價本身的時間（台北時間）補上，讓 CLI／MCP／API 三邊一致。
    """
    as_of = row.get("as_of")
    if as_of:
        return str(as_of)
    ts = row.get("ts")
    if not ts:
        return None
    tz = timezone(timedelta(hours=8))
    try:
        return datetime.fromtimestamp(int(ts) / 1000, tz).strftime("%Y-%m-%d %H:%M")
    except (TypeError, ValueError, OSError):
        return None


def get_quote(symbol: str) -> dict:
    market = market_of(symbol)
    key = canonical_symbol(symbol)
    row = db.get_quote(key)
    if not row:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的報價。請先啟動後端服務"
            f"（scripts\\start-all.bat）讓排程器抓取，或用 CLI 的 --refresh 即時抓一次。",
            {"symbol": key, "market": market},
        )
    row["delayed"] = bool(row.get("delayed")) or bool(MARKETS[market].get("delayed"))
    row["market_label"] = MARKETS[market]["label"]
    row["as_of"] = quote_as_of(row)
    return row


def get_candles(symbol: str, interval: str = "1d", limit: int = 120) -> dict:
    market = market_of(symbol)
    key = canonical_symbol(symbol)
    allowed = MARKETS[market]["intervals"]
    if interval not in allowed:
        raise QueryError(
            "invalid_argument",
            f"{market} 不支援 {interval} 週期，可用：{', '.join(allowed)}",
            {"symbol": key, "interval": interval, "supported": allowed},
        )
    bars = db.get_candles(key, interval, limit)
    if not bars:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的 {interval} K 線。請先啟動後端服務，"
            f"排程器會在背景回填歷史。",
            {"symbol": key, "interval": interval},
        )
    return {"symbol": key, "interval": interval, "bars": bars, "market": market}


def get_indicators(symbol: str, interval: str = "1d", limit: int = 120) -> dict:
    from . import indicators

    payload = get_candles(symbol, interval, limit)
    bars = payload["bars"]
    payload["indicators"] = indicators.compute(bars)
    return payload


def get_news(market: str = "tw", limit: int = 50) -> dict:
    """新聞列表（只存標題、摘要、來源、發布時間、連結，不存全文）。"""
    key = (market or "tw").strip().lower()
    if key not in ("tw", "us"):
        raise QueryError(
            "invalid_argument",
            f"未知新聞市場 {market}；可用：tw（台股）、us（美股）",
            {"market": market},
        )
    rows = db.list_news(key, max(1, min(limit, 200)))
    if not rows:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的新聞。請先啟動後端服務（scripts\\start-all.bat），"
            f"排程器會定期抓取 RSS。",
            {"market": key},
        )
    sources = sorted({r["source"] for r in rows})
    return {
        "market": key,
        "count": len(rows),
        "sources": sources,
        "items": rows,
    }


def get_sentiment(symbol: str, limit: int = 30) -> dict:
    """Stocktwits 社群情緒（取代 X 貼文）。"""
    market = market_of(symbol)
    if market != "us":
        raise QueryError(
            "invalid_argument",
            f"社群情緒面板只適用美股（Stocktwits），{symbol} 屬於 {MARKETS[market]['label']}",
            {"symbol": symbol, "market": market},
        )
    key = canonical_symbol(symbol)
    rows = db.list_sentiment(key, max(1, min(limit, 100)))
    if not rows:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的 Stocktwits 貼文。請先啟動後端服務，"
            f"排程器會定期抓取。",
            {"symbol": key},
        )
    counts = db.sentiment_counts(key)
    for row in rows:
        row["url"] = f"https://stocktwits.com/{key}"
    return {
        "symbol": key,
        "market": market,
        "source": "stocktwits",
        "counts": counts,
        "items": rows,
    }


def get_events(query: str = "economy", limit: int = 100) -> dict:
    """全球新聞事件地圖（GDELT DOC 2.0）。"""
    key = (query or "economy").strip() or "economy"
    rows = db.list_events(key, max(1, min(limit, 250)))
    if not rows:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有關鍵字「{key}」的事件。請先啟動後端服務，"
            f"排程器會定期抓取 GDELT。",
            {"query": key},
        )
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
    return {
        "query": key,
        "count": len(rows),
        "countries": len(items),
        "updated_at": db.events_updated_at(key),
        "items": items,
        "articles": rows,
    }


def _strategy_frame(symbol: str, interval: str = "1d", limit: int = 400):
    """取得策略用的 K 線 DataFrame；沒有資料時丟明確錯誤。"""
    from . import tech

    market = market_of(symbol)
    key = canonical_symbol(symbol)
    allowed = MARKETS[market]["intervals"]
    if interval not in allowed:
        raise QueryError(
            "invalid_argument",
            f"{market} 不支援 {interval} 週期，可用：{', '.join(allowed)}",
            {"symbol": key, "interval": interval, "supported": allowed},
        )
    bars = db.get_candles(key, interval, limit)
    if not bars:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的 {interval} K 線，無法計算策略訊號。"
            f"請先啟動後端服務（scripts\\start-all.bat）讓排程器回填歷史。",
            {"symbol": key, "interval": interval},
        )
    return market, key, tech.frame(bars)


def list_strategies() -> dict:
    """策略清單（靜態規則與出處；不含任何績效數字）。"""
    from .strategies import DISCLAIMER, catalog

    items = catalog()
    return {
        "count": len(items),
        "strategies": items,
        "categories": sorted({s["category"] for s in items}),
        "computed_at": int(time.time() * 1000),
        "disclaimer": DISCLAIMER,
    }


def get_signals(symbol: str, strategy_id: str = "") -> dict:
    """各策略在這個標的目前的訊號（由實際 K 線算出）。"""
    from . import engine
    from .strategies import BY_ID, DISCLAIMER, STRATEGIES

    market, key, df = _strategy_frame(symbol)
    if strategy_id and strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}",
            {"strategy": strategy_id},
        )
    results = []
    for strategy in STRATEGIES:
        if strategy_id and strategy.id != strategy_id:
            continue
        results.append(engine.evaluate(strategy, df))
    return {
        "symbol": key,
        "market": market,
        "interval": "1d",
        "signals": results,
        "computed_at": int(time.time() * 1000),
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "disclaimer": DISCLAIMER,
    }


def get_overlays(symbol: str, interval: str = "1d", limit: int = 300,
                 strategies: str = "") -> dict:
    """K 線圖疊加標註（支撐壓力、趨勢線、進出場、買賣標記）。"""
    from . import overlays
    from .strategies import BY_ID, STRATEGIES

    market, key, df = _strategy_frame(symbol, interval, limit)
    if strategies:
        wanted = [s.strip() for s in strategies.split(",") if s.strip()]
        unknown = [w for w in wanted if w not in BY_ID]
        if unknown:
            raise QueryError(
                "invalid_argument",
                f"未知策略 {', '.join(unknown)}；可用：{', '.join(s.id for s in STRATEGIES)}",
                {"strategy": unknown},
            )
        chosen = [BY_ID[w] for w in wanted]
    else:
        chosen = [s for s in STRATEGIES if s.scope == "single_symbol" and not s.needs]
    payload = overlays.build(key, market, interval, df, chosen)
    payload["enabled_strategies"] = [s.id for s in chosen]
    return payload


def get_strategy_tutorial(symbol: str, strategy_id: str, interval: str = "1d",
                            limit: int = 400) -> dict:
    """策略教學（靜態說明 ＋ 這張圖上的實際訊號解讀）。

    靜態步驟來自 strategies.py／knowledge.py；「在目前這張圖上怎麼看訊號」
    這一步的所有數值都由實際 K 線算出（engine.evaluate ＋ overlays.build）。
    """
    from . import engine, overlays, tutorial
    from .knowledge import teaching_fields
    from .strategies import BY_ID, DISCLAIMER, STRATEGIES

    if strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}",
            {"strategy": strategy_id},
        )
    strategy = BY_ID[strategy_id]
    market, key, df = _strategy_frame(symbol, interval, limit)
    signal = engine.evaluate(strategy, df)
    overlay_payload = overlays.build(key, market, interval, df, [strategy])

    positions = overlay_payload.get("positions") or []
    position = next(
        (row for row in positions if row.get("strategy") == strategy.id),
        None,
    )
    markers = [
        row
        for row in (overlay_payload.get("markers") or [])
        if row.get("strategy") == strategy.id
    ]
    events = [
        row
        for row in (overlay_payload.get("events") or [])
        if row.get("strategy") == strategy.id
    ]

    knowledge = teaching_fields(strategy.id)
    steps = tutorial.build_steps(
        strategy=strategy,
        knowledge=knowledge,
        signal=signal,
        position=position,
        markers=markers,
        events=events,
        symbol=key,
        market=market,
        interval=interval,
    )
    return {
        "symbol": key,
        "market": market,
        "interval": interval,
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "difficulty": knowledge.get("difficulty"),
        "risk_level": knowledge.get("risk_level"),
        "steps": steps,
        "bars_used": int(len(df)),
        "data_from": int(df["ts"].iloc[0]) if len(df) else None,
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "computed_at": int(time.time() * 1000),
        "disclaimer": DISCLAIMER,
    }


def run_backtest(symbol: str, strategy_id: str, interval: str = "1d", limit: int = 400) -> dict:
    """用實際 K 線回測指定策略；沒有 K 線就回明確錯誤。"""
    from . import backtest
    from .strategies import BY_ID, STRATEGIES

    if strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}",
            {"strategy": strategy_id},
        )
    market, key, df = _strategy_frame(symbol, interval, limit)
    payload = backtest.run(BY_ID[strategy_id], df, interval)
    payload["symbol"] = key
    payload["market"] = market
    payload["interval"] = interval
    return payload


def check_health(include_service: bool = True) -> dict:
    """健康狀態：資料庫內容 ＋ 後端服務是否在線。"""
    quotes = db.get_all_quotes()
    counts: dict[str, int] = {}
    for row in quotes:
        counts[row["market"]] = counts.get(row["market"], 0) + 1
    status = {
        "database": {
            "path": str(db.DB_PATH),
            "quotes": len(quotes),
            "quotes_by_market": counts,
            "news": db.news_count(),
            "news_by_market": {"tw": db.news_count("tw"), "us": db.news_count("us")},
            "sentiment": db.sentiment_total(),
            "events": db.event_total(),
            "recent_fetches": db.recent_logs(5),
        },
        "markets": {
            k: {
                "status": v["status"],
                "label": v["label"],
                "delayed": bool(v.get("delayed")),
                "quote_source": v.get("quote_source"),
            }
            for k, v in MARKETS.items()
        },
        "unbuilt_features": list(UNBUILT_FEATURES.keys()),
    }
    if include_service:
        status["service"] = _probe_service()
    return status


def _probe_service() -> dict:
    """探測本機 API（127.0.0.1:8000）是否活著。"""
    try:
        import httpx

        from .net import make_ssl_context

        with httpx.Client(timeout=3.0, verify=make_ssl_context()) as client:
            resp = client.get("http://127.0.0.1:8000/api/health")
        return {
            "reachable": True,
            "status_code": resp.status_code,
            "url": "http://127.0.0.1:8000",
            "health": resp.json() if resp.status_code == 200 else None,
        }
    except Exception as exc:
        return {
            "reachable": False,
            "url": "http://127.0.0.1:8000",
            "reason": f"無法連線後端服務（{type(exc).__name__}）；"
            f"請執行 scripts\\start-all.bat 啟動。",
        }


def unbuilt_feature(feature: str) -> None:
    """尚未建置的資料功能：明確丟錯，不回空物件。"""
    key = (feature or "").strip().lower()
    if key == "x_posts":
        raise QueryError(
            "feature_not_available",
            "X（Twitter）貼文依使用者決定不做，改以 Stocktwits API v2 提供美股社群情緒。",
            {"feature": key, "replacement": "sentiment"},
        )
    if key not in UNBUILT_FEATURES:
        raise QueryError(
            "invalid_argument",
            f"未知功能 {feature}；可用：{', '.join(sorted(UNBUILT_FEATURES)) or '（無）'}",
        )
    raise QueryError(
        "feature_not_available",
        UNBUILT_FEATURES[key],
        {"feature": key},
    )
