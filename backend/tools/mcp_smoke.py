"""MCP stdio 握手與工具呼叫實測（證據用）。

用法（在本檔所在專案的 backend 目錄下）：
    python tools/mcp_smoke.py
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
    """相容 mcp 1.x / 2.x 的欄位命名。"""
    for name in names:
        if hasattr(obj, name):
            return getattr(obj, name)
    return default


TRANSCRIPT: list[str] = []


def show(title: str, payload) -> None:
    if isinstance(payload, (dict, list)):
        body = json.dumps(payload, ensure_ascii=False, indent=2)[:2000]
    else:
        body = str(payload)[:2000]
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
            init = await session.initialize()
            server_info = pick(init, "server_info", "serverInfo", default=None)
            show("initialize（握手）", {
                "protocolVersion": pick(init, "protocol_version", "protocolVersion"),
                "serverInfo": server_info.model_dump() if server_info is not None else None,
                "capabilities": sorted(pick(init, "capabilities", default=[]).model_dump().keys()),
                "instructions": (pick(init, "instructions", default="") or "")[:260],
            })

            listed = await session.list_tools()
            tools = []
            for t in listed.tools:
                schema = pick(t, "input_schema", "inputSchema", default={})
                tools.append({
                    "name": t.name,
                    "description": (t.description or "")[:120],
                    "properties": list(schema.get("properties", {}).keys()),
                    "required": schema.get("required", []),
                })
            show("tools/list（工具清單）", tools)

            calls = [
                ("tools/call get_quote(2330)", "get_quote", {"symbol": "2330"}),
                ("tools/call get_quote(AAPL) 美股延遲報價", "get_quote", {"symbol": "AAPL"}),
                ("tools/call get_indicators(BTCUSDT,1h,30)", "get_indicators",
                 {"symbol": "BTCUSDT", "interval": "1h", "limit": 30}),
                ("tools/call get_candles(AAPL,1d,5) 美股日線", "get_candles",
                 {"symbol": "AAPL", "interval": "1d", "limit": 5}),
                ("tools/call get_candles(2330,1d,5)", "get_candles",
                 {"symbol": "2330", "interval": "1d", "limit": 5}),
                ("tools/call list_watchlist(twse)", "list_watchlist", {"market": "twse"}),
                ("tools/call list_watchlist(us) 美股自選", "list_watchlist", {"market": "us"}),
                ("tools/call check_service_health()", "check_service_health", {}),
                ("tools/call get_news(tw) 台股新聞", "get_news", {"market": "tw", "limit": 3}),
                ("tools/call get_news(us) 美股新聞", "get_news", {"market": "us", "limit": 3}),
                ("tools/call get_sentiment(AAPL) 社群情緒", "get_sentiment", {"symbol": "AAPL", "limit": 3}),
                ("tools/call get_events(economy) 全球事件", "get_events", {"query": "economy", "limit": 5}),
                ("tools/call get_quote(ZZZZ) 應回明確錯誤", "get_quote", {"symbol": "ZZZZ"}),
                ("tools/call get_sentiment(2330) 非美股應回明確錯誤", "get_sentiment", {"symbol": "2330"}),
                ("tools/call get_news(xx) 應回明確錯誤", "get_news", {"market": "xx"}),
            ]
            for title, tool, args in calls:
                res = await session.call_tool(tool, args)
                text = ""
                if getattr(res, "content", None):
                    text = getattr(res.content[0], "text", "") or ""
                show(title, {"isError": pick(res, "is_error", "isError"), "content": text[:700]})


if __name__ == "__main__":
    asyncio.run(main())
    if len(sys.argv) > 1:
        out = Path(sys.argv[1])
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text("".join(TRANSCRIPT), encoding="utf-8")
        print(f"\n[transcript saved] {out}")
