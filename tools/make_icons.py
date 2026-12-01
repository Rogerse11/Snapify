"""Generates the FieldLog PWA icons (PNG) with Pillow. Run: python3 tools/make_icons.py"""
from PIL import Image, ImageDraw
import os

NAVY = (11, 31, 58, 255)
BLUE = (30, 136, 255, 255)
WHITE = (255, 255, 255, 255)
OUT = os.path.join(os.path.dirname(__file__), "..", "public", "icons")


def draw(size: int, maskable: bool) -> Image.Image:
    s = size * 4  # supersample
    img = Image.new("RGBA", (s, s), NAVY if maskable else (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if not maskable:
        d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=NAVY)
    pad = 0.24 if maskable else 0.17  # maskable needs a safe zone
    x0, y0, x1, y1 = s * pad, s * (pad + 0.06), s * (1 - pad), s * (1 - pad)
    # camera body
    d.rounded_rectangle([x0, y0 + s * 0.06, x1, y1 - s * 0.02], radius=int(s * 0.07), fill=WHITE)
    # viewfinder bump
    bw = (x1 - x0) * 0.32
    d.rounded_rectangle([x0 + (x1 - x0) * 0.14, y0, x0 + (x1 - x0) * 0.14 + bw, y0 + s * 0.12],
                        radius=int(s * 0.03), fill=WHITE)
    # lens
    cx, cy = (x0 + x1) / 2, (y0 + s * 0.06 + y1) / 2
    r = (x1 - x0) * 0.25
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=NAVY)
    r2 = r * 0.68
    d.ellipse([cx - r2, cy - r2, cx + r2, cy + r2], fill=BLUE)
    # log lines (bottom-left accent)
    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    draw(192, False).save(os.path.join(OUT, "icon-192.png"))
    draw(512, False).save(os.path.join(OUT, "icon-512.png"))
    draw(512, True).save(os.path.join(OUT, "icon-maskable-512.png"))
    # iOS ignores transparency; use the full-bleed variant
    draw(180, True).save(os.path.join(OUT, "apple-touch-icon.png"))
    draw(64, False).save(os.path.join(OUT, "favicon-64.png"))


if __name__ == "__main__":
    main()
