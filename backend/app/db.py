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
CREATE TABLE IF NOT EXISTS tw_revenue (
    symbol        TEXT NOT NULL,
    period        TEXT NOT NULL,
    market        TEXT NOT NULL,
    name          TEXT,
    industry      TEXT,
    revenue       REAL,
    mom_pct       REAL,
    yoy_pct       REAL,
    cum_revenue   REAL,
    cum_yoy_pct   REAL,
    as_of         TEXT,
    source        TEXT,
    fetched_at    INTEGER,
    PRIMARY KEY (symbol, period)
);
CREATE INDEX IF NOT EXISTS idx_tw_revenue_symbol ON tw_revenue(symbol, period DESC);
CREATE TABLE IF NOT EXISTS tw_financials (
    symbol               TEXT NOT NULL,
    year                 INTEGER NOT NULL,
    season               INTEGER NOT NULL,
    market               TEXT NOT NULL,
    name                 TEXT,
    statement_type       TEXT,
    statement_label      TEXT,
    revenue              REAL,
    gross_profit         REAL,
    gross_margin_pct     REAL,
    operating_income     REAL,
    operating_margin_pct REAL,
    pretax_income        REAL,
    net_income           REAL,
    parent_net_income    REAL,
    net_margin_pct       REAL,
    eps                  REAL,
    total_assets         REAL,
    total_liabilities    REAL,
    total_equity         REAL,
    parent_equity        REAL,
    debt_ratio_pct       REAL,
    book_value_per_share REAL,
    roe_annualized_pct   REAL,
    as_of                TEXT,
    source               TEXT,
    fetched_at           INTEGER,
    PRIMARY KEY (symbol, year, season)
);
CREATE INDEX IF NOT EXISTS idx_tw_financials_symbol ON tw_financials(symbol, year DESC, season DESC);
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
CREATE TABLE IF NOT EXISTS feed_health (
    task            TEXT NOT NULL,
    url             TEXT NOT NULL,
    market          TEXT,
    source          TEXT,
    ok              INTEGER,
    items           INTEGER DEFAULT 0,
    latency_ms      INTEGER,
    http_status     INTEGER,
    error           TEXT,
    not_modified    INTEGER DEFAULT 0,
    checked_at      INTEGER,
    last_success_at INTEGER,
    etag            TEXT,
    last_modified   TEXT,
    PRIMARY KEY (task, url)
);
CREATE TABLE IF NOT EXISTS sec_filings (
    accession   TEXT PRIMARY KEY,
    symbol      TEXT NOT NULL,
    cik         TEXT,
    company     TEXT,
    form        TEXT,
    filing_date TEXT,
    report_date TEXT,
    description TEXT,
    link        TEXT,
    fetched_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_sec_filings_date ON sec_filings(filing_date DESC);
CREATE INDEX IF NOT EXISTS idx_sec_filings_symbol ON sec_filings(symbol, filing_date DESC);
CREATE TABLE IF NOT EXISTS read_later (
    id             TEXT PRIMARY KEY,
    kind           TEXT NOT NULL DEFAULT 'news',
    title          TEXT NOT NULL,
    original_title TEXT,
    summary        TEXT,
    source         TEXT,
    published_at   INTEGER,
    link           TEXT,
    market         TEXT,
    meta           TEXT,
    symbols        TEXT,
    saved_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_read_later_saved ON read_later(saved_at DESC);
CREATE TABLE IF NOT EXISTS daily_reports (
    report_date  TEXT PRIMARY KEY,
    payload      TEXT NOT NULL,
    generated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_daily_reports_generated ON daily_reports(generated_at DESC);
CREATE TABLE IF NOT EXISTS paper_account (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    cash_twd    REAL NOT NULL,
    cash_usd    REAL NOT NULL,
    initial_twd REAL NOT NULL,
    initial_usd REAL NOT NULL,
    created_at  INTEGER NOT NULL,
    reset_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_orders (
    id            TEXT PRIMARY KEY,
    ts            INTEGER NOT NULL,
    updated_at    INTEGER,
    market        TEXT NOT NULL,
    symbol        TEXT NOT NULL,
    name          TEXT,
    side          TEXT NOT NULL,
    order_type    TEXT NOT NULL,
    quantity      REAL NOT NULL,
    limit_price   REAL,
    status        TEXT NOT NULL,
    filled_price  REAL,
    filled_qty    REAL NOT NULL DEFAULT 0,
    gross         REAL,
    fee           REAL NOT NULL DEFAULT 0,
    tax           REAL NOT NULL DEFAULT 0,
    currency      TEXT NOT NULL,
    strategy      TEXT NOT NULL DEFAULT '',
    strategy_name TEXT,
    realized_pnl  REAL,
    note          TEXT,
    quote_price   REAL,
    quote_ts      INTEGER,
    quote_source  TEXT,
    quote_as_of   TEXT
);
CREATE INDEX IF NOT EXISTS idx_paper_orders_ts ON paper_orders(ts DESC);
CREATE INDEX IF NOT EXISTS idx_paper_orders_status ON paper_orders(status);
CREATE TABLE IF NOT EXISTS paper_positions (
    symbol       TEXT NOT NULL,
    strategy     TEXT NOT NULL DEFAULT '',
    market       TEXT NOT NULL,
    name         TEXT,
    currency     TEXT NOT NULL,
    quantity     REAL NOT NULL,
    avg_cost     REAL NOT NULL,
    realized_pnl REAL NOT NULL DEFAULT 0,
    opened_at    INTEGER,
    updated_at   INTEGER,
    PRIMARY KEY (symbol, strategy)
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


SCHEMA_VERSION = 9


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


# ---------- 新聞來源健康 ----------

def upsert_feed_health(task: str, rows: Iterable[dict]) -> int:
    """寫入各 RSS 來源的抓取狀態（成功、延遲、HTTP 碼、ETag／Last-Modified）。"""
    payload = [
        (
            task,
            r["url"],
            r.get("market"),
            r.get("source"),
            1 if r.get("ok") else 0,
            int(r.get("items") or 0),
            r.get("latency_ms"),
            r.get("http_status"),
            (r.get("error") or None),
            1 if r.get("not_modified") else 0,
            r.get("checked_at") or int(time.time() * 1000),
            r.get("last_success_at"),
            r.get("etag"),
            r.get("last_modified"),
        )
        for r in rows
        if r.get("url")
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO feed_health (task, url, market, source, ok, items, latency_ms,
                                     http_status, error, not_modified, checked_at,
                                     last_success_at, etag, last_modified)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(task, url) DO UPDATE SET
                market=excluded.market, source=excluded.source, ok=excluded.ok,
                items=excluded.items, latency_ms=excluded.latency_ms,
                http_status=excluded.http_status, error=excluded.error,
                not_modified=excluded.not_modified, checked_at=excluded.checked_at,
                last_success_at=COALESCE(excluded.last_success_at, feed_health.last_success_at),
                etag=COALESCE(excluded.etag, feed_health.etag),
                last_modified=COALESCE(excluded.last_modified, feed_health.last_modified)
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def list_feed_health(task: str = "news", market: str | None = None) -> list[dict]:
    conn = get_conn()
    if market:
        rows = conn.execute(
            "SELECT * FROM feed_health WHERE task = ? AND market = ? ORDER BY market, source",
            (task, market),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM feed_health WHERE task = ? ORDER BY market, source", (task,)
        ).fetchall()
    return [dict(row) for row in rows]


def feed_health_map(task: str = "news") -> dict[str, dict]:
    """以 URL 為鍵的來源狀態，供下一輪條件式 GET 帶 ETag／Last-Modified。"""
    return {row["url"]: row for row in list_feed_health(task)}


# ---------- 美股 SEC EDGAR 申報 ----------

def upsert_sec_filings(rows: Iterable[dict]) -> int:
    now = int(time.time() * 1000)
    payload = [
        (
            r["accession"], r["symbol"], r.get("cik"), r.get("company"), r.get("form"),
            r.get("filing_date"), r.get("report_date"), r.get("description"),
            r.get("link"), r.get("fetched_at") or now,
        )
        for r in rows
        if r.get("accession") and r.get("symbol")
    ]
    if not payload:
        return 0
    conn = get_conn()
    with _lock:
        conn.executemany(
            """
            INSERT INTO sec_filings (accession, symbol, cik, company, form, filing_date,
                                     report_date, description, link, fetched_at)
            VALUES (?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(accession) DO UPDATE SET
                symbol=excluded.symbol, cik=excluded.cik, company=excluded.company,
                form=excluded.form, filing_date=excluded.filing_date,
                report_date=excluded.report_date, description=excluded.description,
                link=excluded.link, fetched_at=excluded.fetched_at
            """,
            payload,
        )
        conn.commit()
    return len(payload)


def list_sec_filings(
    symbol: str | None = None, form: str | None = None, limit: int = 60
) -> list[dict]:
    conn = get_conn()
    clauses: list[str] = []
    params: list = []
    if symbol:
        clauses.append("UPPER(symbol) = ?")
        params.append(symbol.upper())
    if form:
        clauses.append("UPPER(form) = ?")
        params.append(form.upper())
    where = ("WHERE " + " AND ".join(clauses) + " ") if clauses else ""
    params.append(limit)
    rows = conn.execute(
        "SELECT accession, symbol, cik, company, form, filing_date, report_date, "
        "description, link, fetched_at FROM sec_filings "
        f"{where}ORDER BY filing_date DESC, symbol ASC, accession DESC LIMIT ?",
        params,
    ).fetchall()
    return [dict(row) for row in rows]


def sec_filings_symbols() -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT symbol, MAX(company) AS company, COUNT(*) AS count, MAX(filing_date) AS latest_date "
        "FROM sec_filings GROUP BY symbol ORDER BY latest_date DESC, symbol ASC"
    ).fetchall()
    return [dict(row) for row in rows]


def sec_filings_updated_at() -> int | None:
    conn = get_conn()
    row = conn.execute("SELECT MAX(fetched_at) AS t FROM sec_filings").fetchone()
    return int(row["t"]) if row and row["t"] else None


def sec_filings_total() -> int:
    conn = get_conn()
    row = conn.execute("SELECT COUNT(*) AS c FROM sec_filings").fetchone()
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


# ---------- 台股月營收與季度財報 ----------

def upsert_tw_revenue(rows: Iterable[dict]) -> int:
    conn = get_conn()
    columns = (
        "market", "name", "industry", "revenue", "mom_pct", "yoy_pct",
        "cum_revenue", "cum_yoy_pct", "as_of", "source", "fetched_at",
    )
    count = 0
    with _lock:
        for row in rows:
            values = [row.get(column) for column in columns]
            assignments = ", ".join(
                f"{column} = COALESCE(excluded.{column}, {column})" for column in columns
            )
            conn.execute(
                "INSERT INTO tw_revenue (symbol, period, " + ", ".join(columns) + ") "
                "VALUES (?, ?, " + ", ".join("?" for _ in columns) + ") "
                f"ON CONFLICT(symbol, period) DO UPDATE SET {assignments}",
                (row["symbol"], row["period"], *values),
            )
            count += 1
        conn.commit()
    return count


def tw_revenue_for_symbol(symbol: str, limit: int = 12) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM tw_revenue WHERE symbol = ? ORDER BY period DESC LIMIT ?",
        (symbol, limit),
    ).fetchall()
    return [dict(r) for r in rows]


def upsert_tw_financials(rows: Iterable[dict]) -> int:
    conn = get_conn()
    columns = (
        "market", "name", "statement_type", "statement_label",
        "revenue", "gross_profit", "gross_margin_pct",
        "operating_income", "operating_margin_pct",
        "pretax_income", "net_income", "parent_net_income", "net_margin_pct", "eps",
        "total_assets", "total_liabilities", "total_equity", "parent_equity",
        "debt_ratio_pct", "book_value_per_share", "roe_annualized_pct",
        "as_of", "source", "fetched_at",
    )
    count = 0
    with _lock:
        for row in rows:
            values = [row.get(column) for column in columns]
            assignments = ", ".join(
                f"{column} = COALESCE(excluded.{column}, {column})" for column in columns
            )
            conn.execute(
                "INSERT INTO tw_financials (symbol, year, season, " + ", ".join(columns) + ") "
                "VALUES (?, ?, ?, " + ", ".join("?" for _ in columns) + ") "
                f"ON CONFLICT(symbol, year, season) DO UPDATE SET {assignments}",
                (row["symbol"], row["year"], row["season"], *values),
            )
            count += 1
        conn.commit()
    return count


def tw_financials_for_symbol(symbol: str, limit: int = 8) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM tw_financials WHERE symbol = ? "
        "ORDER BY year DESC, season DESC LIMIT ?",
        (symbol, limit),
    ).fetchall()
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


def _json_list(raw) -> list:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return []
    return parsed if isinstance(parsed, list) else []


# ---------- 新聞：日報用的時間範圍查詢 ----------

def list_news_since(since_ms: int, market: str | None = None, limit: int = 400) -> list[dict]:
    """取某個時間點之後的新聞（SQL 過濾，供每日日報彙整用）。"""
    conn = get_conn()
    params: list = [int(since_ms)]
    sql = (
        "SELECT id, market, source, title, summary, link, published_at FROM news "
        "WHERE COALESCE(CAST(published_at AS INTEGER), fetched_at, 0) >= ?"
    )
    if market:
        sql += " AND market = ?"
        params.append(market)
    sql += " ORDER BY COALESCE(CAST(published_at AS INTEGER), fetched_at, 0) DESC LIMIT ?"
    params.append(max(1, min(int(limit), 1000)))
    rows = conn.execute(sql, params).fetchall()
    return [dict(row) for row in rows]


def list_world_news_since(since_ms: int, limit: int = 400) -> list[dict]:
    """取某個時間點之後的國際新聞（SQL 過濾，供每日日報彙整用）。"""
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM world_news "
        "WHERE COALESCE(CAST(published_at AS INTEGER), fetched_at, 0) >= ? "
        "ORDER BY weight DESC, COALESCE(CAST(published_at AS INTEGER), fetched_at, 0) DESC "
        "LIMIT ?",
        (int(since_ms), max(1, min(int(limit), 1000))),
    ).fetchall()
    return [dict(row) for row in rows]


# ---------- 稍後閱讀（收藏新聞，存本機 SQLite；靜態版改存 localStorage） ----------

def list_read_later() -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT id, kind, title, original_title, summary, source, published_at, link, "
        "market, meta, symbols, saved_at FROM read_later "
        "ORDER BY saved_at DESC, id ASC"
    ).fetchall()
    items: list[dict] = []
    for row in rows:
        item = dict(row)
        item["meta"] = _json_list(item.get("meta"))
        item["symbols"] = _json_list(item.get("symbols"))
        items.append(item)
    return items


def get_read_later(item_id: str) -> dict | None:
    conn = get_conn()
    row = conn.execute(
        "SELECT id, kind, title, original_title, summary, source, published_at, link, "
        "market, meta, symbols, saved_at FROM read_later WHERE id = ?",
        (item_id,),
    ).fetchone()
    if not row:
        return None
    item = dict(row)
    item["meta"] = _json_list(item.get("meta"))
    item["symbols"] = _json_list(item.get("symbols"))
    return item


def upsert_read_later(item: dict) -> dict:
    """新增收藏；已存在時更新內容但保留原本的收藏時間與排序。"""
    now = int(item.get("saved_at") or time.time() * 1000)
    conn = get_conn()
    with _lock:
        conn.execute(
            """
            INSERT INTO read_later (id, kind, title, original_title, summary, source,
                                    published_at, link, market, meta, symbols, saved_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET
                kind=excluded.kind, title=excluded.title,
                original_title=excluded.original_title, summary=excluded.summary,
                source=excluded.source, published_at=excluded.published_at,
                link=excluded.link, market=excluded.market, meta=excluded.meta,
                symbols=excluded.symbols
            """,
            (
                item["id"],
                item.get("kind") or "news",
                item["title"],
                item.get("original_title"),
                item.get("summary"),
                item.get("source"),
                item.get("published_at"),
                item.get("link"),
                item.get("market"),
                json.dumps(item.get("meta") or [], ensure_ascii=False),
                json.dumps(item.get("symbols") or [], ensure_ascii=False),
                now,
            ),
        )
        conn.commit()
    return get_read_later(item["id"]) or {}


def delete_read_later(item_id: str) -> bool:
    conn = get_conn()
    with _lock:
        cur = conn.execute("DELETE FROM read_later WHERE id = ?", (item_id,))
        conn.commit()
    return cur.rowcount > 0


# ---------- 每日日報（SQL 彙整＋Agent 產出，依日期快取） ----------

def get_daily_report(report_date: str) -> dict | None:
    conn = get_conn()
    row = conn.execute(
        "SELECT payload, generated_at FROM daily_reports WHERE report_date = ?",
        (report_date,),
    ).fetchone()
    if not row:
        return None
    try:
        payload = json.loads(row["payload"])
    except (TypeError, ValueError):
        return None
    if not isinstance(payload, dict):
        return None
    payload.setdefault("report_date", report_date)
    payload.setdefault("generated_at", int(row["generated_at"] or 0))
    return payload


def save_daily_report(report_date: str, payload: dict) -> None:
    now = int(payload.get("generated_at") or time.time() * 1000)
    conn = get_conn()
    with _lock:
        conn.execute(
            "INSERT INTO daily_reports (report_date, payload, generated_at) VALUES (?, ?, ?) "
            "ON CONFLICT(report_date) DO UPDATE SET "
            "payload = excluded.payload, generated_at = excluded.generated_at",
            (report_date, json.dumps(payload, ensure_ascii=False), now),
        )
        conn.commit()


def list_daily_reports(limit: int = 14) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT report_date, payload, generated_at FROM daily_reports "
        "ORDER BY report_date DESC LIMIT ?",
        (max(1, min(int(limit), 60)),),
    ).fetchall()
    out: list[dict] = []
    for row in rows:
        try:
            payload = json.loads(row["payload"])
        except (TypeError, ValueError):
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        out.append(
            {
                "report_date": row["report_date"],
                "generated_at": int(row["generated_at"] or 0),
                "payload": payload,
            }
        )
    return out


