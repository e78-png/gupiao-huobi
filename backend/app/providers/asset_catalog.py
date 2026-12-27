"""美股與加密貨幣證券主檔（完整目錄，供非同步搜尋與即時補抓）。

資料來源（皆為公開資料，免金鑰）：
- 美股：SEC company_tickers.json（官方 company_tickers，約 1 萬檔）
- 加密貨幣：Binance exchangeInfo（USDT 現貨交易對，狀態 TRADING）
- 黃金：沿用 config/symbols.json 的 8 檔（代理／期貨／ETF）

啟動時優先讀 runtime 快取（$GUP_DATA_DIR/us_catalog.json／crypto_catalog.json），
沒有才用打包內建的 backend/config/*_catalog.json；排程器會定期更新。
"""
from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

import httpx

from ..config import (
    BINANCE_REST_CANDIDATES,
    CRYPTO_CATALOG_FILE,
    DATA_DIR,
    SEC_TICKERS_URL,
    SEC_USER_AGENT,
    US_CATALOG_FILE,
    USER_AGENT,
    load_symbols,
)

log = logging.getLogger("market.asset_catalog")
TAIPEI = timezone(timedelta(hours=8))

US_SOURCE_LABEL = "SEC company_tickers.json（美股申報公司清單）"
CRYPTO_SOURCE_LABEL = "Binance exchangeInfo（USDT 現貨交易對）"
GOLD_SOURCE_LABEL = "config/symbols.json（黃金代理／期貨／ETF）"
US_CATALOG_PATH = US_CATALOG_FILE
CRYPTO_CATALOG_PATH = CRYPTO_CATALOG_FILE

GOLD_KIND_LABELS = {"proxy": "即時代理", "future": "期貨", "etf": "ETF"}


def _clean_text(value: Any) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _clean_code(value: Any) -> str:
    return str(value or "").strip().upper()


def _parse_iso(value: Any) -> datetime | None:
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=TAIPEI)


def parse_sec_tickers(payload: Any) -> list[dict]:
    """SEC company_tickers.json → 美股目錄項目。"""
    if not isinstance(payload, dict):
        return []
    items: dict[str, dict] = {}
    for row in payload.values():
        if not isinstance(row, dict):
            continue
        code = _clean_code(row.get("ticker"))
        if not code or code in items:
            continue
        items[code] = {
            "code": code,
            "symbol": code,
            "name": _clean_text(row.get("title")) or code,
            "market": "us",
            "exchange": "us",
            "exchange_label": "美股",
            "category": "stock",
            "category_label": "股票",
            "industry_code": "",
            "industry": "",
            "etf_type": None,
        }
    return sorted(items.values(), key=lambda item: item["code"])


def parse_binance_exchange_info(payload: Any) -> list[dict]:
    """Binance exchangeInfo → USDT 現貨交易對目錄。"""
    if not isinstance(payload, dict):
        return []
    items: dict[str, dict] = {}
    for row in payload.get("symbols") or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("status") or "").upper() != "TRADING":
            continue
        if not row.get("isSpot", True):
            continue
        quote_asset = _clean_code(row.get("quoteAsset"))
        base_asset = _clean_code(row.get("baseAsset"))
        symbol = _clean_code(row.get("symbol"))
        if quote_asset != "USDT" or not base_asset or not symbol or symbol in items:
            continue
        items[symbol] = {
            "code": symbol,
            "symbol": symbol,
            "name": f"{base_asset}／{quote_asset}",
            "market": "crypto",
            "exchange": "binance",
            "exchange_label": "Binance",
            "category": "crypto",
            "category_label": "加密貨幣",
            "industry_code": "",
            "industry": "現貨",
            "etf_type": None,
            "base_asset": base_asset,
            "quote_asset": quote_asset,
        }
    return sorted(items.values(), key=lambda item: item["code"])


