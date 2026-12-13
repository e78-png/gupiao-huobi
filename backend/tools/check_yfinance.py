"""驗證 yfinance 在本機能否真的取到美股日線與報價欄位。"""
from __future__ import annotations

import time

import yfinance as yf


def main() -> None:
    started = time.perf_counter()
    ticker = yf.Ticker("AAPL")
    hist = ticker.history(period="3mo", interval="1d", auto_adjust=False)
    print(f"history rows={len(hist)} in {time.perf_counter()-started:.1f}s")
    if len(hist):
        print("columns:", list(hist.columns))
        print("last row:", hist.iloc[-1].to_dict())
        print("index tz:", getattr(hist.index, "tz", None))
    started = time.perf_counter()
    try:
        fi = ticker.fast_info
        keys = ["lastPrice", "previousClose", "open", "dayHigh", "dayLow", "lastVolume", "currency", "quoteType"]
        print(f"fast_info ({time.perf_counter()-started:.1f}s):", {k: fi.get(k) for k in keys})
    except Exception as exc:  # noqa: BLE001
        print("fast_info ERR", type(exc).__name__, exc)
    started = time.perf_counter()
    try:
        info = ticker.info
        print(f"info keys ({time.perf_counter()-started:.1f}s):", {k: info.get(k) for k in ["shortName", "longName", "currency", "exchange", "quoteType"]})
    except Exception as exc:  # noqa: BLE001
        print("info ERR", type(exc).__name__, exc)


if __name__ == "__main__":
    main()
