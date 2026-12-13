"""第四輪探索：GDELT GEO 2.0 API 端點路徑驗證（文件網址直查）。"""
from __future__ import annotations

import json
import time

import httpx

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

URLS = [
    ("geo-doc-example", "https://api.gdeltproject.org/api/v2/geo/geo?query=trump"),
    ("geo-json", "https://api.gdeltproject.org/api/v2/geo/geo?query=trump&format=geojson"),
    ("geo-country", "https://api.gdeltproject.org/api/v2/geo/geo?query=trump&mode=country&format=geojson"),
]


def get(url: str) -> tuple[int, str, int]:
    started = time.perf_counter()
    try:
        with httpx.Client(timeout=45.0, follow_redirects=True, verify=False) as c:
            r = c.get(url, headers={"User-Agent": UA, "Accept": "*/*"})
        return r.status_code, r.text or "", int((time.perf_counter() - started) * 1000)
    except Exception as exc:  # noqa: BLE001
        return -1, f"{type(exc).__name__}: {exc}", int((time.perf_counter() - started) * 1000)


for name, url in URLS:
    time.sleep(10)
    status, body, ms = get(url)
    print(f"{name:18s} {status:>4} {ms:>6}ms bytes={len(body)}")
    print("   " + body[:200].replace("\n", " "))
    if status == 200 and body.strip().startswith("{"):
        try:
            data = json.loads(body)
            feats = data.get("features") or []
            print(f"   keys={list(data.keys())[:8]} features={len(feats)}")
            if feats:
                print("   first=" + json.dumps(feats[0], ensure_ascii=False)[:400])
                if len(feats) > 1:
                    print("   second=" + json.dumps(feats[1], ensure_ascii=False)[:400])
        except Exception as exc:  # noqa: BLE001
            print(f"   parse err {exc}")
