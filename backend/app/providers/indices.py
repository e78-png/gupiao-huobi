"""大盤指數（總覽頁的市場風向球）。

* 台股加權指數（TWII）：mis.twse.com.tw 即時報價（tse_t00.tw）；
  失敗時退回 yfinance 的每日收盤。
* 美股四大指數與 VIX（SPX／IXIC／DJI／SOX／VIX）：yfinance 每日收盤（非即時）。

日線一律用 yfinance 批次抓取，寫進 candles（symbol ＝ 指數代號）；
報價寫進 quotes（market ＝ "index"）。抓不到就記錯誤、不以假資料頂替。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

from ..config import load_symbols
from . import twse

TAIPEI = timezone(timedelta(hours=8))


class IndexDataError(Exception):
    """大盤指數資料取用失敗。"""


def _num(value) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return None if number != number else number


def _indices() -> list[dict]:
    cfg = load_symbols()
    return [dict(item) for item in cfg.get("indices", []) if item.get("id") and item.get("yahoo")]


def _fetch_yahoo_sync(entries: list[dict], months: int) -> dict[str, tuple[list[dict], str]]:
    """批次抓日線；回傳 {id: (bars, 最後一根的日期字串)}。"""
    import yfinance as yf

    tickers = " ".join(item["yahoo"] for item in entries)
    data = yf.download(
        tickers,
        period=f"{months}mo",
        interval="1d",
        auto_adjust=False,
        progress=False,
        group_by="ticker",
        threads=True,
    )
    out: dict[str, tuple[list[dict], str]] = {}
    for item in entries:
        try:
            frame = data[item["yahoo"]].dropna(subset=["Close"])
        except Exception:  # noqa: BLE001
            continue
        bars: list[dict] = []
        last_date = ""
        for idx, row in frame.iterrows():
            close = _num(row.get("Close"))
            if close is None:
                continue
            ts = int(idx.to_pydatetime().timestamp() * 1000)
            bars.append(
                {
                    "ts": ts,
                    "open": _num(row.get("Open")),
                    "high": _num(row.get("High")),
                    "low": _num(row.get("Low")),
                    "close": close,
                    "volume": _num(row.get("Volume")),
                }
            )
            last_date = idx.strftime("%Y-%m-%d")
        if bars:
            out[item["id"]] = (bars, last_date)
    return out


def _quote_from_bars(item: dict, bars: list[dict], last_date: str) -> dict:
    last = bars[-1]
    prev = bars[-2] if len(bars) > 1 else None
    price = _num(last.get("close"))
    prev_close = _num(prev.get("close")) if prev else _num(last.get("open"))
    change = round(price - prev_close, 4) if price is not None and prev_close else None
    pct = round(change / prev_close * 100, 4) if change is not None and prev_close else None
    suffix = "收盤" if item.get("market") == "twse" else "美東收盤"
    return {
        "symbol": item["id"],
        "market": "index",
        "name": item["name"],
        "price": price,
        "prev_close": prev_close,
        "change": change,
        "change_pct": pct,
        "open": last.get("open"),
        "high": last.get("high"),
        "low": last.get("low"),
        "volume": last.get("volume"),
        "turnover": None,
        "ts": last["ts"],
        "source": "yfinance（每日收盤）",
        "delayed": 1,
        "as_of": f"{last_date} {suffix}" if last_date else None,
    }


async def _realtime_quote(client, item: dict, code: str) -> dict | None:
    """TWII 即時報價：沿用台股 MIS 解析，回傳形狀改成 market="index"。"""
    rows = await twse.fetch_realtime(client, [{"code": code, "market": "tse"}])
    if not rows:
        return None
    row = dict(rows[0])
    row.pop("order_book", None)
    row.update(
        {
            "symbol": item["id"],
            "market": "index",
            "name": item["name"],
            "delayed": 0,
            "as_of": None,
            "source": "mis.twse.com.tw",
        }
    )
    return row


async def fetch_all(client, months: int = 6) -> dict:
    """回傳 {"quotes": [...], "candles": {id: bars}, "errors": [...]}。"""
    entries = _indices()
    if not entries:
        return {"quotes": [], "candles": {}, "errors": ["symbols.json 沒有設定 indices"]}
    errors: list[str] = []
    try:
        yahoo = await asyncio.to_thread(_fetch_yahoo_sync, entries, months)
    except Exception as exc:  # noqa: BLE001
        yahoo = {}
        errors.append(f"yfinance：{type(exc).__name__}: {exc}")

    quotes: dict[str, dict] = {}
    candles: dict[str, list[dict]] = {}
    for item in entries:
        got = yahoo.get(item["id"])
        if not got:
            errors.append(f"{item['id']}：yfinance 沒有日線")
            continue
        bars, last_date = got
        candles[item["id"]] = bars
        quotes[item["id"]] = _quote_from_bars(item, bars, last_date)

    for item in entries:
        code = item.get("realtime_code")
        if not code:
            continue
        try:
            live = await _realtime_quote(client, item, code)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{item['id']} 即時：{type(exc).__name__}: {exc}")
            continue
        if live:
            quotes[item["id"]] = live
        else:
            errors.append(f"{item['id']} 即時：MIS 沒有回傳資料")

    return {"quotes": list(quotes.values()), "candles": candles, "errors": errors}
