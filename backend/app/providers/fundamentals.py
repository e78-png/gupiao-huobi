"""基本面資料：本益比、股息殖利率、股價淨值比。

**來源（皆免金鑰）**
- 台股：臺灣證券交易所 OpenAPI `exchangeReport/BWIBBU_ALL`（官方公開資料，
  一次回傳全部上市公司的本益比／殖利率／股價淨值比與資料日期）。
- 美股：yfinance（Apache-2.0）的 Yahoo Finance 快照欄位 trailingPE／priceToBook／
  dividendRate；殖利率由 dividendRate ÷ 最新收盤價自行算出，公式寫在回傳值裡。

抓不到的欄位一律回 None，並把錯誤列在 errors；**不以任何預設值或估計值替代**。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Iterable

import httpx

TWSE_FUNDAMENTALS_URL = "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL"
TPEX_FUNDAMENTALS_URL = "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis"
TAIPEI = timezone(timedelta(hours=8))

# 台股殖利率在 BWIBBU_ALL 是百分比數值（3.40 = 3.40%），美股這裡統一換算成百分比，
# 讓上層與前端只需要一種單位。
SOURCE_TWSE = "TWSE OpenAPI BWIBBU_ALL"
SOURCE_TPEX = "TPEx OpenAPI tpex_mainboard_peratio_analysis"
SOURCE_US = "yfinance（Yahoo Finance 每日收盤口徑）"


def _num(value) -> float | None:
    """寬鬆解析數字；"--"、空字串、NaN 一律 None。"""
    if value is None:
        return None
    text = str(value).replace(",", "").replace("%", "").strip()
    if text in ("", "-", "--", "N/A", "null", "None"):
        return None
    try:
        number = float(text)
    except ValueError:
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    return number


def roc_to_iso(value: str) -> str | None:
    """民國日期 1151211 → 2026-12-11；解析不了就回 None（不猜）。"""
    text = str(value or "").strip()
    if len(text) != 7 or not text.isdigit():
        return None
    try:
        year = int(text[:3]) + 1911
        month, day = int(text[3:5]), int(text[5:7])
        return datetime(year, month, day).date().isoformat()
    except ValueError:
        return None


async def fetch_tpex(client: httpx.AsyncClient, codes: Iterable[str]) -> tuple[list[dict], list[str]]:
    """上櫃股票基本面（TPEx OpenAPI；欄位名稱與 TWSE 不同）。"""
    wanted = {str(code).strip() for code in codes if str(code).strip()}
    if not wanted:
        return [], []
    try:
        response = await client.get(
            TPEX_FUNDAMENTALS_URL, headers={"Accept": "application/json"}, timeout=30.0
        )
        response.raise_for_status()
        payload = response.json()
    except Exception as exc:  # noqa: BLE001
        return [], [f"TPEx 基本面失敗：{type(exc).__name__}: {exc}"]
    if not isinstance(payload, list):
        return [], ["TPEx 基本面回應不是陣列"]
    fetched_at = int(datetime.now(TAIPEI).timestamp() * 1000)
    rows: list[dict] = []
    for item in payload:
        code = str(item.get("SecuritiesCompanyCode") or "").strip()
        if code not in wanted:
            continue
        rows.append(
            {
                "symbol": code,
                "market": "twse",
                "name": item.get("CompanyName") or code,
                "pe": _num(item.get("PriceEarningRatio")),
                "dividend_yield": _num(item.get("YieldRatio")),
                "pb": _num(item.get("PriceBookRatio")),
                "as_of": roc_to_iso(str(item.get("Date") or "")),
                "source": SOURCE_TPEX,
                "fetched_at": fetched_at,
            }
        )
    missing = sorted(wanted - {row["symbol"] for row in rows})
    if missing:
        return rows, ["TPEx 沒有這些上櫃代號：" + "、".join(missing)]
    return rows, []


async def fetch_twse(client: httpx.AsyncClient, codes: Iterable[str]) -> tuple[list[dict], list[str]]:
    """抓台股基本面，只保留自選清單內的代號。"""
    wanted = {str(code).strip() for code in codes if str(code).strip()}
    errors: list[str] = []
    try:
        response = await client.get(
            TWSE_FUNDAMENTALS_URL,
            headers={"Accept": "application/json"},
            timeout=30.0,
        )
        response.raise_for_status()
        payload = response.json()
    except Exception as exc:  # noqa: BLE001
        return [], [f"TWSE BWIBBU_ALL 失敗：{type(exc).__name__}: {exc}"]
    if not isinstance(payload, list):
        return [], ["TWSE BWIBBU_ALL 回應不是陣列"]
    fetched_at = int(datetime.now(TAIPEI).timestamp() * 1000)
    rows: list[dict] = []
    for item in payload:
        code = str(item.get("Code") or "").strip()
        if not code or (wanted and code not in wanted):
            continue
        as_of = roc_to_iso(str(item.get("Date") or ""))
        rows.append(
            {
                "symbol": code,
                "market": "twse",
                "name": item.get("Name") or code,
                "pe": _num(item.get("PEratio")),
                "dividend_yield": _num(item.get("DividendYield")),
                "pb": _num(item.get("PBratio")),
                "as_of": as_of,
                "source": SOURCE_TWSE,
                "fetched_at": fetched_at,
            }
        )
    missing = sorted(wanted - {row["symbol"] for row in rows})
    if missing:
        errors.append("TWSE BWIBBU_ALL 沒有這些代號：" + "、".join(missing))
    return rows, errors


def _us_row(symbol: str, name: str, info: dict) -> dict:
    """把 yfinance info 轉成統一欄位；殖利率由股息與價格算出，公式一併回傳。"""
    pe = _num(info.get("trailingPE"))
    pb = _num(info.get("priceToBook"))
    price = _num(info.get("regularMarketPrice")) or _num(info.get("currentPrice"))
    rate = _num(info.get("dividendRate"))
    if rate is None:
        rate = _num(info.get("trailingAnnualDividendRate"))
    dividend_yield = None
    yield_basis = None
    if rate is not None and price:
        dividend_yield = round(rate / price * 100.0, 4)
        yield_basis = f"dividendRate {rate} ÷ 價格 {price} × 100（yfinance 欄位）"
    elif rate is not None:
        yield_basis = "yfinance 有 dividendRate 但沒有可用價格，殖利率無法計算"
    else:
        yield_basis = "yfinance 沒有 dividendRate（可能不配息）"
    return {
        "symbol": symbol.upper(),
        "market": "us",
        "name": name or symbol.upper(),
        "pe": pe,
        "dividend_yield": dividend_yield,
        "pb": pb,
        "as_of": datetime.now(TAIPEI).date().isoformat() + " 抓取日",
        "source": SOURCE_US,
        "fetched_at": int(datetime.now(TAIPEI).timestamp() * 1000),
        "yield_basis": yield_basis,
    }


def _fetch_us_sync(items: Iterable[dict]) -> tuple[list[dict], list[str]]:
    import yfinance as yf
    from concurrent.futures import ThreadPoolExecutor

    pairs = []
    for item in items:
        symbol = str(item.get("code") or "").upper()
        if symbol:
            pairs.append((symbol, item.get("name") or symbol))

    def fetch_one(pair: tuple[str, str]) -> tuple[dict | None, str | None]:
        symbol, name = pair
        try:
            info = yf.Ticker(symbol).info or {}
            return _us_row(symbol, name, info), None
        except Exception as exc:  # noqa: BLE001
            return None, f"{symbol}：{type(exc).__name__}: {exc}"

    if not pairs:
        return [], []
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(fetch_one, pairs))
    rows = [row for row, error in results if row is not None and error is None]
    errors = [error for _row, error in results if error]
    return rows, errors


async def fetch_us(items: Iterable[dict]) -> tuple[list[dict], list[str]]:
    """美股基本面（yfinance 在執行緒裡跑，避免阻塞事件迴圈）。"""
    return await asyncio.to_thread(_fetch_us_sync, list(items))


async def fetch_all(client: httpx.AsyncClient, twse_items: Iterable[dict], us_items: Iterable[dict]) -> dict:
    """一次抓兩種市場；上市走上 TWSE、上櫃走 TPEx，單一來源失敗不影響其他來源。

    twse_items 是 symbols.json 的項目（含 code 與 market＝tse／otc）。
    """
    items = list(twse_items)
    listed = [str(i.get("code")) for i in items if str(i.get("market") or "tse") != "otc"]
    otc = [str(i.get("code")) for i in items if str(i.get("market") or "tse") == "otc"]
    twse_rows, twse_errors = await fetch_twse(client, listed)
    tpex_rows, tpex_errors = await fetch_tpex(client, otc)
    us_rows, us_errors = await fetch_us(us_items)
    rows = twse_rows + tpex_rows + us_rows
    return {
        "rows": rows,
        "errors": twse_errors + tpex_errors + us_errors,
        "twse_count": len(twse_rows),
        "tpex_count": len(tpex_rows),
        "us_count": len(us_rows),
    }
