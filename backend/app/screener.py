"""機會雷達：跨市場多因子透明評分（規則式，非投資建議）。

借鏡 PanWatch 的 Opportunities 排名與 ai-hedge-fund 的多因子透明觀點：
- 每個因子 0–100 分，權重固定：趨勢 30%、動能 30%、量能 15%、風險 15%、基本面 10%。
- 缺資料的因子（例如加密貨幣沒有基本面）不計入，並把剩餘權重重新歸一化。
- 所有輸出保留原始指標，讓前端能展開檢查「為什麼是這個分數」。
"""
from __future__ import annotations

import math
import time
from typing import Any

import numpy as np
import pandas as pd

from . import config, db, indicators, tech
from .strategies import DISCLAIMER

UNIVERSE_ORDER = ("twse", "us", "crypto", "gold")
MARKET_LABELS = {"twse": "台股", "us": "美股", "crypto": "加密貨幣", "gold": "黃金"}

FACTOR_DEFS = (
    {"key": "trend", "label": "趨勢", "weight": 0.30},
    {"key": "momentum", "label": "動能", "weight": 0.30},
    {"key": "volume", "label": "量能", "weight": 0.15},
    {"key": "risk", "label": "風險", "weight": 0.15},
    {"key": "fundamentals", "label": "基本面", "weight": 0.10},
)
BASE_WEIGHTS = {row["key"]: row["weight"] for row in FACTOR_DEFS}

METHOD = (
    "多因子透明評分（0–100）：趨勢 30%、動能 30%、量能 15%、風險 15%、基本面 10%。"
    "缺資料的因子不計入並重新歸一化；分數為規則式研究排名，僅供參考。"
)


def _finite(value: Any) -> float | None:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _clamp(value: float, low: float = 0.0, high: float = 100.0) -> float:
    return float(min(high, max(low, value)))


def _round(value: Any, digits: int = 2) -> float | None:
    number = _finite(value)
    return round(number, digits) if number is not None else None


def _rsi_score(rsi: float) -> float:
    return float(np.interp(rsi, [0, 30, 45, 55, 68, 78, 90, 100], [20, 32, 60, 100, 100, 55, 25, 15]))


def _fundamental_score(fundamentals: dict | None) -> tuple[float | None, dict[str, float | None]]:
    pe = _finite((fundamentals or {}).get("pe"))
    pb = _finite((fundamentals or {}).get("pb"))
    dividend = _finite((fundamentals or {}).get("dividend_yield"))
    parts: list[tuple[float, float]] = []
    if pe is not None:
        score = 10.0 if pe <= 0 else float(np.interp(pe, [0, 10, 20, 30, 50, 80], [100, 100, 75, 45, 15, 0]))
        parts.append((score, 0.45))
    if pb is not None:
        score = 20.0 if pb <= 0 else float(np.interp(pb, [0, 1, 2, 4, 8, 15], [100, 100, 82, 55, 22, 0]))
        parts.append((score, 0.25))
    if dividend is not None:
        score = float(np.interp(dividend, [0, 1, 3, 5, 8, 12], [40, 60, 85, 100, 88, 55]))
        parts.append((score, 0.30))
    total_weight = sum(weight for _, weight in parts)
    score = sum(value * weight for value, weight in parts) / total_weight if total_weight > 0 else None
    return score, {"pe": pe, "pb": pb, "dividend_yield_pct": dividend}


