"""檢視 GDELT artlist 回傳的欄位（確認 sourcecountry 的實際格式）。"""
from __future__ import annotations

import json

import httpx

URL = "https://api.gdeltproject.org/api/v2/doc/doc"
params = {"query": "economy", "mode": "artlist", "format": "json", "maxrecords": "10",
          "sort": "datedesc", "timespan": "1d"}
with httpx.Client(timeout=40.0, follow_redirects=True) as c:
    resp = c.get(URL, params=params, headers={"User-Agent": "guba-market/1.0", "Accept": "*/*"})
print("status", resp.status_code)
data = resp.json()
arts = data.get("articles") or []
print("keys:", sorted(arts[0].keys()) if arts else None)
for a in arts[:6]:
    print(json.dumps({k: a.get(k) for k in ("sourcecountry", "domain", "language", "seendate", "title")}, ensure_ascii=False)[:220])
