"""NoxBrowser — veille de sécurité amont (moteur Firefox officiel + interface Floorp).

Lecture seule : interroge les sources publiques, ne télécharge ni n'installe rien.
  - product-details.mozilla.org : dernière version Firefox, ESR, prochaine sortie ;
  - dépôt mozilla/foundation-security-advisories (via `gh api`) : bulletins MFSA récents ;
  - GitHub Floorp-Projects/Floorp : dernière version publiée de l'interface (information, sans rôle de sécurité
    depuis NB-06 : le moteur est le Firefox officiel, intégré par scripts/package/prepare_firefox.py).

Verdict (code de sortie) :
  0 = à jour, aucun bulletin Firefox postérieur au moteur embarqué ;
  1 = nouvelle version de Firefox disponible sans bulletin critique/élevé ouvert ;
  2 = BLOQUANT : un bulletin de gravité critique ou élevée est corrigé dans une version de Firefox
      plus récente que le moteur embarqué -> ne pas distribuer, reconstruire sur le moteur corrigé.

Usage : python -I -X utf8 scripts/package/check_upstream.py [--json sortie.json]
"""
import argparse, base64, configparser, datetime, json, os, re, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RELEASE = json.load(open(os.path.join(ROOT, "nox", "release.json"), encoding="utf-8"))


def vtuple(v):
    return tuple(int(x) for x in re.findall(r"\d+", v)[:3]) + (0,) * (3 - len(re.findall(r"\d+", v)[:3]))


def http_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "noxbrowser-upstream-check"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def gh(path):
    """API publique de GitHub, sans compte ni outil (NB-09 : la maintenance automatique ne dépend plus de `gh`)."""
    return http_json("https://api.github.com/" + path)


def http_text(url):
    req = urllib.request.Request(url, headers={"User-Agent": "noxbrowser-upstream-check"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8")


def advisories(year, count=8):
    files = [f["name"] for f in gh(f"repos/mozilla/foundation-security-advisories/contents/announce/{year}")
             if f["name"].endswith(".yml")]
    files.sort(key=lambda n: int(re.search(r"-(\d+)\.yml$", n).group(1)))
    res = []
    for name in files[-count:]:
        txt = http_text(f"https://raw.githubusercontent.com/mozilla/foundation-security-advisories/master/announce/{year}/{name}")
        head = txt.split("advisories:")[0]
        fixed = re.findall(r"^-\s*(.+)$", head, re.M)
        impact = (re.search(r"^impact:\s*(\w+)", head, re.M) or [None, "?"])[1]
        res.append({"id": name[:-4].upper().replace("MFSA", "MFSA "), "impact": impact, "fixedIn": fixed,
                    "announced": (re.search(r"^announced:\s*(.+)$", head, re.M) or [None, ""])[1],
                    "cves": len(re.findall(r"^\s+CVE-\d+-\d+:", txt, re.M))})
    return res


def simulated():
    """NB-09, tests de la maintenance : NOX_UPSTREAM_SIMULATION = fichier JSON {firefox: {...}, bulletins: [...],
    floorp: {...}} remplaçant les sources publiques (aucune requête)."""
    p = os.environ.get("NOX_UPSTREAM_SIMULATION")
    return json.load(open(p, encoding="utf-8")) if p else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json")
    a = ap.parse_args()
    gecko = RELEASE["engine"]["firefoxVersion"]
    floorp = RELEASE["ui"]["version"]
    r = {"date": datetime.datetime.now().isoformat(timespec="seconds"),
         "embarque": {"noxbrowser": RELEASE["version"], "moteur": "firefox", "firefox": gecko,
                      "buildID": RELEASE["engine"]["buildID"], "interfaceFloorp": floorp}}

    sim = simulated()
    fx = sim["firefox"] if sim else http_json("https://product-details.mozilla.org/1.0/firefox_versions.json")
    r["firefox"] = {"derniere": fx["LATEST_FIREFOX_VERSION"], "esr": fx.get("FIREFOX_ESR"),
                    "prochaineSortie": fx.get("NEXT_RELEASE_DATE")}

    year = datetime.date.today().year
    if sim:
        adv = sim["bulletins"]
    else:
        adv = advisories(year)
        if len(adv) < 3:
            adv = advisories(year - 1) + adv
    ouverts = []
    for x in adv:
        for f in x["fixedIn"]:
            m = re.match(r"Firefox (\d[\d.]*)$", f.strip())  # Firefox « rapide » uniquement (pas ESR, Thunderbird…)
            if m and vtuple(m.group(1)) > vtuple(gecko):
                ouverts.append({**x, "corrigeDans": f.strip()})
    r["bulletins"] = adv
    r["bulletinsNonCorrigesDansLeMoteur"] = ouverts

    rel = sim["floorp"] if sim else gh("repos/Floorp-Projects/Floorp/releases/latest")
    r["floorp"] = {"derniere": rel["tag_name"].lstrip("v"), "publiee": rel["published_at"], "url": rel["html_url"]}

    bloquant = [o for o in ouverts if o["impact"] in ("critical", "high")]
    maj = vtuple(r["firefox"]["derniere"]) > vtuple(gecko)
    r["interfaceFloorpPlusRecente"] = vtuple(r["floorp"]["derniere"]) > vtuple(floorp)
    r["verdict"] = "BLOQUANT" if bloquant else ("MISE_A_JOUR_DISPONIBLE" if maj else "A_JOUR")

    print(f"NoxBrowser {RELEASE['version']} : moteur Firefox {gecko} (BuildID {RELEASE['engine']['buildID']}), interface Floorp {floorp}")
    print(f"Firefox : dernière {r['firefox']['derniere']}, ESR {r['firefox']['esr']}, prochaine sortie {r['firefox']['prochaineSortie']}")
    print(f"Floorp  : dernière {r['floorp']['derniere']} ({r['floorp']['publiee'][:10]}) — interface seulement"
          + (" ; plus récente que l'interface embarquée" if r["interfaceFloorpPlusRecente"] else ""))
    print("Bulletins récents : " + ", ".join(f"{x['id']} ({x['impact']}, {'/'.join(x['fixedIn'])})" for x in adv[-5:]))
    for o in ouverts:
        print(f"  ! {o['id']} [{o['impact']}] corrigé dans {o['corrigeDans']}, absent du moteur {gecko}")
    print("Verdict :", r["verdict"])
    if a.json:
        os.makedirs(os.path.dirname(os.path.abspath(a.json)), exist_ok=True)
        json.dump(r, open(a.json, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    return {"A_JOUR": 0, "MISE_A_JOUR_DISPONIBLE": 1, "BLOQUANT": 2}[r["verdict"]]


if __name__ == "__main__":
    sys.exit(main())
