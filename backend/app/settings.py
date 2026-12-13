"""使用者自訂設定的儲存層（本機 SQLite，key = desktop）。

設定內容是純 JSON（前端 lib/settings.ts 的 AppSettings 形狀），
後端不做格式綁定，只負責存、讀、匯出、匯入與更新時間。
"""
from __future__ import annotations

import json
import time

from . import db

KEY = "desktop"
MAX_BYTES = 512 * 1024


def get_settings() -> dict:
    """讀取目前設定；沒有存過就回空物件（前端會合併自己的預設值）。"""
    row = db.get_setting(KEY)
    if not row:
        return {"settings": {}, "updated_at": 0}
    payload = dict(row)
    payload.pop("_updated_at", None)
    updated_at = int(row.get("_updated_at") or 0)
    return {"settings": payload, "updated_at": updated_at}


def save_settings(payload: dict) -> dict:
    """寫入設定；回傳寫入時間。"""
    if not isinstance(payload, dict):
        raise ValueError("設定必須是 JSON 物件")
    text = json.dumps(payload, ensure_ascii=False)
    if len(text.encode("utf-8")) > MAX_BYTES:
        raise ValueError("設定內容過大（上限 512 KB）")
    updated_at = db.set_setting(KEY, payload)
    return {"ok": True, "updated_at": updated_at}


def export_settings() -> str:
    """匯出為可下載的 JSON 字串（含匯出時間與版本）。"""
    current = get_settings()
    return json.dumps(
        {
            "app": "gupiao-huobi",
            "kind": "settings",
            "exported_at": int(time.time() * 1000),
            "settings": current.get("settings", {}),
        },
        ensure_ascii=False,
        indent=2,
    )


def import_settings(raw: str) -> dict:
    """匯入設定；接受匯出檔內容或直接是設定物件。"""
    if isinstance(raw, (bytes, bytearray)):
        raw = raw.decode("utf-8", "replace")
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"設定 JSON 解析失敗：{exc}") from exc
    else:
        parsed = raw
    if not isinstance(parsed, dict):
        raise ValueError("設定必須是 JSON 物件")
    settings = parsed.get("settings") if isinstance(parsed.get("settings"), dict) else parsed
    return save_settings(settings)
