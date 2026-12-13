"""資料源自我檢查：確認 TWSE／Binance 端點仍可用並印出重新導向鏈。

用法（在本檔所在 repo 的 backend 目錄）：
    python tools/check_sources.py
"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.net import make_client  # noqa: E402
from app.providers import binance, twse  # noqa: E402


async def main() -> None:
    client = make_client()
    print("== mis.twse.com.tw 即時 ==")
    try:
        rows = await twse.fetch_realtime(client, [{"code": "2330", "market": "tse"}])
        print(rows)
    except Exception as exc:
        print("FAIL", repr(exc))

    print("== www.twse.com.tw 日線（重新導向鏈）==")
    try:
        resp = await client.get(
            twse.TWSE_DAILY_URL,
            params={"response": "json", "date": "20261001", "stockNo": "2308"},
        )
        print("status", resp.status_code)
        for hop in resp.history:
            print("  hop:", hop.status_code, hop.request.url, "->", hop.headers.get("location"))
        print("body:", resp.text[:120])
    except Exception as exc:
        print("FAIL", repr(exc))

    print("== Binance 24hr ==")
    try:
        rows = await binance.fetch_24hr(client, ["BTCUSDT"])
        print(rows)
    except Exception as exc:
        print("FAIL", repr(exc))

    await client.aclose()


asyncio.run(main())
