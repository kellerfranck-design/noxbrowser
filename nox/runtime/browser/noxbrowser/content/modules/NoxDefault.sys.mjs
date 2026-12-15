// SPDX-License-Identifier: MPL-2.0
/**
 * NoxDefault (NB-06c) — NoxBrowser navigateur par défaut de Windows 11, par les mécanismes officiels de Windows.
 *
 * Cause de l'échec constaté avec 0.5.1 : le moteur (binaires officiels de Firefox) cherche SES identifiants Windows
 * — inscription « Firefox-<empreinte du dossier> », ProgID « FirefoxURL-<empreinte> » / « FirefoxHTML-<empreinte> »,
 * agent de navigateur par défaut (default-browser-agent.exe, non livré) — alors que NoxBrowser est inscrit sous les
 * siens (NoxBrowserURL, NoxBrowserHTML, StartMenuInternet\NoxBrowser, installateur nox/installer/Setup.cs).
 * « Définir par défaut » échouait donc sans rien changer, et NoxBrowser ne se reconnaissait jamais comme navigateur
 * par défaut (la proposition revenait).
 *
 * NoxBrowser remplace ces quatre comportements du service de shell (ShellService), sous Windows seulement :
 *  - état réel : choix de l'utilisateur lu dans le registre de Windows (UserChoiceLatest, sinon UserChoice) pour
 *    http et https (et .html/.htm quand « tous les types » est demandé), comparé aux ProgID de NoxBrowser ;
 *  - « Définir par défaut » : ouvre la page de NoxBrowser dans Paramètres Windows → Applications par défaut
 *    (ms-settings:defaultapps?registeredAppUser=NoxBrowser). Le choix reste celui de l'utilisateur : rien n'est
 *    écrit dans les clés UserChoice (protégées par Windows), aucune association n'est forcée ;
 *  - aucune association PDF ou autre type de fichier n'est proposée ou modifiée ;
 *  - pas d'épinglage automatique à la barre des tâches ni au menu Démarrer (le raccourci du menu Démarrer est créé
 *    par l'installateur).
 * Il vérifie aussi l'inscription de NoxBrowser (RegisteredApplications, Capabilities, ProgID, chemin du lanceur) ;
 * une inscription absente ou périmée est réparée par l'installateur (Uninstall.exe /reparer-integration), comme à
 * chaque mise à jour NoxUpdate. Rien n'est fait en mode portable.
 *
 * NB-06d (0.5.4) :
 *  - la page des Paramètres Windows est ouverte par le mécanisme standard d'ouverture des liens de Windows
 *    (ShellExecute, comme Firefox), plus par « explorer.exe ms-settings:… » : Windows 11 traite ce paramètre comme
 *    un chemin et ouvrait l'Explorateur de fichiers sur Documents, sans jamais afficher les Paramètres (d'où la
 *    « fenêtre dans Documents » au démarrage, après « Définir par défaut », et la proposition qui revenait) ;
 *  - proposition de démarrage NoxBrowser (remplace celle du moteur) : « Définir par défaut », « Plus tard »
 *    (redemandé dans 7 jours), « Ne plus me demander » (réglage « Toujours vérifier… » des Paramètres, réactivable).
 *    Inscription Windows vérifiée, et réparée si besoin, avant chaque proposition : jamais masquée si elle reste
 *    défectueuse, le problème est alors indiqué dans la proposition.
 */

const NoxWatch = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxWatch.sys.mjs");
const { setTimeout, clearInterval, setInterval } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

export const REG_NAME = "NoxBrowser";
export const URL_PROGID = "NoxBrowserURL";
export const HTML_PROGID = "NoxBrowserHTML";
const CLIENTS = "Software\\Clients\\StartMenuInternet\\NoxBrowser";
const SETTINGS_URI = "ms-settings:defaultapps?registeredAppUser=" + REG_NAME;
const isWin = Services.appinfo.OS === "WINNT";
const NEXT_PREF = "noxbrowser.default.nextPrompt"; // date (secondes) avant laquelle la proposition n'est pas refaite
const LATER_DAYS = 7;
const AFTER_SET_DAYS = 1;

function readValue(path, name = "") {
  const k = Cc["@mozilla.org/windows-registry-key;1"].createInstance(Ci.nsIWindowsRegKey);
  try {
    k.open(Ci.nsIWindowsRegKey.ROOT_KEY_CURRENT_USER, path, Ci.nsIWindowsRegKey.ACCESS_READ);
    try { return k.hasValue(name) ? k.readStringValue(name) : null; } finally { k.close(); }
  } catch { return null; }
}
function hasKey(path) {
  const k = Cc["@mozilla.org/windows-registry-key;1"].createInstance(Ci.nsIWindowsRegKey);
  try { k.open(Ci.nsIWindowsRegKey.ROOT_KEY_CURRENT_USER, path, Ci.nsIWindowsRegKey.ACCESS_READ); k.close(); return true; } catch { return false; }
}

