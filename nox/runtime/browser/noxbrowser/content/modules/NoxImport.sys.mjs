// SPDX-License-Identifier: MPL-2.0
/**
 * NoxImport (NB-06f) : application UNIQUE, au démarrage, de la personnalisation préparée navigateur fermé par
 * scripts/personnaliser-noxbrowser.ps1 (lancé par l'utilisateur dans sa session Windows, jamais depuis Claude).
 *
 * Le script copie d'abord les favoris, l'historique et les mots de passe avec NoxMigration (sauvegarde intégrale
 * préalable), puis dépose dans <profil>/noxbrowser-import/ ce qui doit être FUSIONNÉ et non remplacé :
 *   - configuration.json : nom du profil, panneaux de la barre latérale, profil de performances, préférences ;
 *   - cookies.sqlite : copie des cookies de la source, ajoutés seulement s'ils n'existent pas déjà ;
 *   - <id>.xpi : uBlock Origin (paquet signé), installé s'il est absent, avec son identifiant interne d'origine
 *     (ses réglages, copiés par le script dans storage/default, sont ainsi retrouvés).
 *
 * Ici, navigateur démarré, tout passe par les services de Firefox (cookies, modules complémentaires, profils), sans
 * rien écraser : connexions actuelles, clé Google Safe Browsing, NoxGuard, NoxUpdate et réglages NoxBrowser restent.
 * Aucune valeur de cookie ni aucun identifiant n'est affiché ou journalisé : seulement des nombres.
 * Le dossier est renommé une fois appliqué (configuration-appliquee-<date>.json + rapport.json), les copies
 * sensibles (cookies) sont supprimées.
 */
const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const NoxWatch = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxWatch.sys.mjs");

const DIRNAME = "noxbrowser-import";
const UBLOCK = "uBlock0@raymondhill.net";
const AMO_UBLOCK = "https://addons.mozilla.org/firefox/downloads/latest/ublock-origin/latest.xpi";
// Panneaux web de la barre latérale (reconnus par leur adresse, pour ne jamais créer de doublon)
export const PANNEAUX = [
  { id: "nox-panel-chatgpt", url: "https://chatgpt.com/", nom: "ChatGPT" },
  { id: "nox-panel-claude", url: "https://claude.ai/new", nom: "Claude" },
  { id: "nox-panel-gemini", url: "https://gemini.google.com/app", nom: "Gemini" },
  { id: "nox-panel-lechat", url: "https://chat.mistral.ai/chat", nom: "Mistral (Le Chat)" },
  { id: "nox-panel-perplexity", url: "https://www.perplexity.ai/", nom: "Perplexity" },
  { id: "nox-panel-messenger", url: "https://www.messenger.com/", nom: "Messenger" },
];
// Préférences de navigation acceptées depuis la source (liste fermée : rien de sensible, rien de propre à Floorp)
const PREFS_ACCEPTEES = {
  "browser.contentblocking.category": ["standard", "strict"],
  "browser.translations.mostRecentTargetLanguages": /^[a-z]{2}(-[A-Z]{2})?(,[a-z]{2}(-[A-Z]{2})?)*$/,
  "intl.accept_languages": /^[a-zA-Z, -]{2,60}$/,
  "browser.download.useDownloadDir": [true, false],
  "browser.tabs.warnOnClose": [true, false],
};
let started = false;
let lastReport = null;

const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
export const dir = () => PathUtils.join(PathUtils.profileDir, DIRNAME);
export const report = () => lastReport;

/* ---------------- étapes ---------------- */

async function renameProfile(name) {
  if (!name) return "nom de profil non demandé";
  try {
    const { SelectableProfileService: S } = ChromeUtils.importESModule("resource:///modules/profiles/SelectableProfileService.sys.mjs");
    if (S?.isEnabled && S.initialized && S.currentProfile) {
      if (S.currentProfile.name === name) return `profil déjà nommé « ${name} »`;
      await S.currentProfile.setNameAsync(name);
      return `profil renommé « ${name} » (gestionnaire de profils)`;
    }
  } catch { /* gestionnaire de profils de Firefox inactif : profil classique */ }
  const ps = Cc["@mozilla.org/toolkit/profile-service;1"].getService(Ci.nsIToolkitProfileService);
  const cur = ps.currentProfile;
  if (!cur) return "profil ouvert par son dossier (non inscrit) : nom inchangé";
  if (cur.name === name) return `profil déjà nommé « ${name} »`;
  for (const p of ps.profiles) if (p !== cur && p.name === name) return `un autre profil s'appelle déjà « ${name} » : nom inchangé`;
  cur.name = name;
  if (ps.asyncFlush) await ps.asyncFlush(); else ps.flush();
  return `profil renommé « ${name} »`;
}

