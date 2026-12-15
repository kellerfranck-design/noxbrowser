// SPDX-License-Identifier: MPL-2.0
/**
 * NoxGuard (NB-05b) — état des protections et veille des mises à jour de sécurité.
 *
 * 1. Listes de protection (Safe Browsing de Firefox) : pour chaque fournisseur utilisé
 *    (Google v5 ou v4, Mozilla), date de la dernière mise à jour réussie (préférences
 *    browser.safebrowsing.provider.<p>.lastupdatetime, écrites par Firefox), résultat des
 *    dernières tentatives (notification « safebrowsing-update-finished ») et tables enregistrées dans le service de
 *    classification de Gecko (NB-06d : getTables, et non plus la présence de fichiers dans le profil principal).
 *    Verdict : « à jour », « en retard » ou « en échec », sans jamais afficher de réglage actif
 *    comme une protection effective.
 *    Clé Google : Floorp est compilé sans clé Safe Browsing ; les binaires officiels de Firefox (NB-06) en
 *    contiennent une, réservée à Firefox : NoxBrowser ne l'utilise JAMAIS (conditions de Google : usage non
 *    commercial du titulaire de la clé ; aucune autorisation de Mozilla pour un dérivé renommé). Sans clé
 *    personnelle, les adresses Google sont vidées : aucune requête n'est faite avec la clé de Mozilla.
 *    Option : une clé personnelle de l'utilisateur (projet Google Cloud à son nom, API Safe
 *    Browsing), saisie dans NoxControl, est substituée dans les adresses de Firefox (branche
 *    par défaut, non écrite ailleurs). Elle n'est jamais affichée ni journalisée.
 *    NB-06c : seules les listes v5 accessibles à cette clé sont demandées (voir V5_NAMES) ; jamais d'état « à jour »
 *    avant un téléchargement confirmé ; test réel de détection avec les adresses de test de Google.
 * 2. Veille des mises à jour (une fois par jour, désactivable) : dernière version de Firefox
 *    (product-details.mozilla.org), bulletins de sécurité Mozilla récents (dépôt
 *    mozilla/foundation-security-advisories) et, pour l'ancien moteur Floorp seulement, dernière
 *    version publiée de Floorp (API GitHub). NB-06 : avec le moteur Firefox officiel, NoxBrowser
 *    suit directement les versions de Mozilla (scripts/package/prepare_firefox.py). Rien n'est
 *    téléchargé ni installé ici : NoxUpdate propose la version reconstruite (UPDATING.md). Les requêtes sont anonymes (sans cookies) ; seules les adresses publiques
 *    ci-dessus sont contactées.
 * 3. Alerte (NB-05e) : trois niveaux portés par l'icône NoxGuard de la barre d'outils (NoxGuardUI.sys.mjs) —
 *    vert, orange (protection partielle), rouge (problème critique) — et un panneau unique. Plus de barres
 *    de notification à chaque démarrage ni de bandeau NoxHub : seule une alerte rouge nouvelle ouvre une barre,
 *    une fois. Journal NoxWatch, détail dans NoxControl. Aucune vérification réussie depuis 7 jours : rouge
 *    (le navigateur ne doit jamais devenir obsolète en silence).
 * Stockage : <profil>/noxguard/state.json (dates, versions, verdicts ; aucune donnée personnelle).
 */

const { setTimeout, clearTimeout, setInterval, clearInterval } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const NoxWatch = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxWatch.sys.mjs");

const P = "noxbrowser.guard.";
const KEY_PREF = P + "safebrowsingKey";
const KEY_TOKEN = "%GOOGLE_SAFEBROWSING_API_KEY%";
const HOUR = 3600000;
const DAY = 24 * HOUR;
const pref = {
  updateCheck: () => Services.prefs.getBoolPref(P + "updateCheck", true),
  intervalH: () => Math.max(6, Services.prefs.getIntPref(P + "updateIntervalHours", 24)),
  staleDays: () => Math.max(1, Services.prefs.getIntPref(P + "staleDays", 7)),
};
// Préférences d'adresse qui contiennent la clé Google (Firefox 161)
const KEYED_URL_PREFS = [
  "browser.safebrowsing.provider.google5.updateURL",
  "browser.safebrowsing.provider.google5.gethashURL",
  "browser.safebrowsing.provider.google4.updateURL",
  "browser.safebrowsing.provider.google4.gethashURL",
  "browser.safebrowsing.downloads.remote.url",
  "browser.safebrowsing.provider.google4.dataSharingURL",
  "browser.safebrowsing.provider.google.updateURL",
  "browser.safebrowsing.provider.google.gethashURL",
];

/*
 * NB-06c : listes Safe Browsing v5 réellement accessibles avec une clé personnelle.
 * Firefox 162 demande toutes les listes du fournisseur google5 en UNE requête GET
 * v5/hashLists:batchGet?names=…&names=… (UrlClassifierListManager : une requête par adresse de mise à jour).
 * Correspondance table Firefox -> liste v5 (nsUrlClassifierUtils.cpp, THREAT_NAME_CONV_TABLE_V5 ; noms relevés
 * dans xul.dll de Firefox 162). Google ne publie que se-4b, mw-4b, uws-4b, uwsa-4b, pha-4b et gc-32b
 * (developers.google.com/safe-browsing/reference/Local.Database) ; mwb-4b (téléchargements malveillants) et
 * csdda-32b (liste blanche des téléchargements) sont réservées aux partenaires de Google (la clé de Mozilla y a
 * accès). Une seule liste refusée fait échouer TOUTE la requête : « download error: 404 » avec une clé
 * personnelle, et aucune liste Google n'était téléchargée. Seules les listes accessibles à la clé sont donc
 * demandées ; la liste exacte est relevée auprès de Google (v5/hashLists) au test de la clé et à chaque démarrage.
 */
const V5_NAMES = {
  "goog-phish-proto": "se-4b",
  "goog-malware-proto": "mw-4b",
  "goog-unwanted-proto": "uws-4b",
  "goog-harmful-proto": "pha-4b",
  "goog-badbinurl-proto": "mwb-4b",
  "goog-downloadwhite-proto": "csdda-32b",
  "goog-globalcache-proto": "gc-32b",
};
const V5_PUBLIC = ["se-4b", "mw-4b", "uws-4b", "uwsa-4b", "pha-4b", "gc-32b"];
const V5_LABEL = {
  "se-4b": "hameçonnage", "mw-4b": "logiciels malveillants", "uws-4b": "logiciels indésirables", "pha-4b": "applications dangereuses (Android)",
  "mwb-4b": "fichiers malveillants connus (téléchargements)", "csdda-32b": "liste blanche des téléchargements", "gc-32b": "cache global",
};
const LISTS_PREF = P + "google.listesAccessibles"; // noms v5 relevés auprès de Google (aucune donnée personnelle)
const SB_API = "https://safebrowsing.googleapis.com/v5/";

let started = false;
let dir = "";
let statePath = "";
let state = null;
let timer = null;
let sbTimer = null;
const sbEvents = []; // dernières notifications « safebrowsing-update-finished » de cette session
const iso = (t = Date.now()) => new Date(t).toISOString();

function vtuple(v) {
  const n = String(v || "").match(/\d+/g)?.slice(0, 3).map(Number) ?? [];
  while (n.length < 3) n.push(0);
  return n;
}
const vgt = (a, b) => { const x = vtuple(a), y = vtuple(b); for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; } return false; };

/** Moteur : « firefox » (binaires officiels de Mozilla, NB-06) ou « floorp » (moteur Floorp, jusqu'à 0.4.0 et dev). */
export function engineType() {
  return String(AppConstants.MOZ_APP_VERSION_DISPLAY || "").includes("@") ? "floorp" : "firefox";
}

export function embedded() {
  const type = engineType();
  const e = {
    noxbrowser: Services.prefs.getStringPref("noxbrowser.displayVersion", ""),
    moteur: type,
    // Moteur réellement exécuté (Gecko), lu dans le processus en cours : jamais une valeur mise en cache
    firefox: Services.appinfo.platformVersion,
    geckoBuildID: Services.appinfo.platformBuildID,
    buildID: Services.appinfo.appBuildID,
  };
  if (type === "floorp") e.floorp = String(AppConstants.MOZ_APP_VERSION_DISPLAY || "").split("@")[0];
  return e;
}

/** Libellé du moteur pour l'interface (NB-06b : plus de « Floorp null » avec le moteur Firefox officiel). */
export function engineLabel(emb = embedded()) {
  return emb.moteur === "floorp" ? `moteur Firefox ${emb.firefox} (Floorp ${emb.floorp})` : `moteur Firefox ${emb.firefox} (binaires officiels de Mozilla)`;
}