/** Programme choisi par l'utilisateur pour un protocole (« http ») ou une extension (« .html »). */
export function userChoice(type) {
  const base = type.startsWith(".")
    ? `Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${type}`
    : `Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\${type}`;
  // Windows 11 récent : UserChoiceLatest\ProgId (valeur ProgId), prioritaire ; sinon UserChoice (valeur ProgId)
  return readValue(base + "\\UserChoiceLatest\\ProgId", "ProgId") || readValue(base + "\\UserChoiceLatest", "ProgId") || readValue(base + "\\UserChoice", "ProgId");
}

export function defaults() {
  const out = {};
  for (const t of ["http", "https", ".html", ".htm"]) out[t] = userChoice(t);
  return out;
}

/** NoxBrowser est-il le navigateur par défaut (http et https ; avec .html/.htm si forAllTypes) ? */
export function isDefault(forAllTypes = false) {
  if (!isWin) return false;
  const d = defaults();
  const web = d.http === URL_PROGID && d.https === URL_PROGID;
  return forAllTypes ? web && d[".html"] === HTML_PROGID && d[".htm"] === HTML_PROGID : web;
}

/** Dossier d'installation (celui du lanceur NoxBrowser.exe, parent de core) et mode portable. */
export function installInfo() {
  const core = Services.dirsvc.get("GreD", Ci.nsIFile);
  const root = core.parent;
  const exe = root.clone(); exe.append("NoxBrowser.exe");
  const portable = root.clone(); portable.append("portable.ini");
  const uninst = root.clone(); uninst.append("Uninstall.exe");
  // Installation inscrite dans Windows (Applications installées) : seule celle-ci peut écrire l'inscription de
  // NoxBrowser. Une copie de test ou une autre copie ne remplace jamais l'inscription de l'installation réelle.
  const loc = readValue("Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\NoxBrowser", "InstallLocation");
  const trim = (s) => s.replace(/[\\/]+$/, "").toLowerCase();
  const inscrite = !!loc && trim(loc) === trim(root.path);
  return { dossier: root.path, lanceur: exe.path, lanceurPresent: exe.exists(), portable: portable.exists(), desinstalleur: uninst.exists() ? uninst.path : null, installationInscrite: inscrite };
}

/** Vérifie l'inscription Windows de NoxBrowser. { ok, problemes: [] }. */
export function registration(info = installInfo()) {
  const pb = [];
  const expected = `"${info.lanceur}" -osint -url "%1"`.toLowerCase();
  if (readValue("Software\\RegisteredApplications", REG_NAME) !== CLIENTS + "\\Capabilities") pb.push("absent de RegisteredApplications");
  if (!hasKey(CLIENTS + "\\Capabilities")) pb.push("Capabilities absent");
  for (const p of ["http", "https"]) if (readValue(CLIENTS + "\\Capabilities\\URLAssociations", p) !== URL_PROGID) pb.push(`URLAssociations ${p} incorrect`);
  for (const e of [".html", ".htm"]) if (readValue(CLIENTS + "\\Capabilities\\FileAssociations", e) !== HTML_PROGID) pb.push(`FileAssociations ${e} incorrect`);
  for (const id of [URL_PROGID, HTML_PROGID]) {
    const cmd = readValue(`Software\\Classes\\${id}\\shell\\open\\command`);
    if (!cmd) pb.push(`ProgID ${id} absent`);
    else if (cmd.toLowerCase() !== expected) pb.push(`ProgID ${id} : commande ne visant pas ce lanceur`);
  }
  const startCmd = readValue(CLIENTS + "\\shell\\open\\command");
  if (!startCmd || startCmd.toLowerCase() !== `"${info.lanceur}"`.toLowerCase()) pb.push("commande StartMenuInternet ne visant pas ce lanceur");
  // Associations hors du choix de l'utilisateur jamais proposées en bloc (NB-06c) : PDF, images
  for (const e of [".pdf", ".svg", ".webp", ".avif"]) if (readValue(CLIENTS + "\\Capabilities\\FileAssociations", e)) pb.push(`type ${e} proposé en bloc à Windows`);
  return { ok: pb.length === 0, problemes: pb, ...info };
}

/** État complet, pour l'interface et les tests (aucune donnée personnelle). */
export function status() {
  if (!isWin) return { windows: false };
  return { windows: true, parDefaut: isDefault(false), tousTypes: isDefault(true), choix: defaults(), inscription: registration() };
}

/** Ouvre la page de NoxBrowser dans Paramètres Windows → Applications par défaut. */
let lastSettings = null;
/** Dernière ouverture des Paramètres Windows demandée (tests et diagnostic). */
export const lastSettingsRequest = () => lastSettings;

