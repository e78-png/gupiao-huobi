"""啟動 FastAPI 後端的單一入口：原始碼模式與 Windows 打包版（PyInstaller）共用。

原始碼模式：``python backend/server_entry.py``
打包版：PyInstaller 以此檔為入口，產出 ``gupiao-server.exe``。
"""
from __future__ import annotations

import sys
from pathlib import Path


def _ensure_backend_on_path() -> None:
    if getattr(sys, "frozen", False):
        return
    backend_dir = str(Path(__file__).resolve().parent)
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)


def _force_utf8_stdio() -> None:
    # Windows 預設可能是 cp950/cp936；統一日誌與主控台輸出為 UTF-8，路徑才不會亂碼。
    for stream in (sys.stdout, sys.stderr):
        if stream is None:
            continue
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):
            pass


def main() -> int:
    _force_utf8_stdio()
    _ensure_backend_on_path()
    import uvicorn

    from app.config import API_HOST, API_PORT, DATA_DIR, FRONTEND_DIST, FROZEN
    from app.main import app

    print(f"[gupiao] backend starting on http://{API_HOST}:{API_PORT}", flush=True)
    print(f"[gupiao] data dir: {DATA_DIR}", flush=True)
    print(f"[gupiao] frontend: {FRONTEND_DIST}", flush=True)
    if FROZEN:
        print("[gupiao] mode: packaged executable", flush=True)
    uvicorn.run(
        app,
        host=API_HOST,
        port=API_PORT,
        loop="asyncio",
        http="h11",
        ws="none",
        lifespan="on",
        log_level="info",
        access_log=False,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
