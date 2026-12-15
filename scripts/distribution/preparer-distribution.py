# SPDX-License-Identifier: MPL-2.0
"""Distribution publique de NoxBrowser : dépôt GitHub public + page Netlify.

Prépare, EN LOCAL, le dépôt public dans _dist/depot-public (dépôt git séparé, sans l'historique privé) :
  - le code source (licence MPL-2.0) : fichiers suivis par git listés dans distribution/config.json ;
  - site/      : page de téléchargement (distribution/site, version, taille et empreinte remplies), servie par Netlify ;
  - canal/alpha: canal des mises à jour lu par NoxBrowser (noxupdate.json, noxhub.json, médias, signatures) ;
  - README.md, LICENSE (MPL-2.0), netlify.toml.
L'installateur n'est pas dans le dépôt : il est publié comme fichier d'une version (Release) GitHub, à l'adresse
signée dans noxupdate.json.

Rien n'est mis en ligne sans --publier (accord explicite de l'utilisateur requis).

  python -I -X utf8 scripts/distribution/preparer-distribution.py              # préparer la version de release.json
  python -I -X utf8 scripts/distribution/preparer-distribution.py --contenu    # contenu NoxHub seulement (tâche quotidienne)
  python -I -X utf8 scripts/distribution/preparer-distribution.py --publier    # envoyer sur GitHub (après validation)
  python -I -X utf8 scripts/distribution/preparer-distribution.py --test-base http://127.0.0.1:8765
        # essai complet hors ligne dans _dist/test-distribution (adresses locales, rien de publié)

Garde-fous : refus si le moteur n'est pas la dernière version de Firefox (failles connues), si release.json ne pointe
pas vers ce canal, si un fichier privé (rapports, travail, clés, mots de passe) se glisse dans le dépôt public.
La clé privée de signature n'est jamais lue ici : noxupdate_publish.py signe avec la clé protégée de Windows.
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CFG = json.load(open(os.path.join(ROOT, "distribution", "config.json"), encoding="utf-8"))
REL = json.load(open(os.path.join(ROOT, "nox", "release.json"), encoding="utf-8"))
LOCAL = os.path.join(ROOT, "updates", CFG["canal"])  # dépôt local (contenu NoxHub signé par publier-editorial.py)
INTERDITS = re.compile(r"(^|/)(_work|_dist|updates|reports|measurements|editorial|upstream)(/|$)|\.(pem|key|bin|pfx|p12)$"
                       r"|(^|/)(STATE|CLAUDE|AGENTS|UPDATING)\.md$|scripts/(test|measure|maintenance)/", re.I)
SECRETS = re.compile(rb"dharc|keller|franck|gmail\.com|BEGIN (EC |RSA )?PRIVATE KEY|\"d\"\s*:\s*\"", re.I)
# Le nom du compte GitHub figure forcément dans les adresses publiques du dépôt : seule exception admise.
COMPTE = CFG["depot"].split("/")[0].encode()


CONTROLEUR = "scripts/distribution/preparer-distribution.py"  # contient la liste des motifs recherchés


def secret(data, chemin=""):
    if chemin.replace("\\", "/").endswith(CONTROLEUR):
        return None
    return SECRETS.search(re.sub(re.escape(COMPTE), b"", data, flags=re.I))


MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"]


def run(cmd, cwd=None, check=True, capture=False):
    print("  >", " ".join(cmd))
    r = subprocess.run(cmd, cwd=cwd, text=True, encoding="utf-8", capture_output=capture)
    if check and r.returncode:
        raise SystemExit(f"échec ({r.returncode}) : {' '.join(cmd)}\n{(r.stderr or '') if capture else ''}")
    return r


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def raw_base(depot):
    return f"https://raw.githubusercontent.com/{CFG['depot']}/{CFG['branche']}/canal/{CFG['canal']}/"


def verifier_moteur():
    """Pas de distribution d'un moteur dépassé : la dernière version de Firefox corrige peut-être des failles critiques."""
    ours = REL["engine"]["firefoxVersion"]
    with urllib.request.urlopen("https://product-details.mozilla.org/1.0/firefox_versions.json", timeout=30) as r:
        latest = json.load(r)["LATEST_FIREFOX_VERSION"]
    t = lambda v: [int(x) for x in re.findall(r"\d+", v)[:3]] + [0] * (3 - len(re.findall(r"\d+", v)[:3]))
    if t(ours) < t(latest):
        raise SystemExit(f"moteur Firefox {ours} dépassé (dernière : {latest}) : mettre à jour le moteur avant de distribuer")
    print(f"moteur : Firefox {ours}, dernière version publiée par Mozilla ({latest})")