def evaluate_symbol(
    symbol: str,
    name: str,
    market: str,
    bars: list[dict],
    quote: dict | None = None,
    fundamentals: dict | None = None,
    min_bars: int = 70,
) -> dict | None:
    """計算單一標的多因子分數；日線不足或資料無效時回 None。"""
    if not bars or len(bars) < min_bars:
        return None
    try:
        df = tech.frame(bars)
    except Exception:  # noqa: BLE001
        return None
    if len(df) < min_bars:
        return None
    close = pd.to_numeric(df["close"], errors="coerce")
    if close.isna().all():
        return None
    last_close = _finite(close.iloc[-1])
    if last_close is None or last_close <= 0:
        return None

    quote = quote or {}
    quote_price = _finite(quote.get("price"))
    price = quote_price if quote_price and quote_price > 0 else last_close
    change_pct = _finite(quote.get("change_pct"))
    if change_pct is None:
        prev_close = _finite(close.iloc[-2]) if len(close) > 1 else None
        if prev_close and prev_close > 0:
            change_pct = (last_close / prev_close - 1.0) * 100.0

    def ret(period: int) -> float | None:
        if len(close) <= period:
            return None
        prev = _finite(close.iloc[-1 - period])
        if prev is None or prev <= 0:
            return None
        return last_close / prev - 1.0

    ret5 = ret(5)
    ret20 = ret(20)
    ret60 = ret(60)

    # ---------- 趨勢 ----------
    ma20_series = tech.sma(close, 20)
    ma60_series = tech.sma(close, 60)
    ma20 = _finite(ma20_series.iloc[-1])
    ma60 = _finite(ma60_series.iloc[-1])
    ma20_prev = _finite(ma20_series.iloc[-6]) if len(close) >= 6 else None
    trend_parts: list[float] = []
    if ma20 is not None:
        trend_parts.append(100.0 if last_close > ma20 else 20.0)
        if ma20_prev is not None and ma20_prev > 0:
            slope = ma20 / ma20_prev - 1.0
            trend_parts.append(_clamp(50.0 + slope * 800.0))
    if ma60 is not None:
        trend_parts.append(100.0 if last_close > ma60 else 20.0)
        if ma20 is not None:
            trend_parts.append(100.0 if ma20 > ma60 else 20.0)
    trend_score = float(np.mean(trend_parts)) if trend_parts else None

    # ---------- 動能 ----------
    rsi_series = tech.rsi(close, 14)
    rsi14 = _finite(rsi_series.iloc[-1])
    _, _, macd_hist = indicators.macd([float(v) for v in close.tolist()])
    macd_hist_last = _finite(macd_hist[-1]) if macd_hist else None
    macd_hist_prev = _finite(macd_hist[-2]) if len(macd_hist) > 1 else None
    momentum_parts: list[float] = []
    if ret5 is not None:
        momentum_parts.append(_clamp(50.0 + ret5 * 500.0))
    if ret20 is not None:
        momentum_parts.append(_clamp(50.0 + ret20 * 250.0))
    if ret60 is not None:
        momentum_parts.append(_clamp(50.0 + ret60 * 150.0))
    if rsi14 is not None:
        momentum_parts.append(_rsi_score(rsi14))
    if macd_hist_last is not None:
        macd_score = 80.0 if macd_hist_last > 0 else 30.0
        if macd_hist_prev is not None:
            if macd_hist_last > macd_hist_prev:
                macd_score += 15.0
            elif macd_hist_last < macd_hist_prev:
                macd_score -= 10.0
        momentum_parts.append(_clamp(macd_score))
    momentum_score = float(np.mean(momentum_parts)) if momentum_parts else None

    # ---------- 量能 ----------
    volume_series = (
        pd.to_numeric(df["volume"], errors="coerce") if "volume" in df.columns else pd.Series(dtype=float)
    )
    positive_volume = volume_series.where(volume_series > 0)
    last_volume = _finite(volume_series.iloc[-1]) if len(volume_series) else None
    vol_ratio = None
    vol_trend = None
    volume_score = None
    if len(positive_volume) and int(positive_volume.notna().sum()) >= 20:
        prior20 = positive_volume.iloc[-21:-1].dropna()
        avg20_prior = float(prior20.mean()) if len(prior20) else None
        last20 = positive_volume.iloc[-20:].dropna()
        last60 = positive_volume.iloc[-60:].dropna()
        avg20 = float(last20.mean()) if len(last20) else None
        avg60 = float(last60.mean()) if len(last60) else None
        if last_volume is not None and avg20_prior and avg20_prior > 0:
            vol_ratio = last_volume / avg20_prior
        if avg20 and avg60 and avg60 > 0:
            vol_trend = avg20 / avg60
        volume_parts: list[float] = []
        if vol_ratio is not None:
            volume_parts.append(_clamp(50.0 + (vol_ratio - 1.0) * 50.0, 10.0, 100.0))
        if vol_ratio is not None and vol_trend is not None and ret5 is not None:
            if ret5 > 0 and vol_trend > 1.0:
                volume_parts.append(100.0)
            elif ret5 > 0:
                volume_parts.append(65.0)
            elif vol_trend < 1.0:
                volume_parts.append(60.0)
            else:
                volume_parts.append(20.0)
        if volume_parts:
            volume_score = float(np.mean(volume_parts))

    # ---------- 風險（分數越高＝風險越低） ----------
    atr_series = tech.atr(df, 14)
    atr_last = _finite(atr_series.iloc[-1])
    atr_pct = (atr_last / last_close) if atr_last is not None and last_close > 0 else None
    window60 = close.iloc[-60:]
    peak60 = window60.cummax()
    dd_series = window60 / peak60 - 1.0
    max_dd_60 = _finite(dd_series.min()) if len(dd_series) else None
    high_series = pd.to_numeric(df["high"], errors="coerce") if "high" in df.columns else close
    high60 = _finite(high_series.iloc[-60:].max()) if len(high_series) else None
    distance_from_high_60 = (price / high60 - 1.0) if high60 and high60 > 0 else None
    rv_series = tech.realized_vol(close, 20, 252)
    realized_vol = _finite(rv_series.iloc[-1])
    risk_parts: list[float] = []
    if atr_pct is not None:
        risk_parts.append(_clamp(100.0 - max(0.0, atr_pct - 0.01) * 1400.0))
    if max_dd_60 is not None:
        risk_parts.append(_clamp(100.0 + max_dd_60 * 300.0))
    if realized_vol is not None:
        risk_parts.append(_clamp(100.0 - max(0.0, realized_vol - 0.15) * 150.0))
    risk_score = float(np.mean(risk_parts)) if risk_parts else None

    # ---------- 基本面 ----------
    fund_score, fund_values = _fundamental_score(fundamentals)
    pe = fund_values["pe"]
    pb = fund_values["pb"]
    dividend = fund_values["dividend_yield_pct"]

    scores: dict[str, float | None] = {
        "trend": trend_score,
        "momentum": momentum_score,
        "volume": volume_score,
        "risk": risk_score,
        "fundamentals": fund_score,
    }
    used = {key: BASE_WEIGHTS[key] for key, value in scores.items() if value is not None}
    used_weight = sum(used.values())
    if used_weight <= 0:
        return None
    weights = {key: used[key] / used_weight for key in scores if key in used}
    total_score = sum((scores[key] or 0.0) * weight for key, weight in weights.items())

    # ---------- 情境標籤 ----------
    if rsi14 is not None and rsi14 <= 30:
        setup = "超賣觀察"
    elif (
        atr_pct is not None
        and atr_pct >= 0.06
        and (trend_score or 0.0) >= 55
        and (momentum_score or 0.0) >= 55
    ):
        setup = "強勢高波動"
    elif (trend_score or 0.0) >= 68 and (momentum_score or 0.0) >= 62:
        setup = "強勢趨勢"
    elif (trend_score or 0.0) >= 55 and (momentum_score or 0.0) >= 45:
        setup = "偏多整理"
    elif (trend_score or 0.0) < 38 and (momentum_score or 0.0) < 42:
        setup = "偏弱"
    else:
        setup = "區間整理"

    # ---------- 亮點與風險旗標 ----------
    highlights: list[str] = []
    if ma20 is not None and ma60 is not None:
        if last_close > ma20 and ma20 > ma60:
            highlights.append("均線多頭排列")
        elif last_close > ma60:
            highlights.append("站上季線")
        else:
            highlights.append("跌破季線")
    if ret20 is not None and ret20 >= 0.05:
        highlights.append(f"20 日動能 +{ret20 * 100:.1f}%")
    if macd_hist_last is not None and macd_hist_last > 0:
        highlights.append("MACD 紅柱")
    if vol_ratio is not None and ret5 is not None:
        if vol_ratio >= 1.5 and ret5 > 0:
            highlights.append("放量上攻")
        elif vol_trend is not None and vol_trend < 0.8 and ret5 > 0:
            highlights.append("量縮整理")
    if fund_score is not None:
        if pe is not None and 0 < pe <= 20:
            highlights.append("本益比合理")
        if dividend is not None and dividend >= 3:
            highlights.append("殖利率佳")
    if not highlights:
        highlights.append("中性觀察")

    risk_flags: list[str] = []
    if atr_pct is not None and atr_pct >= 0.06:
        risk_flags.append("波動放大（ATR ≥ 6%）")
    if max_dd_60 is not None and max_dd_60 <= -0.20:
        risk_flags.append("近 60 日回撤偏深（≤ -20%）")
    if rsi14 is not None and rsi14 >= 75:
        risk_flags.append("RSI 過熱（≥ 75）")
    if rsi14 is not None and rsi14 <= 30:
        risk_flags.append("RSI 超賣（≤ 30）")
    if vol_ratio is not None and vol_ratio >= 2.5:
        risk_flags.append("成交量異常放大（量比 ≥ 2.5）")
    if ret20 is not None and ret20 >= 0.30:
        risk_flags.append("20 日漲幅過大（≥ 30%）")
    if pe is not None and pe > 60:
        risk_flags.append("本益比偏高（> 60）")
    if pe is not None and pe < 0:
        risk_flags.append("本益比為負（虧損）")

    metrics = {
        "price": _round(price, 6),
        "change_pct": _round(change_pct, 2),
        "ret5_pct": _round((ret5 * 100.0) if ret5 is not None else None),
        "ret20_pct": _round((ret20 * 100.0) if ret20 is not None else None),
        "ret60_pct": _round((ret60 * 100.0) if ret60 is not None else None),
        "rsi14": _round(rsi14),
        "macd_hist": _round(macd_hist_last, 6),
        "ma20": _round(ma20, 6),
        "ma60": _round(ma60, 6),
        "atr_pct": _round((atr_pct * 100.0) if atr_pct is not None else None),
        "vol_ratio": _round(vol_ratio),
        "vol_trend": _round(vol_trend),
        "max_drawdown_60_pct": _round((max_dd_60 * 100.0) if max_dd_60 is not None else None),
        "distance_from_high_60_pct": _round(
            (distance_from_high_60 * 100.0) if distance_from_high_60 is not None else None
        ),
        "realized_vol_annual_pct": _round((realized_vol * 100.0) if realized_vol is not None else None),
        "volume": _round(last_volume, 0),
        "pe": _round(pe),
        "pb": _round(pb),
        "dividend_yield_pct": _round(dividend),
    }
    as_of = _finite(quote.get("ts")) or _finite(df["ts"].iloc[-1])
    return {
        "symbol": symbol,
        "name": name or quote.get("name") or symbol,
        "market": market,
        "market_label": MARKET_LABELS.get(market, market),
        "score": round(total_score, 1),
        "setup": setup,
        "factors": {key: _round(value, 1) for key, value in scores.items()},
        "weights": {key: round(weight, 4) for key, weight in weights.items()},
        "highlights": highlights[:4],
        "risk_flags": risk_flags[:4],
        "metrics": metrics,
        "as_of": int(as_of) if as_of is not None else None,
        "bars": int(len(df)),
    }


