"""美股 SEC EDGAR 申報資料（免金鑰官方公開 API）。

借鏡 edgartools／sec-edgar 的作法：先抓官方 ticker→CIK 對照，再逐檔讀
`data.sec.gov/submissions/CIK##########.json`，只留下具資訊價值的申報表單
（10-K、10-Q、8-K、20-F、6-K、DEF 14A、13F-HR 等），排除 4／144 這類
日常 Insider 行政申報。

SEC Fair Access 實務要求：
- User-Agent 必須可辨識（含應用名稱與聯絡方式，可用 GUP_SEC_USER_AGENT 覆寫）。
- 限制併發與請求速率（這裡 2 個併發、每檔間隔 0.18 秒）。
- 只保存標題／日期／表單／連結等中繼資料，不下載申報全文。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Iterable

from ..config import SEC_USER_AGENT

COMPANY_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik}.json"
ARCHIVE_URL = "https://www.sec.gov/Archives/edgar/data/{cik}/{accession}/{document}"

# 對投資人較有意義的申報表單（保留 /A 修正版）。
IMPORTANT_FORMS = {
    "10-K",
    "10-Q",
    "8-K",
    "20-F",
    "6-K",
    "40-F",
    "S-1",
    "S-3",
    "F-1",
    "DEF 14A",
    "13F-HR",
    "SC 13D",
    "SC 13G",
    "424B5",
}
MAX_PER_SYMBOL = 8
CONCURRENCY = 2
THROTTLE_SECONDS = 0.18


def _headers() -> dict[str, str]:
    return {
        "User-Agent": SEC_USER_AGENT,
        "Accept": "application/json",
        "Accept-Encoding": "gzip, deflate",
        "Host": "www.sec.gov",
    }


def _data_headers() -> dict[str, str]:
    headers = _headers()
    headers["Host"] = "data.sec.gov"
    return headers


def _keep_form(form: str) -> bool:
    text = (form or "").strip().upper()
    if not text:
        return False
    base = text.split("/")[0].strip()
    return base in IMPORTANT_FORMS


def _filing_link(cik: str, accession: str, primary_doc: str) -> str:
    accession_clean = accession.replace("-", "")
    cik_clean = str(cik).lstrip("0") or str(cik)
    if primary_doc:
        doc = primary_doc.lstrip("/")
        return ARCHIVE_URL.format(cik=cik_clean, accession=accession_clean, document=doc)
    return (
        f"https://www.sec.gov/Archives/edgar/data/{cik_clean}/{accession_clean}/"
        f"{accession}-index.htm"
    )


def parse_submissions(
    symbol: str,
    cik: str,
    payload: dict,
    limit: int = MAX_PER_SYMBOL,
) -> list[dict]:
    """把 submissions JSON 的 recent 申報轉成扁平資料列。"""
    recent = (payload or {}).get("filings", {}).get("recent") or {}
    forms = recent.get("form") or []
    dates = recent.get("filingDate") or []
    accessions = recent.get("accessionNumber") or []
    reports = recent.get("reportDate") or []
    documents = recent.get("primaryDocument") or []
    descriptions = recent.get("primaryDocDescription") or []
    company = payload.get("name") or symbol
    fetched_at = int(datetime.now(timezone.utc).timestamp() * 1000)
    rows: list[dict] = []
    for index, form in enumerate(forms):
        if len(rows) >= limit:
            break
        if not _keep_form(str(form or "")):
            continue
        accession = str(accessions[index] if index < len(accessions) else "").strip()
        if not accession:
            continue
        filing_date = str(dates[index] if index < len(dates) else "").strip()
        report_date = str(reports[index] if index < len(reports) else "").strip() or None
        primary_doc = str(documents[index] if index < len(documents) else "").strip()
        description = str(descriptions[index] if index < len(descriptions) else "").strip()
        rows.append(
            {
                "accession": accession,
                "symbol": symbol.upper(),
                "cik": str(cik),
                "company": company,
                "form": str(form).strip(),
                "filing_date": filing_date,
                "report_date": report_date,
                "description": description or str(form).strip(),
                "link": _filing_link(str(cik), accession, primary_doc),
                "fetched_at": fetched_at,
            }
        )
    return rows


async def fetch_filings(
    client,
    symbols: Iterable[str],
    limit_per_symbol: int = MAX_PER_SYMBOL,
) -> dict:
    """抓取自選美股的最新重要申報；單檔失敗不影響其他檔。"""
    wanted = [str(symbol).strip().upper() for symbol in symbols if str(symbol).strip()]
    errors: list[str] = []
    if not wanted:
        return {"rows": [], "errors": ["沒有美股代號可查詢"], "symbols": 0, "matched": 0}

    try:
        response = await client.get(COMPANY_TICKERS_URL, headers=_headers(), timeout=25.0)
        response.raise_for_status()
        mapping = response.json()
    except Exception as exc:  # noqa: BLE001
        return {
            "rows": [],
            "errors": [f"SEC ticker 對照表失敗：{type(exc).__name__}: {exc}"],
            "symbols": len(wanted),
            "matched": 0,
        }

    ticker_to_cik: dict[str, str] = {}
    if isinstance(mapping, dict):
        for item in mapping.values():
            if not isinstance(item, dict):
                continue
            ticker = str(item.get("ticker") or "").strip().upper()
            cik = item.get("cik_str")
            if ticker and cik is not None:
                ticker_to_cik[ticker] = str(cik).zfill(10)

    semaphore = asyncio.Semaphore(CONCURRENCY)

    async def fetch_one(symbol: str) -> tuple[str, list[dict], str | None]:
        cik = ticker_to_cik.get(symbol)
        if not cik:
            return symbol, [], f"{symbol}：找不到 CIK"
        url = SUBMISSIONS_URL.format(cik=cik)
        async with semaphore:
            try:
                response = await client.get(url, headers=_data_headers(), timeout=25.0)
                response.raise_for_status()
                payload = response.json()
                rows = parse_submissions(symbol, cik, payload, limit=limit_per_symbol)
                return symbol, rows, None
            except Exception as exc:  # noqa: BLE001
                return symbol, [], f"{symbol}：{type(exc).__name__}: {exc}"
            finally:
                await asyncio.sleep(THROTTLE_SECONDS)

    results = await asyncio.gather(*(fetch_one(symbol) for symbol in wanted))
    rows: list[dict] = []
    matched = 0
    for symbol, symbol_rows, error in results:
        if error:
            errors.append(error)
        if symbol_rows:
            matched += 1
            rows.extend(symbol_rows)
    return {"rows": rows, "errors": errors, "symbols": len(wanted), "matched": matched}