// Moteur déclaré par la construction (noxbrowser-release.json) : il doit être celui qui s'exécute
let declared = null;
async function readDeclared() {
  try {
    const core = Services.dirsvc.get("GreD", Ci.nsIFile).path;
    const r = await IOUtils.readJSON(PathUtils.join(core, "browser", "noxbrowser-release.json"));
    // noxbrowser-release.json (build_alpha.py) : engine.firefox, engine.buildID (build Gecko de Mozilla)
    declared = r?.engine?.firefox ? { firefox: r.engine.firefox, buildID: r.engine.buildID ?? null } : null;
  } catch { declared = null; }
}
/** null si rien n'est déclaré (version de développement) ; sinon { conforme, declare, execute }. */
export function engineConformity(emb = embedded()) {
  if (!declared) return null;
  const conforme = declared.firefox === emb.firefox && (!declared.buildID || declared.buildID === emb.geckoBuildID);
  return { conforme, declare: declared, execute: { firefox: emb.firefox, buildID: emb.geckoBuildID } };
}

/* ---------------- clé Safe Browsing ---------------- */

/** Nature de la clé compilée (jamais sa valeur). */
function builtinKeyKind() {
  const k = AppConstants.MOZ_GOOGLE_SAFEBROWSING_API_KEY || "";
  if (!k || k === "no-google-safebrowsing-api-key") return "absente";
  return "présente";
}
const personalKey = () => Services.prefs.getStringPref(KEY_PREF, "").trim();

/**
 * Substitue la clé personnelle dans les adresses (branche par défaut : rien n'est écrit dans prefs.js).
 * NB-05e : Firefox (SafeBrowsing.sys.mjs, checkGoogleSafeBrowsingKey) vide les adresses Google quand la clé
 * COMPILÉE est absente, quelle que soit l'adresse configurée : la clé personnelle n'était donc jamais utilisée.
 * Le réglage prévu par Firefox pour un fournisseur qui porte sa propre clé
 * (provider.<p>.excludeFromGoogleSafeBrowsingKeyCheck) est posé, seulement quand une clé personnelle existe.
 */
function applyPersonalKey() {
  const def = Services.prefs.getDefaultBranch("");
  const key = personalKey();
  for (const p of ["google4", "google5"]) {
    def.setBoolPref(`browser.safebrowsing.provider.${p}.excludeFromGoogleSafeBrowsingKeyCheck`, !!key);
  }
  for (const name of KEYED_URL_PREFS) {
    const orig = P + "orig." + name;
    let base = def.getStringPref(orig, "");
    if (!base) {
      base = def.getStringPref(name, "");
      if (!base) continue;
      def.setStringPref(orig, base);
    }
    // NB-06 : sans clé personnelle, adresse vide (jamais la clé compilée du moteur, réservée à Firefox)
    // Sans clé personnelle, toutes les adresses de service Google sont vidées. Les adresses sans jeton de clé (ancienne
    // API v2, avec l'identifiant client de Firefox) le sont toujours : aucune requête à Google au nom de Firefox (NB-06).
    def.setStringPref(name, key && base.includes(KEY_TOKEN) ? base.split(KEY_TOKEN).join(encodeURIComponent(key)) : "");
  }
  applyGoogleLists(key);
}

/** Listes d'origine de Firefox pour un fournisseur (gardées avant toute modification). */
function origLists(p) {
  const def = Services.prefs.getDefaultBranch("");
  const name = `browser.safebrowsing.provider.${p}.lists`;
  const orig = P + "orig." + name;
  let base = def.getStringPref(orig, "");
  if (!base) { base = def.getStringPref(name, ""); if (base) def.setStringPref(orig, base); }
  return base;
}

/** Noms v5 accessibles à la clé : relevé de Google s'il existe, sinon les listes publiques documentées. */
function accessibleV5() {
  const s = Services.prefs.getStringPref(LISTS_PREF, "");
  return s ? s.split(",").filter(Boolean) : V5_PUBLIC;
}

/**
 * NB-06c : avec une clé personnelle, google5 ne demande que les listes accessibles à cette clé. Les tables retirées
 * ne doivent pas retomber sur google4 (API v4, mêmes restrictions) : google4 ne gère alors aucune liste. Sans clé,
 * les listes d'origine sont rétablies (adresses vides : rien n'est demandé). Branche par défaut uniquement.
 * Appelé avant l'initialisation de Safe Browsing (BrowserGlue, tâche de démarrage au repos) ; un changement ultérieur
 * est relu par Safe Browsing (observateur de préférences « browser.safebrowsing »).
 */
function applyGoogleLists(key = personalKey()) {
  const def = Services.prefs.getDefaultBranch("");
  const g5 = origLists("google5"), g4 = origLists("google4");
  if (!key) {
    if (g5) def.setStringPref("browser.safebrowsing.provider.google5.lists", g5);
    if (g4) def.setStringPref("browser.safebrowsing.provider.google4.lists", g4);
    return { demandees: [], retirees: [] };
  }
  const ok = new Set(accessibleV5());
  const all = g5.split(",").map((t) => t.trim()).filter(Boolean);
  const keep = all.filter((t) => V5_NAMES[t] && ok.has(V5_NAMES[t]));
  const removed = all.filter((t) => !keep.includes(t));
  def.setStringPref("browser.safebrowsing.provider.google5.lists", keep.join(","));
  def.setStringPref("browser.safebrowsing.provider.google4.lists", "");
  return { demandees: keep, retirees: removed };
}

/** Listes Google demandées / non accessibles avec la clé personnelle (pour l'interface, sans la clé). */
export function googleLists(stored = null) {
  const key = personalKey();
  const requested = new Set(Services.prefs.getStringPref("browser.safebrowsing.provider.google5.lists", "").split(",").filter(Boolean));
  // Tables effectivement utilisées par les protections de Firefox
  const used = ["urlclassifier.phishTable", "urlclassifier.malwareTable", "urlclassifier.downloadBlockTable", "urlclassifier.downloadAllowTable", "urlclassifier.globalCacheTable"]
    .flatMap((n) => Services.prefs.getStringPref(n, "").split(",")).map((t) => t.trim()).filter((t) => V5_NAMES[t]);
  const rows = [...new Set(used)].map((t) => ({ table: t, v5: V5_NAMES[t], libelle: V5_LABEL[V5_NAMES[t]] ?? t, demandee: !!key && requested.has(t), enregistree: stored ? t in stored : null }));
  return { cle: key ? "personnelle" : "absente", releve: Services.prefs.getStringPref(LISTS_PREF, "") ? "google" : "documentation", listes: rows };
}

/**
 * NB-06c : relevé, auprès de Google, des listes v5 accessibles à une clé, puis requête de téléchargement RÉELLE des
 * listes que NoxBrowser demandera (même adresse et même méthode GET que Firefox, taille limitée). La clé n'est ni
 * affichée ni journalisée ; aucune adresse visitée n'est envoyée.
 * Résultat : { ok, accessibles: [noms v5], demandees: [noms v5], raison }.
 */
export async function probeGoogleLists(key = personalKey()) {
  key = String(key || "").trim();
  if (!key) return { ok: false, raison: "aucune clé" };
  const k = encodeURIComponent(key);
  const get = async (path) => {
    const r = await fetch(SB_API + path + (path.includes("?") ? "&" : "?") + "alt=json&key=" + k, { credentials: "omit", cache: "no-store" });
    let j = null;
    try { j = await r.json(); } catch {}
    return { status: r.status, ok: r.ok, j };
  };
  const scrub = (s) => String(s || "").replace(/AIza[0-9A-Za-z_-]+/g, "…").slice(0, 200);
  let list;
  try { list = await get("hashLists?pageSize=1000"); } catch (e) { return { ok: false, raison: "Google n'a pas pu être joint (connexion ?) : " + scrub(e.message || e) }; }
  if (!list.ok) return { ok: false, status: list.status, raison: explainError(list.status, scrub(list.j?.error?.message)) };
  const accessibles = (list.j?.hashLists ?? []).map((h) => String(h.name || "").split("/").pop()).filter(Boolean);
  const all = origLists("google5").split(",").map((t) => t.trim()).filter((t) => V5_NAMES[t]);
  const wanted = [...new Set(all.map((t) => V5_NAMES[t]).filter((n) => accessibles.includes(n)))];
  if (!wanted.length) return { ok: false, accessibles, demandees: [], raison: "Aucune liste Safe Browsing n'est accessible avec cette clé (API « Safe Browsing » activée ?)." };
  // Téléchargement réel, exactement les listes demandées ensuite par Firefox (1024 entrées au plus par liste)
  let dl;
  try { dl = await get("hashLists:batchGet?" + wanted.map((n) => "names=" + n).join("&") + "&sizeConstraints.maxUpdateEntries=1024"); }
  catch (e) { return { ok: false, accessibles, demandees: wanted, raison: "Téléchargement d'essai impossible : " + scrub(e.message || e) }; }
  if (!dl.ok) return { ok: false, accessibles, demandees: wanted, status: dl.status, raison: "Téléchargement d'essai refusé : " + explainError(dl.status, scrub(dl.j?.error?.message)) };
  return { ok: true, accessibles, demandees: wanted, raison: `Clé valide : ${wanted.length} listes téléchargeables (${wanted.map((n) => V5_LABEL[n] ?? n).join(", ")}).` };
}