export function openWindowsSettings() {
  lastSettings = { date: new Date().toISOString(), uri: SETTINGS_URI, methode: "ShellExecute" };
  // Tests automatisés seulement : la page n'est pas ouverte sur le bureau de l'utilisateur
  if (Services.prefs.getBoolPref("noxbrowser.default.test.noSettings", false)) return;
  // NB-06d : ShellExecute sur l'adresse ms-settings: (gestionnaire de protocole de Windows), sans boîte de dialogue
  // de Firefox. Jamais « explorer.exe <adresse> » : Windows 11 ouvre alors l'Explorateur sur Documents.
  try {
    const eps = Cc["@mozilla.org/uriloader/external-protocol-service;1"].getService(Ci.nsIExternalProtocolService);
    const info = eps.getProtocolHandlerInfo("ms-settings");
    info.preferredAction = Ci.nsIHandlerInfo.useSystemDefault;
    info.alwaysAskBeforeHandling = false;
    info.launchWithURI(Services.io.newURI(SETTINGS_URI), null);
    NoxWatch.log("nox-defaut", "Paramètres Windows ouverts sur la page Applications par défaut de NoxBrowser.");
  } catch (e) {
    lastSettings.erreur = String(e?.message || e).slice(0, 200);
    NoxWatch.log("nox-defaut", "Ouverture des Paramètres Windows impossible : " + lastSettings.erreur);
    throw e;
  }
}

let watcher = null;
/** Après l'ouverture des Paramètres : suit le choix de l'utilisateur pendant 5 minutes et le journalise. */
function watchChoice() {
  if (watcher) clearInterval(watcher);
  const t0 = Date.now();
  const before = isDefault();
  watcher = setInterval(() => {
    const now = isDefault();
    if (now !== before || Date.now() - t0 > 5 * 60000) {
      clearInterval(watcher); watcher = null;
      if (now !== before) {
        NoxWatch.log("nox-defaut", now ? "NoxBrowser est désormais le navigateur par défaut (choix fait dans Windows)." : "NoxBrowser n'est plus le navigateur par défaut.");
        Services.obs.notifyObservers(null, "nox-default-browser-changed", String(now));
      }
    }
  }, 2000);
}

/** « Définir par défaut » : inscription vérifiée (réparée si besoin), puis page Windows de NoxBrowser. */
export async function setAsDefault() {
  const reg = registration();
  if (!reg.ok && !reg.portable) await repair("avant « Définir par défaut »");
  openWindowsSettings();
  watchChoice();
}

/**
 * Réparation de l'inscription par l'installateur (Uninstall.exe /reparer-integration), qui n'écrit que les clés de
 * NoxBrowser. Jamais en mode portable. Résolu quand le programme s'est terminé.
 */
export function repair(raison = "") {
  const info = installInfo();
  if (info.portable || !info.desinstalleur || !info.installationInscrite || !Services.prefs.getBoolPref("noxbrowser.default.autoRepair", true)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    f.initWithPath(info.desinstalleur);
    const p = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
    p.init(f);
    p.runwAsync(["/reparer-integration", "/dir=" + info.dossier], 2, {
      observe(subject, topic) {
        const ok = topic === "process-finished" && p.exitValue === 0;
        NoxWatch.log("nox-defaut", `Inscription Windows de NoxBrowser ${ok ? "réparée" : "non réparée (code " + p.exitValue + ")"}${raison ? " " + raison : ""}.`);
        resolve(ok);
      },
    });
  });
}

const nowS = () => Math.floor(Date.now() / 1000);

/**
 * NB-06d : proposition de démarrage NoxBrowser. Réponse mémorisée :
 *  - « Définir par défaut » : page Windows ouverte ; si le choix n'est pas fait, nouvelle proposition au plus tôt
 *    dans 1 jour ;
 *  - « Plus tard » : nouvelle proposition dans 7 jours ;
 *  - « Ne plus me demander » : browser.shell.checkDefaultBrowser = false (case « Toujours vérifier que NoxBrowser
 *    est votre navigateur par défaut » des Paramètres, qui permet de la réactiver).
 */
