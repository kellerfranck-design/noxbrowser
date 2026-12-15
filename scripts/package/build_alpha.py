# SPDX-License-Identifier: MPL-2.0
"""Fabrication de NoxBrowser Alpha (Windows x64), sans compiler Gecko.

Principe (voir reports/NB-06-moteur-firefox.md ; avant NB-06 : reports/NB-05-validation.md) :
  1. Interface Floorp + couche NoxBrowser construites en production par Vite (feles-build,
     phase before-mach), depuis le source Floorp épinglé (upstream.lock.json).
  2. Moteur (NB-06) : binaires OFFICIELS de Firefox, signés par Mozilla Corporation et NON modifiés,
     préparés par scripts/package/prepare_firefox.py (vérification GPG/SHA256SUMS/Authenticode, puis
     couche JavaScript de Floorp appliquée aux deux omni.ja). Seuls les omni.ja (archives de ressources,
     non signées) sont réécrits ici : interface Floorp construite, marque et modules NoxBrowser.
  3. Identité NoxBrowser (nom, fabricant, profils, nom d'instance) : core/browser/noxbrowser.ini,
     transmis par le lanceur NoxBrowser.exe (C#, compilé avec le csc.exe fourni par Windows).
  4. Mises à jour de Firefox coupées (politique DisableAppUpdate) : elles remplaceraient NoxBrowser
     par Firefox. Les mises à jour de NoxBrowser passent par NoxUpdate (UPDATING.md).

Usage : python -I -X utf8 scripts/package/build_alpha.py [--skip-ui-build] [--source <moteur préparé>]
Sorties : _work/alpha/NoxBrowser-<version>/ (dossier installé), _work/alpha/dist/ (archives, empreintes).
Charge machine : build Vite ~1-2 min en priorité basse ; le reste est de la copie et de la compression.
"""
import argparse, configparser, hashlib, io, json, os, re, shutil, subprocess, sys, time, zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
UP = os.path.join(ROOT, "upstream", "floorp")
NOX = os.path.join(ROOT, "nox")
REL = json.load(open(os.path.join(NOX, "release.json"), encoding="utf-8"))
VERSION = REL["version"]
OUT = os.path.join(ROOT, "_work", "alpha")
STAGE = os.path.join(OUT, f"NoxBrowser-{VERSION}")
CORE = os.path.join(STAGE, "core")
DIST = os.path.join(OUT, "dist")
BELOW_NORMAL = 0x00004000
ENGINE_EXE = "noxbrowser.exe"  # NB-05c : exécutable du moteur renommé (binaire signé inchangé)
ENG = REL["engine"]
UI = REL["ui"]
ENGINE_DIR = os.path.join(ROOT, "_work", "engine", f"firefox-{ENG['firefoxVersion']}")

# Fichiers du moteur officiel non repris : programme de mise à jour de Firefox et son état, service de maintenance
# (service Windows des mises à jour de Firefox) et son installateur, désinstalleur, journaux d'installation, agent de
# navigateur par défaut (tâche planifiée), lanceur de fenêtre privée et lanceur de bureau (ils démarreraient le moteur
# sans l'identité NoxBrowser), application.ini (identité Firefox et adresse d'envoi des rapports de plantage à Mozilla :
# l'identité vient de noxbrowser.ini, sans section [Crash Reporter], donc aucun rapport n'est envoyé).
EXCLUDE = {"uninstall", "updater.exe", "updater.ini", "update-settings.ini", "precomplete", "removed-files",
           "install.log", "installation_telemetry.json", "default-browser-agent.exe", "private_browsing.exe",
           "private_browsing.VisualElementsManifest.xml", "application.ini",
           "maintenanceservice.exe", "maintenanceservice_installer.exe", "desktop-launcher"}

# Interface Floorp construite -> emplacement dans omni.ja (même organisation que le build officiel)
UI_MOUNTS = {
    "nora-content": "bridge/loader-features/_dist", "nora-startup": "bridge/startup/_dist",
    "nora-skin": "browser-features/skin", "nora-resource": "bridge/loader-modules/_dist",
    "nora-content-newtab": "browser-features/pages-newtab/_dist", "nora-content-settings": "browser-features/pages-settings/_dist",
    "nora-content-welcome": "browser-features/pages-welcome/_dist", "nora-content-notes": "browser-features/pages-notes/_dist",
    "nora-content-modal-child": "browser-features/pages-modal-child/_dist",
    "nora-content-profile-manager": "browser-features/pages-profile-manager/_dist",
    "nora-pages-aboutdialog": "browser-features/pages-aboutDialog/_dist",
}
UI_SKIP = re.compile(r"(^|/)(jar\.mn|moz\.build|deno\.json|LEPTON|[^/]*\.md|[^/]*\.map)$")

