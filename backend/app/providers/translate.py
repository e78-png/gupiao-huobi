"""英翻中三軌，自動降級：Gemini → Google Translate gtx → 本機 Argos CTranslate2。

取自 signal-brief（MIT）的架構：

* **Gemini**：有 ``GEMINI_API_KEY`` 才用，品質最好，吃免費層配額。
* **gtx**：Google Translate 的公開端點，免 key、免下載、零成本。整批
  新聞用 ``§序號§`` 標記串成一次請求，回來再按標記拆回各則。
* **Argos CT2**：本機 int8 模型（約 79MB，首次自動下載），完全離線。
  gtx 挂掉或斷網時的後盾。

前一軌回空的項目會自動掉到下一軌，所以三軌可以並存。
"""
from __future__ import annotations

import asyncio
import os
import re
import zipfile
from pathlib import Path

import httpx

GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.0-flash-lite").strip()
GEMINI_URL = (
    "https://generativelanguage.googleapis.com/v1beta/models/"
    f"{GEMINI_MODEL}:generateContent"
)

GTX_URL = "https://translate.googleapis.com/translate_a/single"
CT2_MODEL_URL = "https://argos-net.com/v1/translate-en_zh-1_9.argosmodel"
CT2_DIR = Path.home() / ".cache" / "guba-market" / "translate-en_zh-1_9"

_UA = {"User-Agent": "Mozilla/5.0 guba-market/1.0"}
_WS = re.compile(r"\s+")
_MARKER = re.compile(r"§(\d+)§")
_CACHE: dict[str, str] = {}
_CJK = re.compile(r"[一-鿿]")


def _mostly_chinese(text: str) -> bool:
    """cn 類別的 feed 本來就是中文，送進 gtx 反而會被攪爛。

    實測「Anthropic盘前強勢」過一輪會變成「人盘前強勢」——英文名詞被吃掉。
    """
    letters = re.sub(r"[^一-鿿A-Za-z]", "", text)
    if not letters:
        return False
    return len(_CJK.findall(text)) / len(letters) > 0.3


# ---------------------------------------------------------------- Gemini

async def _via_gemini(texts: list[str], client: httpx.AsyncClient) -> dict[int, str]:
    out: dict[int, str] = {}
    for i, text in enumerate(texts):
        resp = await client.post(
            GEMINI_URL,
            params={"key": GEMINI_KEY},
            json={
                "contents": [
                    {
                        "parts": [
                            {
                                "text": (
                                    "Translate this English news headline into "
                                    f"Simplified Chinese. Output only the "
                                    f"translation.\n\n{text}"
                                )
                            }
                        ]
                    }
                ]
            },
            timeout=30.0,
        )
        resp.raise_for_status()
        parts = resp.json()["candidates"][0]["content"]["parts"]
        text_out = "".join(p.get("text", "") for p in parts).strip().strip('"')
        if text_out:
            out[i] = text_out
    return out


# ------------------------------------------------------------------ gtx

async def _via_gtx(texts: list[str], client: httpx.AsyncClient) -> dict[int, str]:
    """整批一次請求，用 §序號§ 保留對應關係。"""
    lines = [f"§{i}§ {_WS.sub(' ', t).replace('§', ' ').strip()}" for i, t in enumerate(texts)]
    resp = await client.post(
        GTX_URL,
        params={"client": "gtx", "sl": "en", "tl": "zh-CN", "dt": "t"},
        data={"q": "\n".join(lines)},
        headers=_UA,
        timeout=25.0,
    )
    resp.raise_for_status()
    parsed = resp.json()
    full = "".join(seg[0] for seg in parsed[0] if seg and seg[0])

    out: dict[int, str] = {}
    pieces = _MARKER.split(full)
    for i in range(1, len(pieces) - 1, 2):
        try:
            pos = int(pieces[i])
        except ValueError:
            continue
        value = _WS.sub(" ", pieces[i + 1]).strip()
        if value and 0 <= pos < len(texts):
            out[pos] = value
    return out


