"""新聞 RSS 擷取。

台股：鉅亨（headline／tw_stock）、MoneyDJ（即時／財經）、中央社財經、Yahoo 股市。
美股：CNBC、MarketWatch、Investing.com。

**紅線**：不使用 Google News RSS、不使用 Yahoo Finance RSS（授權文字與 robots.txt
禁止非個人使用）。Yahoo 股市（tw.stock.yahoo.com）是使用者指定的台股來源，
與被排除的 finance.yahoo.com 是不同站台，兩者都要在文件裡說清楚。

只保留：標題、摘要（去 HTML）、來源、發布時間、原文連結。**不存全文。**
"""
from __future__ import annotations

import asyncio
import hashlib
import html
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime

import httpx

from ..config import USER_AGENT

TAIPEI = timezone(timedelta(hours=8))

FEEDS: list[dict[str, str]] = [
    {"market": "tw", "source": "鉅亨", "url": "https://news.cnyes.com/rss/v1/news/category/headline"},
    {"market": "tw", "source": "鉅亨台股", "url": "https://news.cnyes.com/rss/v1/news/category/tw_stock"},
    {"market": "tw", "source": "MoneyDJ 即時新聞", "url": "https://www.moneydj.com/KMDJ/RssCenter.aspx?svc=NR&fno=1&arg=MB010000"},
    {"market": "tw", "source": "MoneyDJ 財經新聞", "url": "https://www.moneydj.com/kmdj/rsscenter.aspx?svc=NW&fno=1&arg=X0000000"},
    {"market": "tw", "source": "中央社財經", "url": "https://feeds.feedburner.com/rsscna/finance?format=xml"},
    {"market": "tw", "source": "Yahoo 股市", "url": "https://tw.stock.yahoo.com/rss?category=twstock"},
    {"market": "us", "source": "CNBC", "url": "https://www.cnbc.com/id/100003114/device/rss/rss.html"},
    {"market": "us", "source": "MarketWatch", "url": "https://feeds.content.dowjones.io/public/rss/mw_topstories"},
    {"market": "us", "source": "Investing.com", "url": "https://www.investing.com/rss/news.rss"},
]

_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def strip_html(raw: str | None) -> str:
    if not raw:
        return ""
    text = html.unescape(raw)
    text = _TAG_RE.sub(" ", text)
    return _WS_RE.sub(" ", text).strip()


def _text(node: ET.Element | None) -> str:
    if node is None:
        return ""
    return (node.text or "").strip()


def _parse_date(raw: str) -> int | None:
    if not raw:
        return None
    raw = raw.strip()
    try:
        dt = parsedate_to_datetime(raw)
        if dt is not None:
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
            return int(dt.timestamp() * 1000)
    except Exception:  # noqa: BLE001
        pass
    for fmt in ("%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(raw, fmt)
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=TAIPEI)
            return int(dt.timestamp() * 1000)
        except Exception:  # noqa: BLE001
            continue
    return None


def parse_feed(xml_text: str, market: str, source: str) -> list[dict]:
    """解析 RSS 2.0 / Atom，回傳新聞列（不含全文）。"""
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return []

    items = root.findall(".//item")
    if not items:
        items = root.findall(".//{http://www.w3.org/2005/Atom}entry")

    rows: list[dict] = []
    for item in items:
        title = _text(item.find("title")) or _text(item.find("{http://www.w3.org/2005/Atom}title"))
        if not title:
            continue
        link = _text(item.find("link"))
        if not link:
            link = _text(item.find("{http://www.w3.org/2005/Atom}link")) or (
                item.find("{http://www.w3.org/2005/Atom}link").get("href", "")
                if item.find("{http://www.w3.org/2005/Atom}link") is not None
                else ""
            )
        desc = _text(item.find("description")) or _text(item.find("{http://www.w3.org/2005/Atom}summary"))
        published = (
            _text(item.find("pubDate"))
            or _text(item.find("{http://purl.org/dc/elements/1.1/}date"))
            or _text(item.find("{http://www.w3.org/2005/Atom}published"))
            or _text(item.find("{http://www.w3.org/2005/Atom}updated"))
        )
        summary = strip_html(desc)[:300]
        rows.append(
            {
                "id": hashlib.sha1((link or title).encode("utf-8")).hexdigest()[:16],
                "market": market,
                "source": source,
                "title": title[:300],
                "summary": summary,
                "link": link,
                "published_at": _parse_date(published),
            }
        )
    return rows


async def fetch_feed(client: httpx.AsyncClient, feed: dict[str, str]) -> list[dict]:
    """抓單一 RSS。

    標頭刻意用瀏覽器型 Accept：CNBC 的 CDN 對 application/rss+xml 這種 Accept
    會直接回 403（實測），改成 */* 才會放行。
    """
    headers = {
        "Accept": "*/*",
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
    }
    for attempt in range(2):
        try:
            resp = await client.get(feed["url"], headers=headers)
            resp.raise_for_status()
            rows = parse_feed(resp.text, feed["market"], feed["source"])
            if rows:
                return rows
        except Exception:  # noqa: BLE001
            pass
        if attempt == 0:
            await asyncio.sleep(2.0)  # CDN 偶發 403/404，重試一次
    return []


async def fetch_all() -> list[dict]:
    """抓所有 RSS；單一來源失敗不影響其他來源。

    必須帶瀏覽器型 User-Agent：CNBC／Yahoo 股市的 CDN 會擋掉預設的
    python-httpx UA（實測回 403／空回應）。
    """
    rows: list[dict] = []
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "*/*",
        "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
    }
    async with httpx.AsyncClient(
        timeout=25.0, follow_redirects=True, headers=headers
    ) as client:
        for feed in FEEDS:
            rows.extend(await fetch_feed(client, feed))
    return rows