BRANDING = "chrome/browser/content/branding/"
ICONS = {"icon16.png": "noxbrowser-16.png", "icon32.png": "noxbrowser-32.png", "icon48.png": "noxbrowser-48.png",
         "icon64.png": "noxbrowser-64.png", "icon128.png": "noxbrowser-128.png", "about-logo.png": "noxbrowser-128.png",
         "about-logo@2x.png": "noxbrowser-256.png", "about-logo.svg": "noxbrowser.svg", "about.png": "noxbrowser-256.png"}


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def ps(cmd):
    return subprocess.run(["powershell", "-NoProfile", "-Command", cmd], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout.strip()


def check_source(src):
    """Le moteur doit être le Firefox officiel de la version épinglée, préparé par prepare_firefox.py, signatures valides."""
    ini = configparser.ConfigParser(); ini.read(os.path.join(src, "application.ini"), encoding="utf-8")
    plat = configparser.ConfigParser(); plat.read(os.path.join(src, "platform.ini"), encoding="utf-8")
    version, build, milestone = ini["App"]["Version"], ini["App"]["BuildID"], plat["Build"]["Milestone"]
    vendor, name = ini["App"].get("Vendor"), ini["App"].get("Name")
    problems = []
    if (vendor, name) != ("Mozilla", "Firefox"):
        problems.append(f"moteur {vendor} {name}, attendu Mozilla Firefox")
    if version != ENG["firefoxVersion"] or milestone != ENG["firefoxVersion"]:
        problems.append(f"version du moteur {version} (Gecko {milestone}) != {ENG['firefoxVersion']} (nox/release.json)")
    if build != ENG["buildID"]:
        problems.append(f"BuildID {build} != {ENG['buildID']}")
    prep = os.path.join(os.path.dirname(os.path.abspath(src)), "engine.json")
    info = json.load(open(prep, encoding="utf-8")) if os.path.exists(prep) else {}
    if info.get("version") != version or info.get("buildID") != build:
        problems.append(f"{prep} absent ou d'une autre version : relancer scripts/package/prepare_firefox.py")
    lock = json.load(open(os.path.join(ROOT, "upstream.lock.json"), encoding="utf-8"))
    head = subprocess.run(["git", "-C", UP, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    if not (UI["commit"] == lock["upstream"]["commit"] == info.get("floorpCommit") == head):
        problems.append(f"interface Floorp incohérente : release.json {UI['commit'][:10]}, lock {lock['upstream']['commit'][:10]}, "
                        f"moteur préparé avec {str(info.get('floorpCommit'))[:10]}, upstream/floorp {head[:10]}")
    if lock.get("engine", {}).get("buildID") != build:
        problems.append("upstream.lock.json ne décrit pas ce moteur")
    sigs = {}
    for f in ("firefox.exe", "xul.dll", "plugin-container.exe", "mozglue.dll", "nss3.dll"):
        out = ps(f"$s=Get-AuthenticodeSignature -LiteralPath '{os.path.join(src, f)}'; \"$($s.Status)|$($s.SignerCertificate.Subject)\"")
        status, _, subject = out.partition("|")
        sigs[f] = {"status": status, "signer": subject}
        if status != "Valid" or f"O={ENG['signer']}" not in subject:
            problems.append(f"signature de {f} : {status} {subject}")
    with zipfile.ZipFile(os.path.join(src, "omni.ja")) as z:
        if b"noraneko-startup" not in z.read("chrome/chrome.manifest"):
            problems.append("omni.ja sans la couche Floorp (prepare_firefox.py non appliqué)")
    if problems:
        raise SystemExit("Moteur refusé :\n - " + "\n - ".join(problems))
    log("moteur : Firefox", version, "build", build, f"— signatures valides ({ENG['signer']}) ; interface Floorp {UI['version']} @ {UI['commit'][:10]}")
    return {"type": "firefox", "firefox": version, "gecko": milestone, "buildID": build, "signatures": sigs,
            "sourceStamp": info.get("sourceStamp"), "source": info.get("source"), "sha256": info.get("sha256"),
            "patchsFloorp": len(info.get("patchsFloorp", []))}


def build_ui():
    """Interface Floorp + fonctions NoxBrowser, en production (Vite), priorité basse."""
    subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", os.path.join(ROOT, "scripts", "apply-nox.ps1")], check=True)
    env = dict(os.environ, DENO_DIR=os.path.join(ROOT, "_work", "deno-cache"), DENO_NO_UPDATE_CHECK="1")
    deno = os.path.join(ROOT, "_work", "tools", "deno", "deno.exe")
    env["PATH"] = os.path.dirname(deno) + os.pathsep + env["PATH"]
    t = time.time()
    with open(os.path.join(OUT, "ui-build.log"), "w", encoding="utf-8") as lg:
        r = subprocess.run([deno, "task", "feles-build", "build", "--phase", "before-mach"], cwd=UP, env=env,
                           stdout=lg, stderr=subprocess.STDOUT, creationflags=BELOW_NORMAL)
    if r.returncode != 0:
        raise SystemExit(f"build de l'interface échoué (voir {OUT}\\ui-build.log)")
    log(f"interface construite en {time.time() - t:.0f} s")


def ui_entries():
    """{chemin dans omni.ja: chemin disque} pour l'interface construite."""
    out = {}
    for mount, rel in UI_MOUNTS.items():
        base = os.path.join(UP, rel)
        if not os.path.isdir(base):
            raise SystemExit(f"interface non construite : {base} (relancer sans --skip-ui-build)")
        for r, _, fs in os.walk(base, followlinks=True):
            for f in fs:
                p = os.path.relpath(os.path.join(r, f), base).replace("\\", "/")
                if not UI_SKIP.search(p):
                    out[f"chrome/noraneko/{mount}/{p}"] = os.path.join(r, f)
    return out


def repack(path, drop_prefixes=(), replace=None, add=None, edit=None):
    """Réécrit une archive omni.ja : supprime, remplace, ajoute des entrées. Compression conservée."""
    replace, add, edit = replace or {}, add or {}, edit or {}
    src = zipfile.ZipFile(path)
    buf = io.BytesIO()
    written = set()
    with zipfile.ZipFile(buf, "w") as dst:
        for info in src.infolist():
            n = info.filename
            if any(n.startswith(p) for p in drop_prefixes):
                continue
            data = src.read(n)
            if n in replace:
                data = replace[n]() if callable(replace[n]) else replace[n]
            if n in edit:
                data = edit[n](data)
            zi = zipfile.ZipInfo(n, date_time=info.date_time); zi.compress_type = info.compress_type; zi.external_attr = info.external_attr
            dst.writestr(zi, data); written.add(n)
        for n, data in sorted(add.items()):
            if n in written:
                continue
            zi = zipfile.ZipInfo(n, date_time=(2026, 1, 1, 0, 0, 0)); zi.compress_type = zipfile.ZIP_DEFLATED
            dst.writestr(zi, data() if callable(data) else data)
    src.close()
    missing = [n for n in replace if n not in written]
    if missing:
        raise SystemExit(f"{path} : entrées attendues absentes {missing[:5]}")
    with open(path, "wb") as f:
        f.write(buf.getvalue())


def read(p):
    return open(p, "rb").read()


# NB-05c : identité des textes de Firefox (voir nox/tools/rebrand_l10n.py)
sys.path.insert(0, os.path.join(NOX, "tools"))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rebrand_l10n  # noqa: E402
import changelog  # noqa: E402

# Anciens textes (.properties) du paquet de langue français remplacés par un « override » chrome (indépendant de la
# langue : la version française est servie, NoxBrowser étant livré en français).
LEGACY_FR = {
    "browser/chrome/fr/locale/browser/appstrings.properties": "chrome://browser/locale/appstrings.properties",
    "chrome/fr/locale/fr/global/appstrings.properties": "chrome://global/locale/appstrings.properties",
    "chrome/fr/locale/fr/pipnss/pipnss.properties": "chrome://pipnss/locale/pipnss.properties",
}


def l10n_fr_overrides(langpack):
    """Copies corrigées des textes du paquet de langue français : {chemin dans browser/omni.ja: octets}, liste des
    ressources Fluent remplacées, lignes « override » pour le manifeste chrome."""
    add, resids, manifest = {}, [], []
    with zipfile.ZipFile(langpack) as z:
        for n in z.namelist():
            if n.endswith(".ftl"):
                rid = rebrand_l10n.resource_id(n, "fr")
                if not rid or rid in rebrand_l10n.SKIP_RESOURCES:
                    continue
                t = z.read(n).decode("utf-8")
                u = rebrand_l10n.transform_ftl(t, "fr")
                if u != t:
                    add["noxbrowser/content/l10n/fr/" + rid] = u.encode("utf-8")
                    resids.append(rid)
            elif n in LEGACY_FR:
                t = z.read(n).decode("utf-8")
                u = rebrand_l10n.transform_properties(t, "fr")
                if u != t:
                    target = "noxbrowser/content/l10n-legacy/" + os.path.basename(os.path.dirname(n)) + "-" + os.path.basename(n)
                    add[target] = u.encode("utf-8")
                    manifest.append(f"override {LEGACY_FR[n]} chrome://noxbrowser/content/{target[len('noxbrowser/content/'):]}")
    resids.sort()
    module = ("// SPDX-License-Identifier: MPL-2.0\n// Généré par scripts/package/build_alpha.py (NB-05c) : ressources Fluent du paquet de langue\n"
              "// remplacées par une copie corrigée (nox/tools/rebrand_l10n.py). Ne pas modifier à la main.\n"
              "export const OVERRIDES = " + json.dumps({"fr": resids}, indent=1) + ";\n")
    add["noxbrowser/content/modules/NoxL10nOverrides.sys.mjs"] = module.encode("utf-8")
    return add, resids, manifest


def l10n_en_edits(omni):
    """Textes anglais (en-US) intégrés à une archive omni.ja : corrigés sur place."""
    edits = {}
    with zipfile.ZipFile(omni) as z:
        for n in z.namelist():
            if n.endswith(".ftl") and "localization/en-US/" in n:
                rid = rebrand_l10n.resource_id(n, "en-US")
                if rid in rebrand_l10n.SKIP_RESOURCES:
                    continue
                t = z.read(n).decode("utf-8")
                if rebrand_l10n.transform_ftl(t, "en-US") != t:
                    edits[n] = lambda d: rebrand_l10n.transform_ftl(d.decode("utf-8"), "en-US").encode("utf-8")
    return edits


# NB-05c : illustrations et logos hérités (renard « Kit » de Firefox, logo Firefox) remplacés par le logo NoxBrowser.
# Exclus, car ils désignent le vrai produit Firefox : les images des outils de développement (débogage à distance
# d'un Firefox), et firefox-view.svg (icône de la fonction « Vue des onglets », sans logo).
BRAND_IMAGE = re.compile(r"(^|/)kit-[^/]*\.(svg|png)$|fox[^/]*\.(svg|png)$|firefox[^/]*\.(svg|png)$", re.I)
BRAND_IMAGE_KEEP = re.compile(r"^chrome/devtools/|firefox-view\.svg$")


def solid_png(r, g, b):
    """PNG 1×1 d'une couleur unie."""
    import struct, zlib

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes([0, r, g, b]))) + chunk(b"IEND", b""))


