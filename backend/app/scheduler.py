"""排程與背景工作。

台股：即時輪詢（5 秒）、日線回填。
加密：REST 快取（15 秒）＋ WebSocket 串流、K 線回填。
美股：yfinance 批次每日收盤（10 分鐘，非即時）。
新聞：RSS 輪詢（10 分鐘）。
社群：Stocktwits 輪詢（15 分鐘；僅前幾檔美股）。
事件：GDELT 輪詢（5 分鐘；API 本身限每 5 秒 1 次，provider 內有間隔保護）。
黃金：PAXGUSDT／XAUTUSDT 即時代理（10 秒）＋期貨與黃金 ETF 每日收盤（10 分鐘）。
總體：BLS 免金鑰 API（6 小時）。
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import time

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

TAIPEI = timezone(timedelta(hours=8))

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from . import db
from .config import (
    BACKFILL_MONTHS,
    BINANCE_REST_INTERVAL_SECONDS,
    CANDLE_REFRESH_SECONDS,
    EVENTS_REFRESH_MINUTES,
    FETCH_CONCURRENCY,
    NEWS_REFRESH_MINUTES,
    REALTIME_INTERVAL_SECONDS,
    SENTIMENT_REFRESH_MINUTES,
    FUNDAMENTALS_REFRESH_MINUTES,
    INDICES_REFRESH_MINUTES,
    SEC_FILINGS_REFRESH_MINUTES,
    TW_CATALOG_REFRESH_MINUTES,
    TW_FINANCIALS_REFRESH_MINUTES,
    US_REFRESH_MINUTES,
    US_SENTIMENT_LIMIT,
    load_symbols,
)
from .net import make_client
from .providers import binance, crypto, crypto_news, gdelt
from .providers import fundamentals as fundamentals_provider
from .providers import translate, worldnews
from .providers import gold as gold_provider
from .providers import indices as indices_provider
from .providers import macro as macro_provider
from .providers import global_flow as global_flow_provider
from .providers import tw_flow as tw_flow_provider
from .providers import news as news_provider
from .providers import sec_edgar as sec_edgar_provider
from .providers import sentiment as sentiment_provider
from .providers import tw_catalog
from .providers import tw_financials as tw_financials_provider
from .providers import twse, us
from .sse import broadcaster

log = logging.getLogger("market.scheduler")

# GDELT 事件分類：鍵寫進 events.query（前端選單用），值是 DOC API 的搜尋運算式。
# 每輪逐一抓取，受 gdelt.MIN_INTERVAL_SECONDS（30s）節流，7 類約 3.5 分鐘。
EVENT_QUERIES: dict[str, str] = {
    "economy": "economy OR inflation OR interest rates OR recession OR central bank",
    "geopolitics": "war OR missile OR strike OR ceasefire OR sanctions OR military",
    "politics": "election OR president OR prime minister OR parliament OR protest OR cabinet",
    "tech": "AI OR artificial intelligence OR semiconductor OR chip OR data center",
    "markets": "stock market OR bond yields OR earnings OR IPO OR merger",
    "crypto": "bitcoin OR ethereum OR stablecoin OR crypto exchange",
    "taiwan": "Taiwan OR TSMC OR 台積電 OR 兩岸",
}
EVENT_LABELS: dict[str, str] = {
    "economy": "總經與央行",
    "geopolitics": "地緣衝突",
    "politics": "政治與抗爭",
    "tech": "科技與AI",
    "markets": "市場與企業",
    "crypto": "加密貨幣",
    "taiwan": "台股與兩岸",
}
EVENT_QUERY = "economy"


class MarketScheduler:
    def __init__(self) -> None:
        self.cfg = load_symbols()
        self.twse_codes = [
            {"code": s["code"], "market": s.get("market", "tse")} for s in self.cfg.get("twse", [])
        ]
        self.twse_market = {s["code"]: s.get("market", "tse") for s in self.cfg.get("twse", [])}
        # 搜尋目錄後即時追蹤的台股（不在預設自選清單也能由 MIS 群組輪詢更新）
        self._tw_dynamic: dict[str, str] = {}
        self._tw_ensure_locks: dict[str, asyncio.Lock] = {}
        self._tw_dynamic_limit = 60
        self.crypto_symbols = [s["symbol"] for s in self.cfg.get("crypto", [])]
        self.us_symbols = [(s["code"].upper(), s.get("name") or s["code"].upper()) for s in self.cfg.get("us", [])]
        self.gold_items = [s for s in self.cfg.get("gold", []) if s.get("symbol")]
        self.gold_proxy_items = [
            s for s in self.gold_items if gold_provider.item_kind(s) == "proxy"
        ]
        self.gold_yahoo_items = [
            s for s in self.gold_items if gold_provider.item_kind(s) != "proxy"
        ]
        self.scheduler = AsyncIOScheduler(timezone="Asia/Taipei")
        self.client = make_client()
        self._ws_task: asyncio.Task | None = None
        self._stop = asyncio.Event()
        self._twse_lock = asyncio.Lock()
        self._crypto_lock = asyncio.Lock()
        self._us_lock = asyncio.Lock()
        self._news_lock = asyncio.Lock()
        self._sentiment_lock = asyncio.Lock()
        self._events_lock = asyncio.Lock()
        self._world_lock = asyncio.Lock()
        self._events_cursor = 0
        self._gold_lock = asyncio.Lock()
        self._gold_assets_lock = asyncio.Lock()
        self._indices_lock = asyncio.Lock()
        self._macro_lock = asyncio.Lock()
        self._global_flow_lock = asyncio.Lock()
        self._tw_flow_lock = asyncio.Lock()
        self._fundamentals_lock = asyncio.Lock()
        self._tw_financials_lock = asyncio.Lock()
        self._sec_lock = asyncio.Lock()
        self._daily_report_lock = asyncio.Lock()
        self._last_publish = 0.0
        # 每檔最近一次 WebSocket tick 的時間（monotonic），用來判斷「現在真正在用的來源」
        self._ws_last: dict[str, float] = {}
        self._catalog_lock = asyncio.Lock()

    # ---------- 台股 ----------
    def twse_request_codes(self) -> list[dict]:
        base = {item["code"] for item in self.twse_codes}
        extra = [
            {"code": code, "market": market}
            for code, market in self._tw_dynamic.items()
            if code not in base
        ]
        return self.twse_codes + extra

    def track_twse(self, code: str, market: str) -> None:
        key = code.upper()
        if key in self.twse_market:
            return
        if key not in self._tw_dynamic and len(self._tw_dynamic) >= self._tw_dynamic_limit:
            self._tw_dynamic.pop(next(iter(self._tw_dynamic)), None)
        self._tw_dynamic[key] = market

    async def ensure_tw(self, code: str, need_candles: bool = True, months: int = BACKFILL_MONTHS) -> None:
        """搜尋選到的台股若尚無快取，即時補抓報價／日線並納入後續 MIS 輪詢。"""
        key = code.upper()
        meta = tw_catalog.get(key)
        if not meta:
            return
        market = meta.get("market") or ("otc" if meta.get("exchange") == "tpex" else "tse")
        self.track_twse(key, market)
        lock = self._tw_ensure_locks.setdefault(key, asyncio.Lock())
        async with lock:
            existing_quote = db.get_quote(key)
            need_quote = existing_quote is None or existing_quote.get("price") is None
            need_bars = need_candles and not db.get_candles(key, "1d", 1)
            if not need_quote and not need_bars:
                return
            quote_row: dict | None = None
            if need_quote:
                try:
                    rows = await twse.fetch_realtime(self.client, [{"code": key, "market": market}])
                except Exception as exc:  # noqa: BLE001
                    db.log_fetch(f"quote:{key}", False, repr(exc))
                    rows = []
                if rows and rows[0].get("price") is not None:
                    quote_row = rows[0]
            if need_bars:
                try:
                    bars = await self._tw_daily({"code": key, "market": market}, months)
                except Exception as exc:  # noqa: BLE001
                    db.log_fetch(f"daily:{key}", False, repr(exc))
                    bars = []
                if bars:
                    db.upsert_candles(key, "1d", bars)
                    db.log_fetch(f"daily:{key}", True, f"{len(bars)} bars（搜尋即時補抓）")
                    await broadcaster.publish("candles", {"symbol": key, "interval": "1d"})
                    if quote_row is None or quote_row.get("price") is None:
                        source = "twse.STOCK_DAY" if market == "tse" else "yfinance (.TWO)"
                        quote_row = twse.quote_from_bars(key, meta.get("name") or key, bars, source)
            elif need_quote and quote_row is None:
                try:
                    quote_row = await twse.fetch_quote_with_fallback(
                        self.client, key, market, meta.get("name"), months=1
                    )
                except Exception as exc:  # noqa: BLE001
                    db.log_fetch(f"quote:{key}", False, repr(exc))
                    quote_row = None
            if quote_row:
                db.upsert_quotes([quote_row])
                await broadcaster.publish("quote", quote_row)

    async def refresh_tw_catalog(self) -> None:
        if self._catalog_lock.locked():
            return
        async with self._catalog_lock:
            try:
                meta = await tw_catalog.refresh_catalog(self.client)
            except Exception as exc:  # noqa: BLE001
                db.log_fetch("tw_catalog", False, repr(exc))
                return
            counts = meta.get("counts") or {}
            db.log_fetch(
                "tw_catalog",
                True,
                f"{counts.get('total', 0)} 檔（上市 {counts.get('twse', 0)}／上櫃 {counts.get('tpex', 0)}）",
            )

    async def twse_realtime(self) -> None:
        if self._twse_lock.locked():
            return
        async with self._twse_lock:
            try:
                rows = await twse.fetch_realtime(self.client, self.twse_request_codes())
            except Exception as exc:
                db.log_fetch("twse_realtime", False, repr(exc))
                return
            if not rows:
                db.log_fetch("twse_realtime", False, "empty payload")
                return
            db.upsert_quotes(rows)
            db.log_fetch("twse_realtime", True, f"{len(rows)} rows")
            for row in rows:
                await broadcaster.publish("quote", row)

    # ---------- 加密 ----------
    async def crypto_rest(self) -> None:
        if self._crypto_lock.locked():
            return
        async with self._crypto_lock:
            try:
                rows, source, errors = await crypto.fetch_quotes(
                    self.client, self.crypto_symbols
                )
                if not rows:
                    db.log_fetch("crypto_rest", False, "；".join(errors) or "沒有資料")
                    return
            except Exception as exc:
                db.log_fetch("crypto_rest", False, repr(exc))
                return
            if not rows:
                return
            # 來源標籤：若該檔 30 秒內有 WebSocket tick，代表即時價正由 WS 提供，
            # 就不要把來源標成 REST（否則 UI 的「資料源」欄會在兩個值之間跳動）
            now = time.monotonic()
            for row in rows:
                last = self._ws_last.get(row["symbol"])
                if last is not None and now - last < 30:
                    row["source"] = "binance.ws"
            db.upsert_quotes(rows)
            db.log_fetch("crypto_rest", True, f"{len(rows)} rows")
            for row in rows:
                await broadcaster.publish("quote", row)

    async def crypto_ws(self) -> None:
        async def on_quote(row: dict) -> None:
            self._ws_last[row["symbol"]] = time.monotonic()
            db.upsert_quotes([row])
            await broadcaster.publish("quote", row)

        log.info("binance websocket starting for %s", self.crypto_symbols)
        await binance.stream_tickers(self.crypto_symbols, on_quote, self._stop)

    # ---------- K 線 ----------
    async def refresh_crypto_candles(self) -> None:
        sem = asyncio.Semaphore(FETCH_CONCURRENCY)

        async def one(symbol: str, interval: str) -> None:
            async with sem:
                bars, source, errors = await crypto.fetch_klines(
                    self.client, symbol, interval, 300
                )
                if not bars:
                    db.log_fetch(
                        f"klines:{symbol}:{interval}",
                        False,
                        "；".join(errors) or "沒有資料",
                    )
                    return
                db.upsert_candles(symbol, interval, bars)
                db.log_fetch(
                    f"klines:{symbol}:{interval}",
                    True,
                    f"{len(bars)} bars（{source}）",
                )
                await broadcaster.publish(
                    "candles", {"symbol": symbol, "interval": interval}
                )

        tasks = []
        for symbol in self.crypto_symbols:
            for interval in self.cfg.get("crypto_intervals", ["1m", "1h", "1d"]):
                tasks.append(one(symbol, interval))
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _tw_daily(self, item: dict, months: int) -> list[dict]:
        """台股日線：上市走 TWSE STOCK_DAY；上櫃（market="otc"）走 yfinance .TWO（股→張）。"""
        bars, _source = await twse.fetch_daily_for_meta(
            self.client, item["code"], item.get("market", "tse"), months
        )
        return bars

    async def backfill_twse_daily(self) -> None:
        sem = asyncio.Semaphore(1)

        async def one(item: dict) -> None:
            code = item["code"]
            async with sem:
                try:
                    bars = await self._tw_daily(item, BACKFILL_MONTHS)
                except Exception as exc:
                    db.log_fetch(f"daily:{code}", False, repr(exc))
                    return
                if not bars:
                    db.log_fetch(f"daily:{code}", False, "0 bars（上游回空，代號可能已下市或代碼錯誤）")
                    return
                db.upsert_candles(code, "1d", bars)
                db.log_fetch(f"daily:{code}", True, f"{len(bars)} bars")

        await asyncio.gather(*(one(c) for c in self.twse_request_codes()), return_exceptions=True)

    async def refresh_twse_daily(self) -> None:
        """盤後增量：只抓最近 1 個月的日線，補上新的交易日。"""
        sem = asyncio.Semaphore(1)

        async def one(item: dict) -> None:
            async with sem:
                try:
                    bars = await self._tw_daily(item, 1)
                except Exception as exc:
                    db.log_fetch(f"daily:{item['code']}", False, repr(exc))
                    return
                db.upsert_candles(item["code"], "1d", bars)
                db.log_fetch(f"daily:{item['code']}", True, f"{len(bars)} bars")

        await asyncio.gather(*(one(i) for i in self.twse_request_codes()), return_exceptions=True)

    async def backfill_crypto_daily(self) -> None:
        await self.refresh_crypto_candles()

    # ---------- 美股（yfinance 每日收盤；非即時） ----------
    async def refresh_us(self) -> None:
        if self._us_lock.locked():
            return
        async with self._us_lock:
            names = dict(self.us_symbols)
            try:
                fetched, failures = await us.fetch_many(
                    [code for code, _ in self.us_symbols], 6
                )
            except Exception as exc:  # noqa: BLE001
                db.log_fetch("us_quotes", False, repr(exc))
                return
            ok = 0
            for code, _name in self.us_symbols:
                if code not in fetched:
                    continue
                bars, source = fetched[code]
                db.upsert_candles(code, "1d", bars)
                try:
                    quote = us.quote_from_bars(code, names.get(code, code), bars, source)
                except Exception as exc:  # noqa: BLE001
                    db.log_fetch(f"us:{code}", False, repr(exc))
                    continue
                db.upsert_quotes([quote])
                ok += 1
                await broadcaster.publish("quote", quote)
            detail = f"{ok}/{len(self.us_symbols)} symbols"
            if failures:
                detail += f"；失敗 {len(failures)} 檔"
            db.log_fetch("us_quotes", ok > 0, detail)

    # ---------- 大盤指數（總覽頁風向球） ----------
    async def refresh_indices(self) -> None:
        if self._indices_lock.locked():
            return
        async with self._indices_lock:
            try:
                payload = await indices_provider.fetch_all(self.client)
            except Exception as exc:
                db.log_fetch("indices", False, repr(exc))
                return
            quotes = payload.get("quotes") or []
            for idx_id, bars in (payload.get("candles") or {}).items():
                db.upsert_candles(idx_id, "1d", bars)
            if quotes:
                db.upsert_quotes(quotes)
            errors = payload.get("errors") or []
            detail = f"{len(quotes)} 個指數"
            if errors:
                detail += "；" + "；".join(errors[:3])
            db.log_fetch("indices", bool(quotes), detail)

    # ---------- 新聞（RSS） ----------
    async def refresh_news(self) -> None:
        if self._news_lock.locked():
            return
        async with self._news_lock:
            prior = db.feed_health_map("news")
            try:
                rows, statuses = await news_provider.fetch_all(
                    prior=prior, with_status=True
                )
            except Exception as exc:
                db.log_fetch("news", False, repr(exc))
                return
            if statuses:
                db.upsert_feed_health("news", statuses)
            ok_feeds = [item for item in statuses if item.get("ok")]
            failed = [item for item in statuses if not item.get("ok")]
            feed_note = f"feeds {len(ok_feeds)}/{len(statuses)} ok"
            if failed:
                feed_note += "；失敗：" + "、".join(str(item.get("source")) for item in failed[:4])
            if not rows:
                # 全部來源都回 304（或空 feed）代表來源正常但沒有新內容，不算失敗。
                all_ok = bool(statuses) and not failed
                db.log_fetch("news", all_ok, ("0 new items; " if all_ok else "empty payload; ") + feed_note)
                return
            db.upsert_news(rows)
            counts = {"tw": 0, "us": 0}
            for row in rows:
                counts[row["market"]] = counts.get(row["market"], 0) + 1
            db.log_fetch("news", True, f"{len(rows)} items {counts}; {feed_note}")
            for market, count in counts.items():
                await broadcaster.publish("news", {"market": market, "count": count})

    # ---------- 社群情緒（Stocktwits） ----------
    async def refresh_sentiment(self) -> None:
        if self._sentiment_lock.locked():
            return
        async with self._sentiment_lock:
            symbols = [c for c, _ in self.us_symbols][:US_SENTIMENT_LIMIT]
            rows = await sentiment_provider.fetch_all(symbols)
            if not rows:
                db.log_fetch("sentiment", False, "empty payload")
                return
            db.upsert_sentiment(rows)
            db.log_fetch("sentiment", True, f"{len(rows)} messages")
            await broadcaster.publish("sentiment", {"symbol": "us", "count": len(rows)})

    # ---------- 全球事件（GDELT） ----------
    async def refresh_events(self, query: str | None = None) -> None:
        """抓 GDELT 事件。

        query=None（排程路徑）走原始 15 分鐘資料流，一次補齊 7 分類且無節流。
        原始流掛掉才退回 doc API；doc API 對單 IP 節流極兇（實測靜置 100 秒
        仍回 429），所以退回時每輪只打一個分類、指針輪流推進。
        """
        if self._events_lock.locked():
            return
        keys = list(EVENT_QUERIES)
        targets: dict[str, str] | None = None
        async with self._events_lock:
            # 優先走原始資料流：一次拿齊 7 分類、無節流。
            # doc API 對單 IP 節流極兇（實測靜置 100 秒仍 429），只能當備援。
            if not query:
                try:
                    buckets = await gdelt.fetch_events_raw()
                except Exception as exc:
                    db.log_fetch("events:raw", False, repr(exc))
                    buckets = {}
                if buckets:
                    for key, rows in buckets.items():
                        db.upsert_events(rows)
                        db.log_fetch(f"events:{key}", True, f"raw feed {len(rows)} events")
                    await broadcaster.publish(
                        "events", {"query": None, "count": sum(len(v) for v in buckets.values())}
                    )
                    # 原始流是 GKG 事件表，完全沒有加密貨幣事件（實測整個切片
                    # 0 筆含 crypto/bitcoin 字樣），所以 crypto 一定缺，補走 doc API。
                    missing = [k for k in keys if k not in buckets]
                    if missing:
                        key = missing[self._events_cursor % len(missing)]
                        if key == "crypto":
                            # GDELT 沒有加密貨幣事件、doc API 又硬節流，改走 RSS。
                            try:
                                rows = await crypto_news.fetch_crypto_events()
                            except Exception as exc:  # noqa: BLE001
                                db.log_fetch("events:crypto", False, repr(exc))
                                rows = []
                            if rows:
                                db.upsert_events(rows)
                                db.log_fetch("events:crypto", True, f"rss {len(rows)} events")
                            else:
                                db.log_fetch("events:crypto", False, "empty rss")
                        else:
                            targets = {key: EVENT_QUERIES[key]}
                    self._events_cursor += 1
                else:
                    db.log_fetch("events:raw", False, "empty raw feed, falling back to doc API")

            if targets is None:
                targets = (
                    {query: EVENT_QUERIES.get(query, query)}
                    if query
                    else {keys[self._events_cursor % len(keys)]: EVENT_QUERIES[keys[self._events_cursor % len(keys)]]}
                )
            if not query:
                # 无论成败都推进，否则一个坏分类会把指针卡死，其余 6 类永远轮不到
                self._events_cursor += 1
            for key, expression in targets.items():
                if key == "crypto":
                    try:
                        rows = await crypto_news.fetch_crypto_events()
                    except Exception as exc:  # noqa: BLE001
                        db.log_fetch("events:crypto", False, repr(exc))
                        continue
                    if rows:
                        db.upsert_events(rows)
                        db.log_fetch("events:crypto", True, f"rss {len(rows)} events")
                        await broadcaster.publish("events", {"query": key, "count": len(rows)})
                    else:
                        db.log_fetch("events:crypto", False, "empty rss")
                    continue
                try:
                    rows = await gdelt.fetch_events(expression, 75, store_as=key)
                except gdelt.GdeltThrottled as exc:
                    db.log_fetch(f"events:{key}", False, repr(exc))
                    log.warning("GDELT 節流，下輪改抓其他分類")
                    continue
                except Exception as exc:
                    db.log_fetch(f"events:{key}", False, repr(exc))
                    continue
                if not rows:
                    db.log_fetch(f"events:{key}", False, "empty payload")
                    continue
                db.upsert_events(rows)
                db.log_fetch(f"events:{key}", True, f"{len(rows)} articles")
                await broadcaster.publish("events", {"query": key, "count": len(rows)})

    async def refresh_world_news(self) -> None:
        """國外／美國新聞：120 個 feed ＋ 英翻中。"""
        if self._world_lock.locked():
            return
        async with self._world_lock:
            try:
                rows = await worldnews.fetch_world_news()
            except Exception as exc:  # noqa: BLE001
                db.log_fetch("world_news", False, repr(exc))
                return
            if not rows:
                db.log_fetch("world_news", False, "empty payload")
                return

            try:
                titles = await translate.translate_many([r["title"] for r in rows])
            except Exception as exc:  # noqa: BLE001
                db.log_fetch("world_news:translate", False, repr(exc))
                titles = [None] * len(rows)
            for row, zh in zip(rows, titles):
                row["title_zh"] = zh

            db.upsert_world_news(rows)
            translated = sum(1 for t in titles if t)
            db.log_fetch(
                "world_news", True, f"{len(rows)} articles, {translated} translated"
            )
            await broadcaster.publish(
                "world_news",
                {"count": len(rows), "translated": translated},
            )

    # ---------- 黃金（Binance 代幣化代理＋期貨與黃金 ETF） ----------
    async def refresh_gold(self) -> None:
        if self._gold_lock.locked():
            return
        async with self._gold_lock:
            for item in self.gold_proxy_items:
                symbol = item["symbol"]
                try:
                    quote = await gold_provider.fetch_proxy_quote(
                        self.client, symbol, item.get("name")
                    )
                except Exception as exc:  # noqa: BLE001
                    db.log_fetch(f"gold:{symbol}", False, repr(exc))
                    continue
                db.upsert_quotes([quote])
                db.log_fetch(f"gold:{symbol}", True, str(quote.get("price")))
                await broadcaster.publish("quote", quote)

    async def refresh_gold_candles(self) -> None:
        for item in self.gold_proxy_items:
            symbol = item["symbol"]
            try:
                bars, _source = await gold_provider.fetch_proxy_daily(self.client, symbol, 400)
            except Exception as exc:  # noqa: BLE001
                db.log_fetch(f"gold:{symbol}_candles", False, repr(exc))
                continue
            db.upsert_candles(symbol, "1d", bars)
            db.log_fetch(f"gold:{symbol}_candles", True, f"{len(bars)} bars")

    async def refresh_gold_assets(self) -> None:
        """期貨與黃金 ETF 為每日收盤資料，跟美股同頻率更新即可。"""
        if self._gold_assets_lock.locked():
            return
        async with self._gold_assets_lock:
            ok = 0
            for item in self.gold_yahoo_items:
                symbol = item["symbol"]
                kind = gold_provider.item_kind(item)
                try:
                    bars, source = await gold_provider.fetch_yahoo_daily(
                        gold_provider.yahoo_symbol(item), 6
                    )
                    db.upsert_candles(symbol, "1d", bars)
                    quote = gold_provider.quote_from_asset_bars(
                        symbol,
                        item.get("name") or symbol,
                        bars,
                        source,
                        kind,
                    )
                except Exception as exc:  # noqa: BLE001
                    db.log_fetch(f"gold:{symbol}", False, repr(exc))
                    continue
                db.upsert_quotes([quote])
                ok += 1
                await broadcaster.publish("quote", quote)
            if self.gold_yahoo_items:
                db.log_fetch(
                    "gold_assets",
                    ok > 0,
                    f"{ok}/{len(self.gold_yahoo_items)} symbols",
                )

    # ---------- 總體經濟（BLS 免金鑰） ----------
    async def refresh_macro(self) -> None:
        if self._macro_lock.locked():
            return
        async with self._macro_lock:
            try:
                rows = await macro_provider.fetch_all(self.client)
            except Exception as exc:
                db.log_fetch("macro", False, repr(exc))
                return
            count = db.upsert_macro(rows)
            db.log_fetch("macro", True, f"{count} points")
            await broadcaster.publish("macro", {"count": count})

    # ---------- 基本面（本益比／殖利率） ----------
    async def refresh_fundamentals(self) -> None:
        """抓台股（TWSE OpenAPI）與美股（yfinance）的基本面快照。

        抓不到的市場不影響另一個；錯誤寫進 fetch_log，DB 不寫任何預設值。
        """
        if self._fundamentals_lock.locked():
            return
        async with self._fundamentals_lock:
            cfg = load_symbols()
            payload = await fundamentals_provider.fetch_all(
                self.client,
                cfg.get("twse", []),
                cfg.get("us", []),
            )
            count = db.upsert_fundamentals(payload["rows"])
            ok = bool(payload["rows"])
            detail = (
                f"twse {payload['twse_count']}／tpex {payload['tpex_count']}／us {payload['us_count']}"
            )
            if payload["errors"]:
                detail += "；" + "；".join(payload["errors"][:4])
            db.log_fetch("fundamentals", ok, detail)
            if ok:
                await broadcaster.publish("fundamentals", {"count": count})

    # ---------- 台股月營收與季度財報（TWSE／TPEx OpenAPI） ----------
    async def refresh_tw_financials(self) -> None:
        if self._tw_financials_lock.locked():
            return
        async with self._tw_financials_lock:
            try:
                payload = await tw_financials_provider.fetch_all(self.client)
            except Exception as exc:  # noqa: BLE001
                db.log_fetch("tw_financials", False, repr(exc))
                return
            revenue_count = db.upsert_tw_revenue(payload.get("revenue_rows") or [])
            financial_count = db.upsert_tw_financials(payload.get("financial_rows") or [])
            ok = bool(revenue_count or financial_count)
            detail = f"月營收 {revenue_count} 列／財報 {financial_count} 列"
            if payload.get("errors"):
                detail += "；" + "；".join(payload["errors"][:4])
            db.log_fetch("tw_financials", ok, detail)
            if ok:
                await broadcaster.publish(
                    "tw_financials",
                    {"revenue": revenue_count, "financials": financial_count},
                )

    # ---------- 美股 SEC EDGAR 申報（免金鑰官方公開 API） ----------
    async def refresh_sec_filings(self) -> None:
        if self._sec_lock.locked():
            return
        async with self._sec_lock:
            cfg = load_symbols()
            symbols = [item.get("code", "") for item in cfg.get("us", []) if item.get("code")]
            try:
                payload = await sec_edgar_provider.fetch_filings(self.client, symbols)
            except Exception as exc:  # noqa: BLE001
                db.log_fetch("sec_filings", False, repr(exc))
                return
            count = db.upsert_sec_filings(payload.get("rows") or [])
            ok = count > 0
            detail = f"{count} filings／{payload.get('matched', 0)}/{payload.get('symbols', 0)} symbols"
            if payload.get("errors"):
                detail += "；" + "；".join(payload["errors"][:4])
            db.log_fetch("sec_filings", ok, detail)

    # ---------- 全球資金流（FRED／恐慌貪婪／資金費率） ----------
    async def refresh_global_flow(self) -> None:
        if self._global_flow_lock.locked():
            return
        async with self._global_flow_lock:
            payload = await global_flow_provider.fetch_all(self.client)
            rows = []
            for row in payload.get("fred") or []:
                rows.append(
                    {"series": row["series"], "point": row["date"], "value": row["value"]}
                )
            for item in payload.get("fear_greed") or []:
                rows.append(
                    {"series": "FNG", "point": item["date"], "value": item["value"],
                     "label": item["label"]}
                )
            # 資金費率是即時快照、Binance 不附時間戳，所以用抓取當下時刻當 point。
            stamp = datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M")
            for item in payload.get("funding") or []:
                rows.append(
                    {"series": "FUNDING", "point": stamp, "value": item["funding_rate"],
                     "label": item["symbol"]}
                )
            count = db.upsert_global_flow(rows)
            ok = bool(rows)
            detail = f"{count} points"
            if payload["errors"]:
                detail += "；" + "；".join(payload["errors"][:4])
            db.log_fetch("global_flow", ok, detail)
            if ok:
                await broadcaster.publish("global_flow", {"count": count})

    # ---------- 台股資金流（三大法人／融資融券） ----------
    async def refresh_tw_flow(self) -> None:
        if self._tw_flow_lock.locked():
            return
        async with self._tw_flow_lock:
            payload = await tw_flow_provider.fetch_all(self.client)
            count = db.upsert_tw_flow(payload["rows"])
            ok = bool(payload["rows"])
            detail = f"{count} rows"
            if payload["errors"]:
                detail += "；" + "；".join(payload["errors"][:4])
            db.log_fetch("tw_flow", ok, detail)
            if ok:
                await broadcaster.publish("tw_flow", {"count": count})

    # ---------- 每日日報（SQL 彙整＋Agent，每日 07:00 後自動產生一次） ----------
    async def refresh_daily_report(self, force: bool = False) -> None:
        if self._daily_report_lock.locked():
            return
        async with self._daily_report_lock:
            if not force and datetime.now(TAIPEI).hour < 7:
                return
            from . import daily_report

            try:
                payload = await daily_report.generate(force=force)
            except Exception as exc:  # noqa: BLE001
                db.log_fetch("daily_report", False, repr(exc))
                return
            report = payload.get("report") or {}
            db.log_fetch(
                "daily_report",
                True,
                f"{payload.get('date')} {report.get('engine') or '-'} {report.get('label') or ''}".strip(),
            )

    # ---------- 虛擬交易掛單撮合 ----------
    async def match_paper_orders(self) -> None:
        """每 10 秒檢查一次限價掛單是否達價；DB 操作丟執行緒避免卡事件圈。"""
        from . import paper

        try:
            await asyncio.to_thread(paper.match_pending)
        except Exception as exc:  # noqa: BLE001
            log.warning("paper match failed: %r", exc)

    # ---------- 生命週期 ----------
    async def start(self) -> None:
        self.scheduler.add_job(
            self.twse_realtime,
            "interval",
            seconds=REALTIME_INTERVAL_SECONDS,
            id="twse_realtime",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.crypto_rest,
            "interval",
            seconds=BINANCE_REST_INTERVAL_SECONDS,
            id="crypto_rest",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_twse_daily,
            "interval",
            minutes=30,
            id="twse_daily_refresh",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_tw_catalog,
            "interval",
            minutes=TW_CATALOG_REFRESH_MINUTES,
            id="tw_catalog",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")) + timedelta(seconds=45),
        )
        self.scheduler.add_job(
            self.refresh_crypto_candles,
            "interval",
            seconds=CANDLE_REFRESH_SECONDS,
            id="crypto_candles",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_us,
            "interval",
            minutes=US_REFRESH_MINUTES,
            id="us_quotes",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_indices,
            "interval",
            minutes=INDICES_REFRESH_MINUTES,
            id="indices",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_gold,
            "interval",
            seconds=BINANCE_REST_INTERVAL_SECONDS,
            id="gold_quotes",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_gold_candles,
            "interval",
            seconds=CANDLE_REFRESH_SECONDS,
            id="gold_candles",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_gold_assets,
            "interval",
            minutes=US_REFRESH_MINUTES,
            id="gold_assets",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")),
        )
        # APScheduler 的 interval 觸發第一次會延遲一個週期，
        # 所以總體指標明確指定 next_run_time＝啟動後立刻抓一次。
        self.scheduler.add_job(
            self.refresh_macro,
            "interval",
            minutes=360,
            id="macro",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")),
        )
        self.scheduler.add_job(
            self.refresh_fundamentals,
            "interval",
            minutes=FUNDAMENTALS_REFRESH_MINUTES,
            id="fundamentals",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")),
        )
        self.scheduler.add_job(
            self.refresh_tw_financials,
            "interval",
            minutes=TW_FINANCIALS_REFRESH_MINUTES,
            id="tw_financials",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")),
        )
        # 資金費率 8 小時結算、恐慌貪婪與 FRED 皆為日頻，所以半小時抓一次就夠。
        self.scheduler.add_job(
            self.refresh_global_flow,
            "interval",
            minutes=30,
            id="global_flow",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")),
        )
        self.scheduler.add_job(
            self.refresh_sec_filings,
            "interval",
            minutes=SEC_FILINGS_REFRESH_MINUTES,
            id="sec_filings",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")),
        )
        self.scheduler.add_job(
            self.refresh_tw_flow,
            "interval",
            minutes=120,
            id="tw_flow",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")),
        )
        self.scheduler.add_job(
            self.refresh_news,
            "interval",
            minutes=NEWS_REFRESH_MINUTES,
            id="news",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_sentiment,
            "interval",
            minutes=SENTIMENT_REFRESH_MINUTES,
            id="sentiment",
            max_instances=1,
            coalesce=True,
        )
        self.scheduler.add_job(
            self.refresh_events,
            "interval",
            minutes=EVENTS_REFRESH_MINUTES,
            id="events",
            max_instances=1,
            coalesce=True,
            # 開機立刻補一次，否則要空等 10 分鐘才有事件資料
            next_run_time=datetime.now(),
        )
        self.scheduler.add_job(
            self.refresh_world_news,
            "interval",
            minutes=15,
            id="world_news",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(),
        )
        # 每日日報：每 30 分鐘檢查一次，07:00 後當日還沒有日報就自動產生；
        # 已有日報（或 07:00 前）直接跳過，不會重複呼叫模型。
        self.scheduler.add_job(
            self.refresh_daily_report,
            "interval",
            minutes=30,
            id="daily_report",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(ZoneInfo("Asia/Taipei")) + timedelta(seconds=90),
        )
        self.scheduler.add_job(
            self.match_paper_orders,
            "interval",
            seconds=10,
            id="paper_match",
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now() + timedelta(seconds=8),
        )
        self.scheduler.start()
        self._ws_task = asyncio.create_task(self.crypto_ws())
        asyncio.create_task(self._bootstrap())

    async def _bootstrap(self) -> None:
        with contextlib.suppress(Exception):
            await self.twse_realtime()
        if tw_catalog.is_stale():
            with contextlib.suppress(Exception):
                await self.refresh_tw_catalog()
        with contextlib.suppress(Exception):
            await self.crypto_rest()
        # 總覽頁的風向球先抓，不要卡在後面的日線回填（台股日線要數分鐘）
        with contextlib.suppress(Exception):
            await self.refresh_indices()
        with contextlib.suppress(Exception):
            await self.refresh_us()
        with contextlib.suppress(Exception):
            await self.backfill_crypto_daily()
        with contextlib.suppress(Exception):
            await self.backfill_twse_daily()
        with contextlib.suppress(Exception):
            await self.refresh_news()
        with contextlib.suppress(Exception):
            await self.refresh_sentiment()
        with contextlib.suppress(Exception):
            await self.refresh_events()
        with contextlib.suppress(Exception):
            await self.refresh_world_news()
        with contextlib.suppress(Exception):
            await self.refresh_fundamentals()

    async def stop(self) -> None:
        self._stop.set()
        if self.scheduler.running:
            self.scheduler.shutdown(wait=False)
        if self._ws_task:
            self._ws_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await self._ws_task
        await self.client.aclose()
