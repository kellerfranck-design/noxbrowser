# SPDX-License-Identifier: MPL-2.0
"""Lecture de CHANGELOG.md, partagée par build_alpha.py (historique embarqué, affiché dans Paramètres →
À propos de NoxBrowser) et noxupdate_publish.py (notes du manifeste signé)."""
import os
import re

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def sections(path=os.path.join(ROOT, "CHANGELOG.md")):
    """[{version, titre, intro, points}] dans l'ordre du fichier (le plus récent d'abord)."""
    t = open(path, encoding="utf-8").read()
    out = []
    for m in re.finditer(r"^## ([^\n]+)\n(.*?)(?=^## |\Z)", t, re.S | re.M):
        title, body = m.group(1).strip(), m.group(2)
        intro, items = [], []
        for l in body.splitlines():
            if l.startswith("- "):
                items.append(l[2:].strip())
            elif items and l.startswith("  ") and l.strip() and not l.strip().startswith("-"):
                items[-1] += " " + l.strip()
            elif not items and l.strip():
                intro.append(l.strip())
        clean = lambda s: re.sub(r"[*`]", "", s).strip()
        out.append({"version": title.split()[0], "titre": clean(title), "intro": clean(" ".join(intro)),
                    "points": [clean(i) for i in items]})
    return out


def first_clause(s):
    """Première proposition d'un point (jusqu'au premier « ; » ou à la première fin de phrase)."""
    return re.split(r"(?<=[^.]{20})(?: ; |\. )", s)[0].rstrip(".") + "."


def notes(version, limit=600):
    """Notes courtes d'une version : première proposition de chaque point, coupées entre deux points."""
    s = next((x for x in sections() if x["version"] == version), None)
    if not s:
        return ""
    out = ""
    for it in (first_clause(i) for i in s["points"]):
        if len(out) + len(it) + 1 > limit:
            return (out + " …").strip()
        out = (out + " " + it).strip()
    return out


def history(count=8):
    """Historique embarqué : les dernières versions, avec leur introduction et leurs points résumés."""
    return [{"version": s["version"], "titre": s["titre"], "intro": s["intro"][:400],
             "points": [first_clause(p)[:220] for p in s["points"][:10]]} for s in sections()[:count]]
