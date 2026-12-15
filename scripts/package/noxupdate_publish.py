# SPDX-License-Identifier: MPL-2.0
"""NoxUpdate (NB-05e) — publication d'une version dans un dépôt de mises à jour, avec manifeste signé.

Entrée : l'installateur construit par build_alpha.py (_work/alpha/dist/NoxBrowser-<v>-alpha-win64-setup.exe).
Sortie, dans le dépôt (par défaut le dépôt local de ce PC, <projet>/updates/<canal>/) :
  NoxBrowser-<v>-setup.exe   copie de l'installateur (même installateur pour la version installée et la portable)
  noxupdate.json             manifeste : version, moteur, taille, SHA-256, adresse du paquet, notes
  noxupdate.json.sig         signature ECDSA P-256 / SHA-256 du manifeste (clé privée NoxLab, hors dépôt git)
Le navigateur (NoxUpdate.sys.mjs) n'accepte le manifeste que si la signature est valide pour la clé publique intégrée,
puis vérifie taille et SHA-256 du paquet téléchargé.

Clé privée (NB-09) : de préférence dans le magasin de clés de Windows, NON EXPORTABLE (« NoxLab-NoxUpdate », mise en
place par scripts/proteger-cle-signature.cmd, avec une copie de secours chiffrée par mot de passe) : on signe avec, personne
ne peut la relire. À défaut (avant cette mise en place), l'ancien fichier %USERPROFILE%\\.noxlab\\noxupdate-cle-privee.json.
--exiger-cle-protegee (maintenance automatique) refuse de signer avec le fichier. Sans clé, aucune mise à jour ne pourra
plus être signée : garder la copie de secours chiffrée hors de ce PC.

Usage :
  python -I -X utf8 scripts/package/noxupdate_publish.py [--securite] [--depot DOSSIER] [--base-url URL] [--paquet-url URL] [--notes TEXTE]
    --base-url : adresse publique (HTTPS) où le contenu du dépôt sera servi ; sans elle, adresses file:/// locales.
Rien n'est envoyé en ligne : publier un dépôt HTTPS reste une action manuelle et explicite.
"""
import argparse, hashlib, json, os, re, shutil, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REL = json.load(open(os.path.join(ROOT, "nox", "release.json"), encoding="utf-8"))
KEY = os.path.join(os.environ["USERPROFILE"], ".noxlab", "noxupdate-cle-privee.json")
PUB = os.environ.get("NOX_SIGN_PUB") or os.path.join(ROOT, "nox", "update", "noxupdate-cle-publique.jwk.json")  # autre : tests
KEYNAME = os.environ.get("NOX_SIGN_KEYNAME") or "NoxLab-NoxUpdate"  # clé protégée (magasin de Windows) ; autre nom : tests
CSC = r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
SIGNER = os.path.join(ROOT, "_work", "tools", "NoxSign.exe")


# NB-08 : règles de compatibilité publiées avec le manifeste (NOX_COMPAT_RULES : autre fichier, tests seulement)
COMPAT = os.environ.get("NOX_COMPAT_RULES") or os.path.join(ROOT, "nox", "runtime", "browser", "noxbrowser", "content", "compat", "regles.json")


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def signer():
    src = os.path.join(ROOT, "nox", "tools", "NoxSign.cs")
    if not os.path.exists(SIGNER) or os.path.getmtime(SIGNER) < os.path.getmtime(src):
        os.makedirs(os.path.dirname(SIGNER), exist_ok=True)
        subprocess.run([CSC, "/nologo", "/optimize+", f"/out:{SIGNER}", src], check=True, capture_output=True)
    return SIGNER


