// SPDX-License-Identifier: MPL-2.0
/**
 * NoxSession — sauvegarde persistante et récupération après incident.
 *
 * Ce que Firefox fait déjà (et que NoxSession ne refait pas) :
 *  - SessionStore enregistre toutes les 15 s fenêtres, onglets, épinglés, historique des
 *    onglets, positions et tailles de fenêtres, brouillons de formulaires (sauf mots de
 *    passe et numéros de carte valides), en écriture atomique, sur 4 fichiers
 *    (recovery, recovery.bak, previous, upgrade) ;
 *  - les espaces de travail de Floorp suivent les onglets (attribut persistant) et Floorp
 *    sauvegarde lui-même leur organisation (workspaces/backup, 15 min, 7 jours).
 *
 * Ce que NoxSession ajoute :
 *  - des GÉNÉRATIONS conservées plusieurs jours (automatiques toutes les N min seulement
 *    si quelque chose a changé, points manuels, état au moment d'un incident, état de fin
 *    de session, état avant chaque restauration, imports), chacune vérifiable par empreinte
 *    SHA-256, écrite de façon atomique (fichier temporaire, vidage disque, renommage) ;
 *  - la configuration NoxBrowser (barre latérale, panneaux, politiques, NoxHub, NoxControl,
 *    espaces de travail) avec chaque génération ;
 *  - l'adresse de la conversation ouverte dans chaque panneau IA (jamais son contenu) ;
 *  - le classement de la cause probable d'un arrêt (NoxSystem) et une reprise prudente :
 *    après un incident, les onglets épinglés ne se rechargent qu'à l'ouverture ; après deux
 *    incidents de suite, la page de restauration sélective de Firefox remplace la reprise
 *    automatique (réglage noxbrowser.session.safeRestore, appliqué par noxbrowser.cfg) ;
 *  - restauration sélective dans une nouvelle fenêtre, export / import, diagnostic local.
 *
 * Données exclues des générations : fenêtres privées, onglets du conteneur privé de Floorp,
 * cookies de session, sessionStorage, champs de formulaire dont le nom évoque un mot de
 * passe, un code ou des données bancaires, valeurs ressemblant à un numéro de carte ou à
 * un IBAN. Les journaux (incidents, NoxWatch) ne contiennent ni adresse ni titre de page.
 */

const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const { AsyncShutdown } = ChromeUtils.importESModule("resource://gre/modules/AsyncShutdown.sys.mjs");
const NoxSystem = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxSystem.sys.mjs");
const NoxWatch = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxWatch.sys.mjs");
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  SessionStartup: "moz-src:///browser/components/sessionstore/SessionStartup.sys.mjs",
  PrivacyFilter: "resource://gre/modules/sessionstore/PrivacyFilter.sys.mjs",
  E10SUtils: "resource://gre/modules/E10SUtils.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const FORMAT = "noxsession/1";
const P = "noxbrowser.session.";
const pref = {
  enabled: () => Services.prefs.getBoolPref(P + "enabled", true),
  intervalMs: () => Math.min(240, Math.max(1, Services.prefs.getIntPref(P + "intervalMinutes", 10))) * 60000,
  keepAuto: () => Math.min(200, Math.max(2, Services.prefs.getIntPref(P + "keepAuto", 24))),
  keepManual: () => Math.min(200, Math.max(1, Services.prefs.getIntPref(P + "keepManual", 20))),
  keepDays: () => Math.min(365, Math.max(1, Services.prefs.getIntPref(P + "keepDays", 14))),
  maxTotalMB: () => Math.min(2048, Math.max(5, Services.prefs.getIntPref(P + "maxTotalMB", 100))),
  resumePanels: () => Services.prefs.getBoolPref(P + "resumePanels", true),
  safeRestore: () => Services.prefs.getBoolPref(P + "safeRestore", true),
  testPauseMs: () => Services.prefs.getIntPref(P + "test.pauseBeforeRenameMs", 0),
};
export const SETTINGS = {
  intervalMinutes: { type: "int", min: 1, max: 240, def: 10 },
  keepAuto: { type: "int", min: 2, max: 200, def: 24 },
  keepManual: { type: "int", min: 1, max: 200, def: 20 },
  keepDays: { type: "int", min: 1, max: 365, def: 14 },
  maxTotalMB: { type: "int", min: 5, max: 2048, def: 100 },
  resumePanels: { type: "bool", def: true },
  safeRestore: { type: "bool", def: true },
};

export const KIND_LABELS = {
  auto: "automatique",
  manuel: "point manuel",
  "fin-de-session": "fin de session",
  incident: "état à l'incident",
  "avant-restauration": "avant restauration",
  import: "importée",
};
const KEEP_SPECIAL = 10; // incidents et états avant restauration conservés
const TICK_MS = 60000;
const IMPORT_MAX_BYTES = 20 * 1048576;

let started = false;
let dir = "";
let genDir = "";
let statePath = "";
let indexPath = "";
let incidentsPath = "";
let state = null;      // état courant (écrit dans state.json)
let prevState = null;  // état de la session précédente
let index = null;      // { format, generations: [...] } du plus récent au plus ancien
let timer = null;
let queue = Promise.resolve();
let lastIncident = null;
const verified = new Map(); // id -> "ok" | message d'erreur
const perf = [];            // derniers relevés de coût des captures
const knownPanels = new Map(); // id -> { id, url, current }
const resumed = new WeakSet();
let shutdownBlocker = null;

const iso = (t = Date.now()) => new Date(t).toISOString();
function serial(fn) {
  const p = queue.then(fn);
  queue = p.catch((e) => console.error("[NoxSession]", e));
  return p;
}
const browserWindows = () => [...Services.wm.getEnumerator("navigator:browser")].filter((w) => !w.closed);
const isPrivateWin = (w) => { try { return lazy.PrivateBrowsingUtils.isWindowPrivate(w); } catch { return false; } };

export function sha256(str) {
  const h = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  h.init(h.SHA256);
  const bytes = new TextEncoder().encode(str);
  h.update(bytes, bytes.length);
  return [...h.finish(false)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
}

/* ---------------- filtrage des données sensibles ---------------- */

const SENSITIVE_NAME = /pass|pwd|mdp|mot.?de.?passe|secret|token|otp|totp|2fa|\bpin\b|cvc|cvv|csc|card|carte|cc-?num|ccnum|cc-?exp|iban|bic\b|swift|\brib\b|account.?n|routing|ssn|secu|passport|passeport/i;

function luhn(d) {
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}
/** Clé de contrôle d'un IBAN (ISO 13616, modulo 97) : évite de prendre un texte ordinaire pour un IBAN. */
function ibanValid(d) {
  const r = (d.slice(4) + d.slice(0, 4)).toUpperCase();
  let m = 0;
  for (const ch of r) {
    const c = ch.charCodeAt(0);
    const v = c >= 65 ? String(c - 55) : ch;
    for (const digit of v) m = (m * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return m === 1;
}
export function sensitiveValue(v) {
  if (typeof v !== "string") return false;
  const d = v.replace(/[\s.-]/g, "");
  if (/^\d{13,19}$/.test(d) && luhn(d)) return true;           // numéro de carte
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/i.test(d) && ibanValid(d)) return true; // IBAN (clé de contrôle vérifiée)
  return false;
}

let removedFields = 0;
function cleanMap(m) {
  if (!m || typeof m !== "object") return undefined;
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(m)) {
    if (SENSITIVE_NAME.test(k) || sensitiveValue(v) || embeddedSession(v)) { removedFields++; continue; }
    out[k] = v;
    n++;
  }
  return n ? out : undefined;
}
// Une valeur de formulaire qui n'est pas une simple saisie : un objet (Firefox range ainsi la session
// complète de about:sessionrestore) ou un texte qui contient lui-même une session entière, non filtrée.
function embeddedSession(v) {
  if (v && typeof v === "object") return true;
  return typeof v === "string" && /"windows"\s*:/.test(v) && /"tabs"\s*:/.test(v) && /"entries"\s*:/.test(v);
}
// Pages de Firefox dont le formulaire caché (`sessionData`) contient la session précédente complète,
// y compris les champs que NoxSession retire : rien de leur formulaire n'est conservé.
const SESSION_PAGES = /^about:(sessionrestore|welcomeback)(?![a-z])/i;

function cleanForm(f, pageUrl) {
  if (!f || typeof f !== "object") return f ?? null;
  if (SESSION_PAGES.test(f.url || pageUrl || "")) { removedFields++; return null; }
  const out = { url: f.url };
  const id = cleanMap(f.id);
  const xpath = cleanMap(f.xpath);
  if (id) out.id = id;
  if (xpath) out.xpath = xpath;
  if (typeof f.innerHTML === "string" && !sensitiveValue(f.innerHTML)) out.innerHTML = f.innerHTML;
  if (Array.isArray(f.children)) out.children = f.children.map((c) => cleanForm(c));
  return out.id || out.xpath || out.innerHTML || out.children?.some(Boolean) ? out : null;
}

function privateContainerId() {
  try {
    const { ContextualIdentityService } = ChromeUtils.importESModule("resource://gre/modules/ContextualIdentityService.sys.mjs");
    ContextualIdentityService.ensureDataReady();
    return ContextualIdentityService._identities?.find((i) => i.floorpPrivateContainer === true)?.userContextId ?? null;
  } catch {
    return null;
  }
}

// Confidentialité stricte des formulaires (NB-05) : aucune donnée de formulaire n'est conservée,
// ni par Firefox (browser.sessionstore.privacy_level = 2), ni par NoxSession.
const strictForms = () => Services.prefs.getBoolPref(P + "strictFormPrivacy", true);

/** Retire toute donnée de formulaire d'un état de session (à toute profondeur). */
function stripForms(o) {
  let n = 0;
  const walk = (x) => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if ("formdata" in x) { delete x.formdata; n++; }
    for (const k in x) walk(x[k]);
  };
  walk(o);
  return n;
}

