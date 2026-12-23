"""LoRA Lens・透镜 应用图标生成脚本（仅依赖 Pillow）。

用法：
    python tools/generate_icon.py            # 若 assets/ 下尚无图标则生成
    python tools/generate_icon.py --force    # 强制重新生成并覆盖

生成文件：
    assets/icon.png  (1024x1024 RGBA)
    assets/icon.ico  (16/24/32/48/64/128/256 多尺寸)
"""
from __future__ import annotations

import argparse
import colorsys
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

PROJECT_DIR = Path(__file__).resolve().parent.parent


def _lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def _ring_color(angle_deg: float) -> tuple[int, int, int]:
    """生成柔和 pastel 渐变环颜色（淡蓝 → 淡紫 → 粉 → 暖橙 → 薄荷绿 → 淡青）。"""
    # 控制色板（R, G, B）
    stops = [
        (176, 214, 255),  # 淡蓝
        (200, 182, 250),  # 淡紫
        (250, 196, 222),  # 粉紫
        (255, 206, 178),  # 暖橙
        (198, 238, 214),  # 薄荷绿
        (176, 222, 248),  # 淡青
        (176, 214, 255),  # 回到淡蓝闭环
    ]
    t = (angle_deg % 360.0) / 360.0 * (len(stops) - 1)
    i = int(t)
    f = t - i
    c0, c1 = stops[i], stops[i + 1]
    return (
        int(_lerp(c0[0], c1[0], f)),
        int(_lerp(c0[1], c1[1], f)),
        int(_lerp(c0[2], c1[2], f)),
    )


