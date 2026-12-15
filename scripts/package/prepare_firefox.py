# SPDX-License-Identifier: MPL-2.0
"""NB-06 — Moteur NoxBrowser préparé à partir des binaires OFFICIELS de Firefox (Mozilla), sans compiler Gecko.

Étapes (toutes vérifiées, échec = arrêt) :
  1. téléchargement depuis archive.mozilla.org (installateur Windows x64 en-US, paquet de langue fr, SHA256SUMS,
     SHA256SUMS.asc, KEY) ; rien n'est installé ;
  2. authenticité : signature GPG de SHA256SUMS par la clé de publication de Mozilla, empreinte de la clé principale
     ÉPINGLÉE ci-dessous (la clé téléchargée seule ne prouve rien) ; SHA-256 de chaque fichier ; signature Authenticode
     valide de chaque .exe/.dll, émise par Mozilla Corporation (ou Microsoft pour les bibliothèques système) ;
  3. extraction de l'installateur par 7-Zip, puis des deux omni.ja (format « optimisé » de Mozilla ; nombre d'entrées
     contrôlé contre le répertoire central) ;
  4. couche Floorp (interface libre MPL-2.0, upstream/floorp épinglé) appliquée comme le fait Floorp sur un moteur
     extrait (feles-build « stage ») : patchs JavaScript tools/patches (git apply, refus au moindre échec), préférences
     static/gecko/pref/override.ini, enregistrement chrome de l'interface (chrome/chrome.manifest), script de démarrage
     dans browser.xhtml (outil de Floorp tools/scripts/xhtml.ts), images du choix d'icône ;
  5. sortie : _work/engine/firefox-<v>/core (binaires Mozilla non modifiés + omni.ja réécrits) et engine.json
     (provenance : empreintes, clé, patchs appliqués, commit Floorp). build_alpha.py --engine <dossier> s'en sert.

Usage : python -I -X utf8 scripts/package/prepare_firefox.py [--version 162.0] [--offline]
"""
import argparse, hashlib, json, os, shutil, struct, subprocess, sys, time, urllib.request, zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
UP = os.path.join(ROOT, "upstream", "floorp")
REL = json.load(open(os.path.join(ROOT, "nox", "release.json"), encoding="utf-8"))
# NB-09 : NOX_FIREFOX_ARCHIVE remplace l'adresse (tests de la maintenance : serveur local simulé) ; la vérification
# GPG avec la clé ÉPINGLÉE, les empreintes et Authenticode restent identiques
ARCHIVE = os.environ.get("NOX_FIREFOX_ARCHIVE") or "https://archive.mozilla.org/pub/firefox/releases/{v}/"
# Clé principale « Mozilla Software Releases <release@mozilla.com> » (publiée par Mozilla, inchangée depuis 2021).
MOZILLA_RELEASE_KEY = "14F26682D0916CDD81E37B6D61B7B526D98F0353"
SEVENZIP = r"C:\Program Files\7-Zip\7z.exe"
DENO = os.path.join(ROOT, "_work", "tools", "deno", "deno.exe")
TRUSTED_SIGNERS = ("Mozilla Corporation", "Microsoft Windows", "Microsoft Corporation", "Microsoft Windows Software Compatibility Publisher")
# Interface Floorp construite : enregistrement chrome identique au paquet officiel de Floorp (chrome/chrome.manifest)
NORANEKO_MANIFEST = [
    "content noraneko noraneko/nora-content/ contentaccessible=yes",
    "content noraneko-modal-child noraneko/nora-content-modal-child/ contentaccessible=yes",
    "content noraneko-newtab noraneko/nora-content-newtab/ contentaccessible=yes",
    "content noraneko-notes noraneko/nora-content-notes/ contentaccessible=yes",
    "content noraneko-pages-aboutdialog noraneko/nora-pages-aboutdialog/ contentaccessible=yes",
    "content noraneko-profile-manager noraneko/nora-content-profile-manager/ contentaccessible=yes",
    "content noraneko-settings noraneko/nora-content-settings/ contentaccessible=yes",
    "content noraneko-skin noraneko/nora-skin/ contentaccessible=yes",
    "content noraneko-startup noraneko/nora-startup/ contentaccessible=yes",
    "content noraneko-welcome noraneko/nora-content-welcome/ contentaccessible=yes",
    "override chrome://browser/content/aboutDialog.xhtml chrome://noraneko-pages-aboutdialog/content/aboutDialog.html",
    "resource noraneko noraneko/nora-resource/ contentaccessible=yes",
]


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def run(cmd, cwd=None, env=None, check=True):
    r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        raise SystemExit(f"échec : {' '.join(cmd)}\n{r.stdout}\n{r.stderr}")
    return r


