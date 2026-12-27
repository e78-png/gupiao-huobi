"""黃金（XAU/USD）報價與日線。

免金鑰的三條路線（都不需要使用者申請 key）：

1. **PAXGUSDT／XAUTUSDT（Binance 公開市場資料端點）**：兩種代幣化黃金都與
   1 金衡盎司實體黃金錨定，是黃金的**即時代理價**。tick 毫秒級，REST 快取 15 秒。
2. **GC=F／MGC=F（Yahoo Finance／yfinance）**：COMEX 黃金期貨與微型黃金期貨的
   **官方結算價**，每日收盤，非即時。
3. **GLD／IAU／SGOL／GLDM（Yahoo Finance／yfinance）**：實體黃金 ETF 的
   每日收盤價，非即時。

這些都不是「現貨金價」的官方報價來源，因此介面必須如實標示為代理價／期貨價／
ETF 收盤價，並各自標出實際延遲（分鐘）。抓不到就回錯誤，不回假數值。
"""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone

TAIPEI = timezone(timedelta(hours=8))

PAXG_SYMBOL = "PAXGUSDT"
XAUT_SYMBOL = "XAUTUSDT"
GOLD_FUTURE_SYMBOL = "GC=F"
GOLD_FUTURE_CODE = "GCF"

PAXG_NAME = "黃金即時代理（PAX Gold）"
XAUT_NAME = "黃金即時代理（Tether Gold）"
GOLD_FUTURE_NAME = "黃金期貨（COMEX GC=F）"

PAXG_NOTE = (
    "PAX Gold（PAXG）與 1 金衡盎司實體黃金 1:1 錨定，"
    "價格會有小幅溢價或折價，並非現貨金價的官方報價。"
)
XAUT_NOTE = (
    "Tether Gold（XAUT）與 1 金衡盎司實體黃金錨定，"
    "價格會有小幅溢價或折價，並非現貨金價的官方報價。"
)
FUTURE_NOTE = "COMEX 黃金期貨結算價，與現貨金價有基差（basis）差異。"
ETF_NOTE = "黃金現貨 ETF 每日收盤價（非即時），淨值與金價間可能有小幅溢價或折價。"

PROXY_META = {
    PAXG_SYMBOL: (PAXG_NAME, PAXG_NOTE),
    XAUT_SYMBOL: (XAUT_NAME, XAUT_NOTE),
}


class GoldDataError(Exception):
    """黃金資料取用失敗（附明確原因）。"""


def now_ms() -> int:
    return int(time.time() * 1000)


def as_of_text(ts_ms: int | None) -> str | None:
    if not ts_ms:
        return None
    return datetime.fromtimestamp(ts_ms / 1000, tz=TAIPEI).strftime("%Y-%m-%d %H:%M")


def delay_minutes(ts_ms: int | None, reference_ms: int | None = None) -> float | None:
    """實際延遲幾分鐘＝現在時間 − 資料時間。沒有資料時間就回 None（不臆造）。"""
    if not ts_ms:
        return None
    ref = reference_ms or now_ms()
    return round(max(0.0, (ref - ts_ms) / 60000.0), 1)


def item_kind(item: dict) -> str:
    """config 黃金項目的類型：proxy（Binance 代理）／future（期貨）／etf。"""
    kind = str(item.get("kind") or "").strip().lower()
    if kind:
        return kind
    symbol = str(item.get("symbol") or "").upper()
    if symbol in PROXY_META or symbol.endswith("USDT"):
        return "proxy"
    return "future"


def yahoo_symbol(item: dict) -> str:
    """config 黃金項目對應的 Yahoo Finance ticker。"""
    explicit = str(item.get("yahoo") or "").strip()
    if explicit:
        return explicit
    symbol = str(item.get("symbol") or "").strip()
    if symbol == GOLD_FUTURE_CODE:
        return GOLD_FUTURE_SYMBOL
    return symbol


def note_for(symbol: str | None, kind: str | None = None) -> str:
    key = str(symbol or "").upper()
    if key in PROXY_META:
        return PROXY_META[key][1]
    if (kind or "").lower() == "proxy":
        return PAXG_NOTE
    if (kind or "").lower() == "etf":
        return ETF_NOTE
    return FUTURE_NOTE


