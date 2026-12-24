"""國外／美國新聞聚合（signal-brief 的 120 個 feed）。

來源清單 vendored 自 ChengTang1205/signal-brief（MIT），已分好
13 個類別與權重。原本只抓 GDELT 的 economy 一類，多樣性不足。

RSS 用標準庫 xml.etree 解析而不是正則：signal-brief 的清單裡有 Atom
（只有 <entry>／<link href>），正則版會整批漏掉。
"""
from __future__ import annotations

import asyncio
import hashlib
import html
import json
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from xml.etree import ElementTree

import httpx

FEEDS_FILE = Path(__file__).resolve().parent.parent / "data" / "feeds.json"

_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) guba-market/1.0"}
_TAG = re.compile(r"<[^>]+>")
# 一次打 120 個站會被自家線路打爆，也没必要
_CONCURRENCY = 12
_TIMEOUT = 20.0
_MAX_BYTES = 4_000_000
_DOCTYPE = re.compile(r"<!\s*(DOCTYPE|ENTITY)", re.I)


def load_feeds() -> list[dict]:
    """讀 vendored 清單。清單壞掉就回空，不要讓整個排程掛掉。"""
    try:
        data = json.loads(FEEDS_FILE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    return data.get("feeds") or []


def _strip(value: str | None) -> str:
    if not value:
        return ""
    # RSS 描述常是整段 HTML，先砍 script/style 免得內容混進標題
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", value, flags=re.S | re.I)
    return html.unescape(_TAG.sub(" ", text)).strip()


def _parse_rfc822(raw: str) -> int | None:
    try:
        return int(parsedate_to_datetime(raw).timestamp() * 1000)
    except Exception:  # noqa: BLE001
        return None


def _parse_iso(raw: str) -> int | None:
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:  # noqa: BLE001
        return None


def _local(tag: str) -> str:
    """去掉 Atom/RSS 的命名空間前綴，只留 local name。"""
    return tag.rsplit("}", 1)[-1].lower()


def parse_feed(payload: str, feed: dict) -> list[dict]:
    """解析 RSS 2.0 或 Atom，回 world_news 列。"""
    # feed 是外部不可信輸入，ElementTree 會展開內部實體（billion laughs）。
    # 正常 RSS/Atom 不會有 DOCTYPE 或 ENTITY，看到就擋掉。
    if _DOCTYPE.search(payload[:4096]):
        return []
    try:
        root = ElementTree.fromstring(payload)
    except ElementTree.ParseError:
        return []

    rows: list[dict] = []
    for node in root.iter():
        name = _local(node.tag)
        if name not in ("item", "entry"):
            continue

        title = ""
        link = ""
        published = None
        summary = ""
        source_name = feed.get("name", "")

        for child in node:
            cname = _local(child.tag)
            if cname == "title":
                title = _strip(child.text)
            elif cname == "link":
                # RSS 是 <link>url</link>，Atom 是 <link href="..."/>
                href = child.attrib.get("href") or ""
                rel = child.attrib.get("rel", "alternate")
                if href and rel in ("alternate", ""):
                    link = href.strip()
                elif not href:
                    link = _strip(child.text)
            elif cname in ("pubdate", "published", "updated", "date"):
                raw = _strip(child.text)
                if raw:
                    published = _parse_rfc822(raw) or _parse_iso(raw)
            elif cname in ("description", "summary", "content"):
                if not summary:
                    summary = _strip(child.text)[:400]
            elif cname in ("source",):
                cand = _strip(child.text) or child.attrib.get("url", "")
                if cand:
                    source_name = cand

        if not title or not link:
            continue

        title = _strip_site_suffix(title, source_name)
        if not title:
            continue

        rows.append(
            {
                "id": hashlib.sha1(link.encode("utf-8")).hexdigest()[:16],
                "title": title[:300],
                "link": link,
                "summary": summary,
                "source": source_name[:120],
                "category": feed.get("category", "world"),
                "weight": float(feed.get("weight") or 1.0),
                "style": feed.get("style", "flash"),
                "lang": "en",
                "published_at": published,
            }
        )
    return rows


_SITE_SUFFIX = re.compile(r"\s*[-–—|]\s*[^-–—|]{2,24}\s*$")


def _strip_site_suffix(title: str, source: str) -> str:
    """去掉標題尾巴的站名。

    Sina Sports 的 item title 是「庫里：二三節我狀態不佳 - Sina Sports」，
    而來源名本來就單獨顯示在便條紙下方，留著會重覆兩次。
    """
    stripped = title.strip()
    if source and stripped.lower().endswith(source.lower()):
        return stripped[: -len(source)].strip(" -–—|")
    match = _SITE_SUFFIX.search(stripped)
    if match and len(stripped) - match.start() > 8:
        return stripped[: match.start()].strip()
    return stripped


def _rank(row: dict) -> tuple:
    """高權重來源＋新的新聞排前面。"""
    return (row.get("weight") or 1.0, (row.get("published_at") or 0) / 1e12)


def _balance(rows: list[dict], limit: int, per_source: int = 8) -> list[dict]:
    """每個來源最多幾則，再按類別輪詢 interleaving。

    只按「權重＋新」排序會被高發文量的站洗版——實測 240 裡有 108 則
    是新浪體育。類別輪詢讓 13 類都有位置，單來源上限避免同站佔滿。
    """
    by_source: dict[str, int] = {}
    filtered: list[dict] = []
    for row in sorted(rows, key=_rank, reverse=True):
        key = row.get("source") or row["link"]
        if by_source.get(key, 0) >= per_source:
            continue
        by_source[key] = by_source.get(key, 0) + 1
        filtered.append(row)

    by_category: dict[str, list[dict]] = {}
    for row in filtered:
        by_category.setdefault(row.get("category", "world"), []).append(row)

    picked: list[dict] = []
    for rank, row in enumerate(_interleave(by_category)):
        picked.append(row)
        if len(picked) >= limit:
            break
    return picked


def _interleave(groups: dict[str, list[dict]]):
    """各類別取第 N 則輪流吐，權重高的類別先吐。"""
    keys = sorted(groups, key=lambda k: -max((r.get("weight") or 1.0) for r in groups[k]))
    index = 0
    while True:
        emitted = False
        for key in keys:
            bucket = groups[key]
            if index < len(bucket):
                yield bucket[index]
                emitted = True
        if not emitted:
            return
        index += 1


async def fetch_world_news(limit: int = 240, max_age_hours: int = 48) -> list[dict]:
    """平行抓全部 feed，去重、按權重與新舊排序。"""
    feeds = load_feeds()
    if not feeds:
        return []

    cutoff = (datetime.now(timezone.utc).timestamp() - max_age_hours * 3600) * 1000
    sem = asyncio.Semaphore(_CONCURRENCY)

    async def one(client: httpx.AsyncClient, feed: dict) -> list[dict]:
        async with sem:
            try:
                resp = await client.get(feed["url"])
                resp.raise_for_status()
            except Exception:  # noqa: BLE001
                return []
            if len(resp.content) > _MAX_BYTES:
                return []
            return parse_feed(resp.text, feed)

    async with httpx.AsyncClient(
        timeout=_TIMEOUT, follow_redirects=True, headers=_UA
    ) as client:
        batches = await asyncio.gather(*(one(client, f) for f in feeds))

    rows: list[dict] = []
    seen: set[str] = set()
    for batch in batches:
        for row in batch:
            if row["id"] in seen:
                continue
            if row.get("published_at") and row["published_at"] < cutoff:
                continue
            seen.add(row["id"])
            rows.append(row)

    rows.sort(key=_rank, reverse=True)
    return _balance(rows, limit)


def categories() -> list[dict]:
    """清單裡實際有的類別與來源數，給前端選單用。"""
    counts: dict[str, int] = {}
    for feed in load_feeds():
        key = feed.get("category", "world")
        counts[key] = counts.get(key, 0) + 1
    return [{"category": k, "feeds": v} for k, v in sorted(counts.items())]