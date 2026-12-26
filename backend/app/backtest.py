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
    # 歷史模擬 VaR／CVaR（95%）：取日報酬第 5 百分位與更差尾部的平均。
    var_95 = cvar_95 = None
    if len(rets) >= 1:
        var_95 = float(np.percentile(rets, 5))
        tail = rets[rets <= var_95]
        cvar_95 = float(tail.mean()) if len(tail) else var_95
    return {
        "total_return": total,
        "cagr": cagr,
        "sharpe": sharpe,
        "sortino": sortino,
        "max_drawdown": max_dd,
        "volatility": float(rets.std(ddof=1) * np.sqrt(bars_per_year)) if len(rets) > 1 else None,
        "var_95": var_95,
        "cvar_95": cvar_95,
    }


def _drawdown_details(equity: np.ndarray) -> dict:
    """最大回撤的起訖與最長水下期間（以 K 線根數計）。"""
    if len(equity) < 1:
        return {}
    peak = np.maximum.accumulate(equity)
    dd = equity / peak - 1.0
    trough = int(np.argmin(dd))
    max_dd = float(dd[trough])
    if max_dd >= -1e-12:
        return {
            "max_drawdown": 0.0,
            "peak_index": 0,
            "trough_index": 0,
            "recovery_index": 0,
            "max_drawdown_recovered": True,
            "max_drawdown_duration_bars": 0,
        }
    peak_value = float(peak[trough])
    peak_i = trough
    while peak_i > 0 and abs(float(equity[peak_i - 1]) - peak_value) <= 1e-12:
        peak_i -= 1
    recovery = None
    if max_dd < 0:
        for i in range(trough + 1, len(equity)):
            if float(equity[i]) >= peak_value - 1e-12:
                recovery = i
                break
    longest = 0
    start = 0
    for i in range(1, len(equity)):
        if float(equity[i]) >= float(equity[start]) - 1e-12:
            longest = max(longest, i - start)
            start = i
        else:
            longest = max(longest, i - start)
    longest = max(longest, len(equity) - 1 - start)
    return {
        "max_drawdown": max_dd,
        "peak_index": peak_i,
        "trough_index": trough,
        "recovery_index": recovery,
        "max_drawdown_recovered": recovery is not None,
        "max_drawdown_duration_bars": int(longest),
    }


def _trade_stats(closed: list[dict]) -> dict:
    """已平倉交易的品質指標：獲利因子、賠率、連勝連敗。"""
    if not closed:
        return {
            "profit_factor": None,
            "payoff_ratio": None,
            "avg_win": None,
            "avg_loss": None,
            "best_trade": None,
            "worst_trade": None,
            "max_consecutive_wins": None,
            "max_consecutive_losses": None,
        }
    returns = np.asarray([float(t["return_pct"]) for t in closed], dtype=float)
    wins = returns[returns > 0]
    losses = returns[returns < 0]
    gross_profit = float(wins.sum())
    gross_loss = float(-losses.sum())
    profit_factor = (gross_profit / gross_loss) if gross_loss > 0 else None
    payoff = (
        float(wins.mean() / abs(losses.mean()))
        if len(wins) and len(losses) and losses.mean() != 0
        else None
    )
    win_streak = loss_streak = cur_win = cur_loss = 0
    for value in returns:
        if value > 0:
            cur_win += 1
            cur_loss = 0
        elif value < 0:
            cur_loss += 1
            cur_win = 0
        else:
            cur_win = cur_loss = 0
        win_streak = max(win_streak, cur_win)
        loss_streak = max(loss_streak, cur_loss)
    return {
        "profit_factor": profit_factor,
        "payoff_ratio": payoff,
        "avg_win": float(wins.mean()) if len(wins) else None,
        "avg_loss": float(losses.mean()) if len(losses) else None,
        "best_trade": float(returns.max()),
        "worst_trade": float(returns.min()),
        "max_consecutive_wins": int(win_streak),
        "max_consecutive_losses": int(loss_streak),
    }