function explainError(status, detail) {
  return status === 400 && /API key not valid/i.test(detail) ? "Clé refusée par Google (clé inconnue ou mal copiée)."
    : status === 403 && /disabled|not been used|has not been enabled/i.test(detail) ? "L'API « Safe Browsing » n'est pas activée dans votre projet Google Cloud (étape 2)."
    : status === 403 && /restrict|referer|blocked/i.test(detail) ? "Clé restreinte d'une façon qui bloque NoxBrowser : n'autorisez que l'API Safe Browsing, sans restriction d'application (étape 4)."
    : status === 429 ? "Quota de la clé dépassé pour aujourd'hui (Google répond HTTP 429)."
    : `Google répond HTTP ${status}${detail ? " : " + detail : ""}.`;
}

/** Relevé au démarrage : met à jour les listes demandées si l'accès de la clé a changé. */
async function refreshGoogleLists() {
  if (!personalKey()) return null;
  const r = await probeGoogleLists().catch((e) => ({ ok: false, raison: String(e.message || e) }));
  state.google = { ...(state.google ?? {}), sonde: { date: iso(), ok: r.ok, accessibles: r.accessibles ?? null, demandees: r.demandees ?? null, raison: r.raison } };
  if (r.accessibles?.length) {
    const before = Services.prefs.getStringPref("browser.safebrowsing.provider.google5.lists", "");
    Services.prefs.setStringPref(LISTS_PREF, r.accessibles.join(","));
    const now = applyGoogleLists();
    if (now.demandees.join(",") !== before) {
      state.google.configuration = { date: iso(), demandees: now.demandees, retirees: now.retirees };
      state.google.autotest = null;
      NoxWatch.log("noxguard-listes", `Listes Google demandées : ${now.demandees.join(", ") || "aucune"} ; non accessibles avec la clé personnelle : ${now.retirees.join(", ") || "aucune"}.`);
    }
  }
  await saveState();
  return r;
}

/**
 * NB-06c : vérification réelle de la détection. Deux adresses de test publiées par Google pour Safe Browsing
 * (testsafebrowsing.appspot.com) sont soumises au classificateur de Firefox, comme une page visitée : recherche
 * dans les listes téléchargées puis confirmation du hachage complet auprès de Google (v5/hashes:search). Aucune
 * adresse de l'utilisateur n'est concernée. Résultat : { date, hameconnage, malveillant } (true = détecté).
 */
const TEST_URLS = {
  hameconnage: ["https://testsafebrowsing.appspot.com/s/phishing.html", "urlclassifier.phishTable"],
  malveillant: ["https://testsafebrowsing.appspot.com/s/malware.html", "urlclassifier.malwareTable"],
};
export function classifierLookup(url, tables) {
  return new Promise((resolve) => {
    const db = Cc["@mozilla.org/url-classifier/dbservice;1"].getService(Ci.nsIUrlClassifierDBService);
    const principal = Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(url), {});
    const t = setTimeout(() => resolve(null), 20000);
    try {
      db.lookup(principal, tables, { handleEvent(found) { clearTimeout(t); resolve(String(found || "").split(",").filter(Boolean)); } });
    } catch (e) { clearTimeout(t); resolve(null); }
  });
}
export async function detectionSelfTest() {
  const res = { date: iso() };
  for (const [k, [url, prefName]] of Object.entries(TEST_URLS)) {
    const tables = Services.prefs.getStringPref(prefName, "").split(",").map((x) => x.trim()).filter((x) => x.startsWith("goog"));
    const found = tables.length ? await classifierLookup(url, tables.join(",")) : null;
    res[k] = found === null ? null : found.length > 0;
  }
  state.google = { ...(state.google ?? {}), autotest: res };
  await saveState();
  NoxWatch.log("noxguard-autotest", `Test de détection Google : hameçonnage ${res.hameconnage ? "détecté" : "non détecté"}, logiciel malveillant ${res.malveillant ? "détecté" : "non détecté"}.`);
  return res;
}

/** Enregistre (ou retire, valeur vide) la clé personnelle. Prise en compte au prochain démarrage. */
export function setPersonalKey(key) {
  key = String(key || "").trim();
  if (key && !/^[A-Za-z0-9_-]{20,100}$/.test(key)) throw new Error("Format de clé inattendu (lettres, chiffres, - et _ uniquement).");
  if (key) Services.prefs.setStringPref(KEY_PREF, key);
  else Services.prefs.clearUserPref(KEY_PREF);
  if (key && lastProbe?.h === hash(key)) Services.prefs.setStringPref(LISTS_PREF, lastProbe.accessibles.join(","));
  else Services.prefs.clearUserPref(LISTS_PREF);
  Services.prefs.savePrefFile(null);
  if (state) { state.google = { configuration: null, autotest: null, sonde: null }; saveState().catch(() => {}); }
  applyPersonalKey();
  NoxWatch.log("noxguard-cle", key ? "Clé Safe Browsing personnelle enregistrée (prise en compte au prochain démarrage)." : "Clé Safe Browsing personnelle retirée.");
  return { cle: key ? "personnelle" : "absente", redemarrageNecessaire: true };
}

/**
 * NB-06b : test d'une clé avant de l'enregistrer. Une seule requête, vers l'API Safe Browsing de Google
 * (liste des listes disponibles, aucune adresse visitée n'est envoyée), sans cookies. La clé n'est ni affichée
 * ni journalisée. Résultat : { ok, raison }.
 */
// NB-06c : le test de 0.5.1 interrogeait l'API v4 (threatLists), que Firefox 162 n'utilise plus, et ne
// téléchargeait rien : il réussissait alors que le téléchargement réel (v5, listes réservées incluses) échouait.
// Il emploie désormais l'API v5 de Firefox et télécharge réellement les listes qui seront demandées.
let autotestRunning = false;
let lastProbe = null; // { empreinte de la clé, listes accessibles } : la clé elle-même n'est pas gardée
export async function testPersonalKey(key) {
  key = String(key || "").trim();
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(key)) return { ok: false, raison: "Format inattendu : une clé Google commence en général par « AIza » et ne contient que des lettres, des chiffres, - et _." };
  const r = await probeGoogleLists(key);
  lastProbe = r.ok ? { h: hash(key), accessibles: r.accessibles } : null;
  return { ok: r.ok, raison: r.raison, demandees: r.demandees ?? [] };
}

/* ---------------- état des listes de protection ---------------- */

const GRACE_MS = 15 * 60000;
const sessionStart = Date.now();

/** Liste -> fournisseur, selon les mêmes règles que Firefox (SafeBrowsing.sys.mjs, updateProviderURLs). */
function providerMap() {
  const map = {};
  const names = new Set(Services.prefs.getChildList("browser.safebrowsing.provider.").map((n) => n.split(".")[3]));
  const order = [...names].filter((p) => p && p !== "test" && p !== "google5");
  if (Services.prefs.getBoolPref("browser.safebrowsing.provider.google5.enabled", false)) order.push("google5"); // le dernier gagne
  for (const p of order) {
    for (const l of Services.prefs.getStringPref(`browser.safebrowsing.provider.${p}.lists`, "").split(",")) {
      if (l.trim()) map[l.trim()] = p;
    }
  }
  return map;
}

/**
 * Dernière erreur de mise à jour signalée par Firefox pour ce fournisseur, si aucune réussite ne l'a suivie.
 * NB-06d : les erreurs (« download error: … ») ne nomment pas le fournisseur ; il est connu par la notification
 * « safebrowsing-update-begin » qui précède (les mises à jour sont faites une à une par le service).
 */
function lastError(provider, lastOkIso) {
  const ok = lastOkIso ? Date.parse(lastOkIso) : 0;
  // Firefox ≤ 161 : « success » ; Firefox 162 : « success:<fournisseur> » (NB-06)
  const e = [...sbEvents].reverse().find((x) => (!x.fournisseur || x.fournisseur === provider) && !String(x.resultat).startsWith("success"));
  return e && Date.parse(e.at) > ok ? e.resultat : "";
}