export function sidebar(wanted = PANNEAUX) {
  let data = [];
  try { data = JSON.parse(Services.prefs.getStringPref("floorp.panelSidebar.data", "{}")).data || []; } catch {}
  const present = new Set(data.filter((p) => p.type === "web").map((p) => host(p.url)));
  const added = [];
  for (const w of wanted) {
    if (present.has(host(w.url))) continue;
    // après le dernier panneau web, avant les panneaux intégrés (favoris, historique…)
    let at = -1;
    data.forEach((p, i) => { if (p.type === "web") at = i; });
    data.splice(at + 1, 0, { id: data.some((p) => p.id === w.id) ? w.id + "-" + Date.now() : w.id, url: w.url, width: 0, type: "web" });
    present.add(host(w.url));
    added.push(w.nom);
  }
  if (added.length) Services.prefs.setStringPref("floorp.panelSidebar.data", JSON.stringify({ data }));
  let cfg = {};
  try { cfg = JSON.parse(Services.prefs.getStringPref("floorp.panelSidebar.config", "{}")); } catch {}
  const before = JSON.stringify(cfg);
  // position_start : true = DROITE dans Floorp (voir NB-00) ; panneaux jamais déchargés automatiquement
  Object.assign(cfg, { position_start: false, autoUnload: false, displayed: true });
  if (JSON.stringify(cfg) !== before) Services.prefs.setStringPref("floorp.panelSidebar.config", JSON.stringify(cfg));
  return { ajoutes: added, total: data.filter((p) => p.type === "web").length };
}

function performance(profile) {
  if (!profile) return "inchangé";
  Services.prefs.setStringPref("noxbrowser.resources.profile", profile);
  if (profile === "balanced") {
    // Comme applyProfileToSidebar (nox-tabs) : panneaux masqués mis en veille, jamais déchargés automatiquement
    // (la conversation reste dans la page)
    Services.prefs.setStringPref("noxbrowser.sidebar.defaultPolicy", "manual");
    Services.prefs.setBoolPref("noxbrowser.sidebar.suspendHidden", true);
  }
  Services.prefs.setBoolPref("noxbrowser.session.resumePanels", true);
  return profile === "balanced" ? "Équilibré" : profile;
}

function restoreTabs() {
  // Valeur par défaut de NoxBrowser : 3 (reprise de la session). On retire seulement un réglage contraire, pour que la
  // reprise prudente de NoxSession après plusieurs incidents (valeur par défaut abaissée) reste possible.
  if (Services.prefs.prefHasUserValue("browser.startup.page") && Services.prefs.getIntPref("browser.startup.page", 3) !== 3) {
    Services.prefs.clearUserPref("browser.startup.page");
  }
  if (Services.prefs.getIntPref("browser.startup.page", 3) !== 3) Services.prefs.setIntPref("browser.startup.page", 3);
  return "onglets restaurés au démarrage";
}

async function theme() {
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  Services.prefs.setBoolPref("noxbrowser.theme.enabled", true);
  const t = await AddonManager.getAddonByID("firefox-compact-dark@mozilla.org");
  if (t && !t.isActive) await t.enable();
  return "thème NoxLab sombre";
}

function preferences(prefs = {}) {
  const done = [];
  for (const [k, v] of Object.entries(prefs)) {
    const rule = PREFS_ACCEPTEES[k];
    if (!rule || !(Array.isArray(rule) ? rule.includes(v) : typeof v === "string" && rule.test(v))) continue;
    if (Services.prefs.prefHasUserValue(k)) continue; // réglage déjà choisi dans NoxBrowser : conservé
    if (typeof v === "boolean") Services.prefs.setBoolPref(k, v);
    else Services.prefs.setStringPref(k, v);
    done.push(k);
  }
  return done;
}

