"""美國總體經濟指標（免金鑰）。

主來源：**BLS Public Data API v1**（美國勞工統計局）
    https://api.bls.gov/publicAPI/v1/timeseries/data/<SERIES_ID>
    - `LNS14000000`：失業率（Civilian Unemployment Rate，%）
    - `CES0000000001`：非農就業人數（Total Nonfarm Employment，千人）
    免金鑰、免註冊；回應含資料期（year/period）與數值。

備援：**FRED 公開 CSV**（fredgraph.csv?id=UNRATE／PAYEMS），同樣免金鑰。

資料是**每月**發布，資料期（例如 2026-11）與發布時間有落差，
所以每個序列都會標出實際落後幾天（delay_days），不寫死。
"""
from __future__ import annotations

import asyncio
import csv
import io
from datetime import date, datetime, timedelta, timezone

TAIPEI = timezone(timedelta(hours=8))

BLS_API = "https://api.bls.gov/publicAPI/v1/timeseries/data"
FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv"

SERIES: dict[str, dict[str, str]] = {
    "LNS14000000": {
        "name": "美國失業率",
        "unit": "%",
        "frequency": "每月",
        "fred": "UNRATE",
        "note": "Civilian Unemployment Rate（16 歲以上民間人口，含AZY 就業人口）。",
    },
    "CES0000000001": {
        "name": "美國非農就業人數",
        "unit": "千人",
        "frequency": "每月",
        "fred": "PAYEMS",
        "note": "Total Nonfarm Employment（千人），季調。",
    },
}


class MacroDataError(Exception):
    """總體資料取用失敗（附明確原因）。"""


def _period_key(year: str, period: str) -> str:
    """BLS 的 M11 → 2026-11；Q1 → 2026-Q1。"""
    if period.startswith("M"):
        return f"{year}-{int(period[1:]):02d}"
    if period.startswith("Q"):
        return f"{year}-Q{int(period[1:])}"
    if period.startswith("S"):
        return f"{year}-S{int(period[1:])}"
    return f"{year}-{period}"


def _period_end(period: str) -> date | None:
    """資料期的結束日（用來算實際落後幾天）。"""
    try:
        if "-Q" in period:
            year, quarter = period.split("-Q")
            month = int(quarter) * 3
            return date(int(year), month, 1)
        if len(period) == 7:
            year, month = period.split("-")
            if month == "12":
                return date(int(year), 12, 31)
            return date(int(year), int(month) + 1, 1) - timedelta(days=1)
    except (TypeError, ValueError):
        return None
    return None


def delay_days(period: str, today: date | None = None) -> int | None:
    """資料期結束到今天的落差天數（沒有資料期就回 None）。"""
    end = _period_end(period)
    if end is None:
        return None
    return max(0, ((today or datetime.now(TAIPEI).date()) - end).days)


async def fetch_bls_series(client, series_id: str, years: int = 6) -> list[dict]:
    """從 BLS v1 取單一序列（依時間新到舊）。"""
    start_year = date.today().year - years
    resp = await client.get(
        f"{BLS_API}/{series_id}",
        params={"startyear": str(start_year), "endyear": str(date.today().year)},
    )
    if resp.status_code != 200:
        raise MacroDataError(f"BLS 回 {resp.status_code}：{series_id}")
    payload = resp.json()
    if payload.get("status") != "REQUEST_SUCCEEDED":
        raise MacroDataError(f"BLS 查詢失敗：{payload.get('message')}")
    series = (payload.get("Results") or {}).get("series") or []
    if not series:
        raise MacroDataError(f"BLS 沒有回傳 {series_id} 的資料")
    out: list[dict] = []
    for row in series[0].get("data") or []:
        try:
            value = float(row.get("value"))
        except (TypeError, ValueError):
            continue
        out.append(
            {
                "series_id": series_id,
                "period": _period_key(str(row.get("year")), str(row.get("period"))),
                "value": value,
                "latest": bool(row.get("latest")),
            }
        )
    out.sort(key=lambda item: item["period"], reverse=True)
    return out


async def fetch_fred_series(client, fred_id: str) -> list[dict]:
    """FRED 公開 CSV 備援（免金鑰）。"""
    resp = await client.get(FRED_CSV, params={"id": fred_id})
    if resp.status_code != 200:
        raise MacroDataError(f"FRED 回 {resp.status_code}：{fred_id}")
    text = resp.read().decode("utf-8", "replace")
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise MacroDataError(f"FRED 沒有回傳 {fred_id} 的資料")
    header = [item.strip().lower() for item in rows[0]]
    date_idx = 0
    value_idx = 1
    if len(header) >= 2 and header[0] in ("observation_date", "date"):
        date_idx = 0
        value_idx = 1
    out: list[dict] = []
    for row in rows[1:]:
        if len(row) <= value_idx:
            continue
        raw_date = row[date_idx].strip()
        raw_value = row[value_idx].strip()
        if raw_value in ("", "."):
            continue
        try:
            value = float(raw_value)
        except ValueError:
            continue
        out.append({"period": raw_date[:7], "value": value, "latest": False})
    out.sort(key=lambda item: item["period"], reverse=True)
    return out


async def fetch_series(client, series_id: str, years: int = 6) -> tuple[list[dict], str]:
    """單一序列：主來源 BLS，失敗才走 FRED。回傳 (資料列, 實際使用的來源)。"""
    errors: list[str] = []
    try:
        rows = await fetch_bls_series(client, series_id, years)
        if rows:
            return rows, "bls.gov（Public Data API v1，免金鑰）"
    except Exception as exc:  # noqa: BLE001
        errors.append(f"BLS: {type(exc).__name__}: {exc}")
    fred_id = SERIES.get(series_id, {}).get("fred")
    if fred_id:
        try:
            rows = await fetch_fred_series(client, fred_id)
            if rows:
                return rows, "fred.stlouisfed.org（公開 CSV，免金鑰）"
        except Exception as exc:  # noqa: BLE001
            errors.append(f"FRED: {type(exc).__name__}: {exc}")
    raise MacroDataError("；".join(errors) or f"抓不到 {series_id}")


async def fetch_all(client) -> list[dict]:
    """所有總體序列（BLS 為主）。"""
    errors: list[str] = []
    rows: list[dict] = []
    for series_id in SERIES:
        try:
            data, source = await fetch_series(client, series_id)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{series_id}: {type(exc).__name__}: {exc}")
            continue
        for item in data:
            item["source"] = source
            rows.append(item)
    if not rows:
        raise MacroDataError("；".join(errors) or "總體資料全部抓取失敗")
    return rows
