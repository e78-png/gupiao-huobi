"""虛擬交易（紙上交易模擬）。

- 帳戶、委託、持倉存本機 SQLite（靜態版改由前端 localStorage 模擬同一形狀）。
- 價格一律取本機快取的最新報價：市價單依買一／賣一（有委託簿時）或最新價成交，
  限價單達價才成交；無部分成交、無滑價、無融資融券。排程器會定期撮合掛單。
- 這是模擬，不連任何券商、不送真實委託、不構成投資建議。
"""
from __future__ import annotations

import math
import secrets
import threading
import time
from typing import Any

from . import db, query

DISCLAIMER = "虛擬交易模擬，不連券商、不下真實委託；輔助學習與策略測試，非投資建議。"

DEFAULT_TWD = 1_000_000.0
DEFAULT_USD = 30_000.0
MIN_TWD = 1_000.0
MAX_TWD = 1_000_000_000.0
MIN_USD = 0.0
MAX_USD = 100_000_000.0

_LOCK = threading.RLock()

# 各市場交易規則（費率為公開常見值，實際仍以券商為準）
RULES: dict[str, dict[str, Any]] = {
    "twse": {
        "label": "台股",
        "currency": "TWD",
        "unit": "股（1 張＝1,000 股，可零股交易）",
        "fee_rate": 0.001425,
        "min_fee": 20.0,
        "sell_tax_rate": 0.003,
        "description": "手續費 0.1425%（買賣皆收，最低 NT$20）；證交稅 0.3%（賣出）。",
    },
    "us": {
        "label": "美股",
        "currency": "USD",
        "unit": "股（整股）",
        "fee_rate": 0.0,
        "min_fee": 0.0,
        "sell_tax_rate": 0.0,
        "sell_reg_fee_rate": 0.0000278,
        "sell_taf_per_share": 0.000166,
        "sell_taf_min": 0.01,
        "sell_taf_max": 8.30,
        "description": "零佣金；賣出收 SEC 規費 0.00278% ＋ FINRA TAF 每股 $0.000166（最低 $0.01、最高 $8.30）。",
    },
    "crypto": {
        "label": "加密貨幣",
        "currency": "USD",
        "unit": "單位（可小數，最多 6 位）",
        "fee_rate": 0.001,
        "min_fee": 0.0,
        "sell_tax_rate": 0.0,
        "description": "現貨手續費 0.1%（買賣皆收）。",
    },
    "gold": {
        "label": "黃金",
        "currency": "USD",
        "unit": "單位（可小數，最多 6 位）",
        "fee_rate": 0.001,
        "min_fee": 0.0,
        "sell_tax_rate": 0.0,
        "description": "比照加密現貨手續費 0.1%（買賣皆收）。",
    },
}

EPS = 1e-9


class PaperError(Exception):
    def __init__(self, message: str, kind: str = "invalid_argument") -> None:
        super().__init__(message)
        self.message = message
        self.kind = kind


def _r(value: float, digits: int = 2) -> float:
    return round(float(value) + 0.0, digits)


def _now() -> int:
    return int(time.time() * 1000)


def _ensure_account() -> dict:
    account = db.paper_get_account()
    if not account:
        account = db.paper_reset_account(DEFAULT_TWD, DEFAULT_USD)
    return account


def _rules(market: str) -> dict[str, Any]:
    return RULES.get(market) or RULES["crypto"]


def _fee_breakdown(market: str, side: str, gross: float, quantity: float) -> tuple[float, float]:
    """回傳 (手續費, 稅費)，幣別為該市場計價幣。"""
    rule = _rules(market)
    fee = 0.0
    order_fee = gross * float(rule.get("fee_rate") or 0)
    if order_fee > 0:
        fee += max(order_fee, float(rule.get("min_fee") or 0))
    tax = 0.0
    if side == "sell":
        tax = gross * float(rule.get("sell_tax_rate") or 0)
        reg_rate = float(rule.get("sell_reg_fee_rate") or 0)
        if reg_rate:
            fee += gross * reg_rate + min(
                float(rule.get("sell_taf_max") or 0),
                max(float(rule.get("sell_taf_min") or 0), quantity * float(rule.get("sell_taf_per_share") or 0)),
            )
    return _r(fee), _r(tax)