def copier_source(dest):
    files = subprocess.run(["git", "ls-files", "-z", "--", *CFG["fichiersSource"]], cwd=ROOT, capture_output=True,
                           check=True).stdout.decode("utf-8").split("\0")
    n = 0
    for f in filter(None, files):
        if INTERDITS.search(f):
            raise SystemExit(f"fichier privé dans la liste publique : {f}")
        src = os.path.join(ROOT, f)
        if not os.path.isfile(src):
            continue
        data = open(src, "rb").read()
        if secret(data, f) and not f.endswith((".png", ".ico", ".woff2", ".webp", ".jpg")):
            raise SystemExit(f"donnée personnelle ou secrète trouvée dans {f} : fichier refusé")
        d = os.path.join(dest, f)
        os.makedirs(os.path.dirname(d), exist_ok=True)
        with open(d, "wb") as o:
            o.write(data)
        n += 1
    return n


def remplir_site(dest, v, setup_nom, setup_url, taille, empreinte, site_url, source_url):
    src = os.path.join(ROOT, "distribution", "site")
    out = os.path.join(dest, "site")
    shutil.copytree(src, out)
    d = time.localtime()
    vals = {
        "VERSION": v, "VERSION_AFFICHEE": REL["displayVersion"] if v == REL["version"] else v + " Alpha",
        "DATE": f"{d.tm_mday} {MOIS[d.tm_mon - 1]} {d.tm_year}", "TAILLE": f"{taille / 1048576:.0f} Mo",
        "SHA256": empreinte, "NOM_SETUP": setup_nom, "URL_SETUP": setup_url, "URL_SITE": site_url.rstrip("/"),
        "URL_SOURCE": source_url, "URL_VERSIONS": source_url + "/releases", "FIREFOX": REL["engine"]["firefoxVersion"],
    }
    p = os.path.join(out, "index.html")
    html = open(p, encoding="utf-8").read()
    for k, val in vals.items():
        html = html.replace("{{" + k + "}}", val)
    if "{{" in html:
        raise SystemExit("page : champ non rempli " + re.search(r"\{\{\w+\}\}", html).group(0))
    open(p, "w", encoding="utf-8", newline="\n").write(html)


def copier_contenu(canal):
    """Contenu NoxHub déjà signé par publier-editorial.py (le même fichier, la même signature)."""
    for f in ("noxhub.json", "noxhub.json.sig"):
        shutil.copyfile(os.path.join(LOCAL, f), os.path.join(canal, f))
    med = os.path.join(LOCAL, "medias")
    if os.path.isdir(med):
        shutil.rmtree(os.path.join(canal, "medias"), ignore_errors=True)
        shutil.copytree(med, os.path.join(canal, "medias"))
    # maintenance.json (veille de ce PC, toutes les 4 h) n'est pas publié : une copie en ligne serait vite périmée ;
    # NoxBrowser l'ignore sans erreur quand il est absent.


def readme(dest, v, site_url, source_url):
    txt = f"""# NoxBrowser

**La passion du jeu. La liberté du Web.** Un navigateur gaming moderne, personnalisable, nostalgique et léger,
pour Windows 10 et 11 (64 bits).

- Télécharger : {site_url}
- Versions et notes de mise à jour : {source_url}/releases
- Version actuelle : {REL['displayVersion']}, moteur Firefox {REL['engine']['firefoxVersion']} (binaires officiels de
  Mozilla) et interface Floorp {REL['ui']['version']}.

NoxBrowser est un projet indépendant de NoxLab. Il n'est affilié ni à Mozilla ni à Floorp. « Firefox » est une marque
de la Mozilla Foundation ; « Floorp » est une marque de son développeur. Voir [NOTICE.md](NOTICE.md).

## Contenu de ce dépôt

| Chemin | Rôle |
|---|---|
| `nox/` | toutes les modifications NoxBrowser (interface, NoxHub, NoxUpdate, NoxGuard, installateur, patchs Floorp) |
| `scripts/` | récupération de Floorp, application de `nox/`, construction et publication |
| `upstream.lock.json` | version et commit exacts de Floorp utilisés |
| `canal/alpha/` | canal des mises à jour lu par NoxBrowser : fichiers **signés** (manifeste, contenu NoxHub, illustrations) |
| `site/` | page de téléchargement (Netlify) |

Les installateurs sont joints aux versions (Releases). NoxBrowser vérifie la signature du manifeste (ECDSA P-256,
clé publique dans `nox/update/`) puis la taille et l'empreinte SHA-256 de l'installateur avant de l'installer.

## Construire

1. `scripts/fetch-upstream.ps1` : clone de Floorp à la version de `upstream.lock.json`.
2. `scripts/apply-nox.ps1` : application de `nox/`.
3. `python -I -X utf8 scripts/package/release.py` : interface, moteur Firefox officiel vérifié, installateur.

## Licence

Mozilla Public License 2.0 (voir [LICENSE](LICENSE)). Polices Archivo : SIL Open Font License 1.1.
"""
    open(os.path.join(dest, "README.md"), "w", encoding="utf-8", newline="\n").write(txt)


