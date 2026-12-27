#!/usr/bin/env python3
"""產生美股（SEC company_tickers）與加密貨幣（Binance exchangeInfo）目錄種子。

用法（在專案根目錄執行）：
    .venv\\Scripts\\python.exe scripts\\build_symbol_catalogs.py
    .venv\\Scripts\\python.exe scripts\\build_symbol_catalogs.py --market us

輸出：
    backend/config/us_catalog.json
    backend/config/crypto_catalog.json
執行期排程器會把更新版本寫到 $GUP_DATA_DIR/，不覆蓋這份內建種子。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = ROOT / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.providers import asset_catalog  # noqa: E402

TAIPEI = timezone(timedelta(hours=8))


def _write(out_path: Path, rows: list[dict], source: str, warnings: list[str]) -> dict:
    payload = {
        "generated_at": datetime.now(TAIPEI).isoformat(timespec="seconds"),
        "source": source,
        "counts": {"total": len(rows)},
        "warnings": warnings,
        "items": rows,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    return payload


def build(which: str) -> list[dict]:
    async def run():
        import httpx

        async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
            out = []
            if which in ("all", "us"):
                rows, warnings = await asset_catalog.fetch_us_catalog(client)
                out.append((asset_catalog.US_CATALOG_PATH, rows, asset_catalog.US_SOURCE_LABEL, warnings))
            if which in ("all", "crypto"):
                rows, warnings = await asset_catalog.fetch_crypto_catalog(client)
                out.append((asset_catalog.CRYPTO_CATALOG_PATH, rows, asset_catalog.CRYPTO_SOURCE_LABEL, warnings))
            return out

    results = []
    for path, rows, source, warnings in asyncio.run(run()):
        results.append((path, _write(path, rows, source, warnings)))
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description="產生美股與加密貨幣完整目錄")
    parser.add_argument("--market", choices=("all", "us", "crypto"), default="all")
    args = parser.parse_args()
    for path, payload in build(args.market):
        print(f"wrote {path}")
        print(json.dumps(payload["counts"], ensure_ascii=False))
        for warning in payload.get("warnings") or []:
            print(f"warning: {warning}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
