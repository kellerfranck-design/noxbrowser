# SPDX-License-Identifier: MPL-2.0
"""Génère les logos texte NoxBrowser (remplacent Floorp_Logo_B_*.svg dans les pages internes).
La police Archivo Black (SIL OFL 1.1) est embarquée en data: : un SVG affiché via <img>
ne peut charger aucune ressource externe. Usage : python -I nox/brand/generate-wordmark.py"""
import base64, os
here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(os.path.dirname(here))
font = open(os.path.join(root, "nox/runtime/browser/noxbrowser/content/fonts/ArchivoBlack-400-normal-latin.woff2"), "rb").read()
emblem = open(os.path.join(here, "icons/noxbrowser.svg"), encoding="utf-8").read()
inner = emblem.split(">", 1)[1].rsplit("</svg>", 1)[0]
out = os.path.join(root, "nox/upstream-overrides/libs/ui/assets")
os.makedirs(out, exist_ok=True)
for variant, ink in (("Dark", "#ECE7DC"), ("Light", "#0E0E0D")):
    svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 340 80" width="340" height="80" role="img" aria-label="NoxBrowser">
<style>@font-face{{font-family:"NoxWord";src:url(data:font/woff2;base64,{base64.b64encode(font).decode()}) format("woff2")}}
text{{font-family:"NoxWord","Arial Black",sans-serif;font-size:31px;letter-spacing:.5px}}</style>
<svg x="0" y="8" width="64" height="64" viewBox="0 0 64 64">{inner}</svg>
<text x="76" y="52" fill="{ink}">NOX<tspan fill="#E0392B">BROWSER</tspan></text>
</svg>
'''
    open(os.path.join(out, f"Floorp_Logo_B_{variant}.svg"), "w", encoding="utf-8", newline="\n").write(svg)
print("ok", out)
