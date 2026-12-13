"""股鰾貨幣 CLI：給人看的精簡文字，給機器看的 JSON。

用法（在本機專案的 backend 目錄下）：
    python -m app.cli health
    python -m app.cli markets
    python -m app.cli watchlist --market twse
    python -m app.cli quote 2330
    python -m app.cli quote AAPL
    python -m app.cli candles BTCUSDT --interval 1h --limit 30
    python -m app.cli indicators 2330 --interval 1d
    python -m app.cli news --market tw
    python -m app.cli sentiment AAPL
    python -m app.cli events --query economy
    python -m app.cli strategies
    python -m app.cli tutorial 2330 --strategy rsi_reversion
所有指令都可加 --json 取得機器可讀輸出；--json 是全域旗標，要放在子指令「前面」
（例：python -m app.cli --json quote 2330）。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import datetime

from . import db, query
from .query import QueryError

EXIT_OK = 0
EXIT_ERROR = 1


# ---------- 格式化 ----------

def digits(value: float | None) -> int:
    if value is None:
        return 2
    return 2 if abs(value) >= 1 else 4


def fnum(value, places: int | None = None) -> str:
    if value is None:
        return "—"
    p = digits(value) if places is None else places
    return f"{float(value):,.{p}f}"


MARKET_LABEL = {"twse": "台股（上市）", "us": "美股", "crypto": "加密貨幣"}


def pct(value) -> float | None:
    """把 API 回傳的小數比率（0.1721 = 17.21%）轉成百分比數值。"""
    if value is None:
        return None
    return float(value) * 100.0


def signed(value, places: int | None = None) -> str:
    if value is None:
        return "—"
    p = digits(value) if places is None else places
    return ("+" if value > 0 else "−" if value < 0 else "") + f"{abs(float(value)):,.{p}f}"


def when(ts_ms: int | None) -> str:
    if not ts_ms:
        return "—"
    return datetime.fromtimestamp(ts_ms / 1000).strftime("%Y-%m-%d %H:%M")


def vol_unit(symbol: str, market: str) -> str:
    if market == "twse":
        return "張"
    if market == "us":
        return "股"
    return symbol.replace("USDT", "") or "基幣"


# ---------- 輸出 ----------

def emit_human(text: str) -> None:
    print(text)


def emit_json(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def fail(err: QueryError, as_json: bool) -> int:
    if as_json:
        emit_json(err.to_dict())
    else:
        print(f"✗ [{err.kind}] {err.message}", file=sys.stderr)
        for key, value in err.detail.items():
            print(f"    {key}: {value}", file=sys.stderr)
    return EXIT_ERROR


# ---------- 可選的即時補抓（沿用既有 provider） ----------

def _client():
    from .net import make_client

    return make_client(timeout=20.0)


def refresh_quote(symbol: str) -> dict:
    from .providers import binance, twse, us

    market = query.market_of(symbol)
    key = query.canonical_symbol(symbol)

    if market == "us":
        # 美股為非即時資料（yfinance 每日收盤）；--refresh 是重抓，不是即時價
        try:
            bars, source = asyncio.run(us.fetch_daily(key, 6))
        except Exception as exc:
            raise QueryError(
                "data_not_available",
                f"美股資料抓取失敗（{key}）：{exc}",
                {"symbol": key, "market": "us"},
            ) from exc
        db.upsert_candles(key, "1d", bars)
        row = us.quote_from_bars(key, key, bars, source)
        db.upsert_quotes([row])
        return row

    client = _client()

    async def run():
        try:
            if market == "twse":
                rows = await twse.fetch_realtime(client, [{"code": key, "market": "tse"}])
            else:
                rows = await binance.fetch_24hr(client, [key])
            return rows
        finally:
            await client.aclose()

    rows = asyncio.run(run())
    if not rows:
        raise QueryError(
            "data_not_available",
            f"provider 回傳空資料：{key}",
            {"symbol": key},
        )
    db.upsert_quotes(rows)
    return rows[0]


def refresh_candles(symbol: str, interval: str, limit: int) -> int:
    from .providers import binance, twse, us

    market = query.market_of(symbol)
    key = query.canonical_symbol(symbol)

    if market == "us":
        try:
            bars, _source = asyncio.run(us.fetch_daily(key, 6))
        except Exception as exc:
            raise QueryError(
                "data_not_available",
                f"美股 K 線抓取失敗（{key}）：{exc}",
                {"symbol": key, "interval": interval},
            ) from exc
        db.upsert_candles(key, "1d", bars)
        return len(bars)

    client = _client()

    async def run():
        try:
            if market == "twse":
                return await twse.fetch_daily(client, key, months=1)
            return await binance.fetch_klines(client, key, interval, limit)
        finally:
            await client.aclose()

    bars = asyncio.run(run())
    if not bars:
        raise QueryError(
            "data_not_available",
            f"provider 回傳空 K 線：{key} {interval}",
            {"symbol": key, "interval": interval},
        )
    db.upsert_candles(key, interval, bars)
    return len(bars)


# ---------- 各指令的人類可讀輸出 ----------

def human_quote(row: dict) -> str:
    market = row.get("market", "twse")
    delayed = bool(row.get("delayed"))
    header = f"股鰾貨幣 · {row['symbol']} {row.get('name') or ''}".rstrip()
    if delayed:
        header += "　［延遲 · 每日收盤，非即時］"
    lines = [
        header,
        f"  最新     {fnum(row.get('price'))}        漲跌   {signed(row.get('change'))}  ({signed(row.get('change_pct'), 2)}%)",
        f"  開盤     {fnum(row.get('open'))}        最高   {fnum(row.get('high'))}",
        f"  最低     {fnum(row.get('low'))}        昨收   {fnum(row.get('prev_close'))}",
        f"  成交量   {fnum(row.get('volume'), 0)} {vol_unit(row['symbol'], market)}",
        f"  資料源   {row.get('source') or '—'}    更新   {row.get('as_of') or when(row.get('ts'))}",
    ]
    return "\n".join(lines)


def human_watchlist(payload: dict) -> str:
    lines = []
    for market, rows in payload["watchlist"].items():
        label = query.MARKETS[market]["label"]
        lines.append(f"{label}（{len(rows)} 檔）")
        for row in rows:
            price = fnum(row["price"]) if row["price"] is not None else "—"
            chg = signed(row["change_pct"], 2) + "%" if row["change_pct"] is not None else "—"
            lines.append(f"  {row['symbol']:<8} {row['name']:<8} {price:>12}  {chg:>9}")
        lines.append("")
    return "\n".join(lines).rstrip()


def human_candles(payload: dict, indicators: dict | None = None) -> str:
    bars = payload["bars"]
    head = f"股鰾貨幣 · {payload['symbol']} {payload['interval']} K 線（{len(bars)} 根）"
    rows = []
    for bar in bars[-5:]:
        rows.append(
            f"  {when(bar['ts'])[:10]}  O {fnum(bar['open'])}  H {fnum(bar['high'])}  "
            f"L {fnum(bar['low'])}  C {fnum(bar['close'])}  V {fnum(bar['volume'], 0)}"
        )
    text = head + "\n" + "\n".join(rows)
    if indicators:
        ma = indicators.get("ma", {})
        last = {k: (v[-1] if v else None) for k, v in ma.items()}
        macd = indicators.get("macd", {})
        text += "\n  " + "  ".join(
            f"MA{k}={fnum(v)}" for k, v in sorted(last.items(), key=lambda kv: int(kv[0]))
        )
        if macd.get("hist"):
            text += f"  MACD={fnum(macd['hist'][-1], 3)}"
        if indicators.get("rsi", {}).get("rsi14"):
            text += f"  RSI14={fnum(indicators['rsi']['rsi14'][-1], 2)}"
    return text


def human_news(payload: dict) -> str:
    label = "台股" if payload["market"] == "tw" else "美股"
    lines = [f"股鰾貨幣 · {label}新聞（{payload['count']} 則，來源：{'、'.join(payload['sources'])}）"]
    for item in payload["items"][:20]:
        lines.append(f"  {when(item.get('published_at'))}  {item['source']:<12} {item['title']}")
        if item.get("summary"):
            lines.append(f"      {item['summary'][:90]}")
        lines.append(f"      {item['link']}")
    return "\n".join(lines)


def human_sentiment(payload: dict) -> str:
    counts = payload["counts"]
    lines = [
        f"股鰾貨幣 · {payload['symbol']} 社群情緒（Stocktwits）",
        f"  多方 {counts.get('bullish', 0)}　空方 {counts.get('bearish', 0)}　中性 {counts.get('neutral', 0)}",
    ]
    for item in payload["items"][:15]:
        tag = {"bullish": "多方", "bearish": "空方"}.get(item.get("sentiment"), "中性")
        lines.append(f"  {when(item.get('created_at'))}  {tag}  @{item.get('author') or '—'}  讚 {item.get('likes', 0)}")
        lines.append(f"      {item.get('body')}")
    return "\n".join(lines)


def human_events(payload: dict) -> str:
    lines = [
        f"股鰾貨幣 · 全球事件（query={payload['query']}，{payload['count']} 則／{payload['countries']} 國，GDELT）"
    ]
    for item in payload["items"][:20]:
        lines.append(
            f"  {item['country']:<3} {item['country_name']:<8} {item['count']:>3} 筆　{item.get('title') or ''}"
        )
    return "\n".join(lines)


def human_strategies(payload: dict) -> str:
    lines = [f"股鰾貨幣 · 投資策略清單（{payload['count']} 種）"]
    for s in payload["strategies"]:
        src = s["source"]
        lines.append(f"  {s['id']:<22} {s['name']}［{s['category']}］")
        lines.append(f"      進場：{s['entry_rule']}")
        lines.append(f"      出場：{s['exit_rule']}")
        lines.append(f"      適用：{'、'.join(MARKET_LABEL.get(m, m) for m in s['markets'])}　風險：{s['risks'][0]}")
        lines.append(f"      難度：{s.get('difficulty') or '尚未提供'}　風險等級：{s.get('risk_level') or '尚未提供'}")
        if s.get("plain"):
            lines.append(f"      說明：{s['plain']}")
        if s.get("pros"):
            lines.append(f"      優點：{s['pros'][0]}")
        if s.get("cons"):
            lines.append(f"      缺點：{s['cons'][0]}")
        lines.append(f"      出處：{src['title']}（{src['author']}, {src['year']}） {src['link']}")
    lines.append(f"  {payload['disclaimer']}")
    return "\n".join(lines)


def human_tutorial(payload: dict) -> str:
    """策略教學：靜態說明＋這張圖上的實際訊號解讀。"""
    lines = [
        f"股鰾貨幣 · 策略教學：{payload['name']}（{payload['strategy']}）"
        f"　標的 {payload['symbol']}／{payload['interval']}"
        f"　難度 {payload.get('difficulty') or '尚未提供'}"
        f"　風險等級 {payload.get('risk_level') or '尚未提供'}"
    ]
    lines.append(
        f"  資料涵蓋到 {when(payload.get('data_to'))}，共 {payload.get('bars_used')} 根 K 線，"
        f"計算於 {when(payload.get('computed_at'))}"
    )
    for index, step in enumerate(payload.get("steps") or [], 1):
        lines.append("")
        lines.append(f"  步驟 {index}/{len(payload.get('steps') or [])}　{step['title']}　［{step.get('source')}］")
        if step.get("body"):
            for line in str(step["body"]).splitlines():
                lines.append(f"      {line}")
        for bullet in step.get("bullets") or []:
            lines.append(f"      · {bullet['label']}：{bullet['text']}")
    lines.append("")
    lines.append(f"  {payload['disclaimer']}")
    return "\n".join(lines)


def human_signals(payload: dict) -> str:
    lines = [f"股鰾貨幣 · {payload['symbol']} 策略訊號（資料截至 {when(payload.get('data_to'))}）"]
    for r in payload["signals"]:
        state = {"signal": "持倉訊號", "flat": "無訊號", "insufficient_data": "資料不足",
                 "not_available": "尚未建置"}.get(r["status"], r["status"])
        lines.append(f"  {r['strategy']:<22} {state}")
        lines.append(f"      {r['reason']}")
    lines.append(f"  {payload['disclaimer']}")
    return "\n".join(lines)


def human_overlays(payload: dict) -> str:
    lines = [
        f"股鰾貨幣 · {payload['symbol']} 圖表疊加（{payload['bars_used']} 根，"
        f"資料截至 {when(payload.get('data_to'))}，計算於 {when(payload.get('computed_at'))}）"
    ]
    if payload["levels"]:
        lines.append("  支撐壓力")
        for lv in payload["levels"]:
            lines.append(f"    {lv['label']:<10} {fnum(lv['value'])}　{lv['reason']}")
    if payload["trendlines"]:
        lines.append("  趨勢線")
        for tl in payload["trendlines"]:
            lines.append(f"    {tl['label']}　上緣 {fnum(tl['upper'])}／下緣 {fnum(tl['lower'])}　{tl['reason']}")
    if payload["positions"]:
        lines.append("  進出場與停損停利")
        for p in payload["positions"]:
            label = p.get("entry_basis") or "進場"
            lines.append(f"    {p['strategy']:<22} {label} {fnum(p['entry_price'])}　停損 {fnum(p['stop_loss'])}　停利 {fnum(p['take_profit'])}")
            lines.append(f"      {p['reason']}")
    if payload["events"]:
        lines.append(f"  訊號事件（{len(payload['events'])} 筆，顯示最近 8 筆）")
        for ev in payload["events"][-8:]:
            lines.append(f"    {when(ev['ts'])}　{ev['label']}　{fnum(ev['price'])}")
            lines.append(f"        {ev['reason']}")
    lines.append(f"  {payload['disclaimer']}")
    return "\n".join(lines)


def human_backtest(payload: dict) -> str:
    lines = [
        f"股鰾貨幣 · 回測 {payload['name']}（{payload['symbol']}）",
        f"  期間   {when(payload.get('data_from'))} ～ {when(payload.get('data_to'))}（{payload['bars_used']} 根）",
        f"  計算於 {when(payload.get('computed_at'))}",
    ]
    if payload.get("status") in ("not_available", "insufficient_data"):
        lines.append(f"  狀態   {payload['status']}：{payload.get('reason')}")
        return "\n".join(lines)
    lines.append(f"  總報酬 {signed(pct(payload.get('total_return')), 2)}%　年化 {signed(pct(payload.get('cagr')), 2)}%")
    lines.append(f"  夏普   {fnum(payload.get('sharpe'), 2)}　Sortino {fnum(payload.get('sortino'), 2)}")
    lines.append(f"  最大回撤 {signed(pct(payload.get('max_drawdown')), 2)}%　波動 {signed(pct(payload.get('volatility')), 2)}%")
    # 已平倉與未平倉分開顯示；沒有已平倉交易時勝率不顯示 0%。
    win = payload.get("win_rate")
    win_text = "—（無已平倉交易）" if win is None else f"{fnum(win * 100, 1)}%"
    lines.append(f"  交易   {payload.get('trade_count')} 筆已平倉　勝率 {win_text}")
    if payload.get("has_open_position"):
        pos = payload.get("position") or {}
        lines.append(
            f"  已平倉 {signed(pct(payload.get('realized_return')), 2)}%"
            f"　未平倉浮動 {signed(pct(payload.get('unrealized_return')), 2)}%"
        )
        lines.append("  注意   尚有未平倉部位（未平倉不計入勝率，總報酬含未實現損益）")
        lines.append(f"    進場時間 {when(pos.get('entry_ts'))}　進場價 {fnum(pos.get('entry_price'), 2)}")
        if pos.get("last_investment_price") is not None:
            lines.append(
                f"    最近一次投入成交價 {fnum(pos.get('last_investment_price'), 2)}"
                f"（共 {pos.get('installments')} 次投入，加權平均成本 {fnum(pos.get('entry_price'), 2)}）"
            )
        lines.append(
            f"    最新價 {fnum(pos.get('last_price'), 2)}"
            f"　浮動損益 {signed(pct(pos.get('unrealized_pct')), 2)}%"
        )
    lines.append(f"  備註   {payload.get('note')}")
    lines.append(f"  {payload.get('disclaimer')}")
    return "\n".join(lines)


def human_health(payload: dict) -> str:
    dbinfo = payload["database"]
    lines = [
        "股鰾貨幣 · 健康狀態",
        f"  資料庫   {dbinfo['path']}",
        f"  報價     {dbinfo['quotes']} 筆 {dbinfo['quotes_by_market']}",
    ]
    service = payload.get("service")
    if service:
        state = "在線" if service.get("reachable") else "離線"
        lines.append(f"  服務     {state}（{service.get('url')}）")
        if not service.get("reachable"):
            lines.append(f"           {service.get('reason')}")
    lines.append("  市場     " + "、".join(
        f"{v['label']}({'可用' if v['status'] == 'available' else '尚未建置'})"
        for v in payload["markets"].values()
    ))
    if payload.get("unbuilt_features"):
        lines.append("  尚未建置 " + "、".join(payload["unbuilt_features"]))
    fetches = dbinfo.get("recent_fetches") or []
    if fetches:
        lines.append("  最近擷取")
        for row in fetches[:5]:
            lines.append(f"    {when(row['ts'])}  {row['task']:<28} {'OK' if row['ok'] else 'FAIL'}  {row['detail']}")
    return "\n".join(lines)


def human_markets() -> str:
    lines = ["股鰾貨幣 · 支援狀態"]
    for key, meta in query.MARKETS.items():
        state = "可用" if meta["status"] == "available" else "尚未建置"
        lines.append(f"  {key:<8} {meta['label']:<10} {state}")
        if meta["status"] == "available":
            kind = "非即時" if meta.get("delayed") else "即時"
            lines.append(f"           {kind}：{meta['quote_source']}")
            lines.append(f"           歷史：{meta['history_source']}　週期：{', '.join(meta['intervals'])}")
            if meta.get("note"):
                lines.append(f"           備註：{meta['note']}")
        else:
            lines.append(f"           {meta['reason']}")
    if query.UNBUILT_FEATURES:
        lines.append("  尚未建置的資料功能：" + "、".join(query.UNBUILT_FEATURES.keys()))
    return "\n".join(lines)


# ---------- 主流程 ----------

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="guba",
        description="股鰾貨幣行情 CLI：台股／加密報價、K 線、技術指標、自選清單、健康狀態",
    )
    p.add_argument("--json", action="store_true", help="輸出機器可讀 JSON")
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("health", help="檢查資料庫與後端服務狀態")
    sub.add_parser("markets", help="列出支援的市場與尚未建置的資料功能")

    w = sub.add_parser("watchlist", help="自選清單與最新報價")
    w.add_argument("--market", choices=["twse", "us", "crypto"], help="只顯示某個市場")

    q = sub.add_parser("quote", help="查詢最新報價")
    q.add_argument("symbol")
    q.add_argument("--refresh", action="store_true", help="用既有 provider 即時補抓一次")

    c = sub.add_parser("candles", help="查詢 K 線")
    c.add_argument("symbol")
    c.add_argument("--interval", default="1d")
    c.add_argument("--limit", type=int, default=120)
    c.add_argument("--refresh", action="store_true", help="用既有 provider 補抓一次")

    i = sub.add_parser("indicators", help="查詢 K 線與技術指標（MA／MACD／KDJ／RSI）")
    i.add_argument("symbol")
    i.add_argument("--interval", default="1d")
    i.add_argument("--limit", type=int, default=120)
    i.add_argument("--refresh", action="store_true", help="用既有 provider 補抓一次")

    n = sub.add_parser("news", help="新聞（台股／美股 RSS，只存標題摘要來源時間連結）")
    n.add_argument("--market", choices=["tw", "us"], default="tw", help="tw=台股、us=美股")
    n.add_argument("--limit", type=int, default=50)

    s = sub.add_parser("sentiment", help="美股社群情緒（Stocktwits）")
    s.add_argument("symbol")
    s.add_argument("--limit", type=int, default=30)

    e = sub.add_parser("events", help="全球新聞事件地圖（GDELT）")
    e.add_argument("--query", default="economy")
    e.add_argument("--limit", type=int, default=100)

    sub.add_parser("strategies", help="投資策略清單（規則與公開出處）")

    sg = sub.add_parser("signals", help="各策略在該標的目前的訊號")
    sg.add_argument("symbol")
    sg.add_argument("--strategy", default="", help="只看某一個策略 id")

    ov = sub.add_parser("overlays", help="K 線圖疊加判讀（支撐壓力／趨勢線／進出場）")
    ov.add_argument("symbol")
    ov.add_argument("--interval", default="1d")
    ov.add_argument("--limit", type=int, default=300)
    ov.add_argument("--strategies", default="", help="逗號分隔的策略 id，空白＝全部")

    bt = sub.add_parser("backtest", help="用實際 K 線回測某個策略")
    bt.add_argument("symbol")
    bt.add_argument("--strategy", required=True, help="策略 id（見 strategies）")
    bt.add_argument("--interval", default="1d")
    bt.add_argument("--limit", type=int, default=400)

    tu = sub.add_parser("tutorial", help="策略教學（說明、優缺點、這張圖上怎麼看訊號）")
    tu.add_argument("symbol")
    tu.add_argument("--strategy", required=True, help="策略 id（見 strategies）")
    tu.add_argument("--interval", default="1d")
    tu.add_argument("--limit", type=int, default=400)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    as_json = args.json

    try:
        if args.command == "health":
            payload = query.check_health()
            emit_json({"ok": True, "command": "health", "data": payload}) if as_json else emit_human(human_health(payload))
            return EXIT_OK

        if args.command == "markets":
            payload = {
                "markets": query.MARKETS,
                "unbuilt_features": query.UNBUILT_FEATURES,
            }
            emit_json({"ok": True, "command": "markets", "data": payload}) if as_json else emit_human(human_markets())
            return EXIT_OK

        if args.command == "watchlist":
            payload = query.list_watchlist(args.market)
            emit_json({"ok": True, "command": "watchlist", "data": payload}) if as_json else emit_human(human_watchlist(payload))
            return EXIT_OK

        if args.command == "quote":
            if args.refresh:
                refresh_quote(args.symbol)
            row = query.get_quote(args.symbol)
            emit_json({"ok": True, "command": "quote", "data": row}) if as_json else emit_human(human_quote(row))
            return EXIT_OK

        if args.command == "candles":
            if args.refresh:
                refresh_candles(args.symbol, args.interval, args.limit)
            payload = query.get_candles(args.symbol, args.interval, args.limit)
            emit_json({"ok": True, "command": "candles", "data": payload}) if as_json else emit_human(human_candles(payload))
            return EXIT_OK

        if args.command == "indicators":
            if args.refresh:
                refresh_candles(args.symbol, args.interval, args.limit)
            payload = query.get_indicators(args.symbol, args.interval, args.limit)
            emit_json({"ok": True, "command": "indicators", "data": payload}) if as_json else emit_human(human_candles(payload, payload["indicators"]))
            return EXIT_OK

        if args.command == "news":
            payload = query.get_news(args.market, args.limit)
            emit_json({"ok": True, "command": "news", "data": payload}) if as_json else emit_human(human_news(payload))
            return EXIT_OK

        if args.command == "sentiment":
            payload = query.get_sentiment(args.symbol, args.limit)
            emit_json({"ok": True, "command": "sentiment", "data": payload}) if as_json else emit_human(human_sentiment(payload))
            return EXIT_OK

        if args.command == "events":
            payload = query.get_events(args.query, args.limit)
            emit_json({"ok": True, "command": "events", "data": payload}) if as_json else emit_human(human_events(payload))
            return EXIT_OK

        if args.command == "strategies":
            payload = query.list_strategies()
            emit_json({"ok": True, "command": "strategies", "data": payload}) if as_json else emit_human(human_strategies(payload))
            return EXIT_OK

        if args.command == "signals":
            payload = query.get_signals(args.symbol, args.strategy)
            emit_json({"ok": True, "command": "signals", "data": payload}) if as_json else emit_human(human_signals(payload))
            return EXIT_OK

        if args.command == "overlays":
            payload = query.get_overlays(args.symbol, args.interval, args.limit, args.strategies)
            emit_json({"ok": True, "command": "overlays", "data": payload}) if as_json else emit_human(human_overlays(payload))
            return EXIT_OK

        if args.command == "backtest":
            payload = query.run_backtest(args.symbol, args.strategy, args.interval, args.limit)
            emit_json({"ok": True, "command": "backtest", "data": payload}) if as_json else emit_human(human_backtest(payload))
            return EXIT_OK

        if args.command == "tutorial":
            payload = query.get_strategy_tutorial(args.symbol, args.strategy, args.interval, args.limit)
            emit_json({"ok": True, "command": "tutorial", "data": payload}) if as_json else emit_human(human_tutorial(payload))
            return EXIT_OK

    except QueryError as err:
        return fail(err, as_json)
    except Exception as exc:  # pragma: no cover - 保底錯誤種類
        err = QueryError(
            "database_error",
            f"未預期的錯誤：{type(exc).__name__}: {exc}",
            {"exception": type(exc).__name__},
        )
        return fail(err, as_json)

    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
