"""價值與殖利率策略：用實際基本面快照做橫斷面判斷。

規則是靜態的（strategies.py），但**本益比、殖利率、同儕中位數、訊號全部來自
資料庫裡的基本面快照**（providers/fundamentals.py 抓到後由排程寫入）。
沒有任何基本面資料時回 not_available 並說明缺少什麼，不以 0 或估計值代替。
"""
from __future__ import annotations

import statistics
import time
from typing import Any

import pandas as pd

from . import db
from .strategies import DISCLAIMER, Strategy

MARKET_LABEL = {"twse": "台股（上市・上櫃・ETF）", "us": "美股"}


def _now_ms() -> int:
    return int(time.time() * 1000)


def peer_rows(market: str) -> list[dict]:
    """同市場自選清單裡有本益比資料的標的（原始快照）。"""
    return [row for row in db.list_fundamentals(market) if row.get("pe") is not None]


def snapshot(market: str) -> dict:
    """回傳同市場的基本面橫斷面：中位數、有效樣本數、逐檔數值。

    中位數只納入本益比為正的值（虧損股無法用本益比排序）。
    """
    rows = db.list_fundamentals(market)
    valid_pe = [float(r["pe"]) for r in rows if r.get("pe") is not None and float(r["pe"]) > 0]
    valid_yield = [
        float(r["dividend_yield"]) for r in rows if r.get("dividend_yield") is not None
    ]
    items = []
    for row in rows:
        pe = row.get("pe")
        items.append(
            {
                "symbol": row["symbol"],
                "name": row.get("name"),
                "pe": pe,
                "dividend_yield": row.get("dividend_yield"),
                "pb": row.get("pb"),
                "as_of": row.get("as_of"),
                "source": row.get("source"),
                # 相對同市場中位數的位置：負值＝比中位數便宜
                "pe_vs_median_pct": (
                    round((float(pe) / statistics.median(valid_pe) - 1.0) * 100.0, 2)
                    if pe is not None and valid_pe and float(pe) > 0
                    else None
                ),
            }
        )
    items.sort(key=lambda row: (row["pe"] is None, row["pe"] if row["pe"] is not None else 0))
    return {
        "market": market,
        "market_label": MARKET_LABEL.get(market, market),
        "count": len(rows),
        "pe_sample": len(valid_pe),
        "median_pe": round(statistics.median(valid_pe), 4) if valid_pe else None,
        "median_dividend_yield": (
            round(statistics.median(valid_yield), 4) if valid_yield else None
        ),
        "items": items,
    }


def evaluate(strategy: Strategy, symbol: str, market: str, df: pd.DataFrame | None = None) -> dict:
    """算出這個標的目前的價值／殖利率判定，形狀與 engine.evaluate 一致。"""
    computed_at = _now_ms()
    base: dict[str, Any] = {
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "category": strategy.category,
        "source": strategy.source,
        "computed_at": computed_at,
        "bars_used": int(len(df)) if df is not None else 0,
        "data_from": int(df["ts"].iloc[0]) if df is not None and len(df) else None,
        "data_to": int(df["ts"].iloc[-1]) if df is not None and len(df) else None,
        "data_ts": int(df["ts"].iloc[-1]) if df is not None and len(df) else None,
        "ts": None,
        "events": [],
        "values": {},
        "status": "not_available",
        "direction": "flat",
        "reason": "",
        "disclaimer": DISCLAIMER,
    }

    if market not in ("twse", "us"):
        base["reason"] = "價值與殖利率策略需要本益比與股息殖利率，目前只支援台股與美股。"
        return base

    row = db.get_fundamentals(symbol)
    snap = snapshot(market)
    threshold = float((strategy.params or {}).get("dividend_yield", 0.04)) * 100.0
    base["values"] = {
        "pe": row.get("pe") if row else None,
        "dividend_yield": row.get("dividend_yield") if row else None,
        "pb": row.get("pb") if row else None,
        "as_of": row.get("as_of") if row else None,
        "source": row.get("source") if row else None,
        "peer_median_pe": snap["median_pe"],
        "pe_sample": snap["pe_sample"],
        "yield_threshold_percent": round(threshold, 4),
        "peer_count": snap["count"],
    }

    if not row:
        base["reason"] = (
            f"本機尚未取得 {symbol} 的基本面資料（本益比／股息殖利率）。"
            f"來源為 {('TWSE OpenAPI BWIBBU_ALL' if market == 'twse' else 'yfinance')}，"
            "排程每 6 小時抓一次；請確認後端已啟動並完成一次抓取。"
        )
        return base
    if row.get("pe") is None and row.get("dividend_yield") is None:
        base["reason"] = (
            f"{symbol} 的快照（{row.get('as_of') or '日期未知'}）沒有本益比也沒有殖利率，"
            "無法判斷；不以預設值代替。"
        )
        return base
    if snap["pe_sample"] < 2 or snap["median_pe"] is None:
        base["status"] = "insufficient_data"
        base["reason"] = (
            f"同市場自選清單只有 {snap['pe_sample']} 檔有正的本益比，無法算中位數做比較。"
        )
        return base

    pe = row.get("pe")
    dividend_yield = row.get("dividend_yield")
    median_pe = snap["median_pe"]
    cheap = pe is not None and float(pe) > 0 and float(pe) < median_pe
    high_yield = dividend_yield is not None and float(dividend_yield) >= threshold
    entry = cheap and high_yield

    as_of = row.get("as_of") or "日期未知"
    pe_text = f"{float(pe):.2f}" if pe is not None else "無"
    yield_text = f"{float(dividend_yield):.2f}%" if dividend_yield is not None else "無"
    parts = [
        f"{symbol} 於 {as_of} 的本益比 {pe_text}（同市場 {snap['pe_sample']} 檔中位數 {median_pe:.2f}）",
        f"股息殖利率 {yield_text}（門檻 {threshold:.2f}%）",
    ]
    reason = "；".join(parts)
    if entry:
        reason += "；本益比低於中位數且殖利率達門檻 → 符合價值條件。"
    elif not cheap and not high_yield:
        reason += "；本益比未低於中位數、殖利率也未達門檻 → 不符合。"
    elif not cheap:
        reason += "；本益比未低於同市場中位數 → 不符合（貴）。"
    else:
        reason += "；殖利率未達門檻 → 不符合。"

    base["status"] = "signal" if entry else "flat"
    base["direction"] = "long" if entry else "flat"
    base["reason"] = reason
    if entry and df is not None and len(df):
        ts = int(df["ts"].iloc[-1])
        base["ts"] = ts
        base["events"] = [
            {
                "ts": ts,
                "price": float(df["close"].iloc[-1]),
                "side": "buy",
                "label": "價值條件成立",
                "reason": reason,
                "values": base["values"],
            }
        ]
    return base


def watchlist_table(market: str) -> dict:
    """CLI／MCP／API 共用的橫斷面表格。"""
    return {
        **snapshot(market),
        "computed_at": _now_ms(),
        "disclaimer": DISCLAIMER,
    }
