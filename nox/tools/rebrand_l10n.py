# SPDX-License-Identifier: MPL-2.0
"""NB-05c: identity of the Firefox interface texts (Fluent), applied at build time (scripts/package/build_alpha.py).

Problem: the engine (compiled Floorp code) rewrites on the fly "Firefox" -> "Floorp" and "Mozilla" -> "Ablaze" in
the loaded Fluent strings. Result in French:
  - "Floorp ne peut pas…" wherever Firefox names the browser itself;
  - "politiques d'Ablaze", "magasin d'autorités d'Ablaze" where the subject really is Mozilla (false attribution).
The French language pack is signed by Mozilla (signature required and locked): its files cannot be modified.
NoxBrowser therefore ships corrected copies of the affected files, registered by NoxBranding.sys.mjs in the same
Fluent source group as the language pack, with priority (whole-file replacement). English is fixed in place in
the omni.ja archives.

Rules, applied to the displayed text only (never to identifiers, comments, HTML tags or {…} placeables):
  - "Firefox" naming the browser                    -> "NoxBrowser" (literal: unaffected by the rewrite);
  - Mozilla products and services that really exist (Firefox pour Android, Firefox Relay, Firefox Color,
    Firefox Profiler…) and legal texts (conditions, privacy, licence, trademark) -> real name kept, escaped
    ({ "F" }irefox) so the engine does not turn it into "Floorp";
  - "Mozilla" (the organization: certificate store, extension policies, Mozilla account…) -> real name kept,
    escaped ({ "M" }ozilla): no false attribution to Ablaze or NoxLab.
"""
import re

PRODUCT_AFTER = re.compile(r"Firefox(?=\s+(?:pour|for|sur)\s+(?:Android|iOS)|\s+(?:Nightly|Color|Alpenglow|Relay|Monitor|Send|Screenshots|Translations|Profiler|Focus|Klar|Enterprise|Developer|ESR|Beta|Sync|Accounts?|View|Labs|Home|Suggest|Private Network))")
# « Firefox pour » suivi d'une balise (« Téléchargez Firefox pour <img/> Android ») : produit Mozilla
PRODUCT_TAIL = re.compile(r"Firefox(?=\s+(?:pour|for)\s*$)")
PRODUCT_BEFORE = re.compile(r"(?<=profileur )Firefox|(?<=Profiler )Firefox|(?<=compte )Firefox|(?<=Firefox )Firefox")
LEGAL_ID = re.compile(r"licen[cs]e|terms|privacy|trademark|copyright|legal|notice|rights|policy-|eula|tos-", re.I)
SKIP_RESOURCES = {"branding/brand.ftl", "toolkit/branding/brandings.ftl"}  # versions NoxBrowser écrites à la main

MSG = re.compile(r"^(-?[A-Za-z][\w-]*)(\s*=\s*)(.*)$")
ATTR = re.compile(r"^(\s+\.[\w-]+\s*=\s*)(.*)$")
VARIANT = re.compile(r"^(\s*\*?\[[^\]]+\]\s*)(.*)$")
PIECES = re.compile(r"(\{(?:[^{}]|\{[^{}]*\})*\}|<[^<>]*>)")


def _text(seg, legal):
    if "Firefox" not in seg and "Mozilla" not in seg:
        return seg
    marks = []

    def keep(m):
        marks.append(m.group(0))
        return f"\x00{len(marks) - 1}\x00"
    seg = PRODUCT_AFTER.sub(keep, seg)
    seg = PRODUCT_BEFORE.sub(keep, seg)
    seg = PRODUCT_TAIL.sub(keep, seg)
    if legal:
        seg = re.sub(r"Firefox", keep, seg)
    seg = seg.replace("Mozilla Firefox", "NoxBrowser").replace("Firefox", "NoxBrowser")
    seg = re.sub(r"\x00(\d+)\x00", lambda m: marks[int(m.group(1))], seg)
    seg = seg.replace("Firefox", '{ "F" }irefox').replace("Mozilla", '{ "M" }ozilla')
    return seg


def _value(v, legal):
    return "".join(p if PIECES.fullmatch(p) else _text(p, legal) for p in PIECES.split(v))


