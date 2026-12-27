"""台股資料源。

盤中即時：mis.twse.com.tw（官方，約 3–5 秒延遲），一次請求可批次帶多檔。
盤後日線：www.twse.com.tw/exchangeReport/STOCK_DAY（每月一包、民國日期）。

注意：TWSE 對短時間大量請求會回 308 重新導向（等同限流），因此抓日線時
以低併發＋節流＋退避重試處理，避免被導去首頁。
"""
from __future__ import annotations

import asyncio
import datetime as dt
import re
import time
from datetime import timedelta, timezone
from typing import Iterable

import httpx

from ..config import TWSE_DAILY_URL, TWSE_REALTIME_URL

TAIPEI = timezone(timedelta(hours=8))

_ROW_FIELDS = {
    "日期": "date",
    "成交股數": "volume",
    "開盤價": "open",
    "最高價": "high",
    "最低價": "low",
    "收盤價": "close",
    "漲跌價差": "change",
}

RETRY_STATUS = {308, 429, 500, 502, 503, 504}

# TWSE 對短時間併發請求會回 308（重新導向，等同限流）。
# 實測：單一請求正常，併發 2–4 檔就會被導走，因此日線抓取一律序列化＋間隔。
DAILY_MIN_INTERVAL = 1.1
DAILY_COOLDOWN = 4.0
_daily_lock = asyncio.Lock()
_last_daily_request = 0.0


async def _get_daily_page(client: httpx.AsyncClient, params: dict) -> httpx.Response:
    """序列化並節流地抓取 TWSE 日線頁。"""
    global _last_daily_request
    async with _daily_lock:
        gap = DAILY_MIN_INTERVAL - (time.monotonic() - _last_daily_request)
        if gap > 0:
            await asyncio.sleep(gap)
        try:
            return await client.get(TWSE_DAILY_URL, params=params)
        finally:
            _last_daily_request = time.monotonic()


