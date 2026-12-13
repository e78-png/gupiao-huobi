"""加密貨幣資料源的多來源備援。

不同的部署平台會給不同的出口 IP，各來源對雲端 IP 的待遇不一樣，
所以這裡把「免 key 的公開來源」排成一條備援鏈，逐個試到有資料為止。

2026-12-13 實測（同一支程式、兩種出口 IP）：

| 來源 | 本機（住宅 IP） | GitHub Actions runner（雲端 IP） |
|---|---|---|
| api.binance.com | 200 | **451（restricted location，被擋）** |
| data-api.binance.vision | 200 | 200 |
| api.kraken.com | 200 | 200 |
| api.exchange.coinbase.com | 200 | 200 |
| api.coingecko.com | 200 | 200 |
| api.bybit.com | — | **403（CloudFront 依國家封鎖）** |
| www.okx.com/api/v5 | — | 200 |

規則：每個來源各自 try；全部失敗就回報原因，**不以任何假資料頂替**。
回傳的每一筆都帶 source（實際使用的 host），介面會照實顯示。
"""
from __future__ import annotations

import json
import logging

import httpx

from . import binance

log = logging.getLogger("market.crypto")

KRAKEN_PAIR = {
    "BTCUSDT": "XBTUSD",
    "ETHUSDT": "ETHUSD",
    "BNBUSDT": "BNBUSD",
    "SOLUSDT": "SOLUSD",
}

COINBASE_PRODUCT = {
    "BTCUSDT": "BTC-USD",
    "ETHUSDT": "ETH-USD",
    "BNBUSDT": "BNB-USD",
    "SOLUSDT": "SOL-USD",
}

COINGECKO_ID = {
    "BTCUSDT": "bitcoin",
    "ETHUSDT": "ethereum",
    "BNBUSDT": "binancecoin",
    "SOLUSDT": "solana",
}


