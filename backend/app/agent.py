"""專案諮詢代理：用專案內的策略知識與唯讀查詢回答使用者的問題。

兩種引擎：
- builtin：不需要任何 API Key。關鍵詞檢索 knowledge.py／strategies.py／FAQ，
  並可直接查本機快取（報價、訊號、新聞、事件、配置），離線下載即可用。
- llm：OpenAI 相容的 Chat Completions。預設先探測公開免金鑰免費端點
  （Kilo Auto Free、LLM7.io、OVHcloud 匿名端點），任何裝置連網即可用；
  再探測本機免費節點（Qoder 自訂免費節點、OmniRoute free-coding、
  g4f openrouter/free、LM Studio、Ollama）。也可填入自己的 API Key
  選 DeepSeek／OpenAI／OpenRouter／Gemini／Groq／NVIDIA NIM／ModelScope
  等免費額度供應商或自訂端點；支援 function calling，工具全部是
  query.py 的唯讀查詢，不修改資料庫、不下單。

金鑰只存在本機 SQLite 的 user_settings(key='agent')，不進 settings 匯出、
不寫日誌、不回傳給瀏覽器（GET 只回遮罩提示）。
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import time
import urllib.parse
from collections import OrderedDict
from pathlib import Path
from typing import TypedDict

import httpx

from . import db, query
from .config import USER_AGENT, load_symbols
from .knowledge import TEACHING
from .net import make_ssl_context
from .strategies import DISCLAIMER, STRATEGIES
from .query import QueryError

SETTINGS_KEY = "agent"
MAX_MESSAGE_CHARS = 2000
MAX_HISTORY_MESSAGES = 6
MAX_TOOL_STEPS = 3
CHAT_MAX_TOKENS = 900
TOOL_RESULT_CHARS = 6000
KB_MAX_ENTRIES = 3
CHAT_CACHE_TTL = 1800.0
CHAT_CACHE_MAX = 64
PROBE_TIMEOUT = 0.8
PROBE_TIMEOUT_REMOTE = 3.5
DISCOVERY_TTL = 12.0

# 只有「不依賴即時資料」的重複知識問答會進這個短期快取，避免重複消耗免費 API。
_CHAT_CACHE: "OrderedDict[tuple, tuple[float, dict]]" = OrderedDict()

# 只存本機，不隨前端設定匯出。preset 的 base_url/model 是「空白時採用的預設」。
PRESETS: list[dict] = [
    {
        "id": "auto",
        "label": "自動（免費雲端優先）",
        "description": "免設定跨裝置可用：依序嘗試 Kilo Auto Free、LLM7.io、OVHcloud 匿名端點，再試本機 Qoder／OmniRoute／g4f／LM Studio／Ollama；全部失敗才退回內建知識模式。",
        "base_url": "",
        "model": "",
        "needs_key": False,
        "local": True,
    },
    {
        "id": "free",
        "label": "免費雲端 API（免金鑰）",
        "description": "只使用免金鑰公開端點（Kilo Auto Free、LLM7.io、OVHcloud 匿名），任何裝置連網即可用；限流或失敗時退回內建知識模式。",
        "base_url": "",
        "model": "",
        "needs_key": False,
        "local": True,
    },
    {
        "id": "local",
        "label": "免費本機節點",
        "description": "只使用本機免費節點（Qoder 自訂 free 節點／OmniRoute／g4f／LM Studio／Ollama），失敗時退回內建知識模式。",
        "base_url": "",
        "model": "",
        "needs_key": False,
        "local": True,
    },
    {
        "id": "kilo",
        "label": "Kilo Code（免費模型，可填 Key）",
        "description": "Kilo Gateway 的 kilo-auto/free 免金鑰即可用，會自動輪替免費模型；填入 API Key 可使用更多模型。",
        "base_url": "https://api.kilo.ai/api/gateway",
        "model": "kilo-auto/free",
        "needs_key": False,
    },
    {
        "id": "llm7",
        "label": "LLM7.io（免金鑰，可填 Key）",
        "description": "LLM7.io 公開端點免金鑰即可用；免費額度依 IP 限流，填入 API Key 可提高額度。",
        "base_url": "https://api.llm7.io/v1",
        "model": "gpt-oss:20b",
        "needs_key": False,
    },
    {
        "id": "ovhcloud",
        "label": "OVHcloud AI Endpoints（匿名）",
        "description": "OVHcloud 公開 open-weight 模型端點，匿名免金鑰（約 2 RPM/IP/模型）；填入 API Key 可提高限額。",
        "base_url": "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
        "model": "gpt-oss-120b",
        "needs_key": False,
    },
    {
        "id": "deepseek",
        "label": "DeepSeek",
        "description": "DeepSeek 官方 API，金鑰可用環境變數 DEEPSEEK_API_KEY。",
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-chat",
        "needs_key": True,
        "env_key": "DEEPSEEK_API_KEY",
    },
    {
        "id": "openai",
        "label": "OpenAI",
        "description": "OpenAI 官方 API，金鑰可用環境變數 OPENAI_API_KEY；模型可用「載入可用模型」查詢。",
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
        "needs_key": True,
        "env_key": "OPENAI_API_KEY",
    },
    {
        "id": "openrouter",
        "label": "OpenRouter",
        "description": "OpenRouter 聚合多家模型（含免費模型），金鑰可用環境變數 OPENROUTER_API_KEY。",
        "base_url": "https://openrouter.ai/api/v1",
        "model": "deepseek/deepseek-chat",
        "needs_key": True,
        "env_key": "OPENROUTER_API_KEY",
    },
    {
        "id": "gemini",
        "label": "Google Gemini（OpenAI 相容）",
        "description": "Gemini 的 OpenAI 相容端點，金鑰可用環境變數 GEMINI_API_KEY。",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "model": "gemini-2.5-flash",
        "needs_key": True,
        "env_key": "GEMINI_API_KEY",
    },
    {
        "id": "groq",
        "label": "Groq",
        "description": "Groq 高速推論 API，金鑰可用環境變數 GROQ_API_KEY。",
        "base_url": "https://api.groq.com/openai/v1",
        "model": "llama-3.3-70b-versatile",
        "needs_key": True,
        "env_key": "GROQ_API_KEY",
    },
    {
        "id": "nvidia",
        "label": "NVIDIA NIM（免費額度）",
        "description": "NVIDIA NIM OpenAI 相容端點，需自備 API Key；免費額度依 NVIDIA 公告。",
        "base_url": "https://integrate.api.nvidia.com/v1",
        "model": "",
        "needs_key": True,
        "auto_model": True,
    },
    {
        "id": "modelscope",
        "label": "ModelScope 魔搭（免費額度）",
        "description": "ModelScope 推論 API，需自備 API Key；免費額度與可用模型依官方公告，模型可留空自動取得。",
        "base_url": "https://api-inference.modelscope.cn/v1",
        "model": "",
        "needs_key": True,
        "auto_model": True,
    },
    {
        "id": "opencode",
        "label": "OpenCode Zen（免費模型）",
        "description": "OpenCode Zen OpenAI 相容端點，免費模型與額度依官方公告；模型可留空自動取得。",
        "base_url": "https://opencode.ai/zen/v1",
        "model": "",
        "needs_key": True,
        "auto_model": True,
    },
    {
        "id": "siliconflow",
        "label": "SiliconFlow 矽基流動（免費額度）",
        "description": "SiliconFlow OpenAI 相容端點，需自備 API Key；免費額度依官方公告，模型可留空自動取得。",
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "",
        "needs_key": True,
        "auto_model": True,
    },
    {
        "id": "chutes",
        "label": "Chutes（免費額度）",
        "description": "Chutes OpenAI 相容端點，需自備 API Key；免費額度依官方公告，模型可留空自動取得。",
        "base_url": "https://llm.chutes.ai/v1",
        "model": "",
        "needs_key": True,
        "auto_model": True,
    },
    {
        "id": "mistral",
        "label": "Mistral（免費額度）",
        "description": "Mistral 官方 API，需自備 API Key；可設環境變數 MISTRAL_API_KEY，免費額度依官方公告。",
        "base_url": "https://api.mistral.ai/v1",
        "model": "mistral-small-latest",
        "needs_key": True,
        "env_key": "MISTRAL_API_KEY",
    },
    {
        "id": "zai",
        "label": "Z AI（免費額度）",
        "description": "Z AI OpenAI 相容端點，需自備 API Key；免費額度依官方公告，模型可留空自動取得。",
        "base_url": "https://api.z.ai/api/paas/v4",
        "model": "",
        "needs_key": True,
        "auto_model": True,
    },
    {
        "id": "lmstudio",
        "label": "LM Studio（本機）",
        "description": "本機 LM Studio 的 OpenAI 相容伺服器，不需 API Key；模型可留空自動取得。",
        "base_url": "http://127.0.0.1:1234/v1",
        "model": "",
        "needs_key": False,
        "local": True,
    },
    {
        "id": "ollama",
        "label": "Ollama（本機）",
        "description": "本機 Ollama 的 OpenAI 相容端點，不需 API Key；模型可留空自動取得。",
        "base_url": "http://127.0.0.1:11434/v1",
        "model": "",
        "needs_key": False,
        "local": True,
    },
    {
        "id": "custom",
        "label": "自訂 OpenAI 相容端點",
        "description": "任何支援 /chat/completions 與 /models 的端點（例如 vLLM、one-api、閘道器）。",
        "base_url": "",
        "model": "",
        "needs_key": False,
    },
]
PRESET_BY_ID = {p["id"]: p for p in PRESETS}

_PUBLIC_FREE_KNOWN = [
    {"provider": "kilo", "label": "Kilo Auto Free（免金鑰）", "base_url": "https://api.kilo.ai/api/gateway", "model": "kilo-auto/free"},
    {"provider": "llm7", "label": "LLM7.io（免金鑰）", "base_url": "https://api.llm7.io/v1", "model": "gpt-oss:20b"},
    {"provider": "ovhcloud", "label": "OVHcloud AI Endpoints（匿名）", "base_url": "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", "model": "gpt-oss-120b"},
]
_FREE_KNOWN = [
    {"provider": "omni-route", "label": "OmniRoute free-coding", "base_url": "http://127.0.0.1:20129/v1", "model": "free-coding"},
    {"provider": "g4f", "label": "g4f openrouter/free", "base_url": "http://127.0.0.1:8318/v1", "model": "openrouter/free"},
]
_LOCAL_KNOWN = [
    {"provider": "lmstudio", "label": "LM Studio 本機", "base_url": "http://127.0.0.1:1234/v1", "model": ""},
    {"provider": "ollama", "label": "Ollama 本機", "base_url": "http://127.0.0.1:11434/v1", "model": ""},
]


class AgentError(Exception):
    """代理層錯誤（對應前端可讀訊息）。"""

    def __init__(self, kind: str, message: str, *, status: int | None = None):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.status = status

    def to_dict(self) -> dict:
        return {"ok": False, "error": {"kind": self.kind, "message": self.message}}


# ---------------------------------------------------------------------------
# 設定與本機免費節點
# ---------------------------------------------------------------------------

def _loopback_origin(url: str) -> str:
    try:
        parts = urllib.parse.urlsplit((url or "").strip())
        host = (parts.hostname or "").lower()
        if parts.scheme not in ("http", "https"):
            return ""
        if host not in ("127.0.0.1", "localhost", "::1"):
            return ""
        port = parts.port or (443 if parts.scheme == "https" else 80)
        return f"{parts.scheme}://{host}:{port}"
    except ValueError:
        return ""


def _normalize_base_url(url: str) -> str:
    text = (url or "").strip()
    if not text:
        return ""
    if text.endswith("/chat/completions"):
        text = text[: -len("/chat/completions")]
    if text.endswith("/models"):
        text = text[: -len("/models")]
    return text.rstrip("/")


def _validate_base_url(url: str) -> str:
    cleaned = _normalize_base_url(url)
    if not cleaned:
        return ""
    try:
        parts = urllib.parse.urlsplit(cleaned)
    except ValueError as exc:
        raise AgentError("invalid_argument", "API Base URL 格式不正確") from exc
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise AgentError("invalid_argument", "API Base URL 必須是 http:// 或 https:// 開頭的完整網址")
    if parts.username or parts.password:
        raise AgentError("invalid_argument", "API Base URL 不可包含帳號或密碼，請改用 API Key 欄位")
    return cleaned


def _qoder_local_providers() -> list[dict]:
    """讀取本機 Qoder 設定中的 loopback OpenAI 相容節點（只取端點設定，不對外輸出金鑰）。"""
    path = Path.home() / ".qoder" / "settings.json"
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    providers = raw.get("providers")
    if not isinstance(providers, dict):
        return []
    found: list[dict] = []
    for item in providers.values():
        if not isinstance(item, dict):
            continue
        if str(item.get("type") or "") != "openai-compatible":
            continue
        base = _normalize_base_url(str(item.get("baseUrl") or ""))
        if not _loopback_origin(base):
            continue
        entry_models = item.get("models")
        model_ids: list[str] = []
        if isinstance(entry_models, list):
            for m in entry_models:
                if isinstance(m, dict) and isinstance(m.get("model"), str) and m["model"].strip():
                    model_ids.append(m["model"].strip())
        model = str(item.get("model") or (model_ids[0] if model_ids else "")).strip()
        if not model and not model_ids:
            continue
        display = str(item.get("displayName") or model).strip()
        is_free = "free" in display.lower() or "free" in model.lower()
        api_key = item.get("apiKey") if isinstance(item.get("apiKey"), str) else ""
        found.append(
            {
                "provider": "qoder-free" if is_free else "qoder-local",
                "label": display,
                "base_url": base,
                "model": model,
                "models": model_ids or ([model] if model else []),
                "api_key": api_key,
                "is_free": is_free,
            }
        )
    # 免費節點排在前面，其餘保持檔案順序
    found.sort(key=lambda x: 0 if x["is_free"] else 1)
    return found


def _normalize_free_scope(provider: str) -> str:
    return provider if provider in ("auto", "free", "local") else "auto"


def _free_candidate_pool(scope: str = "auto") -> list[dict]:
    """組出候選順序。

    auto：環境變數 > 公開免金鑰雲端 > Qoder 免費 node > 已知本機免費端點 > Qoder 本機 > LM Studio/Ollama
    free：環境變數 > 公開免金鑰雲端
    local：Qoder 免費 node > 已知本機免費端點 > Qoder 本機 > LM Studio/Ollama
    """
    scope = _normalize_free_scope(scope)
    pool: list[dict] = []
    seen_bases: set[str] = set()
    qoder = _qoder_local_providers()
    qoder_by_base = {p["base_url"]: p for p in qoder}

    if scope in ("auto", "free"):
        env_base = _normalize_base_url(os.environ.get("GUP_AGENT_FREE_BASE_URL", ""))
        if env_base:
            env_key = os.environ.get("GUP_AGENT_FREE_API_KEY", "")
            env_model = os.environ.get("GUP_AGENT_FREE_MODEL", "").strip()
            pool.append(
                {
                    "provider": "free-env",
                    "label": "環境變數指定的免費節點",
                    "base_url": env_base,
                    "model": env_model,
                    "api_key": env_key,
                }
            )
            seen_bases.add(env_base)

    def add(entry: dict, api_key: str = ""):
        base = entry["base_url"]
        if base in seen_bases:
            return
        seen_bases.add(base)
        pool.append(
            {
                "provider": entry["provider"],
                "label": entry["label"],
                "base_url": base,
                "model": entry.get("model", ""),
                "api_key": api_key,
            }
        )

    if scope in ("auto", "free"):
        for entry in _PUBLIC_FREE_KNOWN:
            add(entry, "")

    if scope in ("auto", "local"):
        for p in qoder:
            if p["is_free"]:
                add(
                    {"provider": "qoder-free", "label": p["label"], "base_url": p["base_url"], "model": p["model"]},
                    p.get("api_key", ""),
                )

        for entry in _FREE_KNOWN:
            known = qoder_by_base.get(entry["base_url"])
            key = (known or {}).get("api_key") or os.environ.get("GUP_AGENT_FREE_API_KEY", "")
            add(entry, key)

        for p in qoder:
            if not p["is_free"]:
                label = p["label"] if "本機" in p["label"] else f"{p['label']}（本機）"
                add(
                    {"provider": "qoder-local", "label": label, "base_url": p["base_url"], "model": p["model"]},
                    p.get("api_key", ""),
                )

        for entry in _LOCAL_KNOWN:
            add(entry, "")

    return pool


async def _fetch_models(base_url: str, api_key: str = "", timeout: float = 5.0) -> list[str]:
    base = _normalize_base_url(base_url)
    if not base:
        raise AgentError("invalid_argument", "尚未設定 API Base URL")
    headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=min(timeout, 2.0)),
            verify=make_ssl_context(),
            follow_redirects=False,
        ) as client:
            resp = await client.get(f"{base}/models", headers=headers)
    except httpx.TimeoutException as exc:
        raise AgentError("provider_timeout", f"連線模型服務逾時（{base}）") from exc
    except httpx.HTTPError as exc:
        raise AgentError("provider_unreachable", f"無法連線到模型服務（{base}）：{type(exc).__name__}") from exc
    if resp.status_code != 200:
        raise _status_error(resp.status_code, resp.text, api_key)
    try:
        payload = resp.json()
    except ValueError as exc:
        raise AgentError("provider_error", "模型服務的 /models 回傳非 JSON 內容") from exc
    data = payload.get("data") if isinstance(payload, dict) else None
    ids: list[str] = []
    if isinstance(data, list):
        for item in data:
            if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip():
                ids.append(item["id"].strip())
    elif isinstance(payload, dict) and isinstance(payload.get("models"), list):
        for item in payload["models"]:
            if isinstance(item, dict) and isinstance(item.get("name"), str) and item["name"].strip():
                ids.append(item["name"].strip())
    return ids[:300]


def _pick_model(ids: list[str], preferred: str = "") -> str:
    if preferred:
        return preferred
    if not ids:
        return ""
    skip = ("embed", "whisper", "draft", "mtp", "rerank", "moderation")
    usable = [m for m in ids if not any(word in m.lower() for word in skip)]
    if any(m.lower().endswith(".gguf") for m in usable):
        # 同名模型同時有 GGUF 路徑與短名稱時，優先短名稱
        short = [m for m in usable if not m.lower().endswith(".gguf")]
        if short:
            usable = short
    free = [m for m in usable if "free" in m.lower()]
    if free:
        return free[0]
    return (usable or ids)[0]


async def _probe_candidate(candidate: dict) -> dict | None:
    """探測 /models：活著就回傳補齊模型名稱的候選，否則 None。"""
    timeout = PROBE_TIMEOUT if _loopback_origin(candidate.get("base_url", "")) else PROBE_TIMEOUT_REMOTE
    try:
        ids = await _fetch_models(candidate["base_url"], candidate.get("api_key", ""), timeout=timeout)
    except AgentError:
        return None
    out = dict(candidate)
    out["model"] = _pick_model(ids, candidate.get("model", ""))
    out["models"] = ids
    if not out["model"]:
        # 有些免費閘道器 /models 會失敗或空清單，但固定模型仍可直接呼叫
        if candidate.get("model"):
            out["model"] = candidate["model"]
        else:
            return None
    return out


_DISCOVERY_CACHE: dict[str, dict] = {}
# 自動模式下，剛逾時／限流的端點先冷卻一陣子，避免每次提問都卡在同一台
_FAILED_UNTIL: dict[str, float] = {}
AUTO_LOCAL_TIMEOUT = 25.0
AUTO_REMOTE_TIMEOUT = 35.0
AUTO_MAX_ATTEMPTS = 4
FAILURE_COOLDOWN = 90.0
RATE_LIMIT_COOLDOWN = 300.0


def _candidate_key(candidate: dict) -> str:
    return f"{candidate.get('base_url')}|{candidate.get('model')}"


def _is_local_candidate(candidate: dict) -> bool:
    return candidate.get("provider") in ("qoder-local", "lmstudio", "ollama") or bool(
        _loopback_origin(candidate.get("base_url", ""))
    )


def _auto_attempts(candidates: list[dict]) -> list[dict]:
    now = time.time()
    ready = [c for c in candidates if _FAILED_UNTIL.get(_candidate_key(c), 0.0) <= now]
    return ready[:AUTO_MAX_ATTEMPTS]


def _mark_failure(candidate: dict, error: AgentError | None = None):
    cooldown = RATE_LIMIT_COOLDOWN if error and error.status in (401, 403, 429) else FAILURE_COOLDOWN
    _FAILED_UNTIL[_candidate_key(candidate)] = time.time() + cooldown


def _mark_success(candidate: dict):
    _FAILED_UNTIL.pop(_candidate_key(candidate), None)


async def _discover_free(scope: str = "auto", force: bool = False) -> list[dict]:
    scope = _normalize_free_scope(scope)
    now = time.time()
    cached = _DISCOVERY_CACHE.get(scope) or {"at": 0.0, "items": []}
    ttl = DISCOVERY_TTL if cached["items"] else 4.0
    if not force and now - cached["at"] < ttl:
        return [dict(c) for c in cached["items"]]
    pool = _free_candidate_pool(scope)
    results = await asyncio.gather(*[_probe_candidate(c) for c in pool])
    alive = [r for r in results if r]
    _DISCOVERY_CACHE[scope] = {"at": time.time(), "items": alive}
    return [dict(c) for c in alive]


def _env_overrides() -> dict:
    provider = os.environ.get("GUP_AGENT_PROVIDER", "").strip()
    base_url = _normalize_base_url(os.environ.get("GUP_AGENT_BASE_URL", ""))
    model = os.environ.get("GUP_AGENT_MODEL", "").strip()
    api_key = os.environ.get("GUP_AGENT_API_KEY", "").strip()
    active = bool(base_url or provider)
    return {
        "active": active,
        "provider": provider,
        "base_url": base_url,
        "model": model,
        "has_api_key": bool(api_key),
        "api_key": api_key,
    }


def _raw_store() -> dict:
    raw = db.get_setting(SETTINGS_KEY) or {}
    if not isinstance(raw, dict):
        raw = {}
    provider = str(raw.get("provider") or "auto")
    if provider not in PRESET_BY_ID:
        provider = "custom"
    profiles_raw = raw.get("profiles") if isinstance(raw.get("profiles"), dict) else {}
    profiles: dict[str, dict[str, str]] = {}
    for pid, value in profiles_raw.items():
        if pid not in PRESET_BY_ID or not isinstance(value, dict):
            continue
        profiles[pid] = {
            "base_url": str(value.get("base_url") or ""),
            "model": str(value.get("model") or ""),
            "api_key": str(value.get("api_key") or ""),
        }
    if not profiles and (raw.get("base_url") or raw.get("model") or raw.get("api_key")):
        # 相容單一供應商時期的舊格式
        if provider not in ("auto", "free", "local"):
            profiles[provider] = {
                "base_url": str(raw.get("base_url") or ""),
                "model": str(raw.get("model") or ""),
                "api_key": str(raw.get("api_key") or ""),
            }
    return {"provider": provider, "profiles": profiles, "updated_at": int(raw.get("_updated_at") or 0)}


def _profile_for(raw: dict, provider: str) -> dict[str, str]:
    profile = raw.get("profiles", {}).get(provider) or {}
    return {
        "base_url": str(profile.get("base_url") or ""),
        "model": str(profile.get("model") or ""),
        "api_key": str(profile.get("api_key") or ""),
    }


def _stored_config() -> dict:
    raw = _raw_store()
    provider = raw["provider"]
    profile = _profile_for(raw, provider)
    return {
        "provider": provider,
        "base_url": profile["base_url"],
        "model": profile["model"],
        "api_key": profile["api_key"],
        "updated_at": raw["updated_at"],
    }


def _explicit_parts(cfg: dict) -> tuple[dict, str, str, str, str | None]:
    """回傳 (preset, provider, base_url, model, api_key, key_source)。"""
    provider = cfg.get("provider") or "auto"
    preset = PRESET_BY_ID.get(provider) or PRESET_BY_ID["custom"]
    base_url = _normalize_base_url(cfg.get("base_url") or "") or preset.get("base_url", "")
    model = (cfg.get("model") or "").strip() or preset.get("model", "")
    api_key = cfg.get("api_key") or ""
    key_source = "已儲存" if api_key else None
    if not api_key:
        for env_name in (preset.get("env_key"), "GUP_AGENT_API_KEY"):
            if env_name and os.environ.get(env_name, "").strip():
                api_key = os.environ[env_name].strip()
                key_source = f"環境變數 {env_name}"
                break
    return preset, provider, base_url, model, api_key, key_source


def _mask_key(key: str) -> str | None:
    if not key:
        return None
    if len(key) <= 6:
        return "•" * len(key)
    return f"{key[:3]}••••{key[-2:]}"


def _effective_config(overrides: dict | None = None) -> dict:
    """合併指定供應商的儲存設定、請求覆寫與環境變數；只在後端使用，不外洩金鑰。"""
    raw = _raw_store()
    provider = raw["provider"]
    if overrides and overrides.get("provider"):
        candidate_provider = str(overrides["provider"]).strip()
        if candidate_provider in PRESET_BY_ID:
            provider = candidate_provider
    profile = _profile_for(raw, provider)
    if overrides:
        for field in ("base_url", "model"):
            if field in overrides and overrides[field] is not None:
                profile[field] = str(overrides[field]).strip()
        incoming = str(overrides.get("api_key") or "").strip()
        if incoming and "•" not in incoming:
            profile["api_key"] = incoming
        if overrides.get("clear_api_key"):
            profile["api_key"] = ""
    env = _env_overrides()
    if env["active"]:
        if env["provider"]:
            provider = env["provider"] if env["provider"] in PRESET_BY_ID else "custom"
            env_profile = _profile_for(raw, provider)
            if not env_profile["base_url"] and not env["base_url"] and provider == "custom":
                env_profile = profile
            profile = env_profile
        elif env["base_url"]:
            provider = "custom"
        if env["base_url"]:
            profile["base_url"] = env["base_url"]
        if env["model"]:
            profile["model"] = env["model"]
        if env["api_key"]:
            profile["api_key"] = env["api_key"]
    if provider not in PRESET_BY_ID:
        provider = "custom"
    return {
        "provider": provider,
        "base_url": profile["base_url"],
        "model": profile["model"],
        "api_key": profile["api_key"],
    }


async def _explicit_candidates(cfg: dict) -> list[dict]:
    _preset, provider, base_url, model, api_key, _source = _explicit_parts(cfg)
    if not base_url:
        raise AgentError("invalid_argument", "請先設定 API Base URL（或到模型設定選擇供應商）")
    if not model:
        try:
            ids = await _fetch_models(base_url, api_key, timeout=6.0)
        except AgentError as exc:
            raise AgentError(
                "model_not_found",
                f"尚未指定模型，且無法自動取得模型清單：{exc.message}",
            ) from exc
        model = _pick_model(ids)
        if not model:
            raise AgentError("model_not_found", "尚未指定模型，且服務的 /models 沒有可用模型，請手動填寫模型名稱")
    return [
        {
            "provider": provider,
            "label": PRESET_BY_ID.get(provider, PRESET_BY_ID["custom"])["label"],
            "base_url": base_url,
            "model": model,
            "api_key": api_key,
        }
    ]


async def describe_config() -> dict:
    stored = _stored_config()
    effective = _effective_config()
    env = _env_overrides()
    resolved: dict
    alive: list[dict] = []
    if effective["provider"] in ("auto", "free", "local"):
        scope = _normalize_free_scope(effective["provider"])
        alive = await _discover_free(scope=scope)
        if alive:
            first = alive[0]
            first_is_local = _is_local_candidate(first)
            resolved = {
                "mode": "llm",
                "provider": first["provider"],
                "label": first["label"],
                "base_url": first["base_url"],
                "model": first["model"],
                "note": (
                    "已偵測到免費模型端點，會自動使用；若呼叫失敗會依序試下一個候選，全部失敗才退回內建知識模式。"
                    if not first_is_local
                    else "已偵測到本機免費節點，會自動使用；若呼叫失敗會依序試下一個候選，全部失敗才退回內建知識模式。"
                ),
            }
        else:
            resolved = {
                "mode": "builtin",
                "label": "內建知識模式",
                "provider": "",
                "base_url": "",
                "model": "",
                "note": "目前沒有可用的免費模型端點（已嘗試 Kilo Auto Free、LLM7.io、OVHcloud 匿名端點；本機 Qoder／OmniRoute／g4f／LM Studio／Ollama 也未啟動）；仍可用內建知識回答，或到「模型設定」填入自己的 API Key。",
            }
    else:
        preset, provider, base_url, model, api_key, key_source = _explicit_parts(effective)
        usable = bool(base_url and (model or preset.get("local") or preset.get("auto_model")))
        if usable and not model:
            try:
                ids = await _fetch_models(base_url, api_key, timeout=3.0)
                model = _pick_model(ids)
            except AgentError:
                model = ""
        ready = usable and bool(model) and (not preset.get("needs_key") or bool(api_key))
        resolved = {
            "mode": "llm" if ready else "builtin",
            "provider": provider,
            "label": (preset.get("label") or provider) + (f"（{model}）" if model else ""),
            "base_url": base_url,
            "model": model,
            "note": (
                f"金鑰來源：{key_source}"
                if key_source
                else ("此供應商需要 API Key，尚未設定時會使用內建知識模式。" if preset.get("needs_key") and not api_key else "設定完成後即可用自然語言追問。")
            ),
        }
        if env["active"]:
            resolved["note"] = "目前由環境變數 GUP_AGENT_* 覆寫設定。" + resolved["note"]
    detected = [
        {"label": p["label"], "base_url": p["base_url"], "model": p["model"], "free": p["is_free"]}
        for p in _qoder_local_providers()
    ]
    detected_free = [
        {
            "label": c["label"],
            "provider": c["provider"],
            "base_url": c["base_url"],
            "model": c["model"],
            "local": _is_local_candidate(c),
        }
        for c in alive
    ]
    raw = _raw_store()
    keys_saved = sorted(pid for pid, prof in raw["profiles"].items() if prof.get("api_key"))
    return {
        "runtime": "server",
        "provider": stored["provider"],
        "base_url": stored["base_url"],
        "model": stored["model"],
        "has_api_key": bool(stored["api_key"]),
        "api_key_hint": _mask_key(stored["api_key"]),
        "keys_saved": keys_saved,
        "updated_at": stored["updated_at"],
        "presets": PRESETS,
        "resolved": resolved,
        "env": {
            "active": env["active"],
            "provider": env["provider"],
            "base_url": env["base_url"],
            "model": env["model"],
            "has_api_key": env["has_api_key"],
        },
        "detected_local": detected,
        "detected_free": detected_free,
        "disclaimer": DISCLAIMER,
    }


async def save_config(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise AgentError("invalid_argument", "設定必須是 JSON 物件")
    provider = str(payload.get("provider") or "").strip()
    if not provider:
        raise AgentError("invalid_argument", "缺少 provider")
    if provider not in PRESET_BY_ID:
        raise AgentError("invalid_argument", f"未知供應商 {provider}；可用：{', '.join(PRESET_BY_ID)}")
    preset = PRESET_BY_ID[provider]
    raw = _raw_store()
    profiles = {pid: dict(prof) for pid, prof in raw["profiles"].items()}
    if provider not in ("auto", "free", "local"):
        existing = profiles.get(provider) or {}
        api_key = str(existing.get("api_key") or "")
        incoming_key = str(payload.get("api_key") or "").strip()
        if incoming_key and "•" not in incoming_key:
            if len(incoming_key) > 4096:
                raise AgentError("invalid_argument", "API Key 長度過長")
            api_key = incoming_key
        if payload.get("clear_api_key"):
            api_key = ""
        base_url = _validate_base_url(str(payload.get("base_url") or "").strip()) or preset.get("base_url", "")
        model = str(payload.get("model") or "").strip() or preset.get("model", "")
        if not base_url:
            raise AgentError("invalid_argument", "請填寫 API Base URL")
        if not model and not (preset.get("local") or preset.get("auto_model")):
            raise AgentError("invalid_argument", "請填寫模型名稱")
        if len(model) > 200:
            raise AgentError("invalid_argument", "模型名稱過長")
        profiles[provider] = {"base_url": base_url, "model": model, "api_key": api_key}
    db.set_setting(
        SETTINGS_KEY,
        {"provider": provider, "profiles": profiles},
    )
    return await describe_config()


# ---------------------------------------------------------------------------
# OpenAI 相容 Chat Completions
# ---------------------------------------------------------------------------

def _redact(text: str, secret: str = "") -> str:
    out = text or ""
    if secret and len(secret) >= 4:
        out = out.replace(secret, "***")
    out = re.sub(r"(?i)(authorization|api[_-]?key|token)\s*[:=]\s*[^\s\"']+", r"\1: ***", out)
    return out


def _error_snippet(text: str, secret: str = "") -> str:
    raw = (text or "").strip()
    message = ""
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict):
                message = str(err.get("message") or err.get("type") or "")
            elif isinstance(err, str):
                message = err
            if not message:
                message = str(parsed.get("message") or parsed.get("detail") or "")
    except (ValueError, TypeError):
        message = raw
    message = re.sub(r"\s+", " ", _redact(message, secret)).strip()
    return message[:240]


def _status_error(status: int, text: str, secret: str = "") -> AgentError:
    snippet = _error_snippet(text, secret)
    suffix = f"（{snippet}）" if snippet else ""
    if status in (401, 403):
        return AgentError(
            "provider_auth",
            f"模型服務拒絕驗證（HTTP {status}）：請檢查 API Key（匿名免費端點可能已限流或要求登入）。{suffix}",
            status=status,
        )
    if status == 429:
        return AgentError("provider_rate_limit", f"模型服務限流（HTTP 429）：請稍後再試或改用其他節點。{suffix}", status=status)
    if status == 404:
        return AgentError("provider_error", f"模型服務回 404：請確認 API Base URL 與模型名稱是否正確。{suffix}", status=status)
    return AgentError("provider_error", f"模型服務回應錯誤（HTTP {status}）。{suffix}", status=status)


def _content_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "".join(parts)
    return ""


async def _chat_completion(
    candidate: dict,
    messages: list[dict],
    *,
    tools: list[dict] | None = None,
    timeout: float = 90.0,
    max_tokens: int | None = None,
) -> dict:
    base = _normalize_base_url(candidate["base_url"])
    if not base:
        raise AgentError("invalid_argument", "模型服務缺少 Base URL")
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }
    key = candidate.get("api_key") or ""
    if key:
        headers["Authorization"] = f"Bearer {key}"
    if candidate.get("provider") == "openrouter":
        headers["HTTP-Referer"] = os.environ.get("GUP_PUBLIC_URL") or "https://github.com/e78-png/gupiao-huobi"
        headers["X-Title"] = "gupiao-huobi-agent"
    body: dict = {
        "model": candidate["model"],
        "messages": messages,
        "temperature": 0.2,
        "stream": False,
    }
    if max_tokens:
        body["max_tokens"] = max_tokens
    if tools:
        body["tools"] = tools
        body["tool_choice"] = "auto"
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=min(timeout, 4.0)),
            verify=make_ssl_context(),
            follow_redirects=False,
        ) as client:
            resp = await client.post(f"{base}/chat/completions", headers=headers, json=body)
    except httpx.TimeoutException as exc:
        raise AgentError(
            "provider_timeout",
            f"模型服務逾時未回應（{base}，{int(timeout)} 秒）；免費節點可能正在排隊，稍後再試或改用其他節點。",
        ) from exc
    except httpx.HTTPError as exc:
        raise AgentError(
            "provider_unreachable",
            f"無法連線到模型服務（{base}）：{type(exc).__name__}。公開免費端點需可連網；本機節點需先在 Qoder／OmniRoute 等服務啟動。",
        ) from exc
    if resp.status_code != 200:
        raise _status_error(resp.status_code, resp.text, key)
    try:
        data = resp.json()
    except ValueError as exc:
        raise AgentError("provider_error", "模型服務回傳非 JSON 內容（請確認 Base URL 是 OpenAI 相容端點）") from exc
    choices = data.get("choices") if isinstance(data, dict) else None
    if not isinstance(choices, list) or not choices:
        snippet = _error_snippet(resp.text, key)
        raise AgentError("provider_error", f"模型服務沒有回傳 choices。{f'（{snippet}）' if snippet else ''}")
    message = choices[0].get("message") if isinstance(choices[0], dict) else None
    if not isinstance(message, dict):
        raise AgentError("provider_error", "模型服務回傳格式不完整（缺少 message）")
    return message


async def _try_chat_once(candidate: dict, prompt: str, timeout: float = 50.0) -> dict:
    started = time.time()
    msg = await _chat_completion(
        candidate,
        [
            {"role": "system", "content": "你是股鰾專案諮詢助理的連線測試。請只回覆：連線成功"},
            {"role": "user", "content": prompt},
        ],
        timeout=timeout,
        max_tokens=200,
    )
    text = _content_text(msg.get("content")).strip() or "（模型回覆空白）"
    return {
        "provider": candidate.get("provider"),
        "label": candidate.get("label"),
        "base_url": candidate.get("base_url"),
        "model": candidate.get("model"),
        "preview": text[:120],
        "latency_ms": int((time.time() - started) * 1000),
    }


async def test_config(payload: dict) -> dict:
    cfg = _effective_config(payload if isinstance(payload, dict) else None)
    provider = cfg.get("provider")
    note = ""
    if provider in ("auto", "free", "local"):
        candidates = await _discover_free(scope=provider, force=True)
        if not candidates:
            return {
                "ok": False,
                "engine": "builtin",
                "error": "目前沒有偵測到可用的免費模型端點；仍可使用內建知識模式，或設定自己的 API Key。",
                "kind": "provider_unreachable",
            }
    else:
        try:
            candidates = await _explicit_candidates(cfg)
        except AgentError as exc:
            return {"ok": False, "kind": exc.kind, "error": exc.message}
    errors: list[str] = []
    last_kind = "provider_error"
    auto = provider in ("auto", "free", "local")
    attempts = candidates[:AUTO_MAX_ATTEMPTS] if auto else candidates[:1]
    for candidate in attempts:
        try:
            timeout = (AUTO_LOCAL_TIMEOUT if _is_local_candidate(candidate) else AUTO_REMOTE_TIMEOUT) if auto else 50.0
            result = await _try_chat_once(candidate, "請回覆連線成功。", timeout=timeout)
            _mark_success(candidate)
            result.update({"ok": True, "notice": note or None})
            return result
        except AgentError as exc:
            last_kind = exc.kind
            _mark_failure(candidate, exc)
            errors.append(f"{candidate.get('label')}: {exc.message}")
    return {
        "ok": False,
        "kind": last_kind,
        "error": "；".join(errors)[:500] if errors else "模型服務連線失敗",
    }


async def list_models(payload: dict) -> dict:
    cfg = _effective_config(payload if isinstance(payload, dict) else None)
    provider = cfg.get("provider")
    if provider in ("auto", "free", "local"):
        candidates = await _discover_free(scope=provider, force=False)
        models: list[str] = []
        items: list[dict] = []
        for c in candidates:
            for m in c.get("models") or [c["model"]]:
                if m not in models:
                    models.append(m)
            items.append({"label": c["label"], "base_url": c["base_url"], "model": c["model"], "source": c["provider"]})
        return {
            "models": models,
            "current": candidates[0]["model"] if candidates else None,
            "candidates": items,
            "notice": "免費模型端點自動探測結果；未偵測到端點時可改用內建知識模式。" if candidates else "未偵測到可用的免費模型端點。",
        }
    _preset, _provider, base_url, model, api_key, _source = _explicit_parts(cfg)
    if not base_url:
        raise AgentError("invalid_argument", "請先填寫 API Base URL")
    ids = await _fetch_models(base_url, api_key, timeout=10.0)
    return {
        "models": ids,
        "current": model or None,
        "notice": None if ids else "服務沒有回傳可用模型，請手動填寫模型名稱。",
    }


# ---------------------------------------------------------------------------
# 知識庫（策略 + FAQ）與檢索
# ---------------------------------------------------------------------------

class KBEntry(TypedDict):
    id: str
    title: str
    kind: str
    tab: str
    text: str
    keywords: list[str]


FAQ: list[dict] = [
    {
        "id": "faq_realtime",
        "title": "資料即時性與延遲",
        "tab": "總覽",
        "text": (
            "各市場的資料來源與時效不同：\n"
            "・台股（上市・上櫃・ETF）：mis.twse.com.tw 官方盤中報價（ex_ch 支援 tse-／otc-），約 3–5 秒延遲，由後端排程輪詢；上市日線用 TWSE STOCK_DAY、上櫃日線用 yfinance .TWO；盤後資料源只提供當日快照。\n"
            "・加密貨幣：Binance WebSocket 逐筆即時。\n"
            "・美股：yfinance 的每日收盤資料，非即時（盤中不會跳動），每筆報價附 as_of 並標示延遲。\n"
            "・黃金：PAXGUSDT、XAUTUSDT 為 Binance 24 小時現貨代理報價；GCF／MGC 為 COMEX 期貨、GLD／IAU／SGOL／GLDM 為黃金 ETF 每日收盤資料，有自身延遲。\n"
            "・靜態 GitHub Pages 模式每 15 分鐘抓一次公開來源，不是逐筆即時。\n"
            "實際更新頻率、來源與市場可用狀態以介面頁首、GET /api/meta 與 GET /api/health 為準。"
        ),
        "keywords": ["即時", "實時", "延遲", "多久", "更新", "頻率", "美股", "台股", "盤中", "收盤", "yfinance", "3秒", "5秒", "websocket", "逐筆"],
    },
    {
        "id": "faq_static",
        "title": "靜態模式與常駐後端差異",
        "tab": "總覽",
        "text": (
            "本專案有兩種執行方式：\n"
            "・常駐本機版：Python FastAPI 後端 + 排程抓資料 + SQLite，預設 http://127.0.0.1:8000（可用 GUP_HOST／GUP_PORT 或 PORT 覆寫）；AI 諮詢可用工具查詢完整資料，預設免費雲端 API 優先、本機免費節點次之。\n"
            "・靜態版（STATIC_MODE，GitHub Pages）：由 GitHub Actions 每 15 分鐘抓一次公開來源寫成靜態 JSON；沒有後端，但右下角 AI 諮詢仍可在瀏覽器直接呼叫免金鑰免費雲端端點（Kilo Auto Free、LLM7.io、OVHcloud）或自填 API Key，行情以頁面快照為準。\n"
            "下載專案後執行一鍵啟動腳本即可使用完整本機版。"
        ),
        "keywords": ["靜態", "github pages", "static", "部署", "docker", "後端", "常駐", "離線", "一鍵", "啟動"],
    },
    {
        "id": "faq_backtest",
        "title": "回測績效怎麼解讀",
        "tab": "策略",
        "text": (
            "回測是用歷史 K 線依策略規則模擬進出場的結果，重點指標：\n"
            "・總報酬／CAGR：整段期間的累積與年化報酬。\n"
            "・最大回撤（max_drawdown）：權益曲線從高點滑落的最大幅度，代表最痛的持有經驗。\n"
            "・Sharpe／Sortino：每承擔一單位風險換到多少報酬；Sortino 只把下跌波動算風險。\n"
            "・交易次數、勝率、平均每筆報酬：看策略是靠少數大賺還是高勝率。\n"
            "限制：目前回測未計手續費、交易稅、滑價、股利與資金成本；不同期間、參數與標的結果差很多。過去績效不代表未來。"
        ),
        "keywords": ["回測", "backtest", "績效", "報酬", "年化", "cagr", "夏普", "sharpe", "sortino", "回撤", "drawdown", "勝率", "交易次數", "手續費", "滑價"],
    },
    {
        "id": "faq_signal",
        "title": "策略訊號如何計算與顯示",
        "tab": "策略",
        "text": (
            "訊號不是寫死的：後端讀取實際 K 線，依 strategies.py 的規則即時計算，每筆訊號附 reason（為什麼持有或空手）、事件標記（進出場點）與資料時間 data_to。\n"
            "圖上的標記、進出場價位、教學頁的每一步數值都出自同一套計算；持倉中會顯示進場價、停損／停利（若策略有）與未實現報酬。\n"
            "本專案只提供判讀，不做自動下單。"
        ),
        "keywords": ["訊號", "signal", "進場", "出場", "持倉", "空手", "標記", "停損", "停利", "怎麼算", "reason"],
    },
    {
        "id": "faq_portfolio",
        "title": "資產配置與再平衡",
        "tab": "策略",
        "text": (
            "「資產配置與再平衡」是組合層級策略，不是單一標的的技術訊號。做法是先設定台股、美股、黃金、加密貨幣等市場的目標權重，用 180 日視窗計算目前權重；偏離目標超過門檻時提示再平衡方向。\n"
            "目的在維持風險比例，不是預測漲跌；單一市場大漲時再平衡會賣出一部分、大跌時會補回。未計匯率與交易成本。"
        ),
        "keywords": ["資產配置", "配置", "再平衡", "rebalance", "權重", "組合", "偏離", "門檻", "目標比例"],
    },
    {
        "id": "faq_fundamentals",
        "title": "基本面資料來源與欄位",
        "tab": "策略",
        "text": (
            "基本面快照：台股上市用 TWSE OpenAPI BWIBBU_ALL、上櫃用 TPEx OpenAPI、美股用 yfinance；欄位含本益比 pe、股息殖利率 dividend_yield、股價淨值比 pb、資料日期 as_of，並與同市場自選清單中位數比較。\n"
            "台股另從 TWSE／TPEx OpenAPI 抓月營收（t187ap05_L／mopsfin_t187ap05_O：當月營收、月增、年增、累計年增）與季報（t187ap06_L_*／t187ap07_L_* 等：營收、毛利率、營益率、淨利率、EPS、年化 ROE、負債比、每股淨值）；金融／證券業欄位不同，缺值保留 null 不補預設值。\n"
            "資料由排程更新，日期以來源標示為準；低本益比或高殖利率可能是基本面惡化（價值陷阱），不能單獨當買賣依據。"
        ),
        "keywords": ["基本面", "本益比", "pe", "殖利率", "股息", "股利", "淨值比", "pb", "valuation", "價值", "中位數", "twse", "財報", "月營收", "營收", "毛利率", "營益率", "淨利率", "每股盈餘", "eps", "roe", "負債比", "每股淨值"],
    },
    {
        "id": "faq_news_events",
        "title": "新聞、全球事件與社群情緒來源",
        "tab": "事件",
        "text": (
            "台股新聞：鉅亨、MoneyDJ、中央社財經、Yahoo 股市等 RSS；美股新聞：RSS 來源。\n"
            "全球事件：GDELT DOC 2.0 API（免 key，限每 5 秒 1 次），可用主題 economy／geopolitics／politics／tech／markets／crypto／taiwan 檢視國家分布、時間軸與關鍵詞；座標用國家中心點。\n"
            "美股社群情緒：Stocktwits API v2（免 key），只顯示貼文摘要與原站連結，不做 X（Twitter）。\n"
            "新聞與事件為輔助資訊，標題可能與實際行情無直接因果。"
        ),
        "keywords": ["新聞", "news", "事件", "event", "gdelt", "地緣", "政治", "情緒", "sentiment", "stocktwits", "reddit", "rss", "頭條"],
    },
    {
        "id": "faq_strategy_list",
        "title": "專案內建策略有哪些",
        "tab": "策略",
        "text": (
            "本專案有 10 個策略：均線交叉（sma_cross）、唐奇安通道突破（donchian_breakout）、布林均值回歸（bollinger_reversion）、RSI 超賣回歸（rsi_reversion）、12-1 動能（momentum_12_1）、波動率目標（volatility_target）、定期定額（dca）、網格交易（grid_trading）、資產配置與再平衡（rebalance_allocation，組合層級）、價值與股息（value_dividend，基本面）。\n"
            "每個策略都有白話說明、進出場規則、優缺點、難度、風險等級、常見誤用與公開文獻出處，可在「策略」「教學」分頁查看。"
        ),
        "keywords": ["策略", "有哪些", "清單", "列表", "strategy", "差別", "推薦", "哪個", "入門", "種類"],
    },
    {
        "id": "faq_risk",
        "title": "風險提示與使用範圍",
        "tab": "總覽",
        "text": (
            "本專案定位是輔助判讀工具，不是投資建議，也不做自動下單。所有訊號、回測與基本面比較都可能出錯或過時；資料來源（TWSE、yfinance、Binance、GDELT、Stocktwits 等）各有延遲、限流與授權限制。任何決策與風險由使用者自行承擔。\n"
            "介面固定顯示：「" + DISCLAIMER + "」。"
        ),
        "keywords": ["風險", "免責", "投資建議", "下單", "自動交易", "安全", "可靠", "準嗎", "保證", "獲利", "虧損"],
    },
    {
        "id": "faq_grid_dca",
        "title": "網格交易與定期定額的差別",
        "tab": "策略",
        "text": (
            "定期定額（dca）：每隔固定 N 根 K 線投入固定金額，重點是攤平進場時點，進場價採用加權平均成本，適合長線定期投入。\n"
            "網格交易（grid_trading）：在參考價上下鋪等距價格格，跌一格買、漲一格賣，重點是震盪區間內的價差，單邊下跌會一路加倉。\n"
            "兩者都不是保本策略；定期定額怕長期單邊下跌，網格怕趨勢單邊行情與交易成本侵蝕。"
        ),
        "keywords": ["網格", "grid", "定期定額", "dca", "分批", "攤平", "加碼", "成本", "差別", "定額"],
    },
    {
        "id": "faq_screener",
        "title": "機會雷達（多因子篩選）怎麼看",
        "tab": "策略",
        "text": (
            "機會雷達是跨市場（台股、美股、加密貨幣、黃金）的規則式多因子排名，分數 0–100。\n"
            "因子權重：趨勢 30%、動能 30%、量能 15%、風險 15%、基本面 10%；加密與黃金沒有基本面資料，該因子不計入並把其餘權重重新歸一化。\n"
            "每檔會標出燈號（例如強勢趨勢、偏多整理、區間整理、偏弱、超賣觀察、強勢高波動）、亮點與風險提醒，可點擊直接跳到該標的報價與策略頁。\n"
            "限制：評分只用本機既有的日線與基本面快照，是研究排序而非預測；不構成投資建議，也不做自動下單。\n"
            "靜態 GitHub Pages 快照版同樣有機會雷達，但快照不含基本面與黃金標的。"
        ),
        "keywords": ["機會雷達", "多因子", "選股", "篩選", "強勢股", "評分", "排名", "screener"],
    },
    {
        "id": "faq_tools",
        "title": "CLI、MCP 與 API 的使用方式",
        "tab": "總覽",
        "text": (
            "除了網頁介面，本專案還提供：\n"
            "・CLI：scripts/cli.bat（或 python -m app.cli）可查詢行情、K 線、新聞、事件、策略訊號與回測；search 可用 --market 指定 twse／us／crypto／gold／all 搜尋對應市場完整目錄。\n"
            "・MCP server：backend/app/mcp_server.py 提供 24 個唯讀工具（含 search_symbols，支援 market 參數），可接支援 MCP 的 AI 客戶端。\n"
            "・HTTP API：GET /api/health、/api/overview、/api/quote?symbol=2330、/api/symbols/search?market=us&q=AAPL、/api/strategies、/api/signals、/api/backtest、/api/screener 等；AI 諮詢在 /api/agent/chat。\n"
            "所有工具都是唯讀，不會修改資料庫或下單。"
        ),
        "keywords": ["cli", "mcp", "api", "指令", "工具", "自動化", "串接", "端點", "endpoint", "agent", "諮詢"],
    },
    {
        "id": "faq_setup",
        "title": "下載後怎麼啟動與設定",
        "tab": "總覽",
        "text": (
            "需求：Python 3.11+（專案以 3.14 開發）與 Node.js（只有重新建置前端才需要）。\n"
            "Windows 發布包雙擊「啟動股鰾.bat」（原始碼模式用 scripts\\start-all.bat）、macOS／Linux 用 sh scripts/start-all.sh 一鍵啟動；後端預設 http://127.0.0.1:8000（可用 GUP_HOST／GUP_PORT 覆寫）。Docker 部署與靜態 GitHub Pages 模式見 README。\n"
            "第一次開機台股日線回填需要約 2–3 分鐘，期間部分標的 K 線會陸續出現。AI 諮詢預設會自動使用免金鑰的免費雲端端點（Kilo Auto Free、LLM7.io、OVHcloud）；全部失敗才退回內建知識模式。也可在「模型設定」選免費本機節點、免費額度供應商或填自己的 API Key。"
        ),
        "keywords": ["安裝", "啟動", "下載", "執行", "怎麼用", "設定", "docker", "python", "node", "port", "8000", "回填"],
    },
    {
        "id": "faq_ai_free",
        "title": "免費 AI 端點與金鑰安全",
        "tab": "總覽",
        "text": (
            "按下載即用的免費 API 方向，自動模式順序為：Kilo Auto Free（免金鑰、支援工具呼叫）→ LLM7.io（免金鑰，額度依 IP 限流）→ OVHcloud AI Endpoints（匿名，約 2 RPM/IP/模型），之後才試本機 Qoder／OmniRoute／g4f／LM Studio／Ollama。\n"
            "免費端點可能限流、排隊或臨時調整模型；失敗會自動換下一個，最後退回內建知識。常駐版自填金鑰只存本機 SQLite 的 user_settings(key='agent')，依供應商分開保存、不回傳瀏覽器；靜態 Pages 版由瀏覽器直連，金鑰只存該瀏覽器的 localStorage。\n"
            "也可選 NVIDIA NIM、ModelScope、OpenCode Zen、SiliconFlow、Chutes、Mistral、Z AI 等免費額度供應商（需自備 Key）或自訂 OpenAI 相容端點。"
        ),
        "keywords": ["免費", "金鑰", "api key", "llm7", "kilo", "ovh", "ovhcloud", "限流", "cors", "模型", "供應商", "安全", "nvidia", "modelscope"],
    },
    {
        "id": "faq_data_sources",
        "title": "各市場資料來源與更新頻率",
        "tab": "總覽",
        "text": (
            "・台股：上市盤中報價取自 mis.twse.com.tw（約 3–5 秒延遲、後端每 3 秒輪詢）；日線與基本面前往 TWSE／TPEx OpenAPI；目錄來自 TWSE／TPEx OpenAPI（約 2,380 檔）。\n"
            "・美股：報價、日線與基本面由 yfinance 取得，每日收盤為準、非即時；自選清單每 10 分鐘更新，完整目錄來自 SEC company_tickers.json（約 10,300 檔，每日檢查更新），搜尋選取其他標的時即時補抓日線。\n"
            "・加密貨幣：Binance WebSocket 逐筆即時，REST 每 10 秒更新；完整目錄為 Binance exchangeInfo 全部 USDT 現貨交易對（約 540 檔，每日檢查更新）；黃金 PAXGUSDT／XAUTUSDT 為 24 小時加密市場代理報價，GCF／MGC 為 COMEX 期貨、GLD／IAU／SGOL／GLDM 為黃金 ETF 收盤資料。\n"
            "・新聞：台股與美股 RSS（鉅亨、MoneyDJ、中央社財經、Yahoo 等）；全球事件：GDELT DOC 2.0（免 key，每 5 秒限 1 次）；美股情緒：Stocktwits API v2（並行抓取全部美股自選標的，選填 Reddit OAuth 補充）。\n"
            "・大盤指數：台股加權即時、美股指數收盤，每 2 分鐘更新；各資料延遲、限流與可用狀態以 /api/health、/api/meta 與畫面標示為準。"
        ),
        "keywords": ["資料來源", "來源", "更新頻率", "排程", "twse", "tpex", "mis", "yfinance", "binance", "paxg", "xaut", "gcf", "gld", "gdelt", "stocktwits", "rss", "抓資料"],
    },
    {
        "id": "faq_analysis",
        "title": "技術面綜合分析怎麼看",
        "tab": "分析",
        "text": (
            "「技術面綜合分析」由實際 K 線計算五個面向，每個結論都附依據、失效條件與資料期間：\n"
            "・趨勢：MA5／MA20／MA60 排列與斜率，判斷偏多、偏空或區間。\n"
            "・動能：RSI(14)、MACD(12,26,9) 與近 20 根報酬。\n"
            "・波動：ATR(14) 與 20 日年化已實現波動，對照近 60 日中位數。\n"
            "・支撐壓力：近 120 根 K 線的分形高低點。\n"
            "・量價關係：最新成交量相對 20 日均量與近 5 根價格變化。\n"
            "結論是規則化輔助判讀，不是預測；各面向可能互相矛盾，需一起看失效條件。"
        ),
        "keywords": ["技術分析", "技術面", "綜合分析", "支撐", "壓力", "atr", "macd", "rsi", "均線", "量價", "分析", "趨勢", "動能", "波動"],
    },
    {
        "id": "faq_overview",
        "title": "市場總覽與風向球",
        "tab": "總覽",
        "text": (
            "「總覽」整合台股、美股、加密貨幣與黃金的市場狀態：每個市場顯示上漲／下跌／平盤家數、平均漲跌幅、市場風向球（基準指數或代表標的）與領漲／領跌清單。\n"
            "台股為盤中即時（約 3–5 秒延遲）；美股、黃金期貨與 ETF 等可能延遲或為收盤資料，會標示 delayed。\n"
            "總覽是觀察市場廣度與資金方向的入口，不代表個股買賣建議；各市場詳細報價與訊號請到對應分頁查看。"
        ),
        "keywords": ["總覽", "市場總覽", "大盤", "風向球", "漲跌家數", "上漲家數", "下跌家數", "領漲", "領跌", "盤勢", "市場廣度", "overview"],
    },
    {
        "id": "faq_symbols",
        "title": "支援哪些標的與代號",
        "tab": "總覽",
        "text": (
            "本專案支援：\n"
            "・台股：完整目錄涵蓋上市／上櫃股票與 ETF（約 2,380 檔，可用代號或中文名稱搜尋，如 2330 台積電、6488 環球晶、0050 元大台灣50、00679B 元大美債20年）；backend/config/symbols.json 另有預設自選清單（100 檔台股／ETF）。\n"
            "・美股：完整目錄來自 SEC company_tickers.json（約 10,300 檔，如 AAPL、MSFT、NVDA、TSLA、XEL、SPY、QQQ），以及指數 TWII、SPX、IXIC、DJI、SOX、VIX；自選清單預設約 118 檔熱門個股與 ETF。\n"
            "・加密貨幣：完整目錄為 Binance exchangeInfo 全部 USDT 現貨交易對（約 540 檔，如 BTCUSDT、ETHUSDT、SOLUSDT、FETUSDT）；自選清單預設 70 檔。\n"
            "・黃金：PAXGUSDT、XAUTUSDT 現貨代理，GCF、MGC 期貨與 GLD、IAU、SGOL、GLDM 等 ETF。\n"
            "・在網頁搜尋框、CLI search 或 MCP search_symbols 輸入代號即可查詢完整目錄；目錄內未在自選清單的標的選取後會即時補抓報價與 K 線。輸入中文名稱（台積電、比特幣、黃金）也能辨識；自訂清單可改 symbols.json 後重啟後端。"
        ),
        "keywords": ["標的", "代號", "股票代碼", "支援", "哪些股票", "清單", "symbols", "2330", "台積電", "比特幣", "黃金", "指數", "paxg", "xaut", "gcf", "gld"],
    },
]

STRATEGY_ALIASES: dict[str, list[str]] = {
    "sma_cross": ["均線交叉", "均線", "移動平均", "sma", "sma_cross", "黃金交叉", "死亡交叉", "ma20", "ma60"],
    "donchian_breakout": ["唐奇安", "通道突破", "突破策略", "donchian", "donchian_breakout", "創新高", "突破上緣", "突破"],
    "bollinger_reversion": ["布林", "布林通道", "bollinger", "bollinger_reversion", "回歸中軌", "均值回歸"],
    "rsi_reversion": ["rsi", "rsi_reversion", "超賣", "超買", "相對強弱"],
    "momentum_12_1": ["動能", "momentum", "momentum_12_1", "12-1", "動能策略"],
    "volatility_target": ["波動率目標", "volatility_target", "volatility target", "目標波動", "波動率控制", "波動率"],
    "dca": ["定期定額", "dca", "平均成本", "分批投入"],
    "grid_trading": ["網格", "網格交易", "grid_trading", "grid"],
    "rebalance_allocation": ["再平衡", "資產配置", "rebalance_allocation", "rebalance", "配置策略"],
    "value_dividend": ["value_dividend", "價值股", "價值策略", "高股息", "價值與股息", "價值"],
}

EXTRA_SYMBOL_ALIASES: dict[str, list[str]] = {
    "2330": ["台積電", "台積", "tsmc"],
    "2317": ["鴻海", "foxconn"],
    "2454": ["聯發科", "mediatek"],
    "2308": ["台達電"],
    "2603": ["長榮"],
    "2609": ["陽明"],
    "BTCUSDT": ["比特幣", "bitcoin", "btc"],
    "ETHUSDT": ["以太幣", "以太坊", "ethereum", "eth"],
    "SOLUSDT": ["solana", "sol"],
    "PAXGUSDT": ["黃金", "金價", "黃金價格", "gold", "paxg"],
    "XAUTUSDT": ["xaut", "tether gold"],
    "GCF": ["gcf", "黃金期貨", "comex 黃金"],
    "GLD": ["gld", "黃金 etf"],
    "AAPL": ["蘋果", "apple"],
    "NVDA": ["輝達", "英偉達", "nvidia"],
    "TSLA": ["特斯拉", "tesla"],
    "MSFT": ["微軟", "microsoft"],
    "SPY": ["標普500", "s&p500", "s&p 500", "sp500"],
    "QQQ": ["納斯達克100", "nasdaq100"],
    "TWII": ["加權指數", "台股大盤", "大盤"],
    "VIX": ["恐慌指數", "vix"],
}

def _strategy_entries() -> list[KBEntry]:
    entries: list[KBEntry] = []
    for strategy in STRATEGIES:
        note = TEACHING.get(strategy.id, {})
        source = strategy.source or {}
        source_text = ""
        if isinstance(source, dict):
            parts = [source.get("author"), source.get("year"), source.get("title")]
            source_text = "，".join(str(p) for p in parts if p)
            if source.get("citation"):
                source_text = source["citation"]
        lines = [
            f"策略：{strategy.name_zh}（id={strategy.id}，類別={strategy.category}）",
            f"白話說明：{note.get('plain') or ''}",
            f"核心原理：{strategy.principle}",
            f"進場規則：{strategy.entry_rule}",
            f"出場規則：{strategy.exit_rule}",
            f"適用市場：{'、'.join(strategy.markets or [])}",
            f"優點：{'；'.join(note.get('pros') or [])}",
            f"缺點：{'；'.join(note.get('cons') or [])}",
            f"難度：{note.get('difficulty') or '—'}；風險等級：{note.get('risk_level') or '—'}",
            f"常見誤用：{note.get('common_mistake') or ''}",
            f"圖上怎麼看：{note.get('chart_hint') or ''}",
            f"風險提醒：{strategy.risks}",
        ]
        if strategy.not_applicable:
            lines.append(f"不適用：{strategy.not_applicable}")
        if source_text:
            lines.append(f"出處：{source_text}")
        if strategy.scope == "portfolio":
            lines.append("層級：組合層級策略，使用 180 日視窗計算跨市場權重與偏離門檻。")
        if strategy.id == "value_dividend":
            lines.append("資料：本益比、股息殖利率、股價淨值比由 TWSE／TPEx OpenAPI 與 yfinance 取得，與同市場中位數比較。")
        keywords = [strategy.id, strategy.name_zh, note.get("plain") or "", strategy.category]
        keywords.extend(STRATEGY_ALIASES.get(strategy.id, []))
        entries.append(
            {
                "id": strategy.id,
                "title": strategy.name_zh,
                "kind": "strategy",
                "tab": "策略",
                "text": "\n".join(lines),
                "keywords": [k for k in keywords if k],
            }
        )
    return entries


def _faq_entries() -> list[KBEntry]:
    return [
        {
            "id": item["id"],
            "title": item["title"],
            "kind": "faq",
            "tab": item["tab"],
            "text": item["text"],
            "keywords": item["keywords"],
        }
        for item in FAQ
    ]


def _knowledge_entries() -> list[KBEntry]:
    return _strategy_entries() + _faq_entries()


def _query_bigrams(text: str) -> set[str]:
    cleaned = re.sub(r"\s+", "", (text or "").lower())
    cleaned = re.sub(r"[^\w\u4e00-\u9fff]+", "", cleaned)
    return {cleaned[i : i + 2] for i in range(len(cleaned) - 1)}


def _alias_hit(alias: str, text: str) -> bool:
    token = alias.strip()
    if not token:
        return False
    low = text.lower()
    if re.fullmatch(r"[a-z0-9_]+", token):
        if len(token) <= 5:
            return re.search(rf"(?<![a-z0-9_]){re.escape(token)}(?![a-z0-9_])", low) is not None
        return token in low
    return token.lower() in low


def detect_strategies(text: str) -> list[str]:
    raw = text or ""
    found: list[str] = []
    for strategy in STRATEGIES:
        aliases = set(STRATEGY_ALIASES.get(strategy.id, []))
        aliases.add(strategy.id)
        aliases.add(strategy.name_zh)
        base_name = strategy.name_zh.split("（")[0]
        if base_name:
            aliases.add(base_name)
        for alias in sorted(aliases, key=len, reverse=True):
            if _alias_hit(alias, raw):
                found.append(strategy.id)
                break
    return found


def _symbol_lookup() -> tuple[dict[str, str], list[tuple[str, str]], set[str]]:
    """回傳 (ASCII token→symbol, 中文/多字 alias 長到短, 已知代號集合)。"""
    from .providers import tw_catalog

    cfg = load_symbols()
    token_map: dict[str, str] = {}
    text_aliases: list[tuple[str, str]] = []
    known: set[str] = set()

    for item in cfg.get("twse", []):
        code = str(item.get("code") or "").upper()
        if not code:
            continue
        known.add(code)
        token_map[code] = code
        if item.get("name"):
            text_aliases.append((str(item["name"]), code))
    for item in tw_catalog.all_items():
        code = str(item.get("code") or "").upper()
        if not code:
            continue
        if code not in known:
            known.add(code)
            token_map[code] = code
        if item.get("name"):
            text_aliases.append((str(item["name"]), code))
    for item in cfg.get("us", []):
        code = str(item.get("code") or "").upper()
        if not code:
            continue
        known.add(code)
        token_map[code] = code
    for group in ("crypto", "gold"):
        for item in cfg.get(group, []):
            symbol = str(item.get("symbol") or "").upper()
            if not symbol:
                continue
            known.add(symbol)
            token_map[symbol] = symbol
            if symbol.endswith("USDT"):
                token_map[symbol[:-4]] = symbol
            if item.get("name"):
                text_aliases.append((str(item["name"]), symbol))
    for item in cfg.get("indices", []):
        idx = str(item.get("id") or "").upper()
        if not idx:
            continue
        known.add(idx)
        token_map[idx] = idx
        if item.get("name"):
            text_aliases.append((str(item["name"]), idx))
    for target, aliases in EXTRA_SYMBOL_ALIASES.items():
        t = target.upper()
        # 指數別名以大盤指數 id 呈現；報價改用 overview 的 benchmark
        if t not in known:
            continue
        for alias in aliases:
            if re.fullmatch(r"[A-Za-z0-9]+", alias):
                token_map.setdefault(alias.upper(), t)
            else:
                text_aliases.append((alias, t))
    text_aliases.sort(key=lambda pair: len(pair[0]), reverse=True)
    return token_map, text_aliases, known


def detect_symbols(text: str) -> list[str]:
    raw = text or ""
    token_map, text_aliases, known = _symbol_lookup()
    found: list[str] = []

    def add(symbol: str):
        if symbol and symbol not in found:
            found.append(symbol)

    working = raw
    for alias, symbol in text_aliases:
        if alias == "黃金":
            # 避免把「黃金交叉」誤認成黃金標的
            pattern = re.compile(r"黃金(?!交叉)")
            if pattern.search(working):
                add(symbol)
                working = pattern.sub(" ", working)
            continue
        if alias in working:
            add(symbol)
            working = working.replace(alias, " ")

    from .providers import asset_catalog, tw_catalog

    def catalog_symbol_for(token: str, upper: str) -> str | None:
        """完整目錄（台股代號／美股 SEC／加密 USDT 交易對）的即時代號辨識。"""
        if token.isdigit() and len(token) >= 4:
            meta = tw_catalog.get(token)
            return str(meta["code"]) if meta else None
        if re.fullmatch(r"[A-Z]{1,5}\.[A-Z]{1,2}", upper):
            try:
                return query.canonical_symbol(upper)
            except QueryError:
                return None
        if not (token.isalpha() and token.isascii() and token.isupper() and len(token) >= 3):
            return None
        try:
            return query.canonical_symbol(upper)
        except QueryError:
            pass
        if asset_catalog.crypto_get(upper + "USDT"):
            return upper + "USDT"
        return None

    for match in re.finditer(r"[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*|[\^][A-Za-z0-9]+", raw):
        token = match.group(0)
        start, end = match.start(), match.end()
        upper = token.lstrip("^").upper()
        if upper in (
            "USDT", "USD", "TW", "TWO", "AI", "PE", "PB", "RSI", "SMA", "DCA", "MA",
            "OK", "API", "URL", "KEY", "ETF", "EPS", "ROE", "ROA", "GDP", "CPI", "FED",
            "IPO", "SEC", "RSS", "CLI", "MCP", "LLM", "JSON", "HTTP", "HTTPS",
        ):
            continue
        if upper in token_map:
            # 短美股代號（<=2 字）只在全大寫且不緊鄰中文時採用，避免把「MA均線」「V」誤判
            if len(upper) <= 2 and token != token.upper():
                continue
            prev_ch = raw[start - 1] if start > 0 else ""
            next_ch = raw[end] if end < len(raw) else ""
            if len(upper) <= 3 and next_ch and re.match(r"[\u4e00-\u9fff]", next_ch) and not upper.isdigit():
                continue
            if prev_ch and re.match(r"[\u4e00-\u9fff]", prev_ch) and len(upper) <= 3 and token != token.upper():
                continue
            add(token_map[upper])
            continue
        catalog_symbol = catalog_symbol_for(token, upper)
        if catalog_symbol:
            add(catalog_symbol)
    # 保持輸入中出現的順序（文字別名先加可能超前，重排一次）
    positions: dict[str, int] = {}
    lower_raw = raw.lower()
    for symbol in found:
        pos = lower_raw.find(symbol.lower())
        if pos < 0:
            for alias, target in text_aliases:
                if target == symbol and alias.lower() in lower_raw:
                    pos = lower_raw.find(alias.lower())
                    break
        positions[symbol] = pos if pos >= 0 else len(raw)
    found.sort(key=lambda s: positions.get(s, len(raw)))
    return found


def resolve_symbol_arg(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        raise QueryError("invalid_argument", "symbol 不可為空")
    try:
        query.market_of(text)
        return text.upper() if ":" not in text else text
    except QueryError:
        pass
    token_map, _aliases, known = _symbol_lookup()
    upper = text.upper()
    if upper in token_map:
        return token_map[upper]
    if upper in known:
        return upper
    detected = detect_symbols(text)
    if detected:
        return detected[0]
    raise QueryError("symbol_not_found", f"自選清單找不到標的「{text}」；可用台股代號（2330）、美股代碼（AAPL）、加密貨幣（BTCUSDT）或黃金（PAXGUSDT／GCF／GLD）")


async def _ensure_symbol_data(symbol: str, need_candles: bool = False, interval: str = "1d") -> bool:
    """目錄搜尋到的標的若不在自選清單，查詢前先請排程器即時補抓快取。"""
    if not symbol or _is_index(symbol):
        return False
    try:
        market = query.market_of(symbol)
        key = query.canonical_symbol(symbol)
    except QueryError:
        return False
    if market == "twse" and interval != "1d":
        return False
    from . import scheduler as scheduler_module

    return await scheduler_module.ensure_symbol_data(
        key, market, need_candles=need_candles, interval=interval
    )


def _quote_any(symbol: str) -> dict:
    try:
        raw = query.get_quote(symbol)
    except QueryError as exc:
        # 指數不在 get_quote 的市場清單，改抓總覽的 benchmarks
        index_id = symbol.upper().replace("^", "")
        overview = query.get_overview()
        for market in overview.get("markets", []):
            for bench in market.get("benchmarks", []):
                if str(bench.get("id") or "").upper() == index_id:
                    return {
                        "symbol": index_id,
                        "name": bench.get("name"),
                        "market": "index",
                        "market_label": market.get("label"),
                        "price": bench.get("price"),
                        "change": bench.get("change"),
                        "change_pct": bench.get("change_pct"),
                        "as_of": bench.get("as_of"),
                        "source": bench.get("source"),
                        "delayed": bench.get("delayed"),
                        "index": True,
                        "note": "指數報價來自總覽頁的市場風向球。",
                    }
        raise exc
    out = {
        "symbol": raw.get("symbol"),
        "name": raw.get("name"),
        "market": raw.get("market"),
        "market_label": raw.get("market_label"),
        "price": raw.get("price"),
        "prev_close": raw.get("prev_close"),
        "change": raw.get("change"),
        "change_pct": raw.get("change_pct"),
        "open": raw.get("open"),
        "high": raw.get("high"),
        "low": raw.get("low"),
        "volume": raw.get("volume"),
        "as_of": raw.get("as_of"),
        "ts": raw.get("ts"),
        "source": raw.get("source"),
        "delayed": raw.get("delayed"),
    }
    if raw.get("market") == "us":
        out["note"] = "美股為 yfinance 每日收盤資料，非即時。"
    elif raw.get("market") == "twse":
        out["note"] = "台股（上市・上櫃・ETF）報價為官方盤中資料，約 3–5 秒延遲；盤後為當日快照。"
    return out


def _signals_summary(symbol: str, strategy_id: str = "") -> dict:
    if strategy_id == "rebalance_allocation":
        return _portfolio_summary()
    raw = query.get_signals(symbol, strategy_id)
    signals: list[dict] = []
    for sig in raw.get("signals", []):
        events = sig.get("events") or []
        signals.append(
            {
                "strategy": sig.get("strategy"),
                "name": sig.get("name"),
                "status": sig.get("status"),
                "direction": sig.get("direction"),
                "reason": sig.get("reason"),
                "last_event": sig.get("last_event"),
                "events": events[-5:] if isinstance(events, list) else events,
                "values": sig.get("values"),
                "bars_used": sig.get("bars_used"),
                "data_from": sig.get("data_from"),
                "data_to": sig.get("data_to"),
            }
        )
    return {
        "symbol": raw.get("symbol"),
        "market": raw.get("market"),
        "interval": raw.get("interval"),
        "computed_at": raw.get("computed_at"),
        "signals": signals,
        "disclaimer": raw.get("disclaimer") or DISCLAIMER,
    }


def _tutorial_summary(symbol: str, strategy_id: str) -> dict:
    strategy = next((s for s in STRATEGIES if s.id == strategy_id), None)
    if not strategy:
        raise QueryError("invalid_argument", f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}")
    target = "PORTFOLIO" if strategy.scope == "portfolio" else symbol
    raw = query.get_strategy_tutorial(target, strategy_id)
    steps = []
    for step in raw.get("steps", []):
        steps.append(
            {
                "title": step.get("title"),
                "body": step.get("body"),
                "bullets": step.get("bullets"),
                "focus": step.get("focus"),
            }
        )
    return {
        "symbol": raw.get("symbol"),
        "market": raw.get("market"),
        "strategy": raw.get("strategy"),
        "name": raw.get("name"),
        "difficulty": raw.get("difficulty"),
        "risk_level": raw.get("risk_level"),
        "steps": steps,
        "bars_used": raw.get("bars_used"),
        "data_from": raw.get("data_from"),
        "data_to": raw.get("data_to"),
        "computed_at": raw.get("computed_at"),
        "disclaimer": raw.get("disclaimer") or DISCLAIMER,
    }


def _backtest_summary(symbol: str, strategy_id: str, limit: int = 400) -> dict:
    raw = query.run_backtest(symbol, strategy_id, interval="1d", limit=max(60, min(int(limit or 400), 500)))
    trades = raw.get("trades") or []
    out = {k: v for k, v in raw.items() if k != "equity_curve"}
    if isinstance(trades, list):
        out["trades_count_shown"] = len(trades[-10:])
        out["trades"] = trades[-10:]
    return out


def _news_summary(market: str = "tw", limit: int = 6) -> dict:
    raw = query.get_news(market, max(1, min(int(limit or 6), 10)))
    items = []
    for item in raw.get("items", [])[:10]:
        items.append(
            {
                "market": item.get("market"),
                "title": item.get("title"),
                "summary": (item.get("summary") or "")[:260],
                "source": item.get("source"),
                "published_at": item.get("published_at"),
                "link": item.get("link"),
            }
        )
    return {"market": raw.get("market"), "count": raw.get("count"), "sources": raw.get("sources"), "items": items}


def _world_summary(query_key: str = "economy", limit: int = 60) -> dict:
    raw = query.get_world_summary(query_key, max(10, min(int(limit or 60), 100)))
    headlines = (raw.get("headlines") or [])[:8]
    return {
        "query": raw.get("query"),
        "count": raw.get("count"),
        "countries": raw.get("countries"),
        "updated_at": raw.get("updated_at"),
        "top_countries": (raw.get("top_countries") or [])[:8],
        "keywords": (raw.get("keywords") or [])[:10],
        "headlines": headlines,
        "note": raw.get("note"),
    }


def _portfolio_summary() -> dict:
    raw = query.get_portfolio()
    markets = []
    for m in raw.get("markets", []):
        if isinstance(m, dict):
            markets.append(
                {
                    k: m.get(k)
                    for k in ("key", "label", "target_weight", "current_weight", "drift", "drift_pct", "action", "note", "symbol", "price", "change_pct")
                    if k in m
                }
            )
    return {
        "strategy": raw.get("strategy"),
        "name": raw.get("name"),
        "computed_at": raw.get("computed_at"),
        "status": raw.get("status"),
        "direction": raw.get("direction"),
        "reason": raw.get("reason"),
        "events": (raw.get("events") or [])[-5:],
        "values": raw.get("values"),
        "markets": markets or raw.get("markets"),
        "warnings": raw.get("warnings"),
        "method": raw.get("method"),
        "data_from": raw.get("data_from"),
        "data_to": raw.get("data_to"),
        "bars_used": raw.get("bars_used"),
        "disclaimer": raw.get("disclaimer") or DISCLAIMER,
    }


def _screener_market_label(market: str) -> str:
    return {"all": "跨市場", "twse": "台股", "us": "美股", "crypto": "加密", "gold": "黃金"}.get(market, market)


def _screener_summary(market: str = "all", limit: int = 8) -> dict:
    from . import screener

    n = max(1, min(int(limit or 8), 20))
    raw = screener.screen_universe(market, n)
    items = []
    for rank, item in enumerate((raw.get("items") or [])[:n], 1):
        metrics = item.get("metrics") or {}
        items.append(
            {
                "rank": rank,
                "symbol": item.get("symbol"),
                "name": item.get("name"),
                "market": item.get("market"),
                "market_label": item.get("market_label"),
                "score": item.get("score"),
                "setup": item.get("setup"),
                "factors": item.get("factors"),
                "highlights": (item.get("highlights") or [])[:3],
                "risk_flags": (item.get("risk_flags") or [])[:2],
                "metrics": {
                    k: metrics.get(k)
                    for k in ("price", "change_pct", "ret20_pct", "rsi14", "pe", "dividend_yield_pct")
                    if k in metrics
                },
            }
        )
    return {
        "generated_at": raw.get("generated_at"),
        "source": raw.get("source"),
        "universe": raw.get("universe"),
        "total": raw.get("total"),
        "showing": len(items),
        "counts": raw.get("counts"),
        "factors": raw.get("factors"),
        "items": items,
        "warnings": raw.get("warnings") or [],
        "method": raw.get("method"),
        "disclaimer": raw.get("disclaimer") or DISCLAIMER,
    }


def _screener_text(data: dict, max_items: int = 5) -> str:
    items = data.get("items") or []
    label = _screener_market_label(str(data.get("universe") or "all"))
    if not items:
        return f"機會雷達（{label}）：目前沒有可評分標的。"
    factor_names = {
        "trend": "趨勢",
        "momentum": "動能",
        "volume": "量能",
        "risk": "風險",
        "fundamentals": "基本面",
    }
    rows: list[str] = []
    for idx, item in enumerate(items[:max_items], 1):
        factors = item.get("factors") or {}
        factor_bits = []
        for key in ("trend", "momentum", "volume", "risk", "fundamentals"):
            value = factors.get(key)
            if value is not None:
                factor_bits.append(f"{factor_names[key]} {_num_text(value, 0)}")
        parts = [
            f"#{item.get('rank') or idx} {item.get('name') or item.get('symbol')}（{item.get('symbol')}｜{item.get('market_label') or item.get('market') or '—'}）"
            f"分數 {_num_text(item.get('score'), 1)}｜{item.get('setup') or '—'}"
        ]
        if factor_bits:
            parts.append("因子 " + "／".join(factor_bits))
        if item.get("highlights"):
            parts.append("亮點 " + "、".join(str(x) for x in (item.get("highlights") or [])[:2]))
        if item.get("risk_flags"):
            parts.append("風險 " + "、".join(str(x) for x in (item.get("risk_flags") or [])[:2]))
        rows.append("｜".join(parts))
    head = (
        f"機會雷達（{label}，共 {data.get('total') if data.get('total') is not None else '—'} 檔，"
        f"依評分排序前 {len(items[:max_items])} 檔）："
    )
    return head + "；".join(rows)


def _fundamentals_summary(symbol: str) -> dict:
    raw = query.get_fundamentals(symbol)
    table = raw.get("peer_table") or {}
    return {
        "symbol": raw.get("symbol"),
        "market": raw.get("market"),
        "market_label": raw.get("market_label"),
        "fundamentals": raw.get("fundamentals"),
        "monthly_revenue_latest": (raw.get("monthly_revenue") or {}).get("latest"),
        "monthly_revenue_note": (raw.get("monthly_revenue") or {}).get("note"),
        "financials_latest": (raw.get("financials") or {}).get("latest"),
        "financials_notes": (raw.get("financials") or {}).get("notes") or [],
        "peer_summary": {
            k: table.get(k)
            for k in ("count", "pe_sample", "median_pe", "median_dividend_yield", "as_of", "source")
            if k in table
        },
        "top_peers": (table.get("items") or [])[:8],
        "computed_at": raw.get("computed_at"),
        "disclaimer": raw.get("disclaimer") or DISCLAIMER,
    }


def _analysis_summary(symbol: str, interval: str = "1d", limit: int = 120) -> dict:
    raw = query.get_analysis(symbol, interval=interval, limit=max(60, min(int(limit or 120), 300)))
    return {
        "symbol": raw.get("symbol"),
        "name": raw.get("name"),
        "market": raw.get("market"),
        "interval": raw.get("interval"),
        "bars_used": raw.get("bars_used"),
        "data_from": raw.get("data_from"),
        "data_to": raw.get("data_to"),
        "computed_at": raw.get("computed_at"),
        "summary": raw.get("summary"),
        "conclusions": raw.get("conclusions"),
        "metrics": raw.get("metrics"),
        "disclaimer": raw.get("disclaimer") or DISCLAIMER,
    }


def _overview_summary() -> dict:
    raw = query.get_overview()
    markets = []
    for market in raw.get("markets", []):
        benchmarks = []
        for bench in market.get("benchmarks", []):
            benchmarks.append(
                {
                    k: bench.get(k)
                    for k in ("id", "name", "price", "change", "change_pct", "as_of", "source", "delayed")
                    if k in bench
                }
            )
        leaders = []
        for item in (market.get("leaders") or [])[:3]:
            if isinstance(item, dict):
                leaders.append({k: item.get(k) for k in ("symbol", "name", "price", "change_pct") if k in item})
        laggards = []
        for item in (market.get("laggards") or [])[:3]:
            if isinstance(item, dict):
                laggards.append({k: item.get(k) for k in ("symbol", "name", "price", "change_pct") if k in item})
        markets.append(
            {
                "key": market.get("key"),
                "label": market.get("label"),
                "delayed": market.get("delayed"),
                "count": market.get("count"),
                "advancers": market.get("advancers"),
                "decliners": market.get("decliners"),
                "unchanged": market.get("unchanged"),
                "avg_change_pct": market.get("avg_change_pct"),
                "benchmarks": benchmarks,
                "leaders": leaders,
                "laggards": laggards,
            }
        )
    return {
        "updated_at": raw.get("updated_at"),
        "note": raw.get("note"),
        "markets": markets,
        "disclaimer": DISCLAIMER,
    }


# ---------------------------------------------------------------------------
# 工具定義
# ---------------------------------------------------------------------------

def _tool(name: str, description: str, properties: dict | None = None, required: list[str] | None = None) -> dict:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": properties or {},
                "required": required or [],
            },
        },
    }


TOOL_SPECS: list[dict] = [
    _tool(
        "get_quote",
        "取得單一標的最新報價（台股代號如 2330、美股如 AAPL、加密貨幣如 BTCUSDT、黃金 PAXGUSDT／GCF／GLD，或指數 TWII/SPX/IXIC/DJI/SOX/VIX）。",
        {"symbol": {"type": "string", "description": "標的代號、中文名稱或股票代碼"}},
        ["symbol"],
    ),
    _tool(
        "get_signals",
        "取得某標的目前所有策略訊號或指定策略訊號（含持倉方向、理由、最近事件、資料時間）。",
        {
            "symbol": {"type": "string", "description": "標的代號或中文名稱"},
            "strategy_id": {"type": "string", "description": "可選策略 id，例如 sma_cross、rsi_reversion；留空表示全部"},
        },
        ["symbol"],
    ),
    _tool(
        "get_strategy_tutorial",
        "取得策略教學步驟與此標的上的實際訊號解讀（白話說明、規則、目前訊號數據）。",
        {
            "symbol": {"type": "string", "description": "標的代號或中文名稱；組合策略可任意填 2330"},
            "strategy_id": {"type": "string", "description": "策略 id"},
        },
        ["symbol", "strategy_id"],
    ),
    _tool(
        "run_backtest",
        "執行策略回測，回傳報酬、年化、Sharpe、Sortino、最大回撤、勝率與最近交易（已去掉逐日權益曲線）。",
        {
            "symbol": {"type": "string", "description": "標的代號或中文名稱"},
            "strategy_id": {"type": "string", "description": "策略 id"},
            "limit": {"type": "integer", "description": "日線根數，60–500，預設 400"},
        },
        ["symbol", "strategy_id"],
    ),
    _tool(
        "get_news",
        "取得台股或美股最新新聞標題與摘要。",
        {
            "market": {"type": "string", "enum": ["tw", "us"], "description": "tw 台股、us 美股"},
            "limit": {"type": "integer", "description": "1–10，預設 6"},
        },
        ["market"],
    ),
    _tool(
        "get_world_summary",
        "取得 GDELT 全球事件摘要（國家分布、關鍵詞、最新標題）。",
        {
            "query": {"type": "string", "enum": ["economy", "geopolitics", "politics", "tech", "markets", "crypto", "taiwan"]},
            "limit": {"type": "integer", "description": "10–100，預設 60"},
        },
        [],
    ),
    _tool(
        "get_portfolio",
        "取得資產配置與再平衡策略的跨市場目標權重、目前權重、偏離與再平衡判定。",
        {},
        [],
    ),
    _tool(
        "get_overview",
        "取得四個市場總覽：上漲下跌家數、平均漲跌、大盤風向球、領漲與領跌。",
        {},
        [],
    ),
    _tool(
        "get_fundamentals",
        "取得台股或美股基本面快照（本益比、殖利率、淨值比）與同市場中位數比較。",
        {"symbol": {"type": "string", "description": "台股或美股代號"}},
        ["symbol"],
    ),
    _tool(
        "get_analysis",
        "取得單一標的的技術面綜合分析結論（趨勢、動能、波動、支撐壓力、量價）。",
        {
            "symbol": {"type": "string", "description": "標的代號或中文名稱"},
            "interval": {"type": "string", "description": "K 線週期，預設 1d"},
            "limit": {"type": "integer", "description": "K 線根數，60–300"},
        },
        ["symbol"],
    ),
    _tool(
        "get_screener",
        "機會雷達：跨市場多因子（趨勢／動能／量能／風險／基本面）透明評分排名，回傳高分標的、分數、因子分數、亮點與風險提醒；規則式研究參考。",
        {
            "market": {"type": "string", "enum": ["all", "twse", "us", "crypto", "gold"], "description": "all 跨市場、twse 台股、us 美股、crypto 加密、gold 黃金"},
            "limit": {"type": "integer", "description": "取前幾檔，1–20，預設 8"},
        },
        [],
    ),
]


def _tool_get_quote(args: dict) -> tuple[dict, str]:
    symbol = resolve_symbol_arg(str(args.get("symbol") or ""))
    data = _quote_any(symbol)
    return {"data": data, "source": {"label": f"報價 {data.get('symbol')} {data.get('name') or ''}".strip(), "kind": "data", "tab": "報價"}}


def _tool_get_signals(args: dict) -> tuple[dict, str]:
    symbol = resolve_symbol_arg(str(args.get("symbol") or ""))
    strategy_id = str(args.get("strategy_id") or "").strip()
    if strategy_id and strategy_id not in {s.id for s in STRATEGIES}:
        raise QueryError("invalid_argument", f"未知策略 {strategy_id}")
    if _is_index(symbol) and strategy_id != "rebalance_allocation":
        raise QueryError("invalid_argument", "指數僅提供報價與總覽，不提供個股策略訊號")
    data = _signals_summary(symbol, strategy_id)
    return {"data": data, "source": {"label": f"策略訊號 {symbol}{'／' + strategy_id if strategy_id else ''}", "kind": "data", "tab": "策略"}}


def _tool_get_tutorial(args: dict) -> tuple[dict, str]:
    strategy_id = str(args.get("strategy_id") or "").strip()
    strategy = next((s for s in STRATEGIES if s.id == strategy_id), None)
    if not strategy:
        raise QueryError("invalid_argument", f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}")
    if strategy.scope == "portfolio":
        symbol = "PORTFOLIO"
    else:
        symbol = resolve_symbol_arg(str(args.get("symbol") or "2330"))
    data = _tutorial_summary(symbol, strategy_id)
    return {"data": data, "source": {"label": f"教學 {data.get('name')}", "kind": "strategy", "tab": "教學"}}


def _tool_run_backtest(args: dict) -> tuple[dict, str]:
    symbol = resolve_symbol_arg(str(args.get("symbol") or ""))
    strategy_id = str(args.get("strategy_id") or "").strip()
    if strategy_id not in {s.id for s in STRATEGIES}:
        raise QueryError("invalid_argument", f"未知策略 {strategy_id}；可用：{', '.join(s.id for s in STRATEGIES)}")
    limit = int(args.get("limit") or 400)
    data = _backtest_summary(symbol, strategy_id, limit)
    return {"data": data, "source": {"label": f"回測 {symbol}／{strategy_id}", "kind": "data", "tab": "策略"}}


def _tool_get_news(args: dict) -> tuple[dict, str]:
    market = str(args.get("market") or "tw").strip().lower()
    data = _news_summary(market, int(args.get("limit") or 6))
    label = "台股新聞" if market == "tw" else "美股新聞"
    return {"data": data, "source": {"label": label, "kind": "data", "tab": "新聞"}}


def _tool_get_world(args: dict) -> tuple[dict, str]:
    key = str(args.get("query") or "economy").strip().lower()
    limits = {"economy", "geopolitics", "politics", "tech", "markets", "crypto", "taiwan"}
    if key not in limits:
        raise QueryError("invalid_argument", f"未知事件主題 {key}；可用：{', '.join(sorted(limits))}")
    data = _world_summary(key, int(args.get("limit") or 60))
    return {"data": data, "source": {"label": f"全球事件 {key}", "kind": "data", "tab": "事件"}}


def _tool_get_portfolio(_args: dict) -> tuple[dict, str]:
    data = _portfolio_summary()
    return {"data": data, "source": {"label": "資產配置與再平衡", "kind": "data", "tab": "策略"}}


def _tool_get_overview(_args: dict) -> tuple[dict, str]:
    data = _overview_summary()
    return {"data": data, "source": {"label": "四市場總覽", "kind": "data", "tab": "總覽"}}


def _tool_get_fundamentals(args: dict) -> tuple[dict, str]:
    symbol = resolve_symbol_arg(str(args.get("symbol") or ""))
    data = _fundamentals_summary(symbol)
    return {"data": data, "source": {"label": f"基本面 {data.get('symbol')}", "kind": "data", "tab": "策略"}}


def _tool_get_analysis(args: dict) -> tuple[dict, str]:
    symbol = resolve_symbol_arg(str(args.get("symbol") or ""))
    interval = str(args.get("interval") or "1d").strip() or "1d"
    data = _analysis_summary(symbol, interval, int(args.get("limit") or 120))
    return {"data": data, "source": {"label": f"技術分析 {data.get('symbol')}（{interval}）", "kind": "data", "tab": "分析"}}


def _tool_get_screener(args: dict) -> tuple[dict, str]:
    raw_market = str(args.get("market") or "all").strip().lower()
    aliases = {
        "all": "all",
        "tw": "twse",
        "twse": "twse",
        "us": "us",
        "crypto": "crypto",
        "gold": "gold",
    }
    market = aliases.get(raw_market, raw_market)
    if market not in {"all", "twse", "us", "crypto", "gold"}:
        raise QueryError("invalid_argument", f"未知市場 {raw_market}；可用：all, twse, us, crypto, gold")
    data = _screener_summary(market, int(args.get("limit") or 8))
    label = _screener_market_label(market)
    return {"data": data, "source": {"label": f"機會雷達（{label}）", "kind": "data", "tab": "策略"}}


TOOL_HANDLERS = {
    "get_quote": _tool_get_quote,
    "get_signals": _tool_get_signals,
    "get_strategy_tutorial": _tool_get_tutorial,
    "run_backtest": _tool_run_backtest,
    "get_news": _tool_get_news,
    "get_world_summary": _tool_get_world,
    "get_portfolio": _tool_get_portfolio,
    "get_overview": _tool_get_overview,
    "get_fundamentals": _tool_get_fundamentals,
    "get_analysis": _tool_get_analysis,
    "get_screener": _tool_get_screener,
}


def _is_index(symbol: str) -> bool:
    idx = symbol.upper().replace("^", "")
    cfg = load_symbols()
    return any(str(item.get("id") or "").upper() == idx for item in cfg.get("indices", []))


_SYMBOL_TOOL_NEEDS_CANDLES = {
    "get_quote": False,
    "get_signals": True,
    "get_analysis": True,
    "run_backtest": True,
    "get_strategy_tutorial": True,
}


async def _execute_tool(name: str, args: dict) -> tuple[dict, dict | None]:
    handler = TOOL_HANDLERS.get(name)
    if not handler:
        return {"error": f"不存在的工具 {name}"}, None
    try:
        if name in _SYMBOL_TOOL_NEEDS_CANDLES and isinstance(args, dict):
            raw_symbol = str(args.get("symbol") or "")
            if name == "get_strategy_tutorial" and str(args.get("strategy_id") or "") == "rebalance_allocation":
                raw_symbol = ""
            if raw_symbol:
                symbol = await asyncio.to_thread(resolve_symbol_arg, raw_symbol)
                interval = str(args.get("interval") or "1d").strip() or "1d"
                await _ensure_symbol_data(
                    symbol,
                    need_candles=_SYMBOL_TOOL_NEEDS_CANDLES[name],
                    interval=interval,
                )
        result = await asyncio.to_thread(handler, args or {})
        return result["data"], result["source"]
    except QueryError as exc:
        return {"error": exc.message}, None
    except (ValueError, TypeError) as exc:
        return {"error": f"工具參數錯誤：{exc}"}, None
    except Exception as exc:  # 單一工具失敗不應讓整個對話崩潰
        return {"error": f"查詢失敗：{type(exc).__name__}: {exc}"}, None


# ---------------------------------------------------------------------------
# 預載上下文、提示詞與對話
# ---------------------------------------------------------------------------

FALLBACK_SOURCE = {"label": "股鰾專案內建知識", "kind": "knowledge", "tab": "總覽"}

_RULE_HINTS = ("規則", "是什麼", "什麼是", "怎麼算", "如何計算", "原理", "說明", "教學", "優缺點", "風險", "差別", "定義", "介紹", "意思", "適用", "如何運作")
_CONCEPT_HINTS = _RULE_HINTS + ("怎麼看", "怎麼解讀", "有哪些", "欄位", "代表", "意義", "解讀", "怎麼用")
_NOW_HINTS = ("現在", "目前", "當前", "今天", "最新", "近期", "這檔", "這支", "這隻", "這一個", "該股", "手上", "持股")
_CTX_REF = ("這檔", "這支", "這隻", "這一個", "該股", "它", "這家公司", "這家")
_MARKET_SUBJECTS = ("美股", "台股", "大盤", "市場", "加密", "比特幣", "黃金", "油價", "日股", "陸股", "港股", "全球")
_OVERVIEW_SUBJECTS = ("美股", "台股", "大盤", "市場", "加密", "虛擬貨幣", "比特幣", "黃金", "日股", "陸股", "港股")
_BROAD_MARKET_HINTS = ("行情", "股市", "盤中", "盤後")
_RULE_LIVE_OVERRIDE = ("價格", "股價", "報價", "現價", "漲跌", "漲幅", "跌幅", "收盤", "行情", "走勢", "price", "quote")
_QUOTE_HINTS = _RULE_LIVE_OVERRIDE + ("多少",)
_SIGNAL_HINTS = ("訊號", "signal", "進場", "出場", "持倉", "空手", "該買", "可以買", "能買", "值得買", "買點", "賣點", "持有", "看多", "看空", "方向", "策略怎麼看")
_ANALYSIS_HINTS = ("技術分析", "技術面", "綜合分析", "支撐", "壓力", "量價", "atr", "macd", "analy", "trend", "momentum")
_FUND_HINTS = ("基本面", "本益比", "殖利率", "淨值比", "股息", "股利", "valuation", "財報")
_BACKTEST_HINTS = ("回測", "backtest", "績效", "年化", "cagr", "夏普", "sharpe", "sortino", "勝率", "最大回撤")
_NEWS_HINTS = ("新聞", "頭條", "news")
_EVENT_HINTS = ("事件", "地緣", "政治", "全球", "gdelt")
_PORTFOLIO_HINTS = ("資產配置", "再平衡", "rebalance", "權重", "偏離", "目標比例")
_OVERVIEW_HINTS = ("總覽", "大盤", "市場如何", "市場狀況", "市場概況", "漲跌家數", "風向球", "overview", "盤勢", "市場廣度")
_SCREENER_HINTS = (
    "機會雷達",
    "多因子",
    "選股",
    "篩選",
    "強勢股",
    "弱勢股",
    "強勢標的",
    "潛力股",
    "評分最高",
    "分數最高",
    "綜合評分",
    "掃描市場",
    "觀察名單",
    "選股名單",
)
_COMPARE_HINTS = ("比較", "對比", "哪個好", "哪個較", "差別", "差異", "vs", "相比", "比一比")

TOOL_BY_INTENT: dict[str, tuple[str, ...]] = {
    "quote": ("get_quote",),
    "signals": ("get_signals",),
    "analysis": ("get_analysis",),
    "fundamentals": ("get_fundamentals",),
    "backtest": ("run_backtest",),
    "tutorial": ("get_strategy_tutorial",),
    "news": ("get_news",),
    "events": ("get_world_summary",),
    "portfolio": ("get_portfolio",),
    "overview": ("get_overview",),
    "screener": ("get_screener",),
}


def _num_text(value, digits: int = 2, signed: bool = False) -> str:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return "—"
    return f"{number:+,.{digits}f}" if signed else f"{number:,.{digits}f}"


def _signed_pct(value, digits: int = 2) -> str:
    try:
        return f"{float(value):+.{digits}f}%"
    except (TypeError, ValueError):
        return "—"


def _overview_market_line(market: dict) -> str:
    label = market.get("label") or market.get("key") or "市場"
    delayed = "（延遲／收盤）" if market.get("delayed") else ""
    parts = [
        f"{label}{delayed}：{market.get('count') if market.get('count') is not None else '—'} 檔",
        f"漲 {market.get('advancers') or 0} 跌 {market.get('decliners') or 0} 平 {market.get('unchanged') or 0}",
    ]
    if market.get("avg_change_pct") is not None:
        parts.append(f"平均 {_signed_pct(market.get('avg_change_pct'))}")
    benches = [b for b in (market.get("benchmarks") or []) if isinstance(b, dict)]
    if benches:
        parts.append(
            "風向球 "
            + "、".join(
                f"{b.get('name') or b.get('id')} {_num_text(b.get('price'))}（{_signed_pct(b.get('change_pct'))}）"
                for b in benches
            )
        )
    leaders = [x for x in (market.get("leaders") or []) if isinstance(x, dict)]
    if leaders:
        parts.append(
            "領漲 "
            + "、".join(
                f"{x.get('name') or x.get('symbol')} {_signed_pct(x.get('change_pct'))}" for x in leaders[:3]
            )
        )
    laggards = [x for x in (market.get("laggards") or []) if isinstance(x, dict)]
    if laggards:
        parts.append(
            "領跌 "
            + "、".join(
                f"{x.get('name') or x.get('symbol')} {_signed_pct(x.get('change_pct'))}" for x in laggards[:3]
            )
        )
    return "，".join(parts)


def _ratio_pct(value, digits: int = 2, signed: bool = True) -> str:
    try:
        number = float(value) * 100
    except (TypeError, ValueError):
        return "—"
    return f"{number:+,.{digits}f}%" if signed else f"{number:.{digits}f}%"


def _fund_hint(low: str) -> bool:
    return any(k in low for k in _FUND_HINTS) or re.search(r"(?<![a-z])(pe|pb)(?![a-z])", low) is not None


def _screener_hint(low: str) -> bool:
    if any(k in low for k in _SCREENER_HINTS):
        return True
    return ("排名" in low or "排行" in low) and any(
        k in low for k in ("評分", "分數", "標的", "股票", "強勢", "多因子")
    )


def _is_broad_market_query(low: str) -> bool:
    """未指定個股、也未用「這檔」指涉畫面標的的整體市場問句。"""
    if any(k in low for k in _CTX_REF):
        return False
    return any(k in low for k in _MARKET_SUBJECTS) or any(k in low for k in _BROAD_MARKET_HINTS)


def _overview_market_filter(low: str) -> str:
    hits: list[str] = []
    if any(k in low for k in ("台股", "台積電", "台灣", "上市", "上櫃", "加權", "大盤", "twse", "taiwan")):
        hits.append("twse")
    if any(k in low for k in ("美股", "美國", "nasdaq", "s&p", "道瓊", "那斯達克", "費半", "nyse")):
        hits.append("us")
    if any(k in low for k in ("黃金", "金價", "gold", "xau", "paxg")):
        hits.append("gold")
    if any(k in low for k in ("加密", "虛擬貨幣", "比特幣", "比特", "btc", "eth", "crypto")):
        hits.append("crypto")
    return hits[0] if len(hits) == 1 else ""


def _is_rule_question(message: str, strategy_ids: list[str]) -> bool:
    if not strategy_ids:
        return False
    low = (message or "").lower()
    if any(k in low for k in _NOW_HINTS):
        return False
    if not any(k in low for k in _RULE_HINTS):
        return False
    live_override = (
        any(k in low for k in _RULE_LIVE_OVERRIDE)
        or _fund_hint(low)
        or any(k in low for k in _BACKTEST_HINTS)
        or any(k in low for k in _NEWS_HINTS)
        or any(k in low for k in _EVENT_HINTS)
        or any(k in low for k in _OVERVIEW_HINTS)
        or _is_broad_market_query(low)
        or _screener_hint(low)
    )
    return not live_override


def _resolve_target_symbols(message: str, explicit_symbols: list[str], rule_only: bool, context: dict | None) -> list[str]:
    if rule_only:
        return []
    if explicit_symbols:
        return explicit_symbols[:2]
    ctx_symbol = ""
    if isinstance(context, dict) and context.get("symbol"):
        ctx_symbol = str(context["symbol"]).strip().upper()
    if not ctx_symbol:
        return []
    low = (message or "").lower()
    explicit_ctx_ref = any(k in low for k in _CTX_REF)
    if _is_broad_market_query(low) and not explicit_ctx_ref:
        return []
    if not explicit_ctx_ref and not any(k in low for k in _NOW_HINTS) and any(k in low for k in _CONCEPT_HINTS):
        return []
    live_words = _RULE_LIVE_OVERRIDE + _SIGNAL_HINTS + _ANALYSIS_HINTS + _BACKTEST_HINTS + ("分析", "技術")
    if explicit_ctx_ref or any(k in low for k in live_words) or _fund_hint(low):
        return [ctx_symbol]
    return []


def _detect_live_intents(message: str, symbols: list[str], strategy_ids: list[str], rule_only: bool) -> dict[str, bool]:
    keys = ("quote", "signals", "analysis", "fundamentals", "backtest", "tutorial", "news", "events", "portfolio", "overview", "screener")
    if rule_only:
        return {key: False for key in keys}
    low = (message or "").lower()
    has_symbol = bool(symbols)
    compare = len(symbols) >= 2 and any(k in low for k in _COMPARE_HINTS)
    signal = has_symbol and (any(k in low for k in _SIGNAL_HINTS) or bool(strategy_ids))
    analysis = has_symbol and (any(k in low for k in _ANALYSIS_HINTS) or signal or compare)
    news = any(k in low for k in _NEWS_HINTS)
    events = any(k in low for k in _EVENT_HINTS)
    portfolio = "rebalance_allocation" in strategy_ids or any(k in low for k in _PORTFOLIO_HINTS)
    screener = _screener_hint(low)
    broad_scope = (
        not has_symbol
        and not any(k in low for k in _CTX_REF)
        and not news
        and not events
        and not portfolio
        and not screener
        and (
            any(k in low for k in _OVERVIEW_SUBJECTS)
            or any(k in low for k in _BROAD_MARKET_HINTS)
        )
    )
    return {
        "quote": has_symbol,
        "signals": signal,
        "analysis": analysis,
        "fundamentals": has_symbol and (_fund_hint(low) or compare),
        "backtest": has_symbol and any(k in low for k in _BACKTEST_HINTS),
        "tutorial": has_symbol and any(k in low for k in ("教學", "帶我", "步驟")) and bool(strategy_ids),
        "news": news,
        "events": events,
        "portfolio": portfolio,
        "overview": any(k in low for k in _OVERVIEW_HINTS) or broad_scope,
        "screener": screener,
    }


def _screener_market(message: str) -> str:
    low = (message or "").lower()
    hits: list[str] = []
    if any(k in low for k in ("台股", "台積電", "台灣", "上市櫃", "上市", "上櫃", "twse", "taiwan")):
        hits.append("twse")
    if any(k in low for k in ("美股", "美國", "nasdaq", "s&p", "道瓊", "那斯達克", "nyse", "us ")):
        hits.append("us")
    if any(k in low for k in ("加密", "虛擬貨幣", "比特幣", "比特", "btc", "eth", "crypto")):
        hits.append("crypto")
    if any(k in low for k in ("黃金", "gold", "xau", "paxg")):
        hits.append("gold")
    return hits[0] if len(hits) == 1 else "all"


def _news_market(message: str, symbols: list[str]) -> str:
    low = (message or "").lower()
    if any(k in low for k in ("美股", "美國", "nasdaq", "s&p", "道瓊", "那斯達克")):
        return "us"
    us_codes = {str(item.get("code") or "").upper() for item in load_symbols().get("us", [])}
    if any(s in us_codes for s in symbols):
        return "us"
    return "tw"


def _event_topic(low: str) -> str:
    for key in ("geopolitics", "politics", "tech", "crypto", "taiwan", "markets"):
        if key in low:
            return key
    if "地緣" in low:
        return "geopolitics"
    if "政治" in low:
        return "politics"
    return "economy"


def _source_for_entry(entry: KBEntry) -> dict:
    return {"label": entry["title"], "kind": entry["kind"], "tab": entry["tab"]}


def _add_source(sources: list[dict], source: dict | None) -> None:
    if source and all(s.get("label") != source.get("label") for s in sources):
        sources.append(source)


def _format_quote_line(q: dict) -> str:
    parts = [f"{q.get('symbol')} {q.get('name') or ''}".strip(), str(q.get("market_label") or q.get("market") or "—")]
    parts.append(f"價格 {_num_text(q.get('price'))}")
    parts.append(f"漲跌 {_num_text(q.get('change'), signed=True)}（{_num_text(q.get('change_pct'), signed=True)}%）")
    parts.append(f"資料時間 {q.get('as_of') or _fmt_time(q.get('ts'))}")
    if q.get("source"):
        parts.append(f"來源 {q.get('source')}")
    tags = []
    if q.get("delayed"):
        tags.append("延遲")
    if q.get("note"):
        tags.append(str(q["note"])[:80])
    if tags:
        parts.append("；".join(tags))
    return "｜".join(parts)


def _retrieve(message: str, strategy_ids: list[str], max_entries: int = KB_MAX_ENTRIES) -> list[KBEntry]:
    entries = _knowledge_entries()
    query_low = (message or "").lower()
    bigrams = _query_bigrams(message)
    scored: list[tuple[float, KBEntry]] = []
    for entry in entries:
        score = 0.0
        for kw in entry["keywords"]:
            kw_low = kw.lower()
            if not kw_low:
                continue
            if kw_low in query_low:
                score += 3.0 + min(len(kw_low), 8) * 0.4
        title = entry["title"].lower()
        if title and title in query_low:
            score += 6.0
        if entry["kind"] == "strategy" and entry["id"] in strategy_ids:
            score += 10.0
        if bigrams:
            haystack = (entry["title"] + "\n" + entry["text"]).lower()
            overlap = sum(1 for bg in bigrams if bg in haystack)
            score += min(overlap, 12) * 0.35
        if score > 0.4:
            scored.append((score, entry))
    scored.sort(key=lambda pair: -pair[0])
    picked: list[KBEntry] = []
    seen_titles: set[str] = set()
    for index, (score, entry) in enumerate(scored):
        # 第一個命中一定保留；後續只留分數明顯較高者，避免無關 FAQ 被硬塞進回答
        if index > 0 and score < 3.0:
            break
        if entry["title"] in seen_titles:
            continue
        seen_titles.add(entry["title"])
        picked.append(entry)
        if len(picked) >= max_entries:
            break
    return picked


async def _prefetch_context(
    message: str,
    symbols: list[str],
    strategy_ids: list[str],
    intents: dict[str, bool],
) -> tuple[str, list[dict], set[str]]:
    """在呼叫模型前先用本機唯讀查詢組好精簡資料，省掉免費 API 的工具來回。"""
    lines: list[str] = []
    sources: list[dict] = []
    covered: set[str] = set()
    low = (message or "").lower()

    if symbols:
        need_candles = any(
            intents.get(key) for key in ("signals", "analysis", "backtest", "tutorial")
        )
        for symbol in symbols[:2]:
            await _ensure_symbol_data(symbol, need_candles=need_candles)

    if intents.get("quote") and symbols:
        for symbol in symbols[:2]:
            try:
                q = await asyncio.to_thread(_quote_any, symbol)
                lines.append("報價：" + _format_quote_line(q))
                _add_source(sources, {"label": f"報價 {q.get('symbol')} {q.get('name') or ''}".strip(), "kind": "data", "tab": "報價"})
                covered.add("quote")
            except Exception:
                pass

    if intents.get("signals") and symbols:
        symbol = symbols[0]
        sids = [sid for sid in strategy_ids[:2] if sid != "rebalance_allocation"]
        if not strategy_ids:
            sids = [""]
        any_ok = False
        for sid in sids:
            try:
                data = await asyncio.to_thread(_signals_summary, symbol, sid)
                bits: list[str] = []
                latest = ""
                for sig in (data.get("signals") or [])[:10]:
                    if not isinstance(sig, dict):
                        continue
                    name = sig.get("name") or sig.get("strategy") or "策略"
                    direction = sig.get("direction") or sig.get("status") or "—"
                    reason = re.sub(r"\s+", " ", str(sig.get("reason") or "")).strip()[:110]
                    bits.append(f"{name}={direction}" + (f"（{reason}）" if reason else ""))
                    if not latest and sig.get("data_to"):
                        latest = _fmt_time(sig.get("data_to"))
                if bits:
                    lines.append(
                        f"策略訊號 {symbol}" + (f"（{sid}）" if sid else "") + "：" + "；".join(bits)
                        + (f"｜資料時間 {latest}" if latest else "")
                    )
                    _add_source(sources, {"label": f"策略訊號 {symbol}{'／' + sid if sid else ''}", "kind": "data", "tab": "策略"})
                    any_ok = True
            except Exception:
                pass
        if any_ok:
            covered.add("signals")

    if intents.get("analysis") and symbols:
        for symbol in symbols[:2]:
            try:
                data = await asyncio.to_thread(_analysis_summary, symbol, "1d", 120)
                parts: list[str] = []
                if data.get("summary"):
                    parts.append(re.sub(r"\s+", " ", str(data["summary"])).strip()[:120])
                for item in (data.get("conclusions") or [])[:5]:
                    if isinstance(item, dict):
                        text = re.sub(r"\s+", " ", str(item.get("text") or "")).strip()[:110]
                        parts.append(f"{item.get('topic') or '面向'} {item.get('stance') or ''}：{text}")
                if parts:
                    lines.append(
                        f"技術分析 {data.get('symbol') or symbol} {data.get('name') or ''}（{data.get('interval') or '1d'}，"
                        f"{data.get('bars_used') or '—'} 根，資料 {_fmt_time(data.get('data_to'))}）：" + "；".join(parts)
                    )
                    _add_source(sources, {"label": f"技術分析 {data.get('symbol') or symbol}（{data.get('interval') or '1d'}）", "kind": "data", "tab": "分析"})
                    covered.add("analysis")
            except Exception:
                pass

    if intents.get("fundamentals") and symbols:
        for symbol in symbols[:2]:
            try:
                data = await asyncio.to_thread(_fundamentals_summary, symbol)
                f = data.get("fundamentals") or {}
                peer = data.get("peer_summary") or {}
                lines.append(
                    f"基本面 {data.get('symbol') or symbol}（{data.get('market_label') or data.get('market') or '—'}）："
                    f"本益比 {_num_text(f.get('pe'))}（同市場中位數 {_num_text(peer.get('median_pe'))}，{peer.get('count') or '—'} 檔）｜"
                    f"殖利率 {_num_text(f.get('dividend_yield'))}%（中位數 {_num_text(peer.get('median_dividend_yield'))}%）｜"
                    f"淨值比 {_num_text(f.get('pb'))}｜資料 {f.get('as_of') or '—'}｜來源 {f.get('source') or peer.get('source') or '—'}"
                )
                mr = data.get("monthly_revenue_latest") or {}
                if mr:
                    cum = (
                        f"，累計年增 {_num_text(mr.get('cum_yoy_pct'))}%"
                        if mr.get("cum_yoy_pct") is not None
                        else ""
                    )
                    lines.append(
                        f"月營收 {mr.get('period') or '—'}：{_num_text(mr.get('revenue_billion'))} 億"
                        f"（月增 {_num_text(mr.get('mom_pct'))}%、年增 {_num_text(mr.get('yoy_pct'))}%{cum}）"
                    )
                fin = data.get("financials_latest") or {}
                if fin:
                    lines.append(
                        f"季報 {fin.get('period_label') or fin.get('period') or '—'}："
                        f"EPS {_num_text(fin.get('eps'))}｜毛利率 {_num_text(fin.get('gross_margin_pct'))}%｜"
                        f"營益率 {_num_text(fin.get('operating_margin_pct'))}%｜淨利率 {_num_text(fin.get('net_margin_pct'))}%｜"
                        f"年化 ROE {_num_text(fin.get('roe_annualized_pct'))}%｜負債比 {_num_text(fin.get('debt_ratio_pct'))}%"
                    )
                _add_source(sources, {"label": f"基本面 {data.get('symbol') or symbol}", "kind": "data", "tab": "策略"})
                covered.add("fundamentals")
            except Exception:
                pass

    if intents.get("backtest") and symbols:
        symbol = symbols[0]
        sid = next((s for s in strategy_ids if s != "rebalance_allocation"), "") or "sma_cross"
        if sid:
            try:
                data = await asyncio.to_thread(_backtest_summary, symbol, sid, 400)
                lines.append(
                    f"回測 {data.get('symbol') or symbol}／{sid}（{data.get('bars_used') or '—'} 根，"
                    f"{_fmt_time(data.get('data_from'))}～{_fmt_time(data.get('data_to'))}）："
                    f"總報酬 {_ratio_pct(data.get('total_return'))}｜CAGR {_ratio_pct(data.get('cagr'))}｜"
                    f"Sharpe {_num_text(data.get('sharpe'))}｜Sortino {_num_text(data.get('sortino'))}｜"
                    f"最大回撤 {_ratio_pct(data.get('max_drawdown'))}｜交易 {data.get('trade_count') or 0} 筆｜"
                    f"勝率 {_ratio_pct(data.get('win_rate'), signed=False)}｜狀態 {data.get('status') or '—'}"
                    + (f"｜{data.get('reason')}" if data.get("reason") else "")
                    + "（未計手續費與滑價）"
                )
                _add_source(sources, {"label": f"回測 {data.get('symbol') or symbol}／{sid}", "kind": "data", "tab": "策略"})
                covered.add("backtest")
            except Exception:
                pass

    if intents.get("tutorial") and symbols and strategy_ids:
        sid = next((s for s in strategy_ids if s != "rebalance_allocation"), strategy_ids[0])
        target = "PORTFOLIO" if sid == "rebalance_allocation" else symbols[0]
        try:
            data = await asyncio.to_thread(_tutorial_summary, target, sid)
            steps: list[str] = []
            for step in (data.get("steps") or [])[:6]:
                if isinstance(step, dict):
                    title = str(step.get("title") or "").strip()
                    body = re.sub(r"\s+", " ", str(step.get("body") or "")).strip()[:100]
                    if title or body:
                        steps.append(f"{title}：{body}" if title else body)
            if steps:
                lines.append(
                    f"策略教學 {target}／{sid}（{data.get('name') or sid}，難度 {data.get('difficulty') or '—'}，"
                    f"風險 {data.get('risk_level') or '—'}）：" + "；".join(steps)
                )
                _add_source(sources, {"label": f"教學 {data.get('name') or sid}", "kind": "strategy", "tab": "教學"})
                covered.add("tutorial")
        except Exception:
            pass

    if intents.get("news"):
        market = _news_market(message, symbols)
        try:
            news = await asyncio.to_thread(_news_summary, market, 5)
            titles = []
            for item in (news.get("items") or [])[:5]:
                title = re.sub(r"\s+", " ", str(item.get("title") or "")).strip()[:80]
                if title:
                    titles.append(f"{item.get('source') or '—'}：{title}")
            lines.append(
                ("美股新聞：" if market == "us" else "台股新聞：")
                + ("；".join(titles) if titles else "目前本機快取沒有新聞資料")
            )
            _add_source(sources, {"label": "美股新聞" if market == "us" else "台股新聞", "kind": "data", "tab": "新聞"})
            covered.add("news")
        except Exception:
            pass

    if intents.get("events"):
        topic = _event_topic(low)
        try:
            world = await asyncio.to_thread(_world_summary, topic, 40)
            top = "、".join(f"{c.get('country_name')} {c.get('count')}" for c in (world.get("top_countries") or [])[:5])
            keywords = []
            for item in (world.get("keywords") or [])[:6]:
                keyword = item.get("keyword") if isinstance(item, dict) else item
                if keyword:
                    keywords.append(str(keyword))
            headlines = []
            for item in (world.get("headlines") or [])[:3]:
                if isinstance(item, dict):
                    title = str(item.get("title") or item.get("headline") or "").strip()
                else:
                    title = str(item).strip()
                if title:
                    headlines.append(title[:80])
            line = f"全球事件（{topic}）：{world.get('count') or 0} 筆；熱點國家 {top or '—'}"
            if keywords:
                line += "；關鍵詞 " + "、".join(keywords)
            if headlines:
                line += "；標題：" + "；".join(headlines)
            lines.append(line)
            _add_source(sources, {"label": f"全球事件 {topic}", "kind": "data", "tab": "事件"})
            covered.add("events")
        except Exception:
            pass

    if intents.get("portfolio"):
        try:
            pf = await asyncio.to_thread(_portfolio_summary)
            weights = []
            for market in (pf.get("markets") or [])[:5]:
                if isinstance(market, dict):
                    label = market.get("label") or market.get("key") or "市場"
                    weights.append(
                        f"{label} 目標 {_ratio_pct(market.get('target_weight'), signed=False)}／目前 {_ratio_pct(market.get('current_weight'), signed=False)}"
                    )
            line = f"資產配置與再平衡：狀態 {pf.get('status')}｜方向 {pf.get('direction')}｜理由 {pf.get('reason')}"
            if weights:
                line += "｜權重：" + "；".join(weights)
            line += f"｜資料期間 {_fmt_time(pf.get('data_from'))}～{_fmt_time(pf.get('data_to'))}"
            lines.append(line)
            _add_source(sources, {"label": "資產配置與再平衡", "kind": "data", "tab": "策略"})
            covered.add("portfolio")
        except Exception:
            pass

    if intents.get("overview"):
        try:
            data = await asyncio.to_thread(_overview_summary)
            market_filter = _overview_market_filter(low)
            markets = [m for m in (data.get("markets") or []) if isinstance(m, dict)]
            if market_filter:
                selected = [m for m in markets if m.get("key") == market_filter]
                if selected:
                    markets = selected
            market_bits = [_overview_market_line(m) for m in markets]
            if market_bits:
                header = "四市場總覽" if len(markets) > 1 else f"{markets[0].get('label') or markets[0].get('key') or '市場'}總覽"
                line = (
                    header
                    + "（更新 "
                    + _fmt_time(data.get("updated_at"))
                    + "）："
                    + "；".join(market_bits)
                )
                if data.get("note"):
                    line += f"｜資料時效：{data.get('note')}"
                lines.append(line)
                _add_source(sources, {"label": "四市場總覽", "kind": "data", "tab": "總覽"})
                covered.add("overview")
        except Exception:
            pass

    if intents.get("screener"):
        market = _screener_market(message)
        try:
            data = await asyncio.to_thread(_screener_summary, market, 6)
            line = _screener_text(data, 5)
            warnings = data.get("warnings") or []
            if warnings:
                line += "｜提醒 " + " ".join(str(w) for w in warnings[:2])
            lines.append(line)
            _add_source(
                sources,
                {"label": f"機會雷達（{_screener_market_label(market)}）", "kind": "data", "tab": "策略"},
            )
            covered.add("screener")
        except Exception:
            pass

    return "\n".join(lines), sources, covered


def _select_tools(intents: dict[str, bool], covered: set[str]) -> list[dict]:
    needed: list[str] = []
    for intent, enabled in intents.items():
        if not enabled or intent in covered:
            continue
        for name in TOOL_BY_INTENT.get(intent, ()):
            if name not in needed:
                needed.append(name)
    if not needed:
        return []
    by_name = {spec["function"]["name"]: spec for spec in TOOL_SPECS}
    return [by_name[name] for name in needed if name in by_name]


def _system_prompt(
    knowledge: list[KBEntry],
    live_context: str,
    page_context: dict | None,
    tools_enabled: bool,
) -> str:
    strategy_index = "、".join(f"{s.id}={s.name_zh}" for s in STRATEGIES)
    parts = [
        "你是「股鰾」專案內建的諮詢代理，只根據本專案提供的策略知識、預載資料與查詢工具回答問題。",
        "規則：",
        "1. 使用繁體中文，先給結論再看細節，回答精簡（通常 150–400 字），不要編造專案沒有的資料或數字。",
        "2. 下方【專案知識】、【預載即時資料】與工具回傳的資料才是事實來源；若資料不足或查詢失敗，直接說明查不到及原因，不要猜。",
        "3. 【預載即時資料】已由本機查詢預先取得；若足以回答就直接使用，不要重複查詢相同資料。只有資料不足時才呼叫必要工具。若使用者問的是整體市場／今日行情且未指定個股，請依市場總覽（含四大市場風向球、漲跌家數、領漲領跌）回答，不要只回答目前畫面標的。",
        "4. 提到資料時間與延遲：台股盤中約 3–5 秒延遲、美股是 yfinance 每日收盤非即時、加密貨幣即時；若資料 delayed 要提醒。",
        "5. 每次回答最後固定附一句：「" + DISCLAIMER + "」",
        "6. 不要提供下單指令或保證獲利；不要把這個助理說成投顧。",
        f"7. 專案可用策略：{strategy_index}。",
    ]
    if tools_enabled:
        parts.append("8. 本輪可視需要呼叫工具，但最多 1–2 次；下方預載資料已足夠時不要呼叫。")
    else:
        parts.append("8. 本輪已預載處理此問題所需的資料，不提供查詢工具；直接依下方資料回答，不要假裝呼叫工具或編造即時數字。若仍缺資料，請明確告知並建議補上代號或查看對應分頁。")
    parts.append("9. 不要在正文另列參考來源清單（數字旁仍要寫資料時間）；系統會自動附來源標籤。")
    if isinstance(page_context, dict) and (page_context.get("symbol") or page_context.get("tab")):
        bits = []
        if page_context.get("symbol"):
            bits.append(f"標的 {page_context['symbol']}")
        if page_context.get("market"):
            bits.append(f"市場 {page_context['market']}")
        if page_context.get("tab"):
            bits.append(f"分頁 {page_context['tab']}")
        parts.append("【使用者目前畫面】" + "、".join(bits))
    if live_context:
        parts.append("【預載即時資料】\n" + live_context)
    if knowledge:
        chunks = []
        for entry in knowledge:
            chunks.append(f"### {entry['title']}\n{entry['text'][:1400]}")
        parts.append("【專案知識】\n" + "\n\n".join(chunks))
    return "\n\n".join(parts)


def _normalize_history(history) -> list[dict]:
    out: list[dict] = []
    if not isinstance(history, list):
        return out
    for item in history[-MAX_HISTORY_MESSAGES:]:
        if not isinstance(item, dict):
            continue
        role = item.get("role")
        content = item.get("content")
        if role in ("user", "assistant") and isinstance(content, str):
            cleaned = content.strip().replace(DISCLAIMER, "").strip()
            if cleaned:
                limit = 700 if role == "user" else 1200
                out.append({"role": role, "content": cleaned[:limit]})
    return out


def _parse_tool_arguments(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, str) or not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


async def _run_llm_chat(
    candidate: dict,
    system_prompt: str,
    history: list[dict],
    message: str,
    *,
    timeout: float,
    tools: list[dict] | None = None,
) -> dict:
    messages: list[dict] = [{"role": "system", "content": system_prompt}]
    messages.extend(history)
    messages.append({"role": "user", "content": message})
    sources: list[dict] = []
    tool_trace: list[dict] = []
    notices: list[str] = []
    tools_enabled = bool(tools)
    final_text = ""

    for step in range(MAX_TOOL_STEPS):
        active_tools = tools if tools_enabled else None
        try:
            reply = await _chat_completion(
                candidate,
                messages,
                tools=active_tools,
                timeout=timeout,
                max_tokens=CHAT_MAX_TOKENS,
            )
        except AgentError as exc:
            if tools_enabled and exc.status in (400, 422):
                tools_enabled = False
                notices.append("此模型不支援工具呼叫，已改用預載資料回答。")
                reply = await _chat_completion(
                    candidate,
                    messages,
                    tools=None,
                    timeout=timeout,
                    max_tokens=CHAT_MAX_TOKENS,
                )
            else:
                raise
        content = _content_text(reply.get("content")).strip()
        tool_calls = reply.get("tool_calls") if isinstance(reply.get("tool_calls"), list) else []
        if not tool_calls and not content and step == 0:
            # 推理模型可能在 900 token 內把額度全用在 reasoning，空回答時加長一次預算重試
            reply = await _chat_completion(
                candidate,
                messages,
                tools=active_tools,
                timeout=timeout,
                max_tokens=CHAT_MAX_TOKENS * 2,
            )
            content = _content_text(reply.get("content")).strip()
            tool_calls = reply.get("tool_calls") if isinstance(reply.get("tool_calls"), list) else []
        if not tool_calls:
            final_text = content
            break
        assistant_msg: dict = {"role": "assistant", "content": content or ""}
        assistant_msg["tool_calls"] = tool_calls
        messages.append(assistant_msg)
        for call in tool_calls:
            if not isinstance(call, dict):
                continue
            fn = call.get("function") if isinstance(call.get("function"), dict) else {}
            name = str(fn.get("name") or "")
            args = _parse_tool_arguments(fn.get("arguments"))
            data, source = await _execute_tool(name, args)
            ok = not (isinstance(data, dict) and "error" in data)
            if source and all(s.get("label") != source.get("label") for s in sources):
                sources.append(source)
            tool_trace.append(
                {
                    "name": name,
                    "args": args,
                    "ok": ok,
                    "summary": "成功" if ok else str(data.get("error") if isinstance(data, dict) else "失敗"),
                }
            )
            try:
                payload_text = json.dumps(data, ensure_ascii=False, default=str)
            except (TypeError, ValueError):
                payload_text = json.dumps({"error": "查詢結果無法序列化"}, ensure_ascii=False)
            if len(payload_text) > TOOL_RESULT_CHARS:
                payload_text = payload_text[:TOOL_RESULT_CHARS] + "…（已截斷）"
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": str(call.get("id") or f"call_{step}"),
                    "name": name,
                    "content": payload_text,
                }
            )
        if content:
            final_text = content
    if not final_text:
        raise AgentError("provider_error", "模型服務回傳空白回答")
    return {
        "answer": final_text,
        "tool_calls": tool_trace,
        "sources": sources,
        "notice": " ".join(notices) if notices else None,
    }


def _fmt_num(value, digits: int = 2) -> str:
    try:
        return f"{float(value):,.{digits}f}"
    except (TypeError, ValueError):
        return "—"


def _fmt_time(ts) -> str:
    if not ts:
        return "—"
    try:
        number = float(ts)
    except (TypeError, ValueError):
        return str(ts)
    if number > 1e12:
        number /= 1000
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(number))


async def _builtin_answer(message: str, symbols: list[str], strategy_ids: list[str], context: dict | None) -> dict:
    lowered = message.lower()
    sources: list[dict] = []
    sections: list[str] = []
    knowledge = _retrieve(message, strategy_ids, max_entries=3)
    ctx_symbol = ""
    if isinstance(context, dict) and context.get("symbol"):
        ctx_symbol = str(context["symbol"]).strip().upper()

    wants_quote = any(
        k in lowered
        for k in ("價格", "股價", "報價", "現價", "多少", "漲跌", "漲幅", "跌幅", "收盤", "行情", "走勢", "price", "quote")
    )
    wants_news = any(k in lowered for k in ("新聞", "頭條", "news"))
    wants_events = any(k in lowered for k in ("事件", "地緣", "全球", "gdelt"))
    wants_fund = any(k in lowered for k in ("基本面", "本益比", "殖利率", "淨值比", "股息")) or bool(
        re.search(r"(?<![a-z])(pe|pb)(?![a-z])", lowered)
    )
    wants_portfolio = "rebalance_allocation" in strategy_ids or any(k in lowered for k in ("再平衡", "資產配置", "權重", "偏離"))
    wants_signal = any(k in lowered for k in ("訊號", "持倉", "進場", "出場", "該買", "可以買", "signal"))
    wants_screener = _screener_hint(lowered)
    ctx_ref = any(k in lowered for k in _CTX_REF)
    broad_market = _is_broad_market_query(lowered)

    # 沒明講標的時，只有「這檔」或明確詢價才套用目前畫面標的，避免一般問答或大盤行情被單一標的帶偏
    primary_symbol = symbols[0] if symbols else ""
    if not primary_symbol and ctx_symbol:
        now_ref = any(k in lowered for k in ("現在", "目前", "當前"))
        if ctx_ref or (not broad_market and now_ref and wants_quote):
            primary_symbol = ctx_symbol
    wants_overview = any(k in lowered for k in _OVERVIEW_HINTS) or (
        not primary_symbol
        and not ctx_ref
        and not wants_news
        and not wants_events
        and not wants_portfolio
        and not wants_screener
        and (
            any(k in lowered for k in _OVERVIEW_SUBJECTS)
            or any(k in lowered for k in _BROAD_MARKET_HINTS)
        )
    )

    if primary_symbol and wants_quote:
        try:
            await _ensure_symbol_data(primary_symbol, need_candles=False)
            q = await asyncio.to_thread(_quote_any, primary_symbol)
            sections.append(
                f"**{q.get('symbol')} {q.get('name') or ''}**\n"
                f"・價格：{_fmt_num(q.get('price'))}（{_fmt_num(q.get('change'))}，{_fmt_num(q.get('change_pct'))}%）\n"
                f"・資料時間：{q.get('as_of') or _fmt_time(q.get('ts'))}；來源：{q.get('source') or '—'}\n"
                f"・市場：{q.get('market_label') or q.get('market') or '—'}{'（延遲資料）' if q.get('delayed') else ''}"
                + (f"\n・提醒：{q.get('note')}" if q.get("note") else "")
            )
            sources.append({"label": f"報價 {q.get('symbol')} {q.get('name') or ''}".strip(), "kind": "data", "tab": "報價"})
        except Exception as exc:
            sections.append(f"目前查不到 {primary_symbol} 的報價：{getattr(exc, 'message', str(exc))}")

    if wants_overview:
        try:
            data = await asyncio.to_thread(_overview_summary)
            market_filter = _overview_market_filter(lowered)
            markets = [m for m in (data.get("markets") or []) if isinstance(m, dict)]
            if market_filter:
                selected = [m for m in markets if m.get("key") == market_filter]
                if selected:
                    markets = selected
            lines = [
                f"**市場總覽**\n・更新時間：{_fmt_time(data.get('updated_at'))}",
            ]
            for market in markets:
                lines.append("・" + _overview_market_line(market))
            if data.get("note"):
                lines.append(f"・資料時效：{data.get('note')}")
            lines.append("・總覽為觀察市場廣度與資金方向的入口，個股細節請補上代號查詢。")
            sections.append("\n".join(lines))
            sources.append({"label": "四市場總覽", "kind": "data", "tab": "總覽"})
        except Exception as exc:
            sections.append(f"市場總覽查詢失敗：{getattr(exc, 'message', str(exc))}")

    if wants_portfolio:
        try:
            pf = await asyncio.to_thread(_portfolio_summary)
            lines = [
                f"**資產配置與再平衡**\n・狀態：{pf.get('status')}（方向 {pf.get('direction')}）\n・理由：{pf.get('reason')}",
                f"・資料期間：{_fmt_time(pf.get('data_from'))} ～ {_fmt_time(pf.get('data_to'))}（{pf.get('bars_used')} 根日線）",
            ]
            markets = pf.get("markets") or []
            if isinstance(markets, list) and markets:
                bits = []
                for m in markets[:6]:
                    if isinstance(m, dict):
                        label = m.get("label") or m.get("key") or "市場"
                        target = m.get("target_weight")
                        current = m.get("current_weight")
                        bits.append(f"{label} 目標 {target}／目前 {current}")
                if bits:
                    lines.append("・權重：" + "；".join(bits))
            sections.append("\n".join(lines))
            sources.append({"label": "資產配置與再平衡", "kind": "data", "tab": "策略"})
        except Exception as exc:
            sections.append(f"目前查不到配置資料：{getattr(exc, 'message', str(exc))}")

    if wants_screener:
        market = _screener_market(message)
        label = _screener_market_label(market)
        try:
            data = await asyncio.to_thread(_screener_summary, market, 5)
            items = data.get("items") or []
            lines = [
                f"**機會雷達（{label}）**\n"
                f"・規則式多因子評分（趨勢 30%／動能 30%／量能 15%／風險 15%／基本面 10%），"
                f"共 {data.get('total') if data.get('total') is not None else '—'} 檔，依分數排序前 {len(items)} 檔："
            ]
            factor_names = {"trend": "趨勢", "momentum": "動能", "volume": "量能", "risk": "風險", "fundamentals": "基本面"}
            for idx, item in enumerate(items, 1):
                factors = item.get("factors") or {}
                factor_bits = [
                    f"{factor_names[key]} {_num_text(factors.get(key), 0)}"
                    for key in ("trend", "momentum", "volume", "risk", "fundamentals")
                    if factors.get(key) is not None
                ]
                bits = [
                    f"{item.get('rank') or idx}. {item.get('name') or item.get('symbol')}"
                    f"（{item.get('symbol')}｜{item.get('market_label') or item.get('market') or '—'}）"
                    f"分數 {_num_text(item.get('score'), 1)}｜{item.get('setup') or '—'}",
                ]
                if factor_bits:
                    bits.append("因子 " + "／".join(factor_bits))
                if item.get("highlights"):
                    bits.append("亮點 " + "、".join(str(x) for x in (item.get("highlights") or [])[:2]))
                if item.get("risk_flags"):
                    bits.append("風險 " + "、".join(str(x) for x in (item.get("risk_flags") or [])[:2]))
                lines.append("・" + "｜".join(bits))
            warnings = data.get("warnings") or []
            if warnings:
                lines.append("・提醒：" + " ".join(str(w) for w in warnings[:2]))
            lines.append("・分數為規則式研究排名，非投資建議；缺資料的因子不計入並重新歸一化。")
            sections.append("\n".join(lines))
            sources.append({"label": f"機會雷達（{label}）", "kind": "data", "tab": "策略"})
        except Exception as exc:
            sections.append(f"機會雷達查詢失敗：{getattr(exc, 'message', str(exc))}")

    if primary_symbol and (wants_signal or (strategy_ids and not wants_quote)):
        sid = strategy_ids[0] if strategy_ids else ""
        try:
            if _is_index(primary_symbol) and sid != "rebalance_allocation":
                raise ValueError("指數不提供個股策略訊號")
            data = await asyncio.to_thread(_signals_summary, primary_symbol, sid)
            for sig in data.get("signals", [])[:3]:
                sections.append(
                    f"**{sig.get('name') or sig.get('strategy')}（{primary_symbol}）**\n"
                    f"・方向：{sig.get('direction') or sig.get('status')}\n"
                    f"・理由：{sig.get('reason')}\n"
                    f"・資料時間：{_fmt_time(sig.get('data_to'))}"
                )
            sources.append({"label": f"策略訊號 {primary_symbol}{'／' + sid if sid else ''}", "kind": "data", "tab": "策略"})
        except Exception:
            pass

    if primary_symbol and wants_fund:
        try:
            data = await asyncio.to_thread(_fundamentals_summary, primary_symbol)
            f = data.get("fundamentals") or {}
            peer = data.get("peer_summary") or {}
            extra = ""
            mr = data.get("monthly_revenue_latest") or {}
            if mr:
                extra += (
                    f"\n・月營收 {mr.get('period') or '—'}：{mr.get('revenue_billion')} 億"
                    f"（月增 {mr.get('mom_pct')}%、年增 {mr.get('yoy_pct')}%"
                    + (
                        f"、累計年增 {mr.get('cum_yoy_pct')}%"
                        if mr.get("cum_yoy_pct") is not None
                        else ""
                    )
                    + f"）｜來源：{mr.get('source')}"
                )
            fin = data.get("financials_latest") or {}
            if fin:
                extra += (
                    f"\n・季報 {fin.get('period_label') or fin.get('period') or '—'}："
                    f"營收 {fin.get('revenue_billion')} 億｜毛利率 {fin.get('gross_margin_pct')}%｜"
                    f"營益率 {fin.get('operating_margin_pct')}%｜淨利率 {fin.get('net_margin_pct')}%｜"
                    f"EPS {fin.get('eps')}｜年化 ROE {fin.get('roe_annualized_pct')}%｜"
                    f"負債比 {fin.get('debt_ratio_pct')}%｜每股淨值 {fin.get('book_value_per_share')}"
                    f"｜來源：{fin.get('source')}"
                )
            sections.append(
                f"**{data.get('symbol')} 基本面**\n"
                f"・本益比：{f.get('pe')}（同市場中位數 {peer.get('median_pe')}）\n"
                f"・殖利率：{f.get('dividend_yield')}%（中位數 {peer.get('median_dividend_yield')}%）\n"
                f"・淨值比：{f.get('pb')}｜資料日期：{f.get('as_of')}｜來源：{f.get('source')}"
                + extra
            )
            sources.append({"label": f"基本面 {data.get('symbol')}", "kind": "data", "tab": "策略"})
        except Exception as exc:
            sections.append(f"目前查不到 {primary_symbol} 的基本面：{getattr(exc, 'message', str(exc))}")

    if wants_news:
        market = "tw"
        if primary_symbol:
            cfg = load_symbols()
            if any(primary_symbol.upper() == str(x.get("code") or "").upper() for x in cfg.get("us", [])):
                market = "us"
        elif any(k in lowered for k in ("美股", "美國", "nasdaq", "s&p", "道瓊", "那斯達克")):
            market = "us"
        try:
            news = await asyncio.to_thread(_news_summary, market, 5)
            lines = [f"**{'美股' if market == 'us' else '台股'}最新新聞**"]
            for item in news.get("items", [])[:5]:
                lines.append(f"・{_fmt_time(item.get('published_at'))}｜{item.get('source') or '—'}：{item.get('title')}")
            if len(lines) == 1:
                lines.append("目前本機快取沒有新聞資料。")
            sections.append("\n".join(lines))
            sources.append({"label": "美股新聞" if market == "us" else "台股新聞", "kind": "data", "tab": "新聞"})
        except Exception as exc:
            sections.append(f"新聞查詢失敗：{getattr(exc, 'message', str(exc))}")

    if wants_events:
        try:
            world = await asyncio.to_thread(_world_summary, "economy", 40)
            top = "、".join(f"{c.get('country_name')} {c.get('count')}" for c in world.get("top_countries", [])[:5])
            lines = [
                f"**全球事件摘要（economy）**\n・事件筆數：{world.get('count')}｜熱點國家：{top or '—'}",
            ]
            for h in (world.get("headlines") or [])[:5]:
                if isinstance(h, dict):
                    lines.append(f"・{h.get('title') or h.get('headline') or h}")
                elif isinstance(h, str):
                    lines.append(f"・{h}")
            sections.append("\n".join(lines))
            sources.append({"label": "全球事件 economy", "kind": "data", "tab": "事件"})
        except Exception as exc:
            sections.append(f"事件查詢失敗：{getattr(exc, 'message', str(exc))}")

    if not sections and knowledge:
        for entry in knowledge[:2]:
            lines = entry["text"].split("\n")
            body = "\n".join(lines[:13])
            sections.append(f"**{entry['title']}**\n{body}")
            sources.append({"label": entry["title"], "kind": entry["kind"], "tab": entry["tab"]})

    if not sections:
        sections.append(
            "我可以回答這套專案怎麼用、資料來源與延遲、10 個策略的規則與風險、回測解讀、資產配置，以及台股／美股／加密貨幣／黃金的報價、訊號、新聞與事件。\n"
            "請試著輸入完整問題，例如「台積電現在價格多少？」「均線交叉策略怎麼看？」「為什麼美股不是即時資料？」"
        )
    if not sources:
        _add_source(sources, FALLBACK_SOURCE)
    answer = "\n\n".join(sections) + f"\n\n{DISCLAIMER}"
    return {
        "answer": answer,
        "tool_calls": [],
        "sources": sources,
        "notice": "目前使用內建知識模式（未設定模型或免費模型端點暫時無法使用）。在右下角 AI 諮詢視窗點「模型」可選免費雲端 API 或填入自己的 API Key，就能用自然語言追問。",
    }


async def _resolve_chat_candidates(cfg: dict) -> tuple[list[dict], str]:
    """回傳 (候選清單, 模式)。auto/free/local 時只回活著的免費端點。"""
    provider = cfg.get("provider") or "auto"
    if provider in ("auto", "free", "local"):
        return await _discover_free(scope=provider, force=False), "auto"
    return await _explicit_candidates(cfg), "explicit"


def _cache_get(key: tuple) -> dict | None:
    item = _CHAT_CACHE.get(key)
    if not item:
        return None
    stored_at, payload = item
    if time.monotonic() - stored_at > CHAT_CACHE_TTL:
        _CHAT_CACHE.pop(key, None)
        return None
    _CHAT_CACHE.move_to_end(key)
    return {
        **payload,
        "sources": [dict(s) for s in payload.get("sources") or []],
        "tool_calls": [dict(t) for t in payload.get("tool_calls") or []],
        "computed_at": int(time.time() * 1000),
    }


def _cache_put(key: tuple, payload: dict) -> None:
    _CHAT_CACHE[key] = (time.monotonic(), {**payload, "sources": [dict(s) for s in payload.get("sources") or []], "tool_calls": []})
    _CHAT_CACHE.move_to_end(key)
    while len(_CHAT_CACHE) > CHAT_CACHE_MAX:
        _CHAT_CACHE.popitem(last=False)


async def generate_text(
    system_prompt: str,
    user_prompt: str,
    *,
    timeout: float = 60.0,
    max_tokens: int = 1600,
) -> dict:
    """固定格式任務（例如每日日報）直接呼叫模型，失敗時丟 AgentError、不退回內建知識。"""
    cfg = _effective_config()
    provider = cfg.get("provider") or "auto"
    try:
        candidates, mode = await _resolve_chat_candidates(cfg)
    except AgentError:
        if provider in ("auto", "free", "local"):
            raise AgentError("provider_unreachable", "目前沒有可用的免費模型端點")
        raise
    attempts = _auto_attempts(candidates) if mode == "auto" else candidates[:1]
    if not attempts:
        raise AgentError("provider_timeout", "免費模型端點剛剛限流或逾時，暫時無法產生")
    errors: list[str] = []
    for candidate in attempts:
        wait = (
            AUTO_LOCAL_TIMEOUT
            if mode == "auto" and _is_local_candidate(candidate)
            else (max(timeout, 55.0) if mode == "auto" else timeout)
        )
        try:
            reply = await _chat_completion(
                candidate,
                [
                    {"role": "system", "content": system_prompt},
                    {"role": "user", "content": user_prompt},
                ],
                timeout=wait,
                max_tokens=max_tokens,
            )
            answer = _content_text(reply.get("content")).strip()
            if not answer:
                raise AgentError("provider_error", "模型服務回傳空白回答")
            _mark_success(candidate)
            return {
                "answer": answer,
                "engine": "llm",
                "provider": candidate.get("provider"),
                "model": candidate.get("model"),
                "label": candidate.get("label") or candidate.get("model") or "LLM",
            }
        except AgentError as exc:
            if mode == "auto":
                _mark_failure(candidate, exc)
            errors.append(f"{candidate.get('label')}：{exc.message}")
            if mode != "auto":
                raise
    raise AgentError("provider_unreachable", "；".join(errors)[:400] or "模型服務暫時不可用")


async def chat(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise AgentError("invalid_argument", "請求必須是 JSON 物件")
    message = str(payload.get("message") or "").strip()
    if not message:
        raise AgentError("invalid_argument", "請輸入問題")
    if len(message) > MAX_MESSAGE_CHARS:
        raise AgentError("invalid_argument", f"問題過長（上限 {MAX_MESSAGE_CHARS} 字）")
    context = payload.get("context") if isinstance(payload.get("context"), dict) else None
    raw_history = _normalize_history(payload.get("history"))

    explicit_symbols = detect_symbols(message)
    strategy_ids = detect_strategies(message)
    rule_only = _is_rule_question(message, strategy_ids)
    symbols = _resolve_target_symbols(message, explicit_symbols, rule_only, context)
    intents = _detect_live_intents(message, symbols, strategy_ids, rule_only)

    knowledge = _retrieve(message, strategy_ids, max_entries=KB_MAX_ENTRIES)
    live_context, prefetch_sources, covered = await _prefetch_context(message, symbols, strategy_ids, intents)
    tools = _select_tools(intents, covered)
    cacheable = not live_context and not tools and not symbols
    cache_key = (
        "kb",
        message,
        tuple((h["role"], h["content"]) for h in raw_history),
        tuple(entry["title"] for entry in knowledge),
    ) if cacheable else None
    if cache_key:
        cached = _cache_get(cache_key)
        if cached:
            return cached

    cfg = _effective_config()
    provider = cfg.get("provider") or "auto"
    candidates: list[dict] = []
    note = ""
    try:
        candidates, mode = await _resolve_chat_candidates(cfg)
    except AgentError as exc:
        if provider in ("auto", "free", "local"):
            candidates, mode = [], "auto"
            note = exc.message
        else:
            raise

    if candidates:
        attempts = _auto_attempts(candidates) if mode == "auto" else candidates[:1]
        if not attempts:
            note = "免費模型端點剛剛限流或逾時，暫時改用內建知識模式（稍後會自動重試）。"
        errors: list[str] = []
        for index, candidate in enumerate(attempts):
            system_prompt = _system_prompt(knowledge, live_context, context, tools_enabled=bool(tools))
            try:
                if mode == "auto":
                    timeout = AUTO_LOCAL_TIMEOUT if _is_local_candidate(candidate) else AUTO_REMOTE_TIMEOUT
                else:
                    timeout = 90.0
                result = await _run_llm_chat(
                    candidate,
                    system_prompt,
                    raw_history,
                    message,
                    timeout=timeout,
                    tools=tools or None,
                )
                _mark_success(candidate)
                answer = result["answer"].rstrip()
                if DISCLAIMER not in answer:
                    answer = answer + f"\n\n{DISCLAIMER}"
                sources: list[dict] = []
                for src in prefetch_sources:
                    _add_source(sources, src)
                for src in result.get("sources") or []:
                    _add_source(sources, src)
                for entry in knowledge:
                    _add_source(sources, _source_for_entry(entry))
                if not sources:
                    _add_source(sources, FALLBACK_SOURCE)
                response = {
                    "answer": answer,
                    "engine": "llm",
                    "provider": candidate.get("provider"),
                    "model": candidate.get("model"),
                    "label": candidate.get("label"),
                    "sources": sources,
                    "tool_calls": result.get("tool_calls") or [],
                    "notice": result.get("notice") or (note or None),
                    "disclaimer": DISCLAIMER,
                    "computed_at": int(time.time() * 1000),
                }
                if cache_key:
                    _cache_put(cache_key, response)
                return response
            except AgentError as exc:
                if mode == "auto":
                    _mark_failure(candidate, exc)
                errors.append(f"{candidate.get('label')}：{exc.message}")
                if mode != "auto":
                    raise
                # 本機節點共用同一台機器，一台逾時就不再連續等第二台本機
                if _is_local_candidate(candidate) and index + 1 < len(attempts) and _is_local_candidate(attempts[index + 1]):
                    break
        note = "免費模型端點呼叫失敗（" + "；".join(errors)[:300] + "），已改用內建知識模式。"

    builtin = await _builtin_answer(message, symbols, strategy_ids, context)
    builtin_sources = list(builtin.get("sources") or [])
    if not builtin_sources:
        _add_source(builtin_sources, FALLBACK_SOURCE)
    notice_parts = [builtin.get("notice") or ""]
    if note:
        notice_parts.insert(0, note)
    return {
        "answer": builtin["answer"],
        "engine": "builtin",
        "provider": None,
        "model": None,
        "label": "內建知識模式",
        "sources": builtin_sources,
        "tool_calls": [],
        "notice": " ".join(p for p in notice_parts if p) or None,
        "disclaimer": DISCLAIMER,
        "computed_at": int(time.time() * 1000),
    }