# ------------------------------------------------------------- Argos CT2

def _ensure_model() -> Path | None:
    if (CT2_DIR / "model" / "model.bin").exists() and (CT2_DIR / "sentencepiece.model").exists():
        return CT2_DIR

    CT2_DIR.mkdir(parents=True, exist_ok=True)
    archive = CT2_DIR.parent / "translate-en_zh-1_9.argosmodel"
    try:
        with httpx.stream("GET", CT2_MODEL_URL, timeout=180.0, follow_redirects=True) as resp:
            resp.raise_for_status()
            with archive.open("wb") as fh:
                for chunk in resp.iter_bytes(1 << 20):
                    fh.write(chunk)
        with zipfile.ZipFile(archive) as zf:
            zf.extractall(CT2_DIR.parent)
    except Exception:  # noqa: BLE001
        return None
    finally:
        archive.unlink(missing_ok=True)

    if (CT2_DIR / "model" / "model.bin").exists():
        return CT2_DIR
    return None


_translator = None
_translator_tried = False


def _load_translator():
    global _translator, _translator_tried
    if _translator_tried:
        return _translator
    _translator_tried = True
    try:
        import ctranslate2
        import sentencepiece as spm

        model_dir = _ensure_model()
        if model_dir is None:
            return None
        _translator = (
            spm.SentencePieceProcessor(model_file=str(model_dir / "sentencepiece.model")),
            ctranslate2.Translator(
                str(model_dir / "model"),
                device="cpu",
                compute_type="int8",
                inter_threads=4,
                intra_threads=1,
            ),
        )
    except Exception:  # noqa: BLE001
        _translator = None
    return _translator


def _via_argos_sync(texts: list[str]) -> dict[int, str]:
    loaded = _load_translator()
    if loaded is None:
        return {}
    sp, translator = loaded

    encoded: list[list[str]] = []
    owners: list[int] = []
    for i, text in enumerate(texts):
        clean = _WS.sub(" ", text).strip()
        if not clean:
            continue
        encoded.append(sp.encode(clean, out_type=str))
        owners.append(i)
    if not encoded:
        return {}

    results = translator.translate_batch(
        encoded, max_batch_size=64, beam_size=2, max_decoding_length=128
    )
    out: dict[int, str] = {}
    for owner, res in zip(owners, results):
        if res.hypotheses and res.hypotheses[0]:
            out[owner] = "".join(res.hypotheses[0]).strip()
    return out


async def _via_argos(texts: list[str]) -> dict[int, str]:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(None, _via_argos_sync, texts)


# ------------------------------------------------------------------ 入口

def engine() -> str:
    """實際會用的第一軌，給後端除錯與 meta 用。"""
    if GEMINI_KEY:
        return "gemini"
    return "gtx" if os.environ.get("GUP_NO_GTX", "") != "1" else "argos"


async def translate_many(texts: list[str]) -> list[str | None]:
    """批次翻譯，逐軌降級。回與輸入等長的列表，翻不出來的是 None。"""
    todo = [
        i for i, t in enumerate(texts)
        if _WS.sub(" ", t).strip() and not _mostly_chinese(t)
    ]
    if not todo:
        return [None] * len(texts)

    pending = [i for i in todo if texts[i] not in _CACHE]
    results: dict[int, str] = {}

    tracks = []
    if GEMINI_KEY:
        tracks.append(_via_gemini)
    tracks.append(_via_gtx)
    tracks.append(_via_argos)

    for track in tracks:
        if not pending:
            break
        batch = [texts[i] for i in pending]
        try:
            async with httpx.AsyncClient() as client:
                got = await track(batch, client) if track is not _via_argos else await _via_argos(batch)
        except Exception:  # noqa: BLE001
            continue
        for pos, value in got.items():
            idx = pending[pos]
            results[idx] = value
            _CACHE[texts[idx]] = value
        pending = [i for i in pending if i not in results]

    return [results.get(i) for i in range(len(texts))]