"""分析結論：由實際 K 線與技術指標算出的白話判讀。

每一條結論都帶三樣東西：
1. **結論**：一句白話（趨勢／動能／波動／支撐壓力／量價）。
2. **依據**：具體數值與對應的時間區間（不是「看起來偏多」）。
3. **失效條件**：什麼情況下這個判斷不再成立（不只講好話）。

所有數字都由實際 K 線計算；資料不足就寫「資料不足」，不用任何假值補。
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

import numpy as np
import pandas as pd

from . import indicators, tech

DISCLAIMER = "輔助判讀・非投資建議；本專案不做自動下單。"
TAIPEI = timezone(timedelta(hours=8))

MA_FAST = 5
MA_MID = 20
MA_SLOW = 60
RSI_PERIOD = 14
ATR_PERIOD = 14
VOL_WINDOW = 20


def _num(value) -> float | None:
    if value is None:
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    if not np.isfinite(out):
        return None
    return out


def _at(series, index: int) -> float | None:
    """取序列第 index 筆（index 可為負數）；indicators.compute 回傳的是 list。"""
    if series is None:
        return None
    try:
        length = len(series)
    except TypeError:
        return None
    if length == 0:
        return None
    if hasattr(series, "iloc"):
        return _num(series.iloc[index])
    return _num(series[index])


def _last(series) -> float | None:
    return _at(series, -1)


def _f(value, digits: int = 2) -> str:
    if value is None:
        return "尚未提供"
    return f"{value:,.{digits}f}"


def _pct(value, digits: int = 2) -> str:
    """百分比字串（傳入的是已經是百分比單位的數值，例如 -2.06 代表 -2.06%）。"""
    if value is None:
        return "尚未提供"
    return f"{value:+,.{digits}f}%"


def _pct_ratio(value, digits: int = 2) -> str:
    """比率轉百分比字串（傳入 0.577 代表 57.7%）。"""
    if value is None:
        return "尚未提供"
    return f"{value * 100:+,.{digits}f}%"


def _date(ts) -> str:
    if ts is None:
        return "尚未提供"
    try:
        return datetime.fromtimestamp(int(ts) / 1000, tz=TAIPEI).strftime("%Y-%m-%d")
    except (TypeError, ValueError, OSError):
        return "尚未提供"


def analyze(
    symbol: str,
    name: str | None,
    market: str,
    df: pd.DataFrame,
    interval: str = "1d",
) -> dict:
    """產生分析結論（全部由 df 的實際 K 線算出）。"""
    bars = df.to_dict("records")
    ind = indicators.compute(bars)
    close = df["close"]
    last_close = _last(close)
    ma_fast = ind["ma"].get(str(MA_FAST))
    ma_mid = ind["ma"].get(str(MA_MID))
    ma_slow = ind["ma"].get(str(MA_SLOW))
    rsi_values = ind["rsi"].get(f"rsi{RSI_PERIOD}") or []
    rsi_last = _num(rsi_values[-1]) if rsi_values else None
    macd_hist = ind["macd"].get("hist") or []
    macd_last = _num(macd_hist[-1]) if macd_hist else None
    macd_dif = ind["macd"].get("dif") or []
    dif_last = _num(macd_dif[-1]) if macd_dif else None

    atr_series = tech.atr(df, ATR_PERIOD)
    atr_last = _last(atr_series)
    atr_pct = (atr_last / last_close * 100.0) if (atr_last and last_close) else None
    vol_series = tech.realized_vol(close, VOL_WINDOW)
    rv_last = _last(vol_series)
    rv_history = [_num(v) for v in vol_series.tail(60).tolist()]
    rv_median = float(np.median([v for v in rv_history if v is not None])) if any(
        v is not None for v in rv_history
    ) else None

    data_from = int(df["ts"].iloc[0]) if len(df) else None
    data_to = int(df["ts"].iloc[-1]) if len(df) else None
    period_text = f"{_date(data_from)} ～ {_date(data_to)}"

    conclusions = []

    # ---------- 趨勢 ----------
    ma_mid_v = _last(ma_mid)
    ma_slow_v = _last(ma_slow)
    ma_fast_v = _last(ma_fast)
    slope_ma_mid = None
    if ma_mid is not None and len(ma_mid) >= 11:
        prev = _at(ma_mid, -11)
        if prev:
            slope_ma_mid = (ma_mid_v / prev - 1.0) * 100.0
    dist_ma_mid = (
        (last_close / ma_mid_v - 1.0) * 100.0 if (ma_mid_v and last_close) else None
    )
    if ma_mid_v is None or ma_slow_v is None:
        conclusions.append(
            {
                "topic": "趨勢",
                "stance": "資料不足",
                "text": f"目前只有 {len(df)} 根 K 線，還不足以判斷趨勢方向。",
                "evidence": [f"可用 K 線 {len(df)} 根（需要至少 {MA_SLOW} 根）"],
                "invalidation": "資料累積到足夠根數後本條結論會自動重算。",
                "basis": f"MA{MA_MID}／MA{MA_SLOW} 由實際 K 線的收盤價計算",
            }
        )
    else:
        if last_close and last_close > ma_mid_v > ma_slow_v and (slope_ma_mid or 0) > 0:
            stance = "偏多"
        elif last_close and last_close < ma_mid_v < ma_slow_v and (slope_ma_mid or 0) < 0:
            stance = "偏空"
        else:
            stance = "中性"
        conclusions.append(
            {
                "topic": "趨勢",
                "stance": stance,
                "text": (
                    f"收盤價 { _f(last_close) } 位於 MA{MA_MID}（{_f(ma_mid_v)}）"
                    f"{'之上' if (last_close and last_close > ma_mid_v) else '之下'}，"
                    f"MA{MA_MID} 與 MA{MA_SLOW} 的相對位置顯示目前是{stance}格局。"
                ),
                "evidence": [
                    f"MA{MA_FAST}={_f(ma_fast_v)}、MA{MA_MID}={_f(ma_mid_v)}、MA{MA_SLOW}={_f(ma_slow_v)}（資料期間 {period_text}）",
                    f"近 10 根 MA{MA_MID} 變動 {_pct(slope_ma_mid)}",
                    f"最新收盤價距 MA{MA_MID} {_pct(dist_ma_mid)}",
                ],
                "invalidation": (
                    f"若收盤價跌破 MA{MA_SLOW}（{_f(ma_slow_v)}），「{stance}」判斷失效；"
                    f"若 MA{MA_MID} 斜率翻轉（目前 {_pct(slope_ma_mid)}／10 根）也代表趨勢改變。"
                ),
                "basis": f"MA{MA_FAST}／MA{MA_MID}／MA{MA_SLOW} 為收盤價移動平均，由實際 K 線計算",
            }
        )

    # ---------- 動能 ----------
    ret20 = None
    if len(close) >= 21:
        prev = _num(close.iloc[-21])
        if prev and last_close:
            ret20 = (last_close / prev - 1.0) * 100.0
    if rsi_last is None:
        conclusions.append(
            {
                "topic": "動能",
                "stance": "資料不足",
                "text": "K 線不足，無法計算 RSI，動能尚未提供。",
                "evidence": [f"可用 K 線 {len(df)} 根（RSI 需要至少 {RSI_PERIOD + 1} 根）"],
                "invalidation": "資料累積到足夠根數後本條結論會自動重算。",
                "basis": f"RSI({RSI_PERIOD}) 由實際 K 線的收盤價計算",
            }
        )
    else:
        if rsi_last >= 60 and (macd_last or 0) > 0:
            stance = "偏多"
        elif rsi_last <= 40 and (macd_last or 0) < 0:
            stance = "偏空"
        else:
            stance = "中性"
        rsi_zone = "超買區（>70）" if rsi_last >= 70 else ("超賣區（<30）" if rsi_last <= 30 else "中性區（30–70）")
        conclusions.append(
            {
                "topic": "動能",
                "stance": stance,
                "text": (
                    f"RSI({RSI_PERIOD}) 為 {_f(rsi_last)}（{rsi_zone}），"
                    f"MACD 柱狀體 {_f(macd_last, 4)}，近 20 根報酬 {_pct(ret20)}，動能{stance}。"
                ),
                "evidence": [
                    f"RSI({RSI_PERIOD}) = {_f(rsi_last)}（{period_text}）",
                    f"MACD(12,26,9) DIF = {_f(dif_last, 4)}、柱狀體 = {_f(macd_last, 4)}",
                    f"近 20 根收盤報酬 {_pct(ret20)}",
                ],
                "invalidation": (
                    f"RSI 跌破 40 或 MACD 柱狀體轉為負值，動能{stance}判斷失效；"
                    f"若 RSI 進入超買區（>70）則追價的風險上升。"
                ),
                "basis": f"RSI({RSI_PERIOD}) 與 MACD(12,26,9) 由實際 K 線計算",
            }
        )

    # ---------- 波動 ----------
    if atr_pct is None or rv_last is None:
        conclusions.append(
            {
                "topic": "波動",
                "stance": "資料不足",
                "text": "K 線不足，無法計算波動度。",
                "evidence": [f"可用 K 線 {len(df)} 根"],
                "invalidation": "資料累積到足夠根數後本條結論會自動重算。",
                "basis": f"ATR({ATR_PERIOD}) 與 {VOL_WINDOW} 日已實現波動由實際 K 線計算",
            }
        )
    else:
        if rv_median and rv_last > rv_median * 1.25:
            stance = "波動放大"
        elif rv_median and rv_last < rv_median * 0.75:
            stance = "波動收斂"
        else:
            stance = "波動正常"
        conclusions.append(
            {
                "topic": "波動",
                "stance": stance,
                "text": (
                    f"20 日已實現波動（年化）{_pct_ratio(rv_last)}，ATR 占價格 {_f(atr_pct)}%，"
                    f"目前屬於{stance}狀態。"
                ),
                "evidence": [
                    f"ATR({ATR_PERIOD}) = {_f(atr_last)}（占價格 {_f(atr_pct)}%）",
                    f"{VOL_WINDOW} 日已實現波動（年化）= {_pct_ratio(rv_last)}",
                    f"近 60 日已實現波動中位數 = {_pct_ratio(rv_median)}",
                ],
                "invalidation": (
                    f"若單根 K 線波動超過 2 倍 ATR（{_f((atr_last or 0) * 2)}），"
                    f"代表波動 regime 改變，本條結論需要重新評估。"
                ),
                "basis": f"ATR({ATR_PERIOD}) 與 {VOL_WINDOW} 日對數報酬標準差由實際 K 線計算",
            }
        )

    # ---------- 支撐壓力 ----------
    pivots = tech.swing_pivots(df, left=2, right=2, lookback=120)
    supports = [p for p in pivots if p["kind"] == "support" and last_close and p["value"] < last_close]
    resistances = [p for p in pivots if p["kind"] == "resistance" and last_close and p["value"] > last_close]
    support = max(supports, key=lambda p: p["value"]) if supports else None
    resistance = min(resistances, key=lambda p: p["value"]) if resistances else None
    dist_support = (
        (last_close / support["value"] - 1.0) * 100.0 if (support and last_close) else None
    )
    dist_resistance = (
        (resistance["value"] / last_close - 1.0) * 100.0 if (resistance and last_close) else None
    )
    if support is None and resistance is None:
        conclusions.append(
            {
                "topic": "支撐壓力",
                "stance": "資料不足",
                "text": "近 120 根 K 線內尚未形成明確的分形高低點，支撐壓力尚未提供。",
                "evidence": [f"近 120 根內的分形高點／低點：0 個"],
                "invalidation": "出現明確的高低點後會自動重算。",
                "basis": "左右各 2 根都比較的分形高低點（swing pivot）",
            }
        )
    else:
        stance = "偏多" if (support and dist_support is not None and dist_support < 3) else "中性"
        evidence = []
        if support:
            evidence.append(
                f"最近支撐 {_f(support['value'])}（{_date(support['ts'])}，"
                f"距現價 {_pct(dist_support)}；{support['reason']}）"
            )
        if resistance:
            evidence.append(
                f"最近壓力 {_f(resistance['value'])}（{_date(resistance['ts'])}，"
                f"距現價 {_pct(dist_resistance)}；{resistance['reason']}）"
            )
        invalidation = []
        if support:
            invalidation.append(f"若收盤跌破支撐 {_f(support['value'])}，這段上漲結構視為失效")
        if resistance:
            invalidation.append(f"若放量突破壓力 {_f(resistance['value'])}，壓力位失效、支撐壓力結構改變")
        conclusions.append(
            {
                "topic": "支撐壓力",
                "stance": stance,
                "text": (
                    f"價格位於支撐 {_f(support['value']) if support else '尚未提供'} 與壓力 "
                    f"{_f(resistance['value']) if resistance else '尚未提供'} 之間。"
                ),
                "evidence": evidence,
                "invalidation": "；".join(invalidation) or "尚未提供",
                "basis": "近 120 根 K 線的分形高低點（左右各 2 根比較）",
            }
        )

    # ---------- 量價關係 ----------
    vol = df["volume"]
    avg_vol20 = None
    last_vol = _last(vol)
    if len(vol) >= 20:
        avg = pd.to_numeric(vol.tail(20), errors="coerce").mean()
        avg_vol20 = _num(avg)
    vol_ratio = (last_vol / avg_vol20) if (last_vol and avg_vol20) else None
    ret5 = None
    if len(close) >= 6:
        prev = _num(close.iloc[-6])
        if prev and last_close:
            ret5 = (last_close / prev - 1.0) * 100.0
    if vol_ratio is None or ret5 is None:
        conclusions.append(
            {
                "topic": "量價關係",
                "stance": "資料不足",
                "text": "K 線或成交量不足，量價關係尚未提供。",
                "evidence": [f"可用 K 線 {len(df)} 根"],
                "invalidation": "資料累積到足夠根數後本條結論會自動重算。",
                "basis": "成交量與 20 日均量的比值、價格變化方向",
            }
        )
    else:
        if vol_ratio >= 1.2 and ret5 > 0:
            stance = "價漲量增"
        elif vol_ratio <= 0.8 and ret5 < 0:
            stance = "價跌量縮"
        elif vol_ratio >= 1.2 and ret5 < 0:
            stance = "價跌量增"
        else:
            stance = "量價平淡"
        conclusions.append(
            {
                "topic": "量價關係",
                "stance": stance,
                "text": (
                    f"最新成交量為 20 日均量的 {_f(vol_ratio)} 倍，近 5 根收盤變化 {_pct(ret5)}，"
                    f"量價結構為{stance}。"
                ),
                "evidence": [
                    f"最新成交量 {_f(last_vol, 0)}，20 日均量 {_f(avg_vol20, 0)}（量比 {_f(vol_ratio)}）",
                    f"近 5 根收盤變化 {_pct(ret5)}（資料期間 {period_text}）",
                ],
                "invalidation": (
                    f"若量能回到 20 日均量以下（量比 < 1）且價格跌破 "
                    f"{_f(support['value']) if support else '前一根低點'}，量價{stance}判斷失效。"
                ),
                "basis": "成交量與收盤價變化，皆由實際 K 線計算",
            }
        )

    stances = [c["stance"] for c in conclusions]
    if stances.count("偏多") >= 3:
        summary = "趨勢、動能與量價多數偏多，但波動與壓力位仍要留意。"
    elif stances.count("偏空") >= 3:
        summary = "趨勢、動能與量價多數偏空，反彈需等待動能翻正。"
    else:
        summary = "各面向訊號不一致，屬於沒有明確方向的區間。"

    metrics = {
        "close": last_close,
        f"ma{MA_FAST}": ma_fast_v,
        f"ma{MA_MID}": ma_mid_v,
        f"ma{MA_SLOW}": ma_slow_v,
        f"rsi{RSI_PERIOD}": rsi_last,
        "macd_hist": macd_last,
        "atr": atr_last,
        "atr_pct": atr_pct,
        "realized_vol_annual": rv_last,
        "realized_vol_median": rv_median,
        "return_20_pct": ret20,
        "return_5_pct": ret5,
        "volume_ratio": vol_ratio,
        "support": support["value"] if support else None,
        "resistance": resistance["value"] if resistance else None,
        "distance_to_support_pct": dist_support,
        "distance_to_resistance_pct": dist_resistance,
        "bars": int(len(df)),
    }

    return {
        "symbol": symbol,
        "name": name,
        "market": market,
        "interval": interval,
        "bars_used": int(len(df)),
        "data_from": data_from,
        "data_to": data_to,
        "computed_at": int(time.time() * 1000),
        "summary": summary,
        "conclusions": conclusions,
        "metrics": metrics,
        "disclaimer": DISCLAIMER,
    }
