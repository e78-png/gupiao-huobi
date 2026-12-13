"""回測：由實際 K 線與策略事件算出績效統計。

規則：
- 訊號在第 i 根收盤產生，**在第 i+1 根開盤成交**（避免用到未來資料）。
- 權益曲線逐根計算（含手續費與滑價未計 → 毛額，輸出中明示）。
- 績效公式：年化夏普＝報酬均值／標準差 × √年化根數（Sharpe, W. F. (1966).
  *Journal of Finance*, 21(3), 452–466.）；最大回撤＝權益曲線自高點的最大跌幅；
  勝率＝獲利平倉筆數／平倉總筆數。
"""
from __future__ import annotations

import time

import numpy as np
import pandas as pd

from . import engine, positions
from .strategies import DISCLAIMER, Strategy

BARS_PER_YEAR = {"1d": 252, "1h": 252 * 24, "1m": 252 * 24 * 60}

NOTE = "回測以開盤價成交、未計手續費與滑價（毛額），僅供研究參考。"


def _stats(equity: np.ndarray, bars_per_year: int) -> dict:
    if len(equity) < 2:
        return {}
    rets = np.diff(equity) / equity[:-1]
    rets = rets[np.isfinite(rets)]
    total = float(equity[-1] / equity[0] - 1.0) if equity[0] else 0.0
    years = len(equity) / bars_per_year
    cagr = None
    if years > 0 and equity[0] > 0 and equity[-1] > 0:
        cagr = float((equity[-1] / equity[0]) ** (1 / years) - 1.0)
    sharpe = None
    if len(rets) > 1 and rets.std(ddof=1) > 0:
        sharpe = float(rets.mean() / rets.std(ddof=1) * np.sqrt(bars_per_year))
    peak = np.maximum.accumulate(equity)
    dd = equity / peak - 1.0
    max_dd = float(dd.min()) if len(dd) else None
    downside = rets[rets < 0]
    sortino = None
    if len(downside) > 1 and downside.std(ddof=1) > 0:
        sortino = float(rets.mean() / downside.std(ddof=1) * np.sqrt(bars_per_year))
    return {
        "total_return": total,
        "cagr": cagr,
        "sharpe": sharpe,
        "sortino": sortino,
        "max_drawdown": max_dd,
        "volatility": float(rets.std(ddof=1) * np.sqrt(bars_per_year)) if len(rets) > 1 else None,
    }


