"""全域設定：路徑、端點常數、節流參數。

部署到外部平台時，路徑與連接埠全部用環境變數覆寫，
所以同一份程式碼可以在本機、容器、任何 PaaS 上跑，不需要改程式碼：

* ``GUP_DATA_DIR``       SQLite 與資料檔的目錄（原始碼模式預設 ``<專案根>/data``；
  打包版預設發布包根目錄 ``data/``，不可寫時退回 ``%LOCALAPPDATA%/GupiaoHuobi/data``）
* ``GUP_DB_PATH``        SQLite 檔案路徑（預設 ``$GUP_DATA_DIR/market.db``）
* ``GUP_FRONTEND_DIST``  前端靜態檔目錄（預設 ``<專案根>/frontend/dist``）
* ``GUP_HOST`` / ``GUP_PORT``  API 監聽位址與埠
* ``GUP_CORS_ORIGINS``   允許跨來源的前端網域（逗號分隔）
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

FROZEN = bool(getattr(sys, "frozen", False))
if FROZEN:
    # PyInstaller：唯讀資源在 _MEIPASS（as-dir 預設 _internal），資料庫要放在可寫位置。
    ROOT = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
else:
    ROOT = Path(__file__).resolve().parents[2]
APP_DIR = Path(__file__).resolve().parent
BACKEND_DIR = ROOT / "backend"


def _env_path(name: str, default: Path) -> Path:
    """環境變數指定的路徑；沒設定就用預設值。"""
    raw = os.environ.get(name, "").strip()
    return Path(raw).expanduser() if raw else default


def _default_data_dir() -> Path:
    """打包版預設把資料放在發布包根目錄的 data/；不可寫時退回 %LOCALAPPDATA%。

    發布包把 gupiao.exe 放在 server\\，網頁服務、CLI 與 MCP 必須共用同一份資料，
    所以預設資料目錄取 server\\ 的上一層；若 exe 被單獨移到別處，才放在 exe 旁。
    """
    if not FROZEN:
        return ROOT / "data"
    exe_dir = Path(sys.executable).resolve().parent
    candidate = (exe_dir.parent if exe_dir.name.lower() == "server" else exe_dir) / "data"
    try:
        candidate.mkdir(parents=True, exist_ok=True)
        probe = candidate / ".write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink()
        return candidate
    except OSError:
        base = os.environ.get("LOCALAPPDATA") or str(Path.home())
        fallback = Path(base) / "GupiaoHuobi" / "data"
        fallback.mkdir(parents=True, exist_ok=True)
        return fallback


DATA_DIR = _env_path("GUP_DATA_DIR", _default_data_dir())
FRONTEND_DIST = _env_path("GUP_FRONTEND_DIST", ROOT / "frontend" / "dist")
SYMBOLS_FILE = BACKEND_DIR / "config" / "symbols.json"
TW_CATALOG_FILE = BACKEND_DIR / "config" / "tw_catalog.json"
US_CATALOG_FILE = BACKEND_DIR / "config" / "us_catalog.json"
CRYPTO_CATALOG_FILE = BACKEND_DIR / "config" / "crypto_catalog.json"
DB_PATH = _env_path("GUP_DB_PATH", DATA_DIR / "market.db")

# 監聽位址與埠：容器與 PaaS 一定要 0.0.0.0，由平台注入的 PORT 決定。
# 多數平台（Render／Cloud Run／Railway…）注入的是 PORT，所以這裡兩種都認得：
#   GUP_PORT 優先，其次 PORT，最後 8000。
API_HOST = os.environ.get("GUP_HOST", "127.0.0.1").strip() or "127.0.0.1"
API_PORT = int(
    os.environ.get("GUP_PORT", "").strip()
    or os.environ.get("PORT", "").strip()
    or "8000"
)

# 額外允許跨來源的來源（前端與後端分開部署時用）。
CORS_ORIGINS = [
    item.strip()
    for item in os.environ.get("GUP_CORS_ORIGINS", "").split(",")
    if item.strip()
]

TWSE_REALTIME_URL = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp"
TWSE_DAILY_URL = "https://www.twse.com.tw/exchangeReport/STOCK_DAY"
TWSE_DAY_ALL_URL = "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL"
# 台股證券主檔（上市＋上櫃＋ETF）：官方 OpenAPI 與 ETF 清單
TWSE_COMPANIES_URL = "https://openapi.twse.com.tw/v1/opendata/t187ap03_L"
TWSE_ETF_DOMESTIC_URL = "https://www.twse.com.tw/rwd/zh/ETF/domestic?response=json"
TWSE_ETF_FOREIGN_URL = "https://www.twse.com.tw/rwd/zh/ETF/foreign?response=json"
TPEX_COMPANIES_URL = "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O"
TPEX_SECURITIES_URL = "https://www.tpex.org.tw/openapi/v1/tpex_securities"
TW_CATALOG_REFRESH_MINUTES = 720
# 美股（SEC company_tickers.json）與加密貨幣（Binance exchangeInfo）目錄更新頻率
ASSET_CATALOG_REFRESH_MINUTES = 720
SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"

# Binance 公開市場資料端點（依序嘗試）。
# api.binance.com 對部分地區／雲端 IP 回 HTTP 451（restricted location），
# GitHub Actions 的 runner 正好落在該區；data-api.binance.vision 是 Binance 官方的
# 公開市場資料端點，提供相同的 /api/v3 行情端點且不需要金鑰。
BINANCE_REST_CANDIDATES = (
    "https://data-api.binance.vision",
    "https://api.binance.com",
)
BINANCE_REST = BINANCE_REST_CANDIDATES[0]
BINANCE_WS = "wss://stream.binance.com/stream"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

REALTIME_INTERVAL_SECONDS = 3
BINANCE_REST_INTERVAL_SECONDS = 10
CANDLE_REFRESH_SECONDS = 45
BACKFILL_MONTHS = 4
FETCH_CONCURRENCY = 4
FETCH_THROTTLE_SECONDS = 0.25

# 擴充資料的更新頻率（排程器與 /api/meta 共用同一組值，前端不寫死）
US_REFRESH_MINUTES = 10
# 大盤指數（加權指數即時＋美股指數收盤）：總覽頁風向球，2 分鐘更新一次
INDICES_REFRESH_MINUTES = 2
NEWS_REFRESH_MINUTES = 5
SENTIMENT_REFRESH_MINUTES = 10
EVENTS_REFRESH_MINUTES = 5
GDELT_MIN_INTERVAL_SECONDS = 30
# 基本面（本益比／殖利率）變動慢：6 小時抓一次；來源是 TWSE OpenAPI 與 yfinance
FUNDAMENTALS_REFRESH_MINUTES = 360
# 台股月營收（每月公告）與季報（每季公告）變動慢：12 小時抓一次
TW_FINANCIALS_REFRESH_MINUTES = 720
# 美股 SEC EDGAR 申報（免金鑰官方公開資料）：4 小時抓一次
SEC_FILINGS_REFRESH_MINUTES = 240
# SEC 要求可辨識的 User-Agent（含應用與聯絡方式）；可用環境變數覆寫
# 例：GUP_SEC_USER_AGENT="MyApp/1.0 (me@example.com)"
SEC_USER_AGENT = os.environ.get(
    "GUP_SEC_USER_AGENT",
    "gupiao-huobi/1.0 contact@example.com",
).strip()

INDICATORS = ("ma", "macd", "kdj", "rsi")


def load_symbols() -> dict:
    with SYMBOLS_FILE.open("r", encoding="utf-8") as fh:
        return json.load(fh)