/** Ajoute les cookies de la source absents de NoxBrowser. Retourne des nombres seulement. */
export async function mergeCookies(path) {
  const r = { lus: 0, ajoutes: 0, existants: 0, expires: 0, ignores: 0, refuses: 0 };
  if (!(await IOUtils.exists(path))) return null;
  const { Sqlite } = ChromeUtils.importESModule("resource://gre/modules/Sqlite.sys.mjs");
  const conn = await Sqlite.openConnection({ path, readOnly: true });
  try {
    const rows = await conn.execute("SELECT * FROM moz_cookies");
    const now = Date.now();
    for (const row of rows) {
      r.lus++;
      const g = (c, d = null) => { try { return row.getResultByName(c); } catch { return d; } };
      // Conteneurs et données internes d'extensions : pas d'équivalent garanti dans ce profil
      if (g("originAttributes", "")) { r.ignores++; continue; }
      let exp = Number(g("expiry", 0));
      if (exp > 0 && exp < 1e11) exp *= 1000; // anciennes bases : secondes
      if (!(exp > now)) { r.expires++; continue; }
      const h = String(g("host", "")), p = String(g("path", "/")), n = String(g("name", ""));
      if (!h) { r.ignores++; continue; }
      if (Services.cookies.cookieExists(h, p, n, {})) { r.existants++; continue; }
      try {
        const v = Services.cookies.add(h, p, n, String(g("value", "")), !!g("isSecure", 0), !!g("isHttpOnly", 0), false, exp, {},
          Number(g("sameSite", 0)), Number(g("schemeMap", 0)), !!g("isPartitionedAttributeSet", 0));
        if (v && typeof v.result === "number" && v.result !== 0) r.refuses++; else r.ajoutes++;
      } catch { r.refuses++; }
    }
  } finally { await conn.close(); }
  return r;
}

async function ublock(cfg, folder) {
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const have = await AddonManager.getAddonByID(UBLOCK);
  if (have) { if (!have.isActive) await have.enable(); return "uBlock Origin déjà installé (conservé)"; }
  const xpi = PathUtils.join(folder, `${UBLOCK}.xpi`);
  if (!(await IOUtils.exists(xpi))) {
    // NB-06f : paquet officiel de addons.mozilla.org (signature de Mozilla vérifiée par Firefox)
    const inst = await AddonManager.getInstallForURL(AMO_UBLOCK, { telemetryInfo: { source: "noximport" } });
    const a = await inst.install();
    return `uBlock Origin ${a?.version ?? ""} installé depuis addons.mozilla.org`;
  }
  // Identifiant interne d'origine : retrouve les réglages copiés par le script (storage/default/moz-extension+++<id>)
  if (/^[0-9a-f-]{36}$/.test(cfg?.uuid || "")) {
    let m = {};
    try { m = JSON.parse(Services.prefs.getStringPref("extensions.webextensions.uuids", "{}")); } catch {}
    if (!m[UBLOCK] && !Object.values(m).includes(cfg.uuid)) { m[UBLOCK] = cfg.uuid; Services.prefs.setStringPref("extensions.webextensions.uuids", JSON.stringify(m)); }
  }
  const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  f.initWithPath(xpi);
  const install = await AddonManager.getInstallForFile(f, null, { source: "file-url" });
  if (!install || install.error) throw new Error("paquet uBlock Origin refusé (" + (install?.error ?? "illisible") + ")");
  const addon = await install.install(); // signature de Mozilla vérifiée par Firefox
  await IOUtils.remove(xpi).catch(() => {});
  return `uBlock Origin ${addon?.version ?? ""} installé` + (cfg?.reglages ? ", réglages d'origine repris" : "");
}


