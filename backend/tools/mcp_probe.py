"""以「已註冊到 MiniMax Code profile 的參數」啟動 MCP server 並實測。

目的：驗證 profile 裡那筆 guba-market 設定真的能起得來（不是只驗「設定寫進去」）。
做法：完全照註冊參數 spawn ——
    command = <venv python>
    args    = ["-m", "app.mcp_server"]
    env     = {"PYTHONPATH": <backend 根目錄>}
並刻意在「非專案根目錄」的 cwd 下啟動，確認 server 不依賴工作目錄。

用法：
    python backend/tools/mcp_probe.py [輸出檔]
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
BACKEND = str(PROJECT_ROOT / "backend")
VENV_PYTHON = str(PROJECT_ROOT / ".venv" / "Scripts" / "python.exe")

from mcp import ClientSession, StdioServerParameters  # noqa: E402
from mcp.client.stdio import stdio_client  # noqa: E402


def pick(obj, *names, default=None):
    for name in names:
        if hasattr(obj, name):
            return getattr(obj, name)
    return default


LINES: list[str] = []


def show(title: str, payload) -> None:
    body = json.dumps(payload, ensure_ascii=False, indent=2)[:2000] if isinstance(payload, (dict, list)) else str(payload)[:2000]
    chunk = f"\n===== {title} =====\n{body}"
    LINES.append(chunk)
    print(chunk)


async def main() -> None:
    params = StdioServerParameters(
        command=VENV_PYTHON,
        args=["-m", "app.mcp_server"],
        env={**os.environ, "PYTHONPATH": BACKEND},
        cwd=tempfile.gettempdir(),  # 刻意用中性 cwd，驗證不依賴工作目錄
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            init = await session.initialize()
            info = pick(init, "server_info", "serverInfo")
            show("initialize（以註冊參數啟動）", {
                "command": VENV_PYTHON,
                "args": ["-m", "app.mcp_server"],
                "env": {"PYTHONPATH": BACKEND},
                "cwd": params.cwd,
                "protocolVersion": pick(init, "protocol_version", "protocolVersion"),
                "serverInfo": info.model_dump() if info is not None else None,
                "capabilities": sorted(pick(init, "capabilities", default=[]).model_dump().keys()),
            })
            listed = await session.list_tools()
            show("tools/list", [t.name for t in listed.tools])
            res = await session.call_tool("get_quote", {"symbol": "2330"})
            text = getattr(res.content[0], "text", "") if getattr(res, "content", None) else ""
            show("tools/call get_quote(2330)", {"isError": pick(res, "is_error", "isError"), "content": text[:600]})


if __name__ == "__main__":
    asyncio.run(main())
    if len(sys.argv) > 1:
        out = Path(sys.argv[1])
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text("".join(LINES), encoding="utf-8")
        print(f"\n[transcript saved] {out}")
