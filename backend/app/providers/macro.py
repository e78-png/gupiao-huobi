"""美國總體經濟指標（FRED 公開 CSV 為主，BLS 備援，免金鑰）。

來源：
- **FRED 公開 CSV**：https://fred.stlouisfed.org/graph/fredgraph.csv?id=<ID>&cosd=<起始日>
  免金鑰、無查詢配額，一次一個序列。2026-12 實測：FRED 的 CDN 會卡住瀏覽器 UA
  （Mozilla/... 直接 ReadTimeout），curl 或 httpx 預設 UA 都能在數秒內回應，
  所以請求一律把 User-Agent 覆寫成 curl。
- **BLS Public Data API v1**：只在 FRED 失守時，替失業率（UNRATE）與非農總數
  （PAYEMS）備援。

單一序列以 FRED 代號為 `series_id`，分五組：殖利率曲線、利差與政策利率、
就業市場、非農就業分項、國際能源價格。日頻抓近 2 年、週頻近 5 年、月頻近 12 年。
"""
from __future__ import annotations

import asyncio
import csv
import io
import re
from datetime import date, datetime, timedelta, timezone

TAIPEI = timezone(timedelta(hours=8))

FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv"
BLS_API = "https://api.bls.gov/publicAPI/v1/timeseries/data"

_FRED_HEADERS = {"User-Agent": "curl/8.0"}
_ISODATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_FETCH_CONCURRENCY = 8
_LOOKBACK_DAYS = {"d": 730, "w": 365 * 5, "m": 365 * 12}

GROUPS: tuple[dict[str, str], ...] = (
    {
        "key": "yield_curve",
        "label": "美國公債殖利率曲線",
        "note": "財政部每日 par yield，天期由短到長。長端走高通常壓抑成長股估值。",
    },
    {
        "key": "rates",
        "label": "利差、通膨預期與政策利率",
        "note": "10Y−2Y／10Y−3M 負值＝倒掛；T5YIE／T10YIE 是名目與 TIPS 的殖利率差，即市場的通膨預期。",
    },
    {
        "key": "employment",
        "label": "美國就業市場",
        "note": "失業率、就業率、人數皆為月頻季調；初領／續領救濟金為週頻，職缺（JOLTS）再落後一個月。",
    },
    {
        "key": "payrolls",
        "label": "非農就業分項",
        "note": "各產業就業人數（千人）。「變化」欄是月增，也就是新聞說的產業新增就業；總數 PAYEMS 在上一組。",
    },
    {
        "key": "energy",
        "label": "國際能源價格",
        "note": "WTI／Brent 每桶美元（日頻）；零售汽油每加侖（週頻）；天然氣 Henry Hub 每百萬 BTU（日頻）。",
    },
)