# ---------- 虛擬交易（紙上交易模擬；與真實券商無關） ----------

def paper_get_account() -> dict | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM paper_account WHERE id = 1").fetchone()
    return dict(row) if row else None


def paper_reset_account(cash_twd: float, cash_usd: float) -> dict:
    conn = get_conn()
    now = int(time.time() * 1000)
    with _lock:
        existing = conn.execute("SELECT created_at FROM paper_account WHERE id = 1").fetchone()
        created = int(existing["created_at"]) if existing else now
        conn.execute(
            "INSERT INTO paper_account (id, cash_twd, cash_usd, initial_twd, initial_usd, created_at, reset_at) "
            "VALUES (1, ?, ?, ?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET cash_twd=excluded.cash_twd, cash_usd=excluded.cash_usd, "
            "initial_twd=excluded.initial_twd, initial_usd=excluded.initial_usd, "
            "reset_at=excluded.reset_at",
            (cash_twd, cash_usd, cash_twd, cash_usd, created, now),
        )
        conn.execute("DELETE FROM paper_orders")
        conn.execute("DELETE FROM paper_positions")
        conn.commit()
    return paper_get_account() or {}


def paper_adjust_cash(twd_delta: float = 0.0, usd_delta: float = 0.0) -> dict:
    conn = get_conn()
    with _lock:
        conn.execute(
            "UPDATE paper_account SET cash_twd = cash_twd + ?, cash_usd = cash_usd + ? WHERE id = 1",
            (twd_delta, usd_delta),
        )
        conn.commit()
    return paper_get_account() or {}


