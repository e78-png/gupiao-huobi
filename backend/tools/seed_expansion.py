"""擴充資料回填（新聞 / 社群情緒 / 美股 / 全球事件）。

逐來源容錯：單一來源失敗不會中斷整個回填，並在最後列出每項的實際結果。
排程器啟動時也會做同一件事，這支工具用於「手動立刻補資料」與證據截圖。

用法：
    python backend/tools/seed_expansion.py [--skip-events]
"""
from __future__ import annotations

import argparse
import asyncio
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import db  # noqa: E402
from app.config import load_symbols  # noqa: E402
from app.providers import gdelt  # noqa: E402
from app.providers import news as news_provider  # noqa: E402
from app.providers import sentiment as sentiment_provider  # noqa: E402
from app.providers import us  # noqa: E402


async def seed_news() -> tuple[str, dict]:
    try:
        rows = await news_provider.fetch_all()
    except Exception as exc:  # noqa: BLE001
        return f"FAIL {type(exc).__name__}: {exc}", {}
    db.upsert_news(rows)
    return f"OK {len(rows)} 則", dict(Counter(r["source"] for r in rows))


async def seed_sentiment(symbols: list[str]) -> tuple[str, dict]:
    rows = await sentiment_provider.fetch_all(symbols)
    db.upsert_sentiment(rows)
    return f"OK {len(rows)} 則", dict(Counter(r["symbol"] for r in rows))


async def seed_us(pairs: list[tuple[str, str]]) -> tuple[str, dict]:
    detail: dict[str, str] = {}
    ok = 0
    for code, name in pairs:
        try:
            bars, source = await us.fetch_daily(code, 6)
        except Exception as exc:  # noqa: BLE001
            detail[code] = f"FAIL {type(exc).__name__}: {exc}"
            continue
        db.upsert_candles(code, "1d", bars)
        quote = us.quote_from_bars(code, name, bars, source)
        db.upsert_quotes([quote])
        detail[code] = f"{source} close={quote['price']} as_of={quote['as_of']} bars={len(bars)}"
        ok += 1
        await asyncio.sleep(0.6)
    return f"OK {ok}/{len(pairs)}", detail


async def seed_events(query: str) -> tuple[str, dict]:
    try:
        rows = await gdelt.fetch_events(query, 75)
    except Exception as exc:  # noqa: BLE001
        return f"FAIL {type(exc).__name__}: {exc}", {}
    db.upsert_events(rows)
    return f"OK {len(rows)} 則", dict(Counter(r["country"] for r in rows))


def backfill_event_coords() -> tuple[str, dict]:
    """既有事件列若沒有座標，用國名重新對照（離線，不需再打 GDELT）。"""
    conn = db.get_conn()
    rows = conn.execute(
        "SELECT id, country, country_name, lat, lon FROM events WHERE lat IS NULL OR lon IS NULL"
    ).fetchall()
    fixed = 0
    detail: dict[str, int] = {}
    for row in rows:
        geo = gdelt.resolve_country(row["country"] or row["country_name"] or "")
        if geo["lat"] is None or geo["lon"] is None:
            detail[f"未對照:{row['country'] or row['country_name']}"] = (
                detail.get(f"未對照:{row['country'] or row['country_name']}", 0) + 1
            )
            continue
        conn.execute(
            "UPDATE events SET country = ?, country_name = ?, lat = ?, lon = ? WHERE id = ?",
            (geo["code"], geo["name"], geo["lat"], geo["lon"], row["id"]),
        )
        fixed += 1
    conn.commit()
    return f"補座標 {fixed}/{len(rows)}", detail


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--skip-events", action="store_true")
    args = parser.parse_args()

    db.init_db()
    cfg = load_symbols()
    us_pairs = [(s["code"].upper(), s.get("name") or s["code"].upper()) for s in cfg.get("us", [])]
    us_codes = [c for c, _ in us_pairs]

    for name, coro in [
        ("新聞", seed_news()),
        ("社群情緒", seed_sentiment(us_codes)),
        ("美股", seed_us(us_pairs)),
    ]:
        status, detail = await coro
        print(f"[{name}] {status}")
        for key, value in detail.items():
            print(f"    {key}: {value}")

    if not args.skip_events:
        status, detail = await seed_events("economy")
        print(f"[全球事件] {status}")
        for key, value in list(detail.items())[:10]:
            print(f"    {key}: {value}")

    status, detail = backfill_event_coords()
    print(f"[事件座標補齊] {status}")
    for key, value in list(detail.items())[:10]:
        print(f"    {key}: {value}")

    print("[db]", {
        "news_tw": db.news_count("tw"),
        "news_us": db.news_count("us"),
        "sentiment": db.sentiment_total(),
        "events": db.event_total(),
        "quotes": len(db.get_all_quotes()),
    })


if __name__ == "__main__":
    asyncio.run(main())
