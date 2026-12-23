"""全球總經與加密市場資金流（免金鑰）。

來源（2026-12-23 實測可用）：

1. **FRED 公開 CSV**：`https://fred.stlouisfed.org/graph/fredgraph.csv?id=<SERIES>`
   免 API key，回純 CSV（表頭 + `日期,值`）。缺值為空字串。

2. **Crypto Fear & Greed**：`https://api.alternative.me/fng/?limit=N`
   回 `{data:[{value, value_classification, timestamp}]}`。

3. **Binance 資金費率**：`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT`
   回 `lastFundingRate`（小數，0.0001 = 0.01%）。

`macro.py` 已有 BLS→FRED 的失业／非农序列；本模組補的是**每日**層級的
利率、波動、匯率，以及加密情緒與杠杆成本，兩者不重疊。
"""
from __future__ import annotations

import asyncio
import csv
import io
import subprocess
from datetime import date, datetime, timedelta, timezone

TAIPEI = timezone(timedelta(hours=8))

FRED_CSV = "https://fred.stlouisfed.org/graph/fredgraph.csv"
FNG_URL = "https://api.alternative.me/fng/"
BINANCE_PREMIUM = "https://fapi.binance.com/fapi/v1/premiumIndex"

# FRED 序列：id → (中文名, 單位, 說明)
SERIES: dict[str, tuple[str, str, str]] = {
    "DGS10": ("美國10年期公債殖利率", "%", "全球無風險利率錨，升貶值直接影響成長股估值。"),
    "DGS2": ("美國2年期公債殖利率", "%", "對聯準會政策最敏感，與10年期構成利差。"),
    "T10Y2Y": ("10年減2年期利差", "%", "負值＝倒掛，歷史上的衰退前兆。"),
    "VIXCLS": ("VIX 波動率指數", "", "標普30選擇器隱含波動，20 以下偏樂觀、30 以上偏恐慌。"),
    "DTWEXBGS": ("美元指數（廣義）", "", "美元強弱；美元強通常壓抑原物料與新興市場。"),
    "DEXTAUS": ("美元／台幣匯率", "TWD", "台幣貶值時外資在台股容易流出。"),
}

FUNDING_SYMBOLS = ("BTCUSDT", "ETHUSDT")


class GlobalFlowError(Exception):
    """全球資金流抓取失敗。"""


def _num(raw) -> float | None:
    text = str(raw if raw is not None else "").strip()
    if text in ("", ".", "NaN"):
        return None
    try:
        return float(text)
    except ValueError:
        return None


async def _fred_get(client, params: dict[str, str]) -> str:
    """抓 FRED CSV：curl 先試，失敗再用 httpx。

    2026-12-23 實測兩個坑：

    * **不要送 `-A Mozilla/5.0`**。FRED 的 CDN 對這個裸 UA 完全不回資料——
      curl 20 秒 timeout、0 bytes；換成 curl 預設 UA 則 1～3 秒就回 200。
      httpx 帶自訂 UA 同樣卡死（ReadError）。
    * 全 history 的 CSV 動輒數百 KB，所以用 `cosd` 只取近幾年。
    """
    query = "&".join(f"{key}={value}" for key, value in params.items())
    full = f"{FRED_CSV}?{query}"

    def _run() -> str:
        proc = subprocess.run(
            ["curl", "-sS", "-m", "40", full],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            stdin=subprocess.DEVNULL,
        )
        if proc.returncode != 0:
            raise GlobalFlowError(f"curl 失敗（code {proc.returncode}）：{proc.stderr.strip()[:200]}")
        return proc.stdout

    try:
        text = (await asyncio.to_thread(_run)).strip()
        # FRED 對不存在的序列回 404 HTML 而非 CSV。
        if text and not text.lstrip().startswith("<"):
            return text
    except Exception:  # noqa: BLE001
        pass

    try:
        resp = await client.get(full, headers={"User-Agent": "curl/8.0"})
    except Exception as exc:  # noqa: BLE001
        raise GlobalFlowError(f"FRED {params.get('id')} 取用失敗：{type(exc).__name__}") from exc
    if resp.status_code != 200:
        raise GlobalFlowError(f"FRED {params.get('id')} 回 {resp.status_code}")
    return resp.text


