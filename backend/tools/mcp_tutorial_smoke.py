"""MCP 教學工具實測（證據用）：list_strategies ＋ get_strategy_tutorial。

用法（在本檔所在專案的 backend 目錄下）：
    python tools/mcp_tutorial_smoke.py <輸出檔>
"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

BACKEND = str(Path(__file__).resolve().parents[1])
sys.path.insert(0, BACKEND)

from mcp import ClientSession, StdioServerParameters  # noqa: E402
from mcp.client.stdio import stdio_client  # noqa: E402


def pick(obj, *names, default=None):
    for name in names:
        if hasattr(obj, name):
            return getattr(obj, name)
    return default


TRANSCRIPT: list[str] = []


def show(title: str, payload) -> None:
    if isinstance(payload, (dict, list)):
        body = json.dumps(payload, ensure_ascii=False, indent=2)[:3000]
    else:
        body = str(payload)[:3000]
    text = f"\n===== {title} =====\n{body}"
    TRANSCRIPT.append(text)
    print(text)


async def main() -> None:
    params = StdioServerParameters(
        command=sys.executable,
        args=["-m", "app.mcp_server"],
        cwd=BACKEND,
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()

            listed = await session.list_tools()
            tools = []
            for t in listed.tools:
                schema = pick(t, "input_schema", "inputSchema", default={})
                tools.append({
                    "name": t.name,
                    "description": (t.description or "")[:110],
                    "properties": list(schema.get("properties", {}).keys()),
                    "required": schema.get("required", []),
                })
            show("tools/list（工具清單）", tools)

            res = await session.call_tool("list_strategies", {})
            text = getattr(res.content[0], "text", "") if getattr(res, "content", None) else ""
            data = json.loads(text)
            first = data["strategies"][0]
            show("tools/call list_strategies()（第一筆的教學欄位）", {
                "isError": pick(res, "is_error", "isError"),
                "count": data["count"],
                "tool_count": len(data["strategies"]),
                "first_strategy_fields": {
                    "id": first["id"],
                    "name": first["name"],
                    "difficulty": first.get("difficulty"),
                    "risk_level": first.get("risk_level"),
                    "pros": first.get("pros"),
                    "cons": first.get("cons"),
                    "chart_hint": first.get("chart_hint"),
                },
            })

            res = await session.call_tool(
                "get_strategy_tutorial",
                {"symbol": "2330", "strategy": "rsi_reversion"},
            )
            text = getattr(res.content[0], "text", "") if getattr(res, "content", None) else ""
            data = json.loads(text)
            show("tools/call get_strategy_tutorial(2330, rsi_reversion)", {
                "isError": pick(res, "is_error", "isError"),
                "symbol": data["symbol"],
                "strategy": data["strategy"],
                "difficulty": data.get("difficulty"),
                "risk_level": data.get("risk_level"),
                "step_count": len(data["steps"]),
                "steps": [
                    {"key": s["key"], "title": s["title"], "source": s.get("source")}
                    for s in data["steps"]
                ],
                "last_step_body": data["steps"][-1]["body"][:600],
            })


if __name__ == "__main__":
    asyncio.run(main())
    if len(sys.argv) > 1:
        out = Path(sys.argv[1])
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text("".join(TRANSCRIPT), encoding="utf-8")
        print(f"\n[transcript saved] {out}")