async def fetch_proxy_quote(client, symbol: str, name: str | None = None) -> dict:
    """代幣化黃金即時報價（沿用既有 Binance provider，來源標籤一致）。"""
    from . import binance

    symbol = symbol.upper()
    rows = await binance.fetch_24hr(client, [symbol])
    if not rows:
        raise GoldDataError(f"Binance 沒有回傳 {symbol} 的報價")
    default_name, _note = PROXY_META.get(symbol, (symbol, PAXG_NOTE))
    row = dict(rows[0])
    row["market"] = "gold"
    row["name"] = name or default_name
    row["delayed"] = 0
    row["as_of"] = as_of_text(row.get("ts"))
    row["note"] = note_for(symbol, "proxy")
    return row


async def fetch_proxy_daily(client, symbol: str, limit: int = 400) -> tuple[list[dict], str]:
    """代幣化黃金日線（與圖表、指標、回測共用同一套 K 線）。"""
    from . import binance

    symbol = symbol.upper()
    bars = await binance.fetch_klines(client, symbol, "1d", limit)
    if not bars:
        raise GoldDataError(f"Binance 沒有回傳 {symbol} 的日線")
    return bars, binance.rest_host()


async def fetch_paxg_quote(client) -> dict:
    """PAXG 即時報價（相容舊介面）。"""
    return await fetch_proxy_quote(client, PAXG_SYMBOL, PAXG_NAME)


async def fetch_paxg_daily(client, limit: int = 400) -> tuple[list[dict], str]:
    """PAXG 日線（相容舊介面）。"""
    return await fetch_proxy_daily(client, PAXG_SYMBOL, limit)


def fetch_futures_daily(months: int = 6) -> tuple[list[dict], str]:
    """COMEX 黃金期貨日線（同步；相容舊介面）。"""
    from . import us

    bars, source = us.fetch_daily_sync(GOLD_FUTURE_SYMBOL, months)
    if not bars:
        raise GoldDataError(f"Yahoo Finance 沒有回傳 {GOLD_FUTURE_SYMBOL} 的日線")
    return bars, source


async def fetch_yahoo_daily(yahoo_ticker: str, months: int = 6) -> tuple[list[dict], str]:
    """期貨／ETF 日線（yfinance；非即時）。"""
    from . import us

    try:
        bars, source = await asyncio.to_thread(us.fetch_daily_sync, yahoo_ticker, months)
    except Exception as exc:  # noqa: BLE001
        raise GoldDataError(f"Yahoo Finance {yahoo_ticker}：{type(exc).__name__}: {exc}") from exc
    if not bars:
        raise GoldDataError(f"Yahoo Finance 沒有回傳 {yahoo_ticker} 的日線")
    return bars, source


def quote_from_asset_bars(
    symbol: str,
    name: str,
    bars: list[dict],
    source: str,
    kind: str = "future",
) -> dict:
    """由期貨／ETF 日線推出報價（非即時，delayed=1）。"""
    if not bars:
        raise GoldDataError("沒有可用的黃金日線")
    last = bars[-1]
    prev_close = bars[-2]["close"] if len(bars) >= 2 else last.get("open")
    price = float(last["close"])
    change = price - float(prev_close) if prev_close else 0.0
    change_pct = (change / float(prev_close) * 100.0) if prev_close else 0.0
    ts = int(last["ts"])
    return {
        "symbol": symbol,
        "market": "gold",
        "name": name or symbol,
        "price": price,
        "prev_close": float(prev_close) if prev_close else None,
        "change": change,
        "change_pct": change_pct,
        "open": last.get("open"),
        "high": last.get("high"),
        "low": last.get("low"),
        "volume": last.get("volume"),
        "turnover": None,
        "ts": ts,
        "source": source,
        "delayed": 1,
        "as_of": as_of_text(ts),
        "note": note_for(symbol, kind),
    }


def quote_from_futures_bars(name: str, bars: list[dict], source: str) -> dict:
    """由期貨日線推出 GC=F 報價（相容舊介面）。"""
    return quote_from_asset_bars(
        GOLD_FUTURE_CODE, name or GOLD_FUTURE_NAME, bars, source, "future"
    )