def git_commit(dest, message):
    if not os.path.isdir(os.path.join(dest, ".git")):
        run(["git", "init", "-q", "-b", CFG["branche"]], cwd=dest)
    uid = CFG.get("noreply") or ""
    run(["git", "config", "user.name", CFG["auteurGit"]], cwd=dest)
    run(["git", "config", "user.email", uid], cwd=dest)
    run(["git", "config", "core.autocrlf", "false"], cwd=dest)
    run(["git", "add", "-A"], cwd=dest)
    if not run(["git", "status", "--porcelain"], cwd=dest, capture=True).stdout.strip():
        print("dépôt public : rien de nouveau")
        return False
    run(["git", "commit", "-q", "-m", message], cwd=dest)
    return True


def vider(dest):
    os.makedirs(dest, exist_ok=True)
    for f in os.listdir(dest):
        if f == ".git":
            continue
        p = os.path.join(dest, f)
        shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)


def preparer(a):
    v = REL["version"]
    test = bool(a.test_base)
    dest = os.path.join(ROOT, "_dist", "test-distribution" if test else "depot-public")
    attendu = (a.test_base.rstrip("/") + f"/canal/{CFG['canal']}/noxupdate.json") if test else raw_base(CFG["depot"]) + "noxupdate.json"
    if not test and REL.get("update", {}).get("manifestURL") != attendu:
        raise SystemExit(f"release.json ne pointe pas vers le canal public ({attendu}) : version non distribuable")
    verifier_moteur()
    setup = os.path.join(ROOT, "_work", "alpha", "dist", f"NoxBrowser-{v}-alpha-win64-setup.exe")
    if not os.path.exists(setup):
        raise SystemExit(f"installateur introuvable : {setup} (construire d'abord avec scripts/package/release.py)")
    nom = f"NoxBrowser-{v}-setup.exe"
    source_url = f"https://github.com/{CFG['depot']}"
    paquet_url = (a.test_base.rstrip("/") + "/" + nom) if test else f"{source_url}/releases/download/v{v}/{nom}"
    site_url = a.test_base.rstrip("/") + "/site" if test else CFG["site"]

    vider(dest)
    n = copier_source(dest)
    shutil.copyfile(os.path.join(ROOT, "upstream", "floorp", "LICENSE"), os.path.join(dest, "LICENSE"))
    shutil.copyfile(os.path.join(ROOT, "distribution", "netlify.toml"), os.path.join(dest, "netlify.toml"))
    readme(dest, v, site_url, source_url)
    remplir_site(dest, v, nom, paquet_url, os.path.getsize(setup), sha256(setup), site_url, source_url)

    # Manifeste signé (clé protégée de Windows) avec l'adresse de l'installateur dans les versions GitHub
    sortie = os.path.join(ROOT, "_dist", f"canal-{CFG['canal']}" + ("-test" if test else ""))
    run([sys.executable, "-I", "-X", "utf8", os.path.join(ROOT, "scripts", "package", "noxupdate_publish.py"),
         "--depot", sortie, "--paquet-url", paquet_url, "--exiger-cle-protegee"] + (["--securite"] if a.securite else []),
        capture=True)
    canal = os.path.join(dest, "canal", CFG["canal"])
    os.makedirs(canal, exist_ok=True)
    for f in ("noxupdate.json", "noxupdate.json.sig"):
        shutil.copyfile(os.path.join(sortie, f), os.path.join(canal, f))
    copier_contenu(canal)
    if test:
        shutil.copyfile(os.path.join(sortie, nom), os.path.join(dest, nom))  # servi localement par le test
        print(f"essai prêt : {dest} (servir ce dossier sur {a.test_base})")
        return
    controle_public(dest)
    git_commit(dest, f"NoxBrowser {REL['displayVersion']}")
    m = json.load(open(os.path.join(canal, "noxupdate.json"), encoding="utf-8"))
    print(json.dumps({"depot": dest, "fichiersSource": n, "version": v, "installateur": os.path.join(sortie, nom),
                      "paquet": m["paquet"], "site": site_url}, ensure_ascii=False, indent=1))
    print("Préparé en local. Rien n'est en ligne. Publication (après accord) : --publier")


