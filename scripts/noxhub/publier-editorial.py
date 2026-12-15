# SPDX-License-Identifier: MPL-2.0
"""NB-11 — Publication du contenu éditorial de NoxHub, sans mise à jour du navigateur.

Source : editorial/noxhub.json (tenu hors du code du navigateur ; règles : editorial/LISEZMOI.md).
Publication : <dépôt>/noxhub.json + noxhub.json.sig, signés avec la clé NoxUpdate (clé protégée de Windows).
NoxBrowser le lit à côté de son manifeste de mises à jour, vérifie la signature et l'affiche s'il est plus récent
que la copie intégrée.

  python -I -X utf8 scripts/noxhub/publier-editorial.py [--verifier] [--depot DOSSIER] [--sans-cle-protegee]

  --verifier : contrôle le fichier, retire ce qui a expiré, n'écrit et ne publie rien.
Codes de sortie : 0 publié ou rien de nouveau, 1 fichier invalide, 2 échec de signature.
Rien de nouveau (contenu identique à la version publiée) : rien n'est publié.
"""
import argparse, datetime, hashlib, json, os, re, shutil, subprocess, sys
from urllib.parse import urlparse

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = os.path.join(ROOT, "editorial", "noxhub.json")
IMG = os.path.join(ROOT, "nox", "runtime", "browser", "noxbrowser", "content", "noxhub", "img")
MEDIAS = os.path.join(ROOT, "editorial", "medias")  # illustrations publiées avec le fichier (« media:nom.webp »)
# NB-12 : images en ligne acceptées seulement depuis des sources officielles (boutiques, éditeurs, sites NoxLab,
# Wikimedia Commons). Ajouter un hôte ici ne demande pas de nouvelle version du navigateur.
IMAGE_HOTES = ["netlify.app", "steamstatic.com", "gog-statics.com", "akamaihd.net", "blizzard.com", "upload.wikimedia.org",
               "cdn1.epicgames.com", "cdn2.unrealengine.com", "hb.imgix.net", "img.itch.zone", "cdn.cdpr.app"]
PUBLISH = os.path.join(ROOT, "scripts", "package", "noxupdate_publish.py")
ETATS = ["Disponible", "Nouveauté", "Travail en cours", "En développement", "Expérimental", "Bientôt disponible"]
# NB-11 : le catalogue (labo, discographie) peut grandir ; l'accueil n'en montre qu'une sélection (« avant »)
LISTES = {("une",): 5, ("noxlabel", "sorties"): 60, ("noxlabel", "clips"): 60, ("noxlabel", "creations"): 6,
          ("noxlabel", "annonces"): 6, ("noxlabel", "liens"): 8, ("labo",): 150, ("bientot",): 6,
          ("gaming", "calendrier"): 20, ("gaming", "aSuivre"): 12, ("reseaux",): 16,
          # NB-12 : gaming d'abord
          ("gaming", "une"): 5, ("gaming", "boutiques"): 20, ("gaming", "nostalgie"): 20, ("gaming", "alternatif"): 20,
          ("chroniques",): 60}
CHAMPS = {"titre", "nom", "surtitre", "sousTitre", "texte", "date", "etat", "type", "lien", "image", "libelle", "expire", "source",
          "disponibilite", "categorie", "avant", "icone", "groupe", "resume", "article", "auteur"}
# Les pourcentages d'AVANCEMENT sont interdits dans l'écosystème NoxLab ; les remises (« −75 % ») restent permises
SANS_POURCENT = ("labo", "bientot", "noxlabel", "une")
DISPOS = ["Disponible", "Nouveauté", "Bientôt disponible"]
ICONES = ["site", "facebook", "facebook-groupe", "instagram", "tiktok", "x", "youtube", "spotify", "applemusic", "amazonmusic", "youtubemusic", "gumroad", "discord", "luna", "nvidia", "xbox", "noxius", "noxpanel", "observatory", "vaelys", "ordosanctus",
          "steam", "gog", "epicgames", "humble", "twitch", "reddit", "deezer", "itch"]
AVANT_MAX = 4
INTERDIT = re.compile(r"pourcent|progress|avancement|percent", re.I)