/* ---------------- Opera GX (navigateur Chromium), lu en direct dans la session de l'utilisateur ----------------
 * NB-06f : données les plus récentes. L'assistant d'importation de Firefox ne voit pas le dossier « Default »
 * d'Opera GX ; les mots de passe et les cookies d'Opera ne peuvent être déchiffrés que dans la session Windows de
 * l'utilisateur (clé protégée par DPAPI). Tout est fusionné sans doublon, la version la plus récente l'emporte ;
 * aucune valeur n'est affichée ni journalisée. */
const CHROME_EPOCH_US = 11644473600000000n;
const chromeToMs = (t) => { try { const v = BigInt(t ?? 0); return v > 0n ? Number((v - CHROME_EPOCH_US) / 1000n) : 0; } catch { return 0; } };

async function chromiumKey(root) {
  const { OSCrypto } = ChromeUtils.importESModule("resource://gre/modules/OSCrypto_win.sys.mjs");
  const ls = JSON.parse(await IOUtils.readUTF8(PathUtils.join(root, "Local State")));
  const withHeader = atob(ls.os_crypt.encrypted_key);
  if (!withHeader.startsWith("DPAPI")) throw new Error("clé d'Opera dans un format inconnu");
  const os = new OSCrypto();
  try {
    const raw = os.decryptData(withHeader.slice(5), null, "bytes");
    return await crypto.subtle.importKey("raw", new Uint8Array(raw), "AES-GCM", false, ["decrypt"]);
  } finally { os.finalize(); }
}
/** Déchiffre une valeur « v10 » (AES-256-GCM). prefix : octets à retirer (empreinte de l'hôte des cookies récents). */
async function chromiumDecrypt(key, blob, prefix = 0) {
  const b = new Uint8Array(blob);
  if (b.length < 3 + 12 + 16 || String.fromCharCode(b[0], b[1], b[2]) !== "v10") throw new Error("format non pris en charge");
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(3, 15) }, key, b.slice(15)));
  return new TextDecoder().decode(plain.slice(prefix));
}
async function rows(path, sql) {
  const { MigrationUtils } = ChromeUtils.importESModule("moz-src:///browser/components/migration/MigrationUtils.sys.mjs");
  return MigrationUtils.getRowsFromDBWithoutLocks(path, "Opera", sql); // copie si Opera est ouvert
}

/** Favoris : ajoute ceux dont l'adresse n'est dans aucun favori, dans le dossier de même nom (créé au besoin). */
export async function operaBookmarks(profile) {
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const j = await IOUtils.readJSON(PathUtils.join(profile, "Bookmarks"));
  const db = await PlacesUtils.promiseDBConnection();
  const known = new Set((await db.execute("SELECT p.url FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.type = 1")).map((r) => r.getResultByIndex(0)));
  const r = { source: 0, ajoutes: 0, existants: 0, dossiersCrees: 0 };
  const folderCache = new Map();
  async function folder(parentGuid, title) {
    const k = parentGuid + "\u0000" + title;
    if (folderCache.has(k)) return folderCache.get(k);
    const rowsF = await db.execute("SELECT guid FROM moz_bookmarks WHERE parent = (SELECT id FROM moz_bookmarks WHERE guid = :g) AND type = 2 AND title = :t LIMIT 1", { g: parentGuid, t: title });
    let guid = rowsF[0]?.getResultByName("guid");
    if (!guid) { guid = (await PlacesUtils.bookmarks.insert({ parentGuid, type: PlacesUtils.bookmarks.TYPE_FOLDER, title })).guid; r.dossiersCrees++; }
    folderCache.set(k, guid);
    return guid;
  }
  async function walk(children, parentGuid, lazyParent) {
    for (const n of children || []) {
      if (n.type === "folder") {
        let g = null;
        await walk(n.children, null, async () => (g ??= await folder(parentGuid ?? (await lazyParent()), n.name || "Sans titre")));
      } else if (n.type === "url" && /^(https?|ftp):/i.test(n.url || "")) {
        r.source++;
        let url; try { url = new URL(n.url).href; } catch { continue; }
        if (known.has(url) || known.has(n.url)) { r.existants++; continue; }
        await PlacesUtils.bookmarks.insert({ parentGuid: parentGuid ?? (await lazyParent()), url, title: n.name || url,
          dateAdded: new Date(chromeToMs(n.date_added) || Date.now()) });
        known.add(url);
        r.ajoutes++;
      }
    }
  }
  const B = PlacesUtils.bookmarks;
  await walk(j.roots?.bookmark_bar?.children, B.toolbarGuid);
  await walk(j.roots?.other?.children, B.unfiledGuid);
  await walk(j.roots?.synced?.children, B.unfiledGuid);
  return r;
}

