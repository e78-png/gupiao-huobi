"""共用 HTTP 連線。

TWSE 的憑證鏈在部分 OpenSSL 版本會因缺少 Subject Key Identifier 被判失敗，
這裡保留一般 CA 驗證，只關閉 X.509 strict 檢查（不放行自簽憑證）。
"""
from __future__ import annotations

import ssl

import httpx

from .config import USER_AGENT


def make_ssl_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    strict = getattr(ssl, "VERIFY_X509_STRICT", 0)
    if strict:
        ctx.verify_flags &= ~strict
    return ctx


def make_client(timeout: float = 20.0) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=timeout,
        verify=make_ssl_context(),
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-TW,zh;q=0.9,en;q=0.8",
        },
        follow_redirects=True,
    )
