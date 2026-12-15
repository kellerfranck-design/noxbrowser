// SPDX-License-Identifier: MPL-2.0
/**
 * NoxUpdate (NB-05e) : mises à jour intégrées de NoxBrowser, version installée comme portable.
 *
 * 1. Vérification (2 min après le démarrage puis toutes les 24 h, ou à la demande) : manifeste
 *    `noxupdate.json` et sa signature `noxupdate.json.sig` à l'adresse noxbrowser.update.manifestURL.
 *    Authenticité : signature ECDSA P-256 / SHA-256 vérifiée avec la clé publique NoxLab intégrée ci-dessous
 *    (la clé privée n'est jamais dans le dépôt ni dans le navigateur). Manifeste non signé, mal signé, d'un
 *    autre produit ou d'un autre canal, ou version non supérieure à celle en place (pas de retour en arrière
 *    imposé) : refusé.
 * 2. Téléchargement (automatique par défaut) de l'installateur NoxBrowser-<v>-setup.exe dans <programme>\noxupdate.
 *    Intégrité : taille et empreinte SHA-256 annoncées par le manifeste signé, vérifiées sur le fichier écrit,
 *    puis de nouveau juste avant l'installation. Sources : HTTPS, ou dépôt local file:/// sur ce PC (construit par
 *    scripts/package/noxupdate_publish.py) ; HTTP seulement en boucle locale (tests). Toujours signature + empreinte.
 * 3. Installation en un clic : le navigateur se ferme proprement (les pages qui le demandent peuvent l'annuler),
 *    l'installateur attend sa fermeture, remplace le programme (l'ancienne version reste dans core.previous),
 *    relance NoxBrowser et attend que la nouvelle version confirme son démarrage. Sans confirmation en 3 minutes :
 *    retour automatique à la version précédente, relance, et l'échec est expliqué ici au démarrage suivant.
 *    Le profil n'est jamais touché (installé : %APPDATA%\NoxLab\NoxBrowser ; portable : Data\profile).
 * 4. NB-06b : version en place, moteur, notes et historique (noxbrowser-release.json, écrit à la construction),
 *    version précédente (core.previous) et retour arrière lancé depuis Paramètres → À propos de NoxBrowser :
 *    l'outil de désinstallation (/rollback) attend la fermeture du navigateur, applique la garde du profil
 *    (accord demandé si le moteur change de version majeure) et rouvre NoxBrowser sur le même profil.
 * Aucune donnée personnelle n'est envoyée : deux requêtes anonymes (sans cookies) vers l'adresse du manifeste et
 * celle du paquet qu'il désigne.
 */
const { setTimeout, setInterval } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const NoxWatch = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxWatch.sys.mjs");

// Clé publique NoxLab des mises à jour (nox/update/noxupdate-cle-publique.jwk.json)
const PUBLIC_KEY = { kty: "EC", crv: "P-256", x: "kCB0deYEXeb0z8h4l4sHf790VeDbZzTgHk7iTppLq8g", y: "7CtZd6LqBzfrtDl5X1Bf7WFt1l_hVMEHEAXn3HM4AyA" };
const P = "noxbrowser.update.";
const HOUR = 3600000;
const MAX_SIZE = 1024 * 1024 * 1024;
const VERIFY_TIMEOUT_S = 180;

let started = false;
let state = { format: 1 };
let statePath = "";
let busy = null; // opération en cours : "verification" | "telechargement" | "controle" | "preparation" | "installation" | "retour-arriere"
let progress = null;
let bytes = null; // NB-06f : progression réelle du téléchargement { recus, total }
let checking = null; // NB-06f : vérification en cours, partagée (une seule à la fois, quel que soit l'appelant)
const listeners = new Set();
const iso = (t = Date.now()) => new Date(t).toISOString();

function vtuple(v) {
  const n = String(v || "").match(/\d+/g)?.slice(0, 4).map(Number) ?? [];
  while (n.length < 4) n.push(0);
  return n;
}
export const vgt = (a, b) => { const x = vtuple(a), y = vtuple(b); for (let i = 0; i < 4; i++) { if (x[i] !== y[i]) return x[i] > y[i]; } return false; };

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function changed() { for (const fn of listeners) { try { fn(); } catch (e) { console.error("[NoxUpdate]", e); } } }
// NB-06f : progression notifiée au plus toutes les 150 ms (affichage fluide sans surcharge)
let lastTick = 0;
function tick(force = false) { const t = Date.now(); if (force || t - lastTick >= 150) { lastTick = t; changed(); } }

