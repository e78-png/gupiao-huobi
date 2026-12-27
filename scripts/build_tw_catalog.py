#!/usr/bin/env python3
"""由 TWSE／TPEx 官方 OpenAPI 產生台股證券主檔種子（上市、上櫃、ETF）。

用法（在專案根目錄執行）：
    .venv\\Scripts\\python.exe scripts\\build_tw_catalog.py
    .venv\\Scripts\\python.exe scripts\\build_tw_catalog.py --out backend/config/tw_catalog.json

輸出格式：
    {"generated_at": ..., "source": ..., "counts": {...}, "warnings": [...], "items": [...]}
執行期排程器會把更新版本寫到 $GUP_DATA_DIR/tw_catalog.json，不覆蓋這份內建種子。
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

from app.providers import tw_catalog  # noqa: E402

TAIPEI = timezone(timedelta(hours=8))


def build(out_path: Path) -> dict:
    async def run():
        import httpx

        async with httpx.AsyncClient(timeout=45.0, follow_redirects=True) as client:
            return await tw_catalog.fetch_catalog(client)

    rows, warnings = asyncio.run(run())
    counts = {
        "total": len(rows),
        "stocks": sum(1 for row in rows if row.get("category") == "stock"),
        "etfs": sum(1 for row in rows if row.get("category") == "etf"),
        "twse": sum(1 for row in rows if row.get("exchange") == "twse"),
        "tpex": sum(1 for row in rows if row.get("exchange") == "tpex"),
    }
    payload = {
        "generated_at": datetime.now(TAIPEI).isoformat(timespec="seconds"),
        "source": tw_catalog.SOURCE_LABEL,
        "counts": counts,
        "warnings": warnings,
        "items": rows,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description="產生台股證券主檔（上市／上櫃／ETF）")
    parser.add_argument(
        "--out",
        default=str(tw_catalog.BUNDLED_PATH),
        help="輸出檔案（預設 backend/config/tw_catalog.json）",
    )
    args = parser.parse_args()
    out_path = Path(args.out).resolve()
    payload = build(out_path)
    print(f"wrote {out_path}")
    print(json.dumps(payload["counts"], ensure_ascii=False))
    for warning in payload.get("warnings") or []:
        print(f"warning: {warning}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
