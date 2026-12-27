"""GitHub Pages 版資料快照（由 GitHub Actions 排程執行）。

本模組把既有公開來源抓成靜態 JSON，供 GitHub Pages 版前端讀取：

    python -m app.snapshot --out ../site/data

輸出（形狀與 /api/… 一致，前端正規化層不用改）：

    meta.json                 市場狀態、各來源狀態、資料時間、更新頻率、策略目錄、自選清單
    symbol/<symbol>.json      單一標的：報價、K 線、指標、策略訊號、圖表疊加、回測、教學步驟
    screener.json             機會雷達：跨市場多因子評分排名（快照版不含基本面）
    news-tw.json / news-us.json / news-sources.json
    sec-filings.json           美股 SEC EDGAR 最新重要申報（免金鑰官方 API）
    sentiment.json
    events.json

規則：

* 只抓既有公開端點（mis.twse.com.tw、www.twse.com.tw、Binance／Kraken／Coinbase／CoinGecko、yfinance、RSS、Stocktwits、GDELT）。
* 每個來源各自 try/except；抓不到就在 meta.json 記下 status 與原因，
  **不以假資料頂替**，該項目在介面上顯示「尚未提供」與原因。
* 不含任何本機路徑；輸出目錄由命令列參數指定。
* 教學步驟的最後一步仍由實際 K 線算出，與本機版共用同一套成交邏輯。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import time
from pathlib import Path
from typing import Any

from . import backtest as backtest_mod
from . import engine, indicators, news_intel, overlays, screener, tech
from . import tutorial as tutorial_mod
from .config import SEC_FILINGS_REFRESH_MINUTES, load_symbols
from .knowledge import teaching_fields
from .net import make_client
from .providers import binance, crypto, crypto_news, gdelt
from .providers import news as news_provider
from .providers import sec_edgar as sec_edgar_provider
from .providers import sentiment as sentiment_provider
from .providers import tw_catalog
from .providers import twse as twse_provider
from .providers import us as us_provider
from .strategies import DISCLAIMER, STRATEGIES, catalog

# Actions 排程頻率（分鐘）；介面上會一併顯示，避免被誤認為逐筆即時。
UPDATE_INTERVAL_MINUTES = 15

# 自動續跑（workflow_run 自我鏈式觸發）的鏈長上限：
# 避免無限迴圈與過度消耗 Actions 分鐘；到達上限後排程會停下，需要重新啟動。
MAX_CHAIN = 720

MARKET_LABEL = {"twse": "台股（上市・上櫃・ETF）", "us": "美股（非即時）", "crypto": "加密貨幣"}

TW_META_KEYS = (
    "exchange",
    "exchange_label",
    "category",
    "category_label",
    "industry_code",
    "industry",
    "etf_type",
)


def _tw_meta(item: dict) -> dict:
    code = item.get("code")
    catalog_row = tw_catalog.get(code) if code else None
    source = catalog_row or item
    return {key: source.get(key) for key in TW_META_KEYS if source.get(key) is not None}


def _write(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )


def _ok(detail: str = "") -> dict:
    return {"status": "available", "detail": detail}


def _fail(reason: str) -> dict:
    return {"status": "unavailable", "detail": reason}


def _market(market: str, status: dict, note: str) -> dict:
    return {
        "label": MARKET_LABEL[market],
        "status": "available" if status.get("status") == "available" else "unavailable",
        "delayed": market == "us",
        "note": note,
        "source_status": status,
    }


async def _fetch_twse(client, cfg: dict, limit: int, months: int) -> tuple[list[dict], dict]:
    """台股：一次抓多檔即時報價，再逐檔抓日線。"""
    items = cfg.get("twse", [])[:limit]
    status = _ok("")
    quotes: list[dict] = []
    try:
        quotes = await twse_provider.fetch_realtime(client, items)
        status = _ok(f"{len(quotes)} 檔即時報價")
    except Exception as exc:  # noqa: BLE001
        status = _fail(f"{type(exc).__name__}: {exc}")
    bars_by_symbol: dict[str, list[dict]] = {}
    for item in items:
        code = item.get("code")
        if not code:
            continue
        try:
            bars, _source = await twse_provider.fetch_daily_for_meta(
                client, code, item.get("market", "tse"), months=months
            )
        except Exception:  # noqa: BLE001
            bars = []
        if bars:
            bars_by_symbol[code] = bars
    if not bars_by_symbol:
        status = _fail(status.get("detail", "") + "；日線抓不到")
    return [{"symbol": code, "bars": bars} for code, bars in bars_by_symbol.items()], status


async def _fetch_us(cfg: dict, limit: int, months: int) -> tuple[list[dict], dict]:
    items = cfg.get("us", [])[:limit]
    out: list[dict] = []
    errors: list[str] = []
    for item in items:
        code = item.get("code")
        if not code:
            continue
        try:
            bars, source = await us_provider.fetch_daily(code, months=months)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{code}: {type(exc).__name__}")
            continue
        if bars:
            out.append({"symbol": code, "bars": bars, "source": source})
    if not out:
        return [], _fail("；".join(errors) or "yfinance 沒有回傳資料")
    return out, _ok(f"{len(out)} 檔日線（每日收盤，非即時）")


async def _fetch_crypto(client, cfg: dict, limit: int) -> tuple[list[dict], dict]:
    items = cfg.get("crypto", [])[:limit]
    out: list[dict] = []
    errors: list[str] = []
    for item in items:
        symbol = item.get("symbol")
        if not symbol:
            continue
        bars, source, failures = await crypto.fetch_klines(client, symbol, "1d", 300)
        if not bars:
            errors.append(f"{symbol}: " + ("；".join(failures) or "沒有資料"))
            continue
        out.append({"symbol": symbol, "bars": bars, "source": source})
    if not out:
        return [], _fail("；".join(errors) or "加密來源都沒有回傳資料")
    return out, _ok(f"{out[0].get('source', '加密來源')}：{len(out)} 檔日線")


def _tutorial_payload(
    strategy,
    df,
    signal: dict,
    overlay_payload: dict,
    symbol: str,
    market: str,
    interval: str,
) -> dict:
    """單一策略的教學步驟（與 query.get_strategy_tutorial 同一套組裝）。"""
    positions = overlay_payload.get("positions") or []
    position = next((row for row in positions if row.get("strategy") == strategy.id), None)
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
    steps = tutorial_mod.build_steps(
        strategy=strategy,
        knowledge=teaching_fields(strategy.id),
        signal=signal,
        position=position,
        markers=markers,
        events=events,
        symbol=symbol,
        market=market,
        interval=interval,
    )
    return {
        "symbol": symbol,
        "market": market,
        "interval": interval,
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "difficulty": teaching_fields(strategy.id).get("difficulty"),
        "risk_level": teaching_fields(strategy.id).get("risk_level"),
        "steps": steps,
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "computed_at": int(time.time() * 1000),
        "disclaimer": DISCLAIMER,
    }


def _symbol_payload(
    symbol: str,
    market: str,
    bars: list[dict],
    quote: dict | None,
    quote_source: str | None = None,
) -> dict:
    """單一標的的完整快照：K 線、指標、訊號、疊加、回測、教學。"""
    df = tech.frame(bars)
    payload: dict[str, Any] = {
        "symbol": symbol,
        "market": market,
        "interval": "1d",
        "bars": bars,
        "indicators": indicators.compute(bars),
        "quote": quote,
        "computed_at": int(time.time() * 1000),
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "disclaimer": DISCLAIMER,
    }
    if quote is not None:
        payload["quote"] = quote
    if quote_source:
        payload["quote_source"] = quote_source

    signals = [engine.evaluate(strategy, df) for strategy in STRATEGIES]
    payload["signals"] = {
        "symbol": symbol,
        "market": market,
        "interval": "1d",
        "signals": signals,
        "computed_at": int(time.time() * 1000),
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "disclaimer": DISCLAIMER,
    }

    overlay_payload = overlays.build(symbol, market, "1d", df, list(STRATEGIES))
    overlay_payload["enabled_strategies"] = [s.id for s in STRATEGIES]
    payload["overlays"] = overlay_payload

    backtests: dict[str, Any] = {}
    tutorials: dict[str, Any] = {}
    for strategy in STRATEGIES:
        try:
            result = backtest_mod.run(strategy, df, "1d")
            result["symbol"] = symbol
            result["market"] = market
            result["interval"] = "1d"
            backtests[strategy.id] = result
        except Exception:  # noqa: BLE001
            backtests[strategy.id] = None
        signal = next((s for s in signals if s.get("strategy") == strategy.id), None)
        try:
            tutorials[strategy.id] = _tutorial_payload(
                strategy, df, signal or {}, overlay_payload, symbol, market, "1d"
            )
        except Exception:  # noqa: BLE001
            tutorials[strategy.id] = None
    payload["backtests"] = backtests
    payload["tutorials"] = tutorials
    return payload


async def run(args: argparse.Namespace) -> int:
    out_dir = Path(args.out)
    cfg = load_symbols()
    started = int(time.time() * 1000)
    sources: dict[str, dict] = {}

    async with make_client(timeout=25.0) as client:
        # 台股
        twse_rows, twse_status = await _fetch_twse(client, cfg, args.twse, args.months)
        sources["twse_realtime"] = twse_status
        sources["twse_daily"] = twse_status

        # 加密
        crypto_rows, crypto_status = await _fetch_crypto(client, cfg, args.crypto)
        sources["binance"] = crypto_status

        # 加密即時報價（24hr）
        crypto_quotes: list[dict] = []
        try:
            crypto_quotes, quote_source, quote_errors = await crypto.fetch_quotes(
                client, [row["symbol"] for row in crypto_rows]
            )
            if crypto_quotes:
                sources["binance_quote"] = _ok(
                    f"{quote_source}：{len(crypto_quotes)} 檔 24hr 報價"
                )
            else:
                sources["binance_quote"] = _fail(
                    "；".join(quote_errors) or "加密來源都沒有回傳報價"
                )
        except Exception as exc:  # noqa: BLE001
            sources["binance_quote"] = _fail(f"{type(exc).__name__}: {exc}")

        # 台股即時報價
        twse_quotes: list[dict] = []
        try:
            twse_quotes = await twse_provider.fetch_realtime(client, cfg.get("twse", [])[: args.twse])
        except Exception:  # noqa: BLE001
            twse_quotes = []

        # 美股
        us_rows, us_status = await _fetch_us(cfg, args.us, args.months)
        sources["yfinance"] = us_status

        # 新聞（每個來源各自 try/except，provider 內部已處理單一來源失敗）
        news_rows: list[dict] = []
        news_statuses: list[dict] = []
        try:
            news_rows, news_statuses = await news_provider.fetch_all(with_status=True)
            ok_feeds = sum(1 for item in news_statuses if item.get("ok"))
            sources["news_rss"] = _ok(
                f"{len(news_rows)} 則（{ok_feeds}/{len(news_statuses)} 個來源正常）"
            )
        except Exception as exc:  # noqa: BLE001
            sources["news_rss"] = _fail(f"{type(exc).__name__}: {exc}")

        # 美股 SEC EDGAR 申報（免金鑰官方公開 API；只收重要表單與中繼資料）
        sec_rows: list[dict] = []
        try:
            us_symbols = [row["code"] for row in cfg.get("us", [])[: args.us] if row.get("code")]
            sec_payload = await sec_edgar_provider.fetch_filings(client, us_symbols)
            sec_rows = sec_payload.get("rows") or []
            if sec_rows:
                sources["sec_edgar"] = _ok(
                    f"{len(sec_rows)} 筆申報（{sec_payload.get('matched', 0)}/"
                    f"{sec_payload.get('symbols', 0)} 檔）"
                )
            else:
                sources["sec_edgar"] = _fail(
                    "；".join(sec_payload.get("errors") or [])[:300] or "沒有申報資料"
                )
        except Exception as exc:  # noqa: BLE001
            sources["sec_edgar"] = _fail(f"{type(exc).__name__}: {exc}")

        # 社群情緒（Stocktwits，美股）
        sentiment_rows: list[dict] = []
        try:
            sentiment_rows = await sentiment_provider.fetch_all(
                [row["code"] for row in cfg.get("us", [])[: args.us]]
            )
            sources["stocktwits"] = _ok(f"{len(sentiment_rows)} 則")
        except Exception as exc:  # noqa: BLE001
            sources["stocktwits"] = _fail(f"{type(exc).__name__}: {exc}")

        # 全球事件：GDELT 原始資料流一次拿齊分類（doc API 節流到連 CI 都打不動），
        # 加密貨幣 GDELT 完全沒有，補兩家加密媒體 RSS。
        event_rows: list[dict] = []
        try:
            buckets = await gdelt.fetch_events_raw()
            event_rows = [row for rows in buckets.values() for row in rows]
            try:
                event_rows += await crypto_news.fetch_crypto_events()
            except Exception:  # noqa: BLE001
                pass
            sources["gdelt"] = _ok(f"{len(event_rows)} 則")
        except Exception as exc:  # noqa: BLE001
            sources["gdelt"] = _fail(f"{type(exc).__name__}: {exc}")

    # 組出各市場報價對照
    quote_by_symbol: dict[str, dict] = {}
    for row in list(twse_quotes) + list(crypto_quotes):
        if not row.get("symbol"):
            continue
        quote = dict(row)
        quote.setdefault("delayed", False)
        if row.get("market") == "twse" and quote.get("price") is None:
            continue
        quote_by_symbol[row["symbol"]] = quote
    tw_items_by_code = {
        item.get("code"): item for item in cfg.get("twse", [])[: args.twse] if item.get("code")
    }
    for row in twse_rows:
        code = row["symbol"]
        if code in quote_by_symbol or not row.get("bars"):
            continue
        item = tw_items_by_code.get(code) or {}
        quote_by_symbol[code] = twse_provider.quote_from_bars(
            code,
            item.get("name") or code,
            row["bars"],
            "twse.STOCK_DAY" if item.get("market", "tse") == "tse" else "yfinance.TWO",
        )
    for row in us_rows:
        try:
            quote = us_provider.quote_from_bars(
                row["symbol"], row["symbol"], row["bars"], row.get("source") or "yfinance"
            )
        except Exception:  # noqa: BLE001
            continue
        quote["delayed"] = True
        quote_by_symbol[row["symbol"]] = quote

    # 逐檔快照
    symbol_files: list[str] = []
    for row in twse_rows:
        payload = _symbol_payload(
            row["symbol"], "twse", row["bars"], quote_by_symbol.get(row["symbol"])
        )
        _write(out_dir / "symbol" / f"{row['symbol']}.json", payload)
        symbol_files.append(row["symbol"])
    for row in us_rows:
        payload = _symbol_payload(
            row["symbol"], "us", row["bars"], quote_by_symbol.get(row["symbol"])
        )
        _write(out_dir / "symbol" / f"{row['symbol']}.json", payload)
        symbol_files.append(row["symbol"])
    for row in crypto_rows:
        payload = _symbol_payload(
            row["symbol"], "crypto", row["bars"], quote_by_symbol.get(row["symbol"])
        )
        _write(out_dir / "symbol" / f"{row['symbol']}.json", payload)
        symbol_files.append(row["symbol"])

    # 機會雷達（與 live API 同一套評分；快照未含基本面，該因子自動不計入）
    screener_names = {
        row["symbol"]: row["name"]
        for rows in screener.symbol_catalog().values()
        for row in rows
    }
    screener_items: list[dict] = []
    screener_warnings = ["靜態快照未含基本面資料，基本面因子不計入並已重新歸一化。"]
    for market, rows in (("twse", twse_rows), ("us", us_rows), ("crypto", crypto_rows)):
        skipped = 0
        for row in rows:
            item = screener.evaluate_symbol(
                row["symbol"],
                screener_names.get(row["symbol"], row["symbol"]),
                market,
                row["bars"],
                quote=quote_by_symbol.get(row["symbol"]),
                fundamentals=None,
            )
            if item is None:
                skipped += 1
                continue
            screener_items.append(item)
        if skipped:
            screener_warnings.append(f"{screener.MARKET_LABELS.get(market, market)}：{skipped} 檔日線不足未納入。")
    screener_payload = screener.build_payload(
        screener_items,
        universe="all",
        generated_at=int(time.time() * 1000),
        source="snapshot",
        warnings=screener_warnings,
        limit=200,
    )
    _write(out_dir / "screener.json", screener_payload)

    # 新聞來源健康（與 /api/news/sources 同形狀）
    feed_keys = (
        "market", "source", "url", "ok", "items", "latency_ms", "http_status",
        "error", "not_modified", "checked_at", "last_success_at",
    )
    feeds_out = [{key: item.get(key) for key in feed_keys} for item in news_statuses]
    ok_feeds = sum(1 for item in feeds_out if item.get("ok"))
    checked_times = [item["checked_at"] for item in feeds_out if item.get("checked_at")]
    _write(
        out_dir / "news-sources.json",
        {
            "updated_at": max(checked_times) if checked_times else None,
            "summary": {
                "total": len(feeds_out),
                "ok": ok_feeds,
                "failed": len(feeds_out) - ok_feeds,
                "not_modified": sum(1 for item in feeds_out if item.get("not_modified")),
            },
            "feeds": feeds_out,
        },
    )

    # 新聞（分市場；後端先合併跨來源近似重複並標記個股）
    for market in ("tw", "us"):
        rows = [row for row in news_rows if (row.get("market") or "").lower() == market]
        annotated = news_intel.annotate_news(rows, market=market)
        shown = annotated["items"][:200]
        _write(
            out_dir / f"news-{market}.json",
            {
                "market": market,
                "count": len(shown),
                "raw_count": len(rows),
                "duplicates_merged": annotated["duplicates_merged"],
                "sources": sorted({row.get("source", "") for row in rows if row.get("source")}),
                "items": shown,
                "generated_at": int(time.time() * 1000),
            },
        )

    # 美股 SEC 申報（與 /api/sec-filings 同形狀）
    sec_sorted = sorted(
        sec_rows,
        key=lambda row: (str(row.get("filing_date") or ""), str(row.get("symbol") or "")),
        reverse=True,
    )[:200]
    symbol_counts: dict[str, dict] = {}
    form_counts: dict[str, int] = {}
    for row in sec_rows:
        symbol = str(row.get("symbol") or "")
        if symbol:
            entry = symbol_counts.setdefault(
                symbol, {"symbol": symbol, "company": row.get("company"), "count": 0, "latest_date": ""}
            )
            entry["count"] += 1
            entry["latest_date"] = max(entry["latest_date"], str(row.get("filing_date") or ""))
        form = str(row.get("form") or "")
        if form:
            form_counts[form] = form_counts.get(form, 0) + 1
    _write(
        out_dir / "sec-filings.json",
        {
            "count": len(sec_sorted),
            "total": len(sec_rows),
            "updated_at": int(time.time() * 1000),
            "symbol": None,
            "form": None,
            "symbols": sorted(symbol_counts.values(), key=lambda item: (-item["count"], item["symbol"])),
            "forms": [
                {"form": name, "count": count}
                for name, count in sorted(form_counts.items(), key=lambda item: (-item[1], item[0]))
            ],
            "items": sec_sorted,
            "note": (
                "只收錄重要表單（10-K／10-Q／8-K／20-F／6-K／40-F／S-1／DEF 14A／13F-HR 等），"
                "不含 4／144 日常 Insider 申報；只存中繼資料與官方連結，不下載申報全文。"
            ),
            "sources": [
                {
                    "id": "sec_edgar",
                    "label": "美國 SEC EDGAR submissions API（免金鑰，需可辨識 User-Agent）",
                    "key_required": False,
                }
            ],
        },
    )

    # 社群情緒
    sentiment_items = []
    for row in sentiment_rows:
        item = dict(row)
        item.setdefault("url", f"https://stocktwits.com/{str(row.get('symbol', '')).upper()}")
        sentiment_items.append(item)
    counts = {"bullish": 0, "bearish": 0, "neutral": 0}
    for row in sentiment_items:
        kind = row.get("sentiment")
        if kind in counts:
            counts[kind] += 1
    _write(
        out_dir / "sentiment.json",
        {
            "market": "us",
            "source": "stocktwits",
            "counts": counts,
            "items": sentiment_items[:120],
            "generated_at": int(time.time() * 1000),
        },
    )

    # 全球事件
    grouped: dict[str, dict] = {}
    for row in event_rows:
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
    _write(
        out_dir / "events.json",
        {
            "query": "economy",
            "count": len(event_rows),
            "countries": len(grouped),
            "updated_at": int(time.time() * 1000),
            "items": sorted(grouped.values(), key=lambda x: (-x["count"], x["country"])),
            "articles": event_rows,
        },
    )

    # 自選清單（以快照實際有的標的為準）
    def _watchlist(market: str, rows: list[dict]) -> list[dict]:
        out = []
        for item in rows:
            code = item.get("code") if market != "crypto" else item.get("symbol")
            quote = quote_by_symbol.get(code) or {}
            row = {
                "symbol": code,
                "code": code,
                "name": item.get("name") or code,
                "market": market,
                "price": quote.get("price"),
                "change_pct": quote.get("change_pct"),
                "source": quote.get("source"),
                "delayed": bool(quote.get("delayed", market == "us")),
                "as_of": quote.get("as_of"),
                "cached": quote.get("price") is not None,
            }
            if market == "twse":
                row.update(_tw_meta(item))
            out.append(row)
        return out

    watchlist = {
        "twse": _watchlist("twse", cfg.get("twse", [])[: args.twse]),
        "us": _watchlist("us", cfg.get("us", [])[: args.us]),
        "crypto": _watchlist("crypto", cfg.get("crypto", [])[: args.crypto]),
    }

    # 排程觸發方式：GitHub Actions 以 workflow_run 自我鏈式觸發下一次更新。
    # 觸發時把鏈編號與觸發時間一起帶進來，寫在 meta.json 讓下一次排程讀得到。
    dispatched_at = args.dispatched_at or 0
    scheduler = {
        "mode": "auto-chain" if args.chain > 0 else "manual",
        "chain": args.chain,
        "max_chain": MAX_CHAIN,
        "interval_minutes": args.interval_minutes,
        "dispatched_at": dispatched_at or None,
        "next_due_at": (
            dispatched_at + args.interval_minutes * 60_000 if dispatched_at else None
        ),
        "note": (
            "排程由 GitHub Actions 的 workflow_run 自我鏈式觸發；"
            "間隔與鏈長上限都記在這裡，到上限會自動停下。"
        ),
    }

    meta = {
        "generated_at": int(time.time() * 1000),
        "started_at": started,
        "duration_ms": int(time.time() * 1000) - started,
        "mode": "scheduled-snapshot",
        "update_interval_minutes": args.interval_minutes,
        "scheduler": scheduler,
        "note": (
            "本頁資料由 GitHub Actions 排程抓取後產生靜態 JSON，"
            "不是逐筆即時；顯示的資料時間即該次抓取時間。"
        ),
        "disclaimer": DISCLAIMER,
        "markets": {
            "twse": _market("twse", sources.get("twse_realtime", _fail("")), "上市・上櫃・ETF：盤中 3–5 秒延遲；上櫃日線由 yfinance .TWO 提供；快照為排程抓取時的值。"),
            "us": _market("us", sources.get("yfinance", _fail("")), "每日收盤資料，非即時；每筆報價附資料時間。"),
            "crypto": _market(
                "crypto",
                sources.get("binance", _fail("")),
                "Binance 公開市場資料端點（data-api.binance.vision，備援 api.binance.com）；"
                "快照為排程抓取時的值。",
            ),
        },
        "sources": sources,
        "counts": {
            "quotes": len(quote_by_symbol),
            "quotes_by_market": {
                "twse": len([s for s in symbol_files if s in {r["symbol"] for r in twse_rows}]),
                "us": len([s for s in symbol_files if s in {r["symbol"] for r in us_rows}]),
                "crypto": len([s for s in symbol_files if s in {r["symbol"] for r in crypto_rows}]),
            },
            "news": len(news_rows),
            "news_by_market": {
                "tw": len([r for r in news_rows if (r.get("market") or "").lower() == "tw"]),
                "us": len([r for r in news_rows if (r.get("market") or "").lower() == "us"]),
            },
            "sentiment": len(sentiment_items),
            "events": len(event_rows),
            "symbols": len(symbol_files),
            "screener": len(screener_items),
            "sec_filings": len(sec_rows),
        },
        "symbols": {
            "twse": [
                {
                    "code": item.get("code"),
                    "symbol": item.get("code"),
                    "name": item.get("name"),
                    "market": "twse",
                    **_tw_meta(item),
                }
                for item in cfg.get("twse", [])[: args.twse]
                if item.get("code") in {r["symbol"] for r in twse_rows}
            ],
            "us": [
                {"code": item.get("code"), "name": item.get("name"), "market": "us"}
                for item in cfg.get("us", [])[: args.us]
                if item.get("code") in {r["symbol"] for r in us_rows}
            ],
            "crypto": [
                {"symbol": item.get("symbol"), "name": item.get("name"), "market": "crypto"}
                for item in cfg.get("crypto", [])[: args.crypto]
                if item.get("symbol") in {r["symbol"] for r in crypto_rows}
            ],
        },
        "intervals": {"twse": ["1d"], "us": ["1d"], "crypto": ["1d"]},
        "watchlist": watchlist,
        "strategies": catalog(),
        "strategy_count": len(STRATEGIES),
        "news": {
            "refresh_minutes": UPDATE_INTERVAL_MINUTES,
            "feed_count": len(news_provider.FEEDS),
            "feeds": [
                {"market": feed["market"], "source": feed["source"], "url": feed["url"]}
                for feed in news_provider.FEEDS
            ],
            "stores": ["title", "summary", "source", "published_at", "link"],
            "note": "只存標題、摘要、來源、發布時間與原文連結，不存全文。",
        },
        "sec_filings": {
            "provider": "SEC EDGAR submissions API",
            "refresh_minutes": SEC_FILINGS_REFRESH_MINUTES,
            "forms": "10-K／10-Q／8-K／20-F／6-K／40-F／S-1／DEF 14A／13F-HR 等",
            "note": "免金鑰官方公開 API；只存申報中繼資料與官方連結，不下載全文。",
        },
        "sentiment": {
            "provider": "stocktwits",
            "refresh_minutes": UPDATE_INTERVAL_MINUTES,
            "market": "us",
            "note": "Stocktwits API v2（免 key）。",
        },
        "events": {
            "provider": "GDELT DOC 2.0 API",
            "query": "economy",
            "refresh_minutes": UPDATE_INTERVAL_MINUTES,
            "note": "事件座標為 Natural Earth 國家中心點。",
        },
    }
    _write(out_dir / "meta.json", meta)

    print(f"[snapshot] 輸出於 {out_dir}")
    print(f"[snapshot] 標的 {len(symbol_files)} 檔、新聞 {len(news_rows)} 則、"
          f"情緒 {len(sentiment_items)} 則、事件 {len(event_rows)} 則、SEC 申報 {len(sec_rows)} 筆")
    for name, status in sources.items():
        print(f"[snapshot]   {name}: {status.get('status')} {status.get('detail')}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="產生 GitHub Pages 版靜態資料快照")
    parser.add_argument("--out", required=True, help="輸出目錄")
    parser.add_argument("--twse", type=int, default=10, help="台股標的數")
    parser.add_argument("--us", type=int, default=4, help="美股標的數")
    parser.add_argument("--crypto", type=int, default=4, help="加密標的數")
    parser.add_argument("--months", type=int, default=6, help="日線回溯月數")
    parser.add_argument("--chain", type=int, default=0, help="自動續跑鏈編號（0＝手動／push 觸發）")
    parser.add_argument("--dispatched-at", type=int, default=0, help="本次觸發時間（epoch 毫秒）")
    parser.add_argument(
        "--interval-minutes",
        type=int,
        default=UPDATE_INTERVAL_MINUTES,
        help="排程間隔（分鐘）",
    )
    args = parser.parse_args()
    return asyncio.run(run(args))


if __name__ == "__main__":
    raise SystemExit(main())
