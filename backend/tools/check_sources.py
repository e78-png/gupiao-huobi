"""資料源自我檢查：逐一實測各公開來源目前能不能抓到。

部署到外部平台後出口 IP 換了，各來源的可用性會變；
這支腳本可以直接在目標環境跑（例：docker exec <容器> python tools/check_sources.py），
把「這個平台上的這個 IP 能不能抓到哪個來源」如實列出來。

用法（在 backend 目錄）：
    python tools/check_sources.py

輸出格式（每行一個來源）：
    <來源>\t<狀態>\t<細節>
狀態：ok＝抓到；fail＝抓不到（原因寫在細節欄）。
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.net import make_client  # noqa: E402
from app.providers import crypto, gdelt  # noqa: E402
from app.providers import news as news_provider  # noqa: E402
from app.providers import sentiment as sentiment_provider  # noqa: E402
from app.providers import twse, us as us_provider  # noqa: E402


async def probe(name: str, coro) -> None:
    try:
        result = await coro
    except Exception as exc:  # noqa: BLE001
        print(f"{name}\tfail\t{type(exc).__name__}: {exc}"[:280])
        return
    if isinstance(result, tuple):
        items = result[0]
        # 備援鏈回傳 (資料, 實際來源, 失敗原因)；其他回傳 (資料, 說明)。
        detail = result[1] if len(result) >= 3 else result[-1]
        errors = result[-1] if len(result) >= 3 else ""
        count = len(items) if hasattr(items, "__len__") else 0
        tail = f"；{errors}" if errors else ""
        print(f"{name}\tok\t{count} 筆；來源 {detail}{tail}"[:280])
    elif isinstance(result, list):
        print(f"{name}\tok\t{len(result)} 筆"[:280])
    else:
        print(f"{name}\tok\t{str(result)[:220]}"[:280])


async def main() -> None:
    client = make_client()
    print("== 各公開來源實測（同一組 HTTP 設定）==")

    await probe(
        "twse_realtime(mis.twse.com.tw)",
        twse.fetch_realtime(client, [{"code": "2330", "market": "tse"}]),
    )
    await probe(
        "twse_daily(www.twse.com.tw)",
        twse.fetch_daily(client, "2308", months=1),
    )
    await probe("us_daily(yfinance)", us_provider.fetch_daily("AAPL", months=1))
    await probe("news_rss(9 來源)", news_provider.fetch_all())
    await probe(
        "sentiment(stocktwits)",
        sentiment_provider.fetch_all(["AAPL", "MSFT", "NVDA"]),
    )
    await probe(
        "events(gdelt)",
        gdelt.fetch_events(query="economy", maxrecords=10),
    )
    await probe(
        "crypto_klines(備援鏈)",
        crypto.fetch_klines(client, "BTCUSDT", "1d", 30),
    )
    await probe(
        "crypto_quotes(備援鏈)",
        crypto.fetch_quotes(client, ["BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT"]),
    )

    print("== 加密端點逐個狀態（看備援鏈最後用到哪一家）==")
    for name, url in (
        ("api.binance.com", "https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT"),
        (
            "data-api.binance.vision",
            "https://data-api.binance.vision/api/v3/ticker/24hr?symbol=BTCUSDT",
        ),
        ("api.kraken.com", "https://api.kraken.com/0/public/Ticker?pair=XBTUSD"),
        (
            "api.exchange.coinbase.com",
            "https://api.exchange.coinbase.com/products/BTC-USD/ticker",
        ),
        (
            "api.coingecko.com",
            "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd",
        ),
        (
            "api.bybit.com",
            "https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT",
        ),
        ("www.okx.com", "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT"),
    ):
        try:
            resp = await client.get(url)
            print(f"{name}\t{resp.status_code}\t{len(resp.text)} bytes"[:280])
        except Exception as exc:  # noqa: BLE001
            print(f"{name}\tfail\t{type(exc).__name__}: {exc}"[:280])

    await client.aclose()


asyncio.run(main())