function cleanTab(t) {
  delete t.storage;
  if (t.formdata && strictForms()) { delete t.formdata; removedFields++; }
  if (t.formdata) {
    const e = t.entries?.[(t.index || t.entries?.length || 1) - 1];
    const f = cleanForm(t.formdata, e?.url);
    if (f) t.formdata = f;
    else delete t.formdata;
  }
  if (typeof t.image === "string" && t.image.length > 2048) delete t.image;
  return t;
}
function cleanWindow(w, pcId) {
  const keep = (t) => t && !(pcId && t.userContextId === pcId);
  const selectedTab = w.tabs?.[(w.selected || 1) - 1];
  w.tabs = (w.tabs || []).filter(keep).map(cleanTab);
  const sel = w.tabs.indexOf(selectedTab);
  w.selected = sel >= 0 ? sel + 1 : Math.min(w.selected || 1, Math.max(1, w.tabs.length));
  w._closedTabs = (w._closedTabs || []).filter((c) => keep(c?.state)).map((c) => ({ ...c, state: cleanTab(c.state) }));
  return w;
}

/** Retire de l'état de session tout ce qui ne doit pas être conservé par NoxSession (modifie l'objet). */
export function sanitizeSession(s) {
  delete s.lastSessionState;
  delete s.deferredInitialState;
  delete s.cookies;
  s.windows ??= [];
  s._closedWindows ??= [];
  lazy.PrivacyFilter.filterPrivateWindowsAndTabs(s);
  const pcId = privateContainerId();
  s.windows = s.windows.map((w) => cleanWindow(w, pcId)).filter((w) => w.tabs.length);
  s._closedWindows = s._closedWindows.map((w) => cleanWindow(w, pcId)).filter((w) => w.tabs.length);
  if (!s.selectedWindow || s.selectedWindow > s.windows.length) s.selectedWindow = s.windows.length ? 1 : 0;
  return s;
}

const VOLATILE = new Set(["lastAccessed", "lastUpdate", "startTime", "recentCrashes", "scroll", "image", "iconLoadingPrincipal", "requestedIndex"]);
const volatileReplacer = (k, v) => (VOLATILE.has(k) ? undefined : v);

/* ---------------- configuration NoxBrowser ---------------- */

const CONFIG_PREFS = [
  "floorp.panelSidebar.data", "floorp.panelSidebar.config",
  "floorp.workspaces.v4.store", "floorp.workspaces.v4.config", "floorp.workspaces.enabled",
];
const configPrefAllowed = (name) =>
  CONFIG_PREFS.includes(name) || (name.startsWith("noxbrowser.") && !name.startsWith(P + "runtime.") && !name.startsWith(P + "test."));

function snapshotPrefs() {
  const out = {};
  const names = new Set([...CONFIG_PREFS, ...Services.prefs.getChildList("noxbrowser.")]);
  for (const name of names) {
    if (!configPrefAllowed(name) || !Services.prefs.prefHasUserValue(name)) continue;
    switch (Services.prefs.getPrefType(name)) {
      case Services.prefs.PREF_STRING: out[name] = { t: "s", v: Services.prefs.getStringPref(name) }; break;
      case Services.prefs.PREF_INT: out[name] = { t: "i", v: Services.prefs.getIntPref(name) }; break;
      case Services.prefs.PREF_BOOL: out[name] = { t: "b", v: Services.prefs.getBoolPref(name) }; break;
    }
  }
  return out;
}

/* ---------------- panneaux IA : adresse de la conversation ---------------- */

function panelData() {
  try { return JSON.parse(Services.prefs.getStringPref("floorp.panelSidebar.data", "{}")).data || []; } catch { return []; }
}
function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.host : null;
  } catch { return null; }
}
/**
 * Navigateur de contenu d'un panneau web. Chez Floorp, l'élément #sidebar-panel-<id> charge
 * une petite fenêtre browser.xhtml ; la page web est dans son navigateur interne.
 */
function contentBrowserOf(b) {
  try {
    const w = b.browsingContext?.associatedWindow;
    if (!w) return null;
    return w.floorpWebPanelContentBrowser ?? w.gBrowser?.selectedBrowser ?? w.document?.getElementById("floorp-webpanel-content-browser") ?? null;
  } catch {
    return null;
  }
}

/** Mémorise l'adresse courante de chaque panneau web, si elle reste sur le site configuré. */
function readPanels() {
  const data = panelData();
  let changed = false;
  for (const win of browserWindows()) {
    if (isPrivateWin(win)) continue;
    for (const b of win.document.querySelectorAll(".sidebar-panel-browser")) {
      const id = b.id.replace(/^sidebar-panel-/, "");
      const cfg = data.find((d) => d.id === id);
      if (!cfg || cfg.type !== "web") continue;
      let cur = null;
      try { cur = contentBrowserOf(b)?.currentURI?.spec ?? null; } catch { /* panneau en cours de création */ }
      const host = hostOf(cfg.url);
      if (!cur || !host || hostOf(cur) !== host) continue;
      const prev = knownPanels.get(id);
      if (!prev || prev.current !== cur || prev.url !== cfg.url) {
        knownPanels.set(id, { id, url: cfg.url, current: cur });
        changed = true;
      }
    }
  }
  for (const id of [...knownPanels.keys()]) {
    if (!data.some((d) => d.id === id)) { knownPanels.delete(id); changed = true; }
  }
  return changed;
}
const panelList = () => [...knownPanels.values()];