def paper_list_orders(limit: int = 200) -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM paper_orders ORDER BY ts DESC, id DESC LIMIT ?",
        (max(1, min(int(limit), 500)),),
    ).fetchall()
    return [dict(row) for row in rows]


def paper_get_order(order_id: str) -> dict | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM paper_orders WHERE id = ?", (order_id,)).fetchone()
    return dict(row) if row else None


def paper_insert_order(order: dict) -> dict:
    conn = get_conn()
    columns = (
        "id", "ts", "updated_at", "market", "symbol", "name", "side", "order_type",
        "quantity", "limit_price", "status", "filled_price", "filled_qty", "gross",
        "fee", "tax", "currency", "strategy", "strategy_name", "realized_pnl", "note",
        "quote_price", "quote_ts", "quote_source", "quote_as_of",
    )
    clean: list = []
    for col in columns:
        value = order.get(col)
        if value is None and col in ("fee", "tax", "filled_qty"):
            value = 0
        elif value is None and col == "strategy":
            value = ""
        clean.append(value)
    with _lock:
        conn.execute(
            f"INSERT INTO paper_orders ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)})",
            clean,
        )
        conn.commit()
    return paper_get_order(order["id"]) or {}


def paper_update_order(order_id: str, fields: dict) -> dict | None:
    allowed = {
        "updated_at", "status", "filled_price", "filled_qty", "gross", "fee", "tax",
        "realized_pnl", "note", "quote_price", "quote_ts", "quote_source", "quote_as_of",
    }
    updates = {key: value for key, value in fields.items() if key in allowed}
    if not updates:
        return paper_get_order(order_id)
    conn = get_conn()
    sql = ", ".join(f"{key} = ?" for key in updates)
    with _lock:
        conn.execute(
            f"UPDATE paper_orders SET {sql} WHERE id = ?",
            [*updates.values(), order_id],
        )
        conn.commit()
    return paper_get_order(order_id)


