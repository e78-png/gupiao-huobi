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
import os
from datetime import datetime, timedelta, timezone

import httpx

TAIPEI = timezone(timedelta(hours=8))
STREAMS = "https://api.stocktwits.com/api/2/streams/symbol/{symbol}.json"

_BASIC = {"bullish": "bullish", "bearish": "bearish"}
UA = "guba-market/1.0"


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
                "source": "stocktwits",
                "link": f"https://stocktwits.com/{user.get('username')}/message/{msg_id}",
            }
        )
    return rows


_HEADERS = {"User-Agent": "guba-market/1.0", "Accept": "application/json"}


async def fetch_symbol(symbol: str) -> list[dict]:
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        return await _fetch_symbol_with_client(client, symbol)


async def _fetch_symbol_with_client(client: httpx.AsyncClient, symbol: str) -> list[dict]:
    url = STREAMS.format(symbol=symbol.upper())
    resp = await client.get(url, headers=_HEADERS)
    if resp.status_code != 200:
        raise RuntimeError(f"Stocktwits 回 {resp.status_code}")
    return parse_messages(resp.json(), symbol)


async def fetch_all_with_stats(
    symbols: list[str], concurrency: int = 4
) -> tuple[list[dict], dict]:
    """並行抓取所有美股 Stocktwits 貼文；回傳 (貼文, 成功／失敗統計)。

    單檔失敗（例如罕見代號 404 或暫時 429）只記在統計，不影響其他標的。
    """
    unique = list(dict.fromkeys(str(s).strip().upper() for s in symbols if str(s).strip()))
    stats: dict = {"requested": len(unique), "ok": 0, "failed": 0, "errors": []}
    if not unique:
        return [], stats
    sem = asyncio.Semaphore(max(1, concurrency))
    reddit_enabled = _reddit_config() is not None

    async def one(client: httpx.AsyncClient, symbol: str) -> tuple[list[dict], bool, str | None]:
        async with sem:
            local: list[dict] = []
            ok = False
            error: str | None = None
            try:
                local.extend(await _fetch_symbol_with_client(client, symbol))
                ok = True
            except Exception as exc:  # noqa: BLE001
                error = f"{symbol}: {type(exc).__name__}: {exc}"
            if reddit_enabled:
                try:
                    local.extend(await fetch_reddit(symbol))
                except Exception:  # noqa: BLE001
                    pass
            return local, ok, error

    rows: list[dict] = []
    async with httpx.AsyncClient(
        timeout=20.0,
        follow_redirects=True,
        limits=httpx.Limits(max_connections=max(4, concurrency * 2)),
    ) as client:
        results = await asyncio.gather(*(one(client, symbol) for symbol in unique))
    for local, ok, error in results:
        rows.extend(local)
        if ok:
            stats["ok"] += 1
        else:
            stats["failed"] += 1
            if error and len(stats["errors"]) < 8:
                stats["errors"].append(error)
    return rows, stats


async def fetch_all(symbols: list[str]) -> list[dict]:
    rows, _stats = await fetch_all_with_stats(symbols)
    return rows


# ---------------------------------------------------------------------------
# Reddit（需要 OAuth -app 認證）
#
# 實測這個 IP 對 reddit.com 的 .json 端點直接回 403、rss 回 429，
# 匿名路線全死。所以走標準的 client-credentials OAuth：
#   REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET / REDDIT_USER_AGENT
# 沒設这三個環境變數就自動跳過，情緒只剩 Stocktwits——不報錯、不中斷排程。
# ---------------------------------------------------------------------------

REDDIT_TOKEN_URL = "https://www.reddit.com/api/v1/access_token"
REDDIT_SEARCH_URL = "https://oauth.reddit.com/r/{sub}/search"
REDDIT_SUBREDDITS = ("wallstreetbets", "stocks", "investing")

_BULLISH = (
    "bull", "calls", "moon", "buy", "long", "rip", "breakout", "beat",
    "surge", "rally", "gains", "accumulate", "buy the dip",
)
_BEARISH = (
    "bear", "puts", "dump", "sell", "short", "crash", "miss", "plunge",
    "baghold", "sell the news", "overvalued", "halt",
)


def _reddit_config() -> tuple[str, str, str] | None:
    """讀 Reddit OAuth 設定；沒設齊就回傳 None（代表這個來源不啟用）。"""
    client_id = os.environ.get("REDDIT_CLIENT_ID", "").strip()
    secret = os.environ.get("REDDIT_CLIENT_SECRET", "").strip()
    agent = os.environ.get("REDDIT_USER_AGENT", "").strip() or "guba-market/1.0"
    if not client_id or not secret:
        return None
    return client_id, secret, agent


def reddit_sentiment(text: str, score: int) -> str:
    """Reddit 沒有原生情緒標記，用關鍵詞 lexicon ＋ 推文分數粗估。

    分數只在兩邊都沒命中時當 tiebreaker：高分偏多、負分偏空。
    """
    lowered = f" {text.lower()} "
    bull = sum(1 for k in _BULLISH if k in lowered)
    bear = sum(1 for k in _BEARISH if k in lowered)
    if bull > bear:
        return "bullish"
    if bear > bull:
        return "bearish"
    if score >= 5:
        return "bullish"
    if score <= -5:
        return "bearish"
    return "neutral"


async def _reddit_token(client: httpx.AsyncClient, client_id: str, secret: str) -> str:
    resp = await client.post(
        REDDIT_TOKEN_URL,
        auth=(client_id, secret),
        data={"grant_type": "client_credentials"},
        headers={"User-Agent": UA},
    )
    resp.raise_for_status()
    token = resp.json().get("access_token")
    if not token:
        raise RuntimeError("Reddit 没給 access_token")
    return token


def parse_reddit(payload: dict, symbol: str) -> list[dict]:
    rows: list[dict] = []
    for child in (payload.get("data") or {}).get("children") or []:
        post = child.get("data") or {}
        title = (post.get("title") or "").strip()
        if not title:
            continue
        permalink = post.get("permalink") or ""
        link = f"https://www.reddit.com{permalink}" if permalink else ""
        created = post.get("created_utc") or 0
        rows.append(
            {
                "id": str(post.get("id") or hashlib.sha1(f"{symbol}{title}".encode()).hexdigest()[:12]),
                "symbol": symbol.upper(),
                "market": "us",
                "author": post.get("author") or "",
                "sentiment": reddit_sentiment(title, int(post.get("score") or 0)),
                "body": title[:500],
                "likes": int(post.get("score") or 0),
                "created_at": int(created * 1000),
                "link": link,
                "source": "reddit",
            }
        )
    return rows


async def fetch_reddit(symbol: str) -> list[dict]:
    """抓 Reddit 上提到该股票的最新贴文；没设 OAuth 就回空清单。"""
    config = _reddit_config()
    if not config:
        return []
    client_id, secret, agent = config
    global UA
    UA = agent
    rows: list[dict] = []
    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
        try:
            token = await _reddit_token(client, client_id, secret)
        except Exception:  # noqa: BLE001
            return []
        headers = {"User-Agent": agent, "Authorization": f"Bearer {token}"}
        for sub in REDDIT_SUBREDDITS:
            try:
                resp = await client.get(
                    REDDIT_SEARCH_URL.format(sub=sub),
                    params={"q": symbol, "restrict_sr": 1, "sort": "new", "limit": 25},
                    headers=headers,
                )
                if resp.status_code != 200:
                    continue
                rows.extend(parse_reddit(resp.json(), symbol))
            except Exception:  # noqa: BLE001
                continue
    return rows