/** Principal du site cible, avec les attributs d'origine du panneau (conteneur éventuel). */
function sitePrincipal(b, url) {
  let attrs = {};
  try { attrs = b.contentPrincipal?.originAttributes ?? {}; } catch { /* panneau pas encore chargé */ }
  return Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(url), attrs);
}
function loadInPanel(panel, url) {
  try {
    const b = contentBrowserOf(panel);
    if (!b) return false;
    b.loadURI(Services.io.newURI(url), { triggeringPrincipal: sitePrincipal(b, url) });
    return true;
  } catch (e) {
    console.error("[NoxSession] panneau", e);
    return false;
  }
}
/** À la création d'un panneau web, rouvre la dernière conversation connue (même site). */
function tryResume(b) {
  if (resumed.has(b) || !pref.resumePanels()) return;
  const id = b.id?.replace(/^sidebar-panel-/, "");
  const saved = id && knownPanels.get(id);
  const cfg = panelData().find((d) => d.id === id);
  if (!saved || !cfg || saved.url !== cfg.url || saved.current === cfg.url || hostOf(saved.current) !== hostOf(cfg.url)) return;
  resumed.add(b);
  let tries = 0;
  const go = () => {
    if (!b.isConnected) return;
    // Attendre que la page d'accueil du panneau ait commencé à se charger dans le navigateur interne
    const inner = contentBrowserOf(b);
    const spec = inner?.currentURI?.spec ?? "about:blank";
    if ((!inner || spec === "about:blank") && tries++ < 60) { setTimeout(go, 250); return; }
    if (loadInPanel(b, saved.current)) NoxWatch.log("panneau-repris", "Conversation d'un panneau IA rouverte à sa dernière adresse.", { panneau: id });
  };
  go();
}
function watchPanels(win) {
  if (isPrivateWin(win) || win.__noxSessionPanels) return;
  win.__noxSessionPanels = true;
  const scan = (root) => {
    if (root.classList?.contains("sidebar-panel-browser")) tryResume(root);
    for (const b of root.querySelectorAll?.(".sidebar-panel-browser") ?? []) tryResume(b);
  };
  let tries = 0;
  const attach = () => {
    const box = win.document.getElementById("panel-sidebar-browser-box");
    if (!box) { if (!win.closed && tries++ < 60) setTimeout(attach, 500); return; }
    scan(box);
    const mo = new win.MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) scan(n);
    });
    mo.observe(box, { childList: true, subtree: true });
    win.addEventListener("unload", () => mo.disconnect(), { once: true });
  };
  attach();
}

/* ---------------- état, index, journal des incidents ---------------- */

async function writeState() {
  state.lastAlive = Date.now();
  state.panels = panelList();
  state.safeRestore = pref.safeRestore(); // relu par noxbrowser.cfg avant les préférences utilisateur
  await IOUtils.writeJSON(statePath, state, { tmpPath: statePath + ".tmp", flush: true });
}

async function writeIndex() {
  await IOUtils.writeJSON(indexPath, index, { tmpPath: indexPath + ".tmp" });
}

function entryOf(g, bytes) {
  return { id: g.id, kind: g.kind, label: g.label, createdAt: g.createdAt, stats: g.stats, bytes, sha256: g.sha256, contentHash: g.contentHash };
}

async function rebuildIndex() {
  const gens = [];
  for (const p of await IOUtils.getChildren(genDir).catch(() => [])) {
    if (!p.endsWith(".jsonlz4")) continue;
    try {
      const g = await readFile(p);
      gens.push(entryOf(g, (await IOUtils.stat(p)).size));
    } catch (e) {
      await quarantine(p, e);
    }
  }
  gens.sort((a, b) => b.createdAt - a.createdAt);
  index = { format: FORMAT, generations: gens };
  await writeIndex();
  NoxWatch.log("noxsession-index", "Index des sauvegardes NoxSession reconstruit.", { generations: gens.length });
}

async function loadIndex() {
  try {
    index = await IOUtils.readJSON(indexPath);
    if (index?.format !== FORMAT || !Array.isArray(index.generations)) throw new Error("format");
    // Fichiers absents (supprimés à la main) : retirés de l'index
    const present = [];
    for (const g of index.generations) if (await IOUtils.exists(genPath(g.id))) present.push(g);
    if (present.length !== index.generations.length) {
      index.generations = present;
      await writeIndex();
    }
  } catch {
    await rebuildIndex();
  }
}

async function appendIncident(rec) {
  const line = JSON.stringify(rec) + "\n";
  await IOUtils.writeUTF8(incidentsPath, line, { mode: "appendOrCreate" });
  const text = await IOUtils.readUTF8(incidentsPath).catch(() => "");
  const lines = text.trim().split("\n");
  if (lines.length > 50) await IOUtils.writeUTF8(incidentsPath, lines.slice(-50).join("\n") + "\n", { tmpPath: incidentsPath + ".tmp" });
}

export async function incidents(limit = 50) {
  const text = await IOUtils.readUTF8(incidentsPath).catch(() => "");
  return text.trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse().slice(0, limit);
}

/* ---------------- générations ---------------- */

const genPath = (id) => PathUtils.join(genDir, id + ".jsonlz4");
function newId(kind, at) {
  const s = new Date(at).toISOString().replace(/[-:]/g, "").replace(".", "");
  return `${s}-${kind}`;
}

async function readFile(path) {
  const g = await IOUtils.readJSON(path, { decompress: true });
  if (g?.format !== FORMAT || !g.session || !Array.isArray(g.session.windows) || !g.id) throw new Error("format inconnu");
  if (sha256(JSON.stringify({ session: g.session, nox: g.nox })) !== g.sha256) throw new Error("empreinte SHA-256 incorrecte (fichier altéré ou incomplet)");
  return g;
}

/** Lit et vérifie une génération. */
export async function readGeneration(id) {
  try {
    const g = await readFile(genPath(id));
    verified.set(id, "ok");
    return g;
  } catch (e) {
    verified.set(id, String(e.message || e));
    throw e;
  }
}

/**
 * Confidentialité stricte des formulaires (NB-05).
 * Activée : browser.sessionstore.privacy_level = 2, donc Firefox ne relève plus aucun champ de
 * formulaire (ni brouillon, ni donnée sensible), puis les données déjà enregistrées sont retirées :
 * état en mémoire (nouveau relevé des onglets), fichiers de session de Firefox (en cours, de
 * secours, précédent, de mise à niveau) et sauvegardes NoxSession. Conséquence : les brouillons
 * de formulaires ne sont plus restaurés après une fermeture ou un incident.
 * Désactivée : retour au comportement de Firefox (privacy_level = 0, tous les sites).
 * NB-05b : activée par défaut (noxbrowser.js, et privacy_level = 2 par défaut dans noxbrowser.cfg) ;
 * au démarrage, enforceStrictForms() réapplique la règle aux fichiers natifs de Firefox (utile
 * après une migration de profil ou un réglage modifié à la main).
 */
export async function setStrictFormPrivacy(on) {
  Services.prefs.setBoolPref(P + "strictFormPrivacy", !!on);
  if (!on) {
    // La valeur par défaut est 2 (noxbrowser.cfg) : désactiver revient au réglage de Firefox, 0.
    Services.prefs.setIntPref("browser.sessionstore.privacy_level", 0);
    Services.prefs.savePrefFile(null);
    NoxWatch.log("noxsession-formulaires", "Confidentialité stricte des formulaires désactivée.");
    return { strict: false };
  }
  const result = await enforceStrictForms();
  NoxWatch.log("noxsession-formulaires", "Confidentialité stricte des formulaires activée ; données de formulaires existantes retirées.", { fichiersFirefox: Object.keys(result.firefox).length, sauvegardes: result.noxsession });
  return result;
}

