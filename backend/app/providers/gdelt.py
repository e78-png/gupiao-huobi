"""GDELT DOC 2.0 API（免 key）—— 全球新聞事件地圖。

端點：https://api.gdeltproject.org/api/v2/doc/doc?query=…&mode=artlist&format=json
限制：官方規定 **每 5 秒最多 1 次**（超過會回 429）；本模組用全域鎖＋時間戳強制間隔，
並在 429 時退避重試。

注意（2026-12-13 實測）：
- GDELT GEO 2.0 API（/api/v2/geo/geo）已回 404（官方文件網址也失效）。
- DOC API 的 format=geojson 回 Invalid format。
- artlist 的 §sourcecountry§ 回的是「國名」（CHINA、VIETNAM…）而不是 ISO 代碼，
  因此座標是 Natural Earth 國名索引對照的**國家中心點**（app/data/country_names.json）。
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import time
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

from ..config import APP_DIR

TAIPEI = timezone(timedelta(hours=8))
DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc"
MIN_INTERVAL_SECONDS = 30.0


class GdeltThrottled(RuntimeError):
    """GDELT 回 429：同一 IP 被節流，本輪不必再試其他分類。"""

DATA_DIR = APP_DIR / "data"
COUNTRIES_PATH = DATA_DIR / "countries.json"
COUNTRY_NAMES_PATH = DATA_DIR / "country_names.json"

_lock = asyncio.Lock()
_last_call = 0.0
_countries: dict[str, dict] | None = None
_country_names: dict[str, dict] | None = None

# GDELT 用的國名與 ISO 不一致者，另外對照
NAME_ALIASES: dict[str, str] = {
    "UNITED STATES": "US",
    "UNITED STATES OF AMERICA": "US",
    "USA": "US",
    "UK": "GB",
    "UNITED KINGDOM": "GB",
    "UNITED KINGDOM OF GREAT BRITAIN AND NORTHERN IRELAND": "GB",
    "SOUTH KOREA": "KR",
    "REPUBLIC OF KOREA": "KR",
    "NORTH KOREA": "KP",
    "VIETNAM": "VN",
    "VIET NAM": "VN",
    "RUSSIA": "RU",
    "RUSSIAN FEDERATION": "RU",
    "TAIWAN": "TW",
    "UKRAINE": "UA",
    "BOLIVIA": "BO",
    "MOLDOVA": "MD",
    "MACEDONIA": "MK",
    "NORTH MACEDONIA": "MK",
    "VENEZUELA": "VE",
    "CZECHIA": "CZ",
    "CZECH REPUBLIC": "CZ",
    "IVORY COAST": "CI",
    "COTE D'IVOIRE": "CI",
    "CAPE VERDE": "CV",
    "SRI LANKA": "LK",
    "PALESTINE": "PS",
    "SAUDI ARABIA": "SA",
    "DOMINICAN REPUBLIC": "DO",
    "TRINIDAD AND TOBAGO": "TT",
    "COSTA RICA": "CR",
    "EL SALVADOR": "SV",
    "HONG KONG": "HK",
    "BRUNEI": "BN",
    "MYANMAR": "MM",
    "BURMA": "MM",
    "YEMEN": "YE",
    "SYRIAN ARAB REPUBLIC": "SY",
    "SYRIA": "SY",
    "LIBYA": "LY",
    "MADAGASCAR": "MG",
    "MAURITANIA": "MR",
    "NIGER": "NE",
    "CHAD": "TD",
    "BURKINA FASO": "BF",
    "GUINEA": "GN",
    "GUINEA-BISSAU": "GW",
    "GUINEA BISSAU": "GW",
    "EQUATORIAL GUINEA": "GQ",
    "ESWATINI": "SZ",
    "SWAZILAND": "SZ",
    "LESOTHO": "LS",
    "BOTSWANA": "BW",
    "ZIMBABWE": "ZW",
    "ZAMBIA": "ZM",
    "MALAWI": "MW",
    "SENEGAL": "SN",
    "GAMBIA": "GM",
    "CAMBODIA": "KH",
    "LAOS": "LA",
    "IRAN": "IR",
    "BELARUS": "BY",
    "MONGOLIA": "MN",
    "MYANMAR ": "MM",
    "VIETNAM ": "VN",
}


def _load(path: Path, cache_name: str) -> dict:
    global _countries, _country_names
    if cache_name == "countries":
        if _countries is None:
            try:
                _countries = json.loads(path.read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                _countries = {}
        return _countries
    if _country_names is None:
        try:
            _country_names = json.loads(path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            _country_names = {}
    return _country_names


def countries() -> dict[str, dict]:
    return _load(COUNTRIES_PATH, "countries")


def country_names() -> dict[str, dict]:
    return _load(COUNTRY_NAMES_PATH, "names")


def resolve_country(raw: str) -> dict:
    """把 GDELT 的國名／代碼對照到 {code, name, lat, lon}。"""
    key = (raw or "").strip().upper()
    if not key:
        return {"code": "", "name": "", "lat": None, "lon": None}
    table = countries()
    entry = table.get(key)
    if entry:
        return {"code": key, "name": entry.get("name") or key, "lat": entry.get("lat"), "lon": entry.get("lon")}
    alias = NAME_ALIASES.get(key)
    if alias and alias in table:
        base = table[alias]
        return {"code": alias, "name": base.get("name") or key, "lat": base.get("lat"), "lon": base.get("lon")}
    named = country_names().get(key)
    if named:
        return {"code": named.get("iso2") or key, "name": named.get("name") or key,
                "lat": named.get("lat"), "lon": named.get("lon")}
    return {"code": key, "name": key, "lat": None, "lon": None}


def _parse_seendate(raw: str) -> int | None:
    raw = (raw or "").strip()
    for fmt in ("%Y%m%dT%H%M%SZ", "%Y%m%dT%H%M%S"):
        try:
            return int(datetime.strptime(raw, fmt).replace(tzinfo=timezone.utc).timestamp() * 1000)
        except Exception:  # noqa: BLE001
            continue
    return None


def parse_articles(payload: dict, query: str) -> list[dict]:
    rows: list[dict] = []
    for art in payload.get("articles") or []:
        title = (art.get("title") or "").strip()
        link = (art.get("url") or "").strip()
        if not title or not link:
            continue
        geo = resolve_country(art.get("sourcecountry", ""))
        rows.append(
            {
                "id": hashlib.sha1(link.encode("utf-8")).hexdigest()[:16],
                "query": query,
                "country": geo["code"],
                "country_name": geo["name"],
                "lat": geo["lat"],
                "lon": geo["lon"],
                "title": title[:300],
                "link": link,
                "published_at": _parse_seendate(art.get("seendate", "")),
            }
        )
    return rows


async def fetch_events(
    query: str = "economy", maxrecords: int = 75, store_as: str | None = None
) -> list[dict]:
    """抓 GDELT 事件；內建間隔與 429 退避。

    query 是 GDELT 搜尋運算式；store_as 是寫進 events.query 的分類鍵
    （預設與 query 同值），讓分類鍵可以是短字串而搜尋式可以是複雜運算式。
    """
    global _last_call
    async with _lock:
        wait = MIN_INTERVAL_SECONDS - (time.monotonic() - _last_call)
        if wait > 0:
            await asyncio.sleep(wait)
        params = {
            "query": query,
            "mode": "artlist",
            "format": "json",
            "maxrecords": str(max(1, min(maxrecords, 250))),
            "sort": "datedesc",
            "timespan": "1d",
        }
        headers = {"User-Agent": "guba-market/1.0", "Accept": "*/*"}
        last_error = ""
        payload: dict = {}
        throttled = ""
        for attempt in range(2):
            status = 0
            try:
                async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
                    resp = await client.get(DOC_API, params=params, headers=headers)
                status = resp.status_code
                if status == 200:
                    payload = resp.json()
                    break
                last_error = f"GDELT 回 {status}：{resp.text[:120]}"
            except Exception as exc:  # noqa: BLE001
                last_error = f"{type(exc).__name__}: {exc}"
            if status == 429:
                throttled = last_error
                break
            if attempt < 1:
                await asyncio.sleep(MIN_INTERVAL_SECONDS * 2)
        if throttled:
            # GDELT 對同一 IP 的節流比「每 5 秒 1 次」更兇，重試於事無補；
            # 直接拋出讓排程器跳過本輪剩餘分類，別把 7 類拖成 20 分鐘。
            _last_call = time.monotonic()
            raise GdeltThrottled(throttled)
        if not payload:
            raise RuntimeError(last_error or "GDELT 取用失敗")
        _last_call = time.monotonic()
    return parse_articles(payload, store_as or query)


# ---------------------------------------------------------------------------
# GDELT 原始資料流（data.gdeltproject.org）
#
# doc API 對單 IP 節流極兇——實測後端完全停掉、靜置 100 秒仍回 429。
# 原始 15 分鐘資料流是無節流的純檔案下載，正好當 fallback（甚至可當主力）。
# 代價：原始流沒有新聞標題，只有 CAMEO 代碼，標題得自己組。
# ---------------------------------------------------------------------------

LASTUPDATE_URL = "https://data.gdeltproject.org/gdeltv2/lastupdate.txt"

# GKG export.CSV 欄位（61 欄，TAB 分隔）
_F_ID, _F_DAY, _F_ROOT, _F_BASE = 0, 1, 5, 6
_F_GOLDSTEIN, _F_MENTIONS, _F_ARTICLES, _F_TONE = 30, 31, 32, 34
_F_ACTION_PLACE, _F_ACTION_CC = 36, 37
_F_DATEADDED, _F_URL = 59, 60

# CAMEO 根代碼 → 我們的分類鍵。比對時看根代碼與 base code 文字。
_ROOT_BUCKETS: list[tuple[str, tuple[str, ...]]] = [
    ("economy", ("ECO", "MACRO", "FISCAL", "MONETARY", "TRADE", "TARIFF", "DEBT")),
    ("markets", ("FIN", "CORP", "BUS", "STOCK", "BOND", "MERGER", "IPO")),
    ("crypto", ("CRYPTO", "BITCOIN", "VIRTUALCURR")),
    ("tech", ("TEC", "SCI", "EDU", "HEA", "CYBER", "SEMI", "DATA")),
    ("taiwan", ("TAW", "TWN", "TAIWAN")),
    ("politics", ("ELC", "LEG", "GOV", "CAB", "PROT", "MIN", "PARTY", "DIP", "BGD", "REF")),
    ("geopolitics", ("MIL", "FHT", "ASS", "EXP", "MAS", "COER", "ART", "AIR", "NAVAL", "SANCT")),
]

_ROOT_LABELS: dict[str, str] = {
    "economy": "總經與央行",
    "markets": "市場與企業",
    "crypto": "加密貨幣",
    "tech": "科技與AI",
    "taiwan": "台海",
    "politics": "政治與外交",
    "geopolitics": "地緣衝突",
}


def _bucket_for(root: str, base: str) -> str | None:
    """把一筆 GDELT 事件歸到 7 個分類之一；認不出來就回傳 None。"""
    hay = f"{root} {base}".upper()
    for key, prefixes in _ROOT_BUCKETS:
        if any(p in hay for p in prefixes):
            return key
    return None


def parse_raw_events(payload: str) -> dict[str, list[dict]]:
    """解析 export.CSV 內文，依分類分組回傳。"""
    buckets: dict[str, list[dict]] = {}
    for line in payload.split("\n"):
        if not line.strip():
            continue
        f = line.split("\t")
        if len(f) <= _F_URL:
            continue
        root, base = f[_F_ROOT].strip(), f[_F_BASE].strip()
        key = _bucket_for(root, base)
        if not key:
            continue
        link = f[_F_URL].strip()
        if not link:
            continue
        cc = f[_F_ACTION_CC].strip()
        geo = resolve_country(cc) if cc else {"code": "", "name": "", "lat": None, "lon": None}
        place = f[_F_ACTION_PLACE].strip()
        label = _ROOT_LABELS.get(key, key)
        title = f"{geo['name'] or place or '未知地點'}｜{label}（CAMEO {root or '????'}）"
        day = f[_F_DAY].strip()
        published_at = None
        if len(day) == 8 and day.isdigit():
            published_at = int(
                datetime.strptime(day, "%Y%m%d")
                .replace(tzinfo=timezone.utc)
                .timestamp()
                * 1000
            )
        buckets.setdefault(key, []).append(
            {
                "id": hashlib.sha1(f"{f[_F_ID]}{link}".encode("utf-8")).hexdigest()[:16],
                "query": key,
                "country": geo["code"],
                "country_name": geo["name"],
                "lat": geo["lat"],
                "lon": geo["lon"],
                "title": title[:300],
                "link": link,
                "published_at": published_at,
            }
        )
    return buckets


async def fetch_events_raw(limit_per_bucket: int = 60) -> dict[str, list[dict]]:
    """從 GDELT 原始 15 分鐘資料流抓事件，回傳 {分類鍵: rows}。"""
    async with httpx.AsyncClient(timeout=60, follow_redirects=True) as client:
        resp = await client.get(LASTUPDATE_URL)
        resp.raise_for_status()
        target = ""
        for line in resp.text.splitlines():
            if ".export.CSV.zip" in line:
                target = line.split()[-1]
                break
        if not target:
            raise RuntimeError("lastupdate.txt 找不到 export.CSV.zip")
        if target.startswith("http://"):
            target = target.replace("http://", "https://", 1)
        blob = await client.get(target)
        blob.raise_for_status()

    def _read() -> dict[str, list[dict]]:
        with zipfile.ZipFile(io.BytesIO(blob.content)) as zf:
            return parse_raw_events(zf.read(zf.namelist()[0]).decode("utf-8", "replace"))

    buckets = await asyncio.to_thread(_read)
    return {k: v[:limit_per_bucket] for k, v in buckets.items()}