/** Libellés de l'opération en cours, communs au panneau NoxGuard et à la page À propos. */
export const ETAPES = {
  verification: "Recherche de mises à jour…",
  telechargement: "Téléchargement",
  controle: "Vérification de l'intégrité (empreinte SHA-256 du manifeste signé)…",
  preparation: "Préparation de l'installation…",
  installation: "Installation : NoxBrowser va redémarrer…",
  "retour-arriere": "Retour arrière : NoxBrowser va redémarrer…",
};

/** Erreur de connexion (serveur injoignable, hors ligne) plutôt qu'erreur du dépôt. */
function connectionError(e) {
  const t = String(e?.message || e);
  return e?.name === "TypeError" || /NetworkError|Failed to fetch|NS_ERROR_(UNKNOWN_HOST|CONNECTION_REFUSED|NET_|OFFLINE)|NotFoundError|introuvable|Could not open/i.test(t);
}

/* ---------------- installation en place ---------------- */

/** Dossier du programme (lanceur NoxBrowser.exe + core\), version, mode portable. null hors version empaquetée. */
export function installation() {
  try {
    const exe = Services.dirsvc.get("XREExeF", Ci.nsIFile);
    const core = exe.parent;
    const root = core.parent;
    const join = (...p) => PathUtils.join(root.path, ...p);
    return {
      root: root.path,
      core: core.path,
      launcher: join("NoxBrowser.exe"),
      portable: Services.prefs.getBoolPref(P + "test.forcePortable", false) || fileExists(join("portable.ini")),
      dir: join("noxupdate"),
      version: Services.prefs.getStringPref("noxbrowser.version", ""),
      displayVersion: Services.prefs.getStringPref("noxbrowser.displayVersion", ""),
      channel: Services.prefs.getStringPref("noxbrowser.channel", "alpha"),
      packaged: fileExists(join("NoxBrowser.exe")) && fileExists(PathUtils.join(core.path, "browser", "noxbrowser-release.json")),
    };
  } catch { return null; }
}
function fileExists(p) { try { const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile); f.initWithPath(p); return f.exists(); } catch { return false; } }

const manifestURL = () => Services.prefs.getStringPref(P + "manifestURL", "").trim();
const enabled = () => Services.prefs.getBoolPref(P + "enabled", true);
const autoDownload = () => Services.prefs.getBoolPref(P + "autoDownload", true);

function allowedURL(u) {
  const url = new URL(u);
  if (url.protocol === "https:") return url;
  // Dépôt local (fichier sur ce PC, construit par noxupdate_publish.py) : même contrôle de signature et d'empreinte
  if (url.protocol === "file:") return url;
  if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return url;
  throw new Error("adresse refusée (HTTPS obligatoire) : " + url.host);
}

/* ---------------- versions en place (NB-06b) ---------------- */

async function readRelease(coreDir) {
  return IOUtils.readJSON(PathUtils.join(coreDir, "browser", "noxbrowser-release.json")).catch(() => null);
}
let releaseCache = null;
/** Version en place : produit, moteur (déclaré et réellement exécuté), interface, notes, historique. */
export async function currentRelease() {
  const inst = installation();
  if (!releaseCache && inst) releaseCache = await readRelease(inst.core);
  const r = releaseCache || {};
  return {
    version: inst?.version || r.version || "", displayVersion: inst?.displayVersion || r.displayVersion || "",
    canal: inst?.channel || r.channel || "", construite: r.builtAt ?? null, build: Services.appinfo.appBuildID,
    // Moteur réellement exécuté (Gecko) et moteur déclaré par la construction : ils doivent concorder
    moteur: { firefox: Services.appinfo.platformVersion, geckoBuildID: Services.appinfo.platformBuildID,
      declare: r.engine?.firefox ? { firefox: r.engine.firefox, buildID: r.engine.buildID ?? null, signataire: r.engine.type === "firefox" ? "Mozilla Corporation" : null } : null },
    interface: r.ui ? { nom: r.ui.name, version: r.ui.version } : null,
    notes: r.notes || "", historique: Array.isArray(r.historique) ? r.historique : [],
  };
}
/** Version gardée pour un retour arrière (core.previous), ou null. */
export async function previousRelease() {
  const inst = installation();
  if (!inst?.packaged) return null;
  const prev = PathUtils.join(inst.root, "core.previous");
  if (!(await IOUtils.exists(prev))) return null;
  const r = await readRelease(prev);
  // Versions ≤ 0.1.x : pas de fichier de version, mais une version précédente existe
  return { version: r?.version ?? "?", displayVersion: r?.displayVersion ?? r?.version ?? "version précédente",
    firefox: r?.engine?.firefox ?? r?.engine?.gecko ?? null };
}