/** Applique la confidentialité stricte : réglage de Firefox, mémoire, fichiers natifs, sauvegardes NoxSession. */
export async function enforceStrictForms() {
  if (Services.prefs.getIntPref("browser.sessionstore.privacy_level", 0) !== 2) {
    Services.prefs.clearUserPref("browser.sessionstore.privacy_level");
    if (Services.prefs.getIntPref("browser.sessionstore.privacy_level", 0) !== 2) Services.prefs.setIntPref("browser.sessionstore.privacy_level", 2);
  }
  Services.prefs.savePrefFile(null);
  const result = { strict: true, firefox: {}, noxsession: 0, privacyLevel: Services.prefs.getIntPref("browser.sessionstore.privacy_level", -1) };
  // 1. Mémoire : nouveau relevé de chaque onglet ; on compte ce qui resterait de relevés anciens
  await flushAll();
  // Les onglets et fenêtres fermés gardent en mémoire le relevé fait avant le passage en strict, et
  // SessionStore les réécrirait au prochain enregistrement : on oublie ceux qui contiennent des
  // formulaires (ils ne pourront plus être rouverts par Ctrl+Maj+T), les autres sont conservés.
  result.ongletsFermesOublies = 0;
  result.fenetresFermeesOubliees = 0;
  try {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const closed = lazy.SessionStore.getClosedTabDataForWindow(win);
      for (let i = closed.length - 1; i >= 0; i--) {
        if (stripForms(structuredClone(closed[i])) > 0) {
          lazy.SessionStore.forgetClosedTab(win, i);
          result.ongletsFermesOublies++;
        }
      }
    }
    const cw = lazy.SessionStore.getClosedWindowData();
    for (let i = cw.length - 1; i >= 0; i--) {
      if (stripForms(structuredClone(cw[i])) > 0) {
        lazy.SessionStore.forgetClosedWindow(i);
        result.fenetresFermeesOubliees++;
      }
    }
  } catch (e) { result.erreurFermes = String(e.message || e); }
  try { result.memoireRestante = stripForms(JSON.parse(lazy.SessionStore.getBrowserState())); } catch (e) { result.erreurMemoire = String(e); }
  // 2. Écriture immédiate par Firefox (fichier en cours), puis nettoyage des autres fichiers
  try {
    const { SessionSaver } = ChromeUtils.importESModule("moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs");
    await SessionSaver.run();
  } catch (e) { result.erreurEcriture = String(e); }
  const prof = PathUtils.profileDir;
  const bdir = PathUtils.join(prof, "sessionstore-backups");
  const files = [PathUtils.join(prof, "sessionstore.jsonlz4"), ...(await IOUtils.getChildren(bdir).catch(() => []))]
    .filter((p) => /\.(jsonlz4|baklz4)(-\d+)?$|jsonlz4-\d+$/.test(p));
  for (const p of files) {
    try {
      if (!(await IOUtils.exists(p))) continue;
      const s = await IOUtils.readJSON(p, { decompress: true });
      const n = stripForms(s);
      if (n > 0) {
        await IOUtils.writeJSON(p + ".nox-tmp", s, { compress: true, flush: true });
        await IOUtils.move(p + ".nox-tmp", p);
      }
      result.firefox[PathUtils.filename(p)] = n;
    } catch (e) { result.firefox[PathUtils.filename(p)] = "illisible : " + (e.message || e); }
  }
  // 3. Sauvegardes NoxSession : réécrites sans formulaire (empreintes recalculées)
  await serial(async () => {
    for (const entry of index.generations) {
      try {
        const g = await readFile(genPath(entry.id));
        if (stripForms(g.session) === 0) continue;
        g.contentHash = sha256(JSON.stringify({ session: g.session, nox: g.nox }, volatileReplacer));
        g.sha256 = sha256(JSON.stringify({ session: g.session, nox: g.nox }));
        g.filtered = { ...(g.filtered || {}), strictForms: true };
        const path = genPath(g.id);
        await IOUtils.writeJSON(path + ".tmp", g, { compress: true, flush: true });
        await IOUtils.move(path + ".tmp", path);
        Object.assign(entry, entryOf(g, (await IOUtils.stat(path)).size));
        result.noxsession++;
      } catch { /* génération illisible : laissée telle quelle, signalée par la vérification */ }
    }
    await writeIndex();
  });
  return result;
}

async function quarantine(path, err) {
  const cdir = PathUtils.join(dir, "corrompues");
  await IOUtils.makeDirectory(cdir, { ignoreExisting: true });
  const name = PathUtils.filename(path);
  await IOUtils.move(path, PathUtils.join(cdir, name), { noOverwrite: false }).catch(() => {});
  NoxWatch.log("noxsession-corrompue", "Une sauvegarde NoxSession illisible a été mise à l'écart.", { fichier: name, erreur: String(err?.message || err) });
  // On garde les 5 plus récentes pour examen
  const kids = (await IOUtils.getChildren(cdir).catch(() => [])).sort().reverse();
  for (const k of kids.slice(5)) await IOUtils.remove(k).catch(() => {});
}

function stats(session, panels) {
  let tabs = 0;
  let pinned = 0;
  for (const w of session.windows) {
    tabs += w.tabs.length;
    pinned += w.tabs.filter((t) => t.pinned).length;
  }
  return { windows: session.windows.length, tabs, pinned, closedWindows: session._closedWindows?.length ?? 0, panels: panels.filter((p) => p.current && p.current !== p.url).length };
}

