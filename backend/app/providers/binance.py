"""加密貨幣資料源：Binance REST（K 線與 24hr 快照）＋ WebSocket（真即時 tick）。"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Awaitable, Callable

import httpx

from ..config import BINANCE_REST, BINANCE_WS

log = logging.getLogger("market.binance")

# 回呼是 async：寫 SQLite ＋ 廣播 SSE 都在 event loop 上做
QuoteCallback = Callable[[dict], Awaitable[None]]


def _f(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


async def fetch_24hr(client: httpx.AsyncClient, symbols: list[str]) -> list[dict]:
    if not symbols:
        return []
    raw = json.dumps(symbols, separators=(",", ":"))
    resp = await client.get(f"{BINANCE_REST}/api/v3/ticker/24hr", params={"symbols": raw})
    if resp.status_code != 200:
        # 批次端點被拒時，逐檔抓取（次數少、節流）
        out: list[dict] = []
        for symbol in symbols:
            try:
                single = await client.get(
                    f"{BINANCE_REST}/api/v3/ticker/24hr", params={"symbol": symbol}
                )
                if single.status_code == 200:
                    payload = single.json()
                    if isinstance(payload, dict):
                        out.append(_to_quote(payload))
            except Exception:
                continue
            await asyncio.sleep(0.25)
        return [q for q in out if q]
    payload = resp.json()
    if not isinstance(payload, list):
        payload = [payload]
    return [_to_quote(item) for item in payload]


def _to_quote(item: dict) -> dict:
    last = _f(item.get("lastPrice"))
    prev = _f(item.get("prevClosePrice")) or _f(item.get("openPrice"))
    change = _f(item.get("priceChange"))
    pct = _f(item.get("priceChangePercent"))
    return {
        "symbol": item.get("symbol"),
        "market": "crypto",
        "name": item.get("symbol"),
        "price": last,
        "prev_close": prev,
        "change": change,
        "change_pct": pct,
        "open": _f(item.get("openPrice")),
        "high": _f(item.get("highPrice")),
        "low": _f(item.get("lowPrice")),
        "volume": _f(item.get("volume")),
        "turnover": _f(item.get("quoteVolume")),
        "ts": int(item.get("closeTime") or 0) or None,
        "source": "binance.rest",
    }


async def fetch_klines(
    client: httpx.AsyncClient, symbol: str, interval: str, limit: int = 300
) -> list[dict]:
    resp = await client.get(
        f"{BINANCE_REST}/api/v3/klines",
        params={"symbol": symbol, "interval": interval, "limit": limit},
    )
    resp.raise_for_status()
    bars = []
    for row in resp.json():
        bars.append(
            {
                "ts": int(row[0]),
                "open": _f(row[1]),
                "high": _f(row[2]),
                "low": _f(row[3]),
                "close": _f(row[4]),
                "volume": _f(row[5]),
            }
        )
    return bars


async def stream_tickers(symbols: list[str], on_quote: QuoteCallback, stop: asyncio.Event) -> None:
    """Binance 合併串流訂閱（<symbol>@ticker），持續回推即時價格。"""
    if not symbols:
        return
    import websockets

    streams = "/".join(f"{s.lower()}@ticker" for s in symbols)
    url = f"{BINANCE_WS}?streams={streams}"
    last_emit: dict[str, float] = {}
    while not stop.is_set():
        try:
            async with websockets.connect(url, ping_interval=20, ping_timeout=20, max_queue=64) as ws:
                while not stop.is_set():
                    raw = await asyncio.wait_for(ws.recv(), timeout=45)
                    payload = json.loads(raw)
                    data = payload.get("data") or payload
                    symbol = data.get("s")
                    price = _f(data.get("c"))
                    if not symbol or price is None:
                        continue
                    prev = _f(data.get("x"))
                    change = round(price - prev, 8) if prev is not None else None
                    pct = round(change / prev * 100, 4) if prev else None
                    now = time.monotonic()
                    if now - last_emit.get(symbol, 0) < 1.0:
                        continue
                    last_emit[symbol] = now
                    await on_quote(
                        {
                            "symbol": symbol,
                            "market": "crypto",
                            "name": symbol,
                            "price": price,
                            "prev_close": prev,
                            "change": change,
                            "change_pct": pct,
                            "open": _f(data.get("o")),
                            "high": _f(data.get("h")),
                            "low": _f(data.get("l")),
                            "volume": _f(data.get("v")),
                            "turnover": _f(data.get("q")),
                            "ts": int(data.get("E") or 0) or None,
                            "source": "binance.ws",
                        }
                    )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("binance websocket error, reconnect in 3s: %r", exc)
            await asyncio.sleep(3)
