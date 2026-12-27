from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

# 從 repo 根目錄執行 unittest discover 時，backend 需在匯入路徑上
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.main import app


class PaperResetSecurityTests(unittest.TestCase):
    def _client(self, host: str = "127.0.0.1") -> TestClient:
        return TestClient(app, client=(host, 50000))

    def test_loopback_reset_accepts_only_cash_fields(self) -> None:
        client = self._client()
        with patch("app.main.paper.reset_account", return_value={"ok": True}) as reset:
            resp = client.post(
                "/api/paper/reset",
                json={"initial_twd": 1000000, "initial_usd": 30000},
            )
        self.assertEqual(resp.status_code, 200)
        reset.assert_called_once_with(
            {"initial_twd": 1000000.0, "initial_usd": 30000.0}
        )

    def test_local_dev_origin_is_allowed(self) -> None:
        client = self._client()
        with patch("app.main.paper.reset_account", return_value={"ok": True}) as reset:
            resp = client.post(
                "/api/paper/reset",
                json={"initial_twd": 50000, "initial_usd": 0},
                headers={"origin": "http://localhost:5173"},
            )
        self.assertEqual(resp.status_code, 200)
        reset.assert_called_once()

    def test_non_loopback_client_is_rejected(self) -> None:
        client = self._client("203.0.113.9")
        with patch("app.main.paper.reset_account") as reset:
            resp = client.post("/api/paper/reset", json={})
        self.assertEqual(resp.status_code, 403)
        reset.assert_not_called()

    def test_external_origin_is_rejected(self) -> None:
        client = self._client()
        with patch("app.main.paper.reset_account") as reset:
            resp = client.post(
                "/api/paper/reset",
                json={},
                headers={"origin": "https://evil.example"},
            )
        self.assertEqual(resp.status_code, 403)
        reset.assert_not_called()

    def test_extra_fields_are_rejected(self) -> None:
        client = self._client()
        with patch("app.main.paper.reset_account") as reset:
            resp = client.post(
                "/api/paper/reset",
                json={"initial_twd": 100000, "initial_usd": 1000, "admin": True},
            )
        self.assertEqual(resp.status_code, 422)
        reset.assert_not_called()

    def test_out_of_range_amounts_are_rejected(self) -> None:
        client = self._client()
        for payload in (
            {"initial_twd": -1, "initial_usd": 0},
            {"initial_twd": 10**12, "initial_usd": 0},
            {"initial_twd": "100000", "initial_usd": 0},
            {"initial_twd": True, "initial_usd": 0},
        ):
            with self.subTest(payload=payload), patch(
                "app.main.paper.reset_account"
            ) as reset:
                resp = client.post("/api/paper/reset", json=payload)
                self.assertEqual(resp.status_code, 422)
                reset.assert_not_called()


if __name__ == "__main__":
    unittest.main()
