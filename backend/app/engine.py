"""策略引擎：由實際 K 線算出事件、目前訊號、圖表疊加標註與回測統計。

規則來自 strategies.py（靜態）；**所有數值都由 bars 實際計算**，沒有預設值。
進場／出場一律以「下一根 K 線開盤」執行，避免用到未來資料（look-ahead bias）。
"""
from __future__ import annotations

import time
from typing import Any

import numpy as np
import pandas as pd

from . import tech
from .strategies import BY_ID, DISCLAIMER, Strategy


def _now_ms() -> int:
    return int(time.time() * 1000)


def _fmt_ts(ts: int) -> str:
    return pd.to_datetime(ts, unit="ms", utc=True).tz_convert("Asia/Taipei").strftime("%Y-%m-%d %H:%M")


def _safe(value) -> float | None:
    if value is None:
        return None
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    if np.isnan(f):
        return None
    return f


# ---------- 單一策略的事件產生 ----------

def _events_sma_cross(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    fast_n, slow_n = int(p["fast"]), int(p["slow"])
    close = df["close"]
    s_fast, s_slow = tech.sma(close, fast_n), tech.sma(close, slow_n)
    events: list[dict] = []
    for i in range(1, len(df)):
        f0, f1 = _safe(s_fast.iloc[i - 1]), _safe(s_fast.iloc[i])
        s0, s1 = _safe(s_slow.iloc[i - 1]), _safe(s_slow.iloc[i])
        if None in (f0, f1, s0, s1):
            continue
        ts = int(df["ts"].iloc[i])
        price = float(close.iloc[i])
        if f0 <= s0 and f1 > s1:
            events.append({"ts": ts, "price": price, "side": "buy", "label": f"MA{fast_n}/MA{slow_n} 黃金交叉",
                           "reason": f"{_fmt_ts(ts)} MA{fast_n}({f1:.2f}) 由下往上穿越 MA{slow_n}({s1:.2f})",
                           "values": {"fast": fast_n, "slow": slow_n, "fast_value": f1, "slow_value": s1}})
        elif f0 >= s0 and f1 < s1:
            events.append({"ts": ts, "price": price, "side": "sell", "label": f"MA{fast_n}/MA{slow_n} 死亡交叉",
                           "reason": f"{_fmt_ts(ts)} MA{fast_n}({f1:.2f}) 由上往下穿越 MA{slow_n}({s1:.2f})",
                           "values": {"fast": fast_n, "slow": slow_n, "fast_value": f1, "slow_value": s1}})
    values = {"fast_value": _safe(s_fast.iloc[-1]) if len(s_fast) else None,
              "slow_value": _safe(s_slow.iloc[-1]) if len(s_slow) else None}
    return events, values, f"MA{fast_n}/{slow_n}"


def _events_donchian(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    n = int(p["window"])
    dh, dl, _ = tech.donchian(df, n)
    prev_h, prev_l = dh.shift(1), dl.shift(1)
    close = df["close"]
    events: list[dict] = []
    for i in range(len(df)):
        c = _safe(close.iloc[i])
        h, l = _safe(prev_h.iloc[i]), _safe(prev_l.iloc[i])
        if c is None or h is None or l is None:
            continue
        ts = int(df["ts"].iloc[i])
        if c > h:
            events.append({"ts": ts, "price": c, "side": "buy", "label": f"{n}日新高突破",
                           "reason": f"{_fmt_ts(ts)} 收盤 {c:.2f} 突破前 {n} 根最高價 {h:.2f}",
                           "values": {"window": n, "break_level": h}})
        elif c < l:
            events.append({"ts": ts, "price": c, "side": "sell", "label": f"{n}日新低跌破",
                           "reason": f"{_fmt_ts(ts)} 收盤 {c:.2f} 跌破前 {n} 根最低價 {l:.2f}",
                           "values": {"window": n, "break_level": l}})
    values = {"channel_high": _safe(dh.iloc[-1]), "channel_low": _safe(dl.iloc[-1])}
    return events, values, f"Donchian {n}"


def _events_bollinger(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    n, dev = int(p["window"]), float(p["dev"])
    close = df["close"]
    hb, lb, mid = tech.bollinger(close, n, dev)
    events: list[dict] = []
    for i in range(len(df)):
        c = _safe(close.iloc[i])
        l0, l1 = _safe(lb.iloc[i - 1]) if i > 0 else None, _safe(lb.iloc[i])
        m1 = _safe(mid.iloc[i])
        h1 = _safe(hb.iloc[i])
        if c is None or l1 is None or m1 is None:
            continue
        ts = int(df["ts"].iloc[i])
        if c < l1 and (l0 is None or c >= l0):
            events.append({"ts": ts, "price": c, "side": "buy", "label": "跌破布林下軌",
                           "reason": f"{_fmt_ts(ts)} 收盤 {c:.2f} 跌破下軌 {l1:.2f}（中軌 {m1:.2f}，{n} 日 {dev:g} 倍標準差）",
                           "values": {"window": n, "dev": dev, "lower": l1, "middle": m1}})
        elif c > m1:
            events.append({"ts": ts, "price": c, "side": "sell", "label": "回到布林中軌",
                           "reason": f"{_fmt_ts(ts)} 收盤 {c:.2f} 回到中軌 {m1:.2f} 上方（上軌 {h1:.2f}）",
                           "values": {"window": n, "middle": m1, "upper": h1}})
    values = {"lower": _safe(lb.iloc[-1]), "middle": _safe(mid.iloc[-1]), "upper": _safe(hb.iloc[-1])}
    return events, values, f"布林 {n}/{dev:g}"


def _events_rsi(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    n, os_, ob = int(p["window"]), float(p["oversold"]), float(p["overbought"])
    series = tech.rsi(df["close"], n)
    events: list[dict] = []
    for i in range(1, len(df)):
        r0, r1 = _safe(series.iloc[i - 1]), _safe(series.iloc[i])
        if r0 is None or r1 is None:
            continue
        ts = int(df["ts"].iloc[i])
        price = float(df["close"].iloc[i])
        if r0 >= os_ and r1 < os_:
            events.append({"ts": ts, "price": price, "side": "buy", "label": f"RSI 跌破 {os_:g}",
                           "reason": f"{_fmt_ts(ts)} RSI({n}) 由 {r0:.2f} 跌到 {r1:.2f}，低於超賣門檻 {os_:g}",
                           "values": {"window": n, "rsi": r1, "oversold": os_}})
        elif r0 <= ob and r1 > ob:
            events.append({"ts": ts, "price": price, "side": "sell", "label": f"RSI 突破 {ob:g}",
                           "reason": f"{_fmt_ts(ts)} RSI({n}) 由 {r0:.2f} 升到 {r1:.2f}，高於超買門檻 {ob:g}",
                           "values": {"window": n, "rsi": r1, "overbought": ob}})
    values = {"rsi": _safe(series.iloc[-1])}
    return events, values, f"RSI({n})"


def _events_momentum(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    lookback, skip = int(p["lookback"]), int(p["skip"])
    close = df["close"]
    mom = close.shift(skip) / close.shift(lookback) - 1.0
    events: list[dict] = []
    for i in range(1, len(df)):
        m0, m1 = _safe(mom.iloc[i - 1]), _safe(mom.iloc[i])
        if m0 is None or m1 is None:
            continue
        ts = int(df["ts"].iloc[i])
        price = float(close.iloc[i])
        if m0 <= 0 < m1:
            events.append({"ts": ts, "price": price, "side": "buy", "label": f"{lookback}-{skip} 動能轉正",
                           "reason": f"{_fmt_ts(ts)} 近 {lookback} 根（跳過最近 {skip} 根）動能由 {m0:.2%} 轉為 {m1:.2%}",
                           "values": {"lookback": lookback, "skip": skip, "momentum": m1}})
        elif m0 >= 0 > m1:
            events.append({"ts": ts, "price": price, "side": "sell", "label": f"{lookback}-{skip} 動能轉負",
                           "reason": f"{_fmt_ts(ts)} 近 {lookback} 根（跳過最近 {skip} 根）動能由 {m0:.2%} 轉為 {m1:.2%}",
                           "values": {"lookback": lookback, "skip": skip, "momentum": m1}})
    values = {"momentum": _safe(mom.iloc[-1])}
    return events, values, f"動能 {lookback}-{skip}"


def _events_volatility(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    window, target, mult = int(p["window"]), float(p["target_vol"]), float(p["extreme_mult"])
    rv = tech.realized_vol(df["close"], window)
    events: list[dict] = []
    in_pos = False
    for i in range(len(df)):
        v = _safe(rv.iloc[i])
        if v is None:
            continue
        ts = int(df["ts"].iloc[i])
        price = float(df["close"].iloc[i])
        if not in_pos and v < target * mult:
            events.append({"ts": ts, "price": price, "side": "buy", "label": "波動率正常，進場",
                           "reason": f"{_fmt_ts(ts)} {window} 日已實現波動率 {v:.1%} 低於門檻 {target*mult:.0%}",
                           "values": {"realized_vol": v, "target_vol": target}})
            in_pos = True
        elif in_pos and v > target * mult:
            events.append({"ts": ts, "price": price, "side": "sell", "label": "波動率升高，減碼",
                           "reason": f"{_fmt_ts(ts)} {window} 日已實現波動率 {v:.1%} 高於 {target*mult:.0%}（目標 {target:.0%}）",
                           "values": {"realized_vol": v, "target_vol": target}})
            in_pos = False
    last = _safe(rv.iloc[-1])
    size = (target / last) if last and last > 0 else None
    values = {"realized_vol": last, "target_vol": target, "position_size": min(size, 1.0) if size else None}
    return events, values, f"波動率目標 {target:.0%}"


def _events_dca(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    interval, amount = int(p["interval"]), float(p["amount"])
    events: list[dict] = []
    invested, shares, total_cost = 0.0, 0.0, 0.0
    for i in range(interval - 1, len(df), interval):
        price = _safe(df["close"].iloc[i])
        if price is None or price <= 0:
            continue
        ts = int(df["ts"].iloc[i])
        events.append({"ts": ts, "price": price, "side": "buy", "label": "定期定額扣款",
                       "reason": f"{_fmt_ts(ts)} 第 {len(events)+1} 次以收盤 {price:.2f} 投入 {amount:,.0f}",
                       "values": {"amount": amount, "interval": interval}})
        invested += amount
        total_cost += amount
        shares += amount / price
    last_price = _safe(df["close"].iloc[-1])
    values = {
        "installments": len(events),
        "invested": invested,
        "shares": shares,
        "avg_cost": (total_cost / shares) if shares else None,
        "market_value": (shares * last_price) if (shares and last_price) else None,
        "pnl": ((shares * last_price) - total_cost) if (shares and last_price) else None,
    }
    return events, values, f"每 {interval} 根投入 {amount:,.0f}"


def _events_grid(df: pd.DataFrame, p: dict) -> tuple[list[dict], dict, str]:
    levels_n, step_mult = int(p["levels"]), float(p["step_atr"])
    atr_series = tech.atr(df, 14)
    close = df["close"]
    events: list[dict] = []
    position = 0
    last_grid = None
    for i in range(len(df)):
        price = _safe(close.iloc[i])
        atr_v = _safe(atr_series.iloc[i])
        if price is None or not atr_v:
            continue
        step = atr_v * step_mult
        reference = price
        grid = [reference + k * step for k in range(1, levels_n + 1)]
        grid_low = [reference - k * step for k in range(1, levels_n + 1)]
        ts = int(df["ts"].iloc[i])
        # 以當根 K 線的開高低判斷觸及哪一格（近似：收盤穿越即視為觸及）
        prev_price = _safe(close.iloc[i - 1]) if i > 0 else None
        if prev_price is not None:
            hit_up = next((g for g in grid if prev_price < g <= price), None)
            hit_dn = next((g for g in grid_low if prev_price > g >= price), None)
            if hit_up is not None and position > 0:
                events.append({"ts": ts, "price": hit_up, "side": "sell", "label": "網格賣出",
                               "reason": f"{_fmt_ts(ts)} 價格觸及上一格 {hit_up:.2f}（ATR {atr_v:.2f} × {step_mult:g}）",
                               "values": {"level": hit_up, "atr": atr_v}})
                position -= 1
            elif hit_dn is not None:
                events.append({"ts": ts, "price": hit_dn, "side": "buy", "label": "網格買入",
                               "reason": f"{_fmt_ts(ts)} 價格觸及下一格 {hit_dn:.2f}（ATR {atr_v:.2f} × {step_mult:g}）",
                               "values": {"level": hit_dn, "atr": atr_v}})
                position += 1
        last_grid = {"step": step, "reference": reference, "up": grid, "down": grid_low}
    values = {
        "position": position,
        "atr": _safe(atr_series.iloc[-1]),
        "step": (last_grid or {}).get("step"),
        "grid_up": (last_grid or {}).get("up", []),
        "grid_down": (last_grid or {}).get("down", []),
    }
    return events, values, f"網格 {levels_n} 檔 × ATR{step_mult:g}"


ENGINE_BY_ID: dict[str, Callable[[pd.DataFrame, dict], tuple[list[dict], dict, str]]] = {
    "sma_cross": _events_sma_cross,
    "donchian_breakout": _events_donchian,
    "bollinger_reversion": _events_bollinger,
    "rsi_reversion": _events_rsi,
    "momentum_12_1": _events_momentum,
    "volatility_target": _events_volatility,
    "dca": _events_dca,
    "grid_trading": _events_grid,
}

MIN_BARS = {
    "sma_cross": 61,
    "donchian_breakout": 21,
    "bollinger_reversion": 21,
    "rsi_reversion": 16,
    "momentum_12_1": 66,
    "volatility_target": 21,
    "dca": 21,
    "grid_trading": 15,
}


def evaluate(strategy: Strategy, df: pd.DataFrame) -> dict:
    """算出某策略在這段 K 線上的事件、目前訊號與數值。"""
    computed_at = _now_ms()
    base = {
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "category": strategy.category,
        "source": strategy.source,
        "computed_at": computed_at,
        "bars_used": int(len(df)),
        "data_from": int(df["ts"].iloc[0]) if len(df) else None,
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        # 這筆訊號的時間（最近一次事件）與資料涵蓋到哪一根，給前端逐則顯示。
        "ts": None,
        "data_ts": int(df["ts"].iloc[-1]) if len(df) else None,
        "events": [],
        "values": {},
        "status": "flat",
        "direction": "flat",
        "reason": "",
        "disclaimer": DISCLAIMER,
    }
    if strategy.needs:
        base["status"] = "not_available"
        base["reason"] = (
            "此策略需要基本面資料（本益比、股息殖利率），本專案尚未建置該資料來源，"
            "因此不提供訊號，也不以任何假值替代。"
        )
        return base
    if strategy.scope == "portfolio":
        base["status"] = "not_available"
        base["reason"] = "此策略為組合層級（跨市場權重與再平衡），需在組合視圖計算。"
        return base
    if strategy.id not in ENGINE_BY_ID:
        base["status"] = "not_available"
        base["reason"] = "此策略尚未實作訊號引擎。"
        return base
    need = MIN_BARS.get(strategy.id, 21)
    if len(df) < need:
        base["status"] = "insufficient_data"
        base["reason"] = f"K 線不足：此策略至少需要 {need} 根，目前只有 {len(df)} 根。"
        return base

    events, values, label = ENGINE_BY_ID[strategy.id](df, strategy.params)
    base["events"] = events
    base["values"] = values
    base["engine"] = label
    if not events:
        base["status"] = "flat"
        base["reason"] = f"資料期間內未出現符合條件的訊號（{label}）。"
        return base
    last = events[-1]
    base["ts"] = int(last["ts"])
    in_pos = last["side"] == "buy"
    base["status"] = "signal" if in_pos else "flat"
    base["direction"] = "long" if in_pos else "flat"
    base["last_event"] = last
    base["reason"] = (
        f"最近訊號：{_fmt_ts(last['ts'])} {last['label']}（{last['reason']}）"
        if in_pos
        else f"目前無持倉：最近訊號 {_fmt_ts(last['ts'])} {last['label']}（{last['reason']}）"
    )
    return base
