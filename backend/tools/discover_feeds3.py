"""第三輪探索：GDELT 端點路徑查證（事件地圖要座標）＋MoneyDJ/鉅亨 RSS 實際 URL。"""
from __future__ import annotations

import json
import re
import time

import httpx

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def get(url: str, timeout: float = 40.0) -> tuple[int, str, int]:
    started = time.perf_counter()
    try:
        with httpx.Client(timeout=timeout, follow_redirects=True, verify=False) as c:
            r = c.get(url, headers={"User-Agent": UA})
        return r.status_code, r.text or "", int((time.perf_counter() - started) * 1000)
    except Exception as exc:  # noqa: BLE001
        return -1, f"{type(exc).__name__}: {exc}", int((time.perf_counter() - started) * 1000)


print("== MoneyDJ / 鉅亨 RSS 實際 URL ==")
feeds = [
    ("moneydj-即時", "https://www.moneydj.com/KMDJ/RssCenter.aspx?svc=NR&fno=1&arg=MB010000"),
    ("moneydj-財經", "https://www.moneydj.com/kmdj/rsscenter.aspx?svc=NW&fno=1&arg=X0000000"),
    ("cnyes-headline", "https://news.cnyes.com/rss/v1/news/category/headline"),
]
for name, url in feeds:
    status, body, ms = get(url)
    items = len(re.findall(r"<item>", body))
    t = re.search(r"<title>(.*?)</title>", body, re.S)
    print(f"{name:16s} {status:>4} items={items:<3} {ms:>6}ms title={(t.group(1)[:30] if t else '')!r}")

print("\n== 鉅亨其他分類（首頁宣告 + 猜測）==")
for cat in ["headline", "news", "tw_stock", "stock", "market", "international", "forex", "moneydj"]:
    status, body, ms = get(f"https://news.cnyes.com/rss/v1/news/category/{cat}")
    print(f"  {cat:14s} {status:>4} items={len(re.findall(r'<item>', body))}")

print("\n== GDELT 端點（間隔 12 秒）==")
gdelt = [
    ("events-json", "https://api.gdeltproject.org/api/v2/events/events?query=economy&mode=artlist&format=json&maxrecords=20&sort=datedesc"),
    ("geo-plain", "https://api.gdeltproject.org/api/v2/geo/geo?query=economy"),
]
for name, url in gdelt:
    time.sleep(12)
    status, body, ms = get(url)
    print(f"{name:14s} {status:>4} {ms:>6}ms bytes={len(body)}")
    print("   " + body[:260].replace("\n", " "))
    if status == 200 and body.strip().startswith("{"):
        try:
            data = json.loads(body)
            arr = data.get("articles") or data.get("features") or []
            print(f"   top keys={list(data.keys())[:6]} n={len(arr)}")
            if arr:
                print("   first=" + json.dumps(arr[0], ensure_ascii=False)[:500])
        except Exception as exc:  # noqa: BLE001
            print(f"   parse err {exc}")