async def fetch_fred(client, series_id: str, years: int = 5) -> list[dict]:
    """單一 FRED 序列近 `years` 年的日頻歷史（CSV，免 key）。

    全 history 的 CSV 動輒數百 KB、實測會讓 30 秒 timeout 爆掉（ReadError），
    所以用 `cosd` 只取近幾年——分析上也不需要半世紀前的日資料。
    """
    start = (date.today() - timedelta(days=365 * years)).isoformat()
    text = (await _fred_get(client, {"id": series_id, "cosd": start})).strip()
    if not text:
        raise GlobalFlowError(f"FRED {series_id} 回空內容")

    reader = csv.reader(io.StringIO(text))
    rows = list(reader)
    if not rows:
        raise GlobalFlowError(f"FRED {series_id} 無列")

    # 表頭可能是 DATE,XXX 或 observation_date,XXX；兩欄都取最後一欄當值。
    out: list[dict] = []
    for row in rows[1:]:
        if len(row) < 2:
            continue
        day, value = row[0].strip(), _num(row[-1])
        if not day or value is None:
            continue
        out.append({"series": series_id, "date": day, "value": value})
    if not out:
        raise GlobalFlowError(f"FRED {series_id} 沒有可用數值")
    out.sort(key=lambda item: item["date"])
    return out


async def fetch_all_fred(client) -> tuple[list[dict], list[str]]:
    """所有 FRED 序列，各別容錯。"""
    rows: list[dict] = []
    errors: list[str] = []
    for series_id in SERIES:
        try:
            data = await fetch_fred(client, series_id)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"fred:{series_id}: {type(exc).__name__}: {exc}")
            continue
        for item in data:
            item["name"], item["unit"], _ = SERIES[series_id]
            rows.append(item)
    return rows, errors


async def fetch_fear_greed(client, limit: int = 30) -> list[dict]:
    """加密恐懼貪婪指數（最近 limit 天）。"""
    resp = await client.get(FNG_URL, params={"limit": limit})
    if resp.status_code != 200:
        raise GlobalFlowError(f"Fear&Greed 回 {resp.status_code}")
    payload = resp.json()
    data = payload.get("data") or []
    out: list[dict] = []
    for item in data:
        value = _num(item.get("value"))
        stamp = _num(item.get("timestamp"))
        if value is None or stamp is None:
            continue
        out.append(
            {
                "date": datetime.fromtimestamp(int(stamp), TAIPEI).strftime("%Y-%m-%d"),
                "value": value,
                "label": str(item.get("value_classification", "")).strip(),
            }
        )
    if not out:
        raise GlobalFlowError("Fear&Greed 回空資料")
    out.sort(key=lambda item: item["date"])
    return out


async def fetch_funding(client) -> list[dict]:
    """加密資金費率（Binance 永续合约，markPrice 與最新費率）。"""
    out: list[dict] = []
    for symbol in FUNDING_SYMBOLS:
        resp = await client.get(BINANCE_PREMIUM, params={"symbol": symbol})
        if resp.status_code != 200:
            continue
        payload = resp.json()
        rate = _num(payload.get("lastFundingRate"))
        if rate is None:
            continue
        out.append(
            {
                "symbol": symbol,
                "funding_rate": rate,
                "mark_price": _num(payload.get("markPrice")),
                "index_price": _num(payload.get("indexPrice")),
            }
        )
    if not out:
        raise GlobalFlowError("Binance 資金費率全部抓取失敗")
    return out


async def fetch_all(client) -> dict:
    """一次抓齊，各別容錯。"""
    errors: list[str] = []
    result: dict = {}

    try:
        result["fred"], fred_errors = await fetch_all_fred(client)
        errors.extend(fred_errors)
    except Exception as exc:  # noqa: BLE001
        errors.append(f"fred: {type(exc).__name__}: {exc}")

    for key, coro in (
        ("fear_greed", fetch_fear_greed(client)),
        ("funding", fetch_funding(client)),
    ):
        try:
            result[key] = await coro
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{key}: {type(exc).__name__}: {exc}")

    if errors and not result:
        raise GlobalFlowError("；".join(errors))
    result["errors"] = errors
    return result


def latest_by_series(rows: list[dict]) -> dict[str, dict]:
    """FRED 列 → {series: 最新一筆}，供 API 直接吐給前端。"""
    latest: dict[str, dict] = {}
    for item in rows:
        current = latest.get(item["series"])
        if current is None or item["date"] >= current["date"]:
            latest[item["series"]] = item
    return latest