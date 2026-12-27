"""唯讀查詢層：CLI 與 MCP 共用。

只讀本機 SQLite 快取與既有 provider 設定，不改動資料邏輯；
所有失敗都丟 QueryError，並帶明確的錯誤種類（error kind），不回空值假裝成功。
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone
from typing import Any

from . import db, news_intel
from .config import API_HOST, API_PORT, load_symbols
from .providers import asset_catalog, tw_catalog

import pandas as pd

START_SERVICE_HINT = "Windows 雙擊「啟動股鰾.bat」（原始碼模式 scripts\\start-all.bat）；macOS／Linux 執行 sh scripts/start-all.sh"

# 市場支援狀態：只列這一輪真的做出來的
MARKETS: dict[str, dict[str, Any]] = {
    "twse": {
        "status": "available",
        "label": "台股（上市・上櫃・ETF）",
        "quote_source": "mis.twse.com.tw（上市 tse／上櫃 otc）",
        "history_source": "www.twse.com.tw/exchangeReport/STOCK_DAY＋yfinance（上櫃 .TWO）",
        "intervals": ["1d"],
        "delayed": False,
        "note": "上市與上櫃股票、ETF；盤中即時報價約 3–5 秒延遲，上櫃日線為 yfinance 每日收盤。",
    },
    "us": {
        "status": "available",
        "label": "美股（非即時）",
        "quote_source": "yfinance（Yahoo Finance 每日收盤）",
        "history_source": "yfinance（Yahoo Finance 每日收盤）",
        "intervals": ["1d"],
        "delayed": True,
        "note": "免費非即時資料：每日收盤價，介面必須標示延遲。",
    },
    "gold": {
        "status": "available",
        "label": "黃金（現貨代理／期貨／ETF）",
        "quote_source": "Binance PAXGUSDT／XAUTUSDT（即時代理）＋ Yahoo Finance 期貨與黃金 ETF（每日收盤）",
        "history_source": "Binance /api/v3/klines（PAXG／XAUT）＋ yfinance（GC=F／MGC=F／GLD／IAU／SGOL／GLDM）",
        "intervals": ["1d"],
        "delayed": False,
        "note": "PAXG／XAUT 為即時代理價；期貨與 ETF 為每日收盤價（延遲），皆非現貨金價官方報價。",
    },
    "crypto": {
        "status": "available",
        "label": "加密貨幣",
        "quote_source": "Binance WebSocket + REST",
        "history_source": "Binance /api/v3/klines",
        "intervals": ["1m", "1h", "1d"],
        "delayed": False,
    },
}

# 尚未建置的資料功能（本輪新聞已建置；X 貼文依使用者決定不做，改用 Stocktwits）
UNBUILT_FEATURES: dict[str, str] = {}

ERROR_KINDS = {
    "symbol_not_found": "查無此標的",
    "market_not_supported": "該市場尚未建置",
    "feature_not_available": "該資料功能尚未建置",
    "data_not_available": "本機快取尚未有這筆資料",
    "invalid_argument": "參數不合法",
    "service_unreachable": "後端服務未連線",
    "database_error": "資料庫存取失敗",
}


class QueryError(Exception):
    """帶明確錯誤種類的查詢失敗。"""

    def __init__(self, kind: str, message: str, detail: dict | None = None) -> None:
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.detail = detail or {}

    def to_dict(self) -> dict:
        return {
            "ok": False,
            "error": {
                "kind": self.kind,
                "kind_label": ERROR_KINDS.get(self.kind, self.kind),
                "message": self.message,
                "detail": self.detail,
            },
        }


def _cfg() -> dict:
    return load_symbols()


def _us_cfg_codes(cfg: dict | None = None) -> set[str]:
    cfg = cfg or _cfg()
    return {s["code"].upper() for s in cfg.get("us", []) if s.get("code")}


def _crypto_cfg_symbols(cfg: dict | None = None) -> set[str]:
    cfg = cfg or _cfg()
    return {s["symbol"].upper() for s in cfg.get("crypto", []) if s.get("symbol")}


def _gold_cfg_symbols(cfg: dict | None = None) -> set[str]:
    cfg = cfg or _cfg()
    return {s["symbol"].upper() for s in cfg.get("gold", []) if s.get("symbol")}


def _us_lookup_key(code: str, cfg: dict | None = None) -> str | None:
    """美股代號正規化：SEC 目錄用 BRK-B，使用者常輸入 BRK.B。"""
    key = str(code or "").strip().upper()
    if not key:
        return None
    codes = _us_cfg_codes(cfg)
    candidates = [key]
    if "." in key:
        candidates.append(key.replace(".", "-"))
    for candidate in candidates:
        if candidate in codes or asset_catalog.us_get(candidate) is not None:
            return candidate
    return None


def _us_known(code: str, cfg: dict | None = None) -> bool:
    return _us_lookup_key(code, cfg) is not None


def _crypto_known(symbol: str, cfg: dict | None = None) -> bool:
    key = str(symbol or "").strip().upper()
    if not key:
        return False
    return key in _crypto_cfg_symbols(cfg) or asset_catalog.crypto_get(key) is not None


def _gold_known(symbol: str, cfg: dict | None = None) -> bool:
    return str(symbol or "").strip().upper() in _gold_cfg_symbols(cfg)


def us_meta(code: str, cfg: dict | None = None) -> dict | None:
    """美股目錄中繼資料；自選清單舊資料也能回推。"""
    key = _us_lookup_key(code, cfg)
    if not key:
        return None
    meta = asset_catalog.us_get(key)
    if meta:
        return meta
    cfg = cfg or _cfg()
    for item in cfg.get("us", []):
        if str(item.get("code") or "").strip().upper() == key:
            return {
                "code": key,
                "symbol": key,
                "name": item.get("name") or key,
                "market": "us",
                "exchange": "us",
                "exchange_label": "美股",
                "category": "stock",
                "category_label": "股票",
                "industry_code": "",
                "industry": "",
                "etf_type": None,
            }
    return None


def crypto_meta(symbol: str, cfg: dict | None = None) -> dict | None:
    """加密貨幣目錄中繼資料；自選清單舊資料也能回推。"""
    key = str(symbol or "").strip().upper()
    if not key:
        return None
    meta = asset_catalog.crypto_get(key)
    if meta:
        return meta
    cfg = cfg or _cfg()
    for item in cfg.get("crypto", []):
        if str(item.get("symbol") or "").strip().upper() == key:
            return {
                "code": key,
                "symbol": key,
                "name": item.get("name") or key,
                "market": "crypto",
                "exchange": "binance",
                "exchange_label": "Binance",
                "category": "crypto",
                "category_label": "加密貨幣",
                "industry_code": "",
                "industry": "現貨",
                "etf_type": None,
            }
    return None


def gold_meta(symbol: str, cfg: dict | None = None) -> dict | None:
    """黃金目錄中繼資料（config 代理／期貨／ETF）。"""
    key = str(symbol or "").strip().upper()
    if not key:
        return None
    for item in asset_catalog.gold_catalog():
        if str(item.get("code") or "").upper() == key:
            return item
    return None


def symbol_meta(symbol: str, market: str | None = None, cfg: dict | None = None) -> dict | None:
    """依市場取得目錄中繼資料（名稱、交易所、分類等）。"""
    key = str(symbol or "").strip().upper()
    if not key:
        return None
    market = market or market_of(symbol)
    if market == "twse":
        return tw_meta(key, cfg)
    if market == "us":
        return us_meta(key, cfg)
    if market == "crypto":
        return crypto_meta(key, cfg)
    if market == "gold":
        return gold_meta(key, cfg)
    return None


def _tw_cfg_codes(cfg: dict | None = None) -> set[str]:
    cfg = cfg or _cfg()
    return {str(s.get("code") or "").strip().upper() for s in cfg.get("twse", []) if s.get("code")}


def tw_meta(code: str, cfg: dict | None = None) -> dict | None:
    """台股目錄（上市／上櫃／ETF）的證券中繼資料；自選清單舊資料也能回推。"""
    key = str(code or "").strip().upper()
    if not key:
        return None
    meta = tw_catalog.get(key)
    if meta:
        return meta
    cfg = cfg or _cfg()
    for item in cfg.get("twse", []):
        if str(item.get("code") or "").strip().upper() == key:
            return {
                "code": key,
                "name": item.get("name") or key,
                "exchange": item.get("exchange") or "twse",
                "exchange_label": item.get("exchange_label") or ("上櫃" if item.get("market") == "otc" else "上市"),
                "market": item.get("market") or ("otc" if item.get("exchange") == "tpex" else "tse"),
                "category": item.get("category") or "stock",
                "category_label": item.get("category_label") or ("ETF" if item.get("category") == "etf" else "股票"),
                "industry_code": item.get("industry_code") or "",
                "industry": item.get("industry") or ("ETF" if item.get("category") == "etf" else "未分類"),
                "etf_type": item.get("etf_type"),
            }
    return None


def market_of(symbol: str) -> str:
    """推斷標的所屬市場；不支援的市場直接丟明確錯誤。"""
    raw = (symbol or "").strip()
    if not raw:
        raise QueryError("invalid_argument", "symbol 不可為空")
    cfg = _cfg()
    upper = raw.upper()
    if ":" in upper:
        prefix, _, rest = upper.partition(":")
        prefix = prefix.lower()
        rest = rest.strip()
        if prefix in ("twse", "tse", "tw"):
            if rest in _tw_cfg_codes(cfg) or tw_catalog.get(rest):
                return "twse"
            raise QueryError(
                "symbol_not_found",
                f"台股目錄中沒有代號 {rest}",
                {"market": "twse", "symbol": rest},
            )
        if prefix in ("tpex", "tpe", "otc"):
            meta = tw_catalog.get(rest)
            if meta and meta.get("exchange") == "tpex":
                return "twse"
            raise QueryError(
                "symbol_not_found",
                f"上櫃目錄中沒有代號 {rest}",
                {"market": "twse", "exchange": "tpex", "symbol": rest},
            )
        if prefix in ("crypto", "binance", "usdt"):
            if _crypto_known(rest, cfg):
                return "crypto"
            raise QueryError(
                "symbol_not_found",
                f"加密目錄中沒有交易對 {rest}（可用 search 搜尋 USDT 交易對）",
                {"market": "crypto", "symbol": rest},
            )
        if prefix in ("gold", "xau"):
            if _gold_known(rest, cfg):
                return "gold"
            raise QueryError("symbol_not_found", f"黃金目錄中沒有代號 {rest}")
        if prefix in ("us", "usa", "nyse", "nasdaq"):
            if _us_known(rest, cfg):
                return "us"
            raise QueryError(
                "symbol_not_found",
                f"美股目錄中沒有代號 {rest}",
                {"market": "us", "symbol": rest},
            )
        raise QueryError(
            "invalid_argument",
            f"未知的市場前綴 {prefix}（可用：twse、tpex／otc、crypto、us、gold）",
        )

    if _crypto_known(upper, cfg):
        return "crypto"
    if _gold_known(upper, cfg):
        return "gold"
    if upper in _tw_cfg_codes(cfg) or tw_catalog.get(upper):
        return "twse"
    if _us_known(upper, cfg):
        return "us"
    if raw.isalpha() and raw.isascii() and raw.isupper():
        raise QueryError(
            "symbol_not_found",
            f"查無美股代號 {raw}；可在美股市場搜尋目錄（SEC company_tickers）或確認代號",
            {"market": "us", "symbol": raw},
        )
    raise QueryError(
        "symbol_not_found",
        f"查無標的 {raw}；可用 search 搜尋台股／美股／加密貨幣／黃金目錄",
        {"symbol": raw},
    )


def canonical_symbol(symbol: str) -> str:
    market = market_of(symbol)
    raw = symbol.strip()
    bare = raw.split(":", 1)[1].strip() if ":" in raw else raw
    if market == "twse":
        meta = tw_catalog.get(bare)
        return meta["code"] if meta else bare.upper()
    if market == "us":
        return _us_lookup_key(bare) or bare.upper()
    return bare.upper()


def list_watchlist(market: str | None = None) -> dict:
    """自選清單 ＋ 本機快取的最新報價。"""
    cfg = _cfg()
    if market and market not in MARKETS:
        raise QueryError(
            "invalid_argument",
            f"未知市場 {market}；可用：{', '.join(sorted(MARKETS))}",
        )
    if market and MARKETS[market]["status"] != "available":
        raise QueryError(
            "market_not_supported",
            MARKETS[market].get("reason", f"{market} 尚未建置"),
            {"market": market},
        )
    quotes = {q["symbol"]: q for q in db.get_all_quotes()}
    out: dict[str, list[dict]] = {}
    for key in ("twse", "us", "crypto", "gold"):
        if market and key != market:
            continue
        rows = []
        for item in cfg.get(key, []):
            symbol = item["code"] if key in ("twse", "us") else item["symbol"]
            quote = quotes.get(symbol)
            row = {
                "symbol": symbol,
                "name": item.get("name") or symbol,
                "market": key,
                "market_label": MARKETS[key]["label"],
                "price": quote["price"] if quote else None,
                "change_pct": quote["change_pct"] if quote else None,
                "source": quote["source"] if quote else None,
                "delayed": bool(quote["delayed"]) if quote and quote.get("delayed") is not None else bool(MARKETS[key].get("delayed")),
                "as_of": quote.get("as_of") if quote else None,
                "cached": bool(quote),
            }
            if key == "twse":
                meta = tw_meta(symbol, cfg) or {}
                for field in (
                    "exchange",
                    "exchange_label",
                    "category",
                    "category_label",
                    "industry_code",
                    "industry",
                    "etf_type",
                ):
                    row[field] = meta.get(field) if meta else item.get(field)
            rows.append(row)
        out[key] = rows
    return {
        "markets": {k: v for k, v in MARKETS.items()},
        "watchlist": out,
        "counts": {k: len(v) for k, v in out.items()},
    }


def quote_as_of(row: dict) -> str | None:
    """報價的資料時間。

    美股是每日收盤資料（provider 已經寫好 as_of 字串）；台股／加密沒有 as_of，
    用報價本身的時間（台北時間）補上，讓 CLI／MCP／API 三邊一致。
    """
    as_of = row.get("as_of")
    if as_of:
        return str(as_of)
    ts = row.get("ts")
    if not ts:
        return None
    tz = timezone(timedelta(hours=8))
    try:
        return datetime.fromtimestamp(int(ts) / 1000, tz).strftime("%Y-%m-%d %H:%M")
    except (TypeError, ValueError, OSError):
        return None


def parse_order_book(row: dict) -> dict | None:
    """把報價列裡的 order_book JSON 解析成結構；抓不到就是 None（前端顯示尚未提供）。"""
    raw = row.get("order_book")
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    bids = [b for b in (data.get("bids") or []) if isinstance(b, dict)]
    asks = [a for a in (data.get("asks") or []) if isinstance(a, dict)]
    data["bids"] = bids
    data["asks"] = asks
    data["best_bid"] = bids[0].get("price") if bids else None
    data["best_ask"] = asks[0].get("price") if asks else None
    return data


def public_quote(row: dict | None) -> dict | None:
    """把資料庫裡的報價列整理成前端用的形狀。

    補上三件事：
    - delayed：資料本身的延遲旗標，或該市場預設就是延遲（美股）。
    - market_label：市場名稱（前端不自己寫死）。
    - as_of：資料時間（台股／加密沒有 as_of 欄位時用報價時間換算）。
    - order_book：把資料庫存的 JSON 字串解析成結構；抓不到就是 None（前端顯示尚未提供）。

    沒有這筆資料就回 None，不回假資料。
    """
    if not row:
        return None
    out = dict(row)
    market = str(out.get("market") or "")
    spec = MARKETS.get(market, {})
    out["delayed"] = bool(out.get("delayed")) or bool(spec.get("delayed"))
    out["market_label"] = spec.get("label") or market
    out["as_of"] = quote_as_of(out)
    out["order_book"] = parse_order_book(out)
    return out


def _tw_board_key(row: dict) -> str:
    return f"{row.get('exchange')}_{row.get('category')}"


_MARKET_ORDER = {"twse": 0, "us": 1, "gold": 2, "crypto": 3}
_SEARCH_MARKET_ALIASES = {
    "": "twse",
    "tw": "twse",
    "tse": "twse",
    "twse": "twse",
    "us": "us",
    "usa": "us",
    "gold": "gold",
    "xau": "gold",
    "crypto": "crypto",
    "binance": "crypto",
    "all": "all",
}


def _market_catalog_rows(market: str) -> list[dict]:
    if market == "twse":
        return tw_catalog.all_items()
    if market == "us":
        return asset_catalog.us_all_items()
    if market == "crypto":
        return asset_catalog.crypto_all_items()
    if market == "gold":
        return asset_catalog.gold_catalog()
    return []


def _catalog_meta_for(market: str) -> dict:
    if market == "twse":
        return tw_catalog.meta()
    if market == "us":
        return asset_catalog.us_meta()
    if market == "crypto":
        return asset_catalog.crypto_meta()
    if market == "gold":
        return asset_catalog.gold_meta()
    return {
        "twse": tw_catalog.meta(),
        "us": asset_catalog.us_meta(),
        "crypto": asset_catalog.crypto_meta(),
        "gold": asset_catalog.gold_meta(),
    }


def search_symbols(
    query: str = "",
    exchange: str = "",
    category: str = "",
    industry: str = "",
    limit: int = 50,
    market: str = "",
) -> dict:
    """搜尋市場目錄（預設台股；可用 market 指定 us／crypto／gold／all）。

    台股保留上市／上櫃、股票／ETF、產業與 facets 篩選；
    美股、加密貨幣、黃金以代號、名稱與分類關鍵字搜尋完整目錄。
    """
    from .strategies import DISCLAIMER

    market_key = (market or "").strip().lower()
    if market_key not in _SEARCH_MARKET_ALIASES:
        raise QueryError(
            "invalid_argument",
            f"market 只接受 twse、us、crypto、gold 或 all，收到 {market}",
        )
    market_key = _SEARCH_MARKET_ALIASES[market_key]
    exchange = (exchange or "").strip().lower()
    category = (category or "").strip().lower()
    industry_raw = (industry or "").strip()
    if exchange and exchange not in ("twse", "tpex"):
        raise QueryError(
            "invalid_argument",
            f"exchange 只接受 twse（上市）或 tpex（上櫃），收到 {exchange}",
        )
    if category and category not in ("stock", "etf"):
        raise QueryError(
            "invalid_argument",
            f"category 只接受 stock 或 etf，收到 {category}",
        )
    if market_key != "twse" and (exchange or category or industry_raw):
        raise QueryError(
            "invalid_argument",
            "exchange／category／industry 篩選僅適用台股目錄（market=twse）",
        )
    limit = max(1, min(int(limit), 200))

    if market_key == "all":
        entries: list[tuple[str, dict]] = []
        for key in ("twse", "us", "gold", "crypto"):
            entries.extend((key, row) for row in _market_catalog_rows(key))
    else:
        entries = [(market_key, row) for row in _market_catalog_rows(market_key)]
    if not entries:
        labels = {"twse": "台股", "us": "美股", "crypto": "加密貨幣", "gold": "黃金", "all": "標的"}
        raise QueryError(
            "data_not_available",
            f"{labels.get(market_key, market_key)}目錄尚未載入；請先執行目錄建置腳本或啟動後端更新目錄。",
            {"market": market_key},
        )

    needle = (query or "").strip().lower()
    tokens = [token for token in needle.split() if token]
    needle_variants = {needle, needle.replace(".", "-"), needle.replace("-", ".")}
    token_variants = [
        tuple(dict.fromkeys((token, token.replace(".", "-"), token.replace("-", "."))))
        for token in tokens
    ]

    def industry_match(row: dict) -> bool:
        if not industry_raw:
            return True
        if row.get("category") != "stock":
            return False
        if industry_raw.isdigit():
            return str(row.get("industry_code") or "") == industry_raw.zfill(2)
        low = industry_raw.lower()
        return low in str(row.get("industry") or "").lower()

    def matches(
        row: dict,
        market_of_row: str,
        *,
        skip_exchange: bool = False,
        skip_category: bool = False,
        skip_industry: bool = False,
    ) -> bool:
        if market_of_row == "twse":
            if not skip_exchange and exchange and row.get("exchange") != exchange:
                return False
            if not skip_category and category and row.get("category") != category:
                return False
            if not skip_industry and not industry_match(row):
                return False
        if not tokens:
            return True
        haystack = " ".join(
            str(value or "")
            for value in (
                row.get("code"),
                row.get("symbol"),
                row.get("name"),
                row.get("exchange_label"),
                row.get("category_label"),
                row.get("industry"),
                row.get("industry_code"),
                row.get("etf_type"),
                row.get("base_asset"),
                row.get("quote_asset"),
                row.get("market_label"),
                MARKETS.get(market_of_row, {}).get("label"),
            )
        ).lower()
        return all(any(variant in haystack for variant in group) for group in token_variants)

    def score(row: dict) -> int:
        if not needle:
            return 0
        code = str(row.get("code") or row.get("symbol") or "").lower()
        name = str(row.get("name") or "").lower()
        value = 0
        if code in needle_variants:
            value += 1000
        elif any(code.startswith(variant) for variant in needle_variants):
            value += 500
        elif any(variant in code for variant in needle_variants):
            value += 200
        if name == needle:
            value += 800
        elif name.startswith(needle):
            value += 300
        elif needle in name:
            value += 150
        if row.get("category") == "stock":
            value += 5
        return value

    matched = [
        (market_of_row, row)
        for market_of_row, row in entries
        if matches(row, market_of_row)
    ]
    matched.sort(
        key=lambda pair: (
            -score(pair[1]),
            _MARKET_ORDER.get(pair[0], 9),
            str(pair[1].get("code") or pair[1].get("symbol") or ""),
        )
    )
    quotes = {q["symbol"]: q for q in db.get_all_quotes()}

    def result_row(market_of_row: str, row: dict) -> dict:
        symbol = str(row.get("code") or row.get("symbol") or "")
        return {
            "symbol": symbol,
            "code": symbol,
            "name": row.get("name") or symbol,
            "market": market_of_row,
            "market_label": MARKETS.get(market_of_row, {}).get("label") or market_of_row,
            "exchange": row.get("exchange"),
            "exchange_label": row.get("exchange_label"),
            "category": row.get("category"),
            "category_label": row.get("category_label"),
            "industry_code": row.get("industry_code"),
            "industry": row.get("industry"),
            "etf_type": row.get("etf_type"),
            "quote": public_quote(quotes.get(symbol)),
        }

    if market_key == "twse":
        rows = [row for _key, row in entries]
        board_order = [
            ("twse", "stock", "上市股票"),
            ("tpex", "stock", "上櫃股票"),
            ("twse", "etf", "上市 ETF"),
            ("tpex", "etf", "上櫃 ETF"),
        ]
        boards = [
            {
                "key": f"{ex}_{cat}",
                "label": label,
                "exchange": ex,
                "category": cat,
                "count": sum(1 for row in rows if row.get("exchange") == ex and row.get("category") == cat),
            }
            for ex, cat, label in board_order
        ]
        industry_counts: dict[tuple[str, str], int] = {}
        for row in rows:
            if row.get("category") != "stock":
                continue
            # 產業選單不受目前 category／industry 篩選影響，否則切到 ETF 後選項會整批消失。
            if not matches(row, "twse", skip_category=True, skip_industry=True):
                continue
            key = (str(row.get("industry_code") or ""), str(row.get("industry") or "未分類"))
            industry_counts[key] = industry_counts.get(key, 0) + 1
        industries = [
            {"code": code, "name": name, "count": count}
            for (code, name), count in sorted(industry_counts.items(), key=lambda item: item[0][0])
        ]
        facets = {
            "total": len(rows),
            "exchange": [
                {
                    "key": ex,
                    "label": label,
                    "count": sum(1 for row in rows if row.get("exchange") == ex),
                }
                for ex, label in (("twse", "上市"), ("tpex", "上櫃"))
            ],
            "category": [
                {
                    "key": cat,
                    "label": label,
                    "count": sum(1 for row in rows if row.get("category") == cat),
                }
                for cat, label in (("stock", "股票"), ("etf", "ETF"))
            ],
            "boards": boards,
            "industries": industries,
        }
    else:
        rows = [row for _key, row in entries]
        if market_key == "all":
            ordered_keys = [key for key in ("twse", "us", "gold", "crypto") if any(k == key for k, _ in entries)]
            facets = {
                "total": len(rows),
                "exchange": [
                    {
                        "key": key,
                        "label": MARKETS.get(key, {}).get("label") or key,
                        "count": sum(1 for k, _ in entries if k == key),
                    }
                    for key in ordered_keys
                ],
                "category": [
                    {
                        "key": key,
                        "label": MARKETS.get(key, {}).get("label") or key,
                        "count": sum(1 for k, _ in entries if k == key),
                    }
                    for key in ordered_keys
                ],
                "boards": [],
                "industries": [],
            }
        else:
            by_exchange: dict[tuple[str, str], int] = {}
            by_category: dict[tuple[str, str], int] = {}
            for row in rows:
                ex_key = (str(row.get("exchange") or ""), str(row.get("exchange_label") or ""))
                by_exchange[ex_key] = by_exchange.get(ex_key, 0) + 1
                cat_key = (str(row.get("category") or ""), str(row.get("category_label") or ""))
                by_category[cat_key] = by_category.get(cat_key, 0) + 1
            facets = {
                "total": len(rows),
                "exchange": [
                    {"key": key, "label": label or key, "count": count}
                    for (key, label), count in sorted(by_exchange.items())
                ],
                "category": [
                    {"key": key, "label": label or key, "count": count}
                    for (key, label), count in sorted(by_category.items())
                ],
                "boards": [],
                "industries": [],
            }

    return {
        "query": query or "",
        "filters": {
            "market": market_key,
            "exchange": exchange,
            "category": category,
            "industry": industry_raw,
            "limit": limit,
        },
        "count": min(len(matched), limit),
        "total": len(matched),
        "items": [result_row(key, row) for key, row in matched[:limit]],
        "facets": facets,
        "catalog": _catalog_meta_for(market_key),
        "disclaimer": DISCLAIMER,
    }


def get_quote(symbol: str) -> dict:
    market = market_of(symbol)
    key = canonical_symbol(symbol)
    row = db.get_quote(key)
    if not row:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的報價。請先啟動後端服務讓排程器抓取"
            f"（{START_SERVICE_HINT}），或用 CLI 的 --refresh 即時抓一次。",
            {"symbol": key, "market": market},
        )
    return public_quote(row)


def get_candles(symbol: str, interval: str = "1d", limit: int = 120) -> dict:
    market = market_of(symbol)
    key = canonical_symbol(symbol)
    allowed = MARKETS[market]["intervals"]
    if interval not in allowed:
        raise QueryError(
            "invalid_argument",
            f"{market} 不支援 {interval} 週期，可用：{', '.join(allowed)}",
            {"symbol": key, "interval": interval, "supported": allowed},
        )
    bars = db.get_candles(key, interval, limit)
    if not bars:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的 {interval} K 線。請先啟動後端服務，"
            f"排程器會在背景回填歷史。",
            {"symbol": key, "interval": interval},
        )
    return {"symbol": key, "interval": interval, "bars": bars, "market": market}


def get_indicators(symbol: str, interval: str = "1d", limit: int = 120) -> dict:
    from . import indicators

    payload = get_candles(symbol, interval, limit)
    bars = payload["bars"]
    payload["indicators"] = indicators.compute(bars)
    return payload


def get_news(market: str = "tw", limit: int = 50) -> dict:
    """新聞列表（只存標題、摘要、來源、發布時間、連結，不存全文）。

    回傳前會做跨來源近似重複合併與個股標記，代表列附帶 cluster_size／
    also_sources／symbols，讓前端能顯示「N 家來源」與相關標的。
    """
    key = (market or "tw").strip().lower()
    if key not in ("tw", "us"):
        raise QueryError(
            "invalid_argument",
            f"未知新聞市場 {market}；可用：tw（台股）、us（美股）",
            {"market": market},
        )
    limit = max(1, min(limit, 200))
    rows = db.list_news(key, min(600, max(limit * 2, limit + 30)))
    if not rows:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的新聞。請先啟動後端服務（{START_SERVICE_HINT}），"
            f"排程器會定期抓取 RSS。",
            {"market": key},
        )
    annotated = news_intel.annotate_news(rows, market=key)
    items = annotated["items"][:limit]
    sources = sorted({r["source"] for r in rows if r.get("source")})
    return {
        "market": key,
        "count": len(items),
        "raw_count": len(rows),
        "duplicates_merged": annotated["duplicates_merged"],
        "sources": sources,
        "items": items,
    }


def get_news_sources(market: str | None = None) -> dict:
    """各 RSS 來源最近一次抓取的健康狀態（供新聞面板顯示與診斷）。"""
    key = (market or "").strip().lower()
    if key and key not in ("tw", "us"):
        raise QueryError(
            "invalid_argument",
            f"未知新聞市場 {market}；可用：tw（台股）、us（美股）",
            {"market": market},
        )
    rows = db.list_feed_health("news", key or None)
    feeds = [
        {
            "market": row.get("market"),
            "source": row.get("source"),
            "url": row.get("url"),
            "ok": bool(row.get("ok")),
            "items": int(row.get("items") or 0),
            "latency_ms": row.get("latency_ms"),
            "http_status": row.get("http_status"),
            "error": row.get("error"),
            "not_modified": bool(row.get("not_modified")),
            "checked_at": row.get("checked_at"),
            "last_success_at": row.get("last_success_at"),
        }
        for row in rows
    ]
    ok_count = sum(1 for feed in feeds if feed["ok"])
    checked = [feed["checked_at"] for feed in feeds if feed.get("checked_at")]
    return {
        "updated_at": max(checked) if checked else None,
        "summary": {
            "total": len(feeds),
            "ok": ok_count,
            "failed": len(feeds) - ok_count,
            "not_modified": sum(1 for feed in feeds if feed["not_modified"]),
        },
        "feeds": feeds,
    }


def get_sec_filings(
    symbol: str | None = None,
    form: str | None = None,
    limit: int = 60,
) -> dict:
    """美股 SEC EDGAR 申報中繼資料（免金鑰官方公開 API）。"""
    ticker = (symbol or "").strip().upper() or None
    form_key = (form or "").strip().upper() or None
    bounded = max(1, min(int(limit), 200))
    rows = db.list_sec_filings(ticker, form_key, bounded)
    symbols = db.sec_filings_symbols()
    forms: dict[str, int] = {}
    for row in db.list_sec_filings(None, None, 500):
        form_name = str(row.get("form") or "")
        if form_name:
            forms[form_name] = forms.get(form_name, 0) + 1
    return {
        "count": len(rows),
        "total": db.sec_filings_total(),
        "updated_at": db.sec_filings_updated_at(),
        "symbol": ticker,
        "form": form_key,
        "symbols": symbols,
        "forms": [
            {"form": name, "count": count}
            for name, count in sorted(forms.items(), key=lambda item: (-item[1], item[0]))
        ],
        "items": rows,
        "note": (
            "只收錄重要表單（10-K／10-Q／8-K／20-F／6-K／40-F／S-1／DEF 14A／13F-HR 等），"
            "不含 4／144 日常 Insider 申報；只存中繼資料與官方連結，不下載申報全文。"
        ),
        "sources": [
            {
                "id": "sec_edgar",
                "label": "美國 SEC EDGAR submissions API（免金鑰，需可辨識 User-Agent）",
                "key_required": False,
            }
        ],
    }


def get_sentiment(symbol: str, limit: int = 30) -> dict:
    """Stocktwits 社群情緒（取代 X 貼文）。"""
    market = market_of(symbol)
    if market != "us":
        raise QueryError(
            "invalid_argument",
            f"社群情緒面板只適用美股（Stocktwits），{symbol} 屬於 {MARKETS[market]['label']}",
            {"symbol": symbol, "market": market},
        )
    key = canonical_symbol(symbol)
    rows = db.list_sentiment(key, max(1, min(limit, 100)))
    if not rows:
        available = "、".join(db.sentiment_symbols()) or "（暫無）"
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的 Stocktwits 貼文。情緒只收錄這幾支美股："
            f"{available}。",
            {"symbol": key, "available": db.sentiment_symbols()},
        )
    counts = db.sentiment_counts(key)
    for row in rows:
        row["url"] = f"https://stocktwits.com/{key}"
    return {
        "symbol": key,
        "market": market,
        "source": "stocktwits",
        "counts": counts,
        "items": rows,
    }


def get_events(query: str = "economy", limit: int = 100) -> dict:
    """全球新聞事件地圖（GDELT DOC 2.0）。"""
    key = (query or "economy").strip() or "economy"
    rows = db.list_events(key, max(1, min(limit, 250)))
    if not rows:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有關鍵字「{key}」的事件。請先啟動後端服務，"
            f"排程器會定期抓取 GDELT。",
            {"query": key},
        )
    grouped: dict[str, dict] = {}
    for row in rows:
        code = row.get("country") or ""
        entry = grouped.setdefault(
            code,
            {
                "country": code,
                "country_name": row.get("country_name") or code,
                "lat": row.get("lat"),
                "lon": row.get("lon"),
                "count": 0,
                "title": row.get("title"),
                "link": row.get("link"),
                "published_at": row.get("published_at"),
            },
        )
        entry["count"] += 1
    items = sorted(grouped.values(), key=lambda x: (-x["count"], x["country"]))
    return {
        "query": key,
        "count": len(rows),
        "countries": len(items),
        "updated_at": db.events_updated_at(key),
        "items": items,
        "articles": rows,
    }


def _strategy_frame(symbol: str, interval: str = "1d", limit: int = 400):
    """取得策略用的 K 線 DataFrame；沒有資料時丟明確錯誤。"""
    from . import tech

    market = market_of(symbol)
    key = canonical_symbol(symbol)
    allowed = MARKETS[market]["intervals"]
    if interval not in allowed:
        raise QueryError(
            "invalid_argument",
            f"{market} 不支援 {interval} 週期，可用：{', '.join(allowed)}",
            {"symbol": key, "interval": interval, "supported": allowed},
        )
    bars = db.get_candles(key, interval, limit)
    if not bars:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {key} 的 {interval} K 線，無法計算策略訊號。"
            f"請先啟動後端服務（{START_SERVICE_HINT}）讓排程器回填歷史。",
            {"symbol": key, "interval": interval},
        )
    return market, key, tech.frame(bars)


def list_strategies() -> dict:
    """策略清單（靜態規則與出處；不含任何績效數字）。"""
    from .strategies import DISCLAIMER, catalog

    items = catalog()
    return {
        "count": len(items),
        "strategies": items,
        "categories": sorted({s["category"] for s in items}),
        "computed_at": int(time.time() * 1000),
        "disclaimer": DISCLAIMER,
    }


def _not_applicable_signal(strategy, market: str) -> dict:
    """策略不適用於這個市場時的回應（形狀與 engine.evaluate 一致）。"""
    from .strategies import DISCLAIMER

    return {
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "category": strategy.category,
        "source": strategy.source,
        "computed_at": int(time.time() * 1000),
        "bars_used": 0,
        "data_from": None,
        "data_to": None,
        "data_ts": None,
        "ts": None,
        "events": [],
        "values": {},
        "status": "not_available",
        "direction": "flat",
        "reason": (
            f"策略 {strategy.name_zh} 不適用於 {MARKETS.get(market, {}).get('label', market)} 市場"
            f"（適用：{', '.join(strategy.markets)}）。"
        ),
        "disclaimer": DISCLAIMER,
    }


def _require_strategy_market(strategy, market: str) -> None:
    if strategy.markets and market not in strategy.markets:
        raise QueryError(
            "invalid_argument",
            f"策略 {strategy.name_zh} 不適用於 {MARKETS.get(market, {}).get('label', market)} 市場"
            f"（適用：{', '.join(strategy.markets)}）。",
            {"strategy": strategy.id, "market": market, "supported": list(strategy.markets)},
        )


def get_signals(symbol: str, strategy_id: str = "", interval: str = "1d") -> dict:
    """各策略在這個標的目前的訊號（由實際 K 線算出）。"""
    from . import engine
    from .strategies import BY_ID, DISCLAIMER, STRATEGIES

    market, key, df = _strategy_frame(symbol, interval)
    if strategy_id and strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}",
            {"strategy": strategy_id},
        )
    results = []
    for strategy in STRATEGIES:
        if strategy_id and strategy.id != strategy_id:
            continue
        if strategy.markets and market not in strategy.markets:
            results.append(_not_applicable_signal(strategy, market))
        elif strategy.id == "value_dividend":
            # 基本面策略：判定來自基本面快照，不是 K 線
            from . import valuation

            results.append(valuation.evaluate(strategy, key, market, df))
        elif strategy.scope == "portfolio":
            # 組合策略：判定來自跨市場權重（與這個標的的 K 線無關，但仍回同一形狀）
            from . import portfolio

            results.append(portfolio.build(strategy))
        else:
            results.append(engine.evaluate(strategy, df))
    return {
        "symbol": key,
        "market": market,
        "interval": interval,
        "signals": results,
        "computed_at": int(time.time() * 1000),
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "disclaimer": DISCLAIMER,
    }


def get_overlays(symbol: str, interval: str = "1d", limit: int = 300,
                 strategies: str = "") -> dict:
    """K 線圖疊加標註（支撐壓力、趨勢線、進出場、買賣標記）。"""
    from . import overlays
    from .strategies import BY_ID, STRATEGIES

    market, key, df = _strategy_frame(symbol, interval, limit)
    if strategies:
        wanted = [s.strip() for s in strategies.split(",") if s.strip()]
        unknown = [w for w in wanted if w not in BY_ID]
        if unknown:
            raise QueryError(
                "invalid_argument",
                f"未知策略 {', '.join(unknown)}；可用：{', '.join(s.id for s in STRATEGIES)}",
                {"strategy": unknown},
            )
        chosen = [BY_ID[w] for w in wanted]
    else:
        chosen = [s for s in STRATEGIES if s.scope == "single_symbol" and not s.needs]
    payload = overlays.build(key, market, interval, df, chosen)
    payload["enabled_strategies"] = [s.id for s in chosen]
    return payload


def get_strategy_tutorial(symbol: str, strategy_id: str, interval: str = "1d",
                            limit: int = 400) -> dict:
    """策略教學（靜態說明 ＋ 這張圖上的實際訊號解讀）。

    靜態步驟來自 strategies.py／knowledge.py；「在目前這張圖上怎麼看訊號」
    這一步的所有數值都由實際 K 線算出（engine.evaluate ＋ overlays.build）。
    """
    from . import engine, overlays, tutorial
    from .knowledge import teaching_fields
    from .strategies import BY_ID, DISCLAIMER, STRATEGIES

    if strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}",
            {"strategy": strategy_id},
        )
    strategy = BY_ID[strategy_id]
    knowledge = teaching_fields(strategy.id)

    if strategy.scope == "portfolio":
        from . import portfolio

        # 固定用配置面板預設的 180 日視窗：兩處若用不同 lookback，同一時間點會算出不同的
        # 目前權重，教學文字與面板數字就對不起來。
        snapshot = portfolio.build(strategy)
        steps = tutorial.build_portfolio_steps(
            strategy=strategy, knowledge=knowledge, signal=snapshot
        )
        return {
            "symbol": "PORTFOLIO",
            "market": "portfolio",
            "interval": interval,
            "strategy": strategy.id,
            "name": strategy.name_zh,
            "difficulty": knowledge.get("difficulty"),
            "risk_level": knowledge.get("risk_level"),
            "steps": steps,
            "bars_used": snapshot.get("bars_used"),
            "data_from": snapshot.get("data_from"),
            "data_to": snapshot.get("data_to"),
            "computed_at": int(time.time() * 1000),
            "disclaimer": DISCLAIMER,
        }

    market, key, df = _strategy_frame(symbol, interval, limit)
    if strategy.id == "value_dividend":
        from . import valuation

        signal = valuation.evaluate(strategy, key, market, df)
        steps = tutorial.build_steps(
            strategy=strategy,
            knowledge=knowledge,
            signal=signal,
            position=None,
            markers=[],
            events=signal.get("events") or [],
            symbol=key,
            market=market,
            interval=interval,
        )
        return {
            "symbol": key,
            "market": market,
            "interval": interval,
            "strategy": strategy.id,
            "name": strategy.name_zh,
            "difficulty": knowledge.get("difficulty"),
            "risk_level": knowledge.get("risk_level"),
            "steps": steps,
            "bars_used": int(len(df)),
            "data_from": int(df["ts"].iloc[0]) if len(df) else None,
            "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
            "computed_at": int(time.time() * 1000),
            "disclaimer": DISCLAIMER,
        }

    signal = engine.evaluate(strategy, df)
    overlay_payload = overlays.build(key, market, interval, df, [strategy])

    positions = overlay_payload.get("positions") or []
    position = next(
        (row for row in positions if row.get("strategy") == strategy.id),
        None,
    )
    markers = [
        row
        for row in (overlay_payload.get("markers") or [])
        if row.get("strategy") == strategy.id
    ]
    events = [
        row
        for row in (overlay_payload.get("events") or [])
        if row.get("strategy") == strategy.id
    ]

    steps = tutorial.build_steps(
        strategy=strategy,
        knowledge=knowledge,
        signal=signal,
        position=position,
        markers=markers,
        events=events,
        symbol=key,
        market=market,
        interval=interval,
    )
    return {
        "symbol": key,
        "market": market,
        "interval": interval,
        "strategy": strategy.id,
        "name": strategy.name_zh,
        "difficulty": knowledge.get("difficulty"),
        "risk_level": knowledge.get("risk_level"),
        "steps": steps,
        "bars_used": int(len(df)),
        "data_from": int(df["ts"].iloc[0]) if len(df) else None,
        "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
        "computed_at": int(time.time() * 1000),
        "disclaimer": DISCLAIMER,
    }


def run_backtest(
    symbol: str,
    strategy_id: str,
    interval: str = "1d",
    limit: int = 400,
    params: dict | None = None,
    from_ts: int | None = None,
    to_ts: int | None = None,
) -> dict:
    """用實際 K 線回測指定策略；沒有 K 線就回明確錯誤。

    params：覆寫策略參數（例如 {"fast": 10}）；from_ts／to_ts：限定回測期間。
    """
    from dataclasses import replace

    from . import backtest
    from .strategies import BY_ID, DISCLAIMER, STRATEGIES

    if strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}",
            {"strategy": strategy_id},
        )
    strategy_named = BY_ID[strategy_id]
    if strategy_named.scope == "portfolio":
        from . import portfolio

        payload = portfolio.backtest(strategy_named, lookback=max(int(limit), 180))
        payload.update({"symbol": "PORTFOLIO", "market": "portfolio", "interval": interval})
        return payload
    if strategy_named.id == "value_dividend":
        from . import valuation

        market, key, df = _strategy_frame(symbol, interval, limit)
        _require_strategy_market(strategy_named, market)
        signal = valuation.evaluate(strategy_named, key, market, df)
        return {
            "strategy": strategy_named.id,
            "name": strategy_named.name_zh,
            "category": strategy_named.category,
            "source": strategy_named.source,
            "status": "not_available",
            "computed_at": int(time.time() * 1000),
            "bars_used": int(len(df)),
            "data_from": int(df["ts"].iloc[0]) if len(df) else None,
            "data_to": int(df["ts"].iloc[-1]) if len(df) else None,
            "bars_per_year": 252,
            "note": (
                "本專案只保存最新一筆基本面快照（本益比／殖利率），沒有歷史序列，"
                "因此不提供回測績效，也不以任何假數字代替。"
            ),
            "disclaimer": DISCLAIMER,
            "reason": (
                "沒有歷史基本面序列可回測；目前訊號仍由最新快照算出"
                + (f"（{signal.get('reason')}）" if signal.get("reason") else "。")
            ),
        }

    market, key, df = _strategy_frame(symbol, interval, limit)
    _require_strategy_market(strategy_named, market)
    if from_ts or to_ts:
        ts = df["ts"]
        mask = pd.Series(True, index=df.index)
        if from_ts:
            mask &= ts >= int(from_ts)
        if to_ts:
            mask &= ts <= int(to_ts)
        df = df[mask].reset_index(drop=True)
        if len(df) < 2:
            raise QueryError(
                "data_not_available",
                "指定的回測期間內沒有足夠的 K 線（至少需要 2 根）。",
                {"symbol": key, "interval": interval, "from_ts": from_ts, "to_ts": to_ts},
            )
    strategy = BY_ID[strategy_id]
    if params:
        available = list((strategy.params or {}).keys())
        unknown = [k for k in params if k not in available]
        if unknown:
            raise QueryError(
                "invalid_argument",
                f"策略 {strategy_id} 沒有參數 {', '.join(unknown)}；可用：{', '.join(available) or '無'}",
                {"strategy": strategy_id, "unknown": unknown, "available": available},
            )
        merged = {**(strategy.params or {})}
        for key_name, value in params.items():
            try:
                number = float(value)
            except (TypeError, ValueError):
                raise QueryError(
                    "invalid_argument",
                    f"參數 {key_name} 必須是數字",
                    {"strategy": strategy_id, "param": key_name},
                ) from None
            merged[key_name] = int(number) if number.is_integer() else number
        strategy = replace(strategy, params=merged)
    payload = backtest.run(strategy, df, interval)
    payload["symbol"] = key
    payload["market"] = market
    payload["interval"] = interval
    return payload


def check_health(include_service: bool = True) -> dict:
    """健康狀態：資料庫內容 ＋ 後端服務是否在線。"""
    quotes = db.get_all_quotes()
    counts: dict[str, int] = {}
    for row in quotes:
        counts[row["market"]] = counts.get(row["market"], 0) + 1
    status = {
        "database": {
            "path": str(db.DB_PATH),
            "quotes": len(quotes),
            "quotes_by_market": counts,
            "news": db.news_count(),
            "news_by_market": {"tw": db.news_count("tw"), "us": db.news_count("us")},
            "sentiment": db.sentiment_total(),
            "events": db.event_total(),
            "recent_fetches": db.recent_logs(5),
        },
        "markets": {
            k: {
                "status": v["status"],
                "label": v["label"],
                "delayed": bool(v.get("delayed")),
                "quote_source": v.get("quote_source"),
            }
            for k, v in MARKETS.items()
        },
        "unbuilt_features": list(UNBUILT_FEATURES.keys()),
    }
    if include_service:
        status["service"] = _probe_service()
    return status


def _local_api_base() -> str:
    """由 GUP_HOST／GUP_PORT（或 PORT）推導出實際可連線的本機 API 位址。"""
    host = API_HOST.strip() or "127.0.0.1"
    if host in ("0.0.0.0", "::", "[::]"):
        host = "127.0.0.1"
    if ":" in host and not host.startswith("["):
        host = f"[{host}]"
    return f"http://{host}:{API_PORT}"


def _probe_service() -> dict:
    """探測本機 API 是否活著（依啟動時的 GUP_HOST／GUP_PORT 設定）。"""
    base = _local_api_base()
    try:
        import httpx

        from .net import make_ssl_context

        with httpx.Client(timeout=3.0, verify=make_ssl_context()) as client:
            resp = client.get(f"{base}/api/health")
        return {
            "reachable": True,
            "status_code": resp.status_code,
            "url": base,
            "health": resp.json() if resp.status_code == 200 else None,
        }
    except Exception as exc:
        return {
            "reachable": False,
            "url": base,
            "reason": f"無法連線後端服務（{type(exc).__name__}）；"
            f"請先啟動後端服務（{START_SERVICE_HINT}）。",
        }


def unbuilt_feature(feature: str) -> None:
    """尚未建置的資料功能：明確丟錯，不回空物件。"""
    key = (feature or "").strip().lower()
    if key == "x_posts":
        raise QueryError(
            "feature_not_available",
            "X（Twitter）貼文依使用者決定不做，改以 Stocktwits API v2 提供美股社群情緒。",
            {"feature": key, "replacement": "sentiment"},
        )
    if key not in UNBUILT_FEATURES:
        raise QueryError(
            "invalid_argument",
            f"未知功能 {feature}；可用：{', '.join(sorted(UNBUILT_FEATURES)) or '（無）'}",
        )
    raise QueryError(
        "feature_not_available",
        UNBUILT_FEATURES[key],
        {"feature": key},
    )


# ------------------------------------------------------------------ *
# 2026-12-13 擴充：黃金、總體、分析、參數測試、世界局勢摘要、設定
# ------------------------------------------------------------------ *


def get_gold() -> dict:
    """黃金報價（現貨代理／期貨／ETF）與各來源的實際延遲。"""
    from .providers import gold as gold_provider

    cfg = _cfg()
    quotes = [row for row in db.get_all_quotes() if row.get("market") == "gold"]
    gold_order = {
        str(item.get("symbol")): gold_provider.item_kind(item)
        for item in cfg.get("gold", [])
        if item.get("symbol")
    }
    quotes.sort(key=lambda row: list(gold_order).index(row.get("symbol"))
                if row.get("symbol") in gold_order else len(gold_order))
    sources = []
    for row in quotes:
        symbol = row.get("symbol")
        sources.append(
            {
                "symbol": symbol,
                "name": row.get("name"),
                "source": row.get("source"),
                "delayed": bool(row.get("delayed")),
                "delay_minutes": gold_provider.delay_minutes(row.get("ts")),
                "as_of": quote_as_of(row),
                "note": row.get("note")
                or gold_provider.note_for(symbol, gold_order.get(str(symbol))),
            }
        )
    return {
        "label": MARKETS["gold"]["label"],
        "quotes": quotes,
        "sources": sources,
        "updated_at": int(time.time() * 1000),
        "note": MARKETS["gold"]["note"],
    }


_MACRO_FETCH_LIMIT = {"d": 400, "w": 130, "m": 74}
_MACRO_HISTORY_LIMIT = {"d": 130, "w": 104, "m": 60}
_MACRO_AGO_DAYS = {"d": (30, 365), "w": (28, 364)}


def _months_back(period: str, months: int) -> str:
    """YYYY-MM 往前推 N 個月。"""
    try:
        total = int(period[:4]) * 12 + int(period[5:7]) - 1 - months
    except (TypeError, ValueError):
        return ""
    return f"{total // 12:04d}-{total % 12 + 1:02d}"


def _shift_date(period: str, days: int) -> str:
    try:
        return (datetime.strptime(period, "%Y-%m-%d").date() - timedelta(days=days)).isoformat()
    except (TypeError, ValueError):
        return ""


def _value_at_or_before(rows: list[dict], target: str) -> float | None:
    """rows 新到舊；取 period <= target 的第一筆，也就是當時能拿到的最新值。"""
    if not target:
        return None
    for row in rows:
        if row.get("value") is not None and str(row.get("period")) <= target:
            return row["value"]
    return None


def get_macro() -> dict:
    """美國總體經濟：殖利率曲線、利差與政策利率、就業、非農分項、能源價格。"""
    from .providers import macro as macro_provider

    series = []
    for series_id, meta in macro_provider.SERIES.items():
        freq = meta["freq"]
        rows = db.list_macro(series_id, _MACRO_FETCH_LIMIT[freq])
        if not rows:
            continue
        latest = rows[0]
        previous = rows[1] if len(rows) > 1 else None
        latest_value = latest.get("value")
        previous_value = previous.get("value") if previous else None
        latest_period = latest.get("period") or ""

        change = None
        change_pct = None
        if latest_value is not None and previous_value is not None:
            change = round(float(latest_value) - float(previous_value), 4)
            if previous_value:
                change_pct = round(change / abs(float(previous_value)) * 100, 2)

        # 近三期（月頻＝3 個月）平均變化
        diffs: list[float] = []
        for i in range(min(3, len(rows) - 1)):
            a, b = rows[i], rows[i + 1]
            if a.get("value") is None or b.get("value") is None:
                break
            diffs.append(float(a["value"]) - float(b["value"]))
        change_avg_3 = round(sum(diffs) / len(diffs), 4) if len(diffs) == 3 else None

        if freq == "m":
            target_1m = _months_back(latest_period, 1)
            target_1y = _months_back(latest_period, 12)
        else:
            d1, d2 = _MACRO_AGO_DAYS[freq]
            target_1m = _shift_date(latest_period, d1)
            target_1y = _shift_date(latest_period, d2)
        value_1m_ago = _value_at_or_before(rows, target_1m)
        value_1y_ago = _value_at_or_before(rows, target_1y)
        change_yoy = None
        if latest_value is not None and value_1y_ago is not None:
            change_yoy = round(float(latest_value) - float(value_1y_ago), 4)

        shown = rows[: _MACRO_HISTORY_LIMIT[freq]]
        series.append(
            {
                "id": series_id,
                "name": meta["name"],
                "unit": meta["unit"],
                "digits": macro_provider.digits_for(series_id),
                "frequency": meta["frequency"],
                "group": meta["group"],
                "latest": latest_value,
                "latest_period": latest.get("period"),
                "previous": previous_value,
                "change": change,
                "change_pct": change_pct,
                "change_avg_3": change_avg_3,
                "value_1m_ago": value_1m_ago,
                "value_1y_ago": value_1y_ago,
                "change_yoy": change_yoy,
                "as_of": latest.get("period"),
                "source": latest.get("source"),
                "delay_days": macro_provider.delay_days(latest.get("period")),
                "note": meta["note"],
                "history": [
                    {"period": row["period"], "value": row["value"]}
                    for row in reversed(shown)
                ],
            }
        )
    return {
        "series": series,
        "groups": list(macro_provider.GROUPS),
        "updated_at": int(time.time() * 1000),
        "note": "資料來自 FRED 公開 CSV（免金鑰）。日頻落後 1–3 天、週頻約 1 週、月頻約 1 個月；delay_days 是資料期到今天的實際落差。",
        "sources": [
            {
                "id": "fred",
                "label": "FRED（Federal Reserve Economic Data）公開 CSV（免金鑰）",
                "url": "https://fred.stlouisfed.org/graph/fredgraph.csv",
                "key_required": False,
            },
            {
                "id": "bls",
                "label": "U.S. Bureau of Labor Statistics Public Data API v1（失業率／非農備援，免金鑰）",
                "url": "https://api.bls.gov/publicAPI/v1/timeseries/data/",
                "key_required": False,
            },
        ],
    }


def get_global_flow() -> dict:
    """全球資金流：FRED 總經序列＋CNN 恐慌貪婪＋幣圈資金費率。

    全部讀既有 DB 快取；抓資料由排程負責，這裡不做 IO。
    """
    from .providers import global_flow as provider

    series = []
    missing: list[str] = []
    for series_id, meta in provider.SERIES.items():
        rows = db.list_global_flow(series_id, 60)
        if not rows:
            missing.append(series_id)
            continue
        latest = rows[0]
        previous = rows[1] if len(rows) > 1 else None
        name, unit, note = meta
        change = (
            latest["value"] - previous["value"]
            if previous is not None
            and latest["value"] is not None
            and previous["value"] is not None
            else None
        )
        series.append(
            {
                "id": series_id,
                "name": name,
                "unit": unit,
                "note": note,
                "latest": latest["value"],
                "as_of": latest["point"],
                "previous": previous["value"] if previous else None,
                "change": change,
                "history": [
                    {"point": row["point"], "value": row["value"]} for row in rows
                ],
            }
        )

    fear = db.list_global_flow("FNG", 30)
    funding = db.list_global_flow("FUNDING", 1)
    if not fear:
        missing.append("FNG")
    if not funding:
        missing.append("FUNDING")
    return {
        "fred": series,
        "fear_greed": fear[0] if fear else None,
        "funding": funding[0] if funding else None,
        "errors": [
            series_id + " 尚無資料，排程尚未成功抓取" for series_id in missing
        ],
        "updated_at": int(time.time() * 1000),
        "note": "FRED 為日頻、恐慌貪婪為日頻、資金費率為 8 小時結算；三者更新節奏不同。",
        "sources": [
            {"id": "fred", "label": "FRED 公開 CSV（免金鑰）", "key_required": False},
            {"id": "cnn_fng", "label": "CNN Fear & Greed API（非官方）", "key_required": False},
            {"id": "binance", "label": "Binance Futures 資金費率（公開）", "key_required": False},
        ],
    }


_FLOW_FILL_FIELDS = ("pe", "pb", "dividend_yield", "margin_balance", "short_balance")


def _backfill_flow(rows: list[dict]) -> list[dict]:
    """把各股最新一筆有值的估值／融資欄位補到缺值的那一筆。

    法人是 T 日盤後、估值常落後一拍，照日期分列會讓最新一筆的 pe／pb 全空。
    只補空值，不覆蓋既有資料。
    """
    codes = list({row["code"] for row in rows})
    latest = db.tw_flow_valuation_latest(codes)
    for row in rows:
        filler = latest.get(row["code"], {})
        for field in _FLOW_FILL_FIELDS:
            if row.get(field) is None:
                row[field] = filler.get(field)
    return rows


def get_tw_flow(code: str | None = None, date: str | None = None, limit: int = 60) -> dict:
    """台股資金流：三大法人淨額＋融資融券＋估值。

    給定 `code` 回該股歷史；否則回 `date`（預設最新交易日）的全市排名。
    """
    if code:
        rows = _backfill_flow(db.tw_flow_for_code(code, limit))
        payload = {
            "code": code,
            "name": rows[0]["name"] if rows else None,
            "trade_date": rows[0]["trade_date"] if rows else None,
            "history": rows,
        }
    else:
        rows = _backfill_flow(db.tw_flow_latest(date))
        payload = {
            "code": None,
            "trade_date": date or (rows[0]["trade_date"] if rows else None),
            "rows": rows,
        }
    return {
        **payload,
        "updated_at": int(time.time() * 1000),
        "note": "法人與融資融券為 T 日盤後資料；估值落後一拍時回填到最新一列。",
        "sources": [
            {"id": "twse", "label": "證交所 T86 三大法人買賣差（免金鑰）", "key_required": False},
            {"id": "twse_openapi", "label": "證交所 MI_MARGN／BWIBBU_ALL（免金鑰）", "key_required": False},
        ],
    }


def get_analysis(symbol: str, interval: str = "1d", limit: int = 300) -> dict:
    """分析結論（趨勢／動能／波動／支撐壓力／量價），全部由實際 K 線算出。"""
    from . import analysis as analysis_module

    market, key, df = _strategy_frame(symbol, interval, limit)
    meta = symbol_meta(key, market)
    name = meta.get("name") if meta else None
    return analysis_module.analyze(key, name, market, df, interval)


def run_param_test(
    symbol: str,
    strategy_id: str,
    param: str,
    values: list,
    interval: str = "1d",
    limit: int = 400,
    base_params: dict | None = None,
) -> dict:
    """參數測試：同一策略不同參數並排比較（數字皆由實際 K 線算出）。"""
    from . import paramtest
    from .strategies import BY_ID, DISCLAIMER

    if strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(BY_ID)}",
            {"strategy": strategy_id},
        )
    strategy = BY_ID[strategy_id]
    if strategy.scope == "portfolio":
        raise QueryError(
            "invalid_argument",
            "組合層級策略（跨市場權重）不提供單一標的參數測試；請看「跨市場配置」面板。",
            {"strategy": strategy_id},
        )
    if strategy.id == "value_dividend":
        raise QueryError(
            "invalid_argument",
            "價值與殖利率策略沒有歷史基本面序列，無法做參數測試。",
            {"strategy": strategy_id},
        )
    available = list((strategy.params or {}).keys())
    if param not in available:
        raise QueryError(
            "invalid_argument",
            f"策略 {strategy_id} 沒有可測參數 {param}；可用：{', '.join(available) or '無'}",
            {"strategy": strategy_id, "param": param, "available": available},
        )
    cleaned: dict[str, float] = {}
    for key, value in (base_params or {}).items():
        if key not in available:
            raise QueryError(
                "invalid_argument",
                f"策略 {strategy_id} 沒有參數 {key}；可用：{', '.join(available) or '無'}",
                {"strategy": strategy_id, "param": key, "available": available},
            )
        try:
            cleaned[key] = float(value)
        except (TypeError, ValueError):
            raise QueryError(
                "invalid_argument",
                f"參數 {key} 必須是數字",
                {"strategy": strategy_id, "param": key},
            ) from None
    cleaned = {k: int(v) if float(v).is_integer() else v for k, v in cleaned.items()}
    parsed_values: list = []
    for item in values:
        try:
            parsed_values.append(float(item))
        except (TypeError, ValueError):
            raise QueryError(
                "invalid_argument",
                f"參數測試值必須是數字：{item}",
                {"strategy": strategy_id, "param": param},
            ) from None
    if not parsed_values:
        raise QueryError(
            "invalid_argument",
            "參數測試至少要有一個測試值",
            {"strategy": strategy_id, "param": param},
        )
    market, key, df = _strategy_frame(symbol, interval, limit)
    _require_strategy_market(strategy, market)
    rows = paramtest.sweep(strategy, df, interval, param, parsed_values, cleaned)
    return {
        "symbol": key,
        "market": market,
        "strategy": strategy_id,
        "param": param,
        "interval": interval,
        "rows": rows,
        "computed_at": int(time.time() * 1000),
        "disclaimer": DISCLAIMER,
    }


def get_world_summary(query: str = "economy", limit: int = 100) -> dict:
    """世界局勢摘要：GDELT 事件的國家分布、時間軸、關鍵詞與最新標題。"""
    rows = db.list_events((query or "economy").strip() or "economy", limit)
    if not rows:
        raise QueryError(
            "data_not_available",
            f"本機快取沒有 {query} 的事件資料。請先啟動後端服務讓排程器抓取。",
            {"query": query},
        )
    counts: dict[str, dict] = {}
    for row in rows:
        code = row.get("country") or "--"
        entry = counts.setdefault(
            code,
            {
                "country": code,
                "country_name": row.get("country_name") or code,
                "count": 0,
            },
        )
        entry["count"] += 1
    total = sum(item["count"] for item in counts.values()) or 1
    top = sorted(counts.values(), key=lambda item: (-item["count"], item["country"]))[:12]
    for item in top:
        item["share"] = round(item["count"] / total * 100.0, 1)

    timeline_map: dict[str, int] = {}
    for row in rows:
        ts = row.get("published_at")
        if not ts:
            continue
        try:
            stamp = datetime.fromtimestamp(int(ts) / 1000, tz=timezone(timedelta(hours=8)))
        except (TypeError, ValueError, OSError):
            continue
        key = stamp.strftime("%m-%d %H:00")
        timeline_map[key] = timeline_map.get(key, 0) + 1
    timeline = [
        {"period": key, "count": value}
        for key, value in sorted(timeline_map.items())[-24:]
    ]

    stopwords = {
        "the", "and", "for", "with", "from", "that", "this", "has", "have", "was", "were",
        "are", "but", "not", "you", "his", "her", "its", "their", "they", "will", "says",
        "say", "said", "after", "over", "into", "amid", "about", "what", "who", "how",
        "的", "了", "在", "和", "與", "也", "就", "是", "有", "被", "對", "中", "將",
    }
    word_map: dict[str, int] = {}
    for row in rows:
        title = (row.get("title") or "").strip()
        if not title:
            continue
        for token in "".join(ch if ch.isalnum() else " " for ch in title).split():
            key = token.lower()
            if len(key) < 3 or key in stopwords or key.isdigit():
                continue
            word_map[key] = word_map.get(key, 0) + 1
    keywords = [
        {"word": word, "count": count}
        for word, count in sorted(word_map.items(), key=lambda kv: (-kv[1], kv[0]))[:12]
    ]

    headlines = []
    for row in sorted(
        rows, key=lambda item: int(item.get("published_at") or 0), reverse=True
    )[:10]:
        headlines.append(
            {
                "title": row.get("title"),
                "country": row.get("country") or "--",
                "country_name": row.get("country_name") or "--",
                "published_at": int(row.get("published_at") or 0),
                "link": row.get("link"),
            }
        )

    return {
        "query": (query or "economy").strip() or "economy",
        "count": len(rows),
        "countries": len(counts),
        "updated_at": db.events_updated_at((query or "economy").strip() or "economy"),
        "top_countries": top,
        "timeline": timeline,
        "keywords": keywords,
        "headlines": headlines,
        "note": "摘要由 GDELT DOC 2.0 事件資料在本機彙整（關鍵詞為標題斷詞統計，僅供快速掌握輪廓）。",
    }


def get_settings() -> dict:
    """讀取使用者自訂設定（本機 SQLite）。"""
    from . import settings as settings_store

    return settings_store.get_settings()


def save_settings(payload: dict) -> dict:
    """寫入使用者自訂設定（本機 SQLite）。"""
    from . import settings as settings_store

    return settings_store.save_settings(payload)


# ------------------------------------------------------------------ *
# 2026-12-13 缺口補完：跨市場配置（組合層級）與基本面
# ------------------------------------------------------------------ *

def get_portfolio(strategy_id: str = "rebalance_allocation", lookback: int = 180) -> dict:
    """組合層級策略的跨市場權重與再平衡判定（全部由實際日線算出）。"""
    from . import portfolio
    from .strategies import BY_ID, STRATEGIES

    if strategy_id not in BY_ID:
        raise QueryError(
            "invalid_argument",
            f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}",
            {"strategy": strategy_id},
        )
    strategy = BY_ID[strategy_id]
    if strategy.scope != "portfolio":
        raise QueryError(
            "invalid_argument",
            f"{strategy_id} 不是組合層級策略；組合面板只提供 {', '.join(s.id for s in STRATEGIES if s.scope == 'portfolio')}",
            {"strategy": strategy_id},
        )
    return portfolio.build(strategy, lookback=max(30, min(int(lookback), 600)))


_TW_REVENUE_SOURCES = [
    {"id": "twse_revenue", "label": "TWSE OpenAPI t187ap05_L（上市月營收）", "key_required": False},
    {"id": "tpex_revenue", "label": "TPEx OpenAPI mopsfin_t187ap05_O（上櫃月營收）", "key_required": False},
]
_TW_FINANCIAL_SOURCES = [
    {
        "id": "twse_financials",
        "label": "TWSE OpenAPI t187ap06_L_*／t187ap07_L_*（上市財報）",
        "key_required": False,
    },
    {
        "id": "tpex_financials",
        "label": "TPEx OpenAPI mopsfin_t187ap06_O_*／mopsfin_t187ap07_O_*（上櫃財報）",
        "key_required": False,
    },
]


def _billion(value: float | None) -> float | None:
    """新台幣千元 → 億元（四捨五入到小數 2 位）。"""
    if value is None:
        return None
    return round(float(value) / 1e5, 2)


def _tw_revenue_payload(symbol: str, market: str) -> dict:
    base = {
        "available": False,
        "latest": None,
        "history": [],
        "unit": "億元（新台幣；原始資料單位為千元）",
        "sources": _TW_REVENUE_SOURCES,
    }
    if market != "twse":
        return {
            **base,
            "sources": [],
            "note": "月營收僅提供台股（上市／上櫃）；美股尚未接入。",
        }
    rows = db.tw_revenue_for_symbol(symbol, 12)
    if not rows:
        return {
            **base,
            "note": "本機尚未取得月營收資料；後端排程每 12 小時抓一次官方 OpenAPI，稍後重新整理即可。",
        }
    history = [
        {
            "symbol": row.get("symbol"),
            "name": row.get("name"),
            "period": row.get("period"),
            "market": row.get("market"),
            "industry": row.get("industry"),
            "revenue_billion": _billion(row.get("revenue")),
            "mom_pct": row.get("mom_pct"),
            "yoy_pct": row.get("yoy_pct"),
            "cum_revenue_billion": _billion(row.get("cum_revenue")),
            "cum_yoy_pct": row.get("cum_yoy_pct"),
            "as_of": row.get("as_of"),
            "source": row.get("source"),
            "fetched_at": row.get("fetched_at"),
        }
        for row in rows
    ]
    return {
        **base,
        "available": True,
        "latest": history[0],
        "history": history,
        "note": "月營收為官方公告數字，年增／月增依官方欄位；歷史僅保留本機歷次抓到且尚未過期的月份。",
    }


def _tw_financials_payload(symbol: str, market: str) -> dict:
    base = {
        "available": False,
        "latest": None,
        "history": [],
        "unit": "億元（新台幣；原始資料單位為千元）",
        "sources": _TW_FINANCIAL_SOURCES,
        "formula": (
            "ROE（年化）＝歸屬母公司累計淨利 × 4 ÷ 季別 ÷ 期末歸屬母公司權益 × 100"
            "（以期末權益近似，未取平均權益）；負債比＝負債總計 ÷ 資產總計 × 100。"
        ),
    }
    if market != "twse":
        return {
            **base,
            "sources": [],
            "note": "季度財報關鍵指標僅提供台股（上市／上櫃）；美股尚未接入。",
        }
    rows = db.tw_financials_for_symbol(symbol, 8)
    if not rows:
        return {
            **base,
            "note": "本機尚未取得季度財報資料；後端排程每 12 小時抓一次官方 OpenAPI，稍後重新整理即可。",
        }
    history = [
        {
            "symbol": row.get("symbol"),
            "name": row.get("name"),
            "year": row.get("year"),
            "season": row.get("season"),
            "period": f"{row.get('year')}Q{row.get('season')}",
            "period_label": f"{row.get('year')} 年第 {row.get('season')} 季（年初至今累計）",
            "statement_type": row.get("statement_type"),
            "statement_label": row.get("statement_label"),
            "revenue_billion": _billion(row.get("revenue")),
            "gross_profit_billion": _billion(row.get("gross_profit")),
            "gross_margin_pct": row.get("gross_margin_pct"),
            "operating_income_billion": _billion(row.get("operating_income")),
            "operating_margin_pct": row.get("operating_margin_pct"),
            "pretax_income_billion": _billion(row.get("pretax_income")),
            "net_income_billion": _billion(row.get("net_income")),
            "parent_net_income_billion": _billion(row.get("parent_net_income")),
            "net_margin_pct": row.get("net_margin_pct"),
            "eps": row.get("eps"),
            "total_assets_billion": _billion(row.get("total_assets")),
            "total_liabilities_billion": _billion(row.get("total_liabilities")),
            "total_equity_billion": _billion(row.get("total_equity")),
            "debt_ratio_pct": row.get("debt_ratio_pct"),
            "book_value_per_share": row.get("book_value_per_share"),
            "roe_annualized_pct": row.get("roe_annualized_pct"),
            "as_of": row.get("as_of"),
            "source": row.get("source"),
            "fetched_at": row.get("fetched_at"),
        }
        for row in rows
    ]
    latest = history[0]
    notes: list[str] = []
    if latest.get("statement_type") in ("basi", "bd", "fh"):
        notes.append(
            "金融／證券業財報欄位與一般業不同：毛利率、營業利益率等可能不適用；"
            "營收採利息淨收益＋利息以外淨收益（銀行／金控）或收益（證券）。"
        )
    missing_labels = [
        label
        for field, label in (
            ("revenue_billion", "營收"),
            ("gross_margin_pct", "毛利率"),
            ("operating_margin_pct", "營益率"),
            ("net_margin_pct", "淨利率"),
            ("eps", "EPS"),
            ("roe_annualized_pct", "年化 ROE"),
            ("debt_ratio_pct", "負債比"),
            ("book_value_per_share", "每股淨值"),
        )
        if latest.get(field) is None
    ]
    if missing_labels:
        notes.append("最新一季官方欄位未提供：" + "、".join(missing_labels))
    return {
        **base,
        "available": True,
        "latest": latest,
        "history": history,
        "note": (
            "季報取自官方合併綜合損益表與資產負債表，數字為年初至今累計；"
            "淨利率以歸屬母公司淨利計算，比率只在分子分母皆有值時計算。"
        ),
        "notes": notes,
    }


def get_fundamentals(symbol: str) -> dict:
    """單一標的基本面：估值快照、台股月營收與季度財報關鍵指標、同市場橫斷面表。"""
    from . import valuation
    from .strategies import DISCLAIMER

    market = market_of(symbol)
    key = canonical_symbol(symbol)
    if market not in ("twse", "us"):
        raise QueryError(
            "invalid_argument",
            f"基本面資料只支援台股與美股，{key} 屬於 {MARKETS[market]['label']}",
            {"symbol": key, "market": market},
        )
    row = db.get_fundamentals(key)
    revenue_payload = _tw_revenue_payload(key, market)
    financial_payload = _tw_financials_payload(key, market)
    if not row and not revenue_payload.get("available") and not financial_payload.get("available"):
        raise QueryError(
            "data_not_available",
            f"本機尚未取得 {key} 的基本面資料（本益比／股息殖利率／股價淨值比），"
            "台股官方月營收與季報也尚無資料。請確認後端已啟動，排程每 6 小時抓估值、每 12 小時抓月營收與季報。",
            {"symbol": key, "market": market},
        )
    table = valuation.watchlist_table(market)
    return {
        "symbol": key,
        "market": market,
        "market_label": table.get("market_label"),
        "fundamentals": {
            "pe": row.get("pe") if row else None,
            "dividend_yield": row.get("dividend_yield") if row else None,
            "pb": row.get("pb") if row else None,
            "as_of": row.get("as_of") if row else None,
            "source": row.get("source") if row else None,
            "fetched_at": row.get("fetched_at") if row else None,
        },
        "monthly_revenue": revenue_payload,
        "financials": financial_payload,
        "peer_table": table,
        "computed_at": int(time.time() * 1000),
        "disclaimer": DISCLAIMER,
    }



# ---------- 市場總覽（台股／美股／黃金／加密貨幣） ----------

_OVERVIEW_SPARK_POINTS = 30

_OVERVIEW_MARKETS = (
    {"key": "twse", "label": "台股", "sub": "上市・上櫃・ETF 即時報價"},
    {"key": "us", "label": "美股", "sub": "每日收盤・非即時"},
    {"key": "gold", "label": "黃金", "sub": "Binance 代理／期貨・ETF 收盤"},
    {"key": "crypto", "label": "加密貨幣", "sub": "Binance 即時報價"},
)

_OVERVIEW_BENCHMARKS = {
    "twse": ("TWII",),
    "us": ("SPX", "IXIC", "DJI", "SOX", "VIX"),
    "gold": ("PAXGUSDT", "GCF"),
    "crypto": ("BTCUSDT", "ETHUSDT", "BNBUSDT", "SOLUSDT"),
}


def _overview_spark(symbol: str, price: float | None, ts: int | None) -> list[float]:
    """近 30 根日線收盤（舊→新）；最新報價比最後一根新時補上，讓走勢線跟上即時價。"""
    bars = db.get_candles(symbol, "1d", _OVERVIEW_SPARK_POINTS)
    closes = [float(b["close"]) for b in bars if b.get("close") is not None]
    if price is not None:
        price = float(price)
        if closes and abs(closes[-1] - price) <= 1e-9:
            pass
        elif not closes:
            closes.append(price)
        else:
            last_ts = int(bars[-1]["ts"]) if bars and bars[-1].get("ts") else None
            if last_ts is not None and ts is not None and int(ts) > last_ts:
                closes.append(price)
            else:
                closes[-1] = price
    return [round(value, 6) for value in closes]


def _overview_item(symbol: str, name: str, row: dict | None) -> dict:
    q = public_quote(row)
    price = q.get("price") if q else None
    ts = q.get("ts") if q else None
    return {
        "symbol": symbol,
        "name": name,
        "price": price,
        "prev_close": q.get("prev_close") if q else None,
        "change": q.get("change") if q else None,
        "change_pct": q.get("change_pct") if q else None,
        "volume": q.get("volume") if q else None,
        "ts": ts,
        "as_of": q.get("as_of") if q else None,
        "source": q.get("source") if q else None,
        "delayed": bool(q.get("delayed")) if q else False,
        "spark": _overview_spark(symbol, price, ts),
    }


def _overview_index(row: dict | None) -> dict | None:
    q = public_quote(row)
    if not q:
        return None
    price = q.get("price")
    return {
        "id": q["symbol"],
        "name": q.get("name") or q["symbol"],
        "price": price,
        "change": q.get("change"),
        "change_pct": q.get("change_pct"),
        "as_of": q.get("as_of"),
        "source": q.get("source"),
        "delayed": bool(q.get("delayed")),
        "spark": _overview_spark(q["symbol"], price, q.get("ts")),
    }


def get_overview() -> dict:
    """四個市場（台股／美股／黃金／加密貨幣）的總覽。

    每個市場回傳：所有追蹤標的的最新報價與近 30 日走勢、上漲／下跌家數、
    平均漲跌幅、領漲／領跌前三名、大盤風向球（加權指數、美股指數、PAXG／GC、BTC…）
    以及黃金（現貨代理／期貨／ETF）。
    """
    cfg = _cfg()
    quotes = {row["symbol"]: row for row in db.get_all_quotes()}
    markets: list[dict] = []
    latest_ts = 0

    for meta in _OVERVIEW_MARKETS:
        key = meta["key"]
        items: list[dict] = []
        by_symbol: dict[str, dict] = {}
        for entry in cfg.get(key, []):
            symbol = entry.get("code") if key in ("twse", "us") else entry.get("symbol")
            if not symbol:
                continue
            item = _overview_item(symbol, entry.get("name") or symbol, quotes.get(symbol))
            items.append(item)
            by_symbol[symbol] = item
            if item.get("ts"):
                latest_ts = max(latest_ts, int(item["ts"]))

        benchmarks: list[dict] = []
        for bench_id in _OVERVIEW_BENCHMARKS.get(key, ()):
            if bench_id in by_symbol:
                src = by_symbol[bench_id]
                benchmarks.append(
                    {
                        "id": src["symbol"],
                        "name": src["name"],
                        "price": src["price"],
                        "change": src["change"],
                        "change_pct": src["change_pct"],
                        "as_of": src["as_of"],
                        "source": src["source"],
                        "delayed": src["delayed"],
                        "spark": src["spark"],
                    }
                )
                continue
            bench = _overview_index(quotes.get(bench_id))
            if bench:
                benchmarks.append(bench)
                row = quotes.get(bench_id) or {}
                if row.get("ts"):
                    latest_ts = max(latest_ts, int(row["ts"]))

        pcts = [float(it["change_pct"]) for it in items if it.get("change_pct") is not None]
        ranked = sorted(
            (it for it in items if it.get("change_pct") is not None),
            key=lambda it: float(it["change_pct"]),
            reverse=True,
        )

        def brief(it: dict) -> dict:
            return {
                "symbol": it["symbol"],
                "name": it["name"],
                "price": it["price"],
                "change_pct": it["change_pct"],
            }

        priced = [it for it in items if it.get("price") is not None]
        markets.append(
            {
                "key": key,
                "label": meta["label"],
                "sub": meta["sub"],
                "delayed": bool(priced) and all(bool(it.get("delayed")) for it in priced),
                "count": len(items),
                "covered": len(priced),
                "advancers": sum(1 for p in pcts if p > 0),
                "decliners": sum(1 for p in pcts if p < 0),
                "unchanged": sum(1 for p in pcts if p == 0),
                "avg_change_pct": round(sum(pcts) / len(pcts), 2) if pcts else None,
                "benchmarks": benchmarks,
                "leaders": [brief(it) for it in ranked[:3]],
                "laggards": [brief(it) for it in reversed(ranked[-3:])],
                "items": items,
            }
        )

    return {
        "markets": markets,
        "updated_at": latest_ts or int(time.time() * 1000),
        "note": (
            "台股即時報價約延遲 5 秒；美股為 yfinance 每日收盤（非即時）；"
            "黃金為 Binance 代幣化現貨代理（PAXG／XAUT）與期貨（GC=F／MGC=F）、"
            "黃金 ETF 每日收盤；加密貨幣為 Binance 即時；"
            "指數方面加權指數為 MIS 即時、美股指數為每日收盤。"
        ),
        "sources": [
            "台股：mis.twse.com.tw（即時）、TWSE STOCK_DAY（日線）",
            "美股：yfinance（Yahoo Finance 每日收盤）",
            "黃金：Binance PAXGUSDT／XAUTUSDT（即時代理）、yfinance 期貨與黃金 ETF（GC=F／MGC=F／GLD／IAU／SGOL／GLDM 收盤）",
            "加密貨幣：Binance（WebSocket ＋ REST）",
            "指數：mis.twse.com.tw（加權指數即時）、yfinance（美股指數收盤）",
        ],
    }
