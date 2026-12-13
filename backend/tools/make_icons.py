"""產生 PWA 圖示（純標準函式庫，不依賴 Pillow）。

用法（在專案 backend 目錄下）：
    python tools/make_icons.py

輸出到 frontend/public/icons/：
    icon-192.png / icon-512.png   一般 PWA 圖示
    icon-maskable-512.png         Android maskable（安全區留白）
    apple-touch-icon-180.png      iOS「加入主畫面」

圖形沿用網站 favicon 的語彙：深色底＋琥珀色上升折線（另帶紅／綠 K 棒）。
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

BG = (11, 13, 20, 255)
AMBER = (217, 164, 65, 255)
UP = (229, 72, 77, 255)
DOWN = (76, 195, 138, 255)

SS = 4  # 超取樣倍率（先畫大再縮小 → 邊緣平滑）


def _png_bytes(width: int, height: int, pixels: bytearray) -> bytes:
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(pixels[y * stride:(y + 1) * stride])

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    out = b"\x89PNG\r\n\x1a\n"
    out += chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    out += chunk(b"IDAT", zlib.compress(bytes(raw), 9))
    out += chunk(b"IEND", b"")
    return out


class Canvas:
    def __init__(self, size: int) -> None:
        self.size = size
        self.px = bytearray(size * size * 4)

    def set(self, x: int, y: int, color: tuple[int, int, int, int]) -> None:
        if 0 <= x < self.size and 0 <= y < self.size:
            i = (y * self.size + x) * 4
            self.px[i:i + 4] = bytes(color)

    def rounded_rect(self, x0: float, y0: float, x1: float, y1: float, radius: float, color) -> None:
        for y in range(int(y0), int(y1)):
            for x in range(int(x0), int(x1)):
                cx = min(max(x + 0.5, x0 + radius), x1 - radius)
                cy = min(max(y + 0.5, y0 + radius), y1 - radius)
                if (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= radius**2:
                    self.set(x, y, color)

    def segment(self, p0: tuple[float, float], p1: tuple[float, float], width: float, color) -> None:
        x0, y0 = p0
        x1, y1 = p1
        radius = width / 2
        lo_x = int(min(x0, x1) - radius - 1)
        hi_x = int(max(x0, x1) + radius + 2)
        lo_y = int(min(y0, y1) - radius - 1)
        hi_y = int(max(y0, y1) + radius + 2)
        dx, dy = x1 - x0, y1 - y0
        length_sq = dx * dx + dy * dy
        for y in range(max(0, lo_y), min(self.size, hi_y)):
            for x in range(max(0, lo_x), min(self.size, hi_x)):
                px, py = x + 0.5, y + 0.5
                if length_sq == 0:
                    t = 0.0
                else:
                    t = max(0.0, min(1.0, ((px - x0) * dx + (py - y0) * dy) / length_sq))
                nx, ny = x0 + t * dx, y0 + t * dy
                if (px - nx) ** 2 + (py - ny) ** 2 <= radius**2:
                    self.set(x, y, color)

    def downsample(self, factor: int) -> "Canvas":
        out = Canvas(self.size // factor)
        area = factor * factor
        for y in range(out.size):
            for x in range(out.size):
                r = g = b = a = 0
                for dy in range(factor):
                    for dx in range(factor):
                        i = ((y * factor + dy) * self.size + (x * factor + dx)) * 4
                        r += self.px[i]
                        g += self.px[i + 1]
                        b += self.px[i + 2]
                        a += self.px[i + 3]
                j = (y * out.size + x) * 4
                out.px[j:j + 4] = bytes((r // area, g // area, b // area, a // area))
        return out


def draw_icon(size: int, padding: float = 0.0) -> bytes:
    """畫一張圖示；padding 為 maskable 安全區留白比例（0–0.2）。"""
    big = Canvas(size * SS)
    s = size * SS
    inner = s * (1 - 2 * padding)
    off = s * padding
    # 底：圓角方塊
    big.rounded_rect(off, off, off + inner, off + inner, inner * 0.22, BG)

    # 內容座標（相對 inner）
    def px(v: float) -> float:
        return off + inner * v

    def py(v: float) -> float:
        return off + inner * v

    # 三根 K 棒（左：綠、中：紅、右：琥珀最高）
    wick = inner * 0.022
    body_w = inner * 0.105
    bars = [
        (0.22, 0.46, 0.66, DOWN),
        (0.44, 0.30, 0.50, UP),
        (0.66, 0.18, 0.62, AMBER),
    ]
    for cx, top, bottom, color in bars:
        x = px(cx)
        big.segment((x, py(top)), (x, py(bottom)), wick, color)
        big.rounded_rect(
            x - body_w / 2,
            py(top + 0.06),
            x + body_w / 2,
            py(bottom - 0.06),
            body_w * 0.18,
            color,
        )

    # 上升折線（琥珀）
    points = [(0.10, 0.86), (0.30, 0.74), (0.46, 0.80), (0.66, 0.50), (0.86, 0.30)]
    pts = [(px(a), py(b)) for a, b in points]
    for i in range(len(pts) - 1):
        big.segment(pts[i], pts[i + 1], inner * 0.05, AMBER)

    small = big.downsample(SS)
    return _png_bytes(size, size, small.px)


def main() -> None:
    root = Path(__file__).resolve().parents[2]
    out = root / "frontend" / "public" / "icons"
    out.mkdir(parents=True, exist_ok=True)
    files = {
        "icon-192.png": draw_icon(192),
        "icon-512.png": draw_icon(512),
        "icon-maskable-512.png": draw_icon(512, padding=0.12),
        "apple-touch-icon-180.png": draw_icon(180),
    }
    for name, data in files.items():
        (out / name).write_bytes(data)
        print(f"[icons] {name} {len(data)} bytes")
    print(f"[icons] 輸出於 {out}")


if __name__ == "__main__":
    main()