def controle_public(dest):
    """Dernier contrôle du dépôt public : aucun chemin interdit, aucune donnée personnelle."""
    for base, dirs, files in os.walk(dest):
        dirs[:] = [d for d in dirs if d != ".git"]
        for f in files:
            rel = os.path.relpath(os.path.join(base, f), dest).replace("\\", "/")
            if INTERDITS.search(rel) or f.endswith(".exe"):
                raise SystemExit(f"contrôle : fichier interdit dans le dépôt public : {rel}")
            if f.endswith((".png", ".ico", ".woff2", ".webp", ".jpg", ".sig")):
                continue
            if secret(open(os.path.join(base, f), "rb").read(), rel):
                raise SystemExit(f"contrôle : donnée personnelle ou secrète dans {rel}")
    print("contrôle du dépôt public : OK")


def contenu(a):
    dest = os.path.join(ROOT, "_dist", "depot-public")
    if not os.path.isdir(os.path.join(dest, ".git")):
        raise SystemExit("dépôt public absent : lancer d'abord la préparation complète")
    copier_contenu(os.path.join(dest, "canal", CFG["canal"]))
    controle_public(dest)
    if git_commit(dest, "NoxHub : contenu du " + time.strftime("%Y-%m-%d")) and a.publier:
        run(["git", "push", "-q", "origin", CFG["branche"]], cwd=dest)
        print("contenu NoxHub publié")


def publier():
    dest = os.path.join(ROOT, "_dist", "depot-public")
    v = REL["version"]
    nom = f"NoxBrowser-{v}-setup.exe"
    exe = os.path.join(ROOT, "_dist", f"canal-{CFG['canal']}", nom)
    m = json.load(open(os.path.join(dest, "canal", CFG["canal"], "noxupdate.json"), encoding="utf-8"))
    if m["version"] != v or m["paquet"]["sha256"] != sha256(exe):
        raise SystemExit("installateur et manifeste ne correspondent pas : relancer la préparation")
    controle_public(dest)
    url = f"https://github.com/{CFG['depot']}"
    if run(["gh", "repo", "view", CFG["depot"]], check=False, capture=True).returncode:
        run(["gh", "repo", "create", CFG["depot"], "--public", "--description",
             "NoxBrowser — navigateur gaming pour Windows (NoxLab). Code source MPL-2.0, versions et canal de mises à jour."])
    if run(["git", "remote", "get-url", "origin"], cwd=dest, check=False, capture=True).returncode:
        run(["git", "remote", "add", "origin", url + ".git"], cwd=dest)
    run(["git", "push", "-q", "-u", "origin", CFG["branche"]], cwd=dest)
    if run(["gh", "release", "view", f"v{v}", "-R", CFG["depot"]], check=False, capture=True).returncode:
        run(["gh", "release", "create", f"v{v}", exe, "-R", CFG["depot"], "--target", CFG["branche"],
             "--title", f"NoxBrowser {REL['displayVersion']}", "--notes",
             m["notes"] + f"\n\nEmpreinte SHA-256 de {nom} : `{m['paquet']['sha256']}`"])
    deployer_page(dest)
    print(f"publié : {url} — page : {CFG['site']}")


def deployer_page(dest):
    """Page de téléchargement : déploiement Netlify du dossier site/ (compte Netlify déjà connecté sur ce PC).
    Lancé hors du dépôt public, pour qu'aucun dossier .netlify n'y soit créé."""
    npx = shutil.which("npx")
    if not npx or not CFG.get("netlifySite"):
        print("page : Netlify non configuré sur ce PC, page non déployée")
        return
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        run([npx, "-y", "netlify-cli", "deploy", "--prod", "--dir", os.path.join(dest, "site"),
             "--site", CFG["netlifySite"], "--message", f"NoxBrowser {REL['displayVersion']}"], cwd=tmp)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--contenu", action="store_true", help="contenu NoxHub seulement")
    ap.add_argument("--publier", action="store_true", help="mettre en ligne (accord explicite de l'utilisateur)")
    ap.add_argument("--securite", action="store_true", help="version qui corrige une faille (alerte rouge dans NoxUpdate)")
    ap.add_argument("--test-base", default="", help="essai local : adresse http://127.0.0.1:PORT qui servira l'essai")
    a = ap.parse_args()
    if a.test_base and not re.match(r"^http://(127\.0\.0\.1|localhost)(:\d+)?$", a.test_base.rstrip("/")):
        raise SystemExit("--test-base : adresse locale seulement")
    if a.contenu:
        contenu(a)
    elif a.publier:
        publier()
    else:
        preparer(a)


if __name__ == "__main__":
    main()