# NB-06 : logotype NoxBrowser (texte) à la place des logotypes Firefox du dossier branding de Mozilla (marque déposée).
WORDMARK = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 359 80" fill="context-fill light-dark(#0e0e0d, #f3efe6)">'
            '<text x="0" y="61" font-family="Segoe UI Variable Display, Segoe UI, sans-serif" font-size="66" font-weight="600" '
            'letter-spacing="-1">NoxBrowser</text></svg>\n').encode("utf-8")


def brand_images(names, data_of):
    """{entrée: fonction de remplacement} pour les images héritées. Icônes monochromes (context-fill) → logo
    symbolique ; autres SVG → logo couleur ; PNG → logo PNG 256 px."""
    icons = os.path.join(NOX, "brand", "icons")
    color, symbolic, png = (read(os.path.join(icons, f)) for f in ("noxbrowser.svg", "noxbrowser-symbolic.svg", "noxbrowser-256.png"))
    out = {}
    # Restes de la marque Floorp dans le dossier branding : fond de l'ancienne fenêtre « À propos » (uni anthracite)
    # et icône de la navigation privée.
    for n in names:
        if n == BRANDING + "floorp-background.png":
            out[n] = solid_png(0x0E, 0x0E, 0x0D)
        elif n == BRANDING + "floorp-pb-toolbar-icon.ico":
            out[n] = read(os.path.join(icons, "noxbrowser.ico"))
        # NB-06 : le dossier branding vient désormais de Firefox (marque de Mozilla) : toutes ses images sont remplacées.
        elif n.startswith(BRANDING) and re.search(r"wordmark[^/]*\.svg$", n):
            out[n] = WORDMARK
        elif n.startswith(BRANDING) and n.endswith(".ico"):
            out[n] = read(os.path.join(icons, "noxbrowser.ico"))
        elif n.startswith(BRANDING) and n.endswith(".png"):
            out[n] = png
        elif n.startswith(BRANDING) and n.endswith(".svg"):
            out[n] = color
    for n in names:
        if n in out or not BRAND_IMAGE.search(n) or BRAND_IMAGE_KEEP.search(n):
            continue
        if n.lower().endswith(".png"):
            out[n] = png
        else:
            out[n] = symbolic if b"context-fill" in data_of(n) else color
    return out