async function flushAll() {
  let flusher = null;
  for (const url of ["moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs", "resource:///modules/sessionstore/TabStateFlusher.sys.mjs"]) {
    try { flusher = ChromeUtils.importESModule(url).TabStateFlusher; break; } catch { /* autre emplacement */ }
  }
  if (!flusher) return;
  await Promise.race([
    Promise.all(browserWindows().map((w) => flusher.flushWindow(w).catch(() => {}))),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
}

/**
 * Crée une génération. Sans `force`, rien n'est écrit si le contenu est identique à la
 * génération la plus récente (seules des données volatiles ont changé).
 * @param {string} kind auto | manuel | fin-de-session | incident | avant-restauration | import
 * @param {{label?, force?, flush?, state?, panels?, prefs?}} opts state : état de session à
 *   utiliser au lieu de l'état courant (session précédente, import).
 */
export function capture(kind, opts = {}) {
  return serial(() => doCapture(kind, opts));
}

async function doCapture(kind, { label = "", force = false, flush = false, state: given = null, panels = null, prefs = null } = {}) {
  if (!started) throw new Error("NoxSession inactif");
  const t0 = ChromeUtils.now();
  if (flush) await flushAll();
  const t1 = ChromeUtils.now();
  removedFields = 0;
  const raw = given ? JSON.parse(JSON.stringify(given)) : JSON.parse(lazy.SessionStore.getBrowserState());
  const session = sanitizeSession(raw);
  if (!given) readPanels();
  const nox = { prefs: prefs ?? snapshotPrefs(), panels: panels ?? panelList() };
  const contentHash = sha256(JSON.stringify({ session, nox }, volatileReplacer));
  const syncMs = ChromeUtils.now() - t1;
  const latest = index.generations[0];
  if (!force && latest && latest.contentHash === contentHash) {
    record({ kind, skipped: true, syncMs, ms: ChromeUtils.now() - t0 });
    return { skipped: true, id: latest.id };
  }
  if (!session.windows.length && kind !== "manuel") {
    record({ kind, skipped: true, syncMs, ms: ChromeUtils.now() - t0, empty: true });
    return { skipped: true, empty: true };
  }
  const at = Date.now();
  const g = {
    format: FORMAT,
    id: newId(kind, at),
    kind,
    label: String(label).slice(0, 120),
    createdAt: at,
    app: { name: "NoxBrowser", version: Services.appinfo.version, buildID: Services.appinfo.appBuildID },
    stats: stats(session, nox.panels),
    filtered: { formFields: removedFields },
    contentHash,
    sha256: sha256(JSON.stringify({ session, nox })),
    session,
    nox,
  };
  const path = genPath(g.id);
  const tmp = path + ".tmp";
  await IOUtils.writeJSON(tmp, g, { compress: true, flush: true });
  const pause = pref.testPauseMs();
  if (pause > 0) {
    // Point de test, à usage unique : fenêtre pendant laquelle l'écriture est « en cours »
    // (fichier temporaire seul). Effacé avant la pause pour ne pas toucher le lancement suivant.
    Services.prefs.clearUserPref(P + "test.pauseBeforeRenameMs");
    Services.prefs.savePrefFile(null);
    NoxWatch.log("noxsession-test", "Pause de test avant validation d'une sauvegarde.", { ms: pause });
    await new Promise((r) => setTimeout(r, pause));
  }
  await IOUtils.move(tmp, path, { noOverwrite: true });
  const bytes = (await IOUtils.stat(path)).size;
  index.generations.unshift(entryOf(g, bytes));
  verified.set(g.id, "ok");
  await applyRetention();
  await writeIndex();
  state.lastGeneration = { id: g.id, at };
  await writeState();
  NoxWatch.noteSession?.({ id: g.id, at, kind });
  record({ kind, skipped: false, syncMs, ms: ChromeUtils.now() - t0, bytes, flushMs: t1 - t0 });
  return { skipped: false, id: g.id, bytes, stats: g.stats };
}

function record(r) {
  perf.unshift({ at: Date.now(), ...r, syncMs: +r.syncMs.toFixed(2), ms: +r.ms.toFixed(2) });
  perf.length = Math.min(perf.length, 50);
}

async function removeGen(entry) {
  await IOUtils.remove(genPath(entry.id)).catch(() => {});
  verified.delete(entry.id);
}

async function applyRetention() {
  const gens = index.generations;
  const now = Date.now();
  const cutoff = now - pref.keepDays() * 86400000;
  const groups = { auto: [], manual: [], incident: [], before: [] };
  for (const g of gens) {
    if (g.kind === "manuel" || g.kind === "import") groups.manual.push(g);
    else if (g.kind === "incident") groups.incident.push(g);
    else if (g.kind === "avant-restauration") groups.before.push(g);
    else groups.auto.push(g);
  }
  const drop = new Set([
    ...groups.auto.slice(pref.keepAuto()),
    ...groups.manual.slice(pref.keepManual()),
    ...groups.incident.slice(KEEP_SPECIAL),
    ...groups.before.slice(KEEP_SPECIAL),
  ]);
  // Âge : sauvegardes automatiques uniquement (les points manuels et imports restent)
  for (const g of [...groups.auto, ...groups.incident, ...groups.before]) if (g.createdAt < cutoff) drop.add(g);
  // Taille totale : les plus anciennes non manuelles d'abord
  let total = gens.filter((g) => !drop.has(g)).reduce((s, g) => s + g.bytes, 0);
  const max = pref.maxTotalMB() * 1048576;
  for (const g of [...gens].reverse()) {
    if (total <= max) break;
    if (drop.has(g) || g.kind === "manuel" || g.kind === "import") continue;
    drop.add(g);
    total -= g.bytes;
  }
  // Jamais la plus récente
  drop.delete(gens[0]);
  if (!drop.size) return;
  for (const g of drop) await removeGen(g);
  index.generations = gens.filter((g) => !drop.has(g));
}

/** Liste des générations (métadonnées) avec l'état de vérification connu. */
export function list() {
  return (index?.generations ?? []).map((g) => ({ ...g, kindLabel: KIND_LABELS[g.kind] ?? g.kind, check: verified.get(g.id) ?? null }));
}

/** Vérifie toutes les générations ; les illisibles sont mises à l'écart. */
export function verifyAll() {
  return serial(async () => {
    const res = { ok: 0, bad: [] };
    for (const g of [...index.generations]) {
      try { await readGeneration(g.id); res.ok++; } catch (e) {
        res.bad.push({ id: g.id, error: String(e.message || e) });
        await quarantine(genPath(g.id), e);
        index.generations = index.generations.filter((x) => x !== g);
      }
    }
    if (res.bad.length) await writeIndex();
    return res;
  });
}

/** Génération valide la plus récente (vérifiée), ou null. */
export async function latestValid() {
  for (const g of [...(index?.generations ?? [])]) {
    try { return await readGeneration(g.id); } catch (e) {
      await serial(async () => {
        await quarantine(genPath(g.id), e);
        index.generations = index.generations.filter((x) => x !== g);
        await writeIndex();
      });
    }
  }
  return null;
}

export function remove(id) {
  return serial(async () => {
    const g = index.generations.find((x) => x.id === id);
    if (!g) return false;
    await removeGen(g);
    index.generations = index.generations.filter((x) => x !== g);
    await writeIndex();
    return true;
  });
}

/** Description d'une génération pour l'interface (fenêtres, onglets, panneaux). */
export async function describe(id) {
  const g = await readGeneration(id);
  const tabInfo = (t, i) => {
    const e = t.entries?.[(t.index || t.entries.length) - 1] ?? t.entries?.[t.entries.length - 1] ?? {};
    return { index: i, title: e.title || e.url || "(sans titre)", url: e.url || "", host: hostOf(e.url) ?? (e.url || "").split(":")[0], pinned: !!t.pinned, hidden: !!t.hidden, form: !!t.formdata, history: t.entries?.length ?? 0, workspace: t.attributes?.floorpWorkspaceId ?? null };
  };
  return {
    id: g.id, kind: g.kind, kindLabel: KIND_LABELS[g.kind] ?? g.kind, label: g.label, createdAt: g.createdAt, stats: g.stats, filtered: g.filtered ?? null,
    windows: g.session.windows.map((w, wi) => ({ index: wi, selected: w.selected, geometry: { x: w.screenX, y: w.screenY, width: w.width, height: w.height, mode: w.sizemode }, tabs: w.tabs.map(tabInfo) })),
    panels: (g.nox?.panels ?? []).map((p) => ({ id: p.id, host: hostOf(p.url), current: p.current, home: p.url })),
    prefs: Object.keys(g.nox?.prefs ?? {}),
  };
}

/* ---------------- restauration ---------------- */

function hubTab() {
  return { entries: [{ url: "chrome://noxbrowser/content/noxhub/index.html", title: "NoxHub", triggeringPrincipal_base64: lazy.E10SUtils.SERIALIZED_SYSTEMPRINCIPAL }], index: 1 };
}

function openWindow() {
  return new Promise((resolve) => {
    const from = Services.wm.getMostRecentWindow("navigator:browser");
    let win = null;
    const obs = (subject) => {
      if (subject !== win) return;
      Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
      resolve(win);
    };
    Services.obs.addObserver(obs, "browser-delayed-startup-finished");
    win = from.OpenBrowserWindow({ private: false });
  });
}

/**
 * Restaure une sélection d'onglets d'une génération, chaque fenêtre d'origine dans une
 * nouvelle fenêtre (position et taille d'origine). Sans `load`, aucun onglet n'est chargé
 * avant d'être ouvert (un onglet NoxHub est affiché) : un onglet problématique ne peut pas
 * bloquer la restauration.
 * @param {{window: number, tabs: number[]}[]} selection
 */
export async function restoreSelection(id, selection, { load = false } = {}) {
  const g = await readGeneration(id);
  await capture("avant-restauration", { label: `avant restauration de ${id}` });
  const def = Services.prefs.getDefaultBranch("");
  const pinnedKey = "browser.sessionstore.restore_pinned_tabs_on_demand";
  const touchPinned = !load && !Services.prefs.prefHasUserValue(pinnedKey) && !def.getBoolPref(pinnedKey, false);
  if (touchPinned) def.setBoolPref(pinnedKey, true);
  let windows = 0;
  let tabs = 0;
  try {
    for (const sel of selection) {
      const w = g.session.windows[sel.window];
      if (!w) continue;
      const picked = [...new Set(sel.tabs)].sort((a, b) => a - b).map((i) => w.tabs[i]).filter(Boolean);
      if (!picked.length) continue;
      const ws = JSON.parse(JSON.stringify({ ...w, tabs: picked, _closedTabs: [] }));
      const orig = picked.indexOf(w.tabs[(w.selected || 1) - 1]);
      ws.selected = orig >= 0 ? orig + 1 : 1;
      if (!load) {
        const pos = ws.tabs.filter((t) => t.pinned).length;
        ws.tabs.splice(pos, 0, hubTab());
        ws.selected = pos + 1;
      }
      const win = await openWindow();
      lazy.SessionStore.setWindowState(win, { windows: [ws] }, true);
      windows++;
      tabs += picked.length;
    }
  } finally {
    if (touchPinned) setTimeout(() => def.setBoolPref(pinnedKey, false), 5000);
  }
  NoxWatch.log("noxsession-restauration", "Onglets restaurés depuis une sauvegarde NoxSession.", { generation: id, fenetres: windows, onglets: tabs, charges: load });
  return { windows, tabs };
}

/** Rouvre dans les panneaux de la fenêtre active les conversations d'une génération. */
export async function restorePanels(id) {
  const g = await readGeneration(id);
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  const data = panelData();
  let loaded = 0;
  let pending = 0;
  for (const p of g.nox?.panels ?? []) {
    const cfg = data.find((d) => d.id === p.id);
    if (!cfg || !p.current || hostOf(p.current) !== hostOf(cfg.url)) continue;
    knownPanels.set(p.id, { id: p.id, url: cfg.url, current: p.current });
    const b = win?.document.getElementById("sidebar-panel-" + p.id);
    if (b && loadInPanel(b, p.current)) loaded++;
    else pending++; // rouvert à la prochaine ouverture du panneau
  }
  return { loaded, pending };
}

/** Restaure la configuration NoxBrowser d'une génération (préférences autorisées uniquement). */
export async function restoreConfig(id) {
  const g = await readGeneration(id);
  await capture("avant-restauration", { label: `configuration avant restauration de ${id}`, force: true });
  const snap = g.nox?.prefs ?? {};
  const changed = [];
  for (const [name, { t, v }] of Object.entries(snap)) {
    if (!configPrefAllowed(name)) continue;
    try {
      if (t === "s" && Services.prefs.getStringPref(name, null) !== v) { Services.prefs.setStringPref(name, v); changed.push(name); }
      else if (t === "i" && Services.prefs.getIntPref(name, null) !== v) { Services.prefs.setIntPref(name, v); changed.push(name); }
      else if (t === "b" && Services.prefs.getBoolPref(name, null) !== v) { Services.prefs.setBoolPref(name, v); changed.push(name); }
    } catch (e) { console.error("[NoxSession] préférence", name, e); }
  }
  // Réglages NoxBrowser absents de la sauvegarde : ils avaient alors leur valeur par défaut
  for (const name of Services.prefs.getChildList("noxbrowser.")) {
    if (configPrefAllowed(name) && !(name in snap) && !name.startsWith(P) && Services.prefs.prefHasUserValue(name)) {
      Services.prefs.clearUserPref(name);
      changed.push(name);
    }
  }
  NoxWatch.log("noxsession-configuration", "Configuration NoxBrowser restaurée depuis une sauvegarde.", { generation: id, reglages: changed.length });
  return { changed, restartAdvised: changed.some((n) => n.startsWith("floorp.")) };
}

/* ---------------- export / import ---------------- */

/** Exporte une génération en JSON lisible. Sans `forms`, les brouillons de formulaires sont retirés. */
export async function exportGeneration(id, path, { forms = false } = {}) {
  const g = await readGeneration(id);
  if (!forms) stripForms(g.session);
  g.sha256 = sha256(JSON.stringify({ session: g.session, nox: g.nox }));
  const out = {
    _note: "Export NoxSession. Contient les adresses et titres des onglets" + (forms ? " et des brouillons de formulaires" : "") + " ; ni mots de passe, ni cookies, ni données de navigation privée.",
    ...g,
  };
  await IOUtils.writeUTF8(path, JSON.stringify(out, null, 1), { tmpPath: path + ".tmp" });
  return { bytes: (await IOUtils.stat(path)).size };
}

const IMPORT_URL = /^(https?:\/\/|about:(blank|newtab|home)$)/i;
const clampInt = (v, lo, hi, d) => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** Nettoyage strict d'une session venue d'un fichier : adresses web uniquement, sans principal ni données de page. */
export function sanitizeImported(s) {
  let total = 0;
  const principalFor = (url) => {
    try {
      if (/^https?:/i.test(url)) return lazy.E10SUtils.serializePrincipal(Services.scriptSecurityManager.createContentPrincipal(Services.io.newURI(url), {}));
    } catch { /* adresse invalide */ }
    return undefined;
  };
  const tab = (t) => {
    if (!t || !Array.isArray(t.entries) || total >= 2000) return null;
    const entries = t.entries.slice(-50)
      .filter((e) => typeof e?.url === "string" && e.url.length <= 8192 && IMPORT_URL.test(e.url))
      .map((e) => ({ url: e.url, title: typeof e.title === "string" ? e.title.slice(0, 1024) : undefined, triggeringPrincipal_base64: principalFor(e.url) }));
    if (!entries.length) return null;
    total++;
    return { entries, index: clampInt(t.index, 1, entries.length, entries.length), pinned: t.pinned === true };
  };
  const win = (w) => {
    if (!w || !Array.isArray(w.tabs)) return null;
    const tabs = w.tabs.slice(0, 500).map(tab).filter(Boolean);
    if (!tabs.length) return null;
    const out = { tabs, selected: clampInt(w.selected, 1, tabs.length, 1) };
    for (const k of ["screenX", "screenY", "width", "height"]) if (Number.isInteger(w[k]) && Math.abs(w[k]) < 100000) out[k] = w[k];
    if (["normal", "maximized", "minimized"].includes(w.sizemode)) out.sizemode = w.sizemode;
    return out;
  };
  const windows = (Array.isArray(s?.windows) ? s.windows : []).slice(0, 20).map(win).filter(Boolean);
  return { windows, selectedWindow: windows.length ? 1 : 0, _closedWindows: [] };
}

/** Importe un fichier (export NoxSession, ou session Firefox/Floorp .jsonlz4 / .json) comme génération « importée ». */
export async function importFile(path) {
  const st = await IOUtils.stat(path);
  if (st.size > IMPORT_MAX_BYTES) throw new Error("fichier trop volumineux (20 Mo au plus)");
  let data;
  try { data = await IOUtils.readJSON(path, { decompress: true }); } catch { data = await IOUtils.readJSON(path); }
  const isNox = data?.format === FORMAT;
  const session = sanitizeImported(isNox ? data.session : data);
  if (!session.windows.length) throw new Error("aucun onglet web importable dans ce fichier");
  const panels = isNox && Array.isArray(data.nox?.panels)
    ? data.nox.panels.filter((p) => typeof p?.id === "string" && hostOf(p.url) && hostOf(p.current) === hostOf(p.url)).map((p) => ({ id: p.id, url: p.url, current: p.current }))
    : [];
  return capture("import", { label: PathUtils.filename(path), state: session, panels, prefs: {}, force: true });
}

/* ---------------- diagnostic local ---------------- */

/**
 * Diagnostic local au format Markdown (avec bloc JSON), destiné à être lu par une personne
 * ou une IA. Anonymisé par défaut : sites remplacés par « site-N », chemins personnels
 * masqués. Ne contient ni adresse de page, ni titre, ni formulaire, ni conversation.
 */
export async function diagnostic({ anonymize = true } = {}) {
  const hosts = new Map();
  const home = (() => { try { return Services.dirsvc.get("Home", Ci.nsIFile).path; } catch { return null; } })();
  const prof = PathUtils.profileDir;
  const anonHost = (h) => {
    if (!h) return h;
    if (!hosts.has(h)) hosts.set(h, `site-${hosts.size + 1}`);
    return hosts.get(h);
  };
  const scrub = (v, key = "") => {
    if (Array.isArray(v)) return v.map((x) => scrub(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, k)]));
    if (typeof v !== "string") return v;
    let s = v;
    if (prof) s = s.split(prof).join("<profil>");
    if (home) s = s.split(home).join("<dossier-utilisateur>");
    if (!anonymize) return s;
    if (/^(site|host|origin|panneau)$/i.test(key)) return anonHost(s);
    return s.replace(/\bhttps?:\/\/([^\s/"'<>]+)[^\s"'<>]*/gi, (_, h) => `<${anonHost(h)}>`);
  };
  let gfx = {};
  try {
    const gi = Cc["@mozilla.org/gfx/info;1"].getService(Ci.nsIGfxInfo);
    gfx = { carte: gi.adapterDescription, pilote: gi.adapterDriverVersion, datePilote: gi.adapterDriverDate, erreurs: gi.getFailures?.({}) ?? [] };
  } catch { /* indisponible */ }
  let tabs = 0;
  const wins = browserWindows();
  for (const w of wins) tabs += w.gBrowser?.tabs.length ?? 0;
  const sys = (k) => { try { return Services.sysinfo.getProperty(k); } catch { return null; } };
  const nw = await NoxWatch.status();
  const data = {
    genere: iso(),
    anonymise: anonymize,
    navigateur: { nom: "NoxBrowser", version: Services.appinfo.version, build: Services.appinfo.appBuildID, base: "Floorp / Firefox " + Services.appinfo.platformVersion },
    systeme: { os: `${sys("name")} ${sys("version")}`, architecture: sys("arch"), processeurs: sys("cpucount"), memoireTotaleMo: Math.round((sys("memsize") || 0) / 1048576), memoire: NoxSystem.memoryStatus(), demarrageWindows: (() => { const b = NoxSystem.bootTime(); return b ? iso(b) : null; })() },
    graphique: gfx,
    sessionActuelle: { fenetres: wins.length, onglets: tabs },
    derniereFinDeSession: lastIncident ?? (state?.lastIncident ?? null),
    incidents: await incidents(20),
    noxsession: { ...(await status()), generations: list().slice(0, 30).map((g) => ({ id: g.id, type: g.kindLabel, creee: iso(g.createdAt), stats: g.stats, octets: g.bytes, verification: g.check })) },
    noxwatch: {
      etat: { active: nw.running, octets: nw.bytes, intervalleS: nw.intervalSec },
      releves: NoxWatch.history?.() ?? [],
      // Relevés de la session précédente : les plus utiles après un incident
      relevesSessionPrecedente: NoxWatch.previous?.()?.history ?? (NoxWatch.previous?.()?.last ? [NoxWatch.previous().last] : []),
      finSessionPrecedente: NoxWatch.previous?.()?.session ?? null,
      evenements: await NoxWatch.recent(200),
    },
  };
  delete data.noxsession.dir;
  const d = scrub(data);
  const inc = d.derniereFinDeSession;
  const md = [
    `# Diagnostic NoxBrowser — ${new Date().toLocaleString()}`,
    "",
    "> Export local, créé à la demande, jamais envoyé automatiquement.",
    `> Anonymisé : ${anonymize ? "oui (sites remplacés par site-N, chemins personnels masqués)" : "non (noms de sites conservés, chemins personnels masqués)"}.`,
    "> Ne contient ni adresse de page, ni titre, ni contenu de formulaire ou de conversation.",
    "> Limite : données du navigateur seulement. Elles ne permettent pas de diagnostiquer le matériel du PC.",
    "",
    "## Résumé",
    `- Navigateur : ${d.navigateur.nom} ${d.navigateur.version} (build ${d.navigateur.build}), ${d.systeme.os} ${d.systeme.architecture}`,
    `- Mémoire : ${d.systeme.memoireTotaleMo} Mo au total${d.systeme.memoire ? `, ${d.systeme.memoire.availMB} Mo disponibles (charge ${d.systeme.memoire.loadPct} %)` : ""}`,
    `- Carte graphique : ${gfx.carte ?? "?"}, pilote ${gfx.pilote ?? "?"} ; erreurs graphiques signalées : ${(gfx.erreurs ?? []).length}`,
    `- Fin de la session précédente : ${inc ? `${inc.label} (${inc.confidence})` : "non analysée"}`,
    ...(inc?.clues ?? []).map((c) => `  - ${c}`),
    `- Incidents enregistrés : ${d.incidents.length}`,
    `- Sauvegardes NoxSession : ${d.noxsession.count}, ${Math.round(d.noxsession.bytes / 1024)} Ko ; dernière : ${d.noxsession.latest ? `${d.noxsession.latest.kindLabel}, ${new Date(d.noxsession.latest.createdAt).toLocaleString()}` : "aucune"}`,
    "",
    ...[["Derniers relevés NoxWatch de la session précédente (avant sa fin)", d.noxwatch.relevesSessionPrecedente], ["Derniers relevés NoxWatch de cette session", d.noxwatch.releves]].flatMap(([title, rows]) => [
      `## ${title}`,
      ...(rows.length ? [
        "| Heure | Mémoire navigateur (Mo) | Mémoire disponible (Mo) | CPU (% d'un cœur) | Processus | Fenêtres | Onglets |",
        "|---|---|---|---|---|---|---|",
        ...rows.map((r) => `| ${r.t} | ${r.memMB} | ${r.memAvailMB ?? "?"} | ${r.cpuPct ?? "?"} | ${r.processes} | ${r.windows} | ${r.tabs} |`),
      ] : ["Aucun relevé (premier relevé 60 s après le démarrage)."]),
      "",
    ]),
    "",
    "## Événements récents",
    "| Heure | Type | Message |",
    "|---|---|---|",
    ...d.noxwatch.evenements.slice(0, 60).map((e) => `| ${e.t} | ${e.type} | ${String(e.msg).replace(/\|/g, "/")} |`),
    "",
    "## Données complètes (JSON)",
    "```json",
    JSON.stringify(d, null, 1),
    "```",
    "",
  ].join("\n");
  return { text: md, filename: `noxbrowser-diagnostic-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.md` };
}

/* ---------------- état et réglages ---------------- */

export async function status() {
  const gens = list();
  return {
    enabled: pref.enabled(),
    running: started,
    dir,
    count: gens.length,
    bytes: gens.reduce((s, g) => s + g.bytes, 0),
    latest: gens[0] ?? null,
    consecutiveIncidents: state?.consecutive ?? 0,
    lastIncident: lastIncident ?? state?.lastIncident ?? null,
    perf: perf.slice(0, 20),
    settings: getSettings(),
  };
}

export function getSettings() {
  const out = {};
  for (const [k, d] of Object.entries(SETTINGS)) out[k] = d.type === "bool" ? Services.prefs.getBoolPref(P + k, d.def) : Services.prefs.getIntPref(P + k, d.def);
  return out;
}
export async function setSettings(values) {
  for (const [k, v] of Object.entries(values)) {
    const d = SETTINGS[k];
    if (!d) continue;
    if (d.type === "bool") Services.prefs.setBoolPref(P + k, !!v);
    else Services.prefs.setIntPref(P + k, Math.min(d.max, Math.max(d.min, Math.round(Number(v) || d.def))));
  }
  await serial(async () => { await applyRetention(); await writeIndex(); await writeState(); });
  reschedule();
  return getSettings();
}

/* ---------------- cycle de vie ---------------- */

function reschedule() {
  if (timer) clearTimeout(timer);
  timer = started ? setTimeout(tick, TICK_MS) : null;
}

async function tick() {
  timer = null;
  try {
    if (readPanels()) await serial(writeState);
    const last = index.generations[0]?.createdAt ?? state.startedAt;
    if (Date.now() - Math.max(last, state.lastAutoCheck ?? 0) >= pref.intervalMs()) {
      state.lastAutoCheck = Date.now();
      await capture("auto");
    }
  } catch (e) {
    console.error("[NoxSession] relevé", e);
  }
  reschedule();
}

async function analyse(prev, nwPrev) {
  const lastAlive = Math.max(prev?.lastAlive ?? 0, Date.parse(nwPrev?.last?.t ?? "") || 0) || null;
  let crashReportId = null;
  try { crashReportId = Services.appinfo.lastRunCrashID || null; } catch { /* rapporteur absent */ }
  let firefoxCrashed = null;
  try { firefoxCrashed = lazy.SessionStartup.previousSessionCrashed; } catch { /* inconnu */ }
  const since = (prev?.startedAt ?? lastAlive ?? Date.now() - 86400000) - 60000;
  const ev = await NoxSystem.windowsEvents(since);
  return NoxSystem.classify({
    clean: false,
    firefoxCrashed,
    crashReportId,
    shutdownRequested: !!(prev?.shutdownRequested || nwPrev?.session?.shutdownRequested),
    lastAlive,
    pid: prev?.pid ?? nwPrev?.session?.pid ?? null,
    bootTime: NoxSystem.bootTime(),
    events: ev.events,
    eventErrors: ev.errors,
    exeName: (Services.dirsvc.get("XREExeF", Ci.nsIFile).leafName || "floorp.exe").toLowerCase(),
  });
}

function notifyIncident(win, inc, consecutive) {
  try {
    const box = win.gNotificationBox;
    if (!box) return;
    const conf = inc.confidence === "probable" ? " (cause probable)" : "";
    const tail = consecutive >= 2 && pref.safeRestore()
      ? " Plusieurs incidents de suite : choisissez les onglets à rouvrir."
      : " Seul l'onglet affiché a été rechargé.";
    box.appendNotification("noxsession-incident", {
      label: `NoxSession : la session précédente s'est interrompue — ${inc.label}${conf}.${tail}`,
      priority: box.PRIORITY_WARNING_MEDIUM,
    }, [{
      label: "Ouvrir la récupération",
      accessKey: "R",
      callback: () => { win.openTrustedLinkIn("chrome://noxbrowser/content/noxsession/index.html", "tab"); return false; },
    }]);
  } catch (e) {
    console.error("[NoxSession] notification", e);
  }
}

/** Remet les valeurs par défaut modifiées par noxbrowser.cfg pour la reprise prudente. */
function resetSafeRestoreDefaults() {
  const def = Services.prefs.getDefaultBranch("");
  if (!def.getBoolPref(P + "runtime.safeRestoreApplied", false)) return;
  def.setIntPref("browser.startup.page", 3);
  def.setIntPref("browser.sessionstore.max_resumed_crashes", 1);
  def.setBoolPref("browser.sessionstore.restore_pinned_tabs_on_demand", false);
  def.setBoolPref(P + "runtime.safeRestoreApplied", false);
}

const observer = {
  observe(subject, topic, data) {
    if (topic === "quit-application-granted") {
      state.shutdownRequested = true;
      readPanels();
      serial(writeState);
    } else if (topic === "browser-delayed-startup-finished") {
      watchPanels(subject);
    } else if (topic === "nsPref:changed" && data === P + "enabled") {
      if (pref.enabled()) start();
      else stop();
    }
  },
};

let prefObserved = false;
let prepared = null;
let firefoxDecision = null; // décision de restauration prise par Firefox à ce démarrage

/**
 * À appeler le plus tôt possible (final-ui-startup) : copie l'état de la session précédente
 * dès que Firefox l'a lu. Firefox le libère à la fin de la restauration
 * (sessionstore-windows-restored), avant que start() n'ait forcément fini de s'initialiser.
 */
export function prepare() {
  prepared ??= lazy.SessionStartup.onceInitialized.then(() => {
    const SS = lazy.SessionStartup;
    const types = { [SS.NO_SESSION]: "aucune", [SS.RECOVER_SESSION]: "page de restauration sélective", [SS.RESUME_SESSION]: "restauration automatique", [SS.DEFER_SESSION]: "session non restaurée (gardée pour plus tard)" };
    firefoxDecision = { restauration: types[SS.sessionType] ?? String(SS.sessionType), sessionInterrompue: SS.previousSessionCrashed, pageDeDemarrage: Services.prefs.getIntPref("browser.startup.page", 0) };
    const s = SS.state;
    // NB-05b : en confidentialité stricte, les formulaires présents dans le fichier lu (profil migré,
    // réglage changé à la main) sont retirés de l'état AVANT que Firefox ne restaure les fenêtres :
    // sinon les onglets non chargés les garderaient en mémoire et les réécriraient.
    if (s && strictForms()) {
      try { strippedBeforeRestore = stripForms(s); } catch (e) { console.error("[NoxSession] formulaires", e); }
    }
    return s?.windows?.length ? JSON.parse(JSON.stringify(s)) : null;
  }).catch((e) => { console.error("[NoxSession] état précédent", e); return null; });
  return prepared;
}

export async function start() {
  if (!prefObserved) { Services.prefs.addObserver(P + "enabled", observer); prefObserved = true; }
  if (started || !pref.enabled()) return;
  started = true;
  dir = PathUtils.join(PathUtils.profileDir, "noxsession");
  genDir = PathUtils.join(dir, "generations");
  statePath = PathUtils.join(dir, "state.json");
  indexPath = PathUtils.join(dir, "index.json");
  incidentsPath = PathUtils.join(dir, "incidents.jsonl");
  let prevSession = null;
  try {
    prevSession = await Promise.race([prepare(), new Promise((r) => setTimeout(() => r(null), 15000))]);
  } catch (e) {
    console.error("[NoxSession] état précédent", e);
  }
  await IOUtils.makeDirectory(genDir, { createAncestors: true, ignoreExisting: true });

  // Fichiers temporaires orphelins : écriture interrompue (arrêt pendant une sauvegarde)
  for (const p of await IOUtils.getChildren(genDir).catch(() => [])) {
    if (p.endsWith(".tmp")) {
      await IOUtils.remove(p).catch(() => {});
      NoxWatch.log("noxsession-interrompue", "Une sauvegarde NoxSession interrompue a été écartée ; les sauvegardes précédentes sont intactes.", { fichier: PathUtils.filename(p) });
    }
  }
  prevState = await IOUtils.readJSON(statePath).catch(() => null);
  const nwPrev = NoxWatch.previous?.() ?? null;
  await loadIndex();
  // La plus récente doit être lisible : sinon, mise à l'écart et repli sur la précédente
  await latestValid();

  const incidentRun = prevState ? prevState.running === true : nwPrev?.session?.clean === false;
  const consecutive = incidentRun ? (prevState?.consecutive ?? 0) + 1 : 0;
  for (const p of prevState?.panels ?? []) if (p?.id) knownPanels.set(p.id, p);
  state = {
    format: FORMAT,
    running: true,
    startedAt: Date.now(),
    pid: Services.appinfo.processID,
    consecutive,
    shutdownRequested: false,
    lastGeneration: prevState?.lastGeneration ?? null,
    lastIncident: prevState?.lastIncident ?? null,
    panels: [],
  };
  await serial(writeState);

  Services.obs.addObserver(observer, "quit-application-granted");
  Services.obs.addObserver(observer, "browser-delayed-startup-finished");
  for (const w of browserWindows()) watchPanels(w);
  shutdownBlocker = () => serial(async () => {
    readPanels();
    state.running = false;
    state.consecutive = 0;
    await writeState();
  });
  AsyncShutdown.profileBeforeChange.addBlocker("NoxSession : fin de session", shutdownBlocker);

  lazy.SessionStore.promiseAllWindowsRestored.then(async () => {
    resetSafeRestoreDefaults();
    if (!started) return;
    try {
      if (prevSession) {
        await capture(incidentRun ? "incident" : "fin-de-session", {
          state: prevSession,
          panels: (prevState?.panels ?? []).filter((p) => p?.id),
          label: incidentRun ? "dernier état enregistré par Firefox avant l'interruption" : "",
        });
      }
    } catch (e) {
      console.error("[NoxSession] état précédent", e);
    }
    if (incidentRun) {
      try {
        lastIncident = { at: iso(), consecutive, ...(await analyse(prevState, nwPrev)), firefox: firefoxDecision };
      } catch (e) {
        lastIncident = { at: iso(), consecutive, kind: "inconnue", label: NoxSystem.KINDS.inconnue, confidence: "inconnue", clues: [String(e)] };
      }
      state.lastIncident = lastIncident;
      await serial(writeState);
      await appendIncident(lastIncident);
      NoxWatch.log("cause-probable", `Fin de la session précédente : ${lastIncident.label} (${lastIncident.confidence}).`, { type: lastIncident.kind, confiance: lastIncident.confidence, incidentsSuccessifs: consecutive });
      const win = Services.wm.getMostRecentWindow("navigator:browser");
      if (win) notifyIncident(win, lastIncident, consecutive);
    }
    reschedule();
    // NB-05b : confidentialité stricte réappliquée à chaque démarrage, une fois la session restaurée
    // (fichiers natifs de Firefox, onglets restaurés ou fermés, sauvegardes). Rien n'est journalisé
    // si rien n'avait à être retiré.
    if (strictForms()) {
      try {
        const r = await enforceStrictForms();
        lastStrictCheck = { at: iso(), avantRestauration: strippedBeforeRestore, ...summarizeStrict(r) };
        lastStrictCheck.retires += strippedBeforeRestore;
        if (lastStrictCheck.retires > 0) {
          NoxWatch.log("noxsession-formulaires", "Données de formulaires retirées au démarrage (confidentialité stricte).", { elements: lastStrictCheck.retires });
        }
      } catch (e) {
        lastStrictCheck = { at: iso(), erreur: String(e.message || e) };
        NoxWatch.log("noxsession-formulaires", "Échec de la vérification de confidentialité stricte au démarrage.", { erreur: String(e.message || e) });
      }
    }
  });
}

let lastStrictCheck = null;
let strippedBeforeRestore = 0;
function summarizeStrict(r) {
  const nf = Object.values(r.firefox).filter((n) => typeof n === "number").reduce((a, b) => a + b, 0);
  return {
    privacyLevel: r.privacyLevel,
    retires: nf + r.noxsession + (r.ongletsFermesOublies || 0) + (r.fenetresFermeesOubliees || 0),
    memoireRestante: r.memoireRestante ?? null,
    illisibles: Object.values(r.firefox).filter((n) => typeof n !== "number").length,
  };
}
/** Dernière vérification de confidentialité stricte (démarrage), pour NoxControl et les tests. */
export function strictStatus() {
  return {
    active: strictForms(),
    privacyLevel: Services.prefs.getIntPref("browser.sessionstore.privacy_level", -1),
    derniereVerification: lastStrictCheck,
  };
}

export function stop() {
  if (!started) return;
  if (timer) clearTimeout(timer);
  timer = null;
  Services.obs.removeObserver(observer, "quit-application-granted");
  Services.obs.removeObserver(observer, "browser-delayed-startup-finished");
  if (shutdownBlocker) AsyncShutdown.profileBeforeChange.removeBlocker(shutdownBlocker);
  shutdownBlocker = null;
  serial(async () => {
    state.running = false;
    state.consecutive = 0;
    await writeState();
    started = false;
  });
}