def _quote_row(symbol: str) -> dict | None:
    row = db.get_quote(symbol)
    if not row:
        return None
    return query.public_quote(row)


def _resolve(payload: dict) -> tuple[str, str, str, dict[str, Any], str]:
    raw_symbol = str(payload.get("symbol") or "").strip()
    if not raw_symbol:
        raise PaperError("請選擇標的（symbol 不可為空）")
    try:
        market = query.market_of(raw_symbol)
        symbol = query.canonical_symbol(raw_symbol)
    except query.QueryError as err:
        raise PaperError(err.message)
    rule = _rules(market)
    return symbol, market, rule["currency"], rule, raw_symbol


def _parse_number(raw: Any, label: str) -> float:
    try:
        value = float(raw)
    except (TypeError, ValueError):
        raise PaperError(f"{label}必須是數字")
    if not math.isfinite(value):
        raise PaperError(f"{label}必須是有限數字")
    return value


def _clean_quantity(market: str, raw: Any) -> float:
    qty = _parse_number(raw, "數量")
    if qty <= 0:
        raise PaperError("數量必須大於 0")
    if market in ("twse", "us"):
        if abs(qty - round(qty)) > 1e-6:
            raise PaperError("台股／美股數量必須是整股（整數）")
        qty = float(round(qty))
        if qty > 1_000_000_000:
            raise PaperError("數量過大")
        return qty
    qty = _r(qty, 6)
    if qty < 0.000001:
        raise PaperError("加密／黃金數量最少 0.000001 單位")
    return qty


def _available_cash(account: dict, currency: str, pending: list[dict]) -> float:
    cash = float(account["cash_twd"] if currency == "TWD" else account["cash_usd"])
    reserved = 0.0
    for order in pending:
        if order["status"] != "pending" or order["side"] != "buy" or order["currency"] != currency:
            continue
        price = float(order.get("limit_price") or 0)
        gross = price * float(order["quantity"])
        fee, _ = _fee_breakdown(order["market"], "buy", gross, float(order["quantity"]))
        reserved += gross + fee
    return cash - reserved


def _pending_sell_qty(pending: list[dict], symbol: str, strategy: str) -> float:
    total = 0.0
    for order in pending:
        if (
            order["status"] == "pending"
            and order["side"] == "sell"
            and order["symbol"] == symbol
            and (order.get("strategy") or "") == strategy
        ):
            total += float(order["quantity"])
    return total


def _strategy_meta(payload: dict) -> tuple[str, str]:
    strategy = str(payload.get("strategy") or "").strip()[:60]
    name = str(payload.get("strategy_name") or "").strip()[:80]
    if strategy:
        try:
            from .strategies import BY_ID

            known = BY_ID.get(strategy)
            if known:
                name = known.name_zh
        except Exception:  # noqa: BLE001
            pass
    if not strategy:
        name = "手動下單"
    elif not name:
        name = strategy
    return strategy, name


def _validate_reset(payload: dict) -> tuple[float, float]:
    twd_raw = payload.get("initial_twd", DEFAULT_TWD)
    usd_raw = payload.get("initial_usd", DEFAULT_USD)
    twd = _parse_number(twd_raw, "初始台幣現金")
    usd = _parse_number(usd_raw, "初始美元現金")
    if twd < MIN_TWD or twd > MAX_TWD:
        raise PaperError(f"初始台幣現金需介於 {MIN_TWD:,.0f} ～ {MAX_TWD:,.0f}")
    if usd < MIN_USD or usd > MAX_USD:
        raise PaperError(f"初始美元現金需介於 {MIN_USD:,.0f} ～ {MAX_USD:,.0f}")
    return _r(twd, 2), _r(usd, 2)


