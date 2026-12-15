// SPDX-License-Identifier: MPL-2.0
/**
 * NoxCompat (NB-08) : compatibilité de services précis (cloud gaming, vidéo), règle par règle.
 *
 * L'identification globale de NoxBrowser ne change pas (celle de Firefox, NB-06). Une règle ne s'applique qu'aux
 * adresses dont l'hôte figure EXACTEMENT dans sa liste « hotes », et seulement dans l'onglet qui les affiche :
 *  - identification : au chargement d'un document principal sur un de ces hôtes, l'identification Chrome (ou Edge)
 *    est donnée à cet onglet (BrowsingContext.customUserAgent : en-tête HTTP et navigator.userAgent) et à la requête
 *    en cours ; dès que l'onglet charge un document d'un autre hôte, l'identification normale lui est rendue ;
 *  - correctifs : uniquement ceux écrits ici (liste fermée, CORRECTIFS) ; une règle les désigne par leur nom, elle
 *    ne contient jamais de code. Ils sont appliqués dans les pages de ces hôtes par le script de processus
 *    NoxCompatProcess.js (mécanisme du module de compatibilité de Firefox ; les acteurs de fenêtre enregistrés en
 *    cours de route sont refusés par ce moteur dans les processus de sites isolés).
 * Aucune protection n'est modifiée, aucun processus ni minuterie n'est ajouté : un observateur des requêtes, qui ne
 * fait qu'une recherche dans un ensemble d'hôtes pour les documents principaux.
 *
 * Règles : celles livrées avec le navigateur (content/compat/regles.json) ; NoxUpdate peut en livrer de plus récentes
 * dans son manifeste signé (champ « compat ») : vérifiées ici (schéma strict), enregistrées dans le profil
 * (noxcompat.json) et appliquées aussitôt, sans nouvelle version du navigateur. Une version livrée plus tard avec le
 * navigateur (numéro supérieur) l'emporte. Désactivation complète : noxbrowser.compat.enabled = false.
 * Journal NoxWatch : identifiant de la règle, une fois par session (jamais l'adresse visitée).
 */
const NoxWatch = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxWatch.sys.mjs");

const PREF = "noxbrowser.compat.enabled";
const BUILTIN = "chrome://noxbrowser/content/compat/regles.json";
const CORRECTIFS = new Set(["cancelAndHoldAtTime"]);
const IDENTIFICATIONS = new Set(["chrome", "edge"]);
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

let started = false;
let rules = { format: 1, version: 0, regles: [] };
let source = "";
let byHost = new Map(); // hôte → règle
const ours = new Map(); // browserId → identification donnée par NoxCompat à cet onglet
const logged = new Set();
let lastError = null;

/** Vérifie un jeu de règles ; renvoie une copie propre ou lève une erreur explicite. */
export function validate(r) {
  if (!r || r.format !== 1) throw new Error("format de règles inconnu");
  if (!Number.isInteger(r.version) || r.version < 1) throw new Error("numéro de version des règles invalide");
  if (!/^\d{2,3}\.0\.0\.0$/.test(r.chrome || "")) throw new Error("version de Chrome invalide");
  if (!Array.isArray(r.regles) || r.regles.length > 200) throw new Error("liste de règles invalide");
  const ids = new Set();
  const regles = r.regles.map((x) => {
    if (!/^[a-z0-9-]{2,60}$/.test(x?.id || "") || ids.has(x.id)) throw new Error("identifiant de règle invalide : " + x?.id);
    ids.add(x.id);
    if (!Array.isArray(x.hotes) || !x.hotes.length || x.hotes.length > 50) throw new Error(x.id + " : hôtes absents");
    for (const h of x.hotes) if (typeof h !== "string" || !HOST_RE.test(h)) throw new Error(x.id + " : hôte invalide " + h);
    if (x.identification != null && !IDENTIFICATIONS.has(x.identification)) throw new Error(x.id + " : identification inconnue");
    const corr = x.correctifs ?? [];
    if (!Array.isArray(corr) || corr.some((c) => !CORRECTIFS.has(c))) throw new Error(x.id + " : correctif inconnu");
    if (!x.identification && !corr.length) throw new Error(x.id + " : règle sans effet");
    return { id: x.id, service: String(x.service || x.id).slice(0, 80), hotes: [...x.hotes], identification: x.identification ?? null,
      correctifs: [...corr], raison: String(x.raison || "").slice(0, 1000) };
  });
  return { format: 1, version: r.version, date: String(r.date || "").slice(0, 20), chrome: r.chrome, regles };
}

export function userAgent(kind, chrome = rules.chrome) {
  // NoxBrowser n'existe que pour Windows : même segment système que Chrome et Edge sous Windows 10/11
  const ua = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
  return kind === "edge" ? ua + ` Edg/${chrome}` : ua;
}

