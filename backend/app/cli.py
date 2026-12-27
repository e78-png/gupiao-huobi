"""股鰾貨幣 CLI：給人看的精簡文字，給機器看的 JSON。

用法（在本機專案的 backend 目錄下）：
    python -m app.cli health
    python -m app.cli markets
    python -m app.cli watchlist --market twse
    python -m app.cli search 2330
    python -m app.cli search 半導體 --category stock
    python -m app.cli search 債券 --exchange tpex --category etf
    python -m app.cli quote 2330
    python -m app.cli quote 6488
    python -m app.cli quote AAPL
    python -m app.cli candles BTCUSDT --interval 1h --limit 30
    python -m app.cli indicators 2330 --interval 1d
    python -m app.cli news --market tw
    python -m app.cli sentiment AAPL
    python -m app.cli events --query economy
    python -m app.cli strategies
    python -m app.cli tutorial 2330 --strategy rsi_reversion
    python -m app.cli gold
    python -m app.cli macro
    python -m app.cli analysis 2330
    python -m app.cli param-test 2330 --strategy sma_cross --param fast --values 5,10,20
    python -m app.cli world
    python -m app.cli settings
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


MARKET_LABEL = {"twse": "台股（上市・上櫃・ETF）", "us": "美股", "crypto": "加密貨幣"}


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


def _date_to_ms(value: str, end_of_day: bool = False) -> int | None:
    """YYYY-MM-DD → Unix 毫秒（台北時間）。"""
    raw = (value or "").strip()
    if not raw:
        return None
    from datetime import datetime as _dt, timezone as _tz, timedelta as _td

    try:
        day = _dt.strptime(raw, "%Y-%m-%d").date()
    except ValueError:
        raise QueryError(
            "invalid_argument",
            f"日期格式錯誤：{value}（需 YYYY-MM-DD）",
            {"value": value},
        ) from None
    tz = _tz(_td(hours=8))
    if end_of_day:
        return int(_dt(day.year, day.month, day.day, 23, 59, 59, tzinfo=tz).timestamp() * 1000)
    return int(_dt(day.year, day.month, day.day, tzinfo=tz).timestamp() * 1000)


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
    from .providers import asset_catalog, binance, gold as gold_provider, twse, us

    market = query.market_of(symbol)
    key = query.canonical_symbol(symbol)
    meta = query.symbol_meta(key, market) or {}

    if market == "us":
        # 美股為非即時資料（yfinance 每日收盤）；--refresh 是重抓，不是即時價
        try:
            bars, source = asyncio.run(
                us.fetch_daily(asset_catalog.yahoo_ticker_for_us(key), 6)
            )
        except Exception as exc:
            raise QueryError(
                "data_not_available",
                f"美股資料抓取失敗（{key}）：{exc}",
                {"symbol": key, "market": "us"},
            ) from exc
        db.upsert_candles(key, "1d", bars)
        row = us.quote_from_bars(key, meta.get("name") or key, bars, source)
        db.upsert_quotes([row])
        return row

    client = _client()

    async def run():
        try:
            if market == "twse":
                tw_meta = query.tw_meta(key) or {}
                row = await twse.fetch_quote_with_fallback(
                    client,
                    key,
                    tw_meta.get("market", "tse"),
                    tw_meta.get("name"),
                    months=1,
                )
                return [row] if row else []
            if market == "gold":
                if not meta:
                    raise QueryError(
                        "data_not_available",
                        f"黃金目錄沒有這個標的：{key}",
                        {"symbol": key, "market": "gold"},
                    )
                name = meta.get("name") or key
                kind = gold_provider.item_kind(meta)
                if kind == "proxy":
                    row = await gold_provider.fetch_proxy_quote(client, key, name)
                    return [row]
                bars, source = await gold_provider.fetch_yahoo_daily(
                    gold_provider.yahoo_symbol(meta), 6
                )
                db.upsert_candles(key, "1d", bars)
                row = gold_provider.quote_from_asset_bars(
                    key, name, bars, source, kind
                )
                return [row]
            rows = await binance.fetch_24hr(client, [key])
            name = meta.get("name") or key
            for row in rows:
                if not row.get("name") or row.get("name") == key:
                    row["name"] = name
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
    from .providers import asset_catalog, binance, gold as gold_provider, twse, us

    market = query.market_of(symbol)
    key = query.canonical_symbol(symbol)
    meta = query.symbol_meta(key, market) or {}

    if market == "us":
        try:
            bars, _source = asyncio.run(
                us.fetch_daily(asset_catalog.yahoo_ticker_for_us(key), 6)
            )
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
                tw_meta = query.tw_meta(key) or {}
                bars, _source = await twse.fetch_daily_for_meta(
                    client,
                    key,
                    tw_meta.get("market", "tse"),
                    months=5,
                )
                return bars
            if market == "gold":
                if not meta:
                    raise QueryError(
                        "data_not_available",
                        f"黃金目錄沒有這個標的：{key}",
                        {"symbol": key, "market": "gold"},
                    )
                kind = gold_provider.item_kind(meta)
                if kind == "proxy":
                    bars, _source = await gold_provider.fetch_proxy_daily(
                        client, key, max(limit, 400)
                    )
                    return bars
                bars, _source = await gold_provider.fetch_yahoo_daily(
                    gold_provider.yahoo_symbol(meta), 6
                )
                return bars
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


def human_search(payload: dict) -> str:
    filters = payload.get("filters") or {}
    market_key = filters.get("market") or "twse"
    market_label = {
        "twse": "台股",
        "us": "美股",
        "crypto": "加密貨幣",
        "gold": "黃金",
        "all": "全部市場",
    }.get(market_key, market_key)
    parts = [f"關鍵字={payload.get('query') or '—'}"]
    if market_key != "twse":
        parts.append(f"市場={market_label}")
    if filters.get("exchange"):
        parts.append("交易所=" + {"twse": "上市", "tpex": "上櫃"}.get(filters["exchange"], filters["exchange"]))
    if filters.get("category"):
        parts.append("分類=" + {"stock": "股票", "etf": "ETF"}.get(filters["category"], filters["category"]))
    if filters.get("industry"):
        parts.append(f"產業={filters['industry']}")
    lines = [
        f"股鰾貨幣 · {market_label}標的搜尋",
        "  " + "　".join(parts),
        f"  符合 {payload.get('count')} / 目錄 {payload.get('total')} 檔",
    ]
    for item in payload.get("items") or []:
        meta = "・".join(
            value
            for value in (
                item.get("market_label") if market_key != "twse" else None,
                item.get("exchange_label"),
                item.get("category_label"),
                item.get("industry") or item.get("etf_type"),
            )
            if value
        )
        lines.append(f"  {item.get('symbol'):<8}{item.get('name') or ''}　{meta}")
    if not payload.get("items"):
        lines.append("  （沒有符合條件的標的，可放寬篩選條件）")
    lines.append(f"  {payload.get('disclaimer')}")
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
        rsi_map = indicators.get("rsi", {})
        for rsi_key, rsi_values in rsi_map.items():
            if rsi_values:
                text += f"  {rsi_key.upper()}={fnum(rsi_values[-1], 2)}"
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


def human_gold(payload: dict) -> str:
    lines = [f"股鰾貨幣 · {payload['label']}"]
    for quote in payload.get("quotes", []):
        lines.append(
            f"  {quote.get('symbol'):<10} {quote.get('name') or ''}"
        )
        lines.append(
            f"      最新 {fnum(quote.get('price'))}　漲跌 {signed(quote.get('change'))} ({signed(quote.get('change_pct'), 2)}%)"
        )
        lines.append(
            f"      來源 {quote.get('source') or '—'}　資料時間 {quote.get('as_of') or when(quote.get('ts'))}"
        )
    for source in payload.get("sources", []):
        delay = source.get("delay_minutes")
        delay_text = "尚未提供" if delay is None else f"{fnum(delay, 1)} 分鐘"
        flag = "延遲" if source.get("delayed") else "即時"
        lines.append(
            f"  {source.get('symbol'):<10} {flag}　落後 {delay_text}　{source.get('source') or '—'}"
        )
        if source.get("note"):
            lines.append(f"      {source['note']}")
    lines.append(f"  {payload.get('note', '')}")
    return "\n".join(lines)


def human_macro(payload: dict) -> str:
    lines = ["股鰾貨幣 · 總體經濟指標"]
    for series in payload.get("series", []):
        lines.append(f"  {series['name']}（{series['unit']}，{series['frequency']}）")
        lines.append(
            f"      最新 {fnum(series.get('latest'))}　前期 {fnum(series.get('previous'))}"
            f"　變化 {signed(series.get('change'))}"
        )
        lines.append(
            f"      資料期 {series.get('latest_period') or '尚未提供'}"
            f"　落後 {series.get('delay_days') if series.get('delay_days') is not None else '尚未提供'} 天"
            f"　來源 {series.get('source') or '—'}"
        )
        if series.get("note"):
            lines.append(f"      {series['note']}")
    for source in payload.get("sources", []):
        need = "需要金鑰" if source.get("key_required") else "免金鑰"
        label = source["label"]
        # label 本身可能已含「免金鑰」字樣，避免重複印出
        suffix = "" if need in label else f"（{need}）"
        lines.append(f"  來源 {label}{suffix} {source['url']}")
    lines.append(f"  {payload.get('note', '')}")
    return "\n".join(lines)


def human_analysis(payload: dict) -> str:
    lines = [
        f"股鰾貨幣 · 分析結論 {payload['symbol']} {payload.get('name') or ''}"
        f"（{payload['interval']}，{payload['bars_used']} 根，資料截至 {when(payload.get('data_to'))}）",
        f"  總結　{payload.get('summary') or '尚未提供'}",
    ]
    for item in payload.get("conclusions", []):
        lines.append("")
        lines.append(f"  【{item['topic']}】{item['stance']}")
        lines.append(f"      {item['text']}")
        for evidence in item.get("evidence", []):
            lines.append(f"      依據　{evidence}")
        lines.append(f"      失效　{item.get('invalidation') or '尚未提供'}")
        lines.append(f"      計算　{item.get('basis') or '尚未提供'}")
    lines.append("")
    lines.append(f"  {payload.get('disclaimer')}")
    return "\n".join(lines)


def human_param_test(payload: dict) -> str:
    lines = [
        f"股鰾貨幣 · 參數測試 {payload['symbol']} {payload['strategy']}（測 {payload['param']}，{payload['interval']}）",
    ]
    for row in payload.get("rows", []):
        params = "、".join(f"{k}={v}" for k, v in (row.get("params") or {}).items())
        if row.get("status") not in ("ok", "signal", "flat"):
            lines.append(f"  {params:<28} 狀態 {row.get('status')}：{row.get('reason')}")
            continue
        win = row.get("win_rate")
        win_text = "—" if win is None else f"{fnum(win * 100, 1)}%"
        lines.append(
            f"  {params:<28} 總報酬 {signed(pct(row.get('total_return')), 2)}%"
            f"　夏普 {fnum(row.get('sharpe'), 2)}"
            f"　回撤 {signed(pct(row.get('max_drawdown')), 2)}%"
            f"　勝率 {win_text}"
            f"　交易 {row.get('trade_count')} 筆"
        )
    lines.append(f"  計算於 {when(payload.get('computed_at'))}")
    lines.append(f"  {payload.get('disclaimer')}")
    return "\n".join(lines)


def human_world(payload: dict) -> str:
    lines = [
        f"股鰾貨幣 · 世界局勢摘要（query={payload['query']}，{payload['count']} 則／{payload['countries']} 國，"
        f"更新於 {when(payload.get('updated_at'))}）"
    ]
    lines.append("  國家分布")
    for item in payload.get("top_countries", [])[:8]:
        lines.append(
            f"    {item['country_name']:<10} {item['count']:>3} 筆　占比 {fnum(item['share'], 1)}%"
        )
    keywords = payload.get("keywords", [])[:10]
    if keywords:
        lines.append("  關鍵詞　" + "、".join(f"{k['word']}({k['count']})" for k in keywords))
    lines.append("  最新標題")
    for item in payload.get("headlines", [])[:8]:
        lines.append(f"    {when(item['published_at'])}  {item['country_name']}  {item['title']}")
    lines.append(f"  {payload.get('note', '')}")
    return "\n".join(lines)


def human_settings(payload: dict) -> str:
    import json as _json

    settings = payload.get("settings", {})
    lines = [
        "股鰾貨幣 · 使用者自訂設定",
        f"  更新於 {when(payload.get('updated_at'))}",
    ]
    if not settings:
        lines.append("  （尚未儲存任何設定；前端會使用自己的預設值）")
        return "\n".join(lines)
    lines.append(_json.dumps(settings, ensure_ascii=False, indent=2))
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


def human_portfolio(payload: dict) -> str:
    """跨市場配置：目標／目前權重、偏離與再平衡判定。"""
    lines = [f"跨市場配置　策略 {payload.get('strategy')}（{payload.get('name')}）"]
    values = payload.get("values") or {}
    lines.append(
        f"  判定　{payload.get('status')}　門檻 {fnum((values.get('drift_threshold') or 0) * 100, 1)} 個百分點"
    )
    lines.append(f"  理由　{payload.get('reason') or '尚未提供'}")
    for row in payload.get("markets") or []:
        lines.append(
            f"  {row.get('label')}：目標 {fnum((row.get('target_weight') or 0) * 100, 2)}%"
            f"　目前 {fnum((row.get('current_weight') or 0) * 100, 2)}%"
            f"　偏離 {signed((row.get('drift') or 0) * 100, 2)} pp"
            f"　{'超過門檻' if row.get('breach') else '門檻內'}"
            f"（{row.get('symbol_count')} 檔）"
        )
    if values.get("portfolio_return") is not None:
        lines.append(
            f"  模擬　報酬 {signed(values['portfolio_return'] * 100, 2)}%"
            f"　最大回撤 {fnum((values.get('max_drawdown') or 0) * 100, 2)}%"
            f"　再平衡 {values.get('rebalance_count')} 次"
        )
    if payload.get("data_to"):
        lines.append(f"  資料到 {when(payload.get('data_to'))}　計算 {when(payload.get('computed_at'))}")
    for warning in payload.get("warnings") or []:
        lines.append(f"  注意　{warning}")
    lines.append(f"  {payload.get('method') or ''}")
    lines.append(f"  {payload.get('disclaimer')}")
    return "\n".join(lines)


def human_fundamentals(payload: dict) -> str:
    """基本面快照與同市場橫斷面。"""
    row = payload.get("fundamentals") or {}
    lines = [
        f"基本面　{payload.get('symbol')}（{payload.get('market_label') or payload.get('market')}）",
        f"  本益比 {fnum(row.get('pe'), 2)}　殖利率 {fnum(row.get('dividend_yield'), 2)}%"
        f"　股價淨值比 {fnum(row.get('pb'), 2)}",
        f"  資料日期 {row.get('as_of') or '尚未提供'}　來源 {row.get('source') or '尚未提供'}",
    ]
    revenue = payload.get("monthly_revenue") or {}
    latest_revenue = revenue.get("latest")
    if revenue.get("available") and latest_revenue:
        lines.append(
            f"  月營收 {latest_revenue.get('period')}"
            f"　當月 {fnum(latest_revenue.get('revenue_billion'), 2)} 億"
            f"　月增 {signed(latest_revenue.get('mom_pct'), 2)}%"
            f"　年增 {signed(latest_revenue.get('yoy_pct'), 2)}%"
        )
        lines.append(
            f"    累計 {fnum(latest_revenue.get('cum_revenue_billion'), 2)} 億"
            f"　累計年增 {signed(latest_revenue.get('cum_yoy_pct'), 2)}%"
            f"　資料日期 {latest_revenue.get('as_of') or '尚未提供'}"
            f"　來源 {latest_revenue.get('source') or '尚未提供'}"
        )
    else:
        lines.append(f"  月營收 {revenue.get('note') or '尚未提供'}")
    financials = payload.get("financials") or {}
    latest_fin = financials.get("latest")
    if financials.get("available") and latest_fin:
        lines.append(
            f"  季報 {latest_fin.get('period_label') or latest_fin.get('period')}"
            f"（{latest_fin.get('statement_label') or latest_fin.get('statement_type') or '—'}）"
        )
        lines.append(
            f"    營收 {fnum(latest_fin.get('revenue_billion'), 2)} 億"
            f"　毛利率 {fnum(latest_fin.get('gross_margin_pct'), 2)}%"
            f"　營益率 {fnum(latest_fin.get('operating_margin_pct'), 2)}%"
            f"　淨利率 {fnum(latest_fin.get('net_margin_pct'), 2)}%"
        )
        lines.append(
            f"    EPS {fnum(latest_fin.get('eps'), 2)}"
            f"　ROE年化 {fnum(latest_fin.get('roe_annualized_pct'), 2)}%"
            f"　負債比 {fnum(latest_fin.get('debt_ratio_pct'), 2)}%"
            f"　每股淨值 {fnum(latest_fin.get('book_value_per_share'), 2)}"
        )
        lines.append(
            f"    資料日期 {latest_fin.get('as_of') or '尚未提供'}"
            f"　來源 {latest_fin.get('source') or '尚未提供'}"
        )
        for note in financials.get("notes") or []:
            lines.append(f"    注意　{note}")
        if financials.get("formula"):
            lines.append(f"    公式　{financials.get('formula')}")
    else:
        lines.append(f"  季報 {financials.get('note') or '尚未提供'}")
    table = payload.get("peer_table") or {}
    lines.append(
        f"  同市場中位數：本益比 {fnum(table.get('median_pe'), 2)}"
        f"（有效 {table.get('pe_sample')} 檔）"
        f"　殖利率 {fnum(table.get('median_dividend_yield'), 2)}%"
    )
    for item in table.get("items") or []:
        # 殖利率與「比中位數」都可能缺值，先各自組成字串再拼，避免用 + 串接 f-string 造成語法錯誤。
        yld = (
            f"{fnum(item.get('dividend_yield'), 2)}%"
            if item.get("dividend_yield") is not None
            else "—"
        )
        vs = (
            f"　比中位數 {signed(item.get('pe_vs_median_pct'), 1)}%"
            if item.get("pe_vs_median_pct") is not None
            else ""
        )
        lines.append(
            f"    {item.get('symbol'):<8}{item.get('name') or ''}"
            f"　PE {fnum(item.get('pe'), 2)}　殖利率 {yld}{vs}"
        )
    lines.append(f"  {payload.get('disclaimer')}")
    return "\n".join(lines)


# ---------- 主流程 ----------

def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="guba",
        description="股鰾貨幣行情 CLI：台股（上市・上櫃・ETF）／美股／加密報價、搜尋、K 線、技術指標、自選清單、健康狀態",
    )
    p.add_argument("--json", action="store_true", help="輸出機器可讀 JSON")
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("health", help="檢查資料庫與後端服務狀態")
    sub.add_parser("markets", help="列出支援的市場與尚未建置的資料功能")

    w = sub.add_parser("watchlist", help="自選清單與最新報價")
    w.add_argument("--market", choices=["twse", "us", "crypto"], help="只顯示某個市場")

    fs = sub.add_parser("search", help="搜尋市場目錄（台股／美股／加密貨幣／黃金）")
    fs.add_argument("query", nargs="?", default="", help="關鍵字，例如 2330、半導體、AAPL、BTC")
    fs.add_argument(
        "--market",
        default="twse",
        choices=["twse", "us", "crypto", "gold", "all"],
        help="twse=台股、us=美股、crypto=加密貨幣、gold=黃金、all=全部",
    )
    fs.add_argument("--exchange", default="", choices=["", "twse", "tpex"], help="twse=上市、tpex=上櫃（僅台股）")
    fs.add_argument("--category", default="", choices=["", "stock", "etf"], help="stock=股票、etf=ETF")
    fs.add_argument("--industry", default="", help="產業代碼或名稱，例如 24 或 半導體")
    fs.add_argument("--limit", type=int, default=30)

    q = sub.add_parser("quote", help="查詢最新報價（台股支援搜尋命中的上市／上櫃／ETF）")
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
    bt.add_argument("--params", default="", help="覆寫策略參數的 JSON 物件，例如 {\"fast\": 10}")
    bt.add_argument("--from", dest="from_date", default="", help="回測起始日 YYYY-MM-DD")
    bt.add_argument("--to", dest="to_date", default="", help="回測結束日 YYYY-MM-DD")

    sub.add_parser("gold", help="黃金：PAXG／XAUT 現貨代理＋期貨＋黃金 ETF")

    sub.add_parser("macro", help="總體經濟指標（美國失業率、非農就業人數）")

    an = sub.add_parser("analysis", help="分析結論（趨勢／動能／波動／支撐壓力／量價）")
    an.add_argument("symbol")
    an.add_argument("--interval", default="1d")
    an.add_argument("--limit", type=int, default=300)

    pt = sub.add_parser("param-test", help="參數測試：同一策略不同參數並排比較")
    pt.add_argument("symbol")
    pt.add_argument("--strategy", required=True, help="策略 id（見 strategies）")
    pt.add_argument("--param", required=True, help="要測的參數名（見 strategies 的 params）")
    pt.add_argument("--values", required=True, help="逗號分隔的測試值，例如 5,10,20,30")
    pt.add_argument("--base-params", default="", help="其他參數的固定值，JSON 物件")
    pt.add_argument("--interval", default="1d")
    pt.add_argument("--limit", type=int, default=400)

    pf = sub.add_parser("portfolio", help="跨市場配置：目標／目前權重與再平衡判定")
    pf.add_argument("--strategy", default="rebalance_allocation", help="組合層級策略 id")
    pf.add_argument("--lookback", type=int, default=180, help="回看幾個交易日")

    fu = sub.add_parser(
        "fundamentals",
        help="基本面：本益比／殖利率／股價淨值比、台股月營收與季報關鍵指標",
    )
    fu.add_argument("symbol")

    wd = sub.add_parser("world", help="世界局勢摘要（GDELT 事件彙整）")
    wd.add_argument("--query", default="economy")
    wd.add_argument("--limit", type=int, default=100)

    sub.add_parser("settings", help="顯示自訂設定（本機儲存）")

    se = sub.add_parser("settings-export", help="匯出自訂設定成 JSON 檔")
    se.add_argument("file", help="輸出檔案路徑")

    si = sub.add_parser("settings-import", help="匯入自訂設定 JSON 檔")
    si.add_argument("file", help="輸入檔案路徑")

    tu = sub.add_parser("tutorial", help="策略教學（說明、優缺點、這張圖上怎麼看訊號）")
    tu.add_argument("symbol")
    tu.add_argument("--strategy", required=True, help="策略 id（見 strategies）")
    tu.add_argument("--interval", default="1d")
    tu.add_argument("--limit", type=int, default=400)
    return p


def main(argv: list[str] | None = None) -> int:
    # Windows 管線／舊主控台預設可能是 cp950，中文與「・」會讓輸出直接爆掉。
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure and (getattr(stream, "encoding", "") or "").lower() not in ("utf-8", "utf8"):
            try:
                reconfigure(encoding="utf-8")
            except Exception:
                pass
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

        if args.command == "search":
            payload = query.search_symbols(
                args.query,
                exchange=args.exchange,
                category=args.category,
                industry=args.industry,
                limit=args.limit,
                market=args.market,
            )
            emit_json({"ok": True, "command": "search", "data": payload}) if as_json else emit_human(human_search(payload))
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
            overrides = json.loads(args.params) if args.params.strip() else {}
            from_ts = _date_to_ms(args.from_date)
            to_ts = _date_to_ms(args.to_date, end_of_day=True)
            payload = query.run_backtest(
                args.symbol, args.strategy, args.interval, args.limit, overrides, from_ts, to_ts
            )
            emit_json({"ok": True, "command": "backtest", "data": payload}) if as_json else emit_human(human_backtest(payload))
            return EXIT_OK

        if args.command == "gold":
            payload = query.get_gold()
            emit_json({"ok": True, "command": "gold", "data": payload}) if as_json else emit_human(human_gold(payload))
            return EXIT_OK

        if args.command == "macro":
            payload = query.get_macro()
            emit_json({"ok": True, "command": "macro", "data": payload}) if as_json else emit_human(human_macro(payload))
            return EXIT_OK

        if args.command == "analysis":
            payload = query.get_analysis(args.symbol, args.interval, args.limit)
            emit_json({"ok": True, "command": "analysis", "data": payload}) if as_json else emit_human(human_analysis(payload))
            return EXIT_OK

        if args.command == "param-test":
            values = [item.strip() for item in args.values.split(",") if item.strip()]
            base = json.loads(args.base_params) if args.base_params.strip() else {}
            payload = query.run_param_test(
                args.symbol, args.strategy, args.param, values, args.interval, args.limit, base
            )
            emit_json({"ok": True, "command": "param-test", "data": payload}) if as_json else emit_human(human_param_test(payload))
            return EXIT_OK

        if args.command == "world":
            payload = query.get_world_summary(args.query, args.limit)
            emit_json({"ok": True, "command": "world", "data": payload}) if as_json else emit_human(human_world(payload))
            return EXIT_OK

        if args.command == "portfolio":
            payload = query.get_portfolio(args.strategy, args.lookback)
            emit_json({"ok": True, "command": "portfolio", "data": payload}) if as_json else emit_human(human_portfolio(payload))
            return EXIT_OK

        if args.command == "fundamentals":
            payload = query.get_fundamentals(args.symbol)
            emit_json({"ok": True, "command": "fundamentals", "data": payload}) if as_json else emit_human(human_fundamentals(payload))
            return EXIT_OK

        if args.command == "settings":
            payload = query.get_settings()
            emit_json({"ok": True, "command": "settings", "data": payload}) if as_json else emit_human(human_settings(payload))
            return EXIT_OK

        if args.command == "settings-export":
            from . import settings as settings_store

            text = settings_store.export_settings()
            with open(args.file, "w", encoding="utf-8") as fh:
                fh.write(text)
            emit_json({"ok": True, "command": "settings-export", "data": {"file": args.file, "bytes": len(text)}}) if as_json else emit_human(
                f"已匯出設定到 {args.file}（{len(text)} bytes）"
            )
            return EXIT_OK

        if args.command == "settings-import":
            from . import settings as settings_store

            with open(args.file, "r", encoding="utf-8") as fh:
                text = fh.read()
            payload = settings_store.import_settings(text)
            emit_json({"ok": True, "command": "settings-import", "data": payload}) if as_json else emit_human(
                f"已匯入設定（更新於 {when(payload.get('updated_at'))}）"
            )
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
