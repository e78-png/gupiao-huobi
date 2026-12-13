"""技術指標與價位計算。

指標一律使用開源套件 **ta（MIT，github.com/bukosabino/ta）**：
SMA／EMA／MACD／RSI／ATR／Bollinger／Donchian／PSAR／Ichimoku 等。

支撐壓力 pivot 與趨勢線（最小平方法回歸通道）為本專案實作 —— 已查證：
MIT／Apache-2.0／BSD 的現成套件中，pandas-ta（MIT）在本機 Python 無法安裝
（相依 numba 沒有對應 wheel），vectorbt／zipline 過重且為資料框架取向，
TA-Lib（BSD）沒有 pivot／回歸通道的對應功能。做法與限制見
docs/2026-12-13-投資策略與圖表疊加.md。
"""
from __future__ import annotations

from typing import Sequence

import numpy as np
import pandas as pd
from ta.momentum import RSIIndicator
from ta.trend import EMAIndicator, PSARIndicator, SMAIndicator
from ta.volatility import AverageTrueRange, BollingerBands, DonchianChannel


def frame(bars: Sequence[dict]) -> pd.DataFrame:
    """把 K 線列轉成 pandas DataFrame（依時間排序、數值欄位轉 numeric）。"""
    df = pd.DataFrame(list(bars))
    if df.empty:
        return pd.DataFrame(columns=["ts", "open", "high", "low", "close", "volume"])
    df = df.sort_values("ts").reset_index(drop=True)
    for col in ("ts", "open", "high", "low", "close", "volume"):
        if col not in df.columns:
            df[col] = pd.NA
        df[col] = pd.to_numeric(df[col], errors="coerce")
    return df


def sma(close: pd.Series, window: int) -> pd.Series:
    return SMAIndicator(close, window=window, fillna=False).sma_indicator()


def ema(close: pd.Series, window: int) -> pd.Series:
    return EMAIndicator(close, window=window, fillna=False).ema_indicator()


def rsi(close: pd.Series, window: int = 14) -> pd.Series:
    return RSIIndicator(close, window=window, fillna=False).rsi()


def atr(df: pd.DataFrame, window: int = 14) -> pd.Series:
    return AverageTrueRange(df["high"], df["low"], df["close"], window=window, fillna=False).average_true_range()


def bollinger(close: pd.Series, window: int = 20, dev: float = 2.0):
    bb = BollingerBands(close, window=window, window_dev=dev, fillna=False)
    return bb.bollinger_hband(), bb.bollinger_lband(), bb.bollinger_mavg()


def donchian(df: pd.DataFrame, window: int = 20):
    """唐奇安通道（含當根）。突破判定要用 shift(1) 的前值。"""
    dc = DonchianChannel(df["high"], df["low"], df["close"], window=window, fillna=False)
    return dc.donchian_channel_hband(), dc.donchian_channel_lband(), dc.donchian_channel_mband()


def psar(df: pd.DataFrame, step: float = 0.02, max_step: float = 0.2):
    ind = PSARIndicator(df["high"], df["low"], df["close"], step=step, max_step=max_step, fillna=False)
    return ind.psar(), ind.psar_up(), ind.psar_down()


def regression(values: Sequence[float]) -> dict:
    """最小平方法線性回歸：斜率、截距、R²。"""
    arr = np.asarray([v for v in values if v is not None and not pd.isna(v)], dtype=float)
    if arr.size < 3:
        return {"slope": 0.0, "intercept": float(arr[-1]) if arr.size else 0.0, "r2": 0.0, "n": int(arr.size)}
    x = np.arange(arr.size, dtype=float)
    slope, intercept = np.polyfit(x, arr, 1)
    pred = slope * x + intercept
    ss_res = float(((arr - pred) ** 2).sum())
    ss_tot = float(((arr - arr.mean()) ** 2).sum())
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else 0.0
    return {"slope": float(slope), "intercept": float(intercept), "r2": float(r2), "n": int(arr.size)}


def swing_pivots(df: pd.DataFrame, left: int = 2, right: int = 2, lookback: int = 120) -> list[dict]:
    """分形支撐壓力：左右各 n 根都比較，中心點比左右都高（低）即為轉折高（低）。

    做法說明：這是股價圖表上常用的「n-bar pivot」定義，與 Wilder 的 pivot、
    以及 pandas-ta 的 swings（MIT）概念相同；本專案自行實作（原因見模組 docstring）。
    """
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    ts = df["ts"].to_numpy(dtype=float)
    n = len(df)
    out: list[dict] = []
    start = max(0, n - lookback)
    for i in range(start + left, n - right):
        window_h = highs[i - left: i + right + 1]
        window_l = lows[i - left: i + right + 1]
        if np.isnan(highs[i]) or np.isnan(lows[i]):
            continue
        if highs[i] == window_h.max() and (window_h.argmax() == left):
            out.append({"kind": "resistance", "value": float(highs[i]), "ts": int(ts[i]),
                        "reason": f"{left+right+1} 根內最高價 {highs[i]:.2f}"})
        elif lows[i] == window_l.min() and (window_l.argmin() == left):
            out.append({"kind": "support", "value": float(lows[i]), "ts": int(ts[i]),
                        "reason": f"{left+right+1} 根內最低價 {lows[i]:.2f}"})
    return out


def realized_vol(close: pd.Series, window: int = 20, bars_per_year: int = 252) -> pd.Series:
    """已實現波動率（年化，對數報酬標準差）。"""
    ret = np.log(close / close.shift(1))
    return ret.rolling(window).std(ddof=1) * np.sqrt(bars_per_year)
