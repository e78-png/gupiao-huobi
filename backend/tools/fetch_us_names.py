"""取得美股標的的公司名稱（一次），用來填 symbols.json（避免每次抓報價都呼叫 info）。"""
from __future__ import annotations

import json

import yfinance as yf

SYMBOLS = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "AMD", "NFLX", "INTC"]

out = {}
for sym in SYMBOLS:
    try:
        info = yf.Ticker(sym).info
        out[sym] = info.get("shortName") or info.get("longName") or sym
    except Exception as exc:  # noqa: BLE001
        out[sym] = sym
        print(sym, "ERR", type(exc).__name__, exc)
print(json.dumps(out, ensure_ascii=False, indent=2))