/** Historique : pages et visites depuis une date, sans visite en double (même page, même seconde). */
export async function operaHistory(profile, sinceIso) {
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const since = Date.parse(sinceIso || 0) || 0;
  const sinceChrome = (BigInt(since) * 1000n + CHROME_EPOCH_US).toString();
  const rs = await rows(PathUtils.join(profile, "History"),
    `SELECT u.url, u.title, v.visit_time, v.transition FROM visits v JOIN urls u ON u.id = v.url WHERE v.visit_time > ${sinceChrome} AND (v.transition & 255) NOT IN (3, 4) ORDER BY v.visit_time`);
  const T = PlacesUtils.history.TRANSITIONS;
  const pages = new Map();
  for (const x of rs) {
    const url = String(x.getResultByName("url"));
    if (!/^https?:/i.test(url)) continue;
    const date = chromeToMs(String(x.getResultByName("visit_time")));
    const core = Number(x.getResultByName("transition")) & 255;
    const p = pages.get(url) ?? { url, title: String(x.getResultByName("title") || "") || undefined, visits: [] };
    p.visits.push({ date: new Date(date), transition: core === 1 || core === 5 ? T.TYPED : core === 2 ? T.BOOKMARK : core === 8 ? T.RELOAD : T.LINK });
    pages.set(url, p);
  }
  const r = { pages: 0, visites: 0, dejaPresentes: 0 };
  const batch = [];
  for (const p of pages.values()) {
    const old = await PlacesUtils.history.fetch(p.url, { includeVisits: true }).catch(() => null);
    const seen = new Set((old?.visits ?? []).map((v) => Math.floor(v.date.getTime() / 1000)));
    const vis = p.visits.filter((v) => !seen.has(Math.floor(v.date.getTime() / 1000)));
    r.dejaPresentes += p.visits.length - vis.length;
    if (!vis.length) continue;
    batch.push({ ...p, visits: vis });
    r.pages++; r.visites += vis.length;
  }
  for (let i = 0; i < batch.length; i += 500) await PlacesUtils.history.insertMany(batch.slice(i, i + 500)).catch((e) => console.error("[NoxImport] historique", e));
  return r;
}

/** Identifiants : déchiffrés en mémoire et confiés au gestionnaire de mots de passe (doublons fusionnés par Firefox). */
export async function operaLogins(root, profile) {
  const { LoginHelper } = ChromeUtils.importESModule("resource://gre/modules/LoginHelper.sys.mjs");
  const key = await chromiumKey(root);
  const rs = await rows(PathUtils.join(profile, "Login Data"),
    "SELECT origin_url, action_url, username_element, username_value, password_element, password_value, signon_realm, scheme, date_created, date_password_modified, times_used FROM logins WHERE blacklisted_by_user = 0");
  const r = { source: rs.length, illisibles: 0, ignores: 0, ajoutes: 0, misAJour: 0, identiques: 0 };
  const logins = [];
  for (const x of rs) {
    try {
      const origin = new URL(String(x.getResultByName("origin_url")));
      if (!["http:", "https:", "ftp:"].includes(origin.protocol)) { r.ignores++; continue; } // applications Android
      let password;
      try { password = await chromiumDecrypt(key, x.getResultByName("password_value")); } catch { r.illisibles++; continue; }
      if (!password) { r.ignores++; continue; }
      const scheme = Number(x.getResultByName("scheme"));
      const action = String(x.getResultByName("action_url") || "");
      const created = chromeToMs(String(x.getResultByName("date_created"))) || Date.now();
      const changed = chromeToMs(String(x.getResultByName("date_password_modified"))) || created;
      logins.push({
        username: String(x.getResultByName("username_value") || ""), password, origin: origin.origin,
        formActionOrigin: scheme === 0 ? (action && /^https?:/i.test(action) ? new URL(action).origin : "") : null,
        httpRealm: scheme === 0 ? null : String(x.getResultByName("signon_realm") || "").substring(origin.origin.length + 1),
        usernameElement: String(x.getResultByName("username_element") || ""), passwordElement: String(x.getResultByName("password_element") || ""),
        timeCreated: created, timePasswordChanged: changed, timesUsed: Number(x.getResultByName("times_used")) || 0,
      });
    } catch { r.ignores++; }
  }
  // Bilan ligne par ligne du gestionnaire de Firefox : ajouté, mis à jour (mot de passe d'Opera plus récent), inchangé
  const summary = logins.length ? await LoginHelper.maybeImportLogins(logins) : [];
  for (const row of summary) {
    if (row.result === "added") r.ajoutes++;
    else if (row.result === "modified") r.misAJour++;
    else if (row.result === "no_change") r.identiques++;
    else r.ignores++;
  }
  logins.length = 0; // rien ne reste en mémoire plus que nécessaire
  return r;
}