def reset_account(payload: dict | None = None) -> dict:
    payload = payload or {}
    twd, usd = _validate_reset(payload)
    with _LOCK:
        db.paper_reset_account(twd, usd)
        return get_payload()


def place_order(payload: dict) -> dict:
    with _LOCK:
        account = _ensure_account()
        pending = [o for o in db.paper_list_orders(500) if o["status"] == "pending"]
        symbol, market, currency, rule, _raw = _resolve(payload)

        side = str(payload.get("side") or "").strip().lower()
        if side not in ("buy", "sell"):
            raise PaperError("買賣方向必須是 buy（買進）或 sell（賣出）")
        order_type = str(payload.get("order_type") or "market").strip().lower()
        if order_type not in ("market", "limit"):
            raise PaperError("委託類型必須是 market（市價）或 limit（限價）")
        quantity = _clean_quantity(market, payload.get("quantity"))
        strategy, strategy_name = _strategy_meta(payload)

        limit_price: float | None = None
        if order_type == "limit":
            limit_price = _parse_number(payload.get("limit_price"), "限價")
            if limit_price <= 0:
                raise PaperError("限價必須大於 0")
            limit_price = _r(limit_price, 8)

        try:
            quote = query.get_quote(symbol)
        except query.QueryError as err:
            raise PaperError(err.message, kind=err.kind)
        price = quote.get("price")
        if price is None or not isinstance(price, (int, float)) or price <= 0:
            raise PaperError(f"{symbol} 目前沒有可用報價，無法下單")
        order_book = quote.get("order_book") or {}
        best_ask = order_book.get("best_ask")
        best_bid = order_book.get("best_bid")

        name = quote.get("name") or symbol
        if market == "crypto" and name == symbol:
            name = symbol

        now = _now()
        order_id = f"P{now}{secrets.token_hex(3).upper()}"
        order: dict[str, Any] = {
            "id": order_id,
            "ts": now,
            "updated_at": now,
            "market": market,
            "symbol": symbol,
            "name": name,
            "side": side,
            "order_type": order_type,
            "quantity": quantity,
            "limit_price": limit_price,
            "status": "pending",
            "filled_price": None,
            "filled_qty": 0.0,
            "gross": None,
            "fee": 0.0,
            "tax": 0.0,
            "currency": currency,
            "strategy": strategy,
            "strategy_name": strategy_name,
            "realized_pnl": None,
            "note": None,
            "quote_price": float(price),
            "quote_ts": quote.get("ts"),
            "quote_source": quote.get("source"),
            "quote_as_of": quote.get("as_of"),
        }

        # ---- 限價單：先檢查資金／庫存，達價立刻成交，否則掛單 ----
        if order_type == "limit":
            assert limit_price is not None
            if side == "buy":
                gross = _r(limit_price * quantity)
                fee, _ = _fee_breakdown(market, "buy", gross, quantity)
                available = _available_cash(account, currency, pending)
                if gross + fee > available + 0.005:
                    raise PaperError(
                        f"可用{currency}餘額不足：需要 {gross + fee:,.2f}，可用 {available:,.2f}"
                        "（含掛單保留）",
                        kind="insufficient_funds",
                    )
            else:
                position = db.paper_get_position(symbol, strategy)
                held = float(position["quantity"]) if position else 0.0
                available_qty = held - _pending_sell_qty(pending, symbol, strategy)
                if quantity > available_qty + EPS:
                    raise PaperError(
                        f"可賣數量不足：{symbol}（策略：{strategy_name}）持有 {held:g}，"
                        f"可賣 {max(0.0, available_qty):g}",
                        kind="insufficient_position",
                    )
            trigger = None
            if side == "buy":
                trigger = best_ask if isinstance(best_ask, (int, float)) and best_ask > 0 else float(price)
                marketable = trigger <= limit_price + EPS
            else:
                trigger = best_bid if isinstance(best_bid, (int, float)) and best_bid > 0 else float(price)
                marketable = trigger >= limit_price - EPS
            if not marketable:
                order["status"] = "pending"
                order["note"] = (
                    f"限價{'買進' if side == 'buy' else '賣出'}掛單："
                    f"{'最新賣價 ≤ 限價' if side == 'buy' else '最新買價 ≥ 限價'}時自動成交"
                    "（背景每 10 秒檢查）"
                )
                saved = db.paper_insert_order(order)
                result = get_payload()
                result["order"] = saved
                result["message"] = f"已掛單：{name}（{symbol}）{side == 'buy' and '買進' or '賣出'} {quantity:g} @ {limit_price:g}"
                return result
            fill_price = float(trigger)
        else:
            # ---- 市價單：先檢查可用資金／庫存 ----
            fill_price = float(
                (best_ask if side == "buy" and isinstance(best_ask, (int, float)) and best_ask > 0
                 else best_bid if side == "sell" and isinstance(best_bid, (int, float)) and best_bid > 0
                 else price)
            )
            if side == "buy":
                gross = _r(fill_price * quantity)
                fee, _ = _fee_breakdown(market, "buy", gross, quantity)
                available = _available_cash(account, currency, pending)
                if gross + fee > available + 0.005:
                    raise PaperError(
                        f"可用{currency}餘額不足：需要 {gross + fee:,.2f}，可用 {available:,.2f}"
                        "（含掛單保留）",
                        kind="insufficient_funds",
                    )
            else:
                position = db.paper_get_position(symbol, strategy)
                held = float(position["quantity"]) if position else 0.0
                available_qty = held - _pending_sell_qty(pending, symbol, strategy)
                if quantity > available_qty + EPS:
                    raise PaperError(
                        f"可賣數量不足：{symbol}（策略：{strategy_name}）持有 {held:g}，"
                        f"可賣 {max(0.0, available_qty):g}",
                        kind="insufficient_position",
                    )

        saved = db.paper_insert_order(order)
        try:
            filled = _execute_fill(saved, fill_price, quote, strategy_name)
        except PaperError:
            db.paper_update_order(order_id, {"status": "rejected", "updated_at": _now(), "note": "下單失敗"})
            raise
        result = get_payload()
        result["order"] = filled
        result["message"] = (
            f"已成交：{name}（{symbol}）{side == 'buy' and '買進' or '賣出'} "
            f"{quantity:g} @ {fill_price:g} {currency}"
        )
        return result