def _f(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


async def _get_json(client: httpx.AsyncClient, url: str, params: dict | None = None):
    resp = await client.get(url, params=params)
    if resp.status_code != 200:
        raise RuntimeError("HTTP " + str(resp.status_code))
    return resp.json()


async def _kraken_quotes(
    client: httpx.AsyncClient, symbols: list[str]
) -> list[dict]:
    pairs = [KRAKEN_PAIR[s] for s in symbols if s in KRAKEN_PAIR]
    if not pairs:
        return []
    payload = await _get_json(
        client, "https://api.kraken.com/0/public/Ticker", {"pair": ",".join(pairs)}
    )
    if payload.get("error"):
        raise RuntimeError("；".join(payload["error"]))
    result = payload.get("result") or {}
    reverse = {v.upper(): k for k, v in KRAKEN_PAIR.items()}
    out: list[dict] = []
    for pair, row in result.items():
        symbol = reverse.get(pair.upper())
        if not symbol:
            continue
        last = _f((row.get("c") or [None])[0])
        open_price = _f(row.get("o"))
        change = last - open_price if last is not None and open_price is not None else None
        out.append(
            {
                "symbol": symbol,
                "market": "crypto",
                "name": symbol,
                "price": last,
                "prev_close": open_price,
                "change": change,
                "change_pct": (change / open_price * 100) if change is not None and open_price else None,
                "open": open_price,
                "high": _f((row.get("h") or [None])[1]),
                "low": _f((row.get("l") or [None])[1]),
                "volume": _f((row.get("v") or [None])[1]),
                "turnover": None,
                "ts": None,
                "source": "api.kraken.com",
            }
        )
    return out


async def _coinbase_quotes(
    client: httpx.AsyncClient, symbols: list[str]
) -> list[dict]:
    out: list[dict] = []
    for symbol in symbols:
        product = COINBASE_PRODUCT.get(symbol)
        if not product:
            continue
        payload = await _get_json(
            client, "https://api.exchange.coinbase.com/products/" + product + "/ticker"
        )
        last = _f(payload.get("price"))
        open_price = _f(payload.get("open"))
        change = last - open_price if last is not None and open_price is not None else None
        out.append(
            {
                "symbol": symbol,
                "market": "crypto",
                "name": symbol,
                "price": last,
                "prev_close": open_price,
                "change": change,
                "change_pct": (change / open_price * 100) if change is not None and open_price else None,
                "open": open_price,
                "high": None,
                "low": None,
                "volume": _f(payload.get("volume")),
                "turnover": None,
                "ts": None,
                "source": "api.exchange.coinbase.com",
            }
        )
    return out


async def _coingecko_quotes(
    client: httpx.AsyncClient, symbols: list[str]
) -> list[dict]:
    ids = [COINGECKO_ID[s] for s in symbols if s in COINGECKO_ID]
    if not ids:
        return []
    payload = await _get_json(
        client,
        "https://api.coingecko.com/api/v3/simple/price",
        {
            "ids": ",".join(ids),
            "vs_currencies": "usd",
            "include_24hr_change": "true",
        },
    )
    out: list[dict] = []
    for symbol in symbols:
        coin_id = COINGECKO_ID.get(symbol)
        if not coin_id or coin_id not in payload:
            continue
        row = payload[coin_id]
        price = _f(row.get("usd"))
        pct = _f(row.get("usd_24h_change"))
        prev = price / (1 + pct / 100) if price is not None and pct is not None else None
        out.append(
            {
                "symbol": symbol,
                "market": "crypto",
                "name": symbol,
                "price": price,
                "prev_close": prev,
                "change": (price - prev) if price is not None and prev is not None else None,
                "change_pct": pct,
                "open": None,
                "high": None,
                "low": None,
                "volume": None,
                "turnover": None,
                "ts": None,
                "source": "api.coingecko.com",
            }
        )
    return out


async def fetch_quotes(
    client: httpx.AsyncClient, symbols: list[str]
) -> tuple[list[dict], str, list[str]]:
    """抓加密報價；回傳 (報價, 實際來源, 各來源的失敗原因)。"""
    errors: list[str] = []

    rows = await binance.fetch_24hr(client, symbols)
    if rows:
        return rows, rows[0].get("source", "binance"), errors

    for name, runner in (
        ("api.kraken.com", _kraken_quotes),
        ("api.exchange.coinbase.com", _coinbase_quotes),
        ("api.coingecko.com", _coingecko_quotes),
    ):
        try:
            got = await runner(client, symbols)
        except Exception as exc:  # noqa: BLE001
            errors.append(name + "：" + type(exc).__name__)
            continue
        if got:
            return got, name, errors
        errors.append(name + "：沒有回傳資料")
    return [], "", errors


async def _kraken_klines(
    client: httpx.AsyncClient, symbol: str, limit: int
) -> list[dict]:
    pair = KRAKEN_PAIR.get(symbol)
    if not pair:
        raise RuntimeError("Kraken 沒有這個交易對")
    payload = await _get_json(
        client, "https://api.kraken.com/0/public/OHLC", {"pair": pair, "interval": 1440}
    )
    if payload.get("error"):
        raise RuntimeError("；".join(payload["error"]))
    result = payload.get("result") or {}
    rows = []
    for key, value in result.items():
        if key == "last" or not isinstance(value, list):
            continue
        for row in value:
            rows.append(
                {
                    "ts": int(row[0]) * 1000,
                    "open": _f(row[1]),
                    "high": _f(row[2]),
                    "low": _f(row[3]),
                    "close": _f(row[4]),
                    "volume": _f(row[6]),
                }
            )
    rows.sort(key=lambda item: item["ts"])
    return rows[-limit:]


async def _coinbase_klines(
    client: httpx.AsyncClient, symbol: str, limit: int
) -> list[dict]:
    product = COINBASE_PRODUCT.get(symbol)
    if not product:
        raise RuntimeError("Coinbase 沒有這個商品")
    payload = await _get_json(
        client,
        "https://api.exchange.coinbase.com/products/" + product + "/candles",
        {"granularity": 86400},
    )
    rows = []
    for row in payload:
        rows.append(
            {
                "ts": int(row[0]) * 1000,
                "open": _f(row[4]),
                "high": _f(row[2]),
                "low": _f(row[3]),
                "close": _f(row[4]),
                "volume": _f(row[5]),
            }
        )
    rows.sort(key=lambda item: item["ts"])
    return rows[-limit:]


async def fetch_klines(
    client: httpx.AsyncClient, symbol: str, interval: str, limit: int = 300
) -> tuple[list[dict], str, list[str]]:
    """抓加密 K 線；回傳 (K 線, 實際來源, 各來源的失敗原因)。"""
    errors: list[str] = []
    try:
        bars = await binance.fetch_klines(client, symbol, interval, limit)
        if bars:
            return bars, binance.rest_host(), errors
        errors.append("binance：沒有回傳資料")
    except Exception as exc:  # noqa: BLE001
        errors.append("binance：" + type(exc).__name__)

    for name, runner in (
        ("api.kraken.com", _kraken_klines),
        ("api.exchange.coinbase.com", _coinbase_klines),
    ):
        try:
            got = await runner(client, symbol, limit)
        except Exception as exc:  # noqa: BLE001
            errors.append(name + "：" + type(exc).__name__)
            continue
        if got:
            return got, name, errors
        errors.append(name + "：沒有回傳資料")
    return [], "", errors