def erreurs_element(chemin, x):
    e = []
    if not isinstance(x, dict):
        return [f"{chemin} : élément mal formé"]
    for k, v in x.items():
        if k not in CHAMPS:
            e.append(f"{chemin} : champ inconnu « {k} »" + (" (aucun pourcentage d'avancement)" if INTERDIT.search(k) else ""))
        elif k == "avant":
            if not isinstance(v, bool):
                e.append(f"{chemin}.avant : true ou false")
        elif not isinstance(v, str):
            e.append(f"{chemin}.{k} : texte attendu")
        elif re.search(r"\d\s*%", v) and k in ("etat", "texte", "sousTitre") and chemin.startswith(SANS_POURCENT):
            e.append(f"{chemin}.{k} : pas de pourcentage d'avancement")
    if not (x.get("titre") or x.get("nom")):
        e.append(f"{chemin} : titre manquant")
    if x.get("etat") and x["etat"] not in ETATS:
        e.append(f"{chemin} : état « {x['etat']} » inconnu (autorisés : {', '.join(ETATS)})")
    for k in ("lien", "source"):
        if x.get(k) and not str(x[k]).startswith("https://"):
            e.append(f"{chemin}.{k} : adresse HTTPS attendue")
    e += erreurs_image(chemin, x.get("image"))
    if x.get("disponibilite") and x["disponibilite"] not in DISPOS:
        e.append(f"{chemin} : disponibilité « {x['disponibilite']} » inconnue (autorisées : {', '.join(DISPOS)})")
    if x.get("icone") and x["icone"] not in ICONES:
        e.append(f"{chemin} : icône « {x['icone']} » inconnue (autorisées : {', '.join(ICONES)})")
    if x.get("expire") and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", x["expire"]):
        e.append(f"{chemin}.expire : format AAAA-MM-JJ attendu")
    return e


def erreurs_image(chemin, img):
    if not img:
        return []
    if not isinstance(img, str):
        return [f"{chemin}.image : texte attendu"]
    if re.fullmatch(r"[a-z0-9-]+\.webp", img):
        return [] if os.path.exists(os.path.join(IMG, img)) else [f"{chemin}.image : illustration intégrée inconnue ({img})"]
    m = re.fullmatch(r"media:([a-z0-9-]+\.(webp|jpg|png))", img)
    if m:
        f = os.path.join(MEDIAS, m.group(1))
        if not os.path.exists(f):
            return [f"{chemin}.image : {m.group(1)} absent de editorial/medias"]
        return [f"{chemin}.image : {m.group(1)} dépasse 2 Mo"] if os.path.getsize(f) > 2 * 1024 * 1024 else []
    u = urlparse(img)
    if u.scheme != "https" or not any(u.hostname == h or (u.hostname or "").endswith("." + h) for h in IMAGE_HOTES):
        return [f"{chemin}.image : source d'image non autorisée ({img}) — illustration intégrée, media:… ou hôte officiel ({', '.join(IMAGE_HOTES)})"]
    return []


def medias_utilises(d):
    s = json.dumps({k: v for k, v in d.items() if k != "medias"}, ensure_ascii=False)
    return sorted(set(re.findall(r'"media:([a-z0-9-]+\.(?:webp|jpg|png))"', s)))


def verifier_gaming_nb12(d, e):
    g = d.get("gaming", {})
    cats = g.get("categories", {})
    if not isinstance(cats, dict):
        e.append("gaming.categories : objet attendu")
    else:
        for k, c in cats.items():
            if k not in ("moinsCher", "nostalgie", "alternatif") or not isinstance(c, dict) or set(c) - {"image", "texte"}:
                e.append(f"gaming.categories.{k} : rubrique ou champ inconnu (moinsCher, nostalgie, alternatif : image, texte)")
            else:
                e += erreurs_image(f"gaming.categories.{k}", c.get("image"))
    hier = g.get("hier", [])
    if not isinstance(hier, list) or len(hier) > 12:
        e.append("gaming.hier : liste de 12 éléments au plus")
        return
    for i, x in enumerate(hier):
        ch = f"gaming.hier[{i}]"
        if not isinstance(x, dict) or set(x) - {"titre", "texte", "lien", "source", "avant", "apres", "expire"}:
            e.append(f"{ch} : champs titre, texte, lien, source, avant, apres")
            continue
        for k in ("lien", "source"):
            if x.get(k) and not x[k].startswith("https://"):
                e.append(f"{ch}.{k} : adresse HTTPS attendue")
        if not x.get("source"):
            e.append(f"{ch} : source vérifiée obligatoire")
        for k in ("avant", "apres"):
            f = x.get(k)
            if not isinstance(f, dict) or not f.get("titre") or set(f) - {"titre", "texte", "image"}:
                e.append(f"{ch}.{k} : titre (et texte, image) attendus")
            else:
                e += erreurs_image(f"{ch}.{k}", f.get("image"))
    for i, c in enumerate(d.get("chroniques", [])):
        if isinstance(c, dict) and not (c.get("lien") or c.get("article")):
            e.append(f"chroniques[{i}] : texte de l'auteur ou lien vers sa publication originale obligatoire")
        if isinstance(c, dict) and len(c.get("article", "")) > 20000:
            e.append(f"chroniques[{i}].article : 20 000 caractères au plus")
    e += erreurs_image("fond", d.get("fond"))


