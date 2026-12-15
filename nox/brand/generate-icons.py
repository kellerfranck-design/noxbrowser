# SPDX-License-Identifier: MPL-2.0
"""Génère l'icône NoxBrowser (SVG maître + PNG + ICO) à partir d'une seule géométrie.

Emblème : un « N » anguleux rouge NoxLab (#E0392B) sur noir encre (#0E0E0D),
incliné de -7°, dans la même grammaire que l'emblème « X » du site Noxius.
Usage : python -I nox/brand/generate-icons.py
"""
import math
import os
import sys

from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "icons")

INK = "#0E0E0D"
RED = "#E0392B"
CREAM = "#ECE7DC"
GRID = 64
ANGLE = -7
# « N » sur grille 64 : deux fûts + diagonale, coupes franches
N_POLY = [(16, 50), (16, 14), (26, 14), (38, 33), (38, 14), (48, 14),
          (48, 50), (38, 50), (26, 31), (26, 50)]
RADIUS = 12  # coins de la tuile, en unités de grille


def rotate(points, deg, cx=32, cy=32):
    a = math.radians(deg)
    c, s = math.cos(a), math.sin(a)
    return [(cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c) for x, y in points]


def svg() -> str:
    pts = " ".join(f"{x:.2f},{y:.2f}" for x, y in rotate(N_POLY, ANGLE))
    shadow = " ".join(f"{x + 1.6:.2f},{y + 1.6:.2f}" for x, y in rotate(N_POLY, ANGLE))
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        f'<rect width="64" height="64" rx="{RADIUS}" fill="{INK}"/>'
        f'<polygon points="{shadow}" fill="{CREAM}" opacity=".18"/>'
        f'<polygon points="{pts}" fill="{RED}"/>'
        "</svg>\n"
    )


def png(size: int) -> Image.Image:
    ss = 8  # suréchantillonnage pour un anticrénelage propre
    k = size * ss / GRID
    img = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, size * ss - 1, size * ss - 1], radius=int(RADIUS * k), fill=INK)
    if size >= 48:  # ombre portée « papier » seulement quand elle reste lisible
        d.polygon([((x + 1.6) * k, (y + 1.6) * k) for x, y in rotate(N_POLY, ANGLE)], fill=(236, 231, 220, 46))
    d.polygon([(x * k, y * k) for x, y in rotate(N_POLY, ANGLE)], fill=RED)
    return img.resize((size, size), Image.LANCZOS)


def main() -> int:
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "noxbrowser.svg"), "w", encoding="utf-8") as f:
        f.write(svg())
    sizes = [16, 22, 24, 32, 48, 64, 128, 256, 512]
    for s in sizes:
        png(s).save(os.path.join(OUT, f"noxbrowser-{s}.png"), optimize=True)
    png(256).save(os.path.join(OUT, "noxbrowser.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icônes générées dans", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
