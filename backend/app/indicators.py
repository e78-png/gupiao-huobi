"""技術指標：MA / MACD / KDJ / RSI（純 Python 實作，無額外授權負擔）。"""
from __future__ import annotations

from typing import Sequence


def sma(values: Sequence[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0:
        return out
    total = 0.0
    for i, v in enumerate(values):
        total += v
        if i >= period:
            total -= values[i - period]
        if i >= period - 1:
            out[i] = round(total / period, 4)
    return out


def ema(values: Sequence[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if period <= 0 or not values:
        return out
    k = 2.0 / (period + 1)
    seed_end = min(period, len(values))
    seed = sum(values[:seed_end]) / seed_end
    out[seed_end - 1] = round(seed, 6)
    prev = seed
    for i in range(seed_end, len(values)):
        prev = values[i] * k + prev * (1 - k)
        out[i] = round(prev, 6)
    return out


def macd(closes: Sequence[float], fast: int = 12, slow: int = 26, signal: int = 9):
    """MACD(12,26,9)。回傳 dif / dea / 柱狀體，長度與 closes 一致。

    對齊重點：ema() 前幾筆是 None（尚未形成種子），DEA 必須用「有效序列的
    原始索引」對回原序列，否則 DEA 會整條錯位而觸發 None 運算錯誤。
    """
    fast_line = ema(closes, fast)
    slow_line = ema(closes, slow)
    dif: list[float | None] = []
    for f, s in zip(fast_line, slow_line):
        dif.append(round(f - s, 6) if (f is not None and s is not None) else None)
    valid = [d for d in dif if d is not None]
    dea_valid = ema(valid, signal) if valid else []
    dea: list[float | None] = [None] * len(dif)
    hist: list[float | None] = [None] * len(dif)
    j = 0
    for i, d in enumerate(dif):
        if d is None:
            continue
        s = dea_valid[j] if j < len(dea_valid) else None
        j += 1
        if s is None:
            continue
        dea[i] = s
        hist[i] = round((d - s) * 2, 6)
    return dif, dea, hist



def rsi(closes: Sequence[float], period: int = 14) -> list[float | None]:
    out: list[float | None] = [None] * len(closes)
    if len(closes) <= period:
        return out
    gains = 0.0
    losses = 0.0
    for i in range(1, period + 1):
        diff = closes[i] - closes[i - 1]
        if diff >= 0:
            gains += diff
        else:
            losses -= diff
    avg_gain = gains / period
    avg_loss = losses / period
    out[period] = 100.0 if avg_loss == 0 else round(100 - 100 / (1 + avg_gain / avg_loss), 4)
    for i in range(period + 1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gain = max(diff, 0.0)
        loss = max(-diff, 0.0)
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
        out[i] = 100.0 if avg_loss == 0 else round(100 - 100 / (1 + avg_gain / avg_loss), 4)
    return out


def kdj(highs, lows, closes, period: int = 9, k_period: int = 3, d_period: int = 3):
    k: list[float | None] = [None] * len(closes)
    d: list[float | None] = [None] * len(closes)
    j: list[float | None] = [None] * len(closes)
    prev_k = 50.0
    prev_d = 50.0
    for i in range(len(closes)):
        if i < period - 1:
            continue
        window_h = max(highs[i - period + 1: i + 1])
        window_l = min(lows[i - period + 1: i + 1])
        rsv = 50.0 if window_h == window_l else (closes[i] - window_l) / (window_h - window_l) * 100
        prev_k = (rsv + (k_period - 1) * prev_k) / k_period
        prev_d = (prev_d * (d_period - 1) + prev_k) / d_period
        k[i] = round(prev_k, 4)
        d[i] = round(prev_d, 4)
        j[i] = round(3 * prev_k - 2 * prev_d, 4)
    return k, d, j


def compute(bars: list[dict], ma_periods=(5, 20, 60), rsi_period: int = 14) -> dict:
    """把指標算好對齊到每根 K 線，回傳與 bars 等長的陣列。

    ma_periods：使用者設定的均線週期；rsi_period：RSI 期間（key 為 rsi{期間}）。
    預設值與舊版一致，既有呼叫端不受影響。
    """
    closes = [b["close"] for b in bars if b.get("close") is not None]
    highs = [b["high"] for b in bars if b.get("high") is not None]
    lows = [b["low"] for b in bars if b.get("low") is not None]
    result: dict = {"ma": {}, "macd": {}, "kdj": {}, "rsi": {}}
    if not bars:
        return result
    for p in ma_periods:
        result["ma"][str(p)] = sma(closes, p)
    dif, dea, hist = macd(closes)
    result["macd"] = {"dif": dif, "dea": dea, "hist": hist}
    k, d, j = kdj(highs, lows, closes)
    result["kdj"] = {"k": k, "d": d, "j": j}
    period = max(2, int(rsi_period))
    result["rsi"] = {f"rsi{period}": rsi(closes, period)}
    return result
