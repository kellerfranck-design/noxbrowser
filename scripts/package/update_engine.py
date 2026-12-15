# SPDX-License-Identifier: MPL-2.0
"""NB-06 — intégration d'une nouvelle version de Firefox dans NoxBrowser, en une commande reproductible.

Étapes, chacune bloquante (rien n'est publié ni installé chez l'utilisateur) :
  1. version cible : --firefox X, sinon la dernière version publiée par Mozilla (product-details.mozilla.org) ;
  2. préparation du moteur (prepare_firefox.py) : téléchargement depuis archive.mozilla.org, vérification GPG
     (clé de publication de Mozilla épinglée), SHA256SUMS, Authenticode « Mozilla Corporation », puis couche
     JavaScript de Floorp. Un patch Floorp qui ne s'applique plus ARRÊTE tout (incompatibilité à corriger) ;
  3. nox/release.json (section engine, version NoxBrowser) et upstream.lock.json (section engine) mis à jour ;
  4. veille + construction (release.py : refus si un bulletin grave reste ouvert) ;
  5. installation d'une copie de TEST (_work/engine-test/NoxBrowser-<version>, sans intégration Windows) et
     contrôles automatiques sur des profils de TEST : engine-security, identity-check, features-check, guard-check ;
  6. affichage de la commande de publication NoxUpdate (à lancer à la main après relecture).

Usage : python -I -X utf8 scripts/package/update_engine.py --nox-version 0.5.1 [--firefox 162.0.1] [--skip-ui-build] [--skip-tests]
"""
import argparse, json, os, re, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PY = [sys.executable, "-I", "-X", "utf8"]
REL_PATH = os.path.join(ROOT, "nox", "release.json")
LOCK_PATH = os.path.join(ROOT, "upstream.lock.json")


def run(args, env=None):
    print(">", " ".join(os.path.relpath(a, ROOT) if os.path.isabs(a) and a.startswith(ROOT) else a for a in args), flush=True)
    return subprocess.run(args, env=env).returncode


def latest_firefox():
    req = urllib.request.Request("https://product-details.mozilla.org/1.0/firefox_versions.json", headers={"User-Agent": "noxbrowser-update-engine"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)["LATEST_FIREFOX_VERSION"]


def save_json(path, data):
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--firefox", help="version de Firefox (défaut : dernière publiée)")
    ap.add_argument("--nox-version", required=True, help="nouvelle version NoxBrowser, par ex. 0.5.1")
    ap.add_argument("--skip-ui-build", action="store_true", help="interface Floorp déjà construite (même commit)")
    ap.add_argument("--skip-tests", action="store_true")
    a = ap.parse_args()
    if not re.fullmatch(r"\d+\.\d+\.\d+", a.nox_version):
        raise SystemExit("--nox-version : format x.y.z attendu")
    fx = a.firefox or latest_firefox()
    print(f"Firefox cible : {fx} ; NoxBrowser {a.nox_version}")

    if run(PY + [os.path.join(ROOT, "scripts", "package", "prepare_firefox.py"), "--version", fx]):
        raise SystemExit("ARRÊT : moteur refusé ou couche Floorp inapplicable (voir ci-dessus). Rien n'a été modifié.")
    eng = json.load(open(os.path.join(ROOT, "_work", "engine", f"firefox-{fx}", "engine.json"), encoding="utf-8"))

    rel = json.load(open(REL_PATH, encoding="utf-8"))
    rel["version"], rel["displayVersion"] = a.nox_version, f"{a.nox_version} Alpha"
    rel["engine"].update({"firefoxVersion": eng["version"], "buildID": eng["buildID"],
                          "source": f"https://archive.mozilla.org/pub/firefox/releases/{eng['version']}/"})
    save_json(REL_PATH, rel)
    lock = json.load(open(LOCK_PATH, encoding="utf-8"))
    lock["engine"].update({"version": eng["version"], "buildID": eng["buildID"], "source": rel["engine"]["source"],
                           "installerSha256": eng["sha256"][f"Firefox Setup {eng['version']}.exe"], "langpackFrSha256": eng["sha256"]["fr.xpi"]})
    save_json(LOCK_PATH, lock)
    print(f"release.json et upstream.lock.json : Firefox {eng['version']} ({eng['buildID']})")

    if run(PY + [os.path.join(ROOT, "scripts", "package", "release.py")] + (["--skip-ui-build"] if a.skip_ui_build else [])):
        raise SystemExit("ARRÊT : veille ou construction refusée.")

    if not a.skip_tests:
        test_dir = os.path.join(ROOT, "_work", "engine-test", f"NoxBrowser-{a.nox_version}")
        setup = os.path.join(ROOT, "_work", "alpha", "dist", f"NoxBrowser-{a.nox_version}-alpha-win64-setup.exe")
        if run(["powershell", "-NoProfile", "-Command", f"Start-Process '{setup}' -ArgumentList '/S','/sans-integration','/dir={test_dir}' -Wait"]):
            raise SystemExit("ARRÊT : installation de test impossible.")
        env = dict(os.environ, NOX_INSTALL=test_dir)
        failed = []
        for t in ("nb06/engine-security.py", "nb05c/identity-check.py", "nb05c/features-check.py", "nb05e/guard-check.py"):
            if run(PY + [os.path.join(ROOT, "scripts", "test", *t.split("/"))], env=env):
                failed.append(t)
        if failed:
            raise SystemExit("ARRÊT : contrôles en échec : " + ", ".join(failed) + " — ne pas publier.")
        print("Contrôles automatiques réussis.")
    print("\nÀ faire avant publication : relire CHANGELOG.md (bulletins couverts), puis :")
    print(f"  python -I -X utf8 scripts/package/noxupdate_publish.py --version {a.nox_version} --securite")
    print("  (--securite si la version corrige des bulletins de sécurité)")


if __name__ == "__main__":
    main()
