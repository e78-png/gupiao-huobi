"""台股證券主檔：上市股票、上櫃股票、上市／上櫃 ETF 與產業分類。

資料來源（皆為官方公開資料，免金鑰）：
- TWSE OpenAPI t187ap03_L：上市公司基本資料（含產業別）
- TWSE OpenAPI STOCK_DAY_ALL：上市可交易證券（用於 ETF 名稱與代號）
- TWSE ETF 清單 domestic／foreign：ETF 分類
- TPEx OpenAPI mopsfin_t187ap03_O：上櫃公司基本資料（含產業別）
- TPEx OpenAPI tpex_securities：上櫃可交易證券（股票與 ETF）

啟動時優先讀 runtime 快取（$GUP_DATA_DIR/tw_catalog.json），沒有才用
打包內建的 backend/config/tw_catalog.json；排程器會定期用官方來源更新。
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import httpx

from ..config import (
    DATA_DIR,
    TPEX_COMPANIES_URL,
    TPEX_SECURITIES_URL,
    TWSE_COMPANIES_URL,
    TWSE_DAY_ALL_URL,
    TWSE_ETF_DOMESTIC_URL,
    TWSE_ETF_FOREIGN_URL,
    TW_CATALOG_FILE,
    USER_AGENT,
)

log = logging.getLogger("market.tw_catalog")
TAIPEI = timezone(timedelta(hours=8))
RUNTIME_PATH = DATA_DIR / "tw_catalog.json"
BUNDLED_PATH = TW_CATALOG_FILE
SOURCE_LABEL = "TWSE OpenAPI／TPEx OpenAPI"

EXCHANGE_LABELS = {"twse": "上市", "tpex": "上櫃"}
CATEGORY_LABELS = {"stock": "股票", "etf": "ETF"}

# 證交所產業別代碼（公開資料常見對照）
INDUSTRY_NAMES: dict[str, str] = {
    "01": "水泥工業",
    "02": "食品工業",
    "03": "塑膠工業",
    "04": "紡織纖維",
    "05": "電機機械",
    "06": "電器電纜",
    "08": "玻璃陶瓷",
    "09": "造紙工業",
    "10": "鋼鐵工業",
    "11": "橡膠工業",
    "12": "汽車工業",
    "14": "建材營造",
    "15": "航運業",
    "16": "觀光餐旅",
    "17": "金融保險",
    "18": "貿易百貨",
    "19": "綜合",
    "20": "其他",
    "21": "化學工業",
    "22": "生技醫療業",
    "23": "油電燃氣業",
    "24": "半導體業",
    "25": "電腦及週邊設備業",
    "26": "光電業",
    "27": "通信網路業",
    "28": "電子零組件業",
    "29": "電子通路業",
    "30": "資訊服務業",
    "31": "其他電子業",
    "32": "文化創意業",
    "33": "農業科技業",
    "34": "電子商務",
    "35": "綠能環保",
    "36": "數位雲端",
    "37": "運動休閒",
    "38": "居家生活",
    "80": "管理股票",
}

_CODE_TOKEN = re.compile(r"[0-9]{4,6}[A-Z]?")

_cache: list[dict] | None = None
_index: dict[str, dict] | None = None
_meta: dict[str, Any] = {}
_loaded_from: str | None = None


def _clean_code(value: Any) -> str:
    return str(value or "").strip().upper()


def _clean_text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _industry_code(value: Any) -> str:
    raw = str(value or "").strip()
    if not raw:
        return ""
    if raw.isdigit():
        return raw.zfill(2)
    return raw


def _industry_name(code: str) -> str:
    return INDUSTRY_NAMES.get(code, "未分類") if code else "未分類"


def _extract_codes(cell: Any) -> list[str]:
    return _CODE_TOKEN.findall(str(cell or "").upper())


def _etf_type(code: str, name: str, domestic: set[str], foreign: set[str]) -> str:
    if code in domestic:
        return "國內成分ETF"
    if code in foreign:
        return "國外成分ETF"
    upper = code.upper()
    if upper.endswith(("L", "R")) or any(k in name for k in ("正2", "反1", "槓桿", "反向")):
        return "槓桿反向ETF"
    if upper.endswith("B") or "債" in name:
        return "債券ETF"
    if upper.endswith("U"):
        return "期貨ETF"
    return "其他ETF"


def _parse_etf_list(payload: Any) -> tuple[dict[str, str], set[str]]:
    names: dict[str, str] = {}
    codes: set[str] = set()
    if not isinstance(payload, dict):
        return names, codes
    for row in payload.get("data") or []:
        if not isinstance(row, (list, tuple)) or len(row) < 2:
            continue
        row_codes = _extract_codes(row[0])
        row_names = [part.strip() for part in str(row[1] or "").splitlines() if part.strip()]
        for idx, code in enumerate(row_codes):
            codes.add(code)
            if idx < len(row_names):
                names[code] = _clean_text(re.sub(r"\(原簡稱:[^)]*\)", "", row_names[idx]))
    return names, codes


def build_catalog(
    twse_companies: list[dict],
    tpex_companies: list[dict],
    twse_day_all: list[dict] | None = None,
    tpex_securities: list[dict] | None = None,
    etf_domestic: Any = None,
    etf_foreign: Any = None,
) -> list[dict]:
    """由官方回應組出目錄；失敗的輔助來源可傳 None（ETF 清單缺了仍可用代號規則）。"""
    day_names: dict[str, str] = {}
    day_codes: set[str] = set()
    for row in twse_day_all or []:
        code = _clean_code(row.get("Code"))
        if not code:
            continue
        day_codes.add(code)
        name = _clean_text(row.get("Name"))
        if name:
            day_names[code] = name

    domestic_names, domestic_codes = _parse_etf_list(etf_domestic)
    foreign_names, foreign_codes = _parse_etf_list(etf_foreign)

    items: dict[str, dict] = {}

    def add_stock(code: str, name: str, exchange: str, raw_industry: Any) -> None:
        if not code or code in items:
            return
        industry_code = _industry_code(raw_industry)
        items[code] = {
            "code": code,
            "name": name or code,
            "exchange": exchange,
            "exchange_label": EXCHANGE_LABELS[exchange],
            "market": "tse" if exchange == "twse" else "otc",
            "category": "stock",
            "category_label": CATEGORY_LABELS["stock"],
            "industry_code": industry_code,
            "industry": _industry_name(industry_code),
            "etf_type": None,
        }

    for row in twse_companies:
        code = _clean_code(row.get("公司代號") or row.get("Code"))
        name = _clean_text(row.get("公司簡稱") or row.get("公司名稱") or row.get("Name"))
        add_stock(code, name, "twse", row.get("產業別") or row.get("IndustryCode"))

    for row in tpex_companies:
        code = _clean_code(row.get("SecuritiesCompanyCode") or row.get("公司代號"))
        name = _clean_text(
            row.get("CompanyAbbreviation") or row.get("CompanyName") or row.get("公司簡稱")
        )
        add_stock(code, name, "tpex", row.get("SecuritiesIndustryCode") or row.get("產業別"))

    twse_stock_codes = {code for code, row in items.items() if row["exchange"] == "twse"}
    tpex_stock_codes = {code for code, row in items.items() if row["exchange"] == "tpex"}

    def add_etf(code: str, name: str, exchange: str) -> None:
        if not code or code in items or not code.startswith("00"):
            return
        final_name = name or day_names.get(code) or domestic_names.get(code) or foreign_names.get(code) or code
        items[code] = {
            "code": code,
            "name": final_name,
            "exchange": exchange,
            "exchange_label": EXCHANGE_LABELS[exchange],
            "market": "tse" if exchange == "twse" else "otc",
            "category": "etf",
            "category_label": CATEGORY_LABELS["etf"],
            "industry_code": "00",
            "industry": "ETF",
            "etf_type": _etf_type(code, final_name, domestic_codes, foreign_codes),
        }

    for code in sorted(day_codes | domestic_codes | foreign_codes):
        if code.startswith("00") and code not in twse_stock_codes:
            name = day_names.get(code) or domestic_names.get(code) or foreign_names.get(code) or ""
            add_etf(code, name, "twse")

    for row in tpex_securities or []:
        code = _clean_code(row.get("證券代號") or row.get("Code"))
        name = _clean_text(row.get("證券名稱") or row.get("Name"))
        if code.startswith("00") and code not in tpex_stock_codes:
            add_etf(code, name, "tpex")

    # 官方清單偶有同一代號重複列出不同幣別份額（如 00636／00636K）；代號本身已區分。
    return sorted(items.values(), key=lambda row: (row["code"], row["exchange"]))


def _read_payload(path: Path) -> tuple[list[dict], dict] | None:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    rows = raw.get("items") if isinstance(raw, dict) else raw
    if not isinstance(rows, list) or not rows:
        return None
    cleaned = [row for row in rows if isinstance(row, dict) and row.get("code")]
    if not cleaned:
        return None
    meta = raw if isinstance(raw, dict) else {}
    return cleaned, meta


def _ensure_loaded() -> list[dict]:
    global _cache, _index, _meta, _loaded_from
    if _cache is not None:
        return _cache
    loaded = _read_payload(RUNTIME_PATH)
    source_path = RUNTIME_PATH
    if not loaded:
        loaded = _read_payload(BUNDLED_PATH)
        source_path = BUNDLED_PATH
    if not loaded:
        _cache = []
        _index = {}
        _meta = {}
        _loaded_from = None
        return _cache
    rows, meta = loaded
    _cache = rows
    _index = {str(row["code"]).upper(): row for row in rows}
    _meta = {
        "generated_at": meta.get("generated_at"),
        "source": meta.get("source") or SOURCE_LABEL,
        "counts": meta.get("counts")
        or {
            "total": len(rows),
            "stocks": sum(1 for row in rows if row.get("category") == "stock"),
            "etfs": sum(1 for row in rows if row.get("category") == "etf"),
            "twse": sum(1 for row in rows if row.get("exchange") == "twse"),
            "tpex": sum(1 for row in rows if row.get("exchange") == "tpex"),
        },
        "warnings": meta.get("warnings") or [],
    }
    _loaded_from = str(source_path)
    return _cache


def all_items() -> list[dict]:
    return _ensure_loaded()


def get(code: str) -> dict | None:
    _ensure_loaded()
    return (_index or {}).get(str(code or "").strip().upper())


def meta() -> dict:
    _ensure_loaded()
    return {**_meta, "stale": is_stale()}


def _parse_iso(value: Any) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=TAIPEI)


def is_stale(max_age_hours: float = 12.0) -> bool:
    _ensure_loaded()
    generated = _parse_iso(_meta.get("generated_at"))
    if generated is None:
        return True
    return datetime.now(TAIPEI) - generated > timedelta(hours=max_age_hours)


def _json_or_none(resp: httpx.Response) -> Any:
    if resp.status_code != 200:
        raise ValueError(f"HTTP {resp.status_code}")
    return resp.json()


async def _fetch_one(
    client: httpx.AsyncClient, url: str, *, required: bool = False
) -> tuple[Any, str | None]:
    try:
        resp = await client.get(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
        return _json_or_none(resp), None
    except Exception as exc:  # noqa: BLE001
        if required:
            raise
        return None, f"{url}: {type(exc).__name__}: {exc}"


async def fetch_catalog(client: httpx.AsyncClient) -> tuple[list[dict], list[str]]:
    twse_companies, tpex_companies, day_all, tpex_sec, etf_dom, etf_for = await asyncio.gather(
        _fetch_one(client, TWSE_COMPANIES_URL, required=True),
        _fetch_one(client, TPEX_COMPANIES_URL, required=True),
        _fetch_one(client, TWSE_DAY_ALL_URL),
        _fetch_one(client, TPEX_SECURITIES_URL),
        _fetch_one(client, TWSE_ETF_DOMESTIC_URL),
        _fetch_one(client, TWSE_ETF_FOREIGN_URL),
    )
    warnings: list[str] = []
    for label, pair in (
        ("TWSE STOCK_DAY_ALL", day_all),
        ("TPEx tpex_securities", tpex_sec),
        ("TWSE ETF domestic", etf_dom),
        ("TWSE ETF foreign", etf_for),
    ):
        if pair[1]:
            warnings.append(f"{label}: {pair[1]}")
    rows = build_catalog(
        twse_companies[0] or [],
        tpex_companies[0] or [],
        day_all[0] if isinstance(day_all[0], list) else None,
        tpex_sec[0] if isinstance(tpex_sec[0], list) else None,
        etf_dom[0],
        etf_for[0],
    )
    if not rows:
        raise ValueError("台股目錄組建結果為空")
    return rows, warnings


def _write_runtime(rows: list[dict], warnings: list[str]) -> dict:
    counts = {
        "total": len(rows),
        "stocks": sum(1 for row in rows if row.get("category") == "stock"),
        "etfs": sum(1 for row in rows if row.get("category") == "etf"),
        "twse": sum(1 for row in rows if row.get("exchange") == "twse"),
        "tpex": sum(1 for row in rows if row.get("exchange") == "tpex"),
    }
    payload = {
        "generated_at": datetime.now(TAIPEI).isoformat(timespec="seconds"),
        "source": SOURCE_LABEL,
        "counts": counts,
        "warnings": warnings,
        "items": rows,
    }
    RUNTIME_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = RUNTIME_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(RUNTIME_PATH)
    global _cache, _index, _meta, _loaded_from
    _cache = rows
    _index = {str(row["code"]).upper(): row for row in rows}
    _meta = {"generated_at": payload["generated_at"], "source": SOURCE_LABEL, "counts": counts, "warnings": warnings}
    _loaded_from = str(RUNTIME_PATH)
    return payload


async def refresh_catalog(client: httpx.AsyncClient | None = None) -> dict:
    """由官方來源重抓目錄並寫入 runtime 快取；失敗時保留舊目錄並丟出例外。"""
    owns_client = client is None
    if client is None:
        client = httpx.AsyncClient(timeout=45.0, follow_redirects=True)
    try:
        rows, warnings = await fetch_catalog(client)
    finally:
        if owns_client:
            await client.aclose()
    payload = _write_runtime(rows, warnings)
    log.info(
        "tw catalog refreshed: %s items (stocks=%s etfs=%s twse=%s tpex=%s)",
        payload["counts"]["total"],
        payload["counts"]["stocks"],
        payload["counts"]["etfs"],
        payload["counts"]["twse"],
        payload["counts"]["tpex"],
    )
    return {k: v for k, v in payload.items() if k != "items"}


def reset_cache_for_tests() -> None:
    global _cache, _index, _meta, _loaded_from
    _cache = None
    _index = None
    _meta = {}
    _loaded_from = None