/**
 * Retour à la version précédente : lance l'outil de désinstallation en mode /rollback, qui attend la fermeture du
 * navigateur. L'accord éventuel pour la restauration du profil (moteur plus ancien) est demandé par cet outil.
 */
export async function rollback() {
  const inst = installation();
  if (!inst?.packaged) throw new Error("version de développement : pas de retour arrière");
  const prev = await previousRelease();
  if (!prev) throw new Error("aucune version précédente n'est conservée");
  const tool = PathUtils.join(inst.root, "Uninstall.exe");
  if (!(await IOUtils.exists(tool))) throw new Error("outil de retour arrière absent (Uninstall.exe)");
  if (busy) throw new Error("opération en cours");
  const cancel = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
  Services.obs.notifyObservers(cancel, "quit-application-requested", "restart");
  if (cancel.data) return "Fermeture annulée : retour arrière non effectué.";
  busy = "retour-arriere"; changed();
  const args = ["/rollback", `/attendre=${Services.appinfo.processID}`, "/relancer", `/dir=${inst.root}`, `/profil=${PathUtils.profileDir}`, `/profil-local=${localProfileDir()}`];
  const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  f.initWithPath(tool);
  const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  proc.init(f);
  proc.runw(false, args, args.length);
  NoxWatch.log("noxupdate-retour-arriere", `Retour arrière demandé : ${inst.version} -> ${prev.version}.`);
  await save();
  Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  return "Retour arrière en cours : NoxBrowser va redémarrer.";
}

/* ---------------- vérification ---------------- */

async function verifySignature(bytes, sigB64) {
  const key = await crypto.subtle.importKey("jwk", PUBLIC_KEY, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const sig = Uint8Array.from(atob(sigB64.trim()), (c) => c.charCodeAt(0));
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig, bytes);
}

const filePath = (url) => Services.io.newURI(url).QueryInterface(Ci.nsIFileURL).file.path;