def paper_list_positions() -> list[dict]:
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM paper_positions ORDER BY symbol, strategy"
    ).fetchall()
    return [dict(row) for row in rows]


def paper_get_position(symbol: str, strategy: str) -> dict | None:
    conn = get_conn()
    row = conn.execute(
        "SELECT * FROM paper_positions WHERE symbol = ? AND strategy = ?",
        (symbol, strategy or ""),
    ).fetchone()
    return dict(row) if row else None


def paper_upsert_position(position: dict) -> dict:
    conn = get_conn()
    now = int(time.time() * 1000)
    with _lock:
        conn.execute(
            """
            INSERT INTO paper_positions
                (symbol, strategy, market, name, currency, quantity, avg_cost,
                 realized_pnl, opened_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(symbol, strategy) DO UPDATE SET
                market=excluded.market, name=excluded.name, currency=excluded.currency,
                quantity=excluded.quantity, avg_cost=excluded.avg_cost,
                realized_pnl=excluded.realized_pnl, updated_at=excluded.updated_at
            """,
            (
                position["symbol"],
                position.get("strategy") or "",
                position["market"],
                position.get("name"),
                position["currency"],
                position["quantity"],
                position["avg_cost"],
                position.get("realized_pnl") or 0.0,
                position.get("opened_at") or now,
                now,
            ),
        )
        conn.commit()
    return paper_get_position(position["symbol"], position.get("strategy") or "") or {}


def paper_delete_position(symbol: str, strategy: str) -> bool:
    conn = get_conn()
    with _lock:
        cur = conn.execute(
            "DELETE FROM paper_positions WHERE symbol = ? AND strategy = ?",
            (symbol, strategy or ""),
        )
        conn.commit()
    return cur.rowcount > 0
