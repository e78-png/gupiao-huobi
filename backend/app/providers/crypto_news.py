"""加密貨幣新聞（Cointelegraph／Decrypt RSS，免 key）。

GDELT 的 GKG 事件表完全沒有加密貨幣事件（實測整個切片 0 筆含
crypto/bitcoin 字樣），doc API 對這個 IP 又是硬節流，所以 crypto
分類改走兩家加密媒體的 RSS。
"""
from __future__ import annotations

import hashlib
import html
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime

import httpx

FEEDS = (
    "https://cointelegraph.com/rss",
    "https://decrypt.co/feed",
)

_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) guba-market/1.0"}
_TAG = re.compile(r"<[^>]+>")


def _text(block: str, tag: str) -> str:
    m = re.search(rf"<{tag}[^>]*>(.*?)</{tag}>", block, re.S | re.I)
    return html.unescape(_TAG.sub("", m.group(1))).strip() if m else ""


def parse_feed(payload: str) -> list[dict]:
    rows: list[dict] = []
    for block in re.findall(r"<item[\s>].*?</item>", payload, re.S | re.I):
        title = _text(block, "title")
        link = _text(block, "link")
        if not title or not link:
            continue
        published_at = None
        raw_date = _text(block, "pubDate")
        if raw_date:
            try:
                published_at = int(parsedate_to_datetime(raw_date).timestamp() * 1000)
            except Exception:  # noqa: BLE001
                published_at = None
        rows.append(
            {
                "id": hashlib.sha1(link.encode("utf-8")).hexdigest()[:16],
                "query": "crypto",
                "country": "",
                "country_name": "",
                "lat": None,
                "lon": None,
                "title": title[:300],
                "link": link,
                "published_at": published_at,
            }
        )
    return rows


async def fetch_crypto_events(limit: int = 60) -> list[dict]:
    """抓兩家加密媒體的最新新聞，回 GDELT events 同格式的列。"""
    rows: list[dict] = []
    seen: set[str] = set()
    async with httpx.AsyncClient(timeout=25.0, follow_redirects=True, headers=_UA) as client:
        for url in FEEDS:
            try:
                resp = await client.get(url)
                resp.raise_for_status()
            except Exception:  # noqa: BLE001
                continue
            for row in parse_feed(resp.text):
                if row["id"] in seen:
                    continue
                seen.add(row["id"])
                rows.append(row)
    rows.sort(key=lambda r: r["published_at"] or 0, reverse=True)
    return rows[:limit]
