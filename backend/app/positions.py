"""部位模擬：訊號在收盤產生、下一根 K 線開盤成交。

回測（`backtest.py`）與圖上標註（`overlays.py`）**共用這裡的成交邏輯**，
確保「目前部位」的進場價與回測的成交價一定是同一個數字。

規則（與回測一致）：
- 策略事件在第 j 根收盤產生 → 第 j+1 根開盤成交。
- 開盤價無效（NaN／<=0）或是最後一根時不成交。
- 資金模式：allin（一般策略全倉進出）／fixed_amount（定期定額）／units（網格）。
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import engine
from .strategies import Strategy

MODE_ALLIN = "allin"
MODE_FIXED = "fixed_amount"
MODE_UNITS = "units"

_MODE_BY_STRATEGY = {"dca": MODE_FIXED, "grid_trading": MODE_UNITS}


def mode_of(strategy_id: str) -> str:
    """此策略的資金模式。"""
    return _MODE_BY_STRATEGY.get(strategy_id, MODE_ALLIN)


def execution_plan(
    strategy: Strategy,
    df: pd.DataFrame,
    events: list[dict] | None = None,
) -> list[dict]:
    """把策略事件換成「實際成交」清單。

    每筆回傳：signal_ts（訊號產生的那根收盤）、ts（成交那根）、price（成交價）、
    side（buy／sell）、label（事件標籤）。
    """
    if events is None:
        events = engine.evaluate(strategy, df)["events"]
    ts = df["ts"].to_numpy(dtype=float)
    open_ = df["open"].to_numpy(dtype=float)
    n = len(df)
    index_of = {int(t): i for i, t in enumerate(ts)}
    plan: list[dict] = []
    for e in events:
        j = index_of.get(int(e["ts"]))
        if j is None or j + 1 >= n:
            continue
        px = float(open_[j + 1])
        if not np.isfinite(px) or px <= 0:
            continue
        plan.append({
            "signal_ts": int(ts[j]),
            "ts": int(ts[j + 1]),
            "price": px,
            "side": e.get("side", "buy"),
            "label": e.get("label"),
        })
    return plan


def current_position(
    strategy: Strategy,
    df: pd.DataFrame,
    plan: list[dict] | None = None,
) -> dict:
    """目前未平倉部位。

    以 execution_plan 的成交序列推導，與回測同一套規則：
    - allin：有部位時才有進場價（實際成交的開盤價）。
    - fixed_amount（定期定額）：每次投入都成交，進場價取加權平均成本；
      另外給出最近一次投入的成交價與投入次數。
    - units（網格）：未平倉的單位平均成本。
    """
    if plan is None:
        plan = execution_plan(strategy, df)
    close = df["close"].to_numpy(dtype=float)
    last_price = float(close[-1]) if len(close) else None
    mode = mode_of(strategy.id)

    if mode == MODE_ALLIN:
        holding = False
        entry = None
        for ex in plan:
            if ex["side"] == "buy" and not holding:
                holding = True
                entry = ex
            elif ex["side"] == "sell" and holding:
                holding = False
                entry = None
        if not holding or entry is None:
            return {"open": False, "mode": mode}
        entry_price = float(entry["price"])
        return {
            "open": True,
            "mode": mode,
            "entry_price": entry_price,
            "entry_ts": int(entry["ts"]),
            "entry_signal_ts": int(entry["signal_ts"]),
            "entry_label": entry.get("label"),
            "last_price": last_price,
            "unrealized_pct": (last_price / entry_price - 1.0) if last_price else None,
        }

    if mode == MODE_FIXED:
        buys = [ex for ex in plan if ex["side"] == "buy"]
        if not buys:
            return {"open": False, "mode": mode}
        amount = float(strategy.params.get("amount", 10000))
        invested = len(buys) * amount
        shares = sum(amount / float(ex["price"]) for ex in buys)
        avg_cost = invested / shares if shares else None
        last_buy = buys[-1]
        return {
            "open": True,
            "mode": mode,
            # 進場價＝加權平均成本（部位的成本基礎）；最近一次成交價另外提供。
            "entry_price": avg_cost,
            "entry_basis": "加權平均成本（多次投入）",
            "entry_ts": int(buys[0]["ts"]),
            "entry_signal_ts": int(buys[0]["signal_ts"]),
            "entry_label": last_buy.get("label"),
            "avg_cost": avg_cost,
            "last_investment_price": float(last_buy["price"]),
            "last_investment_ts": int(last_buy["ts"]),
            "installments": len(buys),
            "invested": invested,
            "shares": shares,
            "last_price": last_price,
            "unrealized_pct": (
                (last_price * shares - invested) / invested if last_price and invested else None
            ),
        }

    units: list[dict] = []
    for ex in plan:
        if ex["side"] == "buy":
            units.append(ex)
        elif units:
            units.pop(0)
    if not units:
        return {"open": False, "mode": mode}
    avg = sum(float(u["price"]) for u in units) / len(units)
    return {
        "open": True,
        "mode": mode,
        "entry_price": avg,
        "entry_basis": "未平倉單位的平均成本",
        "entry_ts": int(units[0]["ts"]),
        "entry_signal_ts": int(units[0]["signal_ts"]),
        "units": len(units),
        "last_price": last_price,
        "unrealized_pct": (last_price / avg - 1.0) if last_price else None,
    }


def atr_at(df: pd.DataFrame, index: int, window: int = 14) -> float | None:
    """第 index 根 K 線當下的 ATR（用當時已知的波動度設定停損停利）。"""
    from . import tech

    try:
        series = tech.atr(df, window)
    except Exception:
        return None
    if index < 0 or index >= len(series):
        return None
    value = series.iloc[index]
    try:
        if value is None or not np.isfinite(float(value)):
            return None
    except (TypeError, ValueError):
        return None
    return float(value)
