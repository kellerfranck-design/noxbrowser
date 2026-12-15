# SPDX-License-Identifier: MPL-2.0
"""Applique nox/i18n-rename.json aux fichiers de traduction de upstream/floorp.

Remplacement textuel ciblé (seules les chaînes concernées changent, le reste du fichier
est conservé octet pour octet). Idempotent. Usage :
    python -I nox/tools/rename_i18n.py <racine NoxBrowser> [--check]
--check : n'écrit rien, affiche le nombre de chaînes qui seraient modifiées.
"""
import glob
import json
import os
import re
import sys


def walk(node, path=""):
    if isinstance(node, dict):
        for k, v in node.items():
            yield from walk(v, f"{path}.{k}" if path else k)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            yield from walk(v, f"{path}[{i}]")
    elif isinstance(node, str):
        yield path, node


def main() -> int:
    root = os.path.abspath(sys.argv[1])
    check = "--check" in sys.argv
    rules = json.load(open(os.path.join(root, "nox", "i18n-rename.json"), encoding="utf-8"))
    upstream = os.path.join(root, "upstream", "floorp")
    keep_key = re.compile(rules["keepKeysMatching"], re.I)
    # NB-05c : un point de fin de phrase (« … sur Floorp. ») n'empêche plus le renommage ; seul un nom de domaine
    # (« floorp.app ») ou un identifiant (« Floorp-Projects ») est protégé.
    word = re.compile(r"(?<![\w./-])" + re.escape(rules["from"]) + r"(?!\w|\.\w|-Projects)")
    ovr = json.load(open(os.path.join(root, "nox", "i18n-overrides.json"), encoding="utf-8"))
    fb = ovr["fallback"]
    fb_keep = re.compile(fb["keepKeysMatching"], re.I)
    fb_word = re.compile(r"(?<![\w./-])" + re.escape(fb["replace"]) + r"(?![\w])")

    def language_of(path):
        # i18n/fr-FR/browser-chrome.json ou …/locales/fr-FR.json -> "fr"
        parts = path.replace("\\", "/").split("/")
        loc = parts[-1][:-5] if parts[-2] == "locales" else parts[-2]
        return loc.split("-")[0].lower()

    def override(lang, key, value):
        if lang not in fb["languages"]:
            return value
        if key in ovr["keys"] and lang in ovr["keys"][key]:
            return ovr["keys"][key][lang]
        if fb_keep.search(key) or fb["replace"] not in value:
            return value
        return fb_word.sub(fb["by"], value)
    tokens = rules["keepTokens"]

    def rename(value: str) -> str:
        holders = {}
        for i, t in enumerate(tokens):
            ph = f"\x00{i}\x00"
            if t in value:
                holders[ph] = t
                value = value.replace(t, ph)
        value = word.sub(rules["to"], value)
        for ph, t in holders.items():
            value = value.replace(ph, t)
        return value

    total_files = total_strings = missed = 0
    for pattern in rules["files"]:
        for f in sorted(glob.glob(os.path.join(upstream, pattern))):
            text = open(f, encoding="utf-8").read()
            data = json.loads(text)
            new_text, changed = text, 0
            lang = language_of(f)
            for key, value in walk(data):
                new_value = value
                if not keep_key.search(key) and rules["from"] in value:
                    new_value = rename(value)
                new_value = override(lang, key, new_value)
                if new_value == value:
                    continue
                old_lit = json.dumps(value, ensure_ascii=False)
                new_lit = json.dumps(new_value, ensure_ascii=False)
                if old_lit in new_text:
                    new_text = new_text.replace(old_lit, new_lit)
                    changed += 1
                elif new_lit in new_text:
                    pass  # même chaîne déjà renommée ailleurs dans le fichier
                else:
                    missed += 1
            if changed:
                total_files += 1
                total_strings += changed
                if not check:
                    with open(f, "w", encoding="utf-8", newline="") as out:
                        out.write(new_text)
    title_re = re.compile(r"(<title>)([^<]*)(</title>)")
    for pattern in rules.get("htmlTitles", []):
        for f in sorted(glob.glob(os.path.join(upstream, pattern))):
            text = open(f, encoding="utf-8").read()
            new_text = title_re.sub(lambda m: m.group(1) + rename(m.group(2)) + m.group(3), text)
            if new_text != text:
                total_files += 1
                total_strings += 1
                if not check:
                    with open(f, "w", encoding="utf-8", newline="") as out:
                        out.write(new_text)
    for lit in rules.get("literals", []):
        for f in sorted(glob.glob(os.path.join(upstream, lit["files"]), recursive=True)):
            text = open(f, encoding="utf-8").read()
            if lit.get("unless") and lit["unless"] in text:
                continue  # déjà appliqué (le motif d'origine reste présent)
            if lit["from"] in text:
                total_files += 1
                total_strings += text.count(lit["from"])
                if not check:
                    with open(f, "w", encoding="utf-8", newline="") as out:
                        out.write(text.replace(lit["from"], lit["to"]))
    verb = "à renommer" if check else "renommées"
    print(f"i18n : {total_strings} chaînes {verb} dans {total_files} fichiers ({missed} introuvables textuellement)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
