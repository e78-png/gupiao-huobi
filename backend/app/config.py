"""全域設定：路徑、端點常數、節流參數。"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT / "backend"
DATA_DIR = ROOT / "data"
FRONTEND_DIST = ROOT / "frontend" / "dist"
SYMBOLS_FILE = BACKEND_DIR / "config" / "symbols.json"
DB_PATH = DATA_DIR / "market.db"

TWSE_REALTIME_URL = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp"
TWSE_DAILY_URL = "https://www.twse.com.tw/exchangeReport/STOCK_DAY"
TWSE_DAY_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"

BINANCE_REST = "https://api.binance.com"
BINANCE_WS = "wss://stream.binance.com/stream"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

REALTIME_INTERVAL_SECONDS = 5
BINANCE_REST_INTERVAL_SECONDS = 15
CANDLE_REFRESH_SECONDS = 300
BACKFILL_MONTHS = 4
FETCH_CONCURRENCY = 4
FETCH_THROTTLE_SECONDS = 0.25

# 擴充資料的更新頻率（排程器與 /api/meta 共用同一組值，前端不寫死）
US_REFRESH_MINUTES = 20
NEWS_REFRESH_MINUTES = 10
SENTIMENT_REFRESH_MINUTES = 15
EVENTS_REFRESH_MINUTES = 10
GDELT_MIN_INTERVAL_SECONDS = 30

INDICATORS = ("ma", "macd", "kdj", "rsi")


def load_symbols() -> dict:
    with SYMBOLS_FILE.open("r", encoding="utf-8") as fh:
        return json.load(fh)