/** Cookies et sessions : ajoutés, ou remplacés si celui d'Opera est plus récent. Les cookies partitionnés sont ignorés. */
export async function operaCookies(root, profile) {
  const key = await chromiumKey(root);
  let path = PathUtils.join(profile, "Network", "Cookies");
  if (!(await IOUtils.exists(path))) path = PathUtils.join(profile, "Cookies");
  const meta = await rows(path, "SELECT value FROM meta WHERE key = 'version'");
  const prefix = Number(meta[0]?.getResultByName("value")) >= 24 ? 32 : 0; // empreinte SHA-256 de l'hôte devant la valeur
  const rs = await rows(path, "SELECT host_key, top_frame_site_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, has_expires, is_persistent, samesite, source_scheme, creation_utc FROM cookies");
  const r = { source: rs.length, ajoutes: 0, remplaces: 0, plusRecentsGardes: 0, expires: 0, partitionnes: 0, illisibles: 0, refuses: 0 };
  const now = Date.now();
  const echecs = new Set();
  const C = Ci.nsICookie;
  const unset = C.SAMESITE_UNSET ?? C.SAMESITE_NONE;
  for (const x of rs) {
    const host = String(x.getResultByName("host_key") || "");
    if (!host) continue;
    if (String(x.getResultByName("top_frame_site_key") || "")) { r.partitionnes++; continue; }
    const persistent = Number(x.getResultByName("is_persistent") ?? x.getResultByName("has_expires")) === 1;
    const exp = persistent ? chromeToMs(String(x.getResultByName("expires_utc"))) : now + 86400000 * 365;
    if (persistent && !(exp > now)) { r.expires++; continue; }
    let value = String(x.getResultByName("value") || "");
    const enc = x.getResultByName("encrypted_value");
    if (enc && enc.length) { try { value = await chromiumDecrypt(key, enc, prefix); } catch { r.illisibles++; echecs.add(host.replace(/^\./, "")); continue; } }
    const name = String(x.getResultByName("name") || ""), path_ = String(x.getResultByName("path") || "/");
    const created = chromeToMs(String(x.getResultByName("creation_utc"))) * 1000; // µs, comme Firefox
    const ex = Services.cookies.getCookiesFromHost(host.replace(/^\./, ""), {}).find((c) => c.name === name && c.path === path_ && c.host === host);
    if (ex && ex.creationTime >= created) { r.plusRecentsGardes++; continue; }
    const ss = Number(x.getResultByName("samesite"));
    const sc = Number(x.getResultByName("source_scheme"));
    try {
      const v = Services.cookies.add(host, path_, name, value, !!x.getResultByName("is_secure"), !!x.getResultByName("is_httponly"), !persistent, exp, {},
        ss === 1 ? C.SAMESITE_LAX : ss === 2 ? C.SAMESITE_STRICT : ss === 0 ? C.SAMESITE_NONE : unset,
        sc === 2 ? C.SCHEME_HTTPS : sc === 1 ? C.SCHEME_HTTP : C.SCHEME_HTTP | C.SCHEME_HTTPS, false);
      if (v && typeof v.result === "number" && v.result !== 0) { r.refuses++; echecs.add(host.replace(/^\./, "")); }
      else if (ex) r.remplaces++; else r.ajoutes++;
    } catch { r.refuses++; echecs.add(host.replace(/^\./, "")); }
    value = "";
  }
  r.sitesNonRepris = [...echecs].sort();
  return r;
}

