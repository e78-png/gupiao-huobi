"""股鰾貨幣單一入口：原始碼模式與 Windows 打包版（PyInstaller）共用。

用法：
    gupiao.exe            啟動本機網頁服務（同 ``serve``）
    gupiao.exe serve      啟動本機網頁服務
    gupiao.exe cli ...    命令列介面，參數同 ``python -m app.cli``
    gupiao.exe mcp        MCP stdio server，給 AI 代理接入

原始碼模式：``python backend/server_entry.py [serve|cli|mcp]``
打包版：PyInstaller 以此檔為入口，產出 ``gupiao.exe``。
"""
from __future__ import annotations

import sys
from pathlib import Path

USAGE = """用法：
  gupiao.exe              啟動本機網頁服務（同 serve）
  gupiao.exe serve        啟動本機網頁服務
  gupiao.exe cli ...      命令列介面（例如 gupiao.exe cli health）
  gupiao.exe mcp          MCP stdio server（給 AI 代理接入）
"""


def _ensure_backend_on_path() -> None:
    if getattr(sys, "frozen", False):
        return
    backend_dir = str(Path(__file__).resolve().parent)
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)


def _force_utf8_stdio() -> None:
    # Windows 預設可能是 cp950/cp936；統一日誌與主控台輸出為 UTF-8，路徑才不會亂碼。
    # MCP stdio 也要求 stdout 是乾淨的 UTF-8 協定資料。
    for stream in (sys.stdout, sys.stderr):
        if stream is None:
            continue
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError, OSError):
            pass


def _serve() -> int:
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


def _cli(argv: list[str]) -> int:
    from app import cli

    return cli.main(argv)


def _mcp(argv: list[str]) -> int:
    if argv:
        print("mcp 模式不接受額外參數。", file=sys.stderr)
        return 2
    from app import mcp_server

    mcp_server.main()
    return 0


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    _force_utf8_stdio()
    _ensure_backend_on_path()

    mode = "serve"
    if args:
        candidate = args[0].lower()
        if candidate in ("serve", "cli", "mcp"):
            mode = candidate
            args = args[1:]
        elif candidate in ("-h", "--help", "/?"):
            print(USAGE, end="")
            return 0
        elif not candidate.startswith("-"):
            print(f"未知模式：{args[0]}\n{USAGE}", file=sys.stderr, end="")
            return 2

    if mode == "cli":
        return _cli(args)
    if mode == "mcp":
        return _mcp(args)
    if args:
        print(f"serve 模式不接受額外參數：{' '.join(args)}", file=sys.stderr)
        return 2
    return _serve()


if __name__ == "__main__":
    raise SystemExit(main())
