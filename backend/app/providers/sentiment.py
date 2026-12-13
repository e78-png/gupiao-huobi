"""Stocktwits API v2（免 key）—— 美股社群情緒。

用途：取代原訂的 X（Twitter）貼文（X 需要認證，本輪不做）。
端點：https://api.stocktwits.com/api/2/streams/symbol/{SYMBOL}.json
授權與散布邊界見 docs/LICENSES.md（Stocktwits 服務條款：非個人／商業散布受限，
本專案只在本機顯示並連回原貼文）。
"""
from __future__ import annotations

import asyncio
import hashlib
import html
from datetime import datetime, timedelta, timezone

import httpx

TAIPEI = timezone(timedelta(hours=8))
STREAMS = "https://api.stocktwits.com/api/2/streams/symbol/{symbol}.json"

_BASIC = {"bullish": "bullish", "bearish": "bearish"}


def _sentiment_of(entity: dict | None) -> str:
    if not entity:
        return "neutral"
    basic = (entity.get("basic") or "").strip().lower()
    return _BASIC.get(basic, "neutral")


def parse_messages(payload: dict, symbol: str) -> list[dict]:
    rows: list[dict] = []
    for msg in payload.get("messages") or []:
        body = html.unescape((msg.get("body") or "").strip())
        if not body:
            continue
        created = msg.get("created_at") or ""
        try:
            dt = datetime.fromisoformat(created.replace("Z", "+00:00"))
            ts = int(dt.timestamp() * 1000)
        except Exception:  # noqa: BLE001
            ts = 0
        user = msg.get("user") or {}
        likes = (msg.get("likes") or {}).get("total")
        msg_id = str(msg.get("id") or hashlib.sha1(f"{symbol}{created}{body}".encode()).hexdigest()[:12])
        rows.append(
            {
                "id": msg_id,
                "symbol": symbol.upper(),
                "market": "us",
                "author": user.get("username") or "",
                "sentiment": _sentiment_of(msg.get("entities", {}).get("sentiment")),
                "body": body[:500],
                "likes": int(likes) if likes is not None else 0,
                "created_at": ts,
            }
        )
    return rows


async def fetch_symbol(symbol: str) -> list[dict]:
    url = STREAMS.format(symbol=symbol.upper())
    headers = {"User-Agent": "guba-market/1.0", "Accept": "application/json"}
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        resp = await client.get(url, headers=headers)
        if resp.status_code != 200:
            raise RuntimeError(f"Stocktwits 回 {resp.status_code}")
        payload = resp.json()
    return parse_messages(payload, symbol)


async def fetch_all(symbols: list[str]) -> list[dict]:
    rows: list[dict] = []
    for symbol in symbols:
        try:
            rows.extend(await fetch_symbol(symbol))
        except Exception:  # noqa: BLE001
            continue
    return rows