async function opera(cfg, folder) {
  if (!cfg?.profil || !(await IOUtils.exists(cfg.profil))) return "Opera GX absent : rien à reprendre";
  const root = cfg.racine || PathUtils.parent(cfg.profil);
  const out = {};
  const sub = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { erreur: String(e.message || e).slice(0, 160) }; } };
  await sub("favoris", () => operaBookmarks(cfg.profil));
  await sub("historique", () => operaHistory(cfg.profil, cfg.historiqueDepuis));
  await sub("identifiants", () => operaLogins(root, cfg.profil));
  await sub("cookies", () => operaCookies(root, cfg.profil));
  // Sites dont la session n'a pas pu être reprise : liste (noms de sites seulement) dans le profil, pas dans le journal
  const sites = out.cookies?.sitesNonRepris ?? [];
  if (out.cookies) { out.cookies.sitesNonRepris = sites.length; }
  await IOUtils.writeUTF8(PathUtils.join(folder, "connexions-a-refaire.txt"),
    sites.length ? "Sites dont la connexion d'Opera n'a pas pu être reprise (reconnectez-vous ; vos mots de passe sont proposés) :\r\n" + sites.join("\r\n") + "\r\n"
      : "Toutes les connexions d'Opera ont été reprises.\r\n");
  if (Object.values(out).some((v) => v?.erreur)) throw new Error(JSON.stringify(out).slice(0, 400));
  return out;
}

async function counts() {
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const db = await PlacesUtils.promiseDBConnection();
  const one = async (sql) => (await db.execute(sql))[0].getResultByIndex(0);
  const out = {
    favoris: await one("SELECT count(*) FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.type = 1 AND substr(p.url, 1, 6) <> 'place:'"),
    dossiers: await one("SELECT count(*) FROM moz_bookmarks WHERE type = 2 AND parent > 1 AND guid NOT IN ('menu________','toolbar_____','unfiled_____','mobile______','tags________')"),
    historique: await one("SELECT count(*) FROM moz_places WHERE last_visit_date IS NOT NULL"),
  };
  try { out.identifiants = Services.logins.countLogins("", "", ""); } catch { out.identifiants = null; }
  return out;
}

function defaultBrowser() {
  try {
    const D = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxDefault.sys.mjs");
    return D.isDefault() ? "NoxBrowser est le navigateur par défaut" : "NoxBrowser n'est pas encore le navigateur par défaut (proposition au démarrage, Paramètres de Windows)";
  } catch (e) { return "navigateur par défaut : état inconnu (" + String(e.message || e).slice(0, 80) + ")"; }
}

/* ---------------- application ---------------- */

