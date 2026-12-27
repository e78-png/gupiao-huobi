"""策略教學步驟組裝。

分成兩層：
1. 靜態步驟（這是什麼／核心原理／優點／缺點／適用情況）——文字來自
   strategies.py 的規則與 knowledge.py 的教學知識庫。
2. 動態步驟（在目前這張圖上怎麼看訊號）——**所有數值都由實際 K 線算出**
   （engine.evaluate 的訊號、overlays.build 的部位與標記），
   這裡只負責把這些數字組成一句人話。

任何數字都不得寫死在本檔案。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

STATE_LABEL = {
    "signal": "持倉訊號",
    "flat": "無訊號",
    "insufficient_data": "資料不足",
    "not_available": "尚未建置",
}

MARKET_LABEL = {
    "twse": "台股（上市・上櫃・ETF）",
    "us": "美股",
    "crypto": "加密貨幣",
}

DIFFICULTY_ORDER = ["入門", "中階", "高階"]
RISK_ORDER = ["低", "中", "高"]


def _fmt_ts(ts) -> str | None:
    """毫秒時間戳 → 台北時間字串；沒有值回 None（介面顯示「尚未提供」）。"""
    if ts is None:
        return None
    try:
        value = int(ts)
    except (TypeError, ValueError):
        return None
    if value <= 0:
        return None
    tz = timezone(timedelta(hours=8))
    try:
        return datetime.fromtimestamp(value / 1000, tz).strftime("%Y-%m-%d %H:%M")
    except (TypeError, ValueError, OSError):
        return None


def _num(value, digits: int = 2) -> str | None:
    if value is None:
        return None
    try:
        return f"{float(value):,.{digits}f}"
    except (TypeError, ValueError):
        return None


def _bullets(items) -> list[dict]:
    return [
        {"label": label, "text": text}
        for label, text in items
        if text
    ]


def build_steps(
    *,
    strategy,
    knowledge: dict,
    signal: dict,
    position: dict | None,
    markers: list[dict],
    events: list[dict],
    symbol: str,
    market: str,
    interval: str,
) -> list[dict]:
    """組出教學步驟。position／markers／events 都來自實際疊加資料。"""
    steps: list[dict] = []

    steps.append({
        "key": "what",
        "title": "這是什麼策略",
        "body": knowledge.get("plain") or strategy.principle,
        "bullets": [],
        "focus": None,
        "source": "靜態教學內容（knowledge.py）",
    })

    steps.append({
        "key": "principle",
        "title": "核心原理與規則",
        "body": strategy.principle,
        "bullets": _bullets([
            ("進場規則", strategy.entry_rule),
            ("出場規則", strategy.exit_rule),
            ("參數", "、".join(f"{k}={v}" for k, v in strategy.params.items()) or None),
        ]),
        "focus": None,
        "source": "靜態教學內容（strategies.py）",
    })

    steps.append({
        "key": "pros",
        "title": "優點",
        "body": None,
        "bullets": _bullets([(f"優點 {i}", text) for i, text in enumerate(knowledge.get("pros") or [], 1)]),
        "focus": None,
        "source": "靜態教學內容（knowledge.py）",
    })

    steps.append({
        "key": "cons",
        "title": "缺點與常見誤用",
        "body": None,
        "bullets": _bullets(
            [(f"缺點 {i}", text) for i, text in enumerate(knowledge.get("cons") or [], 1)]
            + [("常見誤用", knowledge.get("common_mistake"))]
        ),
        "focus": None,
        "source": "靜態教學內容（knowledge.py）",
    })

    steps.append({
        "key": "fit",
        "title": "適用與不適用的情況",
        "body": None,
        "bullets": _bullets([
            ("適用市場", "、".join(MARKET_LABEL.get(m, m) for m in strategy.markets) or None),
            ("風險", "".join(strategy.risks) or None),
            ("不適用", "".join(strategy.not_applicable) or None),
        ]),
        "focus": None,
        "source": "靜態教學內容（strategies.py）",
    })

    steps.append({
        "key": "chart",
        "title": f"在 {symbol} 這張圖上怎麼看它的訊號",
        "body": _chart_body(
            strategy=strategy,
            knowledge=knowledge,
            signal=signal,
            position=position,
            markers=markers,
            events=events,
            symbol=symbol,
            market=market,
            interval=interval,
        ),
        "bullets": [],
        "focus": {
            "strategy_id": strategy.id,
            "annotation_id": (
                f"position:{strategy.id}:entry" if position and position.get("entry_price") is not None else None
            ),
        },
        "source": "由實際 K 線計算（engine.evaluate ＋ overlays.build）",
    })

    return steps


def _chart_body(
    *,
    strategy,
    knowledge: dict,
    signal: dict,
    position: dict | None,
    markers: list[dict],
    events: list[dict],
    symbol: str,
    market: str,
    interval: str,
) -> str:
    """把目前這個標的上的實際判定與圖上標註寫成一段文字。"""
    market_label = MARKET_LABEL.get(market, market)
    status = signal.get("status") or "flat"
    state_label = STATE_LABEL.get(status, status)
    reason = signal.get("reason") or ""
    data_to = _fmt_ts(signal.get("data_ts"))

    lines: list[str] = []
    head = f"{symbol}（{market_label}·{interval}）目前的判定：{state_label}。"
    if reason:
        head += reason if reason.endswith("。") else reason + "。"
    lines.append(head)

    if data_to:
        lines.append(f"資料涵蓋到 {data_to}（K 線收盤）。")

    buys = [m for m in markers if _is_buy(m)]
    sells = [m for m in markers if _is_sell(m)]
    if markers or events:
        lines.append(
            f"圖上這個策略目前有 {len(buys)} 個買進標記、{len(sells)} 個賣出標記、"
            f"{len(events)} 個事件標記（圓點）。"
        )

    if position and position.get("entry_price") is not None:
        entry = _num(position.get("entry_price"))
        entry_ts = _fmt_ts(position.get("entry_ts"))
        stop = _num(position.get("stop_loss"))
        take = _num(position.get("take_profit"))
        last = _num(position.get("last_price"))
        unreal = position.get("unrealized_pct")
        unreal_text = None
        if unreal is not None:
            try:
                unreal_text = f"{float(unreal) * 100:.2f}%"
            except (TypeError, ValueError):
                unreal_text = None
        basis = position.get("entry_basis")
        parts = [f"模擬進場價 {entry}"]
        if basis:
            parts.append(f"（{basis}）")
        if entry_ts:
            parts.append(f"，進場時間 {entry_ts}")
        text = "".join(parts)
        if stop:
            text += f"；停損 {stop}"
        if take:
            text += f"；停利 {take}"
        if last:
            text += f"；最新價 {last}"
        if unreal_text:
            text += f"；未平倉浮動損益 {unreal_text}"
        lines.append(text + "。")
    else:
        lines.append("目前沒有模擬部位：這個策略在這段資料期間尚未進場。")

    hint = knowledge.get("chart_hint")
    if hint:
        lines.append("看圖方式：" + hint)

    return "\n".join(lines)


def _is_buy(marker: dict) -> bool:
    side = str(marker.get("side") or "").lower()
    return side in ("buy", "long", "多", "買") or "buy" in side or "long" in side


def _is_sell(marker: dict) -> bool:
    side = str(marker.get("side") or "").lower()
    return side in ("sell", "short", "空", "賣") or "sell" in side or "short" in side


def build_portfolio_steps(*, strategy, knowledge: dict, signal: dict) -> list[dict]:
    """組合層級策略的教學步驟：前四步靜態，最後一步用實際權重與偏離解釋。"""
    steps: list[dict] = [
        {
            "key": "what",
            "title": "這是什麼策略",
            "body": knowledge.get("plain") or strategy.principle,
            "bullets": [],
            "focus": None,
            "source": "靜態教學內容（knowledge.py）",
        },
        {
            "key": "principle",
            "title": "核心原理與規則",
            "body": strategy.principle,
            "bullets": _bullets([
                ("進場規則", strategy.entry_rule),
                ("出場規則", strategy.exit_rule),
                ("參數", "、".join(f"{k}={v}" for k, v in strategy.params.items()) or None),
            ]),
            "focus": None,
            "source": "靜態教學內容（strategies.py）",
        },
        {
            "key": "pros",
            "title": "優點",
            "body": None,
            "bullets": _bullets([(f"優點 {i}", text) for i, text in enumerate(knowledge.get("pros") or [], 1)]),
            "focus": None,
            "source": "靜態教學內容（knowledge.py）",
        },
        {
            "key": "cons",
            "title": "缺點與常見誤用",
            "body": None,
            "bullets": _bullets(
                [(f"缺點 {i}", text) for i, text in enumerate(knowledge.get("cons") or [], 1)]
                + [("常見誤用", knowledge.get("common_mistake"))]
            ),
            "focus": None,
            "source": "靜態教學內容（knowledge.py）",
        },
    ]

    markets = signal.get("markets") or []
    values = signal.get("values") or {}
    lines = [str(signal.get("reason") or "")]
    for row in markets:
        lines.append(
            f"{row.get('label')}：目標 {_pct(row.get('target_weight'))}、"
            f"目前 {_pct(row.get('current_weight'))}、"
            f"偏離 {_pp(row.get('drift'))}"
            f"（{'超過門檻' if row.get('breach') else '在門檻內'}）"
        )
    window_bars = values.get("window_bars")
    if window_bars:
        span_from = _fmt_ts(values.get("window_from"))
        span_to = _fmt_ts(values.get("window_to"))
        span = f"（{span_from} 至 {span_to}）" if span_from and span_to else ""
        lines.append(
            f"以下權重用最近 {window_bars} 個共同交易日計算{span}，與配置面板同一個視窗。"
        )
    if values.get("portfolio_return") is not None:
        lines.append(
            f"期間模擬報酬 {_pct(values.get('portfolio_return'), signed=True)}、"
            f"最大回撤 {_pct(values.get('max_drawdown'))}、"
            f"再平衡 {values.get('rebalance_count')} 次。"
        )
    steps.append({
        "key": "weights",
        "title": "在組合視圖上怎麼看它的訊號",
        "body": "\n".join(line for line in lines if line),
        "bullets": [],
        "focus": {"strategy_id": strategy.id, "annotation_id": None},
        "source": "由實際日線計算（portfolio.build）",
    })
    return steps


def _pp(value) -> str:
    """權重偏離用「個百分點」，不是百分比。"""
    if value is None:
        return "尚未提供"
    try:
        number = float(value) * 100.0
    except (TypeError, ValueError):
        return "尚未提供"
    return f"{number:+.2f} 個百分點"


def _pct(value, signed: bool = False) -> str:
    if value is None:
        return "尚未提供"
    try:
        number = float(value) * 100.0
    except (TypeError, ValueError):
        return "尚未提供"
    return f"{number:+.2f}%" if signed else f"{number:.2f}%"

