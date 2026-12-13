"""SQLite 儲存層：報價快照、K 線、新聞、社群情緒、事件、擷取紀錄。"""
from __future__ import annotations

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
    as_of       TEXT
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
    fetched_at INTEGER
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


SCHEMA_VERSION = 3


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


def init_db() -> None:
    conn = get_conn()
    with _lock:
        conn.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)")
        conn.commit()
        version = int(_meta_get(conn, "schema_version") or 0)
        if version < 2:
            _migrate_volume_to_lots(conn)
        if version < 3:
            _migrate_quotes_columns(conn)
        _meta_set(conn, "schema_version", str(SCHEMA_VERSION))
        conn.commit()


def upsert_quotes(rows: Iterable[dict]) -> int:
    payload = [
        (
            r["symbol"], r["market"], r.get("name"), r.get("price"), r.get("prev_close"),
            r.get("change"), r.get("change_pct"), r.get("open"), r.get("high"), r.get("low"),
            r.get("volume"), r.get("turnover"), r.get("ts") or int(time.time() * 1000), r.get("source"),
            1 if r.get("delayed") else 0, r.get("as_of"),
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
                                open, high, low, volume, turnover, ts, source, delayed, as_of)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(symbol) DO UPDATE SET
                market=excluded.market, name=excluded.name, price=excluded.price,
                prev_close=excluded.prev_close, change=excluded.change,
                change_pct=excluded.change_pct, open=excluded.open, high=excluded.high,
                low=excluded.low, volume=excluded.volume, turnover=excluded.turnover,
                ts=excluded.ts, delayed=excluded.delayed, as_of=excluded.as_of,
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
         r.get("body"), r.get("likes"), r.get("created_at"), now)
        for r in rows
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO sentiment (id, symbol, market, author, sentiment, body, likes, created_at, fetched_at)
            VALUES (?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                sentiment=excluded.sentiment, body=excluded.body,
                likes=excluded.likes, created_at=excluded.created_at, fetched_at=excluded.fetched_at
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def list_sentiment(symbol: str, limit: int = 30) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT id, symbol, market, author, sentiment, body, likes, created_at FROM sentiment "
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