def nettoyer_et_verifier(d, aujourdhui):
    e, retires = [], []
    if d.get("format") != 1 or d.get("produit") != "NoxHub":
        return d, ["format/produit : 1 / NoxHub attendus"], retires
    for chemin, maxi in LISTES.items():
        parent = d
        for p in chemin[:-1]:
            parent = parent.setdefault(p, {})
        lst = parent.get(chemin[-1], [])
        if not isinstance(lst, list):
            e.append(f"{'.'.join(chemin)} : liste attendue")
            continue
        garde = []
        for i, x in enumerate(lst):
            if isinstance(x, dict) and x.get("expire", "9999") < aujourdhui:
                retires.append(f"{'.'.join(chemin)} : {x.get('titre') or x.get('nom')} (expiré le {x['expire']})")
                continue
            e += erreurs_element(f"{'.'.join(chemin)}[{i}]", x)
            garde.append(x)
        if chemin == ("labo",) and sum(1 for x in garde if isinstance(x, dict) and x.get("avant") is True) > AVANT_MAX:
            e.append(f"labo : {AVANT_MAX} projets mis en avant au plus sur l'accueil (champ « avant »)")
        if len(garde) > maxi:
            e.append(f"{'.'.join(chemin)} : {len(garde)} éléments, {maxi} au plus (la qualité plutôt que la quantité)")
        parent[chemin[-1]] = garde
    hier = d.get("gaming", {}).get("hier")
    if isinstance(hier, list):
        for x in [x for x in hier if isinstance(x, dict) and x.get("expire", "9999") < aujourdhui]:
            retires.append(f"gaming.hier : {x.get('titre')} (expiré le {x['expire']})")
        d["gaming"]["hier"] = [x for x in hier if not (isinstance(x, dict) and x.get("expire", "9999") < aujourdhui)]
    verifier_gaming_nb12(d, e)
    # Empreintes des illustrations publiées avec le fichier : calculées ici, signées avec lui
    d["medias"] = {n: hashlib.sha256(open(os.path.join(MEDIAS, n), "rb").read()).hexdigest()
                   for n in medias_utilises(d) if os.path.exists(os.path.join(MEDIAS, n))}
    if not d["medias"]:
        d.pop("medias")
    return d, e, retires


def contenu(d):
    return json.dumps({k: v for k, v in d.items() if k != "publie"}, ensure_ascii=False, sort_keys=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--verifier", action="store_true")
    ap.add_argument("--depot", default=os.path.join(ROOT, "updates", "alpha"))
    ap.add_argument("--source", default=SRC)
    ap.add_argument("--sans-cle-protegee", action="store_true", help="tests seulement (clé de test)")
    a = ap.parse_args()
    aujourdhui = datetime.date.today().isoformat()
    d = json.load(open(a.source, encoding="utf-8"))
    d, err, retires = nettoyer_et_verifier(d, aujourdhui)
    for r in retires:
        print("retiré :", r)
    if err:
        print("FICHIER ÉDITORIAL INVALIDE — rien n'est publié :")
        for x in err:
            print("  -", x)
        return 1
    if a.verifier:
        print("fichier éditorial valide" + (f" ({len(retires)} élément(s) expiré(s) seraient retirés)" if retires else ""))
        return 0
    cible = os.path.join(a.depot, "noxhub.json")
    try:
        ancien = json.load(open(cible, encoding="utf-8"))
    except (OSError, ValueError):
        ancien = None
    if ancien is not None and contenu(ancien) == contenu(d) and os.path.exists(cible + ".sig"):
        print("rien de nouveau : rien n'est publié (version en ligne :", ancien.get("publie"), ")")
        return 0
    d["publie"] = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
    texte = json.dumps(d, ensure_ascii=False, indent=2) + "\n"
    with open(a.source, "w", encoding="utf-8", newline="\n") as f:
        f.write(texte)
    os.makedirs(a.depot, exist_ok=True)
    # Illustrations d'abord (le fichier signé qui les référence est publié en dernier)
    if d.get("medias"):
        os.makedirs(os.path.join(a.depot, "medias"), exist_ok=True)
        for n in d["medias"]:
            shutil.copyfile(os.path.join(MEDIAS, n), os.path.join(a.depot, "medias", n))
    tmp = cible + ".nouveau"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(texte)
    cmd = [sys.executable, "-I", "-X", "utf8", PUBLISH, "--signer-seulement", tmp]
    if not a.sans_cle_protegee:
        cmd.append("--exiger-cle-protegee")
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode or not os.path.exists(tmp + ".sig"):
        print("SIGNATURE IMPOSSIBLE — rien n'est publié :", (r.stdout + r.stderr).strip()[-400:])
        for f in (tmp, tmp + ".sig"):
            if os.path.exists(f):
                os.remove(f)
        return 2
    os.replace(tmp + ".sig", cible + ".sig.nouveau")
    os.replace(tmp, cible)
    os.replace(cible + ".sig.nouveau", cible + ".sig")
    print("publié :", cible, "—", d["publie"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
