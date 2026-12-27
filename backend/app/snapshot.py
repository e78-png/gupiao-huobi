"""GitHub Pages 版資料快照（由 GitHub Actions 排程執行）。

本模組把既有公開來源抓成靜態 JSON，供 GitHub Pages 版前端讀取：

    python -m app.snapshot --out ../site/data

輸出（形狀與 /api/… 一致，前端正規化層不用改）：

    meta.json                 市場狀態、各來源狀態、資料時間、更新頻率、策略目錄、自選清單
    catalog.json              完整市場目錄（台股／美股／加密貨幣／黃金），供靜態版即時搜尋
    overview.json             市場總覽：台股／美股／黃金／加密貨幣（含大盤風向球與近 30 日走勢）
    symbol/<symbol>.json      單一標的：報價、K 線、指標、策略訊號、圖表疊加、回測、教學步驟
    screener.json             機會雷達：跨市場多因子評分排名（快照版不含基本面）
    news-tw.json / news-us.json / news-sources.json
    sec-filings.json           美股 SEC EDGAR 最新重要申報（免金鑰官方 API）
    sentiment.json
    events.json               全球事件（保留分類鍵與分類標籤，靜態版可切換分類）
    world-news.json           世界新聞便條紙（保留原文，靜態版不做即時翻譯）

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
from .providers import asset_catalog
from .providers import binance, crypto, crypto_news, gdelt, gold as gold_provider, indices, worldnews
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

MARKET_LABEL = {
    "twse": "台股（上市・上櫃・ETF）",
    "us": "美股（非即時）",
    "crypto": "加密貨幣",
    "gold": "黃金（現貨代理／期貨／ETF）",
}

EVENT_LABELS = {
    "economy": "總經與央行",
    "geopolitics": "地緣衝突",
    "politics": "政治與抗爭",
    "tech": "科技與AI",
    "markets": "市場與企業",
    "crypto": "加密貨幣",
    "taiwan": "台股與兩岸",
}

OVERVIEW_MARKETS = (
    {"key": "twse", "label": "台股", "sub": "上市・上櫃・ETF 即時報價"},
    {"key": "us", "label": "美股", "sub": "每日收盤・非即時"},
    {"key": "gold", "label": "黃金", "sub": "Binance 代理／期貨・ETF 收盤"},
    {"key": "crypto", "label": "加密貨幣", "sub": "Binance 即時報價"},
)

OVERVIEW_BENCHMARKS = {
    "twse": ("TWII",),
    "us": ("SPX", "IXIC", "DJI", "SOX", "VIX"),
    "gold": ("PAXGUSDT", "GCF"),
    "crypto": ("BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT"),
}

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


def _limit(rows: list[dict], limit: int) -> list[dict]:
    """limit <= 0 代表不截斷，抓 config 內全部標的。"""
    if not limit or limit <= 0:
        return rows
    return rows[:limit]


async def _fetch_twse(client, cfg: dict, limit: int, months: int) -> tuple[list[dict], dict]:
    """台股：逐檔抓日線（provider 內部有節流；以併發佇列縮短等待）。"""
    items = _limit(cfg.get("twse", []), limit)
    sem = asyncio.Semaphore(6)

    async def one(item: dict) -> tuple[str, list[dict]] | None:
        code = item.get("code")
        if not code:
            return None
        async with sem:
            try:
                bars, _source = await twse_provider.fetch_daily_for_meta(
                    client, code, item.get("market", "tse"), months=months
                )
            except Exception:  # noqa: BLE001
                bars = []
        return (code, bars) if bars else None

    results = await asyncio.gather(*(one(item) for item in items))
    rows = [{"symbol": code, "bars": bars} for res in results if res for code, bars in [res]]
    if not rows:
        return [], _fail("台股日線都抓不到")
    return rows, _ok(f"{len(rows)}/{len(items)} 檔日線")


async def _fetch_us(cfg: dict, limit: int, months: int) -> tuple[list[dict], dict]:
    items = _limit(cfg.get("us", []), limit)
    codes = [str(item.get("code") or "").strip().upper() for item in items if item.get("code")]
    fetched, errors = await us_provider.fetch_many(codes, months=months)
    out = [
        {"symbol": code, "bars": fetched[code][0], "source": fetched[code][1]}
        for code in codes
        if code in fetched and fetched[code][0]
    ]
    if not out:
        return [], _fail("；".join(errors[:5]) or "yfinance 沒有回傳資料")
    detail = f"yfinance：{len(out)} 檔日線（每日收盤，非即時）"
    if errors:
        detail += f"；{len(errors)} 檔失敗"
    return out, _ok(detail)


async def _fetch_crypto(client, cfg: dict, limit: int) -> tuple[list[dict], dict]:
    items = _limit(cfg.get("crypto", []), limit)
    sem = asyncio.Semaphore(5)
    errors: list[str] = []

    async def one(item: dict) -> dict | None:
        symbol = item.get("symbol")
        if not symbol:
            return None
        async with sem:
            bars, source, failures = await crypto.fetch_klines(client, symbol, "1d", 300)
        if not bars:
            errors.append(f"{symbol}: " + ("；".join(failures) or "沒有資料"))
            return None
        return {"symbol": symbol, "bars": bars, "source": source}

    results = await asyncio.gather(*(one(item) for item in items))
    out = [row for row in results if row]
    if not out:
        return [], _fail("；".join(errors) or "加密來源都沒有回傳資料")
    return out, _ok(f"{out[0].get('source', '加密來源')}：{len(out)} 檔日線")


async def _fetch_gold(client, cfg: dict, limit: int, months: int) -> tuple[list[dict], dict, list[dict]]:
    """黃金：Binance 代幣化現貨代理＋yfinance 期貨與黃金 ETF 日線。"""
    items = _limit(cfg.get("gold", []), limit)
    rows: list[dict] = []
    quotes: list[dict] = []
    errors: list[str] = []
    for item in items:
        symbol = item.get("symbol")
        if not symbol:
            continue
        kind = gold_provider.item_kind(item)
        try:
            if kind == "proxy":
                bars, source = await gold_provider.fetch_proxy_daily(client, symbol, 400)
            else:
                bars, source = await gold_provider.fetch_yahoo_daily(
                    gold_provider.yahoo_symbol(item), months
                )
            if not bars:
                continue
            rows.append({"symbol": symbol, "bars": bars, "source": source})
            try:
                if kind == "proxy":
                    quote = await gold_provider.fetch_proxy_quote(
                        client, symbol, item.get("name")
                    )
                else:
                    quote = gold_provider.quote_from_asset_bars(
                        symbol,
                        item.get("name") or symbol,
                        bars,
                        source,
                        kind,
                    )
                quotes.append(quote)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{symbol} 報價: {type(exc).__name__}")
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{symbol}: {type(exc).__name__}: {exc}")
    if not rows:
        return [], _fail("；".join(errors) or "黃金來源沒有回傳資料"), []
    detail = f"{len(rows)} 檔日線" + ("；" + "；".join(errors) if errors else "")
    return rows, _ok(detail), quotes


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


def _snapshot_strategy_signal(strategy, market: str, df) -> dict:
    """靜態快照的策略訊號：不適用或需要資料庫的策略明確標 not_available。"""
    if strategy.markets and market not in strategy.markets:
        return {
            "strategy": strategy.id,
            "name": strategy.name_zh,
            "category": strategy.category,
            "source": strategy.source,
            "computed_at": int(time.time() * 1000),
            "bars_used": int(len(df)),
            "data_from": int(df["ts"].iloc[0]) if len(df) else None,
            "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
            "data_ts": int(df["ts"].iloc[-1]) if len(df) else None,
            "ts": None,
            "events": [],
            "values": {},
            "status": "not_available",
            "direction": "flat",
            "reason": (
                f"策略 {strategy.name_zh} 不適用於 {MARKET_LABEL.get(market, market)} 市場"
                f"（適用：{', '.join(strategy.markets)}）。"
            ),
            "disclaimer": DISCLAIMER,
        }
    if strategy.scope == "portfolio":
        return {
            "strategy": strategy.id,
            "name": strategy.name_zh,
            "category": strategy.category,
            "source": strategy.source,
            "computed_at": int(time.time() * 1000),
            "bars_used": 0,
            "data_from": None,
            "data_to": None,
            "data_ts": None,
            "ts": None,
            "events": [],
            "values": {},
            "status": "not_available",
            "direction": "flat",
            "reason": "組合層級策略需跨市場日線模擬；靜態快照不含組合計算，請看「跨市場配置」面板說明。",
            "disclaimer": DISCLAIMER,
        }
    if strategy.id == "value_dividend" or strategy.needs:
        return {
            "strategy": strategy.id,
            "name": strategy.name_zh,
            "category": strategy.category,
            "source": strategy.source,
            "computed_at": int(time.time() * 1000),
            "bars_used": int(len(df)),
            "data_from": int(df["ts"].iloc[0]) if len(df) else None,
            "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
            "data_ts": int(df["ts"].iloc[-1]) if len(df) else None,
            "ts": None,
            "events": [],
            "values": {},
            "status": "not_available",
            "direction": "flat",
            "reason": "靜態快照不含基本面快照（本益比／股息殖利率）；請在本機後端版查看此策略訊號。",
            "disclaimer": DISCLAIMER,
        }
    return engine.evaluate(strategy, df)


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
    if quote_source:
        payload["quote_source"] = quote_source

    signals = [_snapshot_strategy_signal(strategy, market, df) for strategy in STRATEGIES]
    payload["signals"] = {
        "symbol": symbol,
        "market": market,
        "interval": "1d",
        "signals": signals,
        "computed_at": int(time.time() * 1000),
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "disclaimer": DISCLAIMER,
    }

    overlay_strategies = [
        s for s in STRATEGIES
        if s.scope == "single_symbol" and not s.needs and s.id != "value_dividend"
        and (not s.markets or market in s.markets)
    ]
    overlay_payload = overlays.build(symbol, market, "1d", df, overlay_strategies)
    overlay_payload["enabled_strategies"] = [s.id for s in overlay_strategies]
    payload["overlays"] = overlay_payload

    backtests: dict[str, Any] = {}
    tutorials: dict[str, Any] = {}
    for strategy in STRATEGIES:
        applicable = (
            strategy.scope == "single_symbol"
            and not strategy.needs
            and strategy.id != "value_dividend"
            and (not strategy.markets or market in strategy.markets)
        )
        if not applicable:
            backtests[strategy.id] = None
            tutorials[strategy.id] = None
            continue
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


def _overview_spark(bars: list[dict], price: float | None, ts: int | None) -> list[float]:
    bars = (bars or [])[-30:]
    closes = [float(b["close"]) for b in bars if b.get("close") is not None]
    if price is not None:
        price = float(price)
        if closes and abs(closes[-1] - price) <= 1e-9:
            pass
        elif not closes:
            closes.append(price)
        else:
            last_ts = int(bars[-1]["ts"]) if bars and bars[-1].get("ts") else None
            if last_ts is not None and ts is not None and int(ts) > last_ts:
                closes.append(price)
            else:
                closes[-1] = price
    return [round(value, 6) for value in closes]


def _overview_item(symbol: str, name: str, bars: list[dict], quote: dict | None) -> dict:
    q = quote or {}
    price = q.get("price")
    try:
        price = float(price) if price is not None else None
    except (TypeError, ValueError):
        price = None
    ts = q.get("ts")
    ts_int = int(ts) if isinstance(ts, (int, float)) else None
    return {
        "symbol": symbol,
        "name": name or symbol,
        "price": price,
        "prev_close": q.get("prev_close"),
        "change": q.get("change"),
        "change_pct": q.get("change_pct"),
        "volume": q.get("volume"),
        "ts": ts,
        "as_of": q.get("as_of"),
        "source": q.get("source"),
        "delayed": bool(q.get("delayed")) if q else False,
        "spark": _overview_spark(bars, price, ts_int),
    }


def _overview_payload(
    cfg: dict,
    rows_by_market: dict[str, list[dict]],
    quote_by_symbol: dict[str, dict],
    index_quotes: dict[str, dict],
    index_candles: dict[str, list[dict]],
) -> dict:
    """與 /api/overview 同形狀的總覽（用快照抓到的 K 線與報價組出）。"""
    name_of: dict[str, str] = {}
    for market in ("twse", "us", "crypto", "gold"):
        for item in cfg.get(market, []):
            symbol = item.get("code") if market in ("twse", "us") else item.get("symbol")
            if symbol:
                name_of[str(symbol)] = item.get("name") or str(symbol)

    markets: list[dict] = []
    latest_ts = 0
    for meta in OVERVIEW_MARKETS:
        key = meta["key"]
        items: list[dict] = []
        by_symbol: dict[str, dict] = {}
        for row in rows_by_market.get(key, []):
            symbol = row["symbol"]
            item = _overview_item(
                symbol, name_of.get(symbol, symbol), row.get("bars") or [], quote_by_symbol.get(symbol)
            )
            items.append(item)
            by_symbol[symbol] = item
            if isinstance(item.get("ts"), (int, float)) and item["ts"]:
                latest_ts = max(latest_ts, int(item["ts"]))

        benchmarks: list[dict] = []
        for bench_id in OVERVIEW_BENCHMARKS.get(key, ()):
            if bench_id in by_symbol:
                src = by_symbol[bench_id]
                benchmarks.append({
                    "id": src["symbol"],
                    "name": src["name"],
                    "price": src["price"],
                    "change": src["change"],
                    "change_pct": src["change_pct"],
                    "as_of": src["as_of"],
                    "source": src["source"],
                    "delayed": src["delayed"],
                    "spark": src["spark"],
                })
                continue
            iq = index_quotes.get(bench_id)
            if iq:
                q = dict(iq)
                price = q.get("price")
                try:
                    price = float(price) if price is not None else None
                except (TypeError, ValueError):
                    price = None
                ts = q.get("ts")
                ts_int = int(ts) if isinstance(ts, (int, float)) else None
                benchmarks.append({
                    "id": q.get("symbol") or bench_id,
                    "name": q.get("name") or bench_id,
                    "price": price,
                    "change": q.get("change"),
                    "change_pct": q.get("change_pct"),
                    "as_of": q.get("as_of"),
                    "source": q.get("source"),
                    "delayed": bool(q.get("delayed")),
                    "spark": _overview_spark(index_candles.get(bench_id, []), price, ts_int),
                })
                if ts_int:
                    latest_ts = max(latest_ts, ts_int)

        pcts = [float(it["change_pct"]) for it in items if it.get("change_pct") is not None]
        ranked = sorted(
            (it for it in items if it.get("change_pct") is not None),
            key=lambda it: float(it["change_pct"]),
            reverse=True,
        )

        def brief(it: dict) -> dict:
            return {
                "symbol": it["symbol"],
                "name": it["name"],
                "price": it["price"],
                "change_pct": it["change_pct"],
            }

        priced = [it for it in items if it.get("price") is not None]
        markets.append({
            "key": key,
            "label": meta["label"],
            "sub": meta["sub"],
            "delayed": bool(priced) and all(bool(it.get("delayed")) for it in priced),
            "count": len(items),
            "covered": len(priced),
            "advancers": sum(1 for p in pcts if p > 0),
            "decliners": sum(1 for p in pcts if p < 0),
            "unchanged": sum(1 for p in pcts if p == 0),
            "avg_change_pct": round(sum(pcts) / len(pcts), 2) if pcts else None,
            "benchmarks": benchmarks,
            "leaders": [brief(it) for it in ranked[:3]],
            "laggards": [brief(it) for it in reversed(ranked[-3:])],
            "items": items,
        })
    return {
        "markets": markets,
        "updated_at": latest_ts or int(time.time() * 1000),
        "note": (
            "台股即時報價約延遲 5 秒；美股為 yfinance 每日收盤（非即時）；"
            "黃金為 Binance 代幣化現貨代理（PAXG／XAUT）與期貨（GC=F／MGC=F）、"
            "黃金 ETF 每日收盤；加密貨幣為 Binance 即時；"
            "指數方面加權指數為 MIS 即時、美股指數為每日收盤。"
        ),
        "sources": [
            "台股：mis.twse.com.tw（即時）、TWSE STOCK_DAY（日線）",
            "美股：yfinance（Yahoo Finance 每日收盤）",
            "黃金：Binance PAXGUSDT／XAUTUSDT（即時代理）、yfinance 期貨與黃金 ETF（GC=F／MGC=F／GLD／IAU／SGOL／GLDM 收盤）",
            "加密貨幣：Binance（WebSocket ＋ REST）",
            "指數：mis.twse.com.tw（加權指數即時）、yfinance（美股指數收盤）",
        ],
    }


async def run(args: argparse.Namespace) -> int:
    out_dir = Path(args.out)
    cfg = load_symbols()
    started = int(time.time() * 1000)
    sources: dict[str, dict] = {}

    index_quotes: dict[str, dict] = {}
    index_candles: dict[str, list[dict]] = {}
    world_rows: list[dict] = []
    world_items: list[dict] = []

    async with make_client(timeout=25.0) as client:
        twse_items = _limit(cfg.get("twse", []), args.twse)
        us_items = _limit(cfg.get("us", []), args.us)

        # 台股即時報價
        twse_quotes: list[dict] = []
        try:
            twse_quotes = await twse_provider.fetch_realtime(client, twse_items)
            sources["twse_realtime"] = _ok(f"{len(twse_quotes)} 檔即時報價")
        except Exception as exc:  # noqa: BLE001
            sources["twse_realtime"] = _fail(f"{type(exc).__name__}: {exc}")

        # 各市場日線並行抓（不同市場互不阻塞；台股 provider 內部有節流）
        (twse_result, us_result, crypto_result, gold_result) = await asyncio.gather(
            _fetch_twse(client, cfg, args.twse, args.months),
            _fetch_us(cfg, args.us, args.months),
            _fetch_crypto(client, cfg, args.crypto),
            _fetch_gold(client, cfg, args.gold, args.months),
        )
        twse_rows, twse_daily_status = twse_result
        us_rows, us_status = us_result
        crypto_rows, crypto_status = crypto_result
        gold_rows, gold_status, gold_quotes = gold_result
        sources["twse_daily"] = twse_daily_status
        sources["yfinance"] = us_status
        sources["binance"] = crypto_status
        sources["gold"] = gold_status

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

        # 大盤風向球指數（加權指數、美股指數）
        try:
            idx_payload = await indices.fetch_all(client, months=args.months)
            index_quotes = {
                (row.get("symbol") or "").upper(): row
                for row in (idx_payload.get("quotes") or [])
                if row.get("symbol")
            }
            index_candles = idx_payload.get("candles") or {}
            if index_quotes:
                sources["indices"] = _ok(
                    f"{len(index_quotes)} 個指數"
                    + ("；" + "；".join((idx_payload.get("errors") or [])[:3]) if idx_payload.get("errors") else "")
                )
            else:
                sources["indices"] = _fail("；".join(idx_payload.get("errors") or [])[:300] or "指數沒有資料")
        except Exception as exc:  # noqa: BLE001
            sources["indices"] = _fail(f"{type(exc).__name__}: {exc}")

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
            us_symbols = [row["code"] for row in us_items if row.get("code")]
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

        # 社群情緒（Stocktwits，美股全部；並行抓取，單檔失敗不影響其他標的）
        sentiment_rows: list[dict] = []
        sentiment_symbols = [
            row["code"] for row in us_items if row.get("code")
        ]
        try:
            sentiment_rows, sentiment_stats = await sentiment_provider.fetch_all_with_stats(
                sentiment_symbols
            )
            detail = (
                f"{len(sentiment_rows)} 則（{sentiment_stats.get('ok', 0)}/"
                f"{len(sentiment_symbols)} 檔美股）"
            )
            if sentiment_stats.get("failed"):
                detail += f"；失敗 {sentiment_stats['failed']} 檔"
            if sentiment_rows or not sentiment_stats.get("failed"):
                sources["stocktwits"] = _ok(detail)
            else:
                sources["stocktwits"] = _fail(
                    "；".join(sentiment_stats.get("errors") or [])[:300] or "沒有情緒資料"
                )
        except Exception as exc:  # noqa: BLE001
            sources["stocktwits"] = _fail(f"{type(exc).__name__}: {exc}")

        # 全球事件：GDELT 原始資料流一次拿齊分類（doc API 節流到連 CI 都打不動），
        # 加密貨幣 GDELT 完全沒有，補兩家加密媒體 RSS。
        event_rows: list[dict] = []
        try:
            buckets = await gdelt.fetch_events_raw()
            for key, rows in buckets.items():
                for row in rows:
                    item = dict(row)
                    item.setdefault("query", key)
                    event_rows.append(item)
            try:
                event_rows += await crypto_news.fetch_crypto_events()
            except Exception:  # noqa: BLE001
                pass
            sources["gdelt"] = _ok(f"{len(event_rows)} 則")
        except Exception as exc:  # noqa: BLE001
            sources["gdelt"] = _fail(f"{type(exc).__name__}: {exc}")

    # 世界新聞（便條紙；與 /api/world-news 同形狀，靜態版不做即時翻譯）
    try:
        world_rows = await worldnews.fetch_world_news(limit=240)
        world_items = news_intel.annotate_world(world_rows)
        sources["worldnews"] = _ok(f"{len(world_items)} 則（{len(world_rows)} 原始）")
    except Exception as exc:  # noqa: BLE001
        sources["worldnews"] = _fail(f"{type(exc).__name__}: {exc}")

    # 組出各市場報價對照
    quote_by_symbol: dict[str, dict] = {}
    for row in list(twse_quotes) + list(crypto_quotes) + list(gold_quotes):
        if not row.get("symbol"):
            continue
        quote = dict(row)
        quote.setdefault("delayed", False)
        if row.get("market") == "twse" and quote.get("price") is None:
            continue
        quote_by_symbol[row["symbol"]] = quote
    tw_items_by_code = {
        item.get("code"): item for item in twse_items if item.get("code")
    }
    us_names = {
        item.get("code"): item.get("name") or item.get("code")
        for item in us_items
        if item.get("code")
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
                row["symbol"],
                us_names.get(row["symbol"], row["symbol"]),
                row["bars"],
                row.get("source") or "yfinance",
            )
        except Exception:  # noqa: BLE001
            continue
        quote["delayed"] = True
        quote_by_symbol[row["symbol"]] = quote

    rows_by_market = {
        "twse": twse_rows,
        "us": us_rows,
        "gold": gold_rows,
        "crypto": crypto_rows,
    }

    # 逐檔快照
    symbol_files: list[str] = []
    for market in ("twse", "us", "gold", "crypto"):
        for row in rows_by_market[market]:
            payload = _symbol_payload(
                row["symbol"], market, row["bars"], quote_by_symbol.get(row["symbol"])
            )
            _write(out_dir / "symbol" / f"{row['symbol']}.json", payload)
            symbol_files.append(row["symbol"])

    # 市場總覽（與 /api/overview 同形狀）
    _write(
        out_dir / "overview.json",
        _overview_payload(cfg, rows_by_market, quote_by_symbol, index_quotes, index_candles),
    )

    # 機會雷達（與 live API 同一套評分；快照未含基本面，該因子自動不計入）
    screener_names = {
        row["symbol"]: row["name"]
        for rows in screener.symbol_catalog().values()
        for row in rows
    }
    for market in ("twse", "us", "crypto", "gold"):
        for item in cfg.get(market, []):
            sym = item.get("code") if market in ("twse", "us") else item.get("symbol")
            if sym:
                screener_names.setdefault(str(sym), item.get("name") or str(sym))
    screener_items: list[dict] = []
    screener_warnings = ["靜態快照未含基本面資料，基本面因子不計入並已重新歸一化。"]
    for market, rows in (("twse", twse_rows), ("us", us_rows), ("crypto", crypto_rows), ("gold", gold_rows)):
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
            "items": sentiment_items,
            "generated_at": int(time.time() * 1000),
        },
    )

    # 全球事件（保留分類鍵，讓靜態版可切換分類）
    event_categories: dict[str, int] = {}
    for row in event_rows:
        key = str(row.get("query") or "economy")
        row["query"] = key
        event_categories[key] = event_categories.get(key, 0) + 1
    economy_rows = [row for row in event_rows if row.get("query") == "economy"]
    grouped: dict[str, dict] = {}
    for row in economy_rows:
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
    event_now = int(time.time() * 1000)
    _write(
        out_dir / "events.json",
        {
            "query": "economy",
            "label": EVENT_LABELS.get("economy", "economy"),
            "count": len(event_rows),
            "countries": len(grouped),
            "updated_at": event_now,
            "categories": [
                {
                    "query": key,
                    "label": EVENT_LABELS.get(key, key),
                    "count": count,
                    "updated_at": event_now,
                }
                for key, count in sorted(event_categories.items(), key=lambda item: (-item[1], item[0]))
            ],
            "items": sorted(grouped.values(), key=lambda x: (-x["count"], x["country"])),
            "articles": event_rows,
        },
    )

    # 世界新聞便條紙（與 /api/world-news 同形狀；保留原文，不偽造翻譯）
    world_counts: dict[str, int] = {}
    for row in world_items:
        cat = str(row.get("category") or "world")
        world_counts[cat] = world_counts.get(cat, 0) + 1
    world_now = int(time.time() * 1000)
    _write(
        out_dir / "world-news.json",
        {
            "count": len(world_items),
            "raw_count": len(world_rows),
            "category": "all",
            "engine": "none",
            "updated_at": world_now,
            "categories": [
                {"category": cat, "count": count, "updated_at": world_now}
                for cat, count in sorted(world_counts.items(), key=lambda item: (-item[1], item[0]))
            ],
            "available_categories": worldnews.categories(),
            "items": world_items,
            "note": "靜態快照保留原文標題與摘要；即時翻譯引擎需本機後端。",
        },
    )

    # 自選清單（以快照實際有的標的為準）
    def _watchlist(market: str, rows: list[dict]) -> list[dict]:
        out = []
        for item in rows:
            code = item.get("code") if market in ("twse", "us") else item.get("symbol")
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
        "twse": _watchlist("twse", twse_items),
        "us": _watchlist("us", us_items),
        "crypto": _watchlist("crypto", _limit(cfg.get("crypto", []), args.crypto)),
        "gold": _watchlist("gold", _limit(cfg.get("gold", []), args.gold)),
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

    # 完整市場目錄（搜尋用；單檔分析快照仍只收錄自選清單標的）
    tw_catalog_meta = tw_catalog.meta()
    us_catalog_meta = asset_catalog.us_meta()
    crypto_catalog_meta = asset_catalog.crypto_meta()
    gold_catalog_meta = asset_catalog.gold_meta()

    def _catalog_items(market: str, rows: list[dict]) -> list[dict]:
        out: list[dict] = []
        for row in rows:
            code = str(row.get("code") or row.get("symbol") or "").strip().upper()
            if not code:
                continue
            item = dict(row)
            item["code"] = code
            item["symbol"] = code
            item["market"] = market
            item.setdefault("name", code)
            item.setdefault("market_label", MARKET_LABEL.get(market, market))
            out.append(item)
        return out

    catalog_markets = {
        "twse": {
            "meta": tw_catalog_meta,
            "items": _catalog_items("twse", tw_catalog.all_items()),
        },
        "us": {
            "meta": us_catalog_meta,
            "items": _catalog_items("us", asset_catalog.us_all_items()),
        },
        "crypto": {
            "meta": crypto_catalog_meta,
            "items": _catalog_items("crypto", asset_catalog.crypto_all_items()),
        },
        "gold": {
            "meta": gold_catalog_meta,
            "items": _catalog_items("gold", asset_catalog.gold_catalog()),
        },
    }
    catalog_counts = {
        key: len(value["items"]) for key, value in catalog_markets.items()
    }
    _write(
        out_dir / "catalog.json",
        {
            "generated_at": int(time.time() * 1000),
            "counts": catalog_counts,
            "markets": catalog_markets,
            "note": (
                "完整市場目錄供靜態版搜尋；單檔分析快照只收錄自選清單標的，"
                "目錄內其他標的在靜態版需切換本機後端才能即時補抓。"
            ),
        },
    )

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
            "gold": _market(
                "gold",
                sources.get("gold", _fail("")),
                "PAXG／XAUT 為 Binance 24 小時代理價；GC=F／MGC=F 為 COMEX 期貨每日結算價；"
                "GLD／IAU／SGOL／GLDM 為黃金 ETF 每日收盤價（yfinance，延遲）。"
                "皆非現貨金價官方報價；快照為排程抓取時的值。",
            ),
        },
        "sources": sources,
        "counts": {
            "quotes": len(quote_by_symbol),
            "quotes_by_market": {
                "twse": len(twse_rows),
                "us": len(us_rows),
                "gold": len(gold_rows),
                "crypto": len(crypto_rows),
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
            "catalog": catalog_counts,
        },
        "catalogs": {
            key: {
                "source": (value.get("meta") or {}).get("source"),
                "generated_at": (value.get("meta") or {}).get("generated_at"),
                "count": catalog_counts[key],
            }
            for key, value in catalog_markets.items()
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
                for item in twse_items
                if item.get("code") in {r["symbol"] for r in twse_rows}
            ],
            "us": [
                {"code": item.get("code"), "symbol": item.get("code"), "name": item.get("name"), "market": "us"}
                for item in us_items
                if item.get("code") in {r["symbol"] for r in us_rows}
            ],
            "crypto": [
                {"symbol": item.get("symbol"), "code": item.get("symbol"), "name": item.get("name"), "market": "crypto"}
                for item in _limit(cfg.get("crypto", []), args.crypto)
                if item.get("symbol") in {r["symbol"] for r in crypto_rows}
            ],
            "gold": [
                {
                    "symbol": item.get("symbol"),
                    "code": item.get("symbol"),
                    "name": item.get("name"),
                    "market": "gold",
                    "kind": gold_provider.item_kind(item),
                    "note": item.get("note")
                    or gold_provider.note_for(
                        item.get("symbol"), gold_provider.item_kind(item)
                    ),
                }
                for item in _limit(cfg.get("gold", []), args.gold)
                if item.get("symbol") in {r["symbol"] for r in gold_rows}
            ],
        },
        "intervals": {"twse": ["1d"], "us": ["1d"], "crypto": ["1d"], "gold": ["1d"]},
        "watchlist": watchlist,
        "strategies": catalog(),
        "strategy_categories": sorted({row["category"] for row in catalog()}),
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
            "note": "事件座標為 Natural Earth 國家中心點；靜態版保存分類鍵供切換。",
        },
        "world_news": {
            "provider": "signal-brief 公開 RSS 清單",
            "refresh_minutes": UPDATE_INTERVAL_MINUTES,
            "note": "靜態版保留原文，不執行即時翻譯。",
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
    parser.add_argument("--twse", type=int, default=0, help="台股標的數（0＝config 全部）")
    parser.add_argument("--us", type=int, default=0, help="美股標的數（0＝config 全部）")
    parser.add_argument("--crypto", type=int, default=0, help="加密標的數（0＝config 全部）")
    parser.add_argument("--gold", type=int, default=0, help="黃金標的數（0＝config 全部）")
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