def run(strategy: Strategy, df: pd.DataFrame, interval: str = "1d") -> dict:
    computed_at = int(time.time() * 1000)
    bars_per_year = BARS_PER_YEAR.get(interval, 252)
    result = engine.evaluate(strategy, df)
    base = {
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "category": strategy.category,
        "source": strategy.source,
        "status": result["status"],
        "computed_at": computed_at,
        "bars_used": int(len(df)),
        "data_from": int(df["ts"].iloc[0]) if len(df) else None,
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "bars_per_year": bars_per_year,
        "note": NOTE,
        "disclaimer": DISCLAIMER,
    }
    if result["status"] in ("not_available", "insufficient_data"):
        base["reason"] = result["reason"]
        return base

    events = result["events"]
    ts = df["ts"].to_numpy(dtype=float)
    close = df["close"].to_numpy(dtype=float)
    open_ = df["open"].to_numpy(dtype=float)
    n = len(df)
    if n < 2:
        base["status"] = "insufficient_data"
        base["reason"] = "K 線不足，無法回測。"
        return base

    index_of = {int(t): i for i, t in enumerate(ts)}
    # 訊號在第 j 根收盤產生 → 第 j+1 根開盤成交。
    # 成交清單由 positions 產生，與圖上標註（overlays.py）共用同一套規則，
    # 確保「目前部位」的進場價與這裡的成交價是同一個數字。
    plan = positions.execution_plan(strategy, df, events)
    by_exec: dict[int, list[dict]] = {}
    for ex in plan:
        bar = index_of.get(int(ex["ts"]))
        if bar is not None:
            by_exec.setdefault(bar, []).append(ex)

    trades: list[dict] = []
    equity = np.zeros(n, dtype=float)
    mode = "fixed_amount" if strategy.id == "dca" else ("units" if strategy.id == "grid_trading" else "allin")

    if mode == "allin":
        cash, shares = 1.0, 0.0
        entry_i = None
        entry_px = None
        for i in range(n):
            for e in by_exec.get(i, []):
                px = float(e["price"])
                if not np.isfinite(px) or px <= 0:
                    continue
                if e["side"] == "buy" and shares == 0:
                    shares = cash / px
                    cash = 0.0
                    entry_i, entry_px = i, px
                elif e["side"] == "sell" and shares > 0:
                    cash = shares * px
                    shares = 0.0
                    if entry_i is not None and entry_px:
                        trades.append({
                            "entry_ts": int(ts[entry_i]), "entry_price": entry_px,
                            "exit_ts": int(ts[i]), "exit_price": px,
                            "return_pct": px / entry_px - 1.0,
                            "bars_held": i - entry_i,
                        })
                    entry_i, entry_px = None, None
            c = close[i] if np.isfinite(close[i]) else 0.0
            equity[i] = cash + shares * c
    elif mode == "fixed_amount":
        amount = float(strategy.params.get("amount", 10000))
        planned = max(len(by_exec), 1) * amount
        cash = planned
        shares = 0.0
        cost = 0.0
        count = 0
        for i in range(n):
            for e in by_exec.get(i, []):
                px = float(e["price"])
                if not np.isfinite(px) or px <= 0:
                    continue
                invest = min(amount, cash)
                cash -= invest
                cost += invest
                shares += invest / px
                count += 1
            c = close[i] if np.isfinite(close[i]) else 0.0
            equity[i] = (cash + shares * c) / planned
        base["installments"] = count
        base["invested"] = cost
        base["shares"] = shares
    else:
        realized = 0.0
        units: list[dict] = []
        denom = max(len(by_exec), 1)
        for i in range(n):
            for e in by_exec.get(i, []):
                px = float(e["price"])
                if not np.isfinite(px) or px <= 0:
                    continue
                if e["side"] == "buy":
                    units.append({"ts": int(ts[i]), "price": px})
                elif units:
                    unit = units.pop(0)
                    pnl = px / unit["price"] - 1.0
                    realized += pnl
                    trades.append({
                        "entry_ts": unit["ts"], "entry_price": unit["price"],
                        "exit_ts": int(ts[i]), "exit_price": px,
                        "return_pct": pnl, "bars_held": i - index_of.get(unit["ts"], i),
                    })
            c = close[i] if np.isfinite(close[i]) else 0.0
            unreal = sum((c / u["price"] - 1.0) for u in units) / denom
            equity[i] = 1.0 + realized + unreal
        base["open_units"] = len(units)

    stats = _stats(equity, bars_per_year)
    closed = [t for t in trades if t.get("return_pct") is not None]
    wins = sum(1 for t in closed if t["return_pct"] > 0)
    base.update(stats)
    base["trade_count"] = len(closed)
    # 沒有已平倉交易時勝率是「無法計算」，不是 0%。
    base["win_rate"] = (wins / len(closed)) if closed else None
    base["avg_trade_return"] = float(np.mean([t["return_pct"] for t in closed])) if closed else None
    base["trades"] = closed[-20:]

    # 目前部位與已平倉分開：未平倉的浮動損益不列入勝率，也不算已實現報酬。
    pos = positions.current_position(strategy, df, plan)
    base["position"] = pos
    base["has_open_position"] = bool(pos.get("open"))
    base["realized_return"] = (
        float(np.prod([1.0 + t["return_pct"] for t in closed]) - 1.0) if closed else 0.0
    )
    base["unrealized_return"] = pos.get("unrealized_pct") if pos.get("open") else None
    if pos.get("open"):
        base["note"] = (
            NOTE + " 尚有未平倉部位：總報酬含未實現損益，已平倉與未平倉已分開列出，"
            "未平倉不計入勝率。"
        )
    step = max(1, n // 120)
    base["equity_curve"] = [{"ts": int(ts[i]), "equity": float(equity[i])} for i in range(0, n, step)]
    start = pd.to_datetime(int(ts[0]), unit="ms", utc=True).tz_convert("Asia/Taipei").date()
    end = pd.to_datetime(int(ts[-1]), unit="ms", utc=True).tz_convert("Asia/Taipei").date()
    reason = f"以實際 K 線回測 {len(df)} 根（{start} ～ {end}），共 {len(closed)} 筆平倉交易。"
    if pos.get("open"):
        entry_dt = (
            pd.to_datetime(int(pos["entry_ts"]), unit="ms", utc=True)
            .tz_convert("Asia/Taipei")
            .strftime("%Y-%m-%d %H:%M")
        )
        unreal = pos.get("unrealized_pct")
        reason += (
            f" 尚有未平倉部位：{entry_dt} 進場價 {pos.get('entry_price'):.2f}"
            + (f"，浮動損益 {unreal * 100:.2f}%" if unreal is not None else "")
            + "；未平倉不計入勝率。"
        )
    base["reason"] = reason
    return base