async def fetch_us_catalog(client: httpx.AsyncClient) -> tuple[list[dict], list[str]]:
    resp = await client.get(
        SEC_TICKERS_URL,
        headers={"User-Agent": SEC_USER_AGENT, "Accept": "application/json"},
    )
    if resp.status_code != 200:
        raise ValueError(f"SEC company_tickers.json 回 HTTP {resp.status_code}")
    rows = parse_sec_tickers(resp.json())
    if not rows:
        raise ValueError("美股目錄組建結果為空")
    return rows, []


async def fetch_crypto_catalog(client: httpx.AsyncClient) -> tuple[list[dict], list[str]]:
    errors: list[str] = []
    payload = None
    for base in BINANCE_REST_CANDIDATES:
        url = f"{base}/api/v3/exchangeInfo"
        try:
            resp = await client.get(
                url,
                headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
            )
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{base}: {type(exc).__name__}: {exc}")
            continue
        if resp.status_code != 200:
            errors.append(f"{base}: HTTP {resp.status_code}")
            continue
        payload = resp.json()
        break
    if payload is None:
        raise ValueError("；".join(errors) or "Binance exchangeInfo 沒有回應")
    rows = parse_binance_exchange_info(payload)
    if not rows:
        raise ValueError("加密目錄組建結果為空")
    warnings = [] if not errors else [f"已改用備援端點（{errors[0]}）"]
    return rows, warnings


class _CatalogStore:
    def __init__(
        self,
        market: str,
        runtime_path: Path,
        bundled_path: Path,
        source_label: str,
        fetcher: Callable[[httpx.AsyncClient], Any],
    ) -> None:
        self.market = market
        self.runtime_path = runtime_path
        self.bundled_path = bundled_path
        self.source_label = source_label
        self.fetcher = fetcher
        self._cache: list[dict] | None = None
        self._index: dict[str, dict] | None = None
        self._meta: dict[str, Any] = {}
        self._loaded_from: str | None = None

    def _read_payload(self, path: Path) -> tuple[list[dict], dict] | None:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        rows = raw.get("items") if isinstance(raw, dict) else raw
        if not isinstance(rows, list) or not rows:
            return None
        cleaned = [
            row
            for row in rows
            if isinstance(row, dict) and (row.get("code") or row.get("symbol"))
        ]
        if not cleaned:
            return None
        for row in cleaned:
            symbol = _clean_code(row.get("code") or row.get("symbol"))
            row["code"] = symbol
            row["symbol"] = symbol
            row.setdefault("market", self.market)
        meta = raw if isinstance(raw, dict) else {}
        return cleaned, meta

    def _ensure_loaded(self) -> list[dict]:
        if self._cache is not None:
            return self._cache
        loaded = self._read_payload(self.runtime_path)
        source_path = self.runtime_path
        if not loaded:
            loaded = self._read_payload(self.bundled_path)
            source_path = self.bundled_path
        if not loaded:
            self._cache = []
            self._index = {}
            self._meta = {}
            self._loaded_from = None
            return self._cache
        rows, meta = loaded
        self._cache = rows
        self._index = {str(row["code"]).upper(): row for row in rows}
        self._meta = {
            "generated_at": meta.get("generated_at"),
            "source": meta.get("source") or self.source_label,
            "counts": meta.get("counts") or {"total": len(rows)},
            "warnings": meta.get("warnings") or [],
        }
        self._loaded_from = str(source_path)
        return self._cache

    def all_items(self) -> list[dict]:
        return self._ensure_loaded()

    def get(self, code: str) -> dict | None:
        self._ensure_loaded()
        return (self._index or {}).get(_clean_code(code))

    def meta(self) -> dict:
        self._ensure_loaded()
        return {**self._meta, "stale": self.is_stale()}

    def is_stale(self, max_age_hours: float = 24.0) -> bool:
        self._ensure_loaded()
        generated = _parse_iso(self._meta.get("generated_at"))
        if generated is None:
            return True
        return datetime.now(TAIPEI) - generated > timedelta(hours=max_age_hours)

    def _write_runtime(self, rows: list[dict], warnings: list[str]) -> dict:
        payload = {
            "generated_at": datetime.now(TAIPEI).isoformat(timespec="seconds"),
            "source": self.source_label,
            "counts": {"total": len(rows)},
            "warnings": warnings,
            "items": rows,
        }
        self.runtime_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.runtime_path.with_suffix(".json.tmp")
        tmp.write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        tmp.replace(self.runtime_path)
        self._cache = rows
        self._index = {str(row["code"]).upper(): row for row in rows}
        self._meta = {
            "generated_at": payload["generated_at"],
            "source": self.source_label,
            "counts": payload["counts"],
            "warnings": warnings,
        }
        self._loaded_from = str(self.runtime_path)
        return payload

    async def refresh(self, client: httpx.AsyncClient | None = None) -> dict:
        owns_client = client is None
        if client is None:
            client = httpx.AsyncClient(timeout=45.0, follow_redirects=True)
        try:
            rows, warnings = await self.fetcher(client)
        finally:
            if owns_client:
                await client.aclose()
        payload = self._write_runtime(rows, warnings)
        log.info("%s catalog refreshed: %s items", self.market, payload["counts"]["total"])
        return {k: v for k, v in payload.items() if k != "items"}

    def reset(self) -> None:
        self._cache = None
        self._index = None
        self._meta = {}
        self._loaded_from = None


