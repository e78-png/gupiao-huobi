"""美股行情（免費、非即時）。

主來源：yfinance（Apache-2.0）→ Yahoo Finance 的**每日收盤**資料。
備援：FinMind USStockPrice（api.finmindtrade.com）—— 該資料集免 token 會回
      400（需贊助層級），失敗時回明確錯誤，不偽造資料。

所有回傳都帶 delayed=1：這是延遲的每日收盤資料，介面必須如實標示。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

FINMIND_URL = "https://api.finmindtrade.com/api/v4/data"
TAIPEI = timezone(timedelta(hours=8))
NEW_YORK = ZoneInfo("America/New_York")


class USDataError(Exception):
    """美股資料取用失敗（附明確原因）。"""


def _ms(dt: datetime) -> int:
    return int(dt.timestamp() * 1000)


def _as_of(ts_ms: int) -> str:
    """美股每日收盤的資料時間：以美東交易日表示（不是抓取時間）。"""
    session = datetime.fromtimestamp(ts_ms / 1000, tz=NEW_YORK)
    return f"{session.strftime('%Y-%m-%d')} 美東"


def fetch_daily_sync(symbol: str, months: int = 6) -> tuple[list[dict], str]:
    """回傳 (日線 bars, 來源標籤)。主來源失敗時才走備援。"""
    errors: list[str] = []
    try:
        bars = _yfinance_daily(symbol, months)
        return bars, "yfinance"
    except Exception as exc:  # noqa: BLE001
        errors.append(f"yfinance: {type(exc).__name__}: {exc}")
    try:
        bars = _finmind_daily(symbol, months)
        return bars, "finmind"
    except Exception as exc:  # noqa: BLE001
        errors.append(f"finmind: {type(exc).__name__}: {exc}")
    raise USDataError("；".join(errors))


def _yfinance_daily(symbol: str, months: int) -> list[dict]:
    import yfinance as yf

    ticker = yf.Ticker(symbol)
    hist = ticker.history(period=f"{months}mo", interval="1d", auto_adjust=False)
    if hist is None or len(hist) == 0:
        raise ValueError("沒有回傳任何日線")
    bars: list[dict] = []
    for idx, row in hist.iterrows():
        close = row.get("Close")
        if close is None or close != close:  # NaN
            continue
        bars.append(
            {
                "ts": _ms(idx.to_pydatetime()),
                "open": float(row["Open"]) if row.get("Open") is not None else None,
                "high": float(row["High"]) if row.get("High") is not None else None,
                "low": float(row["Low"]) if row.get("Low") is not None else None,
                "close": float(close),
                "volume": float(row["Volume"]) if row.get("Volume") is not None else None,
            }
        )
    if not bars:
        raise ValueError("日線全為空值")
    return bars


def _finmind_daily(symbol: str, months: int) -> list[dict]:
    import httpx

    end = datetime.now(TAIPEI).date()
    start = end - timedelta(days=int(months * 31))
    params = {
        "dataset": "USStockPrice",
        "symbol": symbol,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
    }
    with httpx.Client(timeout=20.0, follow_redirects=True) as client:
        resp = client.get(FINMIND_URL, params=params, headers={"User-Agent": "guba-market/1.0"})
    payload: dict[str, Any] = resp.json()
    if payload.get("status") != 200:
        raise ValueError(f"FinMind 回 {resp.status_code}：{payload.get('msg')}")
    rows = payload.get("data") or []
    bars: list[dict] = []
    for row in rows:
        bars.append(
            {
                "ts": _ms(datetime.strptime(row["date"], "%Y-%m-%d").replace(tzinfo=TAIPEI)),
                "open": row.get("open"),
                "high": row.get("high"),
                "low": row.get("low"),
                "close": row.get("close"),
                "volume": row.get("volume"),
            }
        )
    if not bars:
        raise ValueError("FinMind 回傳空資料")
    return bars


def quote_from_bars(symbol: str, name: str, bars: list[dict], source: str) -> dict:
    """由日線推出報價（最新收盤 ＋ 前一日收盤）。"""
    if not bars:
        raise USDataError("沒有可用日線")
    last = bars[-1]
    prev_close = bars[-2]["close"] if len(bars) >= 2 else last["open"]
    price = float(last["close"])
    change = price - float(prev_close) if prev_close else 0.0
    change_pct = (change / float(prev_close) * 100.0) if prev_close else 0.0
    ts = int(last["ts"])
    return {
        "symbol": symbol,
        "market": "us",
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
        "as_of": _as_of(ts),
    }


async def fetch_daily(symbol: str, months: int = 6) -> tuple[list[dict], str]:
    return await asyncio.to_thread(fetch_daily_sync, symbol, months)


async def fetch_quote(symbol: str, name: str, months: int = 6) -> dict:
    bars, source = await fetch_daily(symbol, months)
    return quote_from_bars(symbol, name, bars, source)