def rmtree_force(path):
    """Suppression d'un dossier de travail, y compris les fichiers en lecture seule (objets git de omni-tree)."""
    import stat

    def retry(func, p, _exc):
        os.chmod(p, stat.S_IWRITE)
        func(p)
    shutil.rmtree(path, onerror=retry)


class DownloadError(Exception):
    """Téléchargement incomplet ou impossible (réseau) : à distinguer d'un fichier reçu mais refusé (signature)."""


def download(url, dst):
    if os.path.exists(dst):
        return
    log("téléchargement", url)
    tmp = dst + ".part"
    try:
        with urllib.request.urlopen(url, timeout=60) as r, open(tmp, "wb") as f:
            attendu = int(r.headers.get("Content-Length") or -1)
            shutil.copyfileobj(r, f, 1 << 20)
            recu = f.tell()
    except Exception as e:  # noqa: BLE001
        raise DownloadError(f"TÉLÉCHARGEMENT INTERROMPU : {url} ({e})") from e
    # NB-09 : un transfert tronqué ne doit jamais passer pour un fichier complet (il serait refusé ensuite comme
    # « empreinte invalide », ce qui ressemblerait à une attaque)
    if attendu >= 0 and recu != attendu:
        raise DownloadError(f"TÉLÉCHARGEMENT INTERROMPU : {url} ({recu} octets reçus sur {attendu})")
    os.replace(tmp, dst)


def verify_gpg(vendor):
    home = os.path.join(vendor, ".gnupg")
    os.makedirs(home, exist_ok=True)
    def posix(p):  # gpg de Git pour Windows (MSYS) : chemins POSIX
        p = os.path.abspath(p).replace("\\", "/")
        return "/" + p[0].lower() + p[2:] if p[1:2] == ":" else p
    env = dict(os.environ, GNUPGHOME=posix(home))
    run(["gpg", "--batch", "-q", "--import", posix(os.path.join(vendor, "KEY"))], env=env, check=False)
    r = run(["gpg", "--batch", "--status-fd", "1", "--verify", posix(os.path.join(vendor, "SHA256SUMS.asc")), posix(os.path.join(vendor, "SHA256SUMS"))], env=env, check=False)
    valid = [l.split() for l in r.stdout.splitlines() if l.startswith("[GNUPG:] VALIDSIG")]
    if r.returncode != 0 or not valid or "[GNUPG:] GOODSIG" not in r.stdout:
        raise SystemExit("signature GPG de SHA256SUMS invalide\n" + r.stdout + r.stderr)
    primary = valid[0][-1]
    if primary.upper() != MOZILLA_RELEASE_KEY:
        raise SystemExit(f"SHA256SUMS signé par une clé inattendue {primary} (attendu {MOZILLA_RELEASE_KEY})")
    return {"cle": primary, "sousCle": valid[0][2]}


def verify_sums(vendor, files):
    sums = {}
    for line in open(os.path.join(vendor, "SHA256SUMS"), encoding="utf-8"):
        h, _, name = line.strip().partition("  ")
        sums[name] = h
    out = {}
    for remote, local in files.items():
        exp, act = sums.get(remote), sha256(os.path.join(vendor, local))
        if exp != act:
            raise SystemExit(f"SHA-256 de {local} : {act} != {exp} (SHA256SUMS signé)")
        out[local] = act
    return out


def verify_authenticode(core):
    ps = ("$r=@(); Get-ChildItem -LiteralPath '%s' -Recurse -File | Where-Object { $_.Extension -in '.exe','.dll' } | ForEach-Object { $s=Get-AuthenticodeSignature $_.FullName; "
          "$r += [pscustomobject]@{f=$_.FullName.Substring(%d); s=[string]$s.Status; c=($s.SignerCertificate.Subject -replace '^CN=([^,]+).*','$1')} }; $r | ConvertTo-Json -Compress") % (core, len(core) + 1)
    r = run(["powershell", "-NoProfile", "-Command", ps])
    items = json.loads(r.stdout)
    bad = [i for i in items if i["s"] != "Valid" or i["c"] not in TRUSTED_SIGNERS]
    if bad:
        raise SystemExit("signatures Authenticode refusées : " + json.dumps(bad[:10], ensure_ascii=False))
    by = {}
    for i in items:
        by[i["c"]] = by.get(i["c"], 0) + 1
    for f in ("firefox.exe", "xul.dll", "plugin-container.exe", "mozglue.dll", "nss3.dll"):
        if not any(i["f"] == f and i["c"] == "Mozilla Corporation" for i in items):
            raise SystemExit(f"{f} : signature Mozilla Corporation absente")
    return by


