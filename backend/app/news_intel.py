"""新聞資料品質：URL 正規化、跨來源近似重複合併、個股標記。

借鏡 MarketPulse（來源可信度與自動去重）、FinnewsHunter（個股關聯新聞）
與 a-stock-data（來源健康與降級）的規則式做法：全部可稽核、不呼叫模型、
只處理標題／摘要／連結／來源／時間，不抓全文。
"""
from __future__ import annotations

import re
import time
import unicodedata
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from . import config

# 只移除常見追蹤參數，保留可能影響文章內容的查詢參數（例如 id、p）。
TRACKING_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "utm_id",
    "fbclid",
    "gclid",
    "msclkid",
    "mc_cid",
    "mc_eid",
    "igshid",
    "ref_src",
    "ref_url",
    "ncid",
    "ocid",
    "spm",
    "si",
}

_SOURCE_SUFFIX_RE = re.compile(r"\s+[-–—|]\s+[^-–—|]{2,30}$")
_PUNCT_RE = re.compile(r"[\W_]+", re.UNICODE)

_TW_TWO_CHAR_SKIP = {"統一", "陽明"}
_US_ALIASES: dict[str, tuple[str, ...]] = {
    "AAPL": ("Apple", "蘋果"),
    "MSFT": ("Microsoft", "微軟"),
    "NVDA": ("NVIDIA", "Nvidia", "輝達"),
    "TSLA": ("Tesla", "特斯拉"),
    "AMZN": ("Amazon", "亞馬遜"),
    "GOOGL": ("Google", "谷歌", "Alphabet"),
    "META": ("Meta Platforms", "臉書"),
    "AMD": ("Advanced Micro Devices", "超微"),
    "NFLX": ("Netflix", "網飛"),
    "INTC": ("Intel", "英特爾"),
    "AVGO": ("Broadcom", "博通"),
    "TSM": ("Taiwan Semiconductor", "TSMC"),
    "ORCL": ("Oracle", "甲骨文"),
    "CRM": ("Salesforce",),
    "ADBE": ("Adobe",),
}

_MATCHER_CACHE: tuple[float, list[dict]] | None = None
_MATCHER_TTL = 300.0


def canonical_url(url: str | None) -> str:
    """正規化文章連結：移除追蹤參數與片段、統一主機大小寫與尾斜線。"""
    raw = (url or "").strip()
    if not raw:
        return ""
    try:
        parts = urlsplit(raw)
    except ValueError:
        return raw
    if parts.scheme.lower() not in ("http", "https") or not parts.netloc:
        return raw
    query = [
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key.lower() not in TRACKING_PARAMS and not key.lower().startswith("utm_")
    ]
    path = parts.path or "/"
    if len(path) > 1:
        path = path.rstrip("/")
    host = parts.netloc.lower()
    if host.startswith("www."):
        host = host[4:]
    return urlunsplit((parts.scheme.lower(), host, path, urlencode(sorted(query)), ""))


def normalize_title(title: str | None) -> str:
    """標題正規化：去掉來源後綴、統一全半角與大小寫，只留文字與數字。"""
    text = unicodedata.normalize("NFKC", title or "").strip().lower()
    if not text:
        return ""
    text = _SOURCE_SUFFIX_RE.sub("", text)
    return _PUNCT_RE.sub("", text)


def _shingles(norm: str) -> set[str]:
    if not norm:
        return set()
    if len(norm) <= 2:
        return {norm}
    return {norm[index : index + 2] for index in range(len(norm) - 1)}


def _ts_ms(value) -> int | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        number = int(value)
        if number <= 0:
            return None
        return number * 1000 if number < 10_000_000_000 else number
    try:
        number = int(float(str(value)))
    except (TypeError, ValueError):
        return None
    if number <= 0:
        return None
    return number * 1000 if number < 10_000_000_000 else number


def _similar(
    left_norm: str,
    left_shingles: set[str],
    right_norm: str,
    right_shingles: set[str],
) -> bool:
    if not left_norm or not right_norm:
        return False
    if left_norm == right_norm:
        return True
    short, long = (left_norm, right_norm) if len(left_norm) <= len(right_norm) else (right_norm, left_norm)
    if len(short) >= 8 and short in long and len(short) / len(long) >= 0.55:
        return True
    inter = len(left_shingles & right_shingles)
    if not inter:
        return False
    union = len(left_shingles) + len(right_shingles) - inter
    if union and inter / union >= 0.58:
        return True
    return inter / min(len(left_shingles), len(right_shingles)) >= 0.85 and len(short) >= 10


