"""NoxBrowser — chaîne de publication reproductible d'une version (NB-05b).

Étapes, chacune bloquante :
  1. veille amont (check_upstream.py) : refus si un bulletin de sécurité critique ou élevé est corrigé
     dans une version de Firefox plus récente que le moteur embarqué (ne pas distribuer) ;
  2. construction (build_alpha.py) à partir du moteur Firefox officiel préparé par prepare_firefox.py (NB-06) ;
  3. empreintes SHA-256 des livrables, rappel des tests à rejouer sur l'installation.
Les tests (scripts/test/nb05/*.py) se lancent ensuite sur la version installée : ils pilotent le
navigateur et ne font pas partie de cette chaîne automatique.

Usage : python -I -X utf8 scripts/package/release.py [--skip-ui-build]
Rien n'est publié ni envoyé : les livrables restent dans _work/alpha/dist/.
"""
import json, os, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PY = [sys.executable, "-I", "-X", "utf8"]


def run(args):
    print(">", " ".join(os.path.relpath(a, ROOT) if os.path.isabs(a) and a.startswith(ROOT) else a for a in args), flush=True)
    return subprocess.run(args).returncode


def main():
    rel = json.load(open(os.path.join(ROOT, "nox", "release.json"), encoding="utf-8"))
    rep = os.path.join(ROOT, "_work", "alpha", "dist", f"upstream-check-{rel['version']}.json")
    code = run(PY + [os.path.join(ROOT, "scripts", "package", "check_upstream.py"), "--json", rep])
    if code == 2:
        raise SystemExit("ARRÊT : bulletin de sécurité critique ou élevé non corrigé dans le moteur embarqué. "
                         "Intégrer la version corrigée de Firefox : scripts/package/update_engine.py (UPDATING.md).")
    if code not in (0, 1):
        raise SystemExit("ARRÊT : veille amont impossible (réseau ?) : publication refusée sans vérification.")
    t = time.time()
    if run(PY + [os.path.join(ROOT, "scripts", "package", "build_alpha.py")] + sys.argv[1:]):
        raise SystemExit("ARRÊT : construction échouée.")
    print(f"construction : {time.time() - t:.0f} s")
    dist = os.path.join(ROOT, "_work", "alpha", "dist")
    sums = os.path.join(dist, "SHA256SUMS.txt")
    if os.path.exists(sums):
        print(open(sums, encoding="utf-8").read())
    print("À rejouer sur la version installée (setup /S /desktop) : run-validation.py, sessionstore-privacy.py, "
          "migration-test.py, install-test.py.")


if __name__ == "__main__":
    main()