def jar_entries(path):
    """Nombre d'entrées annoncé par l'enregistrement de fin de répertoire central (format optimisé compris)."""
    b = open(path, "rb").read()
    i = b.rfind(b"PK\x05\x06")
    return struct.unpack("<H", b[i + 10:i + 12])[0]


def unpack_jar(jar, dst):
    if os.path.exists(dst):
        shutil.rmtree(dst)
    subprocess.run([SEVENZIP, "x", "-y", "-o" + dst, jar], capture_output=True)  # avertissements attendus (format optimisé)
    n = sum(len(fs) for _, _, fs in os.walk(dst))
    if n != jar_entries(jar):
        raise SystemExit(f"{jar} : {n} fichiers extraits, {jar_entries(jar)} annoncés")
    return n


def apply_floorp_patches(tree):
    """tools/patches de Floorp, dans l'ordre de son Patcher (tri par nom, patchs Windows et communs)."""
    pdir = os.path.join(UP, "tools", "patches")
    applied = []
    for name in sorted(os.listdir(pdir)):
        if not name.endswith(".patch") or name.endswith((".darwin.patch", ".linux.patch")):
            continue
        p = os.path.join(pdir, name)
        r = run(["git", "apply", "--whitespace=nowarn", p], cwd=tree, check=False)
        if r.returncode != 0:
            raise SystemExit(f"patch Floorp {name} : ne s'applique pas sur ce Firefox (à porter, jamais à contourner)\n{r.stderr}")
        applied.append({"patch": name, "sha256": sha256(p)})
    return applied


def apply_prefs(tree):
    """static/gecko/pref/override.ini -> browser/defaults/preferences/firefox.js (même règle que override.ps1)."""
    import re
    js = os.path.join(tree, "browser", "defaults", "preferences", "firefox.js")
    text = open(js, encoding="utf-8").read()
    new, n = [], 0
    for line in open(os.path.join(UP, "static", "gecko", "pref", "override.ini"), encoding="utf-8"):
        m = re.match(r"^\s*(@?)([^=#][^=]*?)\s*=\s*(.+?)\s*$", line)
        if not m or line.strip().startswith("#"):
            continue
        locked, name, value = m.group(1) == "@", m.group(2).strip(), m.group(3).strip()
        if not (re.fullmatch(r'".*"', value) or value in ("true", "false") or re.fullmatch(r"[0-9]+", value)):
            value = json.dumps(value)
        fn = "lockPref" if locked else "pref"
        stmt = f'{fn}("{name}", {value});'
        pat = re.compile(r'(pref|lockPref)\("' + re.escape(name) + r'"[^)]*\);')
        if pat.search(text):
            text = pat.sub(lambda _: stmt, text)
        else:
            new.append(stmt)
        n += 1
    if new:
        text += "\n// Floorp custom preferences (static/gecko/pref/override.ini, NB-06)\n" + "\n".join(new) + "\n"
    open(js, "w", encoding="utf-8", newline="\n").write(text)
    return n


def register_ui(tree):
    m = os.path.join(tree, "chrome", "chrome.manifest")
    lines = open(m, encoding="utf-8").read().splitlines()
    lines = [l for l in lines if "noraneko" not in l]
    open(m, "w", encoding="utf-8", newline="\n").write("\n".join(NORANEKO_MANIFEST + lines) + "\n")


def inject_xhtml(tree):
    env = dict(os.environ, DENO_DIR=os.path.join(ROOT, "_work", "deno-cache"), DENO_NO_UPDATE_CHECK="1")
    run([DENO, "run", "-A", os.path.join("tools", "scripts", "xhtml.ts"), tree], cwd=UP, env=env)
    x = open(os.path.join(tree, "browser", "chrome", "browser", "content", "browser", "browser.xhtml"), encoding="utf-8").read()
    if x.count("chrome://noraneko-startup/content/chrome_root.js") != 1:
        raise SystemExit("browser.xhtml : script de démarrage de l'interface absent")


def copy_icons(tree):
    src = os.path.join(UP, "static", "gecko", "custom-app-icons")
    dst = os.path.join(tree, "browser", "chrome", "browser", "content", "browser", "icons")
    os.makedirs(dst, exist_ok=True)
    n = 0
    for f in os.listdir(src) if os.path.isdir(src) else []:
        if f.endswith(".png"):
            shutil.copy2(os.path.join(src, f), os.path.join(dst, f)); n += 1
    return n


