"""SQLite 儲存層：報價快照、K 線、新聞、社群情緒、事件、擷取紀錄。"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from typing import Iterable

from .config import DATA_DIR, DB_PATH

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS quotes (
    symbol      TEXT PRIMARY KEY,
    market      TEXT NOT NULL,
    name        TEXT,
    price       REAL,
    prev_close  REAL,
    change      REAL,
    change_pct  REAL,
    open        REAL,
    high        REAL,
    low         REAL,
    volume      REAL,
    turnover    REAL,
    ts          INTEGER,
    source      TEXT,
    delayed     INTEGER DEFAULT 0,
    as_of       TEXT,
    order_book  TEXT
);
CREATE TABLE IF NOT EXISTS candles (
    symbol     TEXT NOT NULL,
    interval   TEXT NOT NULL,
    ts         INTEGER NOT NULL,
    open       REAL,
    high       REAL,
    low        REAL,
    close      REAL,
    volume     REAL,
    PRIMARY KEY (symbol, interval, ts)
);
CREATE INDEX IF NOT EXISTS idx_candles_lookup ON candles(symbol, interval, ts DESC);
CREATE TABLE IF NOT EXISTS news (
    id           TEXT PRIMARY KEY,
    market       TEXT NOT NULL,
    source       TEXT NOT NULL,
    title        TEXT NOT NULL,
    summary      TEXT,
    link         TEXT NOT NULL,
    published_at INTEGER,
    fetched_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_news_market ON news(market, published_at DESC);
CREATE TABLE IF NOT EXISTS sentiment (
    id         TEXT PRIMARY KEY,
    symbol     TEXT NOT NULL,
    market     TEXT NOT NULL,
    author     TEXT,
    sentiment  TEXT,
    body       TEXT,
    likes      INTEGER,
    created_at INTEGER,
    fetched_at INTEGER,
    source     TEXT,
    link       TEXT
);
CREATE INDEX IF NOT EXISTS idx_sentiment_symbol ON sentiment(symbol, created_at DESC);
CREATE TABLE IF NOT EXISTS events (
    id           TEXT PRIMARY KEY,
    query        TEXT NOT NULL,
    country      TEXT,
    country_name TEXT,
    lat          REAL,
    lon          REAL,
    title        TEXT,
    link         TEXT,
    published_at INTEGER,
    fetched_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_events_query ON events(query, published_at DESC);
CREATE TABLE IF NOT EXISTS world_news (
    id           TEXT PRIMARY KEY,
    title        TEXT NOT NULL,
    title_zh     TEXT,
    link         TEXT NOT NULL,
    summary      TEXT,
    source       TEXT,
    category     TEXT,
    weight       REAL DEFAULT 1.0,
    style        TEXT,
    lang         TEXT DEFAULT 'en',
    published_at INTEGER,
    fetched_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_world_category ON world_news(category, published_at DESC);
CREATE TABLE IF NOT EXISTS macro_series (
    series_id  TEXT NOT NULL,
    period     TEXT NOT NULL,
    value      REAL,
    source     TEXT,
    fetched_at INTEGER,
    PRIMARY KEY (series_id, period)
);
CREATE INDEX IF NOT EXISTS idx_macro_series ON macro_series(series_id, period DESC);
CREATE TABLE IF NOT EXISTS user_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS fundamentals (
    symbol         TEXT PRIMARY KEY,
    market         TEXT NOT NULL,
    name           TEXT,
    pe             REAL,
    dividend_yield REAL,
    pb             REAL,
    as_of          TEXT,
    source         TEXT,
    fetched_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_fundamentals_market ON fundamentals(market);
CREATE TABLE IF NOT EXISTS tw_flow (
    trade_date TEXT NOT NULL,
    code       TEXT NOT NULL,
    name       TEXT,
    foreign_net REAL,
    trust_net   REAL,
    dealer_net  REAL,
    total_net   REAL,
    margin_balance REAL,
    short_balance   REAL,
    margin_buy      REAL,
    short_buy       REAL,
    pe          REAL,
    pb          REAL,
    dividend_yield REAL,
    updated_at  INTEGER,
    PRIMARY KEY (trade_date, code)
);
CREATE INDEX IF NOT EXISTS idx_tw_flow_code ON tw_flow(code, trade_date DESC);
CREATE TABLE IF NOT EXISTS global_flow (
    series TEXT NOT NULL,
    point  TEXT NOT NULL,
    value  REAL,
    label  TEXT,
    updated_at INTEGER,
    PRIMARY KEY (series, point)
);
CREATE INDEX IF NOT EXISTS idx_global_flow_series ON global_flow(series, point DESC);
CREATE TABLE IF NOT EXISTS fetch_log (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    ts     INTEGER,
    task   TEXT,
    ok     INTEGER,
    detail TEXT
);
"""


