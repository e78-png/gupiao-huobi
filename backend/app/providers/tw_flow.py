"""台股資金流與估值（免金鑰）。

來源（2026-12-23 實測可用）：

1. **三大法人買賣超**：`https://www.twse.com.tw/rwd/zh/fund/T86?date=YYYYMMDD`
   回 `{stat, date, fields:[], data:[[...]]}`，fields 是中文欄位名，
   用字串比對取索引（欄位名會随官方改版微調，寫死索引會爆）。

2. **融資融券餘額**：`https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN`
   回陣列，中文 key（股票代號／融資今日餘額／融券今日餘額…），只給最近一個營業日。

3. **全市場估值**：`.../exchangeReport/BWIBBU_ALL`
   key：Date／Code／Name／PEratio／DividendYield／PBratio。

4. **除權息日曆**：`.../exchangeReport/TWT48U_ALL`
   key：Date／Code／Name／Exdividend／CashDividend／StockDividendRatio。

openapi 的中文欄位是官方以 UTF-8 直接輸出，實測可正常 `resp.json()`。
"""
from __future__ import annotations

from datetime import date, timedelta

OPENAPI = "https://openapi.twse.com.tw/v1/exchangeReport"
T86_URL = "https://www.twse.com.tw/rwd/zh/fund/T86"

# T86 欄位用子字串比對，官方改名時只要保留關鍵詞就还能對上。
_INSTITUTION_KEYS = {
    "foreign": ("外陸資買賣超", "外資買賣超"),
    "dealer": ("自營商買賣超",),
    "trust": ("投信買賣超",),
    "total": ("三大法人買賣超",),
}

_MARGIN_KEYS = {
    "margin_balance": "融資今日餘額",
    "short_balance": "融券今日餘額",
    "margin_buy": "融資買進",
    "short_buy": "融券買進",
}


class TwFlowError(Exception):
    """台股資金流取用失敗。"""


