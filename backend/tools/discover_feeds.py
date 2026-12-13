"""找出可用的新聞 RSS 端點與新資料源正確參數（一次性探索工具）。

對候選 URL 逐一支測，印出 HTTP 狀態與 RSS 根節點／JSON 摘要；
另外抓來源首頁找它自己宣告的 rss link，避免猜錯路徑。
"""
from __future__ import annotations

import json
import re
import time

import httpx

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

CANDIDATES = [
    ("cnyes-rss-index", "https://news.cnyes.com/rss"),
    ("cnyes-all", "https://news.cnyes.com/rss/all.xml"),
    ("cnyes-news", "https://news.cnyes.com/rss/news.xml"),
    ("cnyes-twstock", "https://news.cnyes.com/rss/twstock.xml"),
    ("cnyes-breaking", "https://news.cnyes.com/rss/breakingnews.xml"),
    ("cnyes-company", "https://news.cnyes.com/rss/company.xml"),
    ("moneydj-index", "https://news.moneydj.com/rss/"),
    ("moneydj-justindex", "https://news.moneydj.com/rss/justindex.xml"),
    ("moneydj-finance", "https://news.moneydj.com/rss/finance.xml"),
    ("moneydj-moneydj", "https://news.moneydj.com/rss/moneydj.xml"),
    ("moneydj-famous", "https://news.moneydj.com/rss/famous.xml"),
    ("moneydj-stock", "https://news.moneydj.com/rss/stock.xml"),
]

HOME_PAGES = [
    ("cnyes-home", "https://news.cnyes.com/"),
    ("moneydj-home", "https://news.moneydj.com/"),
]


def get(url: str) -> tuple[str, int, str]:
    try:
        with httpx.Client(timeout=20.0, follow_redirects=True, verify=False) as c:
            r = c.get(url, headers={"User-Agent": UA})
        return url, r.status_code, r.text or ""
    except Exception as exc:  # noqa: BLE001
        return url, -1, f"{type(exc).__name__}: {exc}"


def first_title(body: str) -> str:
    m = re.search(r"<title>(.*?)</title>", body, re.S)
    return (m.group(1).strip()[:60] if m else "")


print("== RSS 候選 ==")
for name, url in CANDIDATES:
    _, status, body = get(url)
    ok = status == 200 and ("<rss" in body[:2000] or "<feed" in body[:2000])
    print(f"{name:24s} {status:>4} rss={ok}  title={first_title(body)[:40]!r}  bytes={len(body)}")

print("\n== 首頁自我宣告的 rss link ==")
for name, url in HOME_PAGES:
    _, status, body = get(url)
    links = sorted(set(re.findall(r'href="([^"]*rss[^"]*)"', body, re.I)))[:12]
    print(f"{name:16s} {status:>4} {links}")

print("\n== FinMind 參數 ==")
finmind = [
    ("v4-startend", "https://api.finmindtrade.com/api/v4/data?dataset=USStockPrice&symbol=AAPL&start_date=2026-11-01&end_date=2026-12-12"),
    ("v4-dates-only", "https://api.finmindtrade.com/api/v4/data?dataset=USStockPrice&symbol=AAPL&start_date=2026-11-01"),
]
for name, url in finmind:
    _, status, body = get(url)
    print(f"{name:14s} {status:>4} {body[:160]}")

print("\n== GDELT（間隔 6 秒，逐次）==")
gdelt = [
    ("geojson", "https://api.gdeltproject.org/api/v2/doc/doc?query=economy&mode=artlist&format=geojson&maxrecords=20&sort=datedesc"),
    ("artlist-json", "https://api.gdeltproject.org/api/v2/doc/doc?query=economy&mode=artlist&format=json&maxrecords=20&sort=datedesc"),
]
for name, url in gdelt:
    time.sleep(6)
    started = time.perf_counter()
    _, status, body = get(url)
    print(f"{name:14s} {status:>4} {int((time.perf_counter()-started)*1000)}ms bytes={len(body)}")
    print("   " + body[:220].replace("\n", " "))
    if status == 200 and body.strip().startswith("{"):
        try:
            data = json.loads(body)
            feats = data.get("features") or []
            print(f"   features={len(feats)} first={json.dumps(feats[0], ensure_ascii=False)[:300] if feats else ''}")
        except Exception as exc:  # noqa: BLE001
            print(f"   parse err {exc}")