_us_store = _CatalogStore(
    "us",
    DATA_DIR / "us_catalog.json",
    US_CATALOG_FILE,
    US_SOURCE_LABEL,
    fetch_us_catalog,
)
_crypto_store = _CatalogStore(
    "crypto",
    DATA_DIR / "crypto_catalog.json",
    CRYPTO_CATALOG_FILE,
    CRYPTO_SOURCE_LABEL,
    fetch_crypto_catalog,
)


def us_all_items() -> list[dict]:
    return _us_store.all_items()


def us_get(code: str) -> dict | None:
    return _us_store.get(code)


def us_meta() -> dict:
    return _us_store.meta()


def us_is_stale() -> bool:
    return _us_store.is_stale()


def refresh_us_catalog(client: httpx.AsyncClient | None = None) -> Any:
    return _us_store.refresh(client)


def crypto_all_items() -> list[dict]:
    return _crypto_store.all_items()


def crypto_get(code: str) -> dict | None:
    return _crypto_store.get(code)


def crypto_meta() -> dict:
    return _crypto_store.meta()


def crypto_is_stale() -> bool:
    return _crypto_store.is_stale()


def refresh_crypto_catalog(client: httpx.AsyncClient | None = None) -> Any:
    return _crypto_store.refresh(client)


def gold_catalog() -> list[dict]:
    """黃金目錄（config 的代理／期貨／ETF；無獨立目錄檔）。"""
    cfg = load_symbols()
    out: list[dict] = []
    for item in cfg.get("gold", []):
        symbol = _clean_code(item.get("symbol"))
        if not symbol:
            continue
        kind = str(item.get("kind") or "").strip().lower()
        if not kind:
            kind = "proxy" if symbol.endswith("USDT") else "future"
        out.append(
            {
                "code": symbol,
                "symbol": symbol,
                "name": item.get("name") or symbol,
                "market": "gold",
                "exchange": "gold",
                "exchange_label": "黃金",
                "category": kind,
                "category_label": GOLD_KIND_LABELS.get(kind, kind),
                "industry_code": "",
                "industry": "",
                "etf_type": None,
                "kind": kind,
            }
        )
    return out


def gold_meta() -> dict:
    items = gold_catalog()
    return {
        "generated_at": None,
        "source": GOLD_SOURCE_LABEL,
        "counts": {"total": len(items)},
        "warnings": [],
        "stale": False,
    }


def yahoo_ticker_for_us(code: str) -> str:
    """SEC／目錄代號對應 yfinance ticker：BRK.B → BRK-B。"""
    return _clean_code(code).replace(".", "-")


def reset_cache_for_tests() -> None:
    _us_store.reset()
    _crypto_store.reset()
