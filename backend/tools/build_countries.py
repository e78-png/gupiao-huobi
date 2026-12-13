"""由 Natural Earth 110m 國界 GeoJSON 產生國家中心點對照表（修正版）。

輸出：backend/app/data/countries.json
內容：{ "<ISO2 或 ISO3>": {"name": "…", "lat": …, "lon": …} }

座標取「所有邊界點的外接矩形中心」，比平均點穩定（美國不會被阿拉斯加拉偏）。
Natural Earth 為 public domain，出處記在 docs/LICENSES.md。
"""
from __future__ import annotations

import json
from pathlib import Path

import httpx

SRC = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_admin_0_countries.geojson"
OUT = Path(__file__).resolve().parents[1] / "app" / "data" / "countries.json"
NAMES_OUT = Path(__file__).resolve().parents[1] / "app" / "data" / "country_names.json"

ALIAS = {"UK": "GB", "XK": "XKX"}

# 常見國家的繁中名（其餘用 Natural Earth 英文名）
ZH = {
    "US": "美國", "TW": "台灣", "JP": "日本", "CN": "中國", "HK": "香港", "KR": "南韓",
    "GB": "英國", "DE": "德國", "FR": "法國", "IT": "義大利", "ES": "西班牙", "NL": "荷蘭",
    "CH": "瑞士", "SE": "瑞典", "NO": "挪威", "DK": "丹麥", "FI": "芬蘭", "PL": "波蘭",
    "RU": "俄羅斯", "UA": "烏克蘭", "IN": "印度", "ID": "印尼", "TH": "泰國", "VN": "越南",
    "MY": "馬來西亞", "SG": "新加坡", "PH": "菲律賓", "AU": "澳洲", "NZ": "紐西蘭",
    "CA": "加拿大", "MX": "墨西哥", "BR": "巴西", "AR": "阿根廷", "CL": "智利", "ZA": "南非",
    "SA": "沙烏地阿拉伯", "AE": "阿拉伯聯合大公國", "IL": "以色列", "TR": "土耳其", "EG": "埃及",
    "NG": "奈及利亞", "KE": "肯亞", "CZ": "捷克", "AT": "奧地利", "BE": "比利時", "IE": "愛爾蘭",
    "PT": "葡萄牙", "GR": "希臘", "HU": "匈牙利", "RO": "羅馬尼亞", "UA2": "烏克蘭",
    "SA2": "沙烏地阿拉伯", "IR": "伊朗", "IQ": "伊拉克", "PK": "巴基斯坦", "BD": "孟加拉",
    "QA": "卡達", "KW": "科威特", "JO": "約旦", "LB": "黎巴嫩", "UY": "烏拉圭", "CO": "哥倫比亞",
}


def rings_of(geometry: dict) -> list[list[list[float]]]:
    """GeoJSON Polygon / MultiPolygon → 所有外環座標點。"""
    coords = geometry.get("coordinates") or []
    if geometry.get("type") == "Polygon":
        polygons = [coords]
    elif geometry.get("type") == "MultiPolygon":
        polygons = coords
    else:
        polygons = []
    out = []
    for poly in polygons:
        if poly and isinstance(poly[0], list) and poly[0] and isinstance(poly[0][0], (int, float)):
            out.append(poly)            # 已經是 ring
        elif poly and isinstance(poly[0], list) and poly[0] and isinstance(poly[0][0], list):
            out.extend(poly)            # list of rings
    return out


def main() -> None:
    with httpx.Client(timeout=60.0, follow_redirects=True) as client:
        resp = client.get(SRC, headers={"User-Agent": "guba-market/1.0"})
        resp.raise_for_status()
        geo = resp.json()

    out: dict[str, dict] = {}
    for feat in geo["features"]:
        props = feat.get("properties") or {}
        geometry = feat.get("geometry") or {}
        # 取「面積最大的單一邊界環」的外接矩形中心：
        # 美國含阿拉斯加阿留申群島（跨到 180 度），若用全部點會把中心點拉偏。
        best: tuple[float, float, float, float] | None = None
        best_area = -1.0
        for ring in rings_of(geometry):
            pts = [(p[0], p[1]) for p in ring if isinstance(p, list) and len(p) >= 2]
            if not pts:
                continue
            lon_min = min(p[0] for p in pts)
            lon_max = max(p[0] for p in pts)
            lat_min = min(p[1] for p in pts)
            lat_max = max(p[1] for p in pts)
            area = (lon_max - lon_min) * (lat_max - lat_min)
            if area > best_area:
                best_area = area
                best = (lon_min, lon_max, lat_min, lat_max)
        if best is None:
            continue
        lon_min, lon_max, lat_min, lat_max = best
        iso2 = props.get("ISO_A2_EH") or props.get("ISO_A2")
        iso3 = props.get("ISO_A3") or props.get("ADM0_A3")
        en = props.get("NAME_EN") or props.get("NAME") or props.get("ADMIN")
        for key in (iso2, iso3):
            if not key or key == "-99":
                continue
            entry = {
                "name": ZH.get(key) or ZH.get(iso2) or en,
                "lat": round((lat_min + lat_max) / 2, 4),
                "lon": round((lon_min + lon_max) / 2, 4),
            }
            out.setdefault(key, entry)
    for alias, target in ALIAS.items():
        if target in out:
            out[alias] = dict(out[target])

    # 國名索引：GDELT 的 sourcecountry 回的是「國名」（如 CHINA、VIETNAM），
    # 不是 ISO 代碼，因此另建一份 name → {iso2, lat, lon, name} 的對照。
    names: dict[str, dict] = {}
    for feat in geo["features"]:
        props = feat.get("properties") or {}
        geometry = feat.get("geometry") or {}
        best = None
        best_area = -1.0
        for ring in rings_of(geometry):
            pts = [(p[0], p[1]) for p in ring if isinstance(p, list) and len(p) >= 2]
            if not pts:
                continue
            lon_min = min(p[0] for p in pts)
            lon_max = max(p[0] for p in pts)
            lat_min = min(p[1] for p in pts)
            lat_max = max(p[1] for p in pts)
            area = (lon_max - lon_min) * (lat_max - lat_min)
            if area > best_area:
                best_area = area
                best = (lon_min, lon_max, lat_min, lat_max)
        if best is None:
            continue
        lon_min, lon_max, lat_min, lat_max = best
        iso2 = props.get("ISO_A2_EH") or props.get("ISO_A2")
        if not iso2 or iso2 == "-99":
            continue
        entry = {
            "iso2": iso2,
            "lat": round((lat_min + lat_max) / 2, 4),
            "lon": round((lon_min + lon_max) / 2, 4),
            "name": ZH.get(iso2) or props.get("NAME_EN") or props.get("NAME"),
        }
        for label in (props.get("NAME_EN"), props.get("NAME"), props.get("ADMIN"), props.get("NAME_ZH")):
            if label:
                names.setdefault(str(label).strip().upper(), entry)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=0, sort_keys=True), encoding="utf-8")
    NAMES_OUT.write_text(json.dumps(names, ensure_ascii=False, indent=0, sort_keys=True), encoding="utf-8")
    print(f"countries: {len(out)} entries -> {OUT}")
    print(f"country names: {len(names)} entries -> {NAMES_OUT}")
    print("sample:", {k: out[k] for k in ("US", "TW", "JP", "GB", "DE", "SG") if k in out})


if __name__ == "__main__":
    main()
