"""資產配置與再平衡：組合層級的跨市場權重與漂移判定。

**所有數字都由實際日線算出**：各市場以自選清單等權籃子建立指數（起點＝1），
再用目標權重組合成組合，逐日追蹤權重漂移；偏離超過門檻就判定需要再平衡。
不含交易成本與匯率換算，方法寫在回傳的 method 欄位，前端照實顯示。
"""
from __future__ import annotations

import time
from typing import Any

import numpy as np
import pandas as pd

from . import db
from .config import load_symbols
from .strategies import DISCLAIMER, Strategy

MARKET_LABEL = {"twse": "台股（上市・上櫃・ETF）", "us": "美股", "crypto": "加密貨幣"}


def _now_ms() -> int:
    return int(time.time() * 1000)


def _fmt_ts(ts: int) -> str:
    return pd.to_datetime(ts, unit="ms", utc=True).tz_convert("Asia/Taipei").strftime("%Y-%m-%d")


def _symbols_of(cfg: dict, market: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for item in cfg.get(market, []):
        symbol = item.get("code") if market in ("twse", "us") else item.get("symbol")
        if symbol:
            out.append((str(symbol), item.get("name") or str(symbol)))
    return out


def _load_market(cfg: dict, market: str, lookback: int) -> tuple[pd.DataFrame, list[str], list[str]]:
    """回傳（正規化收盤價 DataFrame、使用的代號、警告）。"""
    frames: dict[str, pd.Series] = {}
    warnings: list[str] = []
    for symbol, _name in _symbols_of(cfg, market):
        bars = db.get_candles(symbol, "1d", lookback)
        if len(bars) < 30:
            warnings.append(f"{symbol} 日線只有 {len(bars)} 根，未納入")
            continue
        series = pd.Series(
            {int(b["ts"]): float(b["close"]) for b in bars if b.get("close")},
            dtype="float64",
        ).sort_index()
        if series.empty or float(series.iloc[0]) <= 0:
            warnings.append(f"{symbol} 收盤價無效，未納入")
            continue
        # 各市場的日線時間戳不同（台股 00:00 台北、加密 00:00 UTC），
        # 先換算成「台北日曆日」再對齊，否則同一天會被當成兩天，日報酬就算錯。
        days = (
            pd.to_datetime(series.index, unit="ms", utc=True)
            .tz_convert("Asia/Taipei")
            .normalize()
        )
        naive = days.tz_localize(None) if days.tz is not None else days
        # 台北午夜 → 真正的 UTC 毫秒（減 8 小時），顯示時才會是當天 00:00
        series.index = naive.to_numpy().astype("datetime64[ms]").astype("int64") - 8 * 3600 * 1000
        series = series[~series.index.duplicated(keep="last")]
        if series.empty or float(series.iloc[0]) <= 0:
            warnings.append(f"{symbol} 收盤價無效，未納入")
            continue
        frames[symbol] = series / float(series.iloc[0])
    if not frames:
        return pd.DataFrame(), [], warnings
    df = pd.DataFrame(frames).sort_index().ffill()
    return df, list(frames), warnings


def build(strategy: Strategy, lookback: int = 180, rebalance_interval: int | None = None) -> dict:
    """建立組合快照與再平衡判定。"""
    cfg = load_symbols()
    params = strategy.params or {}
    target_raw: dict[str, float] = {
        str(k): float(v) for k, v in (params.get("weights") or {}).items()
    }
    threshold = float(params.get("drift", 0.05))
    interval = int(params.get("interval", 20)) if rebalance_interval is None else int(rebalance_interval)
    computed_at = _now_ms()

    base: dict[str, Any] = {
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "category": strategy.category,
        "scope": strategy.scope,
        "source": strategy.source,
        "symbol": "PORTFOLIO",
        "market": "portfolio",
        "interval": "1d",
        "computed_at": computed_at,
        "status": "not_available",
        "direction": "flat",
        "reason": "",
        "events": [],
        "values": {},
        "markets": [],
        "warnings": [],
        "method": (
            "各市場以自選清單等權籃子建立指數（區間第一根收盤＝1），"
            "以目標權重組合後逐日追蹤權重漂移；偏離 > 門檻即判定需再平衡。"
            "不含交易成本與匯率換算。"
        ),
        "disclaimer": DISCLAIMER,
    }

    if not target_raw:
        base["reason"] = "策略參數沒有目標權重（weights），無法建立組合。"
        return base

    market_frames: dict[str, pd.DataFrame] = {}
    warnings: list[str] = []
    for market in target_raw:
        frame, _used, warn = _load_market(cfg, market, lookback)
        warnings.extend([f"{MARKET_LABEL.get(market, market)}：{w}" for w in warn])
        if frame.empty or frame.shape[1] < 1:
            warnings.append(f"{MARKET_LABEL.get(market, market)}：沒有任何可用日線，已排除")
            continue
        market_frames[market] = frame

    if not market_frames:
        base["reason"] = "所有市場都沒有可用的日線資料，無法計算組合權重。"
        base["warnings"] = warnings
        return base

    # 只保留真的有資料的市場，目標權重重新歸一化（並在 warnings 說明）
    dropped = [m for m in target_raw if m not in market_frames]
    if dropped:
        warnings.append(
            "以下市場沒有資料，目標權重已按剩餘市場重新歸一化："
            + "、".join(MARKET_LABEL.get(m, m) for m in dropped)
        )
    total_target = sum(target_raw[m] for m in market_frames)
    if total_target <= 0:
        base["reason"] = "可用市場的目標權重總和為 0，無法建立組合。"
        base["warnings"] = warnings
        return base
    target = {m: target_raw[m] / total_target for m in market_frames}

    # 對齊所有市場的共同交易日（各市場假日不同，先 ffill 再取交集）
    combined = pd.DataFrame(
        {m: frame.mean(axis=1) for m, frame in market_frames.items()}
    ).sort_index().ffill().dropna()
    if len(combined) < 30:
        base["status"] = "insufficient_data"
        base["reason"] = f"共同交易日只有 {len(combined)} 天，不足以計算權重漂移（至少 30 天）。"
        base["warnings"] = warnings
        return base

    markets = list(combined.columns)
    index_matrix = combined.to_numpy(dtype=float)
    dates = [int(x) for x in combined.index]

    # --- 歷史模擬：逐日漂移，超標即調回目標 ---
    weights = np.array([target[m] for m in markets], dtype=float)
    value = 1.0
    curve: list[float] = []
    daily_returns: list[float] = []
    rebalances: list[dict] = []
    last_rebalance = 0
    for i in range(1, len(index_matrix)):
        rets = index_matrix[i] / index_matrix[i - 1] - 1.0
        day_return = float(np.dot(weights, rets))
        daily_returns.append(day_return)
        value *= 1.0 + day_return
        weights = weights * (1.0 + rets)
        total = float(weights.sum())
        if total > 0:
            weights = weights / total
        drift = weights - np.array([target[m] for m in markets])
        if float(np.max(np.abs(drift))) > threshold and (i - last_rebalance) >= interval:
            rebalances.append(
                {
                    "ts": dates[i],
                    "max_drift": float(np.max(np.abs(drift))),
                    "weights": {m: float(w) for m, w in zip(markets, weights)},
                }
            )
            weights = np.array([target[m] for m in markets], dtype=float)
            last_rebalance = i
        curve.append(value)

    peak = -np.inf
    max_dd = 0.0
    for point in curve:
        peak = max(peak, point)
        if peak > 0:
            max_dd = max(max_dd, (peak - point) / peak)

    # --- 目前權重（從區間起點持有到最新一天，不再平衡的漂移） ---
    ratios = {m: float(index_matrix[-1, j] / index_matrix[0, j]) for j, m in enumerate(markets)}
    raw_values = {m: target[m] * ratios[m] for m in markets}
    total_value = sum(raw_values.values())
    current = {m: (raw_values[m] / total_value if total_value else None) for m in markets}
    drift = {m: (current[m] - target[m]) for m in markets if current[m] is not None}
    breach = {m: d for m, d in drift.items() if abs(d) > threshold}

    market_rows = []
    for m in markets:
        frame = market_frames[m]
        market_rows.append(
            {
                "market": m,
                "label": MARKET_LABEL.get(m, m),
                "symbols": list(frame.columns),
                "symbol_count": int(frame.shape[1]),
                "target_weight": round(target[m], 6),
                "current_weight": round(current[m], 6) if current[m] is not None else None,
                "drift": round(drift[m], 6) if m in drift else None,
                "breach": bool(m in breach),
                "window_return": round(ratios[m] - 1.0, 6),
                # 建議調整（正＝加碼、負＝減碼），以組合價值百分比表示
                "suggested_trade": (
                    round(target[m] - current[m], 6) if current[m] is not None else None
                ),
            }
        )

    last_ts = dates[-1]
    if breach:
        parts = [
            f"{MARKET_LABEL.get(m, m)} 目前 {current[m]*100:.2f}%（目標 {target[m]*100:.2f}%，偏離 {drift[m]*100:+.2f} 個百分點）"
            for m in sorted(breach, key=lambda x: -abs(drift[x]))
        ]
        reason = (
            f"{_fmt_ts(last_ts)} 收盤："
            + "；".join(parts)
            + f"。偏離超過門檻 {threshold*100:.1f} 個百分點 → 需要再平衡回目標權重。"
        )
        status = "signal"
    else:
        worst = max(drift, key=lambda m: abs(drift[m])) if drift else None
        reason = (
            f"{_fmt_ts(last_ts)} 收盤："
            + (
                f"最大偏離為 {MARKET_LABEL.get(worst, worst)} {drift[worst]*100:+.2f} 個百分點"
                if worst
                else "沒有可用的權重"
            )
            + f"，未超過門檻 {threshold*100:.1f} 個百分點 → 不需要再平衡。"
        )
        status = "flat"

    events = [
        {
            "ts": row["ts"],
            "side": "rebalance",
            "label": "再平衡",
            "reason": (
                f"{_fmt_ts(row['ts'])} 最大偏離 {row['max_drift']*100:.2f} 個百分點，"
                f"超過門檻 {threshold*100:.1f} → 調回目標權重"
            ),
            "values": {"max_drift": row["max_drift"], "weights": row["weights"]},
        }
        for row in rebalances
    ]

    base.update(
        {
            "status": status,
            "direction": "flat",
            "reason": reason,
            "ts": last_ts,
            "data_ts": last_ts,
            "data_from": dates[0],
            "data_to": last_ts,
            "bars_used": len(dates),
            "events": events,
            "markets": market_rows,
            "warnings": warnings,
            "values": {
                "target_weights": {m: round(target[m], 6) for m in markets},
                "current_weights": {
                    m: round(current[m], 6) for m in markets if current[m] is not None
                },
                "drift": {m: round(d, 6) for m, d in drift.items()},
                "drift_threshold": threshold,
                "rebalance_interval": interval,
                "rebalance_count": len(rebalances),
                "portfolio_return": round(value - 1.0, 6),
                "max_drawdown": round(max_dd, 6),
                "window_bars": len(dates),
                "window_from": dates[0],
                "window_to": last_ts,
                "lookback": lookback,
                # 逐日投組報酬（已扣掉再平衡當日的調回效果），供回測統計使用
                "daily_returns": daily_returns,
            },
        }
    )
    return base


def backtest(strategy: Strategy, lookback: int = 260) -> dict:
    """組合層級的回測統計：直接用 build() 的實際模擬結果換算，不另外造數字。

    與個股回測不同的是：這裡沒有「進場／出場交易」，只有依門檻調回權重的
    再平衡次數；因此勝率等單筆交易指標回 None（無法計算），不填 0。
    """
    snapshot = build(strategy, lookback=lookback)
    values = snapshot.get("values") or {}
    returns = [float(x) for x in values.get("daily_returns") or []]
    computed_at = _now_ms()
    base = {
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "category": strategy.category,
        "source": strategy.source,
        "status": snapshot.get("status"),
        "computed_at": computed_at,
        "bars_used": snapshot.get("bars_used"),
        "data_from": snapshot.get("data_from"),
        "data_to": snapshot.get("data_to"),
        "bars_per_year": 252,
        "note": (
            "組合模擬：各市場等權籃子、依門檻調回目標權重；不含手續費、稅與匯率換算（毛額）。"
        ),
        "disclaimer": DISCLAIMER,
    }
    if snapshot.get("status") in ("not_available", "insufficient_data") or not returns:
        base["reason"] = snapshot.get("reason") or "組合資料不足，無法回測。"
        return base

    mean = float(np.mean(returns))
    std = float(np.std(returns, ddof=1)) if len(returns) > 1 else 0.0
    sharpe = (mean / std * float(np.sqrt(252))) if std > 0 else None
    downside = [r for r in returns if r < 0]
    downside_std = float(np.std(downside, ddof=1)) if len(downside) > 1 else 0.0
    sortino = (mean / downside_std * float(np.sqrt(252))) if downside_std > 0 else None
    total_return = float(values.get("portfolio_return") or 0.0)
    max_drawdown = float(values.get("max_drawdown") or 0.0)
    years = max(len(returns), 1) / 252.0
    cagr = None
    if years > 0 and total_return > -1.0:
        cagr = float((1.0 + total_return) ** (1.0 / years) - 1.0)
    base.update(
        {
            "total_return": total_return,
            "cagr": cagr,
            "sharpe": sharpe,
            "sortino": sortino,
            "max_drawdown": -abs(max_drawdown),
            "volatility": float(np.std(returns, ddof=1) * np.sqrt(252)) if std > 0 else None,
            "trade_count": int(values.get("rebalance_count") or 0),
            "win_rate": None,
            "avg_trade_return": None,
            "trades": [],
            "position": {"open": False, "mode": "portfolio"},
            "has_open_position": False,
            "realized_return": None,
            "unrealized_return": None,
            "reason": (
                f"以 {len(returns)} 個交易日的實際日線模擬組合，"
                f"期間共再平衡 {int(values.get('rebalance_count') or 0)} 次；"
                "沒有單筆進出場交易，勝率不適用。"
            ),
        }
    )
    return base

