"""擴充資料源連通性實測（一次跑完所有新來源，回狀態碼／耗時／片段）。

用途：確認美股（yfinance / FinMind）、社群（Stocktwits）、事件地圖（GDELT）、
新聞 RSS（台股 4 家＋美股 3 家）在這台機器上真的抓得到，避免寫完才發現來源不可用。

用法：
    python backend/tools/check_new_sources.py
"""
from __future__ import annotations

import json
import time
from concurrent.futures import ThreadPoolExecutor

import httpx

UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

TARGETS: list[tuple[str, str, dict]] = [
    ("yahoo-chart", "https://query1.finance.yahoo.com/v8/finance/chart/AAPL?range=5d&interval=1d", {}),
    ("yfinance-pypi", "https://pypi.org/pypi/yfinance/json", {}),
    ("finmind-us", "https://api.finmindtrade.com/api/v4/data?dataset=USStockPrice&symbol=AAPL&from_date=2026-11-01&to_date=2026-12-12", {}),
    ("stocktwits", "https://api.stocktwits.com/api/2/streams/symbol/AAPL.json", {}),
    ("gdelt-geojson", "https://api.gdeltproject.org/api/v2/doc/doc?query=economy&mode=artlist&format=geojson&maxrecords=10", {}),
    ("gdelt-artlist", "https://api.gdeltproject.org/api/v2/doc/doc?query=economy&mode=artlist&format=json&maxrecords=5", {}),
    ("rss-cnyes", "https://news.cnyes.com/rss", {}),
    ("rss-moneydj", "https://news.moneydj.com/rss/justindex.xml", {}),
    ("rss-cna-finance", "https://feeds.feedburner.com/rsscna/finance?format=xml", {}),
    ("rss-yahoo-tw-stock", "https://tw.stock.yahoo.com/rss?category=twstock", {}),
    ("rss-cnbc", "https://www.cnbc.com/id/100003114/device/rss/rss.html", {}),
    ("rss-marketwatch", "https://feeds.content.dowjones.io/public/rss/mw_topstories", {}),
    ("rss-investing", "https://www.investing.com/rss/news.rss", {}),
]


def probe(item: tuple[str, str, dict]) -> dict:
    name, url, extra = item
    headers = {"User-Agent": UA, "Accept": "*/*", **extra}
    started = time.perf_counter()
    try:
        with httpx.Client(timeout=20.0, follow_redirects=True, verify=False) as client:
            resp = client.get(url, headers=headers)
        elapsed = time.perf_counter() - started
        body = resp.text or ""
        return {
            "name": name,
            "url": url,
            "status": resp.status_code,
            "ms": int(elapsed * 1000),
            "bytes": len(body),
            "head": body[:220].replace("\n", " "),
        }
    except Exception as exc:  # noqa: BLE001
        elapsed = time.perf_counter() - started
        return {"name": name, "url": url, "status": "ERR", "ms": int(elapsed * 1000), "bytes": 0, "head": f"{type(exc).__name__}: {exc}"}


def main() -> None:
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(probe, TARGETS))
    ok = sum(1 for r in results if r["status"] == 200)
    print(f"{ok}/{len(results)} 回 200\n")
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