/**
 * NB-06d : tables réellement enregistrées par le service de classification de Gecko (nsIUrlClassifierDBService.getTables),
 * avec leur état (v2 : tronçons ; v4/v5 : état binaire et somme de contrôle). C'est la source de vérité, quel que soit
 * l'emplacement ou le format des fichiers (profil LOCAL : ProfLD, pas ProfD). { table: état } ou null si indisponible.
 */
export function storedTables() {
  return new Promise((resolve) => {
    let t = null;
    try {
      const db = Cc["@mozilla.org/url-classifier/dbservice;1"].getService(Ci.nsIUrlClassifierDBService);
      t = setTimeout(() => resolve(null), 15000);
      db.getTables((data) => {
        clearTimeout(t);
        const m = {};
        for (const line of String(data || "").split("\n")) {
          const i = line.indexOf(";");
          const name = (i < 0 ? line : line.slice(0, i)).trim();
          if (name) m[name] = i < 0 ? "" : line.slice(i + 1).trim();
        }
        resolve(m);
      });
    } catch { if (t) clearTimeout(t); resolve(null); }
  });
}

/** Dossier réel des bases Safe Browsing : profil local (ProfLD) ; seulement pour information. */
export function safebrowsingDir() {
  let base = null;
  try { base = Services.dirsvc.get("ProfLD", Ci.nsIFile).path; } catch { base = PathUtils.localProfileDir || PathUtils.profileDir; }
  return PathUtils.join(base, "safebrowsing");
}
async function countFiles(dirPath) {
  let n = 0;
  for (const c of await IOUtils.getChildren(dirPath).catch(() => [])) {
    const info = await IOUtils.stat(c).catch(() => null);
    if (info?.type === "directory") n += await countFiles(c);
    else if (info) n++;
  }
  return n;
}

/**
 * NB-06d : issue de chaque mise à jour, par fournisseur, d'après le service natif : « initialisation » (première
 * réception), « modifiee » (états des tables changés), « inchangee » (réussie, rien de nouveau), « echec ».
 * Conservée dans state.json (aucune donnée personnelle : noms de tables et empreintes d'état).
 */
async function recordOutcome(provider, resultat) {
  if (!state || !provider) return;
  state.listes ??= {};
  const prev = state.listes[provider] ?? {};
  const out = { date: iso(), resultat };
  if (!String(resultat).startsWith("success")) {
    out.issue = "echec";
    out.empreintes = prev.empreintes ?? null;
  } else {
    const map = providerMap();
    const stored = await storedTables();
    const mine = Object.keys(map).filter((t) => map[t] === provider);
    const fp = {};
    for (const t of mine) if (stored && t in stored) fp[t] = hash(stored[t]);
    out.empreintes = fp;
    out.tablesEnregistrees = Object.keys(fp).length;
    out.issue = !prev.empreintes || !Object.keys(prev.empreintes).length ? "initialisation"
      : JSON.stringify(fp) === JSON.stringify(prev.empreintes) ? "inchangee" : "modifiee";
  }
  state.listes[provider] = out;
  await saveState();
}

/** Mise à jour immédiate des listes (mêmes requêtes que Firefox, bouton « Mettre à jour » de NoxGuard). */
export function forceListUpdate() {
  const lm = Cc["@mozilla.org/url-classifier/listmanager;1"].getService(Ci.nsIUrlListManager);
  const map = providerMap();
  const tables = Object.keys(map).filter((t) => !map[t].startsWith("google") || personalKey());
  lm.forceUpdates(tables.join(","));
  NoxWatch.log("noxguard-listes", "Mise à jour des listes de protection demandée.");
  setTimeout(() => evaluate(), 60000);
  return tables.length;
}

function providerStatus(name, tables) {
  const p = (s) => { try { return Services.prefs.getStringPref(`browser.safebrowsing.provider.${name}.${s}`, ""); } catch { return ""; } };
  const last = Number(p("lastupdatetime")) || 0;
  const next = Number(p("nextupdatetime")) || 0;
  return { fournisseur: name, tables, derniereMaj: last ? iso(last) : null, ageHeures: last ? Math.round((Date.now() - last) / 360000) / 10 : null, prochaineMaj: next ? iso(next) : null };
}

/** État des listes ; verdict global : « a-jour », « en-retard », « echec ». */
export async function protectionStatus() {
  const b = (n) => Services.prefs.getBoolPref(n, false);
  const s = (n) => Services.prefs.getStringPref(n, "");
  // Listes de sécurité (hameçonnage, logiciels malveillants, téléchargements) et listes anti-pistage de Mozilla
  const tables = [s("urlclassifier.phishTable"), s("urlclassifier.malwareTable"), s("urlclassifier.downloadBlockTable"), s("urlclassifier.trackingTable")]
    .join(",").split(",").map((t) => t.trim()).filter((t) => t && !t.startsWith("moztest"));
  // NB-05e : fournisseur de chaque liste lu comme Firefox le fait (SafeBrowsing.sys.mjs : listes déclarées par
  // browser.safebrowsing.provider.<p>.lists, google5 prioritaire s'il est actif). L'ancienne déduction par le nom
  // (« goog… ») classait la liste Mozilla google-trackwhite-digest256 chez Google.
  const providerOf = providerMap();
  const used = {};
  for (const t of tables) { const p = providerOf[t]; if (p) (used[p] ??= []).push(t); }
  const protections = {
    hameconnage: b("browser.safebrowsing.phishing.enabled"),
    logicielsMalveillants: b("browser.safebrowsing.malware.enabled"),
    telechargements: b("browser.safebrowsing.downloads.enabled"),
    reputationTelechargements: b("browser.safebrowsing.downloads.remote.enabled"),
  };
  // NB-06 : la clé compilée du moteur (binaires Mozilla) n'est jamais utilisée : seule compte la clé personnelle
  const key = personalKey() ? "personnelle" : "absente";
  // NB-06d : contenu lu dans le service de classification (natif), plus dans le dossier du profil. 0.5.2 cherchait les
  // fichiers dans le profil principal (ProfD) alors que Gecko les range dans le profil LOCAL (ProfLD) : dans une
  // installation normale ce sont deux dossiers distincts, d'où « aucune liste enregistrée sur le disque » à tort.
  const stored = await storedTables();
  const sbDir = safebrowsingDir();
  const providers = [];
  for (const [name, t] of Object.entries(used)) {
    const st = providerStatus(name, t);
    st.enregistrees = stored ? t.filter((x) => x in stored) : null;
    st.manquantes = stored ? t.filter((x) => !(x in stored)) : null;
    st.derniereIssue = state?.listes?.[name] ? { date: state.listes[name].date, issue: state.listes[name].issue, resultat: state.listes[name].resultat } : null;
    // NB-05e : pas de faux « échec » juste après le démarrage. Firefox lance la première mise à jour entre 3 s et
    // 1 min après l'initialisation, et après une longue fermeture celle qui était due part au démarrage : pendant
    // les 15 premières minutes, une liste sans mise à jour récente est « en cours », pas « en échec ».
    const early = Date.now() - sessionStart < GRACE_MS;
    const err = lastError(name, st.derniereMaj);
    const conf = name.startsWith("google") ? state?.google?.configuration : null;
    if (name.startsWith("google") && key === "absente") {
      st.etat = "echec";
      st.raison = "aucune clé Safe Browsing personnelle : ces listes ne peuvent pas être téléchargées (la clé du moteur Mozilla est réservée à Firefox)";
    } else if (conf && (!st.derniereMaj || Date.parse(st.derniereMaj) < Date.parse(conf.date))) {
      // NB-06c : jamais « à jour » avant un téléchargement RÉUSSI des listes telles qu'elles sont configurées
      // (0.5.1 affichait vert pendant la première tentative, puis rouge après l'échec).
      st.etat = err ? "echec" : "en-attente";
      st.raison = err ? `téléchargement des listes refusé (${err})` : "premier téléchargement des listes en cours, pas encore confirmé";
    } else if (err && st.derniereMaj) {
      // Échec APRÈS la dernière réussite : les listes déjà enregistrées restent utilisées et Gecko réessaie.
      // Pas d'alerte pour un échec passager (faux positif) ; « en retard » si les listes vieillissent (> 24 h).
      st.etat = st.ageHeures > 24 ? "en-retard" : "a-jour";
      st.raison = `dernière tentative en échec (${err}) ; listes du ${new Date(st.derniereMaj).toLocaleString("fr-FR")} toujours utilisées, nouvelle tentative programmée`;
    } else if (st.derniereMaj && st.manquantes?.length) {
      // Mise à jour réussie mais tables absentes du service : vérifié dans Gecko lui-même, pas sur des fichiers
      st.etat = "incomplet";
      st.raison = st.manquantes.length === t.length
        ? "mise à jour réussie, mais aucune de ces listes n'est enregistrée dans le service de classification"
        : `mise à jour réussie, mais listes absentes du service de classification : ${st.manquantes.join(", ")}`;
    } else if (!st.derniereMaj) {
      st.etat = early && !err ? "en-cours" : "echec";
      st.raison = st.etat === "en-cours" ? "première mise à jour en cours" : "aucune mise à jour réussie" + (err ? ` (${err})` : "");
    } else if (st.ageHeures > 48) {
      st.etat = early && !err ? "en-cours" : "en-retard";
      st.raison = st.etat === "en-cours" ? "mise à jour en cours après une longue fermeture"
        : `dernière mise à jour il y a ${Math.round(st.ageHeures)} h` + (err ? ` (${err})` : "");
    } else {
      st.etat = "a-jour";
    }
    providers.push(st);
  }
  const nFiles = await countFiles(sbDir);
  for (const p of providers) p.fichiers = nFiles;
  const worst = providers.some((p) => p.etat === "echec") ? "echec" : providers.some((p) => p.etat === "en-retard" || p.etat === "incomplet") ? "en-retard"
    : providers.some((p) => p.etat === "en-attente" || p.etat === "en-cours") ? "en-attente" : providers.length ? "a-jour" : "echec";
  return {
    verdict: worst,
    activees: protections,
    cle: key,
    cleMoteur: builtinKeyKind(), // information seulement : jamais utilisée (NB-06)
    fournisseurs: providers,
    stockage: { dossier: "profil local (ProfLD)\\safebrowsing", fichiers: nFiles, service: stored ? Object.keys(stored).length : null },
    google: key === "personnelle" ? { ...googleLists(stored), configuration: state?.google?.configuration ?? null, autotest: state?.google?.autotest ?? null, sonde: state?.google?.sonde ?? null } : null,
    evenements: sbEvents.slice(-10),
    resume: worst === "a-jour" ? "Listes de protection à jour."
      : providers.filter((p) => p.etat !== "a-jour").map((p) => `${p.fournisseur} : ${p.raison}`).join(" ; "),
  };
}

