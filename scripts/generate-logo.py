#!/usr/bin/env python3
"""Every copy of the brand, made from the owner's picture — never redrawn.

    python3 scripts/generate-logo.py
    node scripts/generate-splash.mjs     # then the iOS start screens

The source is `web/logo-source.webp`, the logo as the owner delivered it
(2026-10-13): the ribbon "A", cyan to blue to violet, on its dark ground. Its
look and its colours are the brand: nothing here paints, tints or traces it.
Two things are made from it:

- `web/logo.webp`, the mark alone on a transparent ground, for the interface
  (sidebar, sign-in, first steps, About, start screen). Every pixel inside the
  mark is copied as it is; only the anti-aliased rim is solved against the dark
  ground it was blended with, so the edge stays clean on any background. The
  glow around the mark belongs to the ground and stays behind. Lossless WebP:
  not one colour moves.
- the app icons (`icon-512.png`, `icon-192.png`, `icon-maskable-512.png`,
  `apple-touch-icon.png`, `icon-32.png`): the picture itself, ground and glow
  included, the mark centred; where the square needs more room than the
  picture has, its own ground is carried on past the edges.

Needs Python 3 with Pillow and NumPy.
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

WEB = Path(__file__).resolve().parent.parent / "web"
SOURCE = WEB / "logo-source.webp"

# On the max channel: the darkest fold of the mark is 170, the brightest glow
# of the ground 74. Between the two, the anti-aliased rim.
MARK_MIN, GROUND_MAX = 165, 78

# Icons: file, side in pixels, width of the mark as a share of the side.
# 55 % for the maskable one keeps the mark inside its safe zone.
ICONS = [
    ("icon-512.png", 512, 0.70),
    ("icon-192.png", 192, 0.70),
    ("icon-maskable-512.png", 512, 0.55),
    ("apple-touch-icon.png", 180, 0.66),
    ("icon-32.png", 32, 0.80),
]


def gauss_kernel(sigma):
    r = int(3 * sigma)
    k = np.exp(-(np.arange(-r, r + 1) ** 2) / (2 * sigma * sigma))
    return k / k.sum(), r


def blur(img, sigma):
    """Separable Gaussian blur of a 2-D array, edges clamped."""
    k, r = gauss_kernel(sigma)
    pad = np.pad(img, r, mode="edge")
    tmp = np.apply_along_axis(lambda v: np.convolve(v, k, mode="valid"), 1, pad)
    return np.apply_along_axis(lambda v: np.convolve(v, k, mode="valid"), 0, tmp)


def spread(rgb, mask, sigma):
    """The colours of `mask`, spread around it (normalised blur)."""
    weight = np.maximum(blur(mask.astype(np.float64), sigma), 1e-6)
    return np.dstack([blur(rgb[..., c] * mask, sigma) / weight for c in range(3)])


def cut_out(rgb):
    """The mark on a transparent ground: C = a*F + (1-a)*B solved for a on the rim."""
    lum = rgb.max(axis=2)
    mark = lum >= MARK_MIN
    ground = lum <= GROUND_MAX
    rim = ~mark & ~ground
    back = spread(rgb, ground, 4)
    front = spread(rgb, mark, 2)
    d = front - back
    alpha = np.clip(((rgb - back) * d).sum(axis=2) / np.maximum((d * d).sum(axis=2), 1e-6), 0, 1)
    alpha[mark] = 1
    alpha[ground] = 0
    # A pixel of the rim that does not touch the mark is glow, not mark.
    near = Image.fromarray((mark * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(9))
    alpha[np.asarray(near) == 0] = 0
    colour = np.where(rim[..., None], front, rgb)
    rgba = np.dstack([np.clip(np.rint(colour), 0, 255), np.rint(alpha * 255)]).astype(np.uint8)
    ys, xs = np.where(rgba[..., 3] > 0)
    m = 2
    return Image.fromarray(rgba[ys.min() - m: ys.max() + 1 + m, xs.min() - m: xs.max() + 1 + m], "RGBA")


def smooth_row(row, sigma=18):
    k, r = gauss_kernel(sigma)
    pad = np.pad(row, ((r, r), (0, 0)), mode="edge")
    return np.stack([np.convolve(pad[:, c], k, mode="valid") for c in range(3)], axis=1)


def extend_rows(img, n, seam=16):
    """n rows more above and below: the smoothed edge row, fading to the mean
    colour of the ground the further it goes; the seam with the picture is
    blended over `seam` rows."""
    top, bottom = smooth_row(img[:8].mean(axis=0)), smooth_row(img[-8:].mean(axis=0))
    mean = np.concatenate([top, bottom]).mean(axis=0)
    above = np.stack([top + (mean - top) * (n - i) / n for i in range(n)])
    below = np.stack([bottom + (mean - bottom) * (i + 1) / n for i in range(n)])
    mid = img.copy()
    for i in range(seam):
        t = 1 - i / seam
        mid[i] = mid[i] * (1 - t) + top * t
        mid[-1 - i] = mid[-1 - i] * (1 - t) + bottom * t
    return np.concatenate([above, mid, below])


def icon(rgb, side, share):
    h, w, _ = rgb.shape
    ys, xs = np.where(rgb.max(axis=2) >= MARK_MIN)
    x0, x1, y0, y1 = xs.min(), xs.max() + 1, ys.min(), ys.max() + 1
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    span = (x1 - x0) / share
    n = int(np.ceil(max(span / 2 - cx, span / 2 - cy, cx + span / 2 - w, cy + span / 2 - h, 0))) + 2
    big = extend_rows(rgb, n)
    big = extend_rows(big.transpose(1, 0, 2), n).transpose(1, 0, 2)
    img = Image.fromarray(np.clip(np.rint(big), 0, 255).astype(np.uint8), "RGB")
    box = (cx + n - span / 2, cy + n - span / 2, cx + n + span / 2, cy + n + span / 2)
    return img.resize((side, side), Image.LANCZOS, box=box)


def main():
    rgb = np.asarray(Image.open(SOURCE).convert("RGB")).astype(np.float64)
    logo = cut_out(rgb)
    logo.save(WEB / "logo.webp", lossless=True, quality=100, method=6)
    print(f"  logo.webp  {logo.width}×{logo.height}")
    for name, side, share in ICONS:
        icon(rgb, side, share).save(WEB / name, optimize=True)
        print(f"  {name}  {side}×{side}, mark at {round(share * 100)} %")


if __name__ == "__main__":
    main()
