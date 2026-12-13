"""參數測試：同一策略不同參數並排比較。

每個參數組合都跑一次完整回測（實際 K 線、同一套成交規則），
所以數字全部由歷史資料算出，沒有任何預先寫好的範例值。
"""
from __future__ import annotations

import time
from dataclasses import replace

from . import backtest


def sweep(
    strategy,
    df,
    interval: str,
    param: str,
    values: list,
    base_params: dict | None = None,
) -> list[dict]:
    """掃描一個參數的多組取值，回傳每一組的實際回測結果。"""
    if param not in (strategy.params or {}):
        raise KeyError(param)
    rows: list[dict] = []
    for raw in values:
        try:
            value = float(raw)
        except (TypeError, ValueError):
            continue
        params = {**(strategy.params or {}), **(base_params or {}), param: value}
        if all(float(v).is_integer() for v in params.values()):
            params = {k: int(v) for k, v in params.items()}
        try:
            trial = replace(strategy, params=params)
            result = backtest.run(trial, df, interval)
        except Exception as exc:  # noqa: BLE001
            rows.append(
                {
                    "params": params,
                    "status": "error",
                    "reason": f"{type(exc).__name__}: {exc}",
                    "total_return": None,
                    "cagr": None,
                    "sharpe": None,
                    "max_drawdown": None,
                    "win_rate": None,
                    "trade_count": None,
                }
            )
            continue
        rows.append(
            {
                "params": params,
                "status": result.get("status", "ok"),
                "reason": result.get("reason"),
                "total_return": result.get("total_return"),
                "cagr": result.get("cagr"),
                "sharpe": result.get("sharpe"),
                "max_drawdown": result.get("max_drawdown"),
                "win_rate": result.get("win_rate"),
                "trade_count": result.get("trade_count"),
            }
        )
    return rows
