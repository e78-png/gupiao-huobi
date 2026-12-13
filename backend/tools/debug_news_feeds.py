"""逐一測試新聞來源（含正確 User-Agent），診斷用。"""
from __future__ import annotations

import asyncio
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402

from app.config import USER_AGENT  # noqa: E402
from app.providers import news as news_provider  # noqa: E402


async def main() -> None:
    headers = {"User-Agent": USER_AGENT, "Accept": "*/*", "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8"}
    async with httpx.AsyncClient(timeout=25.0, follow_redirects=True, headers=headers) as client:
        for feed in news_provider.FEEDS:
            rows = await news_provider.fetch_feed(client, feed)
            head = rows[0]["title"][:40] if rows else ""
            print(f"{feed['market']:3s} {feed['source']:<18} items={len(rows):>3}  {head}")
    allrows = await news_provider.fetch_all()
    print("\nfetch_all total =", len(allrows), Counter(r["source"] for r in allrows))


if __name__ == "__main__":
    asyncio.run(main())
