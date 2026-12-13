"""K 線圖疊加標註：支撐壓力、趨勢線、進出場與停損停利、買賣標記。

所有數值都由實際 K 線與指標算出；每個標註都帶 reason（含數值與時間）與
method／basis（計算依據），讓前端可以解釋「為什麼這樣判斷」。
"""
from __future__ import annotations

import time

import numpy as np
import pandas as pd

from . import engine, positions, tech
from .strategies import DISCLAIMER, Strategy

ATR_STOP_MULT = 1.5
ATR_TARGET_MULT = 3.0


def _fmt_ts(ts: int) -> str:
    return pd.to_datetime(ts, unit="ms", utc=True).tz_convert("Asia/Taipei").strftime("%Y-%m-%d %H:%M")


def _ts_at(df: pd.DataFrame, series: pd.Series, mode: str) -> int | None:
    valid = series.dropna()
    if valid.empty:
        return None
    idx = valid.idxmax() if mode == "max" else valid.idxmin()
    try:
        return int(df.loc[idx, "ts"])
    except Exception:
        return None


def _levels(df: pd.DataFrame) -> list[dict]:
    levels: list[dict] = []
    close = df["close"]

    dh, dl, _ = tech.donchian(df, 20)
    high_v = engine._safe(dh.iloc[-1])
    low_v = engine._safe(dl.iloc[-1])
    if high_v is not None:
        levels.append({
            "id": "donchian_high_20", "kind": "resistance", "label": "20日壓力",
            "value": high_v, "source_ts": _ts_at(df, df["high"].rolling(20).max(), "max"),
            "reason": f"近 20 根 K 線最高價 {high_v:.2f}",
            "method": "Donchian Channel（ta.volatility.DonchianChannel，MIT）",
        })
    if low_v is not None:
        levels.append({
            "id": "donchian_low_20", "kind": "support", "label": "20日支撐",
            "value": low_v, "source_ts": _ts_at(df, df["low"].rolling(20).min(), "min"),
            "reason": f"近 20 根 K 線最低價 {low_v:.2f}",
            "method": "Donchian Channel（ta.volatility.DonchianChannel，MIT）",
        })

    hb, lb, mid = tech.bollinger(close, 20, 2.0)
    hb_v = engine._safe(hb.iloc[-1])
    lb_v = engine._safe(lb.iloc[-1])
    mid_v = engine._safe(mid.iloc[-1])
    if hb_v is not None:
        levels.append({
            "id": "bollinger_upper_20", "kind": "resistance", "label": "布林上軌",
            "value": hb_v, "source_ts": int(df["ts"].iloc[-1]),
            "reason": (f"20 日布林上軌 {hb_v:.2f}（中軌 {mid_v:.2f}）" if mid_v is not None
                       else f"20 日布林上軌 {hb_v:.2f}"),
            "method": "BollingerBands（ta.volatility，MIT）",
        })
    if lb_v is not None:
        levels.append({
            "id": "bollinger_lower_20", "kind": "support", "label": "布林下軌",
            "value": lb_v, "source_ts": int(df["ts"].iloc[-1]),
            "reason": f"20 日布林下軌 {lb_v:.2f}",
            "method": "BollingerBands（ta.volatility，MIT）",
        })

    pivots = tech.swing_pivots(df, left=2, right=2, lookback=120)
    for p in sorted(pivots, key=lambda x: x["ts"], reverse=True)[:6]:
        levels.append({
            "id": f"pivot_{p['kind']}_{p['ts']}", "kind": p["kind"],
            "label": ("轉折高" if p["kind"] == "resistance" else "轉折低"),
            "value": p["value"], "source_ts": p["ts"],
            "reason": f"{_fmt_ts(p['ts'])} {p['reason']}（左右各 2 根都沒有更高／更低）",
            "method": "n-bar 分形 pivot（本專案實作；pandas-ta 在本機無法安裝）",
        })
    return levels


def _trendlines(df: pd.DataFrame, window: int = 20, band_k: float = 1.0) -> list[dict]:
    """回歸通道：回歸線 ± band_k × 殘差標準差（標準的 regression channel 定義）。

    殘差標準差取樣本標準差（ddof=1）。R² 低代表近期走勢偏無方向性，
    此時通道只反映波動幅度，不應解讀為趨勢。
    """
    if len(df) < window:
        return []
    seg = df.tail(window).reset_index(drop=True)
    closes = seg["close"].to_numpy(dtype=float)
    reg = tech.regression(closes)
    x = np.arange(len(seg), dtype=float)
    center = reg["intercept"] + reg["slope"] * x
    resid = closes - center
    sigma = float(np.std(resid, ddof=1)) if len(resid) > 1 else 0.0
    upper = center + band_k * sigma
    lower = center - band_k * sigma
    pts_upper, pts_center, pts_lower = [], [], []
    for i in range(len(seg)):
        ts = int(seg["ts"].iloc[i])
        pts_upper.append((ts, float(upper[i])))
        pts_center.append((ts, float(center[i])))
        pts_lower.append((ts, float(lower[i])))
    return [{
        "id": f"channel_{window}",
        "label": f"{window}根回歸通道",
        "upper": float(upper[-1]), "lower": float(lower[-1]),
        "center": float(center[-1]),
        "band_k": band_k, "sigma": sigma,
        "slope_per_bar": reg["slope"], "r2": reg["r2"],
        "start_ts": int(seg["ts"].iloc[0]), "end_ts": int(seg["ts"].iloc[-1]),
        "reason": (
            f"近 {window} 根收盤最小平方法回歸，斜率 {reg['slope']:+.2f}／根，"
            f"R² {reg['r2']:.2f}；通道＝回歸線 ± {band_k:g}×殘差標準差 {sigma:.2f}"
            + ("（R² 偏低，走勢偏無方向性，通道僅反映波動幅度）" if reg["r2"] < 0.2 else "")
        ),
        "method": "最小平方法線性回歸＋殘差標準差通道（本專案實作）",
        "points": {"upper": pts_upper, "center": pts_center, "lower": pts_lower},
    }]