def zip_tree(base, dst, exclude_top=()):
    with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for r, ds, fs in os.walk(base):
            rel = os.path.relpath(r, base).replace("\\", "/")
            if rel == ".":
                ds[:] = [d for d in ds if d not in exclude_top and d != ".git"]
            for f in sorted(fs):
                p = os.path.join(r, f)
                n = os.path.relpath(p, base).replace("\\", "/")
                if n == ".gitignore" and rel == ".":
                    continue
                z.write(p, n)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", default=REL.get("engine", {}).get("firefoxVersion", "162.0"))
    ap.add_argument("--offline", action="store_true", help="ne rien télécharger (fichiers déjà présents)")
    a = ap.parse_args()
    v = a.version
    vendor = os.path.join(ROOT, "_work", "vendor", f"firefox-{v}")
    out = os.path.join(ROOT, "_work", "engine", f"firefox-{v}")
    os.makedirs(vendor, exist_ok=True)
    setup = f"Firefox Setup {v}.exe"
    remote = {f"win64/en-US/{setup}": setup, "win64/xpi/fr.xpi": "fr.xpi"}
    if not a.offline:
        base = ARCHIVE.format(v=v)
        for f in ("SHA256SUMS", "SHA256SUMS.asc", "KEY"):
            download(base + f, os.path.join(vendor, f))
        for r, l in remote.items():
            download(base + r.replace(" ", "%20"), os.path.join(vendor, l))
    gpg = verify_gpg(vendor)
    sums = verify_sums(vendor, remote)
    log("authenticité : SHA256SUMS signé par Mozilla", gpg["cle"], "; empreintes conformes")

    extract = os.path.join(vendor, "extract")
    if os.path.exists(extract):
        shutil.rmtree(extract)
    run([SEVENZIP, "x", "-y", "-o" + extract, os.path.join(vendor, setup)])
    core_src = os.path.join(extract, "core")
    signers = verify_authenticode(core_src)
    log("signatures Authenticode valides :", signers)
    import configparser
    ini = configparser.ConfigParser(); ini.read(os.path.join(core_src, "application.ini"), encoding="utf-8")
    if ini["App"]["Vendor"] != "Mozilla" or ini["App"]["Name"] != "Firefox" or ini["App"]["Version"] != v:
        raise SystemExit(f"application.ini inattendu : {dict(ini['App'])}")

    # Arbre dépaqueté au format attendu par les patchs de Floorp : racine = omni.ja, browser/ = browser/omni.ja
    if os.path.exists(out):
        rmtree_force(out)
    tree = os.path.join(out, "omni-tree")
    n1 = unpack_jar(os.path.join(core_src, "omni.ja"), tree)
    n2 = unpack_jar(os.path.join(core_src, "browser", "omni.ja"), os.path.join(tree, "browser"))
    log(f"omni.ja dépaquetés : {n1} + {n2} entrées")
    run(["git", "init", "-q"], cwd=tree)
    run(["git", "add", "-A"], cwd=tree)
    run(["git", "-c", "user.name=nox", "-c", "user.email=nox@local", "commit", "-qm", f"Firefox {v} officiel"], cwd=tree)
    patches = apply_floorp_patches(tree)
    log(f"patchs JavaScript de Floorp appliqués : {len(patches)}")
    nprefs = apply_prefs(tree)
    register_ui(tree)
    inject_xhtml(tree)
    nicons = copy_icons(tree)
    log(f"préférences Floorp : {nprefs} ; interface enregistrée ; browser.xhtml injecté ; {nicons} icônes")
    run(["git", "add", "-A"], cwd=tree)
    run(["git", "-c", "user.name=nox", "-c", "user.email=nox@local", "commit", "-qm", "couche Floorp"], cwd=tree)

    core = os.path.join(out, "core")
    shutil.copytree(core_src, core)
    os.remove(os.path.join(core, "omni.ja")); os.remove(os.path.join(core, "browser", "omni.ja"))
    zip_tree(tree, os.path.join(core, "omni.ja"), exclude_top=("browser",))
    zip_tree(os.path.join(tree, "browser"), os.path.join(core, "browser", "omni.ja"))
    shutil.copy2(os.path.join(vendor, "fr.xpi"), os.path.join(out, "langpack-fr.xpi"))
    floorp = run(["git", "-C", UP, "rev-parse", "HEAD"]).stdout.strip()
    info = {"moteur": "firefox", "version": v, "buildID": ini["App"]["BuildID"], "sourceStamp": ini["App"].get("SourceStamp"),
            "source": ARCHIVE.format(v=v), "gpg": gpg, "sha256": sums, "authenticode": signers,
            "floorpCommit": floorp, "patchsFloorp": patches, "preparéLe": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    json.dump(info, open(os.path.join(out, "engine.json"), "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    log("moteur prêt :", core)


if __name__ == "__main__":
    main()
