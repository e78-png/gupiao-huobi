"""第二輪探索：鉅亨 v1 RSS、GDELT geojson / geo API 端點驗證。"""
from __future__ import annotations

import json
import re
import time

import httpx

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"


def get(url: str) -> tuple[int, str, int]:
    started = time.perf_counter()
    try:
        with httpx.Client(timeout=30.0, follow_redirects=True, verify=False) as c:
            r = c.get(url, headers={"User-Agent": UA})
        return r.status_code, r.text or "", int((time.perf_counter() - started) * 1000)
    except Exception as exc:  # noqa: BLE001
        return -1, f"{type(exc).__name__}: {exc}", int((time.perf_counter() - started) * 1000)


def title_of(body: str) -> str:
    m = re.search(r"<title>(.*?)</title>", body, re.S)
    return (m.group(1).strip()[:50] if m else "")


print("== 鉅亨 v1 RSS 分類 ==")
for cat in ["headline", "twstock", "industry", "money", "breakingnews", "intl", "tech"]:
    url = f"https://news.cnyes.com/rss/v1/news/category/{cat}"
    status, body, ms = get(url)
    items = len(re.findall(r"<item>", body))
    print(f"{cat:14s} {status:>4} items={items:<3} {ms:>6}ms title={title_of(body)!r}")

print("\n== GDELT 端點（每次間隔 12 秒）==")
gdelt_urls = [
    ("doc-geojson", "https://api.gdeltproject.org/api/v2/doc/doc?query=economy&mode=artlist&format=geojson&maxrecords=20&sort=datedesc"),
    ("geo-api", "https://api.gdeltproject.org/api/v2/geo/geo?query=economy&format=geojson"),
]
for name, url in gdelt_urls:
    time.sleep(12)
    status, body, ms = get(url)
    print(f"{name:12s} {status:>4} {ms:>6}ms bytes={len(body)}")
    print("   " + body[:200].replace("\n", " "))
    if status == 200 and body.strip().startswith("{"):
        try:
            data = json.loads(body)
            feats = data.get("features") or []
            print(f"   keys={list(data.keys())[:6]} features={len(feats)}")
            if feats:
                print("   first=" + json.dumps(feats[0], ensure_ascii=False)[:400])
        except Exception as exc:  # noqa: BLE001
            print(f"   parse err {exc}")