def cluster_rows(
    rows: list[dict],
    time_window_ms: int = 48 * 3600 * 1000,
) -> tuple[list[dict], int]:
    """把跨來源轉載／改標的近似重複新聞合併成一件，回傳代表列與合併數。

    代表列保留最先出現的一則，並附加：
    - ``cluster_size``：同事件共幾家來源
    - ``also_sources``：代表列以外仍有報導的來源名稱（去重、最多 6 個）
    """
    clusters: list[dict] = []
    by_url: dict[str, dict] = {}
    by_norm: dict[str, dict] = {}

    for original in rows:
        row = dict(original)
        link_key = canonical_url(str(row.get("link") or ""))
        norm = normalize_title(str(row.get("title") or ""))
        shingles = _shingles(norm)
        published = _ts_ms(row.get("published_at"))

        match: dict | None = None
        if link_key and link_key in by_url:
            match = by_url[link_key]
        elif norm and norm in by_norm:
            match = by_norm[norm]
        else:
            for cluster in clusters:
                cluster_ts = cluster["published"]
                if (
                    published is not None
                    and cluster_ts is not None
                    and abs(published - cluster_ts) > time_window_ms
                ):
                    continue
                if _similar(norm, shingles, cluster["norm"], cluster["shingles"]):
                    match = cluster
                    break

        if match is not None:
            members = match["members"]
            members.append(row)
            source = str(row.get("source") or "").strip()
            if source and source not in match["sources"]:
                match["sources"].add(source)
            continue

        cluster = {
            "rep": row,
            "norm": norm,
            "shingles": shingles,
            "published": published,
            "sources": {str(row.get("source") or "").strip()} - {""},
            "members": [row],
        }
        clusters.append(cluster)
        if link_key:
            by_url.setdefault(link_key, cluster)
        if norm:
            by_norm.setdefault(norm, cluster)

    reps: list[dict] = []
    for cluster in clusters:
        rep = cluster["rep"]
        rep_source = str(rep.get("source") or "").strip()
        also = [
            source
            for source in sorted(cluster["sources"])
            if source and source != rep_source
        ][:6]
        rep["cluster_size"] = len(cluster["members"])
        rep["also_sources"] = also
        reps.append(rep)
    return reps, max(0, len(rows) - len(reps))


def _build_matcher() -> list[dict]:
    global _MATCHER_CACHE
    now = time.monotonic()
    if _MATCHER_CACHE and now - _MATCHER_CACHE[0] < _MATCHER_TTL:
        return _MATCHER_CACHE[1]
    cfg = config.load_symbols()
    entries: list[dict] = []
    for item in cfg.get("twse", []):
        code = str(item.get("code") or "").strip()
        name = str(item.get("name") or "").strip()
        if not code:
            continue
        patterns: list[tuple[str, str]] = []
        if code:
            patterns.append(("code", code))
        if name:
            if len(name) >= 3 or (len(name) == 2 and name not in _TW_TWO_CHAR_SKIP):
                patterns.append(("text", name))
        base = name.split("-")[0]
        if len(base) >= 3 and base != name:
            patterns.append(("text", base))
        entries.append(
            {
                "symbol": code,
                "name": name or code,
                "market": "twse",
                "patterns": patterns,
            }
        )
    for item in cfg.get("us", []):
        code = str(item.get("code") or "").strip().upper()
        name = str(item.get("name") or code).strip()
        if not code:
            continue
        patterns = [("ticker", code)]
        for alias in _US_ALIASES.get(code, ()):
            patterns.append(("latin", alias))
        entries.append(
            {
                "symbol": code,
                "name": name,
                "market": "us",
                "patterns": patterns,
            }
        )
    _MATCHER_CACHE = (now, entries)
    return entries


def extract_symbols(text: str, market_hint: str | None = None, limit: int = 4) -> list[dict]:
    """從標題／摘要抓出自選清單內的個股代號；抓不到就回空陣列。"""
    haystack = (text or "").strip()
    if not haystack:
        return []
    hits: list[dict] = []
    for entry in _build_matcher():
        matched = False
        for kind, value in entry["patterns"]:
            if not value:
                continue
            if kind == "code":
                if re.search(rf"(?<!\d){re.escape(value)}(?!\d)", haystack):
                    matched = True
                    break
            elif kind == "ticker":
                if re.search(rf"(?<![A-Za-z0-9]){re.escape(value)}(?![A-Za-z0-9])", haystack):
                    matched = True
                    break
            elif kind == "latin":
                if re.search(
                    rf"(?<![A-Za-z0-9]){re.escape(value)}(?![A-Za-z0-9])",
                    haystack,
                    flags=re.IGNORECASE,
                ):
                    matched = True
                    break
            else:
                if value in haystack:
                    matched = True
                    break
        if matched:
            hits.append(
                {
                    "symbol": entry["symbol"],
                    "name": entry["name"],
                    "market": entry["market"],
                }
            )
    if market_hint:
        hits.sort(key=lambda hit: (0 if hit["market"] == market_hint else 1, hit["symbol"]))
    else:
        hits.sort(key=lambda hit: (hit["market"], hit["symbol"]))
    return hits[: max(1, limit)]


def annotate_news(
    rows: list[dict],
    market: str | None = None,
    time_window_ms: int = 48 * 3600 * 1000,
) -> dict:
    """新聞 API 用：合併近似重複、標記相關個股，回傳代表列與合併數。"""
    reps, merged = cluster_rows(rows, time_window_ms=time_window_ms)
    for item in reps:
        text = f"{item.get('title') or ''} {item.get('summary') or ''}"
        item["symbols"] = extract_symbols(text, market_hint=market)
    return {"items": reps, "duplicates_merged": merged}


def annotate_world(rows: list[dict]) -> list[dict]:
    """世界新聞便條紙用：只做跨來源合併與來源數標記。"""
    reps, _ = cluster_rows(rows, time_window_ms=36 * 3600 * 1000)
    return reps