# NB-06 : BuildID propre à chaque construction NoxBrowser (date et heure, croissant). Firefox compare version et BuildID
# de l'application au dernier lancement du profil : un changement vide le cache de démarrage (les omni.ja réécrits sont
# relus), ce que faisait le « buildid2 » du moteur Floorp. Un BuildID plus ancien (retour arrière) est une rétrogradation
# que le moteur Mozilla bloque : voir NoxBrowser.cs (garde de profil) et reports/NB-06-moteur-firefox.md.
APP_BUILD_ID = time.strftime("%Y%m%d%H%M%S")


def build_identity():
    v = ENG["firefoxVersion"]
    ini = (
        "; Identité NoxBrowser, transmise au moteur par NoxBrowser.exe (variable XUL_APP_FILE).\n"
        "; Version et ID restent ceux du moteur Firefox : compatibilité des extensions et des paquets\n"
        "; de langue. BuildID : celui de la construction NoxBrowser. Version NoxBrowser : noxbrowser-release.json.\n"
        "; Pas de section [Crash Reporter] : aucun rapport de plantage n'est envoyé.\n"
        "[App]\n"
        f"Vendor={REL['vendor']}\nName={REL['name']}\nRemotingName={REL['remotingName']}\n"
        f"Version={v}\n"
        f"Profile={REL['profileDir']}\nBuildID={APP_BUILD_ID}\n"
        "ID={ec8030f7-c20a-464f-9b0e-13a3a9e97384}\n\n"
        f"[Gecko]\nMinVersion={v}\nMaxVersion={v}\n\n"
        "[XRE]\nEnableProfileMigrator=0\n"
    )
    return ini.replace("\n", "\r\n").encode("utf-8")