def render_icon(size: int = 1024, supersample: int = 2) -> Image.Image:
    S = size * supersample
    cx = cy = S / 2

    # 1. 圆角矩形象牙白底板
    bg = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(bg)
    pad = int(S * 0.018)
    radius = int(S * 0.225)
    d.rounded_rectangle(
        [pad, pad, S - pad, S - pad],
        radius=radius,
        fill=(244, 244, 248, 255),
        outline=(220, 221, 228, 255),
        width=max(2, S // 400),
    )
    # 内部柔光晕染（淡紫与淡青大块柔光，让白底更有层次）
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([S * 0.05, S * 0.06, S * 0.62, S * 0.64], fill=(214, 204, 255, 90))
    gd.ellipse([S * 0.38, S * 0.40, S * 0.96, S * 0.98], fill=(192, 236, 228, 80))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=S * 0.09))
    # 仅在圆角矩形内叠柔光
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [pad, pad, S - pad, S - pad], radius=radius, fill=255
    )
    bg = Image.composite(Image.alpha_composite(bg, glow), bg, mask)

    # 镜头柔和投影
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).ellipse(
        [cx - S * 0.335, cy - S * 0.32, cx + S * 0.335, cy + S * 0.35],
        fill=(40, 44, 70, 65),
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=S * 0.028))
    bg = Image.alpha_composite(bg, shadow)

    # 2. 多彩渐变镜头外环（360 扇形插值）
    ring_r = S * 0.342
    ring_img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    rd = ImageDraw.Draw(ring_img)
    bbox = [cx - ring_r, cy - ring_r, cx + ring_r, cy + ring_r]
    steps = 720
    for i in range(steps):
        a0 = i * 360.0 / steps - 90.0
        a1 = (i + 1) * 360.0 / steps - 90.0 + 0.2
        rd.pieslice(bbox, start=a0, end=a1, fill=_ring_color(a0 + 90.0) + (255,))
    # 略微柔化渐变接缝
    ring_img = ring_img.filter(ImageFilter.GaussianBlur(radius=S * 0.002))
    bg = Image.alpha_composite(bg, ring_img)

    d = ImageDraw.Draw(bg)
    # 3. 白色细金属圈过渡 + 深炭黑镜筒
    white_ring_r = S * 0.306
    d.ellipse([cx - white_ring_r, cy - white_ring_r, cx + white_ring_r, cy + white_ring_r], fill=(248, 248, 252, 255))

    barrel_r = S * 0.293
    d.ellipse([cx - barrel_r, cy - barrel_r, cx + barrel_r, cy + barrel_r], fill=(30, 31, 36, 255))
    # 对焦环同心凹槽纹理
    for k in range(22):
        rr = barrel_r * (0.995 - k * 0.011)
        shade = 24 + (k % 2) * 12
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=(shade, shade + 1, shade + 7, 255), width=max(2, S // 420))

    # 4. 镜片内腔与蓝紫镀膜光泽
    glass_r = S * 0.185
    d.ellipse([cx - glass_r, cy - glass_r, cx + glass_r, cy + glass_r], fill=(14, 17, 26, 255))
    lens_layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lens_layer)
    ld.ellipse([cx - glass_r * 0.86, cy - glass_r * 0.86, cx + glass_r * 0.86, cy + glass_r * 0.86], fill=(28, 34, 58, 255))
    # 蓝紫偏光斑
    ld.ellipse([cx - glass_r * 0.78, cy - glass_r * 0.85, cx + glass_r * 0.45, cy + glass_r * 0.25], fill=(78, 92, 168, 130))
    ld.ellipse([cx - glass_r * 0.35, cy - glass_r * 0.20, cx + glass_r * 0.85, cy + glass_r * 0.78], fill=(42, 86, 110, 90))
    lens_layer = lens_layer.filter(ImageFilter.GaussianBlur(radius=S * 0.018))
    bg = Image.alpha_composite(bg, lens_layer)

    d = ImageDraw.Draw(bg)
    # 镜片内环结构与中心光瞳
    d.ellipse([cx - glass_r * 0.62, cy - glass_r * 0.62, cx + glass_r * 0.62, cy + glass_r * 0.62], outline=(48, 56, 88, 255), width=max(2, S // 300))
    d.ellipse([cx - glass_r * 0.40, cy - glass_r * 0.40, cx + glass_r * 0.40, cy + glass_r * 0.40], fill=(10, 12, 20, 255))

    # 5. 左上玻璃反光高光弧与光斑
    spec = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(spec)
    sd.arc(
        [cx - glass_r * 0.88, cy - glass_r * 0.88, cx + glass_r * 0.88, cy + glass_r * 0.88],
        start=205, end=268, fill=(255, 255, 255, 150), width=int(S * 0.016),
    )
    sd.ellipse([cx - glass_r * 0.42, cy - glass_r * 0.50, cx - glass_r * 0.22, cy - glass_r * 0.30], fill=(255, 255, 255, 175))
    sd.ellipse([cx + glass_r * 0.12, cy + glass_r * 0.18, cx + glass_r * 0.22, cy + glass_r * 0.28], fill=(210, 225, 255, 90))
    spec = spec.filter(ImageFilter.GaussianBlur(radius=S * 0.003))
    bg = Image.alpha_composite(bg, spec)

    # 6. 镜筒外圈左上细高光
    d = ImageDraw.Draw(bg)
    d.arc(
        [cx - barrel_r, cy - barrel_r, cx + barrel_r, cy + barrel_r],
        start=198, end=282, fill=(92, 96, 112, 255), width=max(2, S // 300),
    )

    out = bg.resize((size, size), Image.Resampling.LANCZOS)
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 LoRA Lens・透镜应用图标 icon.png 与 icon.ico")
    parser.add_argument("--out-dir", default=str(PROJECT_DIR / "assets"), help="图标输出目录（默认项目 assets/）")
    parser.add_argument("--force", action="store_true", help="覆盖已存在的图标文件")
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    png_path = out_dir / "icon.png"
    ico_path = out_dir / "icon.ico"

    if not args.force and png_path.is_file() and ico_path.is_file():
        print(f"[icon] 图标已存在，跳过生成（如需覆盖请加 --force）：{out_dir}")
        return 0

    img = render_icon(1024, supersample=2)
    img.save(png_path, format="PNG")
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    img.save(ico_path, format="ICO", sizes=ico_sizes)
    print(f"[icon] 已生成：{png_path}")
    print(f"[icon] 已生成：{ico_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