async function fetchBytes(url) {
  if (allowedURL(url).protocol === "file:") return IOUtils.read(filePath(url));
  const r = await fetch(allowedURL(url).href, { credentials: "omit", cache: "no-store" });
  if (!r.ok) throw new Error(`${new URL(url).host} : HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** Manifeste signé, contrôlé. Lève une erreur explicite sinon. */
async function readManifest(inst) {
  const url = manifestURL();
  const bytes = await fetchBytes(url);
  if (bytes.length > 256 * 1024) throw new Error("manifeste trop grand");
  const sig = new TextDecoder().decode(await fetchBytes(url + ".sig"));
  if (!(await verifySignature(bytes, sig))) throw new Error("signature du manifeste invalide : mise à jour refusée");
  const m = JSON.parse(new TextDecoder().decode(bytes));
  if (m.format !== 1 || m.produit !== "NoxBrowser") throw new Error("manifeste d'un autre produit");
  if (m.canal !== inst.channel) throw new Error(`manifeste du canal ${m.canal} (installé : ${inst.channel})`);
  const pk = m.paquet;
  if (!pk || !/^[0-9a-f]{64}$/.test(pk.sha256 || "") || !(pk.taille > 0 && pk.taille < MAX_SIZE)) throw new Error("paquet mal décrit dans le manifeste");
  allowedURL(pk.url);
  if (!/^[0-9]+(\.[0-9]+){1,3}$/.test(m.version || "")) throw new Error("numéro de version invalide");
  return m;
}

/** NB-09 : état de la maintenance automatique (veille 4 h, correctif automatique), publié SIGNÉ à côté du manifeste
 *  (même clé) par scripts/maintenance/noxmaintenance.py. Absent (pas de maintenance sur ce dépôt) : null, sans erreur.
 *  Altéré ou non signé : ignoré. Ne contient aucune donnée personnelle. */
async function readMaintenance() {
  const url = new URL("maintenance.json", manifestURL()).href;
  let bytes;
  try { bytes = await fetchBytes(url); } catch { return null; }
  if (bytes.length > 64 * 1024) return null;
  let sig;
  try { sig = new TextDecoder().decode(await fetchBytes(url + ".sig")); } catch { return null; }
  if (!(await verifySignature(bytes, sig).catch(() => false))) return null;
  const m = JSON.parse(new TextDecoder().decode(bytes));
  if (m.format !== 1 || m.produit !== "NoxBrowser") return null;
  const str = (x, n = 300) => (typeof x === "string" ? x.slice(0, n) : null);
  const c = m.correctif || {};
  return {
    derniereVerification: str(m.derniereVerification, 40), derniereReussite: str(m.derniereReussite, 40), prochaineVerification: str(m.prochaineVerification, 40),
    moteur: { publie: str(m.moteur?.publie, 20), derniereFirefox: str(m.moteur?.derniereFirefox, 20), etat: str(m.moteur?.etat, 20) },
    correctif: { etat: str(c.etat, 20), cible: str(c.cible, 20), version: str(c.version, 20), etape: str(c.etape, 40), raison: str(c.raison) },
    intervention: m.intervention ? { raison: str(m.intervention.raison), type: str(m.intervention.type, 40), rapport: str(m.intervention.rapport, 200) } : null,
    lu: iso(),
  };
}

/** NB-11 : fichier publié SIGNÉ (même clé que les mises à jour) à côté du manifeste, ou à une adresse donnée.
 *  Retourne le texte vérifié ; lève une erreur si absent, trop grand ou si la signature est invalide. */
/** NB-12 : fichier dont l'empreinte SHA-256 est donnée par un fichier signé (illustrations de NoxHub). */
export async function readHashed(url, sha256, maxBytes = 2 * 1024 * 1024) {
  if (!/^[0-9a-f]{64}$/.test(sha256 || "")) throw new Error("empreinte absente");
  const bytes = await fetchBytes(url);
  if (bytes.length > maxBytes) throw new Error("fichier trop grand");
  const h = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  h.init(Ci.nsICryptoHash.SHA256);
  h.update(bytes, bytes.length);
  const hex = [...h.finish(false)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  if (hex !== sha256) throw new Error("empreinte différente : fichier ignoré");
  return bytes;
}

export async function readSigned(nameOrURL, maxBytes = 256 * 1024) {
  const base = manifestURL();
  const url = /^[a-z]+:/i.test(nameOrURL) ? nameOrURL : (base ? new URL(nameOrURL, base).href : "");
  if (!url) throw new Error("aucune source configurée");
  const bytes = await fetchBytes(url);
  if (bytes.length > maxBytes) throw new Error("fichier trop grand");
  const sig = new TextDecoder().decode(await fetchBytes(url + ".sig"));
  if (!(await verifySignature(bytes, sig).catch(() => false))) throw new Error("signature invalide : fichier ignoré");
  return new TextDecoder().decode(bytes);
}

export function check({ manual = false } = {}) {
  // NB-06f : une seule vérification à la fois ; les demandes simultanées (panneau, page À propos, minuterie)
  // reçoivent le même résultat.
  if (checking) return checking;
  // dernière notification APRÈS la fin (sinon les abonnés verraient encore « vérification en cours »)
  checking = doCheck(manual).finally(() => { checking = null; tick(true); });
  return checking;
}

async function doCheck(manual) {
  const inst = installation();
  const r = { date: iso(), manuel: manual };
  if (!inst?.packaged) { r.etat = "indisponible"; r.message = "NoxUpdate : version de développement, mises à jour gérées à part."; return r; }
  if (!manifestURL()) { r.etat = "sans-source"; r.message = "NoxUpdate : aucune source de mises à jour configurée."; return r; }
  if (busy) { r.etat = busy; r.message = "NoxUpdate : " + (ETAPES[busy] || "opération en cours").replace(/…$/, "") + " en cours."; return r; }
  busy = "verification"; tick(true);
  try {
    const m = await readManifest(inst);
    r.signature = "verifiee";
    // NB-08 : règles de compatibilité livrées dans le même manifeste signé (appliquées sans nouvelle version)
    if (m.compat) {
      try {
        const { fromUpdate } = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxCompat.sys.mjs");
        r.compat = await fromUpdate(m.compat);
      } catch (e) { r.compat = { etat: "refusees", erreur: String(e.message || e).slice(0, 200) }; }
    }
    state.maintenance = await readMaintenance().catch(() => null);
    state.derniereVerification = r.date;
    state.dernierResultat = { etat: "", message: "" };
    if (vgt(m.version, inst.version)) {
      state.disponible = { version: m.version, displayVersion: m.displayVersion || m.version, securite: !!m.securite, notes: String(m.notes || "").slice(0, 600), moteur: m.moteur ?? null, publiee: m.publiee ?? null, paquet: m.paquet };
      r.etat = "disponible";
      r.message = `NoxBrowser ${state.disponible.displayVersion} est disponible${m.securite ? " (correctifs de sécurité)" : ""}.`;
    } else {
      state.disponible = null;
      r.etat = "a-jour";
      r.message = `NoxBrowser ${inst.displayVersion} est à jour.`;
    }
    state.erreur = null;
  } catch (e) {
    r.etat = "echec";
    r.connexion = connectionError(e);
    r.message = r.connexion
      ? "Vérification impossible : serveur de mises à jour injoignable (connexion). Nouvel essai automatique plus tard."
      : "NoxUpdate : vérification impossible — " + String(e.message || e).slice(0, 200);
    state.erreur = { date: r.date, texte: r.message, connexion: r.connexion };
  } finally { busy = null; }
  state.dernierResultat = { date: r.date, etat: r.etat, message: r.message, connexion: !!r.connexion, signature: r.signature ?? null };
  NoxWatch.log("noxupdate-verification", r.message, { etat: r.etat });
  await save();
  changed();
  if (r.etat === "disponible" && autoDownload() && !(await downloadedOK(inst))) download().catch(() => {});
  return r;
}

/* ---------------- téléchargement ---------------- */

const setupPath = (inst, v) => PathUtils.join(inst.dir, `NoxBrowser-${v}-setup.exe`);

async function sha256File(path) {
  const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  f.initWithPath(path);
  const s = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(Ci.nsIFileInputStream);
  s.init(f, 0x01, 0, 0);
  try {
    const h = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
    h.init(h.SHA256);
    h.updateFromStream(s, 0xffffffff);
    return [...h.finish(false)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  } finally { s.close(); }
}

async function verifyFile(path, pk) {
  const st = await IOUtils.stat(path).catch(() => null);
  if (!st || st.size !== pk.taille) return `taille ${st?.size ?? "absente"} au lieu de ${pk.taille}`;
  const h = await sha256File(path);
  return h === pk.sha256 ? "" : "empreinte SHA-256 différente de celle du manifeste signé";
}

async function downloadedOK(inst) {
  const d = state.disponible;
  return !!d && !(await verifyFile(setupPath(inst, d.version), d.paquet));
}

export async function download() {
  const inst = installation();
  const d = state.disponible;
  if (!inst?.packaged || !d) throw new Error("aucune mise à jour à télécharger");
  if (busy) throw new Error("opération en cours");
  busy = "telechargement"; progress = 0; bytes = { recus: 0, total: d.paquet.taille }; tick(true);
  const dest = setupPath(inst, d.version);
  const part = dest + ".part";
  try {
    await IOUtils.makeDirectory(inst.dir, { ignoreExisting: true });
    busy = "controle"; tick(true);
    if (!(await verifyFile(dest, d.paquet))) return dest;
    busy = "telechargement"; tick(true);
    const step = (got) => { bytes = { recus: got, total: d.paquet.taille }; progress = Math.min(100, Math.floor((got / d.paquet.taille) * 100)); tick(); };
    if (allowedURL(d.paquet.url).protocol === "file:") {
      // NB-06f : copie par blocs depuis le dépôt local, pour une progression réelle
      const src = filePath(d.paquet.url);
      const size = (await IOUtils.stat(src)).size;
      if (size > d.paquet.taille) throw new Error("paquet plus grand qu'annoncé");
      await IOUtils.write(part, new Uint8Array(0));
      const CHUNK = 4 * 1024 * 1024;
      for (let off = 0; off < size; off += CHUNK) {
        const chunk = await IOUtils.read(src, { offset: off, maxBytes: Math.min(CHUNK, size - off) });
        await IOUtils.write(part, chunk, { mode: "append" });
        step(off + chunk.length);
      }
      busy = "controle"; tick(true);
      const bad = await verifyFile(part, d.paquet);
      if (bad) throw new Error("intégrité du paquet : " + bad);
      await IOUtils.move(part, dest);
      NoxWatch.log("noxupdate-telechargement", `NoxBrowser ${d.version} copié depuis le dépôt local, taille et SHA-256 conformes au manifeste signé.`);
      state.erreur = null;
      return dest;
    }
    const r = await fetch(allowedURL(d.paquet.url).href, { credentials: "omit", cache: "no-store" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await IOUtils.write(part, new Uint8Array(0));
    const reader = r.body.getReader();
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (got > d.paquet.taille) throw new Error("paquet plus grand qu'annoncé");
      await IOUtils.write(part, value, { mode: "append" });
      step(got);
    }
    busy = "controle"; tick(true);
    const bad = await verifyFile(part, d.paquet);
    if (bad) throw new Error("intégrité du paquet : " + bad);
    await IOUtils.move(part, dest);
    NoxWatch.log("noxupdate-telechargement", `NoxBrowser ${d.version} téléchargé, taille et SHA-256 conformes au manifeste signé.`);
    state.erreur = null;
    return dest;
  } catch (e) {
    await IOUtils.remove(part, { ignoreAbsent: true }).catch(() => {});
    state.erreur = { date: iso(), connexion: connectionError(e), texte: "Téléchargement de la mise à jour échoué : " + (connectionError(e) ? "serveur injoignable (connexion)" : String(e.message || e).slice(0, 200)) };
    NoxWatch.log("noxupdate-telechargement", state.erreur.texte);
    throw new Error(state.erreur.texte);
  } finally { busy = null; progress = null; bytes = null; await save(); tick(true); }
}

/* ---------------- installation ---------------- */

/** NB-06d : dossier local du profil (ProfLD), transmis à l'installateur pour une relance fidèle. */
function localProfileDir() {
  try { return Services.dirsvc.get("ProfLD", Ci.nsIFile).path; } catch { return PathUtils.localProfileDir || PathUtils.profileDir; }
}

/** Ferme le navigateur, installe la version téléchargée et relance NoxBrowser (installateur /maj). */
export async function install() {
  const inst = installation();
  const d = state.disponible;
  if (!inst?.packaged || !d) throw new Error("aucune mise à jour prête");
  if (busy) throw new Error("opération en cours");
  const exe = setupPath(inst, d.version);
  // NB-06f : contrôle final affiché (empreinte de l'installateur), puis préparation
  busy = "preparation"; tick(true);
  const bad = await verifyFile(exe, d.paquet);
  if (bad) { busy = null; tick(true); throw new Error("installateur non conforme (" + bad + ") : téléchargez de nouveau"); }
  // Comme le redémarrage de Firefox : les pages et modules peuvent annuler la fermeture.
  const cancel = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
  Services.obs.notifyObservers(cancel, "quit-application-requested", "restart");
  if (cancel.data) { busy = null; tick(true); return "Fermeture annulée : la mise à jour n'a pas été installée."; }
  busy = "installation"; tick(true);
  await IOUtils.writeJSON(PathUtils.join(inst.dir, "pending.json"), { de: inst.version, vers: d.version, date: iso() });
  // Relance sur le profil ouvert (installé, portable ou profil choisi dans le gestionnaire de profils)
  const args = ["/S", "/maj", `/attendre=${Services.appinfo.processID}`, "/relancer", "/verifier", `/dir=${inst.root}`, `/profil=${PathUtils.profileDir}`, `/profil-local=${localProfileDir()}`];
  if (inst.portable) args.push("/portable");
  if (Services.prefs.getBoolPref(P + "test.noIntegration", false)) args.push("/sans-integration");
  const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  f.initWithPath(exe);
  const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  proc.init(f);
  proc.runw(false, args, args.length);
  NoxWatch.log("noxupdate-installation", `Installation de NoxBrowser ${d.version} : fermeture du navigateur, l'installateur prend le relais.`);
  await save();
  Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
  return "Installation en cours : NoxBrowser va redémarrer.";
}

/** Au démarrage : confirmation à l'installateur (/verifier), constat d'une mise à jour réussie ou annulée. */
async function confirmStartup(inst) {
  const pendingPath = PathUtils.join(inst.dir, "pending.json");
  const pending = await IOUtils.readJSON(pendingPath).catch(() => null);
  for (const name of (await IOUtils.getChildren(inst.dir).catch(() => []))) {
    const m = PathUtils.filename(name).match(/^echec-(.+)\.json$/);
    if (m) {
      const e = await IOUtils.readJSON(name).catch(() => ({}));
      state.echec = { version: m[1], date: e.date ?? iso(), raison: String(e.raison || "la nouvelle version n'a pas confirmé son démarrage").slice(0, 300) };
      NoxWatch.log("noxupdate-retour-arriere", `Mise à jour vers ${m[1]} annulée : ${state.echec.raison}. Version précédente restaurée.`);
      await IOUtils.remove(name).catch(() => {});
    }
  }
  if (pending && pending.vers === inst.version) {
    await IOUtils.writeJSON(PathUtils.join(inst.dir, `ok-${inst.version}.json`), { version: inst.version, date: iso(), pid: Services.appinfo.processID });
    await IOUtils.remove(pendingPath).catch(() => {});
    state.installee = { de: pending.de, version: inst.version, date: iso() };
    state.disponible = null;
    state.echec = null;
    NoxWatch.log("noxupdate-installee", `NoxBrowser mis à jour : ${pending.de} -> ${inst.version}.`);
    (state.historique ??= []).push({ de: pending.de, vers: inst.version, date: iso(), type: "mise-a-jour" });
  } else if (pending) {
    await IOUtils.remove(pendingPath).catch(() => {});
  }
  // NB-06b : retour arrière effectué par l'outil de désinstallation (retour-<date>.json)
  for (const name of (await IOUtils.getChildren(inst.dir).catch(() => []))) {
    if (!/^retour-.+\.json$/.test(PathUtils.filename(name))) continue;
    const e = await IOUtils.readJSON(name).catch(() => ({}));
    (state.historique ??= []).push({ de: e.de ?? "?", vers: inst.version, date: e.date ?? iso(), type: "retour-arriere" });
    NoxWatch.log("noxupdate-retour-arriere", `Retour arrière effectué : ${e.de ?? "?"} -> ${inst.version}.`);
    await IOUtils.remove(name).catch(() => {});
  }
  if (state.historique?.length > 30) state.historique = state.historique.slice(-30);
  // Ménage : installateurs déjà installés ou dépassés, confirmations anciennes
  for (const name of (await IOUtils.getChildren(inst.dir).catch(() => []))) {
    const f = PathUtils.filename(name);
    const v = f.match(/^NoxBrowser-(.+)-setup\.exe(\.part)?$/)?.[1];
    if (v && !vgt(v, inst.version)) await IOUtils.remove(name).catch(() => {});
    const ok = f.match(/^ok-(.+)\.json$/)?.[1];
    if (ok && ok !== inst.version) await IOUtils.remove(name).catch(() => {});
  }
  if (state.disponible && !vgt(state.disponible.version, inst.version)) state.disponible = null;
}

/* ---------------- état, alertes ---------------- */

export function status() {
  const inst = installation();
  return {
    installation: inst ? { racine: inst.root, portable: inst.portable, version: inst.version, empaquetee: inst.packaged } : null,
    active: enabled(), source: manifestURL() || null, telechargementAuto: autoDownload(),
    operation: busy, etape: busy ? ETAPES[busy] ?? busy : null, progression: progress, octets: bytes,
    verificationEnCours: !!checking,
    derniereVerification: state.derniereVerification ?? null,
    disponible: state.disponible ? { ...state.disponible, paquet: undefined } : null,
    installee: state.installee ?? null, echec: state.echec ?? null, erreur: state.erreur ?? null,
    dernierResultat: state.dernierResultat ?? null, pret: state.pret ?? null, historique: state.historique ?? [],
    maintenance: state.maintenance ?? null,
  };
}

/** Alertes pour NoxGuard (même format : id, niveau, titre, texte, action). */
export function alerts() {
  const out = [];
  const inst = installation();
  if (!inst?.packaged) return out;
  const d = state.disponible;
  if (busy === "installation" || busy === "preparation") out.push({ id: "noxupdate", niveau: "info", titre: "Installation de la mise à jour", texte: "NoxBrowser va redémarrer." });
  else if (d) {
    const ready = state.pret === d.version;
    out.push({
      id: "noxupdate", niveau: d.securite ? "rouge" : "info",
      titre: `NoxBrowser ${d.displayVersion} ${busy === "telechargement" ? "en téléchargement" : busy === "controle" ? "en vérification" : ready ? "prêt à installer" : "disponible"}`,
      texte: (d.securite ? "Mise à jour de sécurité. " : "") + (d.notes || "") + (d.moteur?.firefox ? ` Moteur : Firefox ${d.moteur.firefox}${d.moteur.type === "firefox" ? " (binaires officiels de Mozilla)" : d.moteur.floorp ? ` (Floorp ${d.moteur.floorp})` : ""}.` : "") +
        (ready ? " Le navigateur redémarre ; onglets et profil sont conservés." : ""),
      action: busy === "telechargement" || busy === "controle" ? null : ready ? "noxupdate-installer" : "noxupdate-telecharger",
      progression: busy === "telechargement" ? progress ?? 0 : null,
    });
  }
  if (state.echec) out.push({ id: "noxupdate-echec", niveau: "orange", titre: `Mise à jour ${state.echec.version} annulée`, texte: `${state.echec.raison}. La version précédente a été restaurée automatiquement ; vos données ne sont pas touchées.` });
  else if (state.erreur && !d) out.push({ id: "noxupdate-erreur", niveau: "info", titre: "NoxUpdate", texte: state.erreur.texte, action: "verifier" });
  if (state.installee && Date.now() - Date.parse(state.installee.date) < 24 * HOUR) {
    out.push({ id: "noxupdate-ok", niveau: "info", titre: `Mis à jour en ${state.installee.version}`, texte: `NoxBrowser est passé de ${state.installee.de} à ${state.installee.version}. La version précédente reste disponible pour un retour arrière (setup /rollback).` });
  }
  const mt = state.maintenance;
  if (mt?.intervention) out.push({ id: "noxupdate-maintenance", niveau: "orange", titre: "Maintenance automatique : intervention requise", texte: `${mt.intervention.raison} Aucune version non validée n'est publiée. Rapport : ${mt.intervention.rapport || "_work/maintenance/rapports"}.` });
  else if (!d && mt?.correctif?.cible && ["en-preparation", "differe"].includes(mt.correctif.etat)) out.push({ id: "noxupdate-correctif", niveau: "info", titre: `Correctif en préparation : moteur Firefox ${mt.correctif.cible}`, texte: mt.correctif.etat === "differe" ? `Construction et tests différés (${mt.correctif.raison || "PC occupé"}) ; reprise automatique.` : "Construction et tests automatiques en cours ; la mise à jour sera proposée ici une fois validée." });
  if (!manifestURL()) out.push({ id: "noxupdate-source", niveau: "info", titre: "Mises à jour automatiques non configurées", texte: "Aucune source de mises à jour n'est définie (noxbrowser.update.manifestURL) : NoxGuard signale toujours les failles connues du moteur." });
  return out;
}

async function save() {
  if (!statePath) return;
  // « prêt » : installateur présent et conforme, recalculé à chaque enregistrement
  const inst = installation();
  state.pret = state.disponible && inst && (await downloadedOK(inst)) ? state.disponible.version : null;
  await IOUtils.writeJSON(statePath + ".tmp", state, { flush: true });
  await IOUtils.move(statePath + ".tmp", statePath);
}

export async function start() {
  if (started) return;
  started = true;
  const dir = PathUtils.join(PathUtils.profileDir, "noxupdate");
  statePath = PathUtils.join(dir, "state.json");
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  state = (await IOUtils.readJSON(statePath).catch(() => null)) || { format: 1 };
  const inst = installation();
  if (inst?.packaged) {
    await IOUtils.makeDirectory(inst.dir, { ignoreExisting: true }).catch(() => {});
    await confirmStartup(inst).catch((e) => console.error("[NoxUpdate] démarrage", e));
  }
  await save();
  changed();
  const tick = () => {
    if (!enabled() || !manifestURL() || !inst?.packaged) return;
    const last = state.derniereVerification ? Date.parse(state.derniereVerification) : 0;
    // NB-09 : toutes les 6 h par défaut (lecture du dépôt : un petit fichier signé), pour relayer vite la maintenance
    const every = Math.max(4, Services.prefs.getIntPref(P + "intervalHours", 6)) * HOUR;
    if (Date.now() - last > (state.erreur ? 3 * HOUR : every)) check().catch((e) => console.error("[NoxUpdate]", e));
  };
  setTimeout(tick, Services.prefs.getIntPref(P + "firstCheckDelaySeconds", 120) * 1000);
  setInterval(tick, HOUR);
}
