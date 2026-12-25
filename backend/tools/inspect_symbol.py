"""檢查指定標的的 K 線與指標內容（開發輔助）。

用法：
    python backend/tools/inspect_symbol.py [symbol] [limit]

預設查本機 API 的 2330；埠口可用 GUP_PORT／PORT 覆寫（預設 8000）。
"""
import json
import os
import sys
import urllib.request

port = os.environ.get("GUP_PORT") or os.environ.get("PORT") or "8000"
base = f"http://127.0.0.1:{port}"
symbol = sys.argv[1] if len(sys.argv) > 1 else "2330"
limit = sys.argv[2] if len(sys.argv) > 2 else "300"
d = json.load(urllib.request.urlopen(f"{base}/api/candles?symbol={symbol}&interval=1d&limit={limit}"))
b = d["bars"]
i = d["indicators"]
print("bar0", b[0])
print("barLast", b[-1])
print("ma60 head", i["ma"]["60"][:3])
print("ma20 tail", i["ma"]["20"][-3:])
closes = [x["close"] for x in b if x["close"] is not None]
highs = [x["high"] for x in b if x["high"] is not None]
print("n", len(b), "maxclose", max(closes), "maxhigh", max(highs))
ma60 = [v for v in i["ma"]["60"] if v is not None]
print("ma60 max", max(ma60) if ma60 else None)
print("kdx sample", i["kdj"]["k"][-3:], i["kdj"]["d"][-3:])