def _num(raw) -> float | None:
    """'1,234' / '1234' / '--' / '-' → float 或 None。"""
    if raw is None:
        return None
    text = str(raw).strip().replace(",", "")
    if text in ("", "--", "-", "Excepted", "註記"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


async def _latest_trading_day(client, max_lookback: int = 10) -> str:
    """往回找最近一個有三大法人日報的營業日（回 YYYYMMDD）。"""
    day = date.today()
    for _ in range(max_lookback):
        stamp = day.strftime("%Y%m%d")
        resp = await client.get(
            T86_URL, params={"date": stamp, "response": "json", "selectType": "ALL"}
        )
        if resp.status_code == 200:
            payload = resp.json()
            if payload.get("stat") == "OK" and payload.get("data"):
                return stamp
        day -= timedelta(days=1)
    raise TwFlowError(f"往回 {max_lookback} 天都找不到三大法人日報")


def _pick(fields: list[str], keywords: tuple[str, ...]) -> int | None:
    for index, name in enumerate(fields):
        if any(keyword in name for keyword in keywords):
            return index
    return None


async def fetch_institutional(client) -> tuple[str, list[dict]]:
    """三大法人買賣超（最近一個營業日，全市場）。回 (日期 YYYYMMDD, 列)。"""
    stamp = await _latest_trading_day(client)
    resp = await client.get(
        T86_URL, params={"date": stamp, "response": "json", "selectType": "ALL"}
    )
    if resp.status_code != 200:
        raise TwFlowError(f"T86 回 {resp.status_code}")
    payload = resp.json()
    fields = payload.get("fields") or []
    rows = payload.get("data") or []
    if not rows:
        raise TwFlowError(f"T86 {stamp} 沒有資料")

    index_map = {key: _pick(fields, keywords) for key, keywords in _INSTITUTION_KEYS.items()}
    out: list[dict] = []
    for row in rows:
        code = str(row[0]).strip()
        if not code.isdigit():
            continue
        record = {"trade_date": stamp, "code": code, "name": str(row[1]).strip()}
        for key, index in index_map.items():
            record[f"{key}_net"] = _num(row[index]) if index is not None and index < len(row) else None
        out.append(record)
    if not out:
        raise TwFlowError(f"T86 {stamp} 沒有可用的个股列")
    return stamp, out


async def _openapi_rows(client, report: str) -> list[dict]:
    resp = await client.get(f"{OPENAPI}/{report}")
    if resp.status_code != 200:
        raise TwFlowError(f"openapi {report} 回 {resp.status_code}")
    rows = resp.json()
    if not isinstance(rows, list) or not rows:
        raise TwFlowError(f"openapi {report} 回空陣列")
    return rows


async def fetch_margin(client) -> tuple[str, list[dict]]:
    """融資融券餘額（全市場，最近一個營業日）。

    MI_MARGN **本身不帶日期欄位**，所以回傳空日期——由 merge_rows 對到
    法人資料的最新營業日。
    """
    rows = await _openapi_rows(client, "MI_MARGN")
    out: list[dict] = []
    for row in rows:
        code = str(row.get("股票代號", "")).strip()
        if not code.isdigit():
            continue
        record = {
            "code": code,
            "name": str(row.get("股票名稱", "")).strip(),
            "margin_balance": _num(row.get(_MARGIN_KEYS["margin_balance"])),
            "short_balance": _num(row.get(_MARGIN_KEYS["short_balance"])),
            "margin_buy": _num(row.get(_MARGIN_KEYS["margin_buy"])),
            "short_buy": _num(row.get(_MARGIN_KEYS["short_buy"])),
        }
        out.append(record)
    if not out:
        raise TwFlowError("MI_MARGN 沒有可用的个股列")
    return "", out


async def fetch_valuation(client) -> tuple[str, list[dict]]:
    """全市場估值：本益比、股價淨值比、股息率。"""
    rows = await _openapi_rows(client, "BWIBBU_ALL")
    out: list[dict] = []
    trade_date = ""
    for row in rows:
        code = str(row.get("Code", "")).strip()
        if not code.isdigit():
            continue
        trade_date = trade_date or _iso_date(str(row.get("Date", "")))
        out.append(
            {
                "code": code,
                "name": str(row.get("Name", "")).strip(),
                "pe": _num(row.get("PEratio")),
                "pb": _num(row.get("PBratio")),
                "dividend_yield": _num(row.get("DividendYield")),
            }
        )
    if not out:
        raise TwFlowError("BWIBBU_ALL 沒有可用的个股列")
    return trade_date, out


def _iso_date(raw: str) -> str:
    """把各來源的日期字樣統一成 ISO。

    實測看到的三種格式：
    * 證交所 T86/T82：`20261223`（西元 YYYYMMDD）
    * 公開資訊站 BWIBBU：`1151222`（**民國年**，且月日不補零）
    * 已是 ISO：原樣回傳

    民國年與西元年混用會直接讓排序失效（`1151222` < `20261223`），
    所以這裡一律轉成西元 ISO。
    """
    text = (raw or "").strip()
    if not text:
        return ""
    if len(text) == 8 and text.isdigit():
        return f"{text[:4]}-{text[4:6]}-{text[6:]}"
    if len(text) == 7 and text.isdigit():
        # 民國年 YYYYMMDD，月日固定補零：1151222 → 民國115年12月22日。
        roc_year = int(text[:3])
        month = int(text[3:5])
        day = int(text[5:7])
        return f"{roc_year + 1911:04d}-{month:02d}-{day:02d}"
    return text


def _roc_to_iso(raw: str) -> str:
    """民國日 → ISO。'1160107' → '2027-01-07'；解不出來就原樣回傳。"""
    text = str(raw or "").strip()
    if len(text) == 7 and text.isdigit():
        roc_year, month, day = int(text[:3]), int(text[3:5]), int(text[5:7])
        if 1 <= month <= 12 and 1 <= day <= 31:
            return f"{roc_year + 1911:04d}-{month:02d}-{day:02d}"
    return text


async def fetch_dividends(client) -> list[dict]:
    """除權息日曆（未來／近期除權息）。

    `Exdividend` 只是「息」／「權」標記，真正的除權息交易日在 `Date`（民國年月日）。
    """
    rows = await _openapi_rows(client, "TWT48U_ALL")
    out: list[dict] = []
    for row in rows:
        code = str(row.get("Code", "")).strip()
        if not code.isdigit():
            continue
        marker = str(row.get("Exdividend", "")).strip()
        out.append(
            {
                "code": code,
                "name": str(row.get("Name", "")).strip(),
                "ex_date": _roc_to_iso(row.get("Date")),
                "kind": "除息" if "息" in marker else ("除權" if "權" in marker else marker),
                "cash_dividend": _num(row.get("CashDividend")),
                "stock_dividend_ratio": _num(row.get("StockDividendRatio")),
            }
        )
    if not out:
        raise TwFlowError("TWT48U_ALL 沒有除權息資料")
    out.sort(key=lambda item: item["ex_date"])
    return out


async def fetch_all(client) -> dict:
    """一次抓齊四份，各別容錯（一份掛掉不拖垮其他）。"""
    errors: list[str] = []
    result: dict = {}
    for name, coro in (
        ("institutional", fetch_institutional(client)),
        ("margin", fetch_margin(client)),
        ("valuation", fetch_valuation(client)),
        ("dividends", fetch_dividends(client)),
    ):
        try:
            result[name] = await coro
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{name}: {type(exc).__name__}: {exc}")
    if errors and not result:
        raise TwFlowError("；".join(errors))
    result["rows"] = merge_rows(result)
    result["errors"] = errors
    return result


def merge_rows(result: dict) -> list[dict]:
    """把法人／融資融券／估值三份合成 tw_flow 列（以 trade_date + code 為鍵）。

    三個來源的交易日不一定相同：證交所法人是 T 日盤後、公開資訊站的估值常落後一拍。
    所以**不強迫对齐日期**——同股不同日就各留一列，由 API 端做回填。
    唯一的例外是融資融券：MI_MARGN 不帶日期，只能對到法人的最新營業日。
    """
    merged: dict[tuple[str, str], dict] = {}

    def slot(date: str | None, code: str) -> dict:
        if not date or not code:
            return {}
        return merged.setdefault((date, code), {"trade_date": date, "code": code})

    institutional = result.get("institutional")
    latest_date = ""
    if isinstance(institutional, tuple) and len(institutional) == 2:
        stamp, records = institutional
        latest_date = _iso_date(str(stamp))
        for record in records:
            row = slot(latest_date, record.get("code"))
            if not row:
                continue
            row["name"] = row.get("name") or record.get("name")
            for field in ("foreign_net", "trust_net", "dealer_net", "total_net"):
                if record.get(field) is not None:
                    row[field] = record[field]

    for key, fields in (
        ("margin", ("margin_balance", "short_balance", "margin_buy", "short_buy")),
        ("valuation", ("pe", "pb", "dividend_yield")),
    ):
        payload = result.get(key)
        if not isinstance(payload, tuple) or len(payload) != 2:
            continue
        stamp, records = payload
        # 融資融券來源沒有日期，退回用法人最新營業日。
        date = _iso_date(str(stamp)) or latest_date
        for record in records:
            row = slot(date, record.get("code"))
            if not row:
                continue
            row["name"] = row.get("name") or record.get("name")
            for field in fields:
                if record.get(field) is not None:
                    row[field] = record[field]

    return list(merged.values())