export async function apply(folder = dir()) {
  const cfgPath = PathUtils.join(folder, "configuration.json");
  const cfg = await IOUtils.readJSON(cfgPath).catch(() => null);
  if (!cfg || cfg.format !== 1) return null;
  const rep = { date: new Date().toISOString(), source: cfg.source ?? null, etapes: [] };
  const step = async (id, fn) => {
    try { rep.etapes.push({ id, ok: true, resultat: await fn() }); }
    catch (e) { rep.etapes.push({ id, ok: false, resultat: String(e.message || e).slice(0, 200) }); }
  };
  await step("profil", () => renameProfile(cfg.nomProfil));
  await step("barre-laterale", () => sidebar(PANNEAUX.filter((p) => !cfg.panneaux || cfg.panneaux.includes(p.id))));
  await step("performances", () => performance(cfg.performances));
  await step("onglets", () => restoreTabs());
  await step("theme", () => theme());
  await step("preferences", () => preferences(cfg.preferences));
  await step("cookies", async () => {
    const p = PathUtils.join(folder, "cookies.sqlite");
    try { return await mergeCookies(p); }
    finally { for (const s of ["", "-wal", "-shm"]) await IOUtils.remove(p + s, { ignoreAbsent: true }).catch(() => {}); }
  });
  await step("opera", () => opera(cfg.opera, folder));
  await step("extensions", () => ublock(cfg.ublock, folder));
  await step("navigateur-par-defaut", () => defaultBrowser());
  await step("donnees", () => counts());
  rep.ok = rep.etapes.every((e) => e.ok);
  await IOUtils.writeJSON(PathUtils.join(folder, "rapport.json"), rep);
  await IOUtils.move(cfgPath, PathUtils.join(folder, `configuration-appliquee-${rep.date.slice(0, 10)}.json`));
  Services.prefs.savePrefFile(null);
  lastReport = rep;
  const d = rep.etapes.find((e) => e.id === "donnees")?.resultat ?? {};
  const c = rep.etapes.find((e) => e.id === "cookies")?.resultat;
  NoxWatch.log("noximport", `Personnalisation appliquée${rep.ok ? "" : " (avec des étapes en échec)"} : ${d.favoris ?? "?"} favoris, ${d.historique ?? "?"} pages d'historique, ` +
    `${d.identifiants ?? "?"} identifiants, ${c ? c.ajoutes + " cookies ajoutés" : "aucun cookie"}.`, { etapes: rep.etapes.map((e) => `${e.id}:${e.ok ? "ok" : "echec"}`) });
  return rep;
}

function notify(rep) {
  const win = Services.wm.getMostRecentWindow("navigator:browser");
  if (!win?.gNotificationBox) return;
  const d = rep.etapes.find((e) => e.id === "donnees")?.resultat ?? {};
  const c = rep.etapes.find((e) => e.id === "cookies")?.resultat;
  const ko = rep.etapes.filter((e) => !e.ok).map((e) => e.id);
  const o = rep.etapes.find((e) => e.id === "opera")?.resultat;
  const nr = typeof o === "object" ? o?.cookies?.sitesNonRepris ?? 0 : 0;
  const label = `Vos données sont dans NoxBrowser : ${d.favoris ?? "?"} favoris (${d.dossiers ?? "?"} dossiers), ${d.historique ?? "?"} pages d'historique, ` +
    `${d.identifiants ?? "?"} identifiants${c ? `, ${c.ajoutes} cookies ajoutés` : ""}` +
    (typeof o === "object" && o ? `, Opera : ${o.favoris?.ajoutes ?? 0} favoris, ${o.historique?.pages ?? 0} pages, ${(o.identifiants?.ajoutes ?? 0) + (o.identifiants?.misAJour ?? 0)} identifiants, ${(o.cookies?.ajoutes ?? 0) + (o.cookies?.remplaces ?? 0)} cookies repris` : "") + "." +
    (nr ? ` ${nr} site(s) demandent une nouvelle connexion.` : "") + (ko.length ? ` À revoir : ${ko.join(", ")} (rapport dans le profil, ${DIRNAME}).` : "");
  win.gNotificationBox.appendNotification("nox-import", { label, priority: win.gNotificationBox.PRIORITY_INFO_HIGH }, [
    { label: "Mots de passe…", callback: () => { win.openTrustedLinkIn("about:logins", "tab"); return true; } },
    ...(nr ? [{ label: "Sites à reconnecter…", callback: () => { win.openTrustedLinkIn(PathUtils.toFileURI(PathUtils.join(dir(), "connexions-a-refaire.txt")), "tab"); return true; } }] : []),
  ]).catch?.(() => {});
}

export function start() {
  if (started) return;
  started = true;
  // Après la restauration des fenêtres : services de profils, modules complémentaires et Places prêts
  const run = () => setTimeout(() => {
    apply().then((rep) => { if (rep) notify(rep); }).catch((e) => console.error("[NoxImport]", e));
  }, 3000);
  if (Services.wm.getMostRecentWindow("navigator:browser")?.gBrowserInit?.delayedStartupFinished) run();
  else {
    const obs = { observe() { Services.obs.removeObserver(obs, "browser-delayed-startup-finished"); run(); } };
    Services.obs.addObserver(obs, "browser-delayed-startup-finished");
  }
}