def sign_file(path, exiger_protegee=False):
    """Signe `path` (écrit path.sig) avec la clé protégée si elle existe, sinon avec l'ancien fichier de clé (refusé si
    exiger_protegee), puis vérifie la signature avec la clé publique intégrée au navigateur. Rend « protegee » ou « fichier »."""
    exe = signer()
    if subprocess.run([exe, "cng-existe", KEYNAME], capture_output=True).returncode == 0:
        r = subprocess.run([exe, "cng-sign", KEYNAME, path], capture_output=True, text=True, encoding="utf-8", errors="replace")
        mode = "protegee"
    elif exiger_protegee:
        raise SystemExit(f"clé de signature protégée « {KEYNAME} » absente du magasin de Windows : publication refusée "
                         "(lancer scripts\\proteger-cle-signature.cmd dans la session de l'utilisateur)")
    elif os.path.exists(KEY):
        r = subprocess.run([exe, "sign", KEY, path], capture_output=True, text=True, encoding="utf-8", errors="replace")
        mode = "fichier"
    else:
        raise SystemExit("aucune clé de signature NoxUpdate (ni protégée ni fichier) : publication impossible")
    if r.returncode != 0:
        raise SystemExit("signature impossible : " + (r.stderr or r.stdout).strip()[:300])
    v = subprocess.run([exe, "verify", PUB, path], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if v.returncode != 0:
        raise SystemExit("la signature ne correspond pas à la clé publique intégrée : " + v.stdout + v.stderr)
    return mode


def file_url(p):
    return "file:///" + os.path.abspath(p).replace("\\", "/")


def notes_from_changelog(version):
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import changelog  # scripts/package/changelog.py
    return changelog.notes(version)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--depot", default=os.path.join(ROOT, "updates", REL.get("channel", "alpha")))
    ap.add_argument("--base-url", default="")
    ap.add_argument("--paquet-url", default="", help="adresse HTTPS de l'installateur, si elle diffère du dépôt (versions GitHub)")
    ap.add_argument("--securite", action="store_true", help="version qui corrige des failles de sécurité (alerte rouge)")
    ap.add_argument("--notes", default=None)
    ap.add_argument("--setup", default=None, help="installateur à publier (défaut : celui de la version de release.json)")
    ap.add_argument("--version", default=None, help="version publiée (défaut : celle de release.json ; tests : autre version construite)")
    ap.add_argument("--display", default=None)
    ap.add_argument("--exiger-cle-protegee", action="store_true", help="refuser l'ancien fichier de clé (maintenance automatique)")
    ap.add_argument("--signer-seulement", default=None, help="signer ce fichier seulement (état de maintenance), rien d'autre")
    a = ap.parse_args()
    if a.signer_seulement:
        print("signé :", a.signer_seulement, "— clé", sign_file(a.signer_seulement, a.exiger_cle_protegee))
        return
    v = a.version or REL["version"]
    setup = a.setup or os.path.join(ROOT, "_work", "alpha", "dist", f"NoxBrowser-{v}-alpha-win64-setup.exe")
    if not os.path.exists(setup):
        raise SystemExit(f"installateur introuvable : {setup}")
    # HTTPS ; http seulement sur cette machine (127.0.0.1, localhost), pour les dépôts de test (comme NoxUpdate)
    if a.base_url and not (a.base_url.startswith("https://") or re.match(r"^http://(127\.0\.0\.1|localhost)(:\d+)?/", a.base_url)):
        raise SystemExit("--base-url doit être une adresse HTTPS")
    if a.paquet_url and not (a.paquet_url.startswith("https://") or re.match(r"^http://(127\.0\.0\.1|localhost)(:\d+)?/", a.paquet_url)):
        raise SystemExit("--paquet-url doit être une adresse HTTPS")
    os.makedirs(a.depot, exist_ok=True)
    name = f"NoxBrowser-{v}-setup.exe"
    dst = os.path.join(a.depot, name)
    shutil.copyfile(setup, dst)
    rp = os.path.join(ROOT, "_work", "alpha", f"NoxBrowser-{v}", "core", "browser", "noxbrowser-release.json")
    eng = json.load(open(rp, encoding="utf-8")).get("engine", {}) if os.path.exists(rp) else {}
    manifest = {
        "format": 1, "produit": "NoxBrowser", "canal": REL.get("channel", "alpha"),
        "version": v, "displayVersion": a.display or (REL["displayVersion"] if v == REL["version"] else v + " Alpha"),
        "publiee": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "securite": bool(a.securite),
        # NB-06 : « floorp » gardé pour les versions ≤ 0.4.0, qui affichent « Moteur : Firefox X (Floorp Y) »
        "moteur": ({"type": "firefox", "firefox": eng.get("firefox", ""), "buildID": eng.get("buildID", ""),
                    "floorp": "interface " + REL.get("ui", {}).get("version", "")} if eng.get("type") == "firefox"
                   else {"floorp": str(eng.get("floorpVersion", "")).split("@")[0], "firefox": eng.get("gecko", "")}),
        "notes": a.notes if a.notes is not None else notes_from_changelog(v),
        # NB-08 : règles de compatibilité par service (NoxCompat), signées avec le manifeste ; appliquées par les
        # navigateurs installés dès leur vérification, sans nouvelle version
        "compat": json.load(open(COMPAT, encoding="utf-8")),
        "paquet": {"url": a.paquet_url or ((a.base_url.rstrip("/") + "/" + name) if a.base_url else file_url(dst)), "taille": os.path.getsize(dst), "sha256": sha256(dst)},
    }
    mpath = os.path.join(a.depot, "noxupdate.json")
    with open(mpath, "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)
        f.write("\n")
    mode = sign_file(mpath, a.exiger_cle_protegee)
    # Ménage : anciens installateurs du dépôt (seule la version publiée est utile)
    for f in os.listdir(a.depot):
        if re.match(r"NoxBrowser-.+-setup\.exe$", f) and f != name:
            os.remove(os.path.join(a.depot, f))
    print(json.dumps(manifest, ensure_ascii=False, indent=1))
    print("dépôt :", a.depot, "— signature vérifiée avec la clé publique intégrée ; clé", "protégée (magasin de Windows)" if mode == "protegee" else "fichier (non protégée)")


if __name__ == "__main__":
    main()