def symbol_catalog() -> dict[str, list[dict]]:
    cfg = config.load_symbols()
    out: dict[str, list[dict]] = {}
    for market in UNIVERSE_ORDER:
        code_key = "symbol" if market in ("crypto", "gold") else "code"
        rows: list[dict] = []
        for item in cfg.get(market, []):
            symbol = item.get(code_key)
            if not symbol:
                continue
            rows.append({"symbol": str(symbol), "name": item.get("name") or str(symbol)})
        out[market] = rows
    return out


def build_payload(
    items: list[dict],
    universe: str = "all",
    generated_at: int | None = None,
    source: str = "live",
    warnings: list[str] | None = None,
    limit: int = 60,
) -> dict:
    sorted_items = sorted(
        items,
        key=lambda item: (-(item.get("score") or 0.0), item.get("market", ""), item.get("symbol", "")),
    )
    counts = {market: 0 for market in UNIVERSE_ORDER}
    for item in sorted_items:
        market = item.get("market")
        if market in counts:
            counts[market] += 1
    shown = sorted_items[: max(1, limit)]
    return {
        "generated_at": generated_at or int(time.time() * 1000),
        "source": source,
        "universe": universe,
        "total": len(sorted_items),
        "showing": len(shown),
        "counts": counts,
        "factors": [dict(row) for row in FACTOR_DEFS],
        "items": shown,
        "method": METHOD,
        "warnings": warnings or [],
        "disclaimer": DISCLAIMER,
    }


