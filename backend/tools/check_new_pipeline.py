"""新資料管線實測：新聞 RSS / Stocktwits / GDELT / 美股 yfinance。

會把抓到的資料寫進本機 SQLite（與排程器同一套 db 函式），供前端與 CLI／MCP 立刻取用。

用法：
    python backend/tools/check_new_pipeline.py
"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import db  # noqa: E402
from app.providers import gdelt  # noqa: E402
from app.providers import news as news_provider  # noqa: E402
from app.providers import sentiment as sentiment_provider  # noqa: E402
from app.providers import us  # noqa: E402


def show(title: str, payload) -> None:
    body = json.dumps(payload, ensure_ascii=False, indent=2)[:1500]
    print(f"\n===== {title} =====\n{body}")


async def main() -> None:
    db.init_db()

    rows = await news_provider.fetch_all()
    by_source: dict[str, int] = {}
    for row in rows:
        by_source[row["source"]] = by_source.get(row["source"], 0) + 1
    db.upsert_news(rows)
    show("新聞 RSS", {"total": len(rows), "by_source": by_source,
                      "sample": rows[:2]})

    symbols = ["AAPL", "NVDA", "TSLA"]
    sent_rows = await sentiment_provider.fetch_all(symbols)
    db.upsert_sentiment(sent_rows)
    show("Stocktwits 情緒", {"total": len(sent_rows),
                              "sample": sent_rows[:2]})

    events = await gdelt.fetch_events("economy", 75)
    db.upsert_events(events)
    show("GDELT 事件", {"total": len(events), "sample": events[:2]})

    quotes = []
    for code, name in [("AAPL", "Apple Inc."), ("NVDA", "NVIDIA Corporation"), ("TSLA", "Tesla, Inc.")]:
        bars, source = await us.fetch_daily(code, 6)
        db.upsert_candles(code, "1d", bars)
        quote = us.quote_from_bars(code, name, bars, source)
        quotes.append(quote)
    db.upsert_quotes(quotes)
    show("美股報價", quotes)

    print("\n[db counts]", {
        "news_tw": db.news_count("tw"),
        "news_us": db.news_count("us"),
        "sentiment": db.sentiment_total(),
        "events": db.event_total(),
        "quotes": len(db.get_all_quotes()),
    })


if __name__ == "__main__":
    asyncio.run(main())
