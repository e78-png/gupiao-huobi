"""列出 .venv 內所有套件與其授權（確認全部為 permissive 授權）。

用法：
    python backend/tools/list_licenses.py
"""
from __future__ import annotations

import importlib.metadata as md

rows = []
for dist in sorted(md.distributions(), key=lambda x: (x.metadata["Name"] or "").lower()):
    meta = dist.metadata
    name = (meta["Name"] or "?").strip()
    if not name:
        continue
    expression = (meta.get("License-Expression") or "").strip()
    classifiers = [
        c.split("::")[-1].strip()
        for c in (meta.get_all("Classifier") or [])
        if c.startswith("License")
    ]
    license_name = expression or "; ".join(classifiers) or (meta.get("License") or "").strip()[:40] or "?"
    rows.append(f"{name}=={dist.version} :: {license_name}")

print("\n".join(rows))
print("TOTAL", len(rows))