def _execute_fill(order: dict, price: float, quote: dict, strategy_name: str | None = None) -> dict:
    symbol = order["symbol"]
    market = order["market"]
    side = order["side"]
    quantity = float(order["quantity"])
    currency = order["currency"]
    strategy = order.get("strategy") or ""
    now = _now()
    price = round(float(price), 8)
    gross = _r(price * quantity)
    fee, tax = _fee_breakdown(market, side, gross, quantity)
    fields: dict[str, Any] = {
        "filled_price": price,
        "filled_qty": quantity,
        "gross": gross,
        "fee": fee,
        "tax": tax,
        "updated_at": now,
        "quote_price": float(quote.get("price")) if quote.get("price") is not None else None,
        "quote_ts": quote.get("ts"),
        "quote_source": quote.get("source"),
        "quote_as_of": quote.get("as_of"),
    }
    name = order.get("name") or quote.get("name") or symbol

    if side == "buy":
        total = _r(gross + fee)
        account = _ensure_account()
        cash = float(account["cash_twd"] if currency == "TWD" else account["cash_usd"])
        if total > cash + 0.005:
            raise PaperError(
                f"可用{currency}餘額不足：需要 {total:,.2f}，餘額 {cash:,.2f}",
                kind="insufficient_funds",
            )
        if currency == "TWD":
            db.paper_adjust_cash(twd_delta=-total)
        else:
            db.paper_adjust_cash(usd_delta=-total)
        position = db.paper_get_position(symbol, strategy)
        old_qty = float(position["quantity"]) if position else 0.0
        old_avg = float(position["avg_cost"]) if position else 0.0
        new_qty = old_qty + quantity
        new_avg = ((old_avg * old_qty) + total) / new_qty if new_qty > EPS else 0.0
        db.paper_upsert_position(
            {
                "symbol": symbol,
                "strategy": strategy,
                "market": market,
                "name": name,
                "currency": currency,
                "quantity": round(new_qty, 6),
                "avg_cost": round(new_avg, 8),
                "realized_pnl": float(position.get("realized_pnl") or 0.0) if position else 0.0,
                "opened_at": int(position["opened_at"]) if position else now,
            }
        )
        fields.update({"status": "filled", "realized_pnl": None, "note": "市價成交" if order["order_type"] == "market" else "限價達價成交"})
    else:
        position = db.paper_get_position(symbol, strategy)
        held = float(position["quantity"]) if position else 0.0
        if not position or quantity > held + EPS:
            raise PaperError(
                f"可賣數量不足：{symbol}（策略：{strategy_name or strategy or '手動下單'}）持有 {held:g}",
                kind="insufficient_position",
            )
        proceeds = _r(gross - fee - tax)
        if currency == "TWD":
            db.paper_adjust_cash(twd_delta=proceeds)
        else:
            db.paper_adjust_cash(usd_delta=proceeds)
        avg_cost = float(position["avg_cost"])
        realized = _r((price - avg_cost) * quantity - fee - tax)
        remaining = held - quantity
        realized_total = round(float(position.get("realized_pnl") or 0.0) + realized, 2)
        if remaining <= 1e-6:
            db.paper_delete_position(symbol, strategy)
        else:
            db.paper_upsert_position(
                {
                    "symbol": symbol,
                    "strategy": strategy,
                    "market": market,
                    "name": name,
                    "currency": currency,
                    "quantity": round(remaining, 6),
                    "avg_cost": avg_cost,
                    "realized_pnl": realized_total,
                    "opened_at": int(position.get("opened_at") or now),
                }
            )
        fields.update(
            {
                "status": "filled",
                "realized_pnl": realized,
                "note": "市價成交" if order["order_type"] == "market" else "限價達價成交",
            }
        )

    return db.paper_update_order(order["id"], fields) or {}