/* ---------------- veille des mises à jour ---------------- */

async function getJSON(url) {
  const r = await fetch(url, { credentials: "omit", cache: "no-store", headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${new URL(url).host} : HTTP ${r.status}`);
  return r.json();
}
async function getText(url) {
  const r = await fetch(url, { credentials: "omit", cache: "no-store" });
  if (!r.ok) throw new Error(`${new URL(url).host} : HTTP ${r.status}`);
  return r.text();
}

async function advisories(year, count = 6) {
  const list = await getJSON(`https://api.github.com/repos/mozilla/foundation-security-advisories/contents/announce/${year}`);
  const files = list.map((f) => f.name).filter((n) => /-\d+\.yml$/.test(n))
    .sort((a, b) => Number(a.match(/-(\d+)\.yml$/)[1]) - Number(b.match(/-(\d+)\.yml$/)[1])).slice(-count);
  const res = [];
  for (const name of files) {
    const txt = await getText(`https://raw.githubusercontent.com/mozilla/foundation-security-advisories/master/announce/${year}/${name}`);
    const head = txt.split("advisories:")[0];
    res.push({
      id: name.replace(/\.yml$/, "").toUpperCase().replace("MFSA", "MFSA "),
      impact: head.match(/^impact:\s*(\w+)/m)?.[1] ?? "?",
      corrigeDans: [...head.matchAll(/^-\s*(.+)$/gm)].map((m) => m[1].trim()),
      annonce: head.match(/^announced:\s*(.+)$/m)?.[1]?.trim() ?? "",
    });
  }
  return res;
}

/** Version de l'installation officielle locale de Floorp (source de reconstruction), si présente. */
async function localFloorp() {
  try {
    const pf = Services.env.get("ProgramFiles") || "C:\\Program Files";
    const txt = await IOUtils.readUTF8(PathUtils.join(pf, "Ablaze Floorp", "application.ini"));
    return { version: txt.match(/^Version=(.+)$/m)?.[1]?.trim() ?? null, buildID: txt.match(/^BuildID=(.+)$/m)?.[1]?.trim() ?? null };
  } catch { return null; }
}

/**
 * Verdict de sécurité du moteur EXÉCUTÉ à partir des bulletins de Mozilla (chaque bulletin indique les versions de
 * Firefox qui le corrigent). NB-06b : sert aussi à recalculer l'état après un changement de moteur, avant même la
 * vérification en ligne : une alerte ne disparaît que si les bulletins de Mozilla la déclarent corrigée dans la
 * version réellement exécutée.
 */
function judge(r, emb) {
  const out = { bulletinsNonCorriges: [] };
  for (const a of r.bulletins || []) {
    for (const f of a.corrigeDans || []) {
      const m = f.match(/^Firefox (\d[\d.]*)$/);
      if (m && vgt(m[1], emb.firefox)) out.bulletinsNonCorriges.push({ id: a.id, impact: a.impact, corrigeDans: f });
    }
  }
  const securite = out.bulletinsNonCorriges.some((b) => b.impact === "critical" || b.impact === "high");
  if (emb.moteur === "floorp") {
    out.verdict = securite ? "securite" : vgt(r.floorp?.derniere, emb.floorp) ? "mise-a-jour" : vgt(r.firefox?.derniere, emb.firefox) ? "attente-amont" : "a-jour";
    out.correctifDisponible = vgt(r.floorp?.derniere, emb.floorp);
  } else {
    // Moteur Firefox officiel : toute version plus récente de Firefox est intégrable sans attendre personne.
    out.verdict = securite ? "securite" : vgt(r.firefox?.derniere, emb.firefox) ? "mise-a-jour" : "a-jour";
    out.correctifDisponible = vgt(r.firefox?.derniere, emb.firefox);
  }
  const list = out.bulletinsNonCorriges.map((b) => `${b.id} (${impactFr(b.impact)})`).join(", ");
  out.message = emb.moteur === "firefox" ? {
    "a-jour": `Moteur à jour (Firefox ${emb.firefox}, binaires officiels de Mozilla) : aucune faille connue.`,
    "mise-a-jour": `Firefox ${r.firefox?.derniere} est publié (moteur exécuté : Firefox ${emb.firefox}, sans faille grave connue). NoxUpdate proposera NoxBrowser sur ce moteur.`,
    securite: out.correctifDisponible
      ? `Mise à jour de sécurité nécessaire : Firefox ${r.firefox?.derniere} corrige ${list} (moteur exécuté : Firefox ${emb.firefox}). NoxUpdate proposera NoxBrowser sur ce moteur.`
      : `Failles connues dans le moteur Firefox ${emb.firefox} : ${list}.`,
  }[out.verdict] : {
    "a-jour": `Moteur à jour (Floorp ${emb.floorp}, Firefox ${emb.firefox}).`,
    "mise-a-jour": `Nouvelle version de Floorp publiée : ${r.floorp?.derniere} (embarquée : ${emb.floorp}). NoxBrowser doit être reconstruit sur cette version (UPDATING.md).`,
    "attente-amont": `Firefox ${r.firefox?.derniere} est sorti ; Floorp ne l'a pas encore intégré (dernière version ${r.floorp?.derniere}, embarquée). Aucun bulletin de sécurité grave ouvert pour le moteur ${emb.firefox}.`,
    securite: out.correctifDisponible
      ? `Mise à jour de sécurité nécessaire : Floorp ${r.floorp.derniere} corrige ${list}. NoxUpdate proposera NoxBrowser reconstruit sur cette version.`
      : `Failles connues dans le moteur Firefox ${emb.firefox} : ${out.bulletinsNonCorriges.map((b) => `${b.id} (${impactFr(b.impact)}, corrigé dans ${b.corrigeDans})`).join(", ")}. Floorp n'a pas encore publié de version corrigée ; NoxUpdate la proposera dès qu'elle sera disponible.`,
  }[out.verdict];
  return out;
}

/** Interroge les sources publiques ; ne télécharge ni n'installe rien. */
export async function checkUpdates({ manual = false } = {}) {
  const emb = embedded();
  const r = { date: iso(), manuel: manual, embarque: emb };
  try {
    const fx = await getJSON("https://product-details.mozilla.org/1.0/firefox_versions.json");
    r.firefox = { derniere: fx.LATEST_FIREFOX_VERSION, prochaineSortie: fx.NEXT_RELEASE_DATE ?? null };
    if (emb.moteur === "floorp") {
      const rel = await getJSON("https://api.github.com/repos/Floorp-Projects/Floorp/releases/latest");
      r.floorp = { derniere: String(rel.tag_name || "").replace(/^v/, ""), publiee: rel.published_at ?? null };
    }
    const year = new Date().getFullYear();
    let adv = await advisories(year);
    if (adv.length < 3) adv = [...(await advisories(year - 1).catch(() => [])), ...adv];
    r.bulletins = adv;
    Object.assign(r, judge(r, emb));
    r.ok = true;
  } catch (e) {
    r.ok = false;
    r.verdict = "echec";
    r.erreur = String(e.message || e).slice(0, 200);
  }
  if (!r.ok) r.message = `Vérification des mises à jour impossible : ${r.erreur}.`;
  // NB-06b : un échec (hors ligne…) ne remplace pas le dernier verdict établi : les alertes de sécurité ne
  // disparaissent qu'après une vérification réussie qui les déclare corrigées.
  state.derniereTentative = { date: r.date, ok: r.ok, erreur: r.erreur ?? null };
  if (r.ok) {
    state.derniereVerification = r;
    state.derniereReussite = r.date;
    state.moteurAConfirmer = false;
  }
  await saveState();
  const msg = r.message;

  NoxWatch.log("noxguard-maj", msg, { verdict: r.verdict });
  evaluate();
  return r;
}

/* ---------------- état global, alertes ---------------- */

const impactFr = (i) => ({ critical: "critique", high: "élevé", moderate: "modéré", low: "faible" }[i] ?? i);

/**
 * Ce qui demande l'attention de l'utilisateur. NB-05e : trois niveaux, ceux de l'icône NoxGuard.
 *  - « rouge » : problème critique, une action est nécessaire (listes de sécurité en échec, faille critique,
 *    correctif disponible et non installé, veille muette depuis 7 jours, mise à jour échouée) ;
 *  - « orange » : protection partielle (listes Google en retard ou en attente, failles élevées connues en attente d'un
 *    moteur corrigé, listes en retard, veille désactivée) ;
 *  - « info » : à savoir, sans effet sur la couleur (mise à jour ordinaire disponible, première mise à jour des listes,
 *    protection Google facultative non configurée — 0.8.4).
 * Chaque alerte : id, niveau, titre (court, pour le panneau), texte (explication), action éventuelle.
 */
export async function alerts() {
  const out = [];
  const prot = await protectionStatus();
  const google = prot.fournisseurs.filter((p) => p.fournisseur.startsWith("google"));
  const others = prot.fournisseurs.filter((p) => !p.fournisseur.startsWith("google"));
  for (const p of others) {
    if (p.etat === "echec") out.push({ id: "listes-" + p.fournisseur, categorie: "protection", niveau: "rouge", titre: `Listes ${p.fournisseur} en échec`, texte: `Les listes de protection ${p.fournisseur} (anti-pistage, extensions dangereuses) ne se mettent pas à jour : ${p.raison}. Vérifiez la connexion, puis « Mettre à jour les listes ».`, action: "listes" });
    else if (p.etat === "en-retard" || p.etat === "incomplet") out.push({ id: "listes-" + p.fournisseur, categorie: "protection", niveau: "orange", titre: p.etat === "incomplet" ? `Listes ${p.fournisseur} incomplètes` : `Listes ${p.fournisseur} en retard`, texte: `Listes de protection ${p.fournisseur} : ${p.raison}.`, action: "listes" });
    else if (p.etat === "en-cours") out.push({ id: "listes-" + p.fournisseur, categorie: "protection", niveau: "info", titre: `Listes ${p.fournisseur} : mise à jour en cours`, texte: `Listes de protection ${p.fournisseur} : ${p.raison}.` });
  }
  if (prot.cle === "absente" && google.length) {
    // NB-06b : protection FACULTATIVE non configurée, distincte d'une faille du moteur ; le panneau la classe à part.
    // 0.8.4 (distribution publique) : niveau « info », le bouclier reste vert. Rien n'est cassé et chaque nouvel
    // utilisateur la verrait sinon en orange dès l'installation ; le manque reste dit dans le panneau et sur NoxHub.
    out.push({ id: "google-sb", categorie: "option", niveau: "info", connue: true, titre: "Protection Google à configurer (facultatif)",
      texte: "Facultatif, sans rapport avec les failles du moteur. L'avertissement de Google contre l'hameçonnage et les logiciels malveillants (Safe Browsing) demande une clé personnelle gratuite : celle du moteur Mozilla est réservée à Firefox. Restent actifs : listes de Mozilla, isolation des sites, bac à sable, HTTPS, signature des extensions.", action: "cle" });
  } else {
    for (const p of google) {
      if (p.etat === "echec") out.push({ id: "listes-google", categorie: "protection", niveau: "rouge", titre: "Listes Google en échec", texte: `Google Safe Browsing (clé ${prot.cle}) : ${p.raison}. Vérifiez la clé.`, action: "cle" });
      else if (p.etat === "en-retard" || p.etat === "incomplet") out.push({ id: "listes-google", categorie: "protection", niveau: "orange", titre: p.etat === "incomplet" ? "Listes Google incomplètes" : "Listes Google en retard", texte: `Google Safe Browsing : ${p.raison}.`, action: "listes" });
      // NB-06c : bouclier orange tant que le téléchargement n'est pas confirmé (jamais vert par anticipation)
      else if (p.etat === "en-attente" || p.etat === "en-cours") out.push({ id: "listes-google", categorie: "protection", niveau: "orange", titre: "Protection Google : téléchargement en attente", texte: `Google Safe Browsing : ${p.raison}. Le bouclier passera au vert une fois les listes téléchargées.`, action: "listes" });
    }
    const at = prot.google?.autotest;
    if (google.length && google.every((p) => p.etat === "a-jour") && !at && !autotestRunning) {
      // Listes téléchargées avant le démarrage de NoxGuard : test de détection lancé maintenant
      autotestRunning = true;
      detectionSelfTest().then(() => evaluate()).catch((e) => console.error("[NoxGuard]", e)).finally(() => { autotestRunning = false; });
    }
    if (google.length && google.every((p) => p.etat === "a-jour") && at && (at.hameconnage === false || at.malveillant === false)) {
      out.push({ id: "google-autotest", categorie: "protection", niveau: "orange", titre: "Détection Google non confirmée",
        texte: `Les listes Google sont téléchargées, mais l'adresse de test de Google ${at.hameconnage === false ? "d'hameçonnage" : "de logiciel malveillant"} n'a pas été reconnue (test du ${new Date(at.date).toLocaleString("fr-FR")}).`, action: "listes" });
    }
    const missing = (prot.google?.listes ?? []).filter((l) => !l.demandee);
    if (google.length && missing.length) {
      out.push({ id: "google-listes-reservees", categorie: "option", niveau: "info", titre: "Listes Google réservées aux partenaires",
        texte: `Non accessibles avec une clé personnelle : ${missing.map((l) => l.libelle).join(", ")}. Les téléchargements restent contrôlés par les listes hameçonnage et logiciels malveillants (adresse d'origine) et par Windows (marque « provenant d'Internet » : SmartScreen et antivirus).` });
    }
  }
  const off = Object.entries(prot.activees).filter(([, v]) => !v).map(([k]) => ({ hameconnage: "hameçonnage", logicielsMalveillants: "logiciels malveillants", telechargements: "téléchargements dangereux", reputationTelechargements: "réputation des téléchargements" }[k]));
  if (off.length) out.push({ id: "protections-off", categorie: "protection", niveau: "orange", titre: "Protections désactivées", texte: `Désactivé dans les réglages : ${off.join(", ")}.`, action: "details" });

  // Moteur : conformité de ce qui s'exécute, puis failles connues (verdict calculé pour le moteur EXÉCUTÉ)
  const emb = embedded();
  const conf = engineConformity(emb);
  if (conf && !conf.conforme) {
    out.push({ id: "moteur-non-conforme", categorie: "moteur", niveau: "rouge", titre: "Moteur inattendu",
      texte: `Le moteur exécuté (Firefox ${conf.execute.firefox}, build ${conf.execute.buildID}) n'est pas celui de cette version de NoxBrowser (Firefox ${conf.declare.firefox}, build ${conf.declare.buildID}). Réinstallez NoxBrowser ou revenez à la version précédente.`, action: "details" });
  }
  const v = state?.derniereVerification;
  const pourCeMoteur = v && v.embarque?.firefox === emb.firefox;
  if (v && !pourCeMoteur) {
    // Ne devrait pas arriver (recalcul au démarrage) : un verdict d'un autre moteur n'est jamais affiché
    out.push({ id: "moteur-a-confirmer", categorie: "moteur", niveau: "orange", titre: "Sécurité du moteur à vérifier",
      texte: `Le moteur a changé (Firefox ${v.embarque?.firefox} → ${emb.firefox}) ; la vérification des failles connues est en cours.`, action: "verifier" });
  } else if (v?.verdict === "securite") {
    const critical = v.bulletinsNonCorriges?.some((b) => b.impact === "critical");
    const fixAvailable = v.correctifDisponible ?? false;
    // Rouge si une faille CRITIQUE est ouverte ; sinon orange : l'action revient à NoxUpdate, dont l'alerte passe au
    // rouge dès qu'une version corrigée de NoxBrowser est disponible.
    out.push({ id: "maj-securite", categorie: "moteur", niveau: critical ? "rouge" : "orange", titre: fixAvailable ? "Correctif de sécurité disponible" : "Failles connues dans le moteur", texte: v.message, action: "maj" });
  } else if (v?.verdict === "mise-a-jour") {
    out.push({ id: "maj", categorie: "moteur", niveau: "info", titre: v.embarque?.moteur === "firefox" ? "Nouvelle version de Firefox publiée" : "Nouveau moteur Floorp publié", texte: v.message });
  }
  if (pourCeMoteur && state?.moteurAConfirmer && v.verdict !== "securite") {
    out.push({ id: "moteur-recalcule", categorie: "moteur", niveau: "info", titre: "Nouveau moteur : confirmation en ligne en cours",
      texte: `Après le passage à Firefox ${emb.firefox}, l'état a été recalculé d'après les bulletins de Mozilla déjà connus${v.recalcule ? ` (${new Date(v.recalcule).toLocaleString("fr-FR")})` : ""} ; une vérification en ligne le confirme.` });
  }
  const last = state?.derniereReussite ? Date.parse(state.derniereReussite) : 0;
  const since = state?.depuis ? Date.parse(state.depuis) : Date.now();
  const lastErr = state?.derniereTentative && !state.derniereTentative.ok ? state.derniereTentative.erreur : null;
  if (!pref.updateCheck()) {
    out.push({ id: "veille-off", categorie: "veille", niveau: "orange", titre: "Veille de sécurité désactivée", texte: "La vérification des mises à jour de sécurité est désactivée : NoxBrowser peut devenir obsolète sans prévenir." });
  } else if (Date.now() - (last || since) > pref.staleDays() * DAY) {
    out.push({ id: "veille-ancienne", categorie: "veille", niveau: "rouge", titre: "Veille de sécurité muette", texte: `Aucune vérification des mises à jour réussie depuis ${last ? Math.floor((Date.now() - last) / DAY) + " jours" : "l'installation"}${lastErr ? " (" + lastErr + ")" : ""}.`, action: "verifier" });
  }
  // NoxUpdate : mise à jour de NoxBrowser disponible, téléchargée ou échouée
  try {
    const U = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxUpdate.sys.mjs");
    for (const a of U.alerts()) out.push({ categorie: "mise-a-jour", ...a });
  } catch (e) { console.error("[NoxGuard] NoxUpdate", e); }
  const rank = { rouge: 0, orange: 1, info: 2 };
  return out.sort((x, y) => rank[x.niveau] - rank[y.niveau]);
}

/**
 * NB-06b : état du moteur seul, distinct des protections facultatives : { niveau, texte, date }.
 * niveau : « vert » (aucune faille connue, confirmé), « orange »/« rouge » (failles), « attente » (à confirmer).
 */
export function engineStatus() {
  const emb = embedded();
  const conf = engineConformity(emb);
  const v = state?.derniereVerification;
  const label = engineLabel(emb);
  if (conf && !conf.conforme) return { niveau: "rouge", texte: `Moteur inattendu : Firefox ${emb.firefox} au lieu de Firefox ${conf.declare.firefox}.` };
  if (!v || v.embarque?.firefox !== emb.firefox) return { niveau: "attente", texte: `${label[0].toUpperCase() + label.slice(1)} : vérification des failles connues en cours.` };
  const date = state.derniereReussite;
  if (v.verdict === "securite") {
    return { niveau: v.bulletinsNonCorriges?.some((b) => b.impact === "critical") ? "rouge" : "orange", date,
      texte: `Failles connues dans le moteur Firefox ${emb.firefox} : ${v.bulletinsNonCorriges.map((b) => `${b.id} (${impactFr(b.impact)})`).join(", ")}.` };
  }
  return { niveau: state.moteurAConfirmer ? "attente" : "vert", date,
    texte: `Moteur Firefox ${emb.firefox} : aucune faille connue` + (state.moteurAConfirmer ? " d'après les bulletins déjà connus, confirmation en ligne en cours." : ".") +
      (v.verdict === "mise-a-jour" ? ` Firefox ${v.firefox?.derniere} est publié.` : "") };
}

/** Niveau global, celui de l'icône : « vert », « orange » ou « rouge ». */
export async function level() {
  const list = await alerts();
  const niveau = list.some((a) => a.niveau === "rouge") ? "rouge" : list.some((a) => a.niveau === "orange") ? "orange" : "vert";
  const titre = { vert: "Protections opérationnelles", orange: "Protection partielle", rouge: "Problème de sécurité" }[niveau];
  return { niveau, titre, alertes: list };
}

export async function status() {
  return {
    embarque: embedded(),
    protections: await protectionStatus(),
    mises: { active: pref.updateCheck(), intervalleHeures: pref.intervalH(), derniereVerification: state?.derniereVerification ?? null, derniereReussite: state?.derniereReussite ?? null },
    alertes: await alerts(),
    signatures: signatureStatus(),
  };
}

const listeners = new Set();
/** Abonnement aux changements de niveau (icône de la barre d'outils). */
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/**
 * NB-05e : plus de barres de notification à chaque démarrage. L'état est porté par l'icône NoxGuard ; seule une
 * alerte ROUGE nouvelle (sujet et texte jamais signalés) ouvre UNE barre, une seule fois. Les alertes orange et
 * les informations restent dans le panneau de l'icône et dans NoxControl.
 */
async function notify() {
  const lv = await level();
  for (const fn of listeners) { try { fn(lv); } catch (e) { console.error("[NoxGuard]", e); } }
  state.notifie ??= {};
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const box = win?.gNotificationBox;
  const fresh = lv.alertes.filter((a) => a.niveau === "rouge" && state.notifie[a.id] !== hash(a.texte));
  if (box && fresh.length && !box.getNotificationWithValue("noxguard")) {
    for (const a of fresh) state.notifie[a.id] = hash(a.texte);
    try {
      box.appendNotification("noxguard", {
        label: "NoxGuard : " + (fresh.length === 1 ? fresh[0].titre + ". " + fresh[0].texte : fresh.map((a) => a.titre).join(" ; ") + "."),
        priority: box.PRIORITY_WARNING_HIGH,
      }, [{
        label: "Voir",
        accessKey: "V",
        callback: () => { openPanel(win); return false; },
      }]);
      NoxWatch.log("noxguard-alerte", fresh.map((a) => a.titre).join(" ; "), { sujets: fresh.map((a) => a.id) });
    } catch (e) { console.error("[NoxGuard] notification", e); }
  }
  if (lv.niveau !== state.dernierNiveau) {
    NoxWatch.log("noxguard-niveau", `${lv.titre} (${lv.alertes.filter((a) => a.niveau !== "info").map((a) => a.titre).join(" ; ") || "aucune alerte"})`, { niveau: lv.niveau });
    state.dernierNiveau = lv.niveau;
  }
  await saveState();
}

function hash(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) | 0; return String(h); }

/** Ouvre le panneau NoxGuard de la fenêtre (ou NoxControl si l'icône a été retirée de la barre). */
export function openPanel(win = Services.wm.getMostRecentWindow("navigator:browser")) {
  const btn = win?.document.getElementById("nox-guard-button");
  if (btn && btn.checkVisibility?.()) btn.click();
  else win?.openTrustedLinkIn("chrome://noxbrowser/content/noxcontrol/index.html#protections", "tab");
}

/**
 * NB-06b : changement de moteur depuis la dernière exécution (mise à jour, retour arrière, réinstallation).
 * Le verdict enregistré concernait l'ancien moteur : il est recalculé pour le moteur exécuté à partir des bulletins
 * de Mozilla déjà téléchargés (chacun indique la version qui le corrige). Une faille n'est retirée que si son
 * bulletin la déclare corrigée dans cette version ; sans bulletins connus, l'état reste « à vérifier ». Une
 * vérification en ligne est ensuite lancée au plus tôt (moteurAConfirmer) et remplace ce recalcul.
 */
function engineChanged() {
  const emb = embedded();
  const before = state.moteur ?? (state.derniereVerification?.embarque
    ? { firefox: state.derniereVerification.embarque.firefox, geckoBuildID: state.derniereVerification.embarque.geckoBuildID ?? null } : null);
  state.moteur = { firefox: emb.firefox, geckoBuildID: emb.geckoBuildID, noxbrowser: emb.noxbrowser };
  if (!before || (before.firefox === emb.firefox && (!before.geckoBuildID || before.geckoBuildID === emb.geckoBuildID))) return;
  const old = state.derniereVerification;
  if (old?.ok && old.bulletins?.length) {
    const re = judge(old, emb);
    state.derniereVerification = { ...old, ...re, embarque: emb, recalcule: iso(), avant: { firefox: before.firefox, verdict: old.verdict } };
  } else {
    state.derniereVerification = null;
  }
  state.moteurAConfirmer = true;
  state.notifie = {};
  NoxWatch.log("noxguard-moteur", `Moteur changé : Firefox ${before.firefox} -> ${emb.firefox}. État de sécurité recalculé` +
    (state.derniereVerification ? ` d'après les bulletins connus (${state.derniereVerification.verdict}, avant : ${old.verdict})` : " (aucun bulletin connu)") + ", vérification en ligne lancée.",
    { de: before.firefox, vers: emb.firefox });
}

/** Date de la dernière vérification amont réussie (ISO) ou null. */
export const lastCheck = () => state?.derniereReussite ?? null;

/** Réévaluation immédiate (après une action de l'utilisateur). */
export function refresh() { evaluate(); }

let evalTimer = null;
function evaluate() {
  if (evalTimer) clearTimeout(evalTimer);
  evalTimer = setTimeout(() => { evalTimer = null; notify().catch((e) => console.error("[NoxGuard]", e)); }, 2000);
}

function due() {
  if (state?.moteurAConfirmer) return true; // changement de moteur : vérification en ligne au plus tôt
  const t = state?.derniereTentative ?? state?.derniereVerification;
  const last = t?.date ? Date.parse(t.date) : 0;
  const ok = t?.ok;
  // Après un échec : nouvel essai au bout de 3 h ; sinon à l'intervalle choisi (24 h par défaut).
  return Date.now() - last > (ok ? pref.intervalH() * HOUR : 3 * HOUR);
}

async function saveState() {
  await IOUtils.writeJSON(statePath + ".tmp", state, { flush: true });
  await IOUtils.move(statePath + ".tmp", statePath);
}

let updating = null; // fournisseur en cours de mise à jour (« safebrowsing-update-begin »)
const sbObserver = {
  observe(subject, topic, data) {
    if (topic === "safebrowsing-update-begin") { updating = String(data || "") || null; return; }
    const res = String(data || "").slice(0, 80);
    const fournisseur = res.startsWith("success:") ? res.slice(8) : updating;
    updating = null;
    sbEvents.push({ at: iso(), fournisseur, resultat: res });
    recordOutcome(fournisseur, res).catch((e) => console.error("[NoxGuard]", e));
    if (sbEvents.length > 50) sbEvents.shift();
    // NB-06c : après un téléchargement Google réussi, test réel de détection (une fois par configuration et par jour)
    if (String(data).startsWith("success:google") && personalKey()) {
      const at = state?.google?.autotest;
      if (!at || Date.now() - Date.parse(at.date) > DAY || at.hameconnage !== true || at.malveillant !== true) {
        setTimeout(() => detectionSelfTest().then(() => evaluate()).catch((e) => console.error("[NoxGuard]", e)), 5000);
      }
    }
    evaluate();
  },
};

/**
 * NB-06c : date de la configuration Google en vigueur (listes demandées). Seul un téléchargement réussi APRÈS cette
 * date compte comme confirmation ; elle ne change que si les listes demandées changent.
 */
function googleConfigured() {
  if (!personalKey()) { if (state.google) state.google = null; return; }
  const now = Services.prefs.getStringPref("browser.safebrowsing.provider.google5.lists", "").split(",").filter(Boolean);
  const all = origLists("google5").split(",").filter(Boolean);
  const c = state.google?.configuration;
  if (!c || c.demandees?.join(",") !== now.join(",")) {
    state.google = { ...(state.google ?? {}), configuration: { date: iso(), demandees: now, retirees: all.filter((t) => !now.includes(t)) }, autotest: null };
    NoxWatch.log("noxguard-listes", `Listes Google demandées : ${now.join(", ") || "aucune"} ; non accessibles avec la clé personnelle : ${all.filter((t) => !now.includes(t)).join(", ") || "aucune"}.`);
  }
}

/**
 * Signatures des extensions : Firefox ne revérifie celles déjà installées qu'une fois par jour
 * (minuteur « xpi-signature-verification ») ou après une mise à jour du moteur. Une extension non
 * signée reprise d'un autre profil (migration) resterait donc active jusqu'à 24 h : la vérification
 * est lancée à chaque démarrage. Résultat : noms des extensions désactivées, journalisés.
 */
let lastSignatureCheck = null;
export async function verifyAddonSignatures() {
  try {
    const { XPIExports } = ChromeUtils.importESModule("resource://gre/modules/addons/XPIExports.sys.mjs");
    const changes = await XPIExports.XPIDatabase.verifySignatures();
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    const all = await AddonManager.getAddonsByTypes(["extension", "theme", "locale", "dictionary"]);
    const refusees = all.filter((a) => a.appDisabled && a.signedState !== undefined && a.signedState <= 0 && !a.isBuiltin && !a.isSystem);
    lastSignatureCheck = { at: iso(), changements: { desactivees: changes?.disabled?.length ?? 0, reactivees: changes?.enabled?.length ?? 0 }, nonSignees: refusees.map((a) => a.name) };
    if (lastSignatureCheck.changements.desactivees > 0) {
      NoxWatch.log("noxguard-signatures", "Extension(s) sans signature valide désactivée(s).", { extensions: refusees.map((a) => a.name) });
    }
  } catch (e) {
    lastSignatureCheck = { at: iso(), erreur: String(e.message || e).slice(0, 200) };
  }
  return lastSignatureCheck;
}
export const signatureStatus = () => ({
  exigee: Services.prefs.getBoolPref("xpinstall.signatures.required", false),
  verrouillee: Services.prefs.prefIsLocked("xpinstall.signatures.required"),
  derniereVerification: lastSignatureCheck,
});

/** NB-06c : appelé tôt (noxbrowser.cfg, final-ui-startup), avant l'initialisation de Safe Browsing. */
let prepared = false;
export function prepare() {
  if (prepared) return;
  prepared = true;
  applyPersonalKey();
}

export async function start() {
  if (started) return;
  started = true;
  prepare();
  setTimeout(() => verifyAddonSignatures(), 10000);
  dir = PathUtils.join(PathUtils.profileDir, "noxguard");
  statePath = PathUtils.join(dir, "state.json");
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  state = await IOUtils.readJSON(statePath).catch(() => null);
  if (!state || typeof state !== "object") state = { format: 1, depuis: iso() };
  await readDeclared();
  engineChanged();
  googleConfigured();
  Services.obs.addObserver(sbObserver, "safebrowsing-update-finished");
  Services.obs.addObserver(sbObserver, "safebrowsing-update-begin");
  if (personalKey()) setTimeout(() => refreshGoogleLists().then(() => evaluate()).catch((e) => console.error("[NoxGuard]", e)), 8000);
  // Premier examen 3 min après le démarrage (Firefox lance ses mises à jour de listes au repos),
  // puis contrôle toutes les heures : vérification amont si elle est due, alertes.
  // NB-05e : couleur de l'icône dès 15 s (aucune barre pour l'orange), nouvel examen à 3 min.
  setTimeout(() => evaluate(), 15000);
  sbTimer = setTimeout(() => evaluate(), 3 * 60000);
  const tick = async () => {
    try {
      if (pref.updateCheck() && due()) await checkUpdates();
      else evaluate();
    } catch (e) { console.error("[NoxGuard]", e); }
  };
  // Après un changement de moteur, vérification en ligne dès 20 s (sinon 90 s, si elle est due)
  setTimeout(tick, state.moteurAConfirmer ? 20000 : 90000);
  timer = setInterval(tick, HOUR);
}

export function stop() {
  if (!started) return;
  started = false;
  if (timer) clearInterval(timer);
  if (sbTimer) clearTimeout(sbTimer);
  timer = sbTimer = null;
  try { Services.obs.removeObserver(sbObserver, "safebrowsing-update-finished"); } catch {}
  try { Services.obs.removeObserver(sbObserver, "safebrowsing-update-begin"); } catch {}
}