def package_prefs():
    v = REL
    lines = [
        "// SPDX-License-Identifier: MPL-2.0",
        "// Valeurs propres à NoxBrowser installé (absentes du mode développement).",
        f'pref("noxbrowser.version", "{v["version"]}");',
        f'pref("noxbrowser.channel", "{v.get("channel", "alpha")}");',
        f'pref("noxbrowser.displayVersion", "{v["displayVersion"]}");',
        'pref("noxbrowser.packaged", true);',
        # NB-05e : source des mises à jour NoxUpdate (manifeste signé)
        f'pref("noxbrowser.update.manifestURL", {json.dumps(v.get("update", {}).get("manifestURL", ""))});',
        # Langue : celle de Windows (paquet de langue français fourni)
        'pref("intl.locale.requested", "");',
        # Pas de relance par Windows après un redémarrage : elle se ferait sans l'identité NoxBrowser
        'pref("toolkit.winRegisterApplicationRestart", false);',
        # Regroupement dans la barre des tâches : identifiant NoxBrowser (voir l'installateur)
    ]
    return ("\n".join(lines) + "\n").encode("utf-8")


def compile_launcher(dst):
    csc = r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    src = open(os.path.join(NOX, "launcher", "NoxBrowser.cs"), encoding="utf-8").read()
    v4 = VERSION + ".0" * (3 - VERSION.count("."))
    src = src.replace("@VERSION4@", v4).replace("@DISPLAY@", REL["displayVersion"]).replace("@PROFILEDIR@", REL["profileDir"])
    tmp = os.path.join(OUT, "launcher.cs")
    open(tmp, "w", encoding="utf-8-sig").write(src)
    r = subprocess.run([csc, "/nologo", "/target:winexe", "/optimize+", "/platform:anycpu",
                        f"/win32icon:{os.path.join(NOX, 'brand', 'icons', 'noxbrowser.ico')}",
                        "/r:System.Windows.Forms.dll", f"/out:{dst}", tmp], capture_output=True, text=True, encoding="cp850", errors="replace")
    if r.returncode != 0:
        raise SystemExit("compilation du lanceur échouée :\n" + r.stdout + r.stderr)


FX = r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319"
CSC = os.path.join(FX, "csc.exe")
NL = chr(10)


def compile_setup(dst, title, payload=None):
    src = open(os.path.join(NOX, "installer", "Setup.cs"), encoding="utf-8").read()
    v4 = VERSION + ".0" * (3 - VERSION.count("."))
    for k, v in {"@VERSION4@": v4, "@VERSION@": VERSION, "@DISPLAY@": REL["displayVersion"], "@AUMID@": REL["aumid"], "@TITLE@": title}.items():
        src = src.replace(k, v)
    tmp = os.path.join(OUT, "setup.cs")
    open(tmp, "w", encoding="utf-8-sig").write(src)
    cmd = [CSC, "/nologo", "/target:winexe", "/optimize+", "/platform:anycpu", f"/win32icon:{os.path.join(NOX, 'brand', 'icons', 'noxbrowser.ico')}",
           "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", "/r:Microsoft.VisualBasic.dll", "/r:" + os.path.join(FX, "System.IO.Compression.dll"),
           "/r:" + os.path.join(FX, "System.IO.Compression.FileSystem.dll"), f"/out:{dst}", tmp, os.path.join(NOX, "common", "NoxEnv.cs")]
    if payload:
        cmd.insert(-2, f"/resource:{payload},payload.zip")
    r = subprocess.run(cmd, capture_output=True, text=True, encoding="cp850", errors="replace")
    if r.returncode != 0:
        raise SystemExit(f"compilation de {os.path.basename(dst)} échouée :" + NL + r.stdout + r.stderr)


def compile_migration(dst):
    """Assistant de migration Floorp -> NoxBrowser (console, local, voir nox/migration/NoxMigration.cs)."""
    src = open(os.path.join(NOX, "migration", "NoxMigration.cs"), encoding="utf-8").read()
    v4 = VERSION + ".0" * (3 - VERSION.count("."))
    src = src.replace("@VERSION4@", v4).replace("@DISPLAY@", REL["displayVersion"])
    # Panneaux par défaut de NoxBrowser, repris de noxbrowser.js (fusion avec ceux de Floorp)
    prefs = open(os.path.join(NOX, "runtime", "browser", "defaults", "preferences", "noxbrowser.js"), encoding="utf-8").read()
    panels = re.search(r"""pref\("floorp\.panelSidebar\.data", '(.*)'\);""", prefs).group(1)
    json.loads(panels)
    src = src.replace("@NOXPANELS@", panels.replace('"', '""'))
    tmp = os.path.join(OUT, "migration.cs")
    open(tmp, "w", encoding="utf-8-sig").write(src)
    r = subprocess.run([CSC, "/nologo", "/target:exe", "/optimize+", "/platform:anycpu",
                        f"/win32icon:{os.path.join(NOX, 'brand', 'icons', 'noxbrowser.ico')}", "/r:System.Web.Extensions.dll", f"/out:{dst}", tmp, os.path.join(NOX, "common", "NoxEnv.cs")],
                       capture_output=True, text=True, encoding="cp850", errors="replace")
    if r.returncode != 0:
        raise SystemExit("compilation de l'assistant de migration échouée :" + NL + r.stdout + r.stderr)


