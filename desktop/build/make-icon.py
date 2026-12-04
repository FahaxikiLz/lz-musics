#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从 docs/logo.png 生成桌面端图标。

logo 是横排：左边一个像素风图标 + 右边 "MusicSquare" 文字。
窗口/任务栏图标必须是方形，所以这里只取左侧图标部分，居中放进透明方画布。

用法：
    python build/make-icon.py

输出：
    build/icon.png   1024x1024  （electron-builder 兜底用）
    build/icon.ico   多尺寸 16/24/32/48/64/128/256
"""

import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
DESKTOP = HERE.parent
REPO = DESKTOP.parent

LOGO = REPO / "docs" / "logo.png"
OUT_PNG = HERE / "icon.png"
OUT_ICO = HERE / "icon.ico"

ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]

# 图标在横排 logo 里的最大横向占比，用来限制"找空隙"的搜索范围
ICON_SPAN_RATIO = 0.55
# 裁好后四周留白比例
PADDING_RATIO = 0.06
# 判定"背景色"的容差（0-255）
WHITE_TOLERANCE = 12
# 连续多少列完全空白，才算图标与文字的间隔
GAP_MIN_COLUMNS = 5
# 图标区最小宽度 = 图高 × 该比例（低于它的空白段当作图标内部缝隙，不当切分点）
MIN_ICON_WIDTH_RATIO = 0.6


def find_icon_split(img: Image.Image, search_ratio: float, gap_min: int, min_width_ratio: float) -> int:
    """在 logo 左侧区域里找"图标"与"文字"之间的空白列，返回切分位置。

    横排 logo 的结构是：左边一个方形图标，右边一串文字，中间有一段明显空白。
    做法：从左往右扫，跳过前导空白，遇到第一段宽度 >= gap_min 的连续空白就切在它的中间。
    另加一道保险：切分点左边的宽度必须 >= 图高 × min_width_ratio，
    否则说明那段"空白"只是图标内部的缝隙，继续往右找。
    """
    rgba = img.convert("RGBA")
    px = rgba.load()
    w, h = rgba.size
    limit = max(1, int(w * search_ratio))
    min_width = h * min_width_ratio

    def has_content(x: int) -> bool:
        for y in range(h):
            r, g, b, a = px[x, y]
            if a < 16:
                continue
            if r > 255 - WHITE_TOLERANCE and g > 255 - WHITE_TOLERANCE and b > 255 - WHITE_TOLERANCE:
                continue
            return True
        return False

    seen_content = False
    run_start = None
    for x in range(limit):
        if has_content(x):
            if seen_content and run_start is not None:
                gap = x - run_start
                split = run_start + gap // 2
                if gap >= gap_min and split >= min_width:
                    return split
            seen_content = True
            run_start = None
        else:
            if seen_content and run_start is None:
                run_start = x

    return limit


def find_content_bbox(img: Image.Image) -> tuple:
    """找出非背景像素的边界框。背景 = 全透明，或接近纯白。"""
    rgba = img.convert("RGBA")
    px = rgba.load()
    w, h = rgba.size

    min_x, min_y, max_x, max_y = w, h, -1, -1
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a < 16:
                continue
            if r > 255 - WHITE_TOLERANCE and g > 255 - WHITE_TOLERANCE and b > 255 - WHITE_TOLERANCE:
                continue
            if x < min_x:
                min_x = x
            if y < min_y:
                min_y = y
            if x > max_x:
                max_x = x
            if y > max_y:
                max_y = y

    if max_x < 0:
        raise SystemExit("logo 里没找到可见内容，检查 docs/logo.png")
    return (min_x, min_y, max_x + 1, max_y + 1)


def whiten_to_alpha(img: Image.Image) -> Image.Image:
    """把接近纯白的像素转成透明，避免图标带一块白底。"""
    rgba = img.convert("RGBA")
    px = rgba.load()
    w, h = rgba.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a < 16:
                px[x, y] = (0, 0, 0, 0)
            elif r > 255 - WHITE_TOLERANCE and g > 255 - WHITE_TOLERANCE and b > 255 - WHITE_TOLERANCE:
                px[x, y] = (0, 0, 0, 0)
    return rgba


def main() -> int:
    if not LOGO.exists():
        raise SystemExit(f"找不到 {LOGO}")

    src = Image.open(LOGO).convert("RGBA")
    sw, sh = src.size

    # 1. 找图标与文字之间的空白列，只取左侧图标
    split_x = find_icon_split(src, ICON_SPAN_RATIO, GAP_MIN_COLUMNS, MIN_ICON_WIDTH_RATIO)
    left = src.crop((0, 0, split_x, sh))

    # 2. 白底转透明，再按实际内容裁紧
    left = whiten_to_alpha(left)
    bbox = find_content_bbox(left)
    glyph = left.crop(bbox)

    # 3. 居中放进透明方画布，按最长边缩放到目标尺寸并留白
    gw, gh = glyph.size
    side = max(gw, gh)
    canvas_side = int(round(side * (1 + PADDING_RATIO * 2)))
    canvas = Image.new("RGBA", (canvas_side, canvas_side), (0, 0, 0, 0))
    canvas.paste(glyph, ((canvas_side - gw) // 2, (canvas_side - gh) // 2), glyph)

    big = canvas.resize((1024, 1024), Image.LANCZOS)
    big.save(OUT_PNG, "PNG")

    # 4. 生成多尺寸 ico
    frames = [big.resize((s, s), Image.LANCZOS) for s in ICO_SIZES]
    frames[-1].save(OUT_ICO, format="ICO", sizes=[(s, s) for s in ICO_SIZES], append_images=frames[:-1])

    print(f"logo        : {LOGO}  ({sw}x{sh})")
    print(f"图标切分点  : x={split_x} (占宽 {split_x / sw:.1%})")
    print(f"裁剪内容框  : {bbox}  -> {gw}x{gh}")
    print(f"输出 PNG    : {OUT_PNG}  (1024x1024, {OUT_PNG.stat().st_size} bytes)")
    print(f"输出 ICO    : {OUT_ICO}  ({len(ICO_SIZES)} 个尺寸, {OUT_ICO.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