def _positions(strategy: Strategy, result: dict, df: pd.DataFrame) -> list[dict]:
    """目前未平倉部位。

    進場價用的是 positions.current_position()——與回測同一套成交邏輯
    （訊號收盤產生、下一根開盤成交），所以圖上標註的進場價 == 回測的實際成交價。
    """
    out: list[dict] = []
    plan = positions.execution_plan(strategy, df, result.get("events"))
    pos = positions.current_position(strategy, df, plan)
    if not pos.get("open"):
        return out
    entry_price = pos.get("entry_price")
    entry_ts = pos.get("entry_ts")
    if entry_price is None:
        return out

    # ATR 取「進場當下」的波動度（當時已知的值），不是現在的。
    atr_v = None
    try:
        index = int(df["ts"].to_numpy(dtype=float).tolist().index(float(entry_ts)))
        atr_v = positions.atr_at(df, index, 14)
    except (ValueError, TypeError):
        atr_v = None
    stop = entry_price - ATR_STOP_MULT * atr_v if atr_v else None
    target = entry_price + ATR_TARGET_MULT * atr_v if atr_v else None

    if atr_v:
        detail = (f"ATR(14) {atr_v:.2f}，停損＝進場價 − {ATR_STOP_MULT:g}×ATR={stop:.2f}，"
                  f"停利＝進場價 + {ATR_TARGET_MULT:g}×ATR={target:.2f}")
    else:
        detail = "ATR 不足，無法計算停損停利"

    basis = pos.get("entry_basis")
    if pos.get("mode") == "fixed_amount":
        head = (
            f"加權平均成本 {entry_price:.2f}（共 {pos.get('installments')} 次投入，"
            f"最近一次 {_fmt_ts(pos.get('last_investment_ts'))} 成交價 "
            f"{pos.get('last_investment_price'):.2f}）"
        )
    elif pos.get("mode") == "units":
        head = f"未平倉 {pos.get('units')} 單位，平均成本 {entry_price:.2f}"
    else:
        head = f"進場價 {entry_price:.2f}"
    fill = (
        f"訊號 {_fmt_ts(pos.get('entry_signal_ts'))} 收盤產生，"
        f"{_fmt_ts(entry_ts)} 開盤成交"
    )
    out.append({
        "strategy": strategy.id,
        "state": "in_position",
        "entry_ts": entry_ts,
        "entry_signal_ts": pos.get("entry_signal_ts"),
        "entry_price": entry_price,
        "entry_basis": basis,
        "avg_cost": pos.get("avg_cost"),
        "last_investment_price": pos.get("last_investment_price"),
        "installments": pos.get("installments"),
        "stop_loss": stop,
        "take_profit": target,
        "atr": atr_v,
        "unrealized_pct": pos.get("unrealized_pct"),
        "last_price": pos.get("last_price"),
        "reason": f"{head}（{fill}）；{detail}",
        "method": "ATR 停損／停利（本專案的風險控管附加，非原始策略規則）",
    })
    return out


def build(symbol: str, market: str, interval: str, df: pd.DataFrame,
          strategies: list[Strategy], limit_markers: int = 40) -> dict:
    """組出疊加標註。strategies 是使用者開啟的策略清單。"""
    computed_at = int(time.time() * 1000)
    if df is None or len(df) == 0:
        return {
            "symbol": symbol, "market": market, "interval": interval,
            "bars_used": 0, "levels": [], "trendlines": [], "events": [],
            "positions": [], "markers": [], "computed_at": computed_at,
            "data_from": None, "data_to": None, "disclaimer": DISCLAIMER,
        }

    levels = _levels(df)
    trendlines = _trendlines(df, 20)
    events: list[dict] = []
    positions: list[dict] = []
    markers: list[dict] = []

    for strategy in strategies:
        result = engine.evaluate(strategy, df)
        for ev in result.get("events", []):
            kind = {"sma_cross": "ma_cross", "donchian_breakout": "breakout"}.get(
                strategy.id, "strategy_signal")
            events.append({
                "id": f"{strategy.id}_{ev['ts']}",
                "type": kind,
                "strategy": strategy.id,
                "ts": ev["ts"],
                "price": ev["price"],
                "label": ev["label"],
                "reason": ev["reason"],
                "basis": ev.get("values", {}),
            })
            markers.append({
                "ts": ev["ts"], "side": ev["side"], "price": ev["price"],
                "label": f"{strategy.name_zh}：{ev['label']}",
                "reason": ev["reason"], "strategy": strategy.id,
            })
        positions.extend(_positions(strategy, result, df))

    events.sort(key=lambda e: e["ts"])
    markers.sort(key=lambda m: m["ts"])
    markers = markers[-limit_markers:]

    return {
        "symbol": symbol,
        "market": market,
        "interval": interval,
        "bars_used": int(len(df)),
        "data_from": int(df["ts"].iloc[0]),
        "data_to": int(df["ts"].iloc[-1]),
        "computed_at": computed_at,
        "levels": levels,
        "trendlines": trendlines,
        "events": events,
        "positions": positions,
        "markers": markers,
        "disclaimer": DISCLAIMER,
    }