def cancel_order(order_id: str) -> dict:
    with _LOCK:
        order = db.paper_get_order(order_id)
        if not order:
            raise PaperError("找不到這筆委託", kind="not_found")
        if order["status"] != "pending":
            raise PaperError("只有掛單中的委託可以取消")
        db.paper_update_order(
            order_id,
            {"status": "cancelled", "updated_at": _now(), "note": "使用者取消"},
        )
        result = get_payload()
        result["order"] = db.paper_get_order(order_id)
        result["message"] = "已取消委託，保留的資金／庫存已釋放"
        return result


def match_pending() -> int:
    """撮合掛單：由排程器定期呼叫；回傳本次成交筆數。"""
    filled_count = 0
    with _LOCK:
        pending = [o for o in db.paper_list_orders(500) if o["status"] == "pending"]
        if not pending:
            return 0
        for order in pending:
            quote = _quote_row(order["symbol"])
            if not quote:
                continue
            price = quote.get("price")
            if not isinstance(price, (int, float)) or price <= 0:
                continue
            order_book = quote.get("order_book") or {}
            limit_price = float(order.get("limit_price") or 0)
            if order["side"] == "buy":
                best_ask = order_book.get("best_ask")
                trigger = best_ask if isinstance(best_ask, (int, float)) and best_ask > 0 else float(price)
                if trigger > limit_price + EPS:
                    continue
                fill_price = float(trigger)
            else:
                best_bid = order_book.get("best_bid")
                trigger = best_bid if isinstance(best_bid, (int, float)) and best_bid > 0 else float(price)
                if trigger < limit_price - EPS:
                    continue
                fill_price = float(trigger)
            try:
                _execute_fill(order, fill_price, quote)
                filled_count += 1
            except PaperError as err:
                db.paper_update_order(
                    order["id"],
                    {"status": "rejected", "updated_at": _now(), "note": "撮合失敗：" + err.message},
                )
    return filled_count


