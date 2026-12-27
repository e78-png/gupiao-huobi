"""台股月營收與季度財報關鍵指標（TWSE／TPEx OpenAPI，免金鑰）。

來源（皆為官方公開資料）：
- 上市月營收：https://openapi.twse.com.tw/v1/opendata/t187ap05_L
- 上櫃月營收：https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O
- 上市財報：https://openapi.twse.com.tw/v1/opendata/t187ap06_L_{ci,basi,bd,fh,ins,mim}
  （綜合損益表）與 t187ap07_L_{...}（資產負債表）
- 上櫃財報：https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap06_O_{ci,bd}
  與 mopsfin_t187ap07_O_{ci,bd}（目前上櫃 OpenAPI 其餘業別回空白）

原始金額單位為新台幣千元；季報數字為年初至今累計。抓不到的欄位一律留 None，
不補 0 或估計值；百分比只在分子分母都有值且分母大於 0 時才計算。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

TWSE_OPENAPI = "https://openapi.twse.com.tw/v1/opendata"
TPEX_OPENAPI = "https://www.tpex.org.tw/openapi/v1"
TWSE_REVENUE_URL = f"{TWSE_OPENAPI}/t187ap05_L"
TPEX_REVENUE_URL = f"{TPEX_OPENAPI}/mopsfin_t187ap05_O"

TWSE_STATEMENT_VARIANTS: tuple[tuple[str, str], ...] = (
    ("ci", "一般業"),
    ("basi", "銀行業"),
    ("bd", "證券期貨業"),
    ("fh", "金融控股公司"),
    ("ins", "保險業"),
    ("mim", "異業"),
)
TPEX_STATEMENT_VARIANTS: tuple[tuple[str, str], ...] = (
    ("ci", "一般業"),
    ("bd", "證券期貨業"),
)

SOURCE_TWSE_REVENUE = "TWSE OpenAPI t187ap05_L（月營收）"
SOURCE_TPEX_REVENUE = "TPEx OpenAPI mopsfin_t187ap05_O（月營收）"
SOURCE_TWSE_FIN = "TWSE OpenAPI t187ap06_L_*／t187ap07_L_*（財務報表）"
SOURCE_TPEX_FIN = "TPEx OpenAPI mopsfin_t187ap06_O_*／mopsfin_t187ap07_O_*（財務報表）"
TAIPEI = timezone(timedelta(hours=8))


def _num(value: Any) -> float | None:
    """寬鬆解析數字；空字串、「--」、NaN 一律 None。"""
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


def _get(item: dict, *keys: str) -> Any:
    for key in keys:
        value = item.get(key)
        if value not in (None, ""):
            return value
    return None


def _text(item: dict, *keys: str) -> str:
    return str(_get(item, *keys) or "").strip()


def _year(value: Any) -> int | None:
    """民國年（115）或西元年（2026）→ 西元年。"""
    number = _num(value)
    if number is None or number <= 0:
        return None
    year = int(number)
    if year < 1912:
        year += 1911
    return year if 1990 <= year <= 2100 else None


def _season(value: Any) -> int | None:
    number = _num(value)
    if number is None:
        return None
    season = int(number)
    return season if 1 <= season <= 4 else None


def _roc_date(value: Any) -> str | None:
    """民國日期 1151227 → 2026-12-27；西元 YYYYMMDD 也接受。"""
    text = str(value or "").strip()
    if len(text) == 7 and text.isdigit():
        year = int(text[:3]) + 1911
        month, day = int(text[3:5]), int(text[5:7])
    elif len(text) == 8 and text.isdigit():
        year = int(text[:4])
        month, day = int(text[4:6]), int(text[6:8])
    else:
        return None
    try:
        return datetime(year, month, day).date().isoformat()
    except ValueError:
        return None


def _revenue_period(value: Any) -> str | None:
    """資料年月 11511 → 2026-11。"""
    text = str(value or "").strip()
    if not text.isdigit():
        return None
    if len(text) == 5:
        year = int(text[:3]) + 1911
        month_text = text[3:]
    elif len(text) == 6 and int(text[:4]) >= 1912:
        year = int(text[:4])
        month_text = text[4:]
    elif len(text) == 6:
        year = int(text[:3]) + 1911
        month_text = text[3:]
    else:
        return None
    month = int(month_text)
    if not 1 <= month <= 12:
        return None
    return f"{year:04d}-{month:02d}"


def _now_ms() -> int:
    return int(datetime.now(TAIPEI).timestamp() * 1000)


def _ratio(numerator: float | None, denominator: float | None) -> float | None:
    if numerator is None or denominator is None or denominator <= 0:
        return None
    return round(numerator / denominator * 100.0, 2)


def parse_revenue(payload: list, market: str, source: str) -> list[dict]:
    """官方月營收陣列 → DB 列。"""
    fetched_at = _now_ms()
    rows: list[dict] = []
    if not isinstance(payload, list):
        return rows
    for item in payload:
        if not isinstance(item, dict):
            continue
        code = _text(item, "公司代號", "SecuritiesCompanyCode")
        period = _revenue_period(_get(item, "資料年月"))
        if not code or not period:
            continue
        rows.append(
            {
                "symbol": code,
                "period": period,
                "market": market,
                "name": _text(item, "公司名稱", "CompanyName") or code,
                "industry": _text(item, "產業別") or None,
                "revenue": _num(_get(item, "營業收入-當月營收")),
                "mom_pct": _num(_get(item, "營業收入-上月比較增減(%)")),
                "yoy_pct": _num(_get(item, "營業收入-去年同月增減(%)")),
                "cum_revenue": _num(_get(item, "累計營業收入-當月累計營收")),
                "cum_yoy_pct": _num(_get(item, "累計營業收入-前期比較增減(%)")),
                "as_of": _roc_date(_get(item, "出表日期")),
                "source": source,
                "fetched_at": fetched_at,
            }
        )
    return rows


def _income_fields(item: dict, statement_type: str) -> dict:
    interest_net = _num(_get(item, "利息淨收益"))
    non_interest = _num(_get(item, "利息以外淨損益", "利息以外淨收益"))
    revenue: float | None = None
    if statement_type in ("basi", "fh") and interest_net is not None and non_interest is not None:
        revenue = interest_net + non_interest
    if revenue is None:
        revenue = _num(_get(item, "營業收入", "收入", "收益", "淨收益"))
    if revenue is None and interest_net is not None and non_interest is not None:
        revenue = interest_net + non_interest
    cost = _num(_get(item, "營業成本"))
    gross_profit = _num(_get(item, "營業毛利（毛損）淨額", "營業毛利（毛損）", "營業毛利"))
    if gross_profit is None and revenue is not None and cost is not None:
        gross_profit = revenue - cost
    operating_income = _num(_get(item, "營業利益（損失）", "營業利益"))
    pretax_income = _num(
        _get(
            item,
            "稅前淨利（淨損）",
            "繼續營業單位稅前淨利（淨損）",
            "繼續營業單位稅前純益（純損）",
            "繼續營業單位稅前損益",
        )
    )
    net_income = _num(
        _get(
            item,
            "本期淨利（淨損）",
            "本期稅後淨利（淨損）",
            "繼續營業單位本期淨利（淨損）",
            "本期稅後淨利",
        )
    )
    parent_net_income = _num(
        _get(item, "淨利（淨損）歸屬於母公司業主", "淨利（損）歸屬於母公司業主")
    )
    eps = _num(_get(item, "基本每股盈餘（元）", "基本每股盈餘"))
    net_for_margin = parent_net_income if parent_net_income is not None else net_income
    return {
        "revenue": revenue,
        "gross_profit": gross_profit,
        "gross_margin_pct": _ratio(gross_profit, revenue),
        "operating_income": operating_income,
        "operating_margin_pct": _ratio(operating_income, revenue),
        "pretax_income": pretax_income,
        "net_income": net_income,
        "parent_net_income": parent_net_income,
        "net_margin_pct": _ratio(net_for_margin, revenue),
        "eps": eps,
    }


def parse_income(payload: list, market: str, statement_type: str, statement_label: str, source: str) -> list[dict]:
    """綜合損益表陣列 → 中介列（尚未合併資產負債表）。"""
    fetched_at = _now_ms()
    rows: list[dict] = []
    if not isinstance(payload, list):
        return rows
    for item in payload:
        if not isinstance(item, dict):
            continue
        code = _text(item, "公司代號", "SecuritiesCompanyCode")
        year = _year(_get(item, "年度", "Year"))
        season = _season(_get(item, "季別", "Season"))
        if not code or year is None or season is None:
            continue
        rows.append(
            {
                "symbol": code,
                "year": year,
                "season": season,
                "market": market,
                "name": _text(item, "公司名稱", "CompanyName") or code,
                "statement_type": statement_type,
                "statement_label": statement_label,
                **_income_fields(item, statement_type),
                "as_of": _roc_date(_get(item, "出表日期", "Date")),
                "source": source,
                "fetched_at": fetched_at,
            }
        )
    return rows


def parse_balance(payload: list, market: str, statement_type: str, statement_label: str, source: str) -> list[dict]:
    """資產負債表陣列 → 中介列。"""
    fetched_at = _now_ms()
    rows: list[dict] = []
    if not isinstance(payload, list):
        return rows
    for item in payload:
        if not isinstance(item, dict):
            continue
        code = _text(item, "公司代號", "SecuritiesCompanyCode")
        year = _year(_get(item, "年度", "Year"))
        season = _season(_get(item, "季別", "Season"))
        if not code or year is None or season is None:
            continue
        rows.append(
            {
                "symbol": code,
                "year": year,
                "season": season,
                "market": market,
                "name": _text(item, "公司名稱", "CompanyName") or code,
                "statement_type": statement_type,
                "statement_label": statement_label,
                "total_assets": _num(_get(item, "資產總計", "資產總額", "負債及權益總計")),
                "total_liabilities": _num(_get(item, "負債總計", "負債總額")),
                "total_equity": _num(_get(item, "權益總計", "權益總額")),
                "parent_equity": _num(
                    _get(
                        item,
                        "歸屬於母公司業主之權益合計",
                        "歸屬於母公司業主之權益",
                        "歸屬於母公司業主權益合計",
                    )
                ),
                "book_value_per_share": _num(_get(item, "每股參考淨值")),
                "as_of": _roc_date(_get(item, "出表日期", "Date")),
                "source": source,
                "fetched_at": fetched_at,
            }
        )
    return rows


def combine_financials(income_rows: list[dict], balance_rows: list[dict]) -> list[dict]:
    """合併損益表與資產負債表，補算負債比與年化 ROE。

    ROE 年化＝（歸屬母公司累計淨利 × 4 ÷ 季別）÷ 期末歸屬母公司權益 × 100；
    只用官方提供的累計數字與期末權益近似，不另外猜測平均權益。
    """
    merged: dict[tuple[str, int, int], dict] = {}
    for row in income_rows:
        key = (row["symbol"], row["year"], row["season"])
        merged.setdefault(key, row)
    for row in balance_rows:
        key = (row["symbol"], row["year"], row["season"])
        if key not in merged:
            merged[key] = row
            continue
        current = merged[key]
        for field in (
            "total_assets",
            "total_liabilities",
            "total_equity",
            "parent_equity",
            "book_value_per_share",
        ):
            if row.get(field) is not None:
                current[field] = row[field]
        if not current.get("as_of") and row.get("as_of"):
            current["as_of"] = row["as_of"]

    out: list[dict] = []
    for row in merged.values():
        assets = row.get("total_assets")
        liabilities = row.get("total_liabilities")
        row["debt_ratio_pct"] = _ratio(liabilities, assets)
        parent_equity = row.get("parent_equity")
        if parent_equity is None:
            parent_equity = row.get("total_equity")
        parent_income = row.get("parent_net_income")
        if parent_income is None:
            parent_income = row.get("net_income")
        season = row.get("season")
        if parent_equity is not None and parent_equity > 0 and parent_income is not None and season:
            row["roe_annualized_pct"] = round(parent_income * (4.0 / season) / parent_equity * 100.0, 2)
        else:
            row["roe_annualized_pct"] = None
        out.append(row)
    return out


async def _get_json(client: httpx.AsyncClient, url: str, label: str, errors: list[str]) -> list:
    try:
        response = await client.get(
            url, headers={"Accept": "application/json"}, timeout=45.0
        )
        response.raise_for_status()
        payload = response.json()
    except Exception as exc:  # noqa: BLE001
        errors.append(f"{label} 失敗：{type(exc).__name__}: {exc}")
        return []
    if not isinstance(payload, list):
        errors.append(f"{label} 回應不是陣列")
        return []
    return payload


async def fetch_all(client: httpx.AsyncClient) -> dict:
    """一次抓月營收與上市／上櫃財報；單一業別失敗不影響其他來源。"""
    errors: list[str] = []
    semaphore = asyncio.Semaphore(4)

    async def load(url: str, label: str) -> list:
        async with semaphore:
            return await _get_json(client, url, label, errors)

    revenue_payloads = await asyncio.gather(
        load(TWSE_REVENUE_URL, "TWSE 月營收"),
        load(TPEX_REVENUE_URL, "TPEx 月營收"),
    )
    revenue_rows = parse_revenue(revenue_payloads[0], "twse", SOURCE_TWSE_REVENUE)
    revenue_rows += parse_revenue(revenue_payloads[1], "tpex", SOURCE_TPEX_REVENUE)

    statement_specs: list[tuple[str, str, str, str, str]] = []
    for suffix, label in TWSE_STATEMENT_VARIANTS:
        statement_specs.append(
            (f"{TWSE_OPENAPI}/t187ap06_L_{suffix}", "twse", suffix, label, SOURCE_TWSE_FIN)
        )
    for suffix, label in TPEX_STATEMENT_VARIANTS:
        statement_specs.append(
            (f"{TPEX_OPENAPI}/mopsfin_t187ap06_O_{suffix}", "tpex", suffix, label, SOURCE_TPEX_FIN)
        )
    balance_specs: list[tuple[str, str, str, str, str]] = []
    for suffix, label in TWSE_STATEMENT_VARIANTS:
        balance_specs.append(
            (f"{TWSE_OPENAPI}/t187ap07_L_{suffix}", "twse", suffix, label, SOURCE_TWSE_FIN)
        )
    for suffix, label in TPEX_STATEMENT_VARIANTS:
        balance_specs.append(
            (f"{TPEX_OPENAPI}/mopsfin_t187ap07_O_{suffix}", "tpex", suffix, label, SOURCE_TPEX_FIN)
        )

    income_payloads, balance_payloads = await asyncio.gather(
        asyncio.gather(
            *(load(url, f"{market.upper()} 綜合損益表 {label}") for url, market, _, label, _ in statement_specs)
        ),
        asyncio.gather(
            *(load(url, f"{market.upper()} 資產負債表 {label}") for url, market, _, label, _ in balance_specs)
        ),
    )

    income_rows: list[dict] = []
    for payload, (_, market, suffix, label, source) in zip(income_payloads, statement_specs):
        income_rows.extend(parse_income(payload, market, suffix, label, source))
    balance_rows: list[dict] = []
    for payload, (_, market, suffix, label, source) in zip(balance_payloads, balance_specs):
        balance_rows.extend(parse_balance(payload, market, suffix, label, source))
    financial_rows = combine_financials(income_rows, balance_rows)

    return {
        "revenue_rows": revenue_rows,
        "financial_rows": financial_rows,
        "revenue_count": len(revenue_rows),
        "financial_count": len(financial_rows),
        "errors": errors,
    }