# Messages dont le sens deviendrait faux une fois le nom remplacé (« NoxBrowser est soutenu par Mozilla ») : réécrits.
# Clé : identifiant Fluent ; valeur par langue (la première ligne du message est remplacée, ses suites éventuelles supprimées).
MESSAGES = {
    "cert-error-mitm-mozilla": {
        "fr": "{ -brand-short-name } utilise le magasin d’autorités de certification (CA) entièrement ouvert de { \"M\" }ozilla, une organisation à but non lucratif. Ce magasin de CA aide à garantir que les autorités de certification respectent de bonnes pratiques de sécurité pour protéger les utilisateurs.",
        "en-US": "{ -brand-short-name } uses the completely open certificate authority (CA) store of { \"M\" }ozilla, a non-profit organization. This CA store helps ensure that certificate authorities are following best practices for user security.",
    },
    # NB-06b : les politiques actives sont celles de NoxBrowser lui-même (DisableAppUpdate, télémétrie coupée…), pas
    # celles d'une organisation : « géré par votre organisation » laissait croire à un contrôle extérieur.
    "managed-notice": {
        "fr": "Certains réglages sont fixés par { -brand-short-name } (sécurité, confidentialité, mises à jour par NoxUpdate) : voir les politiques actives.",
        "en-US": "Some settings are set by { -brand-short-name } itself (security, privacy, updates through NoxUpdate): see the active policies.",
    },
    # Bandeau des Paramètres (Firefox 162 : nav-notice, texte dans l'attribut .label ; une valeur commençant par un
    # saut de ligne est écrite telle quelle, attributs compris)
    "managed-notice-nav": {
        "fr": "\n    .label = Certains réglages sont fixés par { -brand-short-name } (sécurité, confidentialité, mises à jour)",
        "en-US": "\n    .label = Some settings are set by { -brand-short-name } itself (security, privacy, updates)",
    },
    "mr2022-onboarding-gratitude-subtitle": {
        "fr": "Merci d’utiliser { -brand-short-name }, le navigateur de NoxLab.",
        "en-US": "Thank you for using { -brand-short-name }, NoxLab's browser.",
    },
    "onboarding-gratitude-security-and-privacy-subtitle": {
        "fr": "Merci d’utiliser { -brand-short-name }, le navigateur de NoxLab.",
        "en-US": "Thank you for using { -brand-short-name }, NoxLab's browser.",
    },
}
PROPERTIES = {
    "certErrorMitM2": {
        "fr": "%S utilise le magasin d’autorités de certification (CA) entièrement ouvert de Mozilla, une organisation à but non lucratif. Ce magasin de CA aide à garantir que les autorités de certification respectent de bonnes pratiques de sécurité pour protéger les utilisateurs.",
        "en-US": "%S uses the completely open certificate authority (CA) store of Mozilla, a non-profit organization. This CA store helps ensure that certificate authorities are following best practices for user security.",
    },
}


def transform_ftl(text, locale="fr"):
    out, msg_id, skipping = [], "", False
    for line in text.split("\n"):
        cr = line.endswith("\r")
        body = line[:-1] if cr else line
        if skipping:
            if body.startswith((" ", "\t")) and body.strip():
                continue  # suite d'un message réécrit
            skipping = False
        if not body.strip() or body.lstrip().startswith("#"):
            out.append(line)
            continue
        m = MSG.match(body)
        if m and m.group(1) in MESSAGES and locale in MESSAGES[m.group(1)]:
            msg_id, skipping = m.group(1), True
            out.append(m.group(1) + " = " + MESSAGES[m.group(1)][locale] + ("\r" if cr else ""))
            continue
        if m:
            msg_id = m.group(1)
            new = m.group(1) + m.group(2) + _value(m.group(3), bool(LEGAL_ID.search(msg_id)))
        else:
            a = ATTR.match(body) or VARIANT.match(body)
            if a:
                new = a.group(1) + _value(a.group(2), bool(LEGAL_ID.search(msg_id)))
            elif body.strip().startswith(("}", "{")) and "->" in body or body.strip() == "}":
                new = body
            else:
                lead = body[: len(body) - len(body.lstrip())]
                new = lead + _value(body.lstrip(), bool(LEGAL_ID.search(msg_id)))
        out.append(new + ("\r" if cr else ""))
    return "\n".join(out)


def transform_properties(text, locale="fr"):
    """Legacy texts (.properties): "Firefox" naming the browser -> "NoxBrowser". Mozilla kept (no escaping possible)."""
    out = []
    for line in text.split("\n"):
        if line.lstrip().startswith("#") or "=" not in line:
            out.append(line)
            continue
        k, v = line.split("=", 1)
        if k.strip() in PROPERTIES and locale in PROPERTIES[k.strip()]:
            out.append(k + "= " + PROPERTIES[k.strip()][locale] + ("\r" if line.endswith("\r") else ""))
            continue
        if LEGAL_ID.search(k):
            out.append(line)
            continue
        v = PRODUCT_AFTER.sub(lambda m: "\x01", v)  # products: none in these files in practice
        out.append(k + "=" + v.replace("Mozilla Firefox", "NoxBrowser").replace("Firefox", "NoxBrowser").replace("\x01", "Firefox"))
    return "\n".join(out)


def resource_id(path, locale):
    """Langpack or omni path -> Fluent resource id ("browser/browser.ftl", "toolkit/about/aboutAddons.ftl")."""
    marker = f"localization/{locale}/"
    i = path.find(marker)
    return path[i + len(marker):] if i >= 0 else None


if __name__ == "__main__":
    import sys
    sample = open(sys.argv[1], encoding="utf-8").read()
    sys.stdout.reconfigure(encoding="utf-8")
    for a, b in zip(sample.split("\n"), transform_ftl(sample).split("\n")):
        if a != b:
            print("-", a, "\n+", b)
