"""黃金（XAU/USD）報價與日線。

免金鑰的兩條路線（都不需要使用者申請 key）：

1. **PAXGUSDT（Binance 公開市場資料端點）**：PAX Gold 的每一枚對應 1 金衡盎司
   實體黃金，是黃金的**即時代理價**。tick 毫秒級，REST 快取 15 秒。
2. **GC=F（Yahoo Finance／yfinance）**：COMEX 黃金期貨的**官方結算價**，
   每日收盤，非即時。

兩者都不是「現貨金價」的官方報價來源，因此介面必須如實標示為代理價／期貨價，
並各自標出實際延遲（分鐘）。抓不到就回錯誤，不回假數值。
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

TAIPEI = timezone(timedelta(hours=8))

PAXG_SYMBOL = "PAXGUSDT"
GOLD_FUTURE_SYMBOL = "GC=F"
GOLD_FUTURE_CODE = "GCF"

PAXG_NAME = "黃金即時代理（PAX Gold）"
GOLD_FUTURE_NAME = "黃金期貨（COMEX GC=F）"

PAXG_NOTE = (
    "PAX Gold（PAXG）與 1 金衡盎司實體黃金 1:1 錨定，"
    "價格會有小幅溢價或折價，並非現貨金價的官方報價。"
)
FUTURE_NOTE = "COMEX 黃金期貨結算價，與現貨金價有基差（basis）差異。"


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


async def fetch_paxg_quote(client) -> dict:
    """PAXG 即時報價（沿用既有 Binance provider，來源標籤一致）。"""
    from . import binance

    rows = await binance.fetch_24hr(client, [PAXG_SYMBOL])
    if not rows:
        raise GoldDataError(f"Binance 沒有回傳 {PAXG_SYMBOL} 的報價")
    row = dict(rows[0])
    row["market"] = "gold"
    row["name"] = PAXG_NAME
    row["delayed"] = 0
    row["as_of"] = as_of_text(row.get("ts"))
    row["note"] = PAXG_NOTE
    return row


async def fetch_paxg_daily(client, limit: int = 400) -> tuple[list[dict], str]:
    """PAXG 日線（與圖表、指標、回測共用同一套 K 線）。"""
    from . import binance

    bars = await binance.fetch_klines(client, PAXG_SYMBOL, "1d", limit)
    if not bars:
        raise GoldDataError(f"Binance 沒有回傳 {PAXG_SYMBOL} 的日線")
    return bars, binance.rest_host()


def fetch_futures_daily(months: int = 6) -> tuple[list[dict], str]:
    """COMEX 黃金期貨日線（yfinance；非即時）。"""
    from . import us

    bars, source = us.fetch_daily_sync(GOLD_FUTURE_SYMBOL, months)
    if not bars:
        raise GoldDataError(f"Yahoo Finance 沒有回傳 {GOLD_FUTURE_SYMBOL} 的日線")
    return bars, source


def quote_from_futures_bars(name: str, bars: list[dict], source: str) -> dict:
    """由期貨日線推出報價（非即時，delayed=1）。"""
    if not bars:
        raise GoldDataError("沒有可用的黃金期貨日線")
    last = bars[-1]
    prev_close = bars[-2]["close"] if len(bars) >= 2 else last.get("open")
    price = float(last["close"])
    change = price - float(prev_close) if prev_close else 0.0
    change_pct = (change / float(prev_close) * 100.0) if prev_close else 0.0
    ts = int(last["ts"])
    return {
        "symbol": GOLD_FUTURE_CODE,
        "market": "gold",
        "name": name or GOLD_FUTURE_NAME,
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
        "note": FUTURE_NOTE,
    }