def write_manifest():
    """Empreinte SHA-256 de chaque fichier installé (contrôle d'intégrité, UPDATING.md)."""
    lines = []
    for r, _, fs in os.walk(STAGE):
        for f in sorted(fs):
            p = os.path.join(r, f)
            rel = os.path.relpath(p, STAGE).replace("\\", "/")
            if rel != "SHA256SUMS-files.txt":
                lines.append(f"{sha256(p)}  {rel}")
    open(os.path.join(STAGE, "SHA256SUMS-files.txt"), "w", encoding="utf-8", newline=NL).write(NL.join(sorted(lines, key=lambda l: l[66:])) + NL)
    return len(lines)


def zip_dir(src_dir, dst_zip, prefix="", extra=None):
    with zipfile.ZipFile(dst_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for r, _, fs in os.walk(src_dir):
            for f in sorted(fs):
                p = os.path.join(r, f)
                z.write(p, prefix + os.path.relpath(p, src_dir).replace("\\", "/"))
        for n, data in (extra or {}).items():
            z.writestr(prefix + n, data)


def package():
    os.makedirs(DIST, exist_ok=True)
    base = f"NoxBrowser-{VERSION}-alpha-win64"
    payload = os.path.join(OUT, "payload.zip")
    t = time.time()
    zip_dir(STAGE, payload)
    setup = os.path.join(DIST, f"{base}-setup.exe")
    compile_setup(setup, "Installation de NoxBrowser", payload)
    os.remove(payload)
    portable = os.path.join(DIST, f"{base}-portable.zip")
    ini = "; Mode portable : profil dans Data\\profile, rien n'est écrit dans le registre.\r\n[Portable]\r\nEnabled=1\r\n"
    zip_dir(STAGE, portable, prefix="NoxBrowser/", extra={"portable.ini": ini})
    sums = [f"{sha256(p)}  {os.path.basename(p)}" for p in (setup, portable)]
    open(os.path.join(DIST, "SHA256SUMS.txt"), "w", encoding="utf-8", newline=NL).write(NL.join(sums) + NL)
    for p in (setup, portable):
        log(f"{os.path.basename(p)} : {os.path.getsize(p) / 1e6:.0f} Mo")
    log(f"archives en {time.time() - t:.0f} s ; empreintes : {os.path.join(DIST, 'SHA256SUMS.txt')}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=os.path.join(ENGINE_DIR, "core"), help="moteur Firefox préparé par prepare_firefox.py (lecture seule)")
    ap.add_argument("--skip-ui-build", action="store_true")
    ap.add_argument("--no-package", action="store_true", help="dossier seulement, sans installateur ni archive portable")
    ap.add_argument("--langpack-fr", default=os.path.join(ENGINE_DIR, "langpack-fr.xpi"), help="paquet de langue Mozilla de la même version")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    t0 = time.time()
    engine = check_source(a.source)
    if not a.skip_ui_build:
        build_ui()

    # 1. Copie du moteur officiel (lecture seule de la source)
    if os.path.exists(STAGE):
        shutil.rmtree(STAGE)
    shutil.copytree(a.source, CORE, ignore=lambda d, names: [n for n in names if os.path.normpath(d) == os.path.normpath(a.source) and n in EXCLUDE])
    log("moteur copié")
    # NB-05c : nom de processus NoxBrowser. Le binaire signé n'est pas modifié (la signature Authenticode porte sur le
    # contenu, pas sur le nom du fichier) ; ses propriétés internes (« Firefox », Mozilla) ne peuvent changer qu'en
    # recompilant le moteur.
    # NB-10 : vérification « VMP » de Widevine. Gecko donne au module Widevine la liste des fichiers hôtes à vérifier
    # (avec leur fichier .sig) en cherchant l'exécutable sous son nom FIXE « firefox.exe » à côté de plugin-container ;
    # absent, la liste s'arrête là (xul.dll non plus) et les services exigeants (Prime Video) refusent la licence
    # sans code d'erreur. firefox.exe et firefox.exe.sig d'origine restent donc en place, inchangés ; noxbrowser.exe
    # (copie identique, même signature) est l'exécutable lancé.
    shutil.copy2(os.path.join(CORE, "firefox.exe"), os.path.join(CORE, ENGINE_EXE))
    if os.path.exists(os.path.join(CORE, "firefox.exe.sig")):
        shutil.copy2(os.path.join(CORE, "firefox.exe.sig"), os.path.join(CORE, ENGINE_EXE + ".sig"))
    # Tuiles du menu Démarrer : le fichier VisualElementsManifest porte le nom de l'exécutable. Celui de Firefox
    # (firefox.VisualElementsManifest.xml, violet Floorp) est remplacé pour le moteur et ajouté pour le lanceur.
    os.remove(os.path.join(CORE, "firefox.VisualElementsManifest.xml"))
    for name, prefix in ((os.path.join(CORE, "noxbrowser.VisualElementsManifest.xml"), "browser\\VisualElements\\"),
                         (os.path.join(STAGE, "NoxBrowser.VisualElementsManifest.xml"), "core\\browser\\VisualElements\\")):
        open(name, "w", encoding="utf-8", newline="\r\n").write(
            "<Application xmlns:xsi='http://www.w3.org/2001/XMLSchema-instance'>\n  <VisualElements\n"
            "      ShowNameOnSquare150x150Logo='on'\n"
            f"      Square150x150Logo='{prefix}VisualElements_150.png'\n"
            f"      Square70x70Logo='{prefix}VisualElements_70.png'\n"
            "      ForegroundText='light'\n      BackgroundColor='#0E0E0D'/>\n</Application>\n")
    ve = os.path.join(CORE, "browser", "VisualElements")
    for f, size in (("VisualElements_150.png", 128), ("VisualElements_70.png", 64), ("PrivateBrowsing_150.png", 128), ("PrivateBrowsing_70.png", 64)):
        shutil.copy2(os.path.join(NOX, "brand", "icons", f"noxbrowser-{size}.png"), os.path.join(ve, f))

    # 2. omni.ja principal : interface Floorp reconstruite (+ fonctions NoxBrowser), marque
    ui = ui_entries()
    core_omni = os.path.join(CORE, "omni.ja")
    with zipfile.ZipFile(core_omni) as z:
        core_imgs = brand_images([n for n in z.namelist() if not n.startswith("chrome/noraneko/")], z.read)
    ui_add = {n: (lambda p=p: read(p)) for n, p in ui.items()}
    ui_imgs = brand_images(ui, lambda n: read(ui[n]))
    ui_add.update(ui_imgs)
    repack(core_omni, drop_prefixes=("chrome/noraneko/",),
           replace={"localization/en-US/toolkit/branding/brandings.ftl": read(os.path.join(NOX, "runtime", "localization", "en-US", "toolkit", "branding", "brandings.ftl")),
                    **core_imgs},
           add=ui_add,
           edit=l10n_en_edits(core_omni))
    log(f"omni.ja : {len(ui)} fichiers d'interface, {len(core_imgs) + len(ui_imgs)} images héritées remplacées")

    # 3. browser/omni.ja : marque, icônes, préférences, modules et pages NoxBrowser
    rt = os.path.join(NOX, "runtime", "browser")
    replace = {BRANDING + k: read(os.path.join(NOX, "brand", "icons", v)) for k, v in ICONS.items()}
    with zipfile.ZipFile(os.path.join(CORE, "browser", "omni.ja")) as z:
        present = set(z.namelist())
    # brand.dtd : retiré de Firefox (162) ; remplacé seulement s'il existe
    for f in ("chrome/en-US/locale/branding/brand.dtd", "chrome/en-US/locale/branding/brand.properties", "localization/en-US/branding/brand.ftl"):
        if f in present or not f.endswith(".dtd"):
            replace[f] = read(os.path.join(rt, *f.split("/")))
    add = {"defaults/preferences/noxbrowser.js": read(os.path.join(rt, "defaults", "preferences", "noxbrowser.js")),
           "defaults/preferences/noxbrowser-package.js": package_prefs()}
    nb = os.path.join(rt, "noxbrowser")
    for r, _, fs in os.walk(nb):
        for f in fs:
            add["noxbrowser/" + os.path.relpath(os.path.join(r, f), nb).replace("\\", "/")] = (lambda p=os.path.join(r, f): read(p))
    # NB-11 : contenu éditorial NoxHub, tenu HORS du code du navigateur (editorial/noxhub.json) ; la copie intégrée
    # n'est qu'un secours hors ligne, remplacée par la version publiée et signée dès qu'elle est plus récente.
    add["noxbrowser/content/noxhub/editorial.json"] = read(os.path.join(ROOT, "editorial", "noxhub.json"))
    icons_dir = os.path.join(NOX, "brand", "icons")
    for f in os.listdir(icons_dir):
        add["noxbrowser/content/icons/" + f] = (lambda p=os.path.join(icons_dir, f): read(p))
    fr_add, fr_resids, fr_manifest = l10n_fr_overrides(a.langpack_fr)
    add.update(fr_add)
    # Manifeste NoxBrowser + « override » des anciens textes français
    nb_manifest = read(os.path.join(nb, "noxbrowser.manifest")).decode("utf-8").rstrip("\r\n")
    add["noxbrowser/noxbrowser.manifest"] = (nb_manifest + "\n# NB-05c : anciens textes du paquet de langue français, corrigés (nox/tools/rebrand_l10n.py)\n"
                                             + "\n".join(fr_manifest) + "\n").encode("utf-8")
    edit = {"chrome.manifest": lambda d: d.rstrip(b"\r\n") + b"\nmanifest noxbrowser/noxbrowser.manifest\n"}
    edit.update(l10n_en_edits(os.path.join(CORE, "browser", "omni.ja")))
    with zipfile.ZipFile(os.path.join(CORE, "browser", "omni.ja")) as z:
        browser_imgs = {k: v for k, v in brand_images(z.namelist(), z.read).items() if k not in replace}
    replace.update(browser_imgs)
    repack(os.path.join(CORE, "browser", "omni.ja"), replace=replace, add=add, edit=edit)
    log(f"browser/omni.ja : {len(browser_imgs)} images héritées remplacées")
    log(f"textes : {len(fr_resids)} fichiers français corrigés, {len(fr_manifest)} anciens fichiers remplacés")
    log("browser/omni.ja : marque et modules NoxBrowser")

    # NB-06 : icône des fenêtres. L'icône intégrée à l'exécutable de Mozilla est celle de Firefox ; Gecko prend d'abord
    # chrome/icons/default/<id de la fenêtre>.ico (puis default.ico) dans les dossiers de l'application.
    for d in (os.path.join(CORE, "browser", "chrome", "icons", "default"), os.path.join(CORE, "chrome", "icons", "default")):
        os.makedirs(d, exist_ok=True)
        for f in ("default.ico", "main-window.ico"):
            shutil.copy2(os.path.join(NOX, "brand", "icons", "noxbrowser.ico"), os.path.join(d, f))

    # 4. Fichiers libres : autoconfiguration, identité, politiques, paquet de langue, informations
    shutil.copy2(os.path.join(NOX, "runtime", "noxbrowser.cfg"), CORE)
    os.makedirs(os.path.join(CORE, "defaults", "pref"), exist_ok=True)
    shutil.copy2(os.path.join(NOX, "runtime", "defaults", "pref", "noxbrowser-autoconfig.js"), os.path.join(CORE, "defaults", "pref"))
    open(os.path.join(CORE, "browser", "noxbrowser.ini"), "wb").write(build_identity())
    os.makedirs(os.path.join(CORE, "distribution", "extensions"), exist_ok=True)
    # Politiques d'entreprise standard de Firefox (nox/runtime/policies.json, NB-05c) : mises à jour de Firefox coupées
    # (elles remplaceraient NoxBrowser par Firefox), télémétrie, études, promotions et recommandations désactivées.
    pol = json.load(open(os.path.join(NOX, "runtime", "policies.json"), encoding="utf-8"))
    json.dump(pol, open(os.path.join(CORE, "distribution", "policies.json"), "w", encoding="utf-8"), indent=2)
    # distribution.ini (mécanisme standard de Firefox) : affiché dans la fenêtre À propos et about:support
    dist_ini = ("[Global]\r\nid=noxlab-noxbrowser\r\n" f"version={VERSION}\r\n"
                f"about={REL['name']} {REL['displayVersion']} — moteur Firefox {ENG['firefoxVersion']} (binaires Mozilla), interface Floorp {UI['version']}\r\n")
    open(os.path.join(CORE, "distribution", "distribution.ini"), "w", encoding="utf-8", newline="").write(dist_ini)
    if not os.path.exists(a.langpack_fr):
        raise SystemExit(f"paquet de langue introuvable : {a.langpack_fr}")
    shutil.copy2(a.langpack_fr, os.path.join(CORE, "distribution", "extensions"))
    compile_launcher(os.path.join(STAGE, "NoxBrowser.exe"))
    compile_setup(os.path.join(STAGE, "Uninstall.exe"), "Désinstallation de NoxBrowser")
    compile_migration(os.path.join(STAGE, "NoxMigration.exe"))
    for f in ("LICENSE", "NOTICE.md"):
        p = os.path.join(UP, f) if f == "LICENSE" else os.path.join(ROOT, f)
        if os.path.exists(p):
            shutil.copy2(p, os.path.join(STAGE, "LICENSE-MPL-2.0.txt" if f == "LICENSE" else f))
    commit = subprocess.run(["git", "-C", ROOT, "rev-parse", "--short", "HEAD"], capture_output=True, text=True).stdout.strip()
    dirty = bool(subprocess.run(["git", "-C", ROOT, "status", "--porcelain", "--", "nox", "scripts/package"], capture_output=True, text=True).stdout.strip())
    info = {"name": REL["name"], "version": VERSION, "displayVersion": REL["displayVersion"], "channel": REL["channel"],
            "builtAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "noxCommit": commit + ("+modifié" if dirty else ""),
            "appBuildID": APP_BUILD_ID, "engine": engine, "ui": UI,
            "floorpSource": json.load(open(os.path.join(ROOT, "upstream.lock.json"), encoding="utf-8")),
            "langpacks": {"fr": sha256(a.langpack_fr)},
            # NB-06b : notes et historique des versions, affichés dans Paramètres → À propos de NoxBrowser
            "notes": changelog.notes(VERSION), "historique": changelog.history()}
    json.dump(info, open(os.path.join(CORE, "browser", "noxbrowser-release.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False)
    size = sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(STAGE) for f in fs)
    n = write_manifest()
    log(f"dossier prêt : {STAGE} ({size / 1e6:.0f} Mo, {n} fichiers) en {time.time() - t0:.0f} s")
    if not a.no_package:
        package()


if __name__ == "__main__":
    main()