def _fx() -> dict[str, Any]:
    rows = db.list_global_flow("DEXTAUS", 1)
    if not rows:
        return {"usd_twd": None, "point": None, "source": "FRED DEXTAUS（美元／台幣）"}
    row = rows[0]
    value = row.get("value")
    rate = float(value) if isinstance(value, (int, float)) and value > 0 else None
    return {"usd_twd": rate, "point": row.get("point"), "source": "FRED DEXTAUS（美元／台幣）"}


def _round_money(value: float | None, digits: int = 2) -> float | None:
    return None if value is None else round(float(value), digits)


def _convert(value: float | None, currency: str, fx_rate: float | None) -> float | None:
    if value is None:
        return None
    if currency == "TWD":
        return round(value, 2)
    if fx_rate is None:
        return None
    return round(value * fx_rate, 2)


def get_payload() -> dict:
    with _LOCK:
        account = _ensure_account()
        fx = _fx()
        fx_rate = fx["usd_twd"]
        orders = db.paper_list_orders(500)
        pending = [o for o in orders if o["status"] == "pending"]
        positions_raw = db.paper_list_positions()

        reserved_twd = 0.0
        reserved_usd = 0.0
        for order in pending:
            if order["side"] != "buy":
                continue
            price = float(order.get("limit_price") or 0)
            gross = price * float(order["quantity"])
            fee, _ = _fee_breakdown(order["market"], "buy", gross, float(order["quantity"]))
            if order["currency"] == "TWD":
                reserved_twd += gross + fee
            else:
                reserved_usd += gross + fee

        positions: list[dict] = []
        missing_quotes: list[str] = []
        mv_twd = mv_usd = 0.0
        up_twd = up_usd = 0.0
        for row in positions_raw:
            qty = float(row["quantity"])
            if qty <= EPS:
                continue
            quote = _quote_row(row["symbol"])
            price = None
            if quote and isinstance(quote.get("price"), (int, float)) and quote["price"] > 0:
                price = float(quote["price"])
            else:
                missing_quotes.append(row["symbol"])
            avg_cost = float(row["avg_cost"])
            cost_basis = qty * avg_cost
            market_value = qty * price if price is not None else None
            unrealized = market_value - cost_basis if market_value is not None else None
            if market_value is not None:
                if row["currency"] == "TWD":
                    mv_twd += market_value
                    up_twd += unrealized or 0.0
                else:
                    mv_usd += market_value
                    up_usd += unrealized or 0.0
            positions.append(
                {
                    "symbol": row["symbol"],
                    "name": row.get("name") or row["symbol"],
                    "market": row["market"],
                    "strategy": row.get("strategy") or "",
                    "strategy_name": "",
                    "currency": row["currency"],
                    "quantity": qty,
                    "avg_cost": round(avg_cost, 6),
                    "price": price,
                    "cost_basis": _round_money(cost_basis),
                    "market_value": _round_money(market_value),
                    "unrealized_pnl": _round_money(unrealized),
                    "unrealized_pct": round(unrealized / cost_basis, 6) if unrealized is not None and cost_basis > EPS else None,
                    "realized_pnl": round(float(row.get("realized_pnl") or 0.0), 2),
                    "quote_as_of": quote.get("as_of") if quote else None,
                    "quote_source": quote.get("source") if quote else None,
                    "delayed": bool(quote.get("delayed")) if quote else False,
                    "change_pct": quote.get("change_pct") if quote else None,
                }
            )

        # 策略名稱對照（positions／orders 以 strategy id 儲存）
        strategy_names: dict[str, str] = {}
        try:
            from .strategies import BY_ID

            for sid, strategy in BY_ID.items():
                strategy_names[sid] = strategy.name_zh
        except Exception:  # noqa: BLE001
            pass
        for order in orders:
            sid = order.get("strategy") or ""
            if sid and order.get("strategy_name") and sid not in strategy_names:
                strategy_names[sid] = order["strategy_name"]
        for position in positions:
            sid = position["strategy"]
            position["strategy_name"] = strategy_names.get(sid) or ("手動下單" if not sid else sid)

        realized_twd = realized_usd = fees_twd = fees_usd = taxes_twd = taxes_usd = 0.0
        stats: dict[str, dict[str, Any]] = {}

        def bucket(key: str) -> dict[str, Any]:
            if key not in stats:
                stats[key] = {
                    "strategy": key,
                    "name": "手動下單" if not key else strategy_names.get(key, key),
                    "buys": 0,
                    "sells": 0,
                    "filled_orders": 0,
                    "pending_orders": 0,
                    "open_positions": 0,
                    "fees_twd": 0.0,
                    "fees_usd": 0.0,
                    "taxes_twd": 0.0,
                    "taxes_usd": 0.0,
                    "realized_twd": 0.0,
                    "realized_usd": 0.0,
                    "unrealized_twd": 0.0,
                    "unrealized_usd": 0.0,
                }
            return stats[key]

        for order in orders:
            entry = bucket(order.get("strategy") or "")
            if order["status"] == "pending":
                entry["pending_orders"] += 1
            if order["status"] != "filled":
                continue
            entry["filled_orders"] += 1
            if order["side"] == "buy":
                entry["buys"] += 1
            else:
                entry["sells"] += 1
            fee = float(order.get("fee") or 0.0)
            tax = float(order.get("tax") or 0.0)
            realized = float(order.get("realized_pnl") or 0.0)
            if order["currency"] == "TWD":
                fees_twd += fee
                taxes_twd += tax
                realized_twd += realized
                entry["fees_twd"] += fee
                entry["taxes_twd"] += tax
                entry["realized_twd"] += realized
            else:
                fees_usd += fee
                taxes_usd += tax
                realized_usd += realized
                entry["fees_usd"] += fee
                entry["taxes_usd"] += tax
                entry["realized_usd"] += realized

        for position in positions:
            entry = bucket(position["strategy"])
            entry["open_positions"] += 1
            unrealized = position["unrealized_pnl"]
            if unrealized is None:
                continue
            if position["currency"] == "TWD":
                entry["unrealized_twd"] += unrealized
            else:
                entry["unrealized_usd"] += unrealized

        strategy_stats: list[dict[str, Any]] = []
        for key in sorted(stats, key=lambda item: (item == "", item)):
            entry = stats[key]
            for field in (
                "fees_twd", "fees_usd", "taxes_twd", "taxes_usd",
                "realized_twd", "realized_usd", "unrealized_twd", "unrealized_usd",
            ):
                entry[field] = round(entry[field], 2)
            total_realized = (entry["realized_twd"] or 0.0) + (
                entry["realized_usd"] * fx_rate if fx_rate is not None else 0.0
            )
            total_unrealized = (entry["unrealized_twd"] or 0.0) + (
                entry["unrealized_usd"] * fx_rate if fx_rate is not None else 0.0
            )
            entry["realized_total_twd"] = round(total_realized, 2) if (fx_rate is not None or entry["realized_usd"] == 0) else None
            entry["unrealized_total_twd"] = round(total_unrealized, 2) if (fx_rate is not None or entry["unrealized_usd"] == 0) else None
            entry["total_pnl_twd"] = (
                round(total_realized + total_unrealized, 2)
                if fx_rate is not None or (entry["realized_usd"] == 0 and entry["unrealized_usd"] == 0)
                else None
            )
            strategy_stats.append(entry)

        cash_twd = float(account["cash_twd"])
        cash_usd = float(account["cash_usd"])
        initial_twd = float(account["initial_twd"])
        initial_usd = float(account["initial_usd"])
        mv_twd_r = round(mv_twd, 2)
        mv_usd_r = round(mv_usd, 2)
        equity_twd = round(cash_twd + mv_twd_r, 2)
        equity_usd = round(cash_usd + mv_usd_r, 2)
        if fx_rate is not None:
            equity_total_twd = round(equity_twd + equity_usd * fx_rate, 2)
            initial_total_twd = round(initial_twd + initial_usd * fx_rate, 2)
            total_return_twd = round(equity_total_twd - initial_total_twd, 2)
            total_return_pct = round(total_return_twd / initial_total_twd, 6) if initial_total_twd > 0 else None
        else:
            equity_total_twd = None
            initial_total_twd = None
            total_return_twd = None
            total_return_pct = None

        public_orders = []
        for order in orders[:120]:
            item = dict(order)
            sid = item.get("strategy") or ""
            if sid and sid in strategy_names:
                item["strategy_name"] = strategy_names[sid]
            elif not sid:
                item["strategy_name"] = "手動下單"
            elif not item.get("strategy_name"):
                item["strategy_name"] = sid
            public_orders.append(item)

        fee_schedule = [
            {
                "market": key,
                "label": rule["label"],
                "currency": rule["currency"],
                "unit": rule["unit"],
                "description": rule["description"],
            }
            for key, rule in RULES.items()
        ]

        return {
            "ok": True,
            "mode": "paper",
            "account": {
                "cash_twd": round(cash_twd, 2),
                "cash_usd": round(cash_usd, 2),
                "initial_twd": round(initial_twd, 2),
                "initial_usd": round(initial_usd, 2),
                "reserved_twd": round(reserved_twd, 2),
                "reserved_usd": round(reserved_usd, 2),
                "available_twd": round(cash_twd - reserved_twd, 2),
                "available_usd": round(round(cash_usd, 2) - reserved_usd, 2),
                "created_at": int(account["created_at"] or 0),
                "reset_at": int(account["reset_at"] or 0),
            },
            "fx": fx,
            "summary": {
                "cash_twd": round(cash_twd, 2),
                "cash_usd": round(cash_usd, 2),
                "market_value_twd": mv_twd_r,
                "market_value_usd": mv_usd_r,
                "equity_twd": equity_twd,
                "equity_usd": equity_usd,
                "equity_total_twd": equity_total_twd,
                "initial_total_twd": initial_total_twd,
                "total_return_twd": total_return_twd,
                "total_return_pct": total_return_pct,
                "unrealized_twd": round(up_twd, 2),
                "unrealized_usd": round(up_usd, 2),
                "realized_twd": round(realized_twd, 2),
                "realized_usd": round(realized_usd, 2),
                "fees_twd": round(fees_twd, 2),
                "fees_usd": round(fees_usd, 2),
                "taxes_twd": round(taxes_twd, 2),
                "taxes_usd": round(taxes_usd, 2),
                "missing_quotes": sorted(set(missing_quotes)),
            },
            "positions": positions,
            "orders": public_orders,
            "strategy_stats": strategy_stats,
            "fee_schedule": fee_schedule,
            "method": (
                "虛擬交易模擬：帳戶分成台幣與美元兩個現金桶（台股用台幣；美股／加密／黃金用美元），"
                "美元部位以 FRED DEXTAUS（美元／台幣）最新值折算總權益。市價單依買一／賣一（有委託簿時）"
                "或最新價立即成交；限價單達價才成交，掛單期間保留相對應的資金或庫存，背景每 10 秒撮合。"
                "無部分成交、無滑價、無融資融券與當沖限制。同一策略可分別追蹤持倉與已實現損益，"
                "下單時可標記策略以測試策略績效；手動下單單獨歸類。"
            ),
            "disclaimer": DISCLAIMER,
            "updated_at": _now(),
        }