const storePath = () => PathUtils.join(PathUtils.profileDir, "noxcompat.json");

async function readBuiltin() {
  const res = await fetch(BUILTIN);
  return validate(await res.json());
}

async function readStored() {
  try { return validate(JSON.parse(await IOUtils.readUTF8(storePath()))); } catch { return null; }
}

function index() {
  byHost = new Map();
  for (const r of rules.regles) for (const h of r.hotes) byHost.set(h, r);
  shareShims();
}

function load(r, src) {
  rules = r;
  source = src;
  index();
}

/* ---------------- identification par onglet ---------------- */

function defaultUA() {
  return Cc["@mozilla.org/network/protocol;1?name=http"].getService(Ci.nsIHttpProtocolHandler).userAgent;
}

const observer = {
  observe(subject) {
    let ch;
    try { ch = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    const li = ch.loadInfo;
    if (!li || li.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;
    const bc = li.targetBrowsingContext || li.browsingContext;
    if (!bc || bc.parent) return;
    let host = "";
    try { host = ch.URI.host; } catch { return; }
    const rule = byHost.get(host);
    const id = bc.browserId;
    try {
      if (rule?.identification) {
        const ua = userAgent(rule.identification);
        // Identification déjà imposée par autre chose (mode adaptatif des outils de développement) : on n'y touche pas
        if (bc.customUserAgent && bc.customUserAgent !== ours.get(id)) return;
        if (bc.customUserAgent !== ua) bc.customUserAgent = ua;
        ours.set(id, ua);
        ch.setRequestHeader("User-Agent", ua, false);
        if (!logged.has(rule.id)) {
          logged.add(rule.id);
          NoxWatch.log("noxcompat", `Compatibilité ${rule.service} : identification ${rule.identification === "edge" ? "Edge" : "Chrome"} sur ses pages uniquement.`, { regle: rule.id });
        }
      } else if (ours.has(id)) {
        if (bc.customUserAgent === ours.get(id)) bc.customUserAgent = "";
        ours.delete(id);
        ch.setRequestHeader("User-Agent", defaultUA(), false);
      }
    } catch (e) { lastError = String(e); }
  },
};

/* ---------------- correctifs dans les pages ---------------- */

const PROCESS_SCRIPT = "chrome://noxbrowser/content/modules/NoxCompatProcess.js";
let processScript = false;

// Liste des correctifs par hôte, partagée avec les processus de contenu ; le script de processus n'est chargé
// qu'une fois (il lit la liste à chaque document : une mise à jour des règles s'applique sans le recharger).
function shareShims() {
  const shims = {};
  for (const r of rules.regles) if (r.correctifs.length) for (const h of r.hotes) shims[h] = r.correctifs;
  Services.ppmm.sharedData.set("NoxCompat:correctifs", shims);
  Services.ppmm.sharedData.flush();
  if (started && !processScript && Object.keys(shims).length) {
    Services.ppmm.loadProcessScript(PROCESS_SCRIPT, true);
    processScript = true;
  }
}

/* ---------------- livraison par NoxUpdate ---------------- */

/** Règles reçues dans le manifeste signé de NoxUpdate (signature déjà vérifiée par NoxUpdate). */
export async function fromUpdate(data) {
  const r = validate(data);
  if (r.version <= rules.version) return { etat: "deja-a-jour", version: rules.version };
  await IOUtils.writeUTF8(storePath(), JSON.stringify(r, null, 1), { tmpPath: storePath() + ".tmp" });
  if (started) load(r, "noxupdate");
  NoxWatch.log("noxcompat", `Règles de compatibilité mises à jour (version ${r.version}, ${r.regles.length} règle(s)).`, { version: r.version });
  return { etat: "mises-a-jour", version: r.version };
}

export function status() {
  return { actif: started, source, version: rules.version, date: rules.date || "", chrome: rules.chrome || "",
    regles: rules.regles.map((r) => ({ id: r.id, service: r.service, hotes: r.hotes, identification: r.identification, correctifs: r.correctifs })),
    ongletsAdaptes: ours.size, erreur: lastError };
}

/** Tests : remplace les règles en mémoire (rien n'est écrit). */
export function _setRulesForTest(r) { load(validate(r), "test"); }

export async function start() {
  if (started || !Services.prefs.getBoolPref(PREF, true)) return status();
  started = true;
  const builtin = await readBuiltin().catch((e) => { lastError = "règles intégrées : " + e; return null; });
  const stored = await readStored();
  if (stored && (!builtin || stored.version > builtin.version)) load(stored, "noxupdate");
  else if (builtin) load(builtin, "integrees");
  Services.obs.addObserver(observer, "http-on-modify-request");
  return status();
}