def _monthly_returns(ts: np.ndarray, equity: np.ndarray) -> list[dict]:
    """逐月報酬（最後 24 個月）；第一個月以起始權益 1.0 為基準。"""
    if len(ts) < 2:
        return []
    index = pd.to_datetime(ts.astype("int64"), unit="ms", utc=True).tz_convert("Asia/Taipei")
    series = pd.Series(equity, index=index).dropna()
    try:
        month_end = series.resample("ME").last().dropna()
    except ValueError:  # pandas 舊版別名
        month_end = series.resample("M").last().dropna()
    out: list[dict] = []
    prev = 1.0
    for period, value in month_end.items():
        if prev and prev > 0 and np.isfinite(value):
            out.append({"month": period.strftime("%Y-%m"), "return": float(value / prev - 1.0)})
        prev = float(value)
    return out[-24:]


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
    base.update(_trade_stats(closed))

    # QuantStats 風格報表：回撤細節、Calmar、買進持有基準與超額報酬。
    dd_info = _drawdown_details(equity)
    base["max_drawdown"] = dd_info.get("max_drawdown", stats.get("max_drawdown"))
    base["max_drawdown_recovered"] = dd_info.get("max_drawdown_recovered")
    base["max_drawdown_duration_bars"] = dd_info.get("max_drawdown_duration_bars")
    peak_i = dd_info.get("peak_index")
    trough_i = dd_info.get("trough_index")
    recovery_i = dd_info.get("recovery_index")
    base["max_drawdown_peak_ts"] = int(ts[peak_i]) if peak_i is not None else None
    base["max_drawdown_trough_ts"] = int(ts[trough_i]) if trough_i is not None else None
    base["max_drawdown_recovery_ts"] = int(ts[recovery_i]) if recovery_i is not None else None
    base["calmar"] = (
        float(base["cagr"] / abs(base["max_drawdown"]))
        if base.get("cagr") is not None and base.get("max_drawdown")
        else None
    )

    raw_close = pd.Series(close, dtype="float64")
    valid_close = raw_close.where(np.isfinite(raw_close) & (raw_close > 0)).ffill().bfill()
    if valid_close.notna().any() and float(valid_close.iloc[0]) > 0:
        bench = valid_close.to_numpy(dtype=float) / float(valid_close.iloc[0])
    else:
        bench = np.ones(n, dtype=float)
    bench_stats = _stats(bench, bars_per_year)
    bench_return = bench_stats.get("total_return")
    base["benchmark_return"] = bench_return
    base["benchmark_cagr"] = bench_stats.get("cagr")
    base["benchmark_max_drawdown"] = bench_stats.get("max_drawdown")
    base["benchmark_volatility"] = bench_stats.get("volatility")
    total_return = stats.get("total_return")
    base["excess_return"] = (
        float(total_return - bench_return)
        if total_return is not None and bench_return is not None
        else None
    )
    strat_rets = np.diff(equity) / equity[:-1]
    bench_rets = np.diff(bench) / bench[:-1]
    mask = np.isfinite(strat_rets) & np.isfinite(bench_rets)
    beta = None
    if int(mask.sum()) > 2:
        b_var = float(np.var(bench_rets[mask]))
        if b_var > 0:
            beta = float(np.cov(strat_rets[mask], bench_rets[mask], ddof=1)[0, 1] / b_var)
    base["beta"] = beta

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
    base["monthly_returns"] = _monthly_returns(ts, equity)
    step = max(1, n // 120)
    curve_idx = list(range(0, n, step))
    if curve_idx[-1] != n - 1:
        curve_idx.append(n - 1)
    peak_curve = np.maximum.accumulate(equity)
    base["equity_curve"] = [
        {
            "ts": int(ts[i]),
            "equity": float(equity[i]),
            "benchmark": float(bench[i]),
            "drawdown": float(equity[i] / peak_curve[i] - 1.0) if peak_curve[i] else 0.0,
        }
        for i in curve_idx
    ]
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