async function prompt(win) {
  let reg = registration();
  if (!reg.ok && !reg.portable) {
    await repair("avant la proposition de démarrage");
    reg = registration();
  }
  const ps = Services.prompt;
  const flags = ps.BUTTON_TITLE_IS_STRING * ps.BUTTON_POS_0 + ps.BUTTON_TITLE_IS_STRING * ps.BUTTON_POS_1
    + ps.BUTTON_TITLE_IS_STRING * ps.BUTTON_POS_2 + ps.BUTTON_POS_0_DEFAULT;
  let text = "NoxBrowser ouvrira les liens et les pages web des autres applications. Le choix se fait dans les Paramètres de Windows, qui vont s'ouvrir sur la page de NoxBrowser : cliquez-y sur « Définir par défaut ».";
  if (!reg.ok && !reg.portable) {
    text += "\n\nAttention : l'inscription de NoxBrowser dans Windows est incomplète (" + reg.problemes.join(" ; ") + "). Réinstallez NoxBrowser ou faites une mise à jour si NoxBrowser n'apparaît pas dans les Paramètres.";
  }
  Services.prefs.setCharPref("browser.shell.mostRecentDefaultPromptSeen", String(nowS()));
  const rv = await ps.asyncConfirmEx(win.browsingContext, ps.MODAL_TYPE_INTERNAL_WINDOW,
    "Faire de NoxBrowser votre navigateur par défaut ?", text, flags,
    "Définir par défaut", "Plus tard", "Ne plus me demander", null, false);
  const b = rv.get("buttonNumClicked");
  lastPrompt = { date: new Date().toISOString(), reponse: ["definir", "plus-tard", "ne-plus-demander"][b] ?? String(b), inscriptionOk: reg.ok };
  if (b === 0) {
    Services.prefs.setCharPref(NEXT_PREF, String(nowS() + AFTER_SET_DAYS * 86400));
    try { await setAsDefault(); } catch (e) { console.error("[NoxDefault]", e); }
  } else if (b === 2) {
    Services.prefs.setBoolPref("browser.shell.checkDefaultBrowser", false);
    Services.prefs.setCharPref("browser.shell.userDisabledDefaultCheck", String(nowS()));
    Services.prefs.clearUserPref(NEXT_PREF);
  } else {
    Services.prefs.setCharPref(NEXT_PREF, String(nowS() + LATER_DAYS * 86400));
  }
  NoxWatch.log("nox-defaut", "Proposition « navigateur par défaut » : " + lastPrompt.reponse + ".");
}
let lastPrompt = null;
/** Dernière réponse à la proposition de démarrage (tests et diagnostic). */
export const lastPromptAnswer = () => lastPrompt;

let started = false;
export function start() {
  if (started || !isWin) return;
  started = true;
  const { ShellService } = ChromeUtils.importESModule("moz-src:///browser/components/shell/ShellService.sys.mjs");
  // Remplacements sur l'objet interne du service (le Proxy exporté transmet l'affectation à sa cible)
  Object.assign(ShellService, {
    isDefaultBrowser(startupCheck, forAllTypes) {
      if (startupCheck) this._checkedThisSession = true;
      return isDefault(!!forAllTypes);
    },
    isDefaultBrowserAsync(startupCheck, forAllTypes) {
      if (startupCheck) this._checkedThisSession = true;
      return Promise.resolve(isDefault(!!forAllTypes));
    },
    isDefaultHandlerFor(type) {
      const t = String(type || "").toLowerCase();
      return userChoice(t) === (t.startsWith(".") ? HTML_PROGID : URL_PROGID);
    },
    async setDefaultBrowser() {
      if (!Services.policies.isAllowed("setDefaultBrowser")) return;
      this._attemptedSetDefaultThisSession = true;
      await setAsDefault();
    },
    async setAsDefault() { await this.setDefaultBrowser(false); },
    // Aucune association PDF imposée (choix de l'utilisateur dans Windows, « Ouvrir avec »)
    async setAsDefaultPDFHandler() { return false; },
    async doesAppNeedPin() { return false; },
    async doesAppNeedStartMenuPin() { return false; },
    async pinToTaskbar() { return false; },
    async pinToStartMenu() { return false; },
  });
  // NB-06d : proposition de démarrage NoxBrowser, réponse mémorisée (voir prompt())
  try {
    const { DefaultBrowserCheck } = ChromeUtils.importESModule("moz-src:///browser/components/DefaultBrowserCheck.sys.mjs");
    const orig = DefaultBrowserCheck.willCheckDefaultBrowser.bind(DefaultBrowserCheck);
    DefaultBrowserCheck.willCheckDefaultBrowser = async function (isStartupCheck) {
      const next = Number(Services.prefs.getCharPref(NEXT_PREF, "0")) || 0;
      if (isStartupCheck && next > nowS()) return false;
      return orig(isStartupCheck);
    };
    DefaultBrowserCheck.prompt = (win) => prompt(win);
  } catch (e) { console.error("[NoxDefault] proposition", e); }
  // Inscription vérifiée au démarrage ; réparée une fois si elle est absente ou ne vise pas ce lanceur
  setTimeout(() => {
    try {
      const reg = registration();
      if (!reg.ok && !reg.portable && reg.desinstalleur && reg.installationInscrite) {
        NoxWatch.log("nox-defaut", "Inscription Windows à réparer : " + reg.problemes.join(" ; ") + ".");
        repair("au démarrage");
      }
    } catch (e) { console.error("[NoxDefault]", e); }
  }, 30000);
}