SERIES: dict[str, dict[str, str]] = {
    # ---------- 殖利率曲線（每日） ----------
    "DGS1MO": {"name": "1個月期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "貼近聯準會政策利率的短端。"},
    "DGS3MO": {"name": "3個月期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "國庫券代表；與 10 年期構成 T10Y3M 利差。"},
    "DGS6MO": {"name": "6個月期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "財政部每日 par yield。"},
    "DGS1": {"name": "1年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "財政部每日 par yield。"},
    "DGS2": {"name": "2年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "對聯準會升降息預期最敏感。"},
    "DGS3": {"name": "3年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "財政部每日 par yield。"},
    "DGS5": {"name": "5年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "財政部每日 par yield。"},
    "DGS7": {"name": "7年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "財政部每日 par yield。"},
    "DGS10": {"name": "10年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "全球無風險利率錨，房貸利率與成長股估值的基準。"},
    "DGS20": {"name": "20年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "財政部每日 par yield。"},
    "DGS30": {"name": "30年期殖利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "yield_curve", "note": "長天期利率，反映財政與期限溢酬。"},
    # ---------- 利差、通膨預期與政策利率（每日） ----------
    "T10Y2Y": {"name": "10年減2年期利差", "unit": "%", "frequency": "每日", "freq": "d", "group": "rates", "note": "負值＝倒掛，歷史上的衰退前訊號。"},
    "T10Y3M": {"name": "10年減3個月期利差", "unit": "%", "frequency": "每日", "freq": "d", "group": "rates", "note": "紐約聯準會衰退機率模型採用這條利差。"},
    "DFII10": {"name": "10年期實質利率（TIPS）", "unit": "%", "frequency": "每日", "freq": "d", "group": "rates", "note": "名目殖利率扣掉市場通膨預期；走高＝金融條件轉緊。"},
    "T5YIE": {"name": "5年預期通膨", "unit": "%", "frequency": "每日", "freq": "d", "group": "rates", "note": "5 年期名目公債與 TIPS 的殖利率差。"},
    "T10YIE": {"name": "10年預期通膨", "unit": "%", "frequency": "每日", "freq": "d", "group": "rates", "note": "10 年期名目公債與 TIPS 的殖利率差。"},
    "EFFR": {"name": "聯邦基金有效利率", "unit": "%", "frequency": "每日", "freq": "d", "group": "rates", "note": "銀行隔夜拆借的實際成交利率，政策利率的落地價。"},
    # ---------- 就業市場（月頻為主） ----------
    "UNRATE": {"name": "失業率", "unit": "%", "frequency": "每月", "freq": "m", "group": "employment", "note": "16 歲以上民間人口失業比例（季調）。", "bls": "LNS14000000", "digits": "1"},
    "PAYEMS": {"name": "非農就業人數", "unit": "千人", "frequency": "每月", "freq": "m", "group": "employment", "note": "總非農就業（季調）。「變化」欄就是市場說的非農月增。", "bls": "CES0000000001"},
    "EMRATIO": {"name": "就業人口比例（就業率）", "unit": "%", "frequency": "每月", "freq": "m", "group": "employment", "note": "就業人數 ÷ 工作年齡人口。", "digits": "1"},
    "CIVPART": {"name": "勞動參與率", "unit": "%", "frequency": "每月", "freq": "m", "group": "employment", "note": "勞動力 ÷ 工作年齡人口；下降代表有人退出職場。", "digits": "1"},
    "U6RATE": {"name": "U-6 廣義失業率", "unit": "%", "frequency": "每月", "freq": "m", "group": "employment", "note": "含邊緣勞動力與因經濟因素兼職者，比官方失業率更寬。", "digits": "1"},
    "UNEMPLOY": {"name": "失業人數", "unit": "千人", "frequency": "每月", "freq": "m", "group": "employment", "note": "失業者總數（季調）。"},
    "CE16OV": {"name": "就業人數", "unit": "千人", "frequency": "每月", "freq": "m", "group": "employment", "note": "民間就業者總數（季調）。"},
    "CLF16OV": {"name": "勞動力人數", "unit": "千人", "frequency": "每月", "freq": "m", "group": "employment", "note": "就業＋失業（季調）。"},
    "UEMP27OV": {"name": "失業27週以上人數", "unit": "千人", "frequency": "每月", "freq": "m", "group": "employment", "note": "長期失業者，景氣尾段最容易惡化。"},
    "UEMPMEAN": {"name": "平均失業週數", "unit": "週", "frequency": "每月", "freq": "m", "group": "employment", "note": "失業者平均找工作花多久。"},
    "AWHAETP": {"name": "平均每週工時", "unit": "小時", "frequency": "每月", "freq": "m", "group": "employment", "note": "私部門平均週工時，先於招聘量反映需求。"},
    "CES0500000003": {"name": "平均時薪", "unit": "美元/小時", "frequency": "每月", "freq": "m", "group": "employment", "note": "私部門每小時平均薪資；月增率是薪資通膨的觀察點。"},
    "JTSJOL": {"name": "職缺數（JOLTS）", "unit": "千人", "frequency": "每月", "freq": "m", "group": "employment", "note": "非農職缺總數，比就業更早反映需求降溫。"},
    "ICSA": {"name": "初領失業救濟金人數", "unit": "人", "frequency": "每週", "freq": "w", "group": "employment", "note": "高頻就業指標，每週四公布前一週數字。"},
    "CCSA": {"name": "續領失業救濟金人數", "unit": "人", "frequency": "每週", "freq": "w", "group": "employment", "note": "持續領取失業救濟的人數，落後一週公布。"},
    # ---------- 非農就業分項（月頻，千人） ----------
    "USPRIV": {"name": "私部門", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "非農扣除政府。"},
    "USGOOD": {"name": "商品生產", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "採礦、營建、製造的合計。"},
    "USMINE": {"name": "採礦與伐木", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "含油氣開採。"},
    "USCONS": {"name": "營建業", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "利率敏感的產業。"},
    "MANEMP": {"name": "製造業", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "製造業就業人數。"},
    "USINFO": {"name": "資訊業", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "軟體、電信、媒體。"},
    "USFIRE": {"name": "金融保險與不動產", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "金融、保險、房地產。"},
    "USPBS": {"name": "專業與商業服務", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "會計、法律、顧問、臨時人力。"},
    "USEHS": {"name": "教育與健康照護", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "長期最穩定的就業支柱。"},
    "USLAH": {"name": "休閒餐旅業", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "餐飲、住宿、娛樂。"},
    "USTPU": {"name": "貿易運輸與公用事業", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "批發、零售、倉儲、運輸。"},
    "USGOVT": {"name": "政府", "unit": "千人", "frequency": "每月", "freq": "m", "group": "payrolls", "note": "聯邦、州與地方政府。"},
    # ---------- 國際能源價格 ----------
    "DCOILWTICO": {"name": "WTI 西德州原油", "unit": "美元/桶", "frequency": "每日", "freq": "d", "group": "energy", "note": "紐約輕質原油現貨（Cushing）。"},
    "DCOILBRENTEU": {"name": "Brent 布蘭特原油", "unit": "美元/桶", "frequency": "每日", "freq": "d", "group": "energy", "note": "歐洲基準原油現貨。"},
    "GASREGW": {"name": "美國零售汽油均價", "unit": "美元/加侖", "frequency": "每週", "freq": "w", "group": "energy", "note": "全美一般無鉛汽油零售均價。"},
    "DHHNGSP": {"name": "天然氣 Henry Hub", "unit": "美元/百萬BTU", "frequency": "每日", "freq": "d", "group": "energy", "note": "Henry Hub 現貨。"},
}


class MacroDataError(Exception):
    """總體資料取用失敗（附明確原因）。"""


def digits_for(series_id: str) -> int:
    """顯示小數位數：勞工統計局原本報 1 位小數的比率就照 1 位，不硬湊成 2 位。"""
    meta = SERIES[series_id]
    if meta.get("digits"):
        return int(meta["digits"])
    unit = meta["unit"]
    if unit in ("千人", "人"):
        return 0
    if unit in ("週", "小時"):
        return 1
    if unit in ("美元/加侖", "美元/百萬BTU"):
        return 3
    return 2


def _period_end(period: str) -> date | None:
    """BLS 月／季資料期的結束日（用來算實際落後幾天）。"""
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


def delay_days(period: str | None, today: date | None = None) -> int | None:
    """資料期到今天的落差天數（沒有資料期就回 None）。

    日／週頻的 period 是 YYYY-MM-DD（觀測日或週結束日），月頻是 YYYY-MM。
    """
    if not period:
        return None
    today = today or datetime.now(TAIPEI).date()
    if _ISODATE.match(period):
        try:
            return max(0, (today - date.fromisoformat(period)).days)
        except ValueError:
            return None
    end = _period_end(period)
    if end is None:
        return None
    return max(0, (today - end).days)


async def fetch_fred_series(client, series_id: str) -> list[dict]:
    """從 FRED 公開 CSV 取單一序列（新到舊）。送 curl UA 避開 CDN 的 UA 封鎖。"""
    meta = SERIES[series_id]
    start = (date.today() - timedelta(days=_LOOKBACK_DAYS[meta["freq"]])).isoformat()
    resp = await client.get(
        FRED_CSV,
        params={"id": series_id, "cosd": start},
        headers=_FRED_HEADERS,
    )
    if resp.status_code != 200:
        raise MacroDataError(f"FRED 回 {resp.status_code}：{series_id}")
    text = resp.text
    # FRED 對不存在的序列回 404 HTML 頁，狀態碼卻可能是 200 之外的組合，兩層都擋。
    if not text or text.lstrip().startswith("<"):
        raise MacroDataError(f"FRED 沒有 {series_id}（回 HTML）")
    rows = list(csv.reader(io.StringIO(text)))
    if len(rows) < 2:
        raise MacroDataError(f"FRED {series_id} 空資料")

    monthly = meta["freq"] == "m"
    by_period: dict[str, dict] = {}
    for row in rows[1:]:
        if len(row) < 2:
            continue
        day = row[0].strip()
        raw = row[-1].strip()
        if not day or raw in ("", ".", "NaN"):
            continue
        try:
            value = float(raw)
        except ValueError:
            continue
        period = day[:7] if monthly else day[:10]
        by_period[period] = {"series_id": series_id, "period": period, "value": value}
    if not by_period:
        raise MacroDataError(f"FRED {series_id} 沒有可用數值")
    return sorted(by_period.values(), key=lambda item: item["period"], reverse=True)


async def fetch_bls_series(client, series_id: str, years: int = 6) -> list[dict]:
    """從 BLS v1 取單一序列（依時間新到舊）；僅當 FRED 失守時當備援。"""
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
        period = f"{row.get('year')}-{int(str(row.get('period'))[1:]):02d}"
        out.append({"series_id": series_id, "period": period, "value": value})
    out.sort(key=lambda item: item["period"], reverse=True)
    return out


async def fetch_series(client, series_id: str) -> tuple[list[dict], str]:
    """單一序列：FRED 為主，失守且清單有 BLS 對照才走 BLS。回傳 (資料列, 來源)。"""
    errors: list[str] = []
    try:
        rows = await fetch_fred_series(client, series_id)
        if rows:
            return rows, "fred.stlouisfed.org（公開 CSV，免金鑰）"
    except Exception as exc:  # noqa: BLE001
        errors.append(f"FRED: {type(exc).__name__}: {exc}")
    bls_id = SERIES[series_id].get("bls")
    if bls_id:
        try:
            rows = await fetch_bls_series(client, bls_id)
            if rows:
                for item in rows:
                    item["series_id"] = series_id
                return rows, "bls.gov（Public Data API v1，免金鑰）"
        except Exception as exc:  # noqa: BLE001
            errors.append(f"BLS: {type(exc).__name__}: {exc}")
    raise MacroDataError("；".join(errors) or f"抓不到 {series_id}")


async def fetch_all(client) -> list[dict]:
    """所有總體序列，有限併發、各別容錯。"""
    gate = asyncio.Semaphore(_FETCH_CONCURRENCY)
    errors: list[str] = []

    async def _one(series_id: str) -> list[dict]:
        async with gate:
            try:
                data, source = await fetch_series(client, series_id)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{series_id}: {type(exc).__name__}: {exc}")
                return []
            for item in data:
                item["source"] = source
            return data

    chunks = await asyncio.gather(*(_one(series_id) for series_id in SERIES))
    rows = [row for chunk in chunks for row in chunk]
    if not rows:
        raise MacroDataError("；".join(errors) or "總體資料全部抓取失敗")
    return rows