def screen_universe(market: str = "all", limit: int = 60, min_bars: int = 70) -> dict:
    market = (market or "all").lower()
    allowed = ("all",) + UNIVERSE_ORDER
    if market not in allowed:
        raise ValueError(f"未知市場 {market}；可用：{', '.join(allowed)}")
    limit = max(1, min(200, int(limit)))
    from . import query

    catalog = symbol_catalog()
    quotes = {str(row["symbol"]): row for row in db.get_all_quotes() if row.get("symbol")}
    fundamentals = {
        str(row["symbol"]): row for row in db.list_fundamentals() if row.get("symbol")
    }
    target_markets = list(UNIVERSE_ORDER) if market == "all" else [market]
    items: list[dict] = []
    warnings: list[str] = []
    for target in target_markets:
        skipped = 0
        for meta in catalog.get(target, []):
            symbol = meta["symbol"]
            raw_quote = quotes.get(symbol)
            quote = query.public_quote(raw_quote) if raw_quote else None
            fund = fundamentals.get(symbol) if target in ("twse", "us") else None
            item = evaluate_symbol(
                symbol,
                meta["name"],
                target,
                db.get_candles(symbol, "1d", 300),
                quote=quote,
                fundamentals=fund,
                min_bars=min_bars,
            )
            if item is None:
                skipped += 1
                continue
            items.append(item)
        if skipped:
            warnings.append(f"{MARKET_LABELS.get(target, target)}：{skipped} 檔因日線不足或無效而未納入。")
        if target in ("crypto", "gold"):
            warnings.append(f"{MARKET_LABELS.get(target, target)}無基本面資料，基本面因子不計入並已重新歸一化。")
    return build_payload(
        items,
        universe=market,
        source="live",
        warnings=warnings,
        limit=limit,
    )