def get_conn() -> sqlite3.Connection:
    global _conn
    with _lock:
        if _conn is None:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            _conn = sqlite3.connect(DB_PATH, check_same_thread=False)
            _conn.row_factory = sqlite3.Row
            _conn.execute("PRAGMA journal_mode=WAL")
            _conn.execute("PRAGMA synchronous=NORMAL")
            _conn.executescript(SCHEMA)
            _conn.commit()
        return _conn


SCHEMA_VERSION = 5


def _meta_get(conn: sqlite3.Connection, key: str) -> str:
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else ""


def _meta_set(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


def _migrate_volume_to_lots(conn: sqlite3.Connection) -> None:
    """schema v2：台股日線成交量由「股」統一換算成「張」（含既有資料一次性換算）。"""
    from .config import load_symbols

    cfg = load_symbols()
    for item in cfg.get("twse", []):
        conn.execute(
            "UPDATE candles SET volume = ROUND(volume / 1000.0, 3) "
            "WHERE symbol = ? AND interval = '1d' AND volume IS NOT NULL",
            (item["code"],),
        )


def _migrate_quotes_columns(conn: sqlite3.Connection) -> None:
    """schema v3：報價新增 delayed / as_of 欄位（美股為延遲資料，必須可標示）。"""
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(quotes)").fetchall()}
    if "delayed" not in cols:
        conn.execute("ALTER TABLE quotes ADD COLUMN delayed INTEGER DEFAULT 0")
    if "as_of" not in cols:
        conn.execute("ALTER TABLE quotes ADD COLUMN as_of TEXT")
    # schema v4：台股五檔買賣（JSON 文字，抓不到就是 NULL，不用假資料填）
    if "order_book" not in cols:
        conn.execute("ALTER TABLE quotes ADD COLUMN order_book TEXT")


def _migrate_tw_flow_columns(conn: sqlite3.Connection) -> None:
    """tw_flow 是後來加的表，CREATE TABLE IF NOT EXISTS 不會補既有欄位。"""
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(tw_flow)").fetchall()}
    if not cols:
        return
    for column in ("margin_buy", "short_buy"):
        if column not in cols:
            conn.execute(f"ALTER TABLE tw_flow ADD COLUMN {column} REAL")


def _migrate_sentiment_source(conn: sqlite3.Connection) -> None:
    cols = {r["name"] for r in conn.execute("PRAGMA table_info(sentiment)")}
    for name in ("source", "link"):
        if name not in cols:
            conn.execute(f"ALTER TABLE sentiment ADD COLUMN {name} TEXT")


def init_db() -> None:
    conn = get_conn()
    with _lock:
        conn.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
        conn.commit()
        version = int(_meta_get(conn, "schema_version") or 0)
        if version < 2:
            _migrate_volume_to_lots(conn)
        if version < 4:
            _migrate_quotes_columns(conn)
        _migrate_tw_flow_columns(conn)
        _migrate_sentiment_source(conn)
        _meta_set(conn, "schema_version", str(SCHEMA_VERSION))
        conn.commit()


def upsert_quotes(rows: Iterable[dict]) -> int:
    payload = [
        (
            r["symbol"], r["market"], r.get("name"), r.get("price"), r.get("prev_close"),
            r.get("change"), r.get("change_pct"), r.get("open"), r.get("high"), r.get("low"),
            r.get("volume"), r.get("turnover"), r.get("ts") or int(time.time() * 1000), r.get("source"),
            1 if r.get("delayed") else 0, r.get("as_of"),
            json.dumps(r["order_book"], ensure_ascii=False) if r.get("order_book") else None,
        )
        for r in rows
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO quotes (symbol, market, name, price, prev_close, change, change_pct,
                                open, high, low, volume, turnover, ts, source, delayed, as_of,
                                order_book)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(symbol) DO UPDATE SET
                market=excluded.market, name=excluded.name, price=excluded.price,
                prev_close=excluded.prev_close, change=excluded.change,
                change_pct=excluded.change_pct, open=excluded.open, high=excluded.high,
                low=excluded.low, volume=excluded.volume, turnover=excluded.turnover,
                ts=excluded.ts, delayed=excluded.delayed, as_of=excluded.as_of,
                order_book=excluded.order_book,
                -- 來源標籤：較舊的資料不得把來源改掉（避免 WS 與 REST 互相覆蓋造成標籤跳動）
                source=CASE WHEN excluded.ts < quotes.ts THEN quotes.source
                            ELSE excluded.source END
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def upsert_candles(symbol: str, interval: str, bars: Iterable[dict]) -> int:
    payload = [
        (symbol, interval, int(b["ts"]), b.get("open"), b.get("high"), b.get("low"),
         b.get("close"), b.get("volume"))
        for b in bars
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO candles (symbol, interval, ts, open, high, low, close, volume)
            VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT(symbol, interval, ts) DO UPDATE SET
                open=excluded.open, high=excluded.high, low=excluded.low,
                close=excluded.close, volume=excluded.volume
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def get_quote(symbol: str) -> dict | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM quotes WHERE symbol = ?", (symbol,)).fetchone()
    return dict(row) if row else None


def get_all_quotes() -> list[dict]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM quotes ORDER BY market, symbol").fetchall()
    return [dict(r) for r in rows]


def get_candles(symbol: str, interval: str, limit: int = 300) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT ts, open, high, low, close, volume FROM candles "
        "WHERE symbol = ? AND interval = ? ORDER BY ts DESC LIMIT ?",
        (symbol, interval, limit),
    ).fetchall()
    return [dict(r) for r in reversed(rows)]


# ---------- 新聞 ----------

def upsert_news(rows: Iterable[dict]) -> int:
    now = int(time.time() * 1000)
    payload = [
        (r["id"], r["market"], r["source"], r["title"], r.get("summary"), r["link"],
         r.get("published_at"), now)
        for r in rows
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO news (id, market, source, title, summary, link, published_at, fetched_at)
            VALUES (?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, summary=excluded.summary, source=excluded.source,
                published_at=excluded.published_at, fetched_at=excluded.fetched_at
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def list_news(market: str | None = None, limit: int = 50) -> list[dict]:
    conn = get_conn()
    if market:
        rows = conn.execute(
            "SELECT id, market, source, title, summary, link, published_at FROM news "
            "WHERE market = ? ORDER BY COALESCE(published_at, 0) DESC LIMIT ?",
            (market, limit),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id, market, source, title, summary, link, published_at FROM news "
            "ORDER BY COALESCE(published_at, 0) DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [dict(r) for r in rows]


def news_count(market: str | None = None) -> int:
    conn = get_conn()
    if market:
        row = conn.execute("SELECT COUNT(*) AS c FROM news WHERE market = ?", (market,)).fetchone()
    else:
        row = conn.execute("SELECT COUNT(*) AS c FROM news").fetchone()
    return int(row["c"])


# ---------- 社群情緒 ----------

def upsert_sentiment(rows: Iterable[dict]) -> int:
    now = int(time.time() * 1000)
    payload = [
        (r["id"], r["symbol"], r["market"], r.get("author"), r.get("sentiment"),
         r.get("body"), r.get("likes"), r.get("created_at"), now,
         r.get("source"), r.get("link"))
        for r in rows
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO sentiment (id, symbol, market, author, sentiment, body, likes, created_at, fetched_at, source, link)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                sentiment=excluded.sentiment, body=excluded.body,
                likes=excluded.likes, created_at=excluded.created_at, fetched_at=excluded.fetched_at,
                source=excluded.source, link=excluded.link
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def list_sentiment(symbol: str, limit: int = 30) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT id, symbol, market, author, sentiment, body, likes, created_at, source, link FROM sentiment "
        "WHERE symbol = ? ORDER BY COALESCE(created_at, 0) DESC LIMIT ?",
        (symbol.upper(), limit),
    ).fetchall()
    return [dict(r) for r in rows]


def sentiment_counts(symbol: str) -> dict[str, int]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT sentiment, COUNT(*) AS c FROM sentiment WHERE symbol = ? GROUP BY sentiment",
        (symbol.upper(),),
    ).fetchall()
    counts = {"bullish": 0, "bearish": 0, "neutral": 0}
    for row in rows:
        key = (row["sentiment"] or "neutral").lower()
        counts[key] = counts.get(key, 0) + int(row["c"])
    return counts


def sentiment_symbols() -> list[str]:
    """已有情緒資料的代號。情緒只抓固定美股清單，前端要據此說明為何某檔是空的。"""
    conn = get_conn()
    rows = conn.execute(
        "SELECT symbol, COUNT(*) AS c FROM sentiment GROUP BY symbol ORDER BY c DESC"
    ).fetchall()
    return [str(row["symbol"]) for row in rows]


def sentiment_total() -> int:
    conn = get_conn()
    row = conn.execute("SELECT COUNT(*) AS c FROM sentiment").fetchone()
    return int(row["c"])


# ---------- 事件地圖 ----------

def upsert_events(rows: Iterable[dict]) -> int:
    now = int(time.time() * 1000)
    payload = [
        (r["id"], r["query"], r.get("country"), r.get("country_name"), r.get("lat"), r.get("lon"),
         r.get("title"), r.get("link"), r.get("published_at"), now)
        for r in rows
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO events (id, query, country, country_name, lat, lon, title, link, published_at, fetched_at)
            VALUES (?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                country=excluded.country, country_name=excluded.country_name,
                lat=excluded.lat, lon=excluded.lon, title=excluded.title,
                link=excluded.link, published_at=excluded.published_at, fetched_at=excluded.fetched_at
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def list_events(query: str, limit: int = 100) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT id, query, country, country_name, lat, lon, title, link, published_at FROM events "
        "WHERE query = ? ORDER BY COALESCE(published_at, 0) DESC LIMIT ?",
        (query, limit),
    ).fetchall()
    return [dict(r) for r in rows]


def events_updated_at(query: str) -> int | None:
    conn = get_conn()
    row = conn.execute(
        "SELECT MAX(fetched_at) AS t FROM events WHERE query = ?", (query,)
    ).fetchone()
    return int(row["t"]) if row and row["t"] else None


def event_total() -> int:
    conn = get_conn()
    row = conn.execute("SELECT COUNT(*) AS c FROM events").fetchone()
    return int(row["c"])


def event_categories() -> list[dict]:
    """已有資料的事件分類（events.query 的相異值）與各自最後抓取時間。"""
    conn = get_conn()
    rows = conn.execute(
        "SELECT query, COUNT(*) AS count, MAX(fetched_at) AS updated_at FROM events "
        "GROUP BY query ORDER BY updated_at DESC"
    ).fetchall()
    return [dict(r) for r in rows]


def log_fetch(task: str, ok: bool, detail: str = "") -> None:
    conn = get_conn()
    with _lock:
        conn.execute(
            "INSERT INTO fetch_log (ts, task, ok, detail) VALUES (?,?,?,?)",
            (int(time.time() * 1000), task, 1 if ok else 0, detail[:500]),
        )
        conn.commit()


def recent_logs(limit: int = 20) -> list[dict]:
    conn = get_conn()
    rows = conn.execute("SELECT * FROM fetch_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [dict(r) for r in rows]


# ---------- 總體經濟指標（BLS／FRED） ----------

def upsert_macro(rows: Iterable[dict]) -> int:
    """寫入總體指標資料列（series_id + period 為主鍵，重複時覆寫）。"""
    conn = get_conn()
    now = int(time.time() * 1000)
    count = 0
    with _lock:
        for row in rows:
            conn.execute(
                "INSERT INTO macro_series (series_id, period, value, source, fetched_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(series_id, period) DO UPDATE SET "
                "value = excluded.value, source = excluded.source, fetched_at = excluded.fetched_at",
                (
                    row["series_id"],
                    row["period"],
                    row.get("value"),
                    row.get("source"),
                    now,
                ),
            )
            count += 1
        conn.commit()
    return count


def list_macro(series_id: str, limit: int = 24) -> list[dict]:
    """某個總體序列的歷史（新到舊）。"""
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM macro_series WHERE series_id = ? ORDER BY period DESC LIMIT ?",
        (series_id, limit),
    ).fetchall()
    return [dict(r) for r in rows]


def macro_series_ids() -> list[str]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT DISTINCT series_id FROM macro_series ORDER BY series_id"
    ).fetchall()
    return [r["series_id"] for r in rows]


def macro_total() -> int:
    conn = get_conn()
    row = conn.execute("SELECT COUNT(*) AS c FROM macro_series").fetchone()
    return int(row["c"])


# ---------- 台股三大法人／融資融券／估值 ----------

def upsert_tw_flow(rows: Iterable[dict]) -> int:
    """寫入台股個股資金流（trade_date + code 為主鍵）。

    外資／投信／自營商淨額來自證交所 T81，融資融券與本益比来自公開 API，
    三個來源的日期未必一致，所以只覆寫有提供的欄位（其余保留舊值）。
    """
    conn = get_conn()
    now = int(time.time() * 1000)
    columns = (
        "name", "foreign_net", "trust_net", "dealer_net", "total_net",
        "margin_balance", "short_balance", "margin_buy", "short_buy",
        "pe", "pb", "dividend_yield",
    )
    count = 0
    with _lock:
        for row in rows:
            values = [row.get(column) for column in columns]
            assignments = ", ".join(f"{column} = COALESCE(excluded.{column}, {column})" for column in columns)
            conn.execute(
                "INSERT INTO tw_flow (trade_date, code, " + ", ".join(columns) + ", updated_at) "
                "VALUES (?, ?, " + ", ".join("?" for _ in columns) + ", ?) "
                f"ON CONFLICT(trade_date, code) DO UPDATE SET {assignments}, updated_at = excluded.updated_at",
                (row["trade_date"], row["code"], *values, now),
            )
            count += 1
        conn.commit()
    return count


def tw_flow_for_code(code: str, limit: int = 60) -> list[dict]:
    """個股資金流歷史（新到舊）。"""
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM tw_flow WHERE code = ? ORDER BY trade_date DESC LIMIT ?",
        (code, limit),
    ).fetchall()
    return [dict(r) for r in rows]


def tw_flow_latest(date: str | None = None) -> list[dict]:
    """某日（預設最新交易日）的全市個股資金流，外資淨額由大到小。"""
    conn = get_conn()
    if date is None:
        row = conn.execute("SELECT MAX(trade_date) AS d FROM tw_flow").fetchone()
        date = row["d"] if row else None
    if date is None:
        return []
    rows = conn.execute(
        "SELECT * FROM tw_flow WHERE trade_date = ? "
        "ORDER BY COALESCE(foreign_net, 0) DESC LIMIT 200",
        (date,),
    ).fetchall()
    return [dict(r) for r in rows]


_FLOW_FILL_FIELDS = ("pe", "pb", "dividend_yield", "margin_balance", "short_balance")


def tw_flow_valuation_latest(codes: list[str]) -> dict[str, dict]:
    """各股「最近一筆有值的」估值／融資欄位，供快照回填。

    估值來源常落後一拍，快照只取最新營業日時 pe／pb 會全空。
    每欄位各自取最新一筆非空值——不同欄位的最新日期可能不同。
    """
    if not codes:
        return {}
    conn = get_conn()
    placeholders = ",".join("?" for _ in codes)
    params = [*codes]
    out: dict[str, dict] = {}
    for field in _FLOW_FILL_FIELDS:
        rows = conn.execute(
            "SELECT code, " + field + " AS value FROM tw_flow t "
            "WHERE code IN (" + placeholders + ") AND " + field + " IS NOT NULL "
            "AND trade_date = (SELECT MAX(trade_date) FROM tw_flow x "
            "                  WHERE x.code = t.code AND x." + field + " IS NOT NULL)",
            params,
        ).fetchall()
        for row in rows:
            out.setdefault(row["code"], {})[field] = row["value"]
    return out


def tw_flow_total() -> int:
    conn = get_conn()
    row = conn.execute("SELECT COUNT(*) AS c FROM tw_flow").fetchone()
    return int(row["c"])


# ---------- 全球總經／加密資金流 ----------

def upsert_global_flow(rows: Iterable[dict]) -> int:
    """寫入全球序列（series + point 為主鍵）。`label` 為中文名稱，可為空。"""
    conn = get_conn()
    now = int(time.time() * 1000)
    count = 0
    with _lock:
        for row in rows:
            conn.execute(
                "INSERT INTO global_flow (series, point, value, label, updated_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(series, point) DO UPDATE SET "
                "value = excluded.value, "
                "label = COALESCE(excluded.label, label), "
                "updated_at = excluded.updated_at",
                (row["series"], row["point"], row.get("value"), row.get("label"), now),
            )
            count += 1
        conn.commit()
    return count


def list_global_flow(series: str, limit: int = 60) -> list[dict]:
    """某個全球序列的歷史（新到舊）。"""
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM global_flow WHERE series = ? ORDER BY point DESC LIMIT ?",
        (series, limit),
    ).fetchall()
    return [dict(r) for r in rows]


def global_flow_series() -> list[dict]:
    """所有序列各取最新一筆，附中文標籤。"""
    conn = get_conn()
    rows = conn.execute(
        "SELECT series, point, value, label FROM global_flow g "
        "WHERE point = (SELECT MAX(point) FROM global_flow WHERE series = g.series) "
        "ORDER BY series"
    ).fetchall()
    return [dict(r) for r in rows]


def global_flow_total() -> int:
    conn = get_conn()
    row = conn.execute("SELECT COUNT(*) AS c FROM global_flow").fetchone()
    return int(row["c"])


# ---------- 使用者自訂設定 ----------

def get_setting(key: str) -> dict | None:
    """讀取設定（JSON 字串）；沒有就回 None。"""
    conn = get_conn()
    row = conn.execute(
        "SELECT value, updated_at FROM user_settings WHERE key = ?", (key,)
    ).fetchone()
    if not row:
        return None
    try:
        payload = json.loads(row["value"])
    except (TypeError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    payload["_updated_at"] = int(row["updated_at"] or 0)
    return payload


def set_setting(key: str, payload: dict) -> int:
    """寫入設定；回傳寫入時間（Unix 毫秒）。"""
    conn = get_conn()
    now = int(time.time() * 1000)
    with _lock:
        conn.execute(
            "INSERT INTO user_settings (key, value, updated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            (key, json.dumps(payload, ensure_ascii=False), now),
        )
        conn.commit()
    return now


def list_settings() -> list[dict]:
    conn = get_conn()
    rows = conn.execute("SELECT key, updated_at FROM user_settings ORDER BY key").fetchall()
    return [dict(r) for r in rows]


def delete_setting(key: str) -> bool:
    conn = get_conn()
    with _lock:
        cur = conn.execute("DELETE FROM user_settings WHERE key = ?", (key,))
        conn.commit()
    return cur.rowcount > 0


# ---------- 基本面（本益比／殖利率／股價淨值比） ----------

def upsert_fundamentals(rows: Iterable[dict]) -> int:
    """寫入基本面快照（symbol 為主鍵，重複時覆寫）。

    只寫入抓到的值；None 就存 NULL，不用 0 或任何預設值頂替。
    """
    payload = [
        (
            r["symbol"], r["market"], r.get("name"), r.get("pe"),
            r.get("dividend_yield"), r.get("pb"), r.get("as_of"),
            r.get("source"), r.get("fetched_at") or int(time.time() * 1000),
        )
        for r in rows
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO fundamentals (symbol, market, name, pe, dividend_yield, pb,
                                      as_of, source, fetched_at)
            VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(symbol) DO UPDATE SET
                market=excluded.market, name=excluded.name, pe=excluded.pe,
                dividend_yield=excluded.dividend_yield, pb=excluded.pb,
                as_of=excluded.as_of, source=excluded.source, fetched_at=excluded.fetched_at
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def get_fundamentals(symbol: str) -> dict | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM fundamentals WHERE symbol = ?", (symbol,)).fetchone()
    return dict(row) if row else None


def list_fundamentals(market: str | None = None) -> list[dict]:
    conn = get_conn()
    if market:
        rows = conn.execute(
            "SELECT * FROM fundamentals WHERE market = ? ORDER BY symbol", (market,)
        ).fetchall()
    else:
        rows = conn.execute("SELECT * FROM fundamentals ORDER BY market, symbol").fetchall()
    return [dict(r) for r in rows]



# --- world_news：國外／美國新聞（signal-brief 的 120 個 feed）---


def upsert_world_news(rows: Iterable[dict]) -> int:
    now = int(time.time() * 1000)
    payload = [
        (
            r["id"], r["title"], r.get("title_zh"), r["link"], r.get("summary"),
            r.get("source"), r.get("category"), r.get("weight", 1.0), r.get("style"),
            r.get("lang", "en"), r.get("published_at"), now,
        )
        for r in rows
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO world_news (id, title, title_zh, link, summary, source, category,
                                    weight, style, lang, published_at, fetched_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                title=excluded.title, title_zh=COALESCE(excluded.title_zh, world_news.title_zh),
                link=excluded.link, summary=excluded.summary, source=excluded.source,
                category=excluded.category, weight=excluded.weight, style=excluded.style,
                published_at=excluded.published_at, fetched_at=excluded.fetched_at
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def list_world_news(
    category: str | None = None, limit: int = 60, offset: int = 0
) -> list[dict]:
    conn = get_conn()
    if category:
        rows = conn.execute(
            "SELECT * FROM world_news WHERE category = ? "
            "ORDER BY weight DESC, COALESCE(published_at,0) DESC LIMIT ? OFFSET ?",
            (category, limit, offset),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM world_news "
            "ORDER BY weight DESC, COALESCE(published_at,0) DESC LIMIT ? OFFSET ?",
            (limit * 4, offset),
        ).fetchall()

    items = [dict(r) for r in rows]
    if category:
        return items

    # 「全部」不能只按權重排：Sina Sports 的 weight 是 4.0（全清單最高），
    # 純權重排序會讓運動新聞佔滿前面幾列。改成類別輪流取，讓 13 類都露出。
    by_cat: dict[str, list[dict]] = {}
    for item in items:
        by_cat.setdefault(item["category"], []).append(item)

    order = sorted(by_cat, key=lambda c: -max(i["weight"] for i in by_cat[c]))
    picked: list[dict] = []
    while len(picked) < limit and any(by_cat[c] for c in order):
        for c in order:
            if by_cat[c] and len(picked) < limit:
                picked.append(by_cat[c].pop(0))
    return picked


def world_news_categories() -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT category, COUNT(*) AS count, MAX(fetched_at) AS updated_at "
        "FROM world_news GROUP BY category ORDER BY count DESC"
    ).fetchall()
    return [dict(r) for r in rows]


def world_news_updated_at() -> int | None:
    conn = get_conn()
    row = conn.execute("SELECT MAX(fetched_at) AS t FROM world_news").fetchone()
    return int(row["t"]) if row and row["t"] else None
