"""GDELT 限流復原探測：每 90 秒試一次，最多 6 次，輸出結果到指定檔案。"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import httpx

URL = "https://api.gdeltproject.org/api/v2/doc/doc"
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("gdelt_probe.txt")
LOG = []


def main() -> None:
    for attempt in range(1, 7):
        params = {
            "query": "economy", "mode": "artlist", "format": "json",
            "maxrecords": "75", "sort": "datedesc", "timespan": "1d",
        }
        started = time.perf_counter()
        try:
            with httpx.Client(timeout=40.0, follow_redirects=True) as c:
                resp = c.get(URL, params=params, headers={"User-Agent": "guba-market/1.0", "Accept": "*/*"})
            ms = int((time.perf_counter() - started) * 1000)
            line = f"attempt {attempt}: status={resp.status_code} {ms}ms bytes={len(resp.text)}"
            LOG.append(line)
            print(line, flush=True)
            if resp.status_code == 200:
                data = resp.json()
                arts = data.get("articles") or []
                LOG.append(f"OK articles={len(arts)}")
                if arts:
                    LOG.append("sample=" + json.dumps(arts[0], ensure_ascii=False)[:300])
                OUT.write_text("\n".join(LOG), encoding="utf-8")
                print("SUCCESS")
                return
        except Exception as exc:  # noqa: BLE001
            line = f"attempt {attempt}: ERR {type(exc).__name__}: {exc}"
            LOG.append(line)
            print(line, flush=True)
        OUT.write_text("\n".join(LOG), encoding="utf-8")
        time.sleep(90)
    OUT.write_text("\n".join(LOG), encoding="utf-8")
    print("ALL ATTEMPTS FAILED")


if __name__ == "__main__":
    main()