def _f(value) -> float | None:
    if value is None:
        return None
    text = str(value).replace(",", "").replace("+", "").replace("%", "").strip()
    if text in ("", "--", "N/A", "X0.00", "null", "None", "---"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


def ex_ch(code: str, market: str = "tse") -> str:
    return f"{market}_{code}.tw"


def _order_book(item: dict) -> dict | None:
    """五檔買賣（mis.twse 欄位：a=賣五檔價、b=買五檔價、f=賣五檔量、g=買五檔量）。

    單位查證（2026-12-13）：TWSE「集中市場交易制度介紹」明文寫「對外揭示撮合後未成交
    買賣五檔價量（…10張…）」「未成交最高五檔買進申報價格與張數」，
    來源：https://www.twse.com.tw/zh/products/system/trading.html
    因此 f／g 以「張」解讀，數值原樣保存不做換算（v＝累積成交量同為張）。
    交叉檢查：同日 0050 五檔量 373/943/868/1180/562 與成交量 338,925 同量級。
    """
    def levels(prices: str, sizes: str) -> list[dict]:
        price_list = [x for x in str(prices or "").split("_") if x]
        size_list = [x for x in str(sizes or "").split("_") if x]
        out: list[dict] = []
        for index, raw in enumerate(price_list[:5]):
            size = None
            if index < len(size_list):
                size = _f(size_list[index])
            out.append({"price": _f(raw), "size": size})
        return out

    asks = levels(item.get("a", ""), item.get("f", ""))
    bids = levels(item.get("b", ""), item.get("g", ""))
    if not asks and not bids:
        return None
    return {
        "asks": asks,
        "bids": bids,
        "time": str(item.get("t") or "") or None,
        "date": str(item.get("d") or "") or None,
    }


async def fetch_realtime(client: httpx.AsyncClient, codes: Iterable[dict]) -> list[dict]:
    """一次請求帶多檔即時報價。codes 為 [{"code": ..., "market": "tse"|"otc"}]。"""
    items = [c for c in codes if c.get("code")]
    if not items:
        return []
    params = {
        "ex_ch": "|".join(ex_ch(c["code"], c.get("market", "tse")) for c in items),
        "json": "1",
        "delay": "0",
    }
    resp = await client.get(TWSE_REALTIME_URL, params=params)
    resp.raise_for_status()
    data = resp.json()
    out: list[dict] = []
    for item in data.get("msgArray") or []:
        code = str(item.get("c", "")).strip()
        if not code:
            continue
        # mis.twse 欄位（實測對照 TWSE STOCK_DAY 確認）：
        #   z = 最新價／盤後官方收盤價（與 STOCK_DAY「收盤價」一致）
        #   y = 昨收價（= 收盤價 - 漲跌價差）
        #   pz = 最後一筆成交價（盤中與 z 相同，盤後收盤競價可能與 z 不同）
        price = _f(item.get("z"))
        if price is None:
            price = _f(item.get("pz"))
        prev = _f(item.get("y"))
        change = None
        pct = None
        if price is not None and prev:
            change = round(price - prev, 4)
            pct = round((price - prev) / prev * 100, 4)
        date = str(item.get("d", ""))
        t = str(item.get("t", ""))
        ts = None
        if len(date) == 8 and t:
            try:
                ts = int(dt.datetime.strptime(date + t, "%Y%m%d%H:%M:%S").timestamp() * 1000)
            except ValueError:
                ts = None
        out.append(
            {
                "symbol": code,
                "market": "twse",
                "name": item.get("n") or code,
                "price": price,
                "prev_close": prev,
                "change": change,
                "change_pct": pct,
                "open": _f(item.get("o")),
                "high": _f(item.get("h")),
                "low": _f(item.get("l")),
                "volume": _f(item.get("v")),
                "turnover": _f(item.get("fv")),
                "ts": ts,
                "source": "mis.twse.com.tw",
                "order_book": _order_book(item),
            }
        )
    return out


def _parse_roc_date(text: str) -> int | None:
    text = str(text).strip().replace(" ", "")
    m = re.match(r"^(\d{2,3})/(\d{1,2})/(\d{1,2})$", text)
    if not m:
        return None
    year = int(m.group(1)) + 1911
    try:
        d = dt.date(year, int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None
    return int(dt.datetime(d.year, d.month, d.day).timestamp() * 1000)


def _prev_month(year: int, month: int) -> tuple[int, int]:
    month -= 1
    if month == 0:
        month = 12
        year -= 1
    return year, month


async def fetch_daily(client: httpx.AsyncClient, code: str, months: int = 5) -> list[dict]:
    """抓指定股票的日線（往前回溯 months 個月），遇到限流會退避重試。"""
    bars: dict[int, dict] = {}
    today = dt.date.today()
    year, month = today.year, today.month
    for _ in range(months):
        params = {"response": "json", "date": f"{year}{month:02d}01", "stockNo": code}
        payload = None
        for attempt in range(3):
            try:
                resp = await _get_daily_page(client, params)
            except Exception:
                await asyncio.sleep(1.2 * (attempt + 1))
                continue
            if resp.status_code == 200:
                try:
                    payload = resp.json()
                except Exception:
                    payload = None
                break
            if resp.status_code in RETRY_STATUS:
                await asyncio.sleep(DAILY_COOLDOWN)
                continue
            break
        if payload and payload.get("stat") == "OK" and payload.get("data"):
            fields = [str(f).strip() for f in payload.get("fields", [])]
            for row in payload.get("data", []):
                record = {}
                for idx, name in enumerate(fields):
                    key = _ROW_FIELDS.get(name)
                    if key and idx < len(row):
                        record[key] = row[idx]
                ts = _parse_roc_date(record.get("date", ""))
                if ts is None:
                    continue
                shares = _f(record.get("volume"))
                bars[ts] = {
                    "ts": ts,
                    "open": _f(record.get("open")),
                    "high": _f(record.get("high")),
                    "low": _f(record.get("low")),
                    "close": _f(record.get("close")),
                    # STOCK_DAY 的「成交股數」是股，統一換算成「張」（= 1,000 股），
                    # 與 mis 報價的 v 欄位單位一致
                    "volume": round(shares / 1000, 3) if shares is not None else None,
                }
        year, month = _prev_month(year, month)
        await asyncio.sleep(0.6)
    return [bars[k] for k in sorted(bars)]


async def fetch_daily_for_meta(
    client: httpx.AsyncClient, code: str, market: str = "tse", months: int = 5
) -> tuple[list[dict], str]:
    """依上市／上櫃取得日線。上櫃（otc）走 yfinance .TWO，成交量由股換算成張。"""
    if market == "otc":
        from . import us as us_provider

        bars, source = await us_provider.fetch_daily(f"{code}.TWO", months)
        converted = []
        for bar in bars:
            volume = bar.get("volume")
            converted.append(
                {
                    **bar,
                    "volume": round(float(volume) / 1000, 3) if volume is not None else None,
                }
            )
        return converted, f"{source} (.TWO)"
    return await fetch_daily(client, code, months), "twse.STOCK_DAY"


def quote_from_bars(symbol: str, name: str, bars: list[dict], source: str) -> dict:
    """由日線最後兩根組出收盤報價（MIS 沒有即時值時的備援）。"""
    last = bars[-1]
    prev_close = bars[-2]["close"] if len(bars) >= 2 else last.get("open")
    price = float(last["close"]) if last.get("close") is not None else None
    prev = float(prev_close) if prev_close is not None else None
    change = round(price - prev, 4) if price is not None and prev else None
    change_pct = round(change / prev * 100, 4) if change is not None and prev else None
    ts = int(last["ts"])
    session = dt.datetime.fromtimestamp(ts / 1000, tz=TAIPEI).strftime("%Y-%m-%d")
    return {
        "symbol": symbol,
        "market": "twse",
        "name": name or symbol,
        "price": price,
        "prev_close": prev,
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
        "as_of": f"{session} 收盤",
    }


async def fetch_quote_with_fallback(
    client: httpx.AsyncClient,
    code: str,
    market: str = "tse",
    name: str | None = None,
    months: int = 1,
) -> dict | None:
    """先抓 MIS 即時報價；抓不到或沒有成交價時退回日線收盤。"""
    rows = await fetch_realtime(client, [{"code": code, "market": market}])
    if rows and rows[0].get("price") is not None:
        return rows[0]
    bars, source = await fetch_daily_for_meta(client, code, market, months)
    if bars:
        return quote_from_bars(code, name or code, bars, source)
    return rows[0] if rows else None
