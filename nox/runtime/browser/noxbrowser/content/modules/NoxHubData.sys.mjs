/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
/*
 * NB-11 — NoxHub 2.0 : contenus en ligne de la page d'accueil, avec cache local.
 *
 * Principes :
 *  - aucune minuterie, aucun processus : une source n'est lue que lorsqu'une page NoxHub ouverte la demande, et
 *    seulement si son cache a dépassé sa durée de validité ;
 *  - une seule requête à la fois par source, partagée par tous les onglets NoxHub ;
 *  - aucune requête si NoxHub est en mode minimaliste, hors ligne, ou si la rubrique est désactivée (contrôlé ici
 *    aussi, pas seulement par la page) ;
 *  - requêtes anonymes (aucun cookie, aucun référent), adresses HTTPS fixes, taille limitée ;
 *  - le contenu reçu est rendu comme du TEXTE par la page (jamais interprété comme du HTML).
 */

const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");

const P = "noxbrowser.noxhub.";
const HOUR = 3600_000;
const MAX = 1024 * 1024;

/** Sources gratuites, sans clé, prévues pour être réutilisées (attribution affichée sous chaque liste). */
export const SOURCES = {
  gratuits: { rubrique: "gaming", type: "json", ttl: 6 * HOUR, nom: "GamerPower", site: "https://www.gamerpower.com/",
    url: "https://www.gamerpower.com/api/giveaways?platform=pc&type=game&sort-by=date" },
  promos: { rubrique: "gaming", type: "json", ttl: 6 * HOUR, nom: "CheapShark", site: "https://www.cheapshark.com/",
    url: "https://www.cheapshark.com/api/1.0/deals?storeID=1,7,11,25&onSale=1&sortBy=Deal%20Rating&pageSize=12&AAA=1" },
  actus: { rubrique: "gaming", type: "rss", ttl: 2 * HOUR, nom: "jeuxvideo.com", site: "https://www.jeuxvideo.com/",
    url: "https://www.jeuxvideo.com/rss/rss.xml" },
  actus2: { rubrique: "gaming", type: "rss", ttl: 2 * HOUR, nom: "Gamekult", site: "https://www.gamekult.com/",
    url: "https://www.gamekult.com/feed.xml" },
  rpg: { rubrique: "gaming", type: "rss", ttl: 3 * HOUR, nom: "MMORPG.com", site: "https://www.mmorpg.com/",
    url: "https://www.mmorpg.com/rss" },
  tech: { rubrique: "gaming", type: "rss", ttl: 3 * HOUR, nom: "DSOGaming", site: "https://www.dsogaming.com/",
    url: "https://www.dsogaming.com/feed/" },
};
// Fichier éditorial : relu à chaque affichage de NoxHub quand il est sur ce PC (dépôt local : lecture d'un petit
// fichier, aucune requête réseau) ; au plus une fois par heure s'il est en ligne (HTTPS).
const EDITORIAL_TTL = HOUR;
const BUNDLED = "chrome://noxbrowser/content/noxhub/editorial.json";

/* ---------------- réglages ---------------- */

// NB-12 : le gaming d'abord (colonne principale et colonne de droite), puis l'écosystème NoxLab plus bas.
export const DEFAULT_LAYOUT = {
  mode: "riche",
  sections: [
    { id: "raccourcis", on: true }, { id: "une", on: true }, { id: "categories", on: true }, { id: "chroniques", on: true },
    { id: "bonsplans", on: true }, { id: "hier", on: true }, { id: "nlcard", on: true },
    { id: "labo", on: true }, { id: "sites", on: true }, { id: "noxius", on: true }, { id: "bientot", on: true },
  ],
  gaming: { gratuits: true, promos: true, actus: true, rpg: true, tech: true, calendrier: true },
};
// Colonne de chaque rubrique (l'ordre personnalisé s'applique à l'intérieur de sa colonne)
export const COLONNE = { raccourcis: "main", une: "main", categories: "main", chroniques: "main", bonsplans: "side", hier: "side", nlcard: "side",
  labo: "bas", sites: "bas", noxius: "bas", bientot: "bas" };
// Agencement NoxHub 2.0 (0.7.x) : rubriques masquées reportées sur les nouvelles
const ANCIEN = { noxlabel: ["noxius", "nlcard"], gaming: ["bonsplans", "categories", "hier"], labo: ["labo", "sites"], une: ["une"], raccourcis: ["raccourcis"], bientot: ["bientot"] };

export function layout() {
  let l = null;
  try { l = JSON.parse(Services.prefs.getStringPref(P + "layout", "")); } catch {}
  const d = structuredClone(DEFAULT_LAYOUT);
  if (!l || typeof l !== "object") return d;
  const ids = d.sections.map((s) => s.id);
  if (Array.isArray(l.sections) && l.sections.some((s) => s?.id === "gaming" || s?.id === "noxlabel")) {
    const off = new Set(l.sections.filter((s) => s?.on === false).flatMap((s) => ANCIEN[s.id] || []));
    l.sections = d.sections.map((s) => ({ id: s.id, on: !off.has(s.id) }));
  }
  const seen = new Set();
  const sections = (Array.isArray(l.sections) ? l.sections : [])
    .filter((s) => ids.includes(s?.id) && !seen.has(s.id) && seen.add(s.id))
    .map((s) => ({ id: s.id, on: s.on !== false }));
  for (const s of d.sections) if (!seen.has(s.id)) sections.push(s); // rubriques ajoutées par une version future
  const gaming = { ...d.gaming };
  for (const k of Object.keys(gaming)) if (typeof l.gaming?.[k] === "boolean") gaming[k] = l.gaming[k];
  return { mode: l.mode === "minimal" ? "minimal" : "riche", sections, gaming };
}
export function setLayout(l) {
  Services.prefs.setStringPref(P + "layout", JSON.stringify(l));
}
/** Contenus en ligne autorisés (interrupteur général de NoxHub). */
export const online = () => Services.prefs.getBoolPref(P + "online", true);

function allowed(id) {
  if (!online()) return false;
  const l = layout();
  if (l.mode === "minimal") return false;
  if (id === "editorial" || id === "media") return l.sections.some((s) => s.on && s.id !== "raccourcis");
  const src = SOURCES[id];
  const key = id === "actus2" ? "actus" : id;
  // Sources gaming : lues pour « Bons plans du moment » et les rubriques Jouer moins cher / Gaming alternatif
  const on = (x) => l.sections.find((s) => s.id === x)?.on;
  return !!(src && (on("bonsplans") || on("categories")) && l.gaming[key]);
}

/* ---------------- cache ---------------- */

const cacheDir = () => PathUtils.join(PathUtils.profileDir, "noxhub-cache");
const cacheFile = (id) => PathUtils.join(cacheDir(), id + ".json");
async function readCache(id) {
  try { return await IOUtils.readJSON(cacheFile(id)); } catch { return null; }
}
async function writeCache(id, body) {
  await IOUtils.makeDirectory(cacheDir(), { ignoreExisting: true });
  const c = { lu: Date.now(), body };
  await IOUtils.writeJSON(cacheFile(id), c, { tmpPath: cacheFile(id) + ".tmp" });
  return c;
}
/** Vide le cache (bouton des réglages). */
export async function clearCache() {
  await IOUtils.remove(cacheDir(), { recursive: true, ignoreAbsent: true });
}

/* ---------------- lecture ---------------- */

const inflight = new Map();
/** Statistiques de la session (mesure de consommation, tests). */
export const stats = { requetes: 0, octets: 0, depuisCache: 0, refusees: 0 };

async function fetchText(url) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("HTTPS obligatoire");
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(u.href, { credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store", signal: ctl.signal,
      headers: { Accept: "application/json, application/rss+xml, application/xml, text/xml;q=0.9" } });
    if (!r.ok) throw new Error(`${u.host} : HTTP ${r.status}`);
    const buf = await r.arrayBuffer();
    if (buf.byteLength > MAX) throw new Error(`${u.host} : réponse trop grande`);
    stats.requetes++; stats.octets += buf.byteLength;
    // Encodage déclaré par le flux (certains flux RSS sont en ISO-8859-1)
    const head = new TextDecoder("latin1").decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 1024)));
    const enc = /<\?xml[^>]*encoding=["']([\w-]+)["']/i.exec(head)?.[1];
    let dec;
    try { dec = new TextDecoder(enc || "utf-8"); } catch { dec = new TextDecoder(); }
    // Espaces ou lignes vides avant la déclaration XML : refusés par l'analyseur XML, retirés
    return dec.decode(buf).replace(/^\s+(?=<)/, "");
  } finally {
    clearTimeout(t);
  }
}

/**
 * Contenu d'une source : { etat: "frais"|"cache"|"hors-ligne"|"desactive"|"erreur", lu, body, erreur? }.
 * Le cache encore valide est rendu sans requête ; un cache périmé est rendu si la source ne répond pas.
 */
export async function get(id, { force = false } = {}) {
  if (!allowed(id)) { stats.refusees++; return { etat: "desactive" }; }
  const src = SOURCES[id];
  if (!src) throw new Error("source inconnue : " + id);
  const c = await readCache(id);
  if (c && !force && Date.now() - c.lu < src.ttl && Date.now() >= c.lu) { stats.depuisCache++; return { etat: "cache", lu: c.lu, body: c.body }; }
  if (!inflight.has(id)) {
    inflight.set(id, (async () => {
      try {
        const text = await fetchText(src.url);
        if (src.type === "json") JSON.parse(text); // contrôle avant mise en cache
        else if (!/<(rss|feed|rdf:RDF)[\s>]/.test(text.slice(0, 2000))) throw new Error("flux illisible");
        const n = await writeCache(id, text);
        return { etat: "frais", lu: n.lu, body: n.body };
      } catch (e) {
        if (c) return { etat: "hors-ligne", lu: c.lu, body: c.body, erreur: String(e.message || e) };
        return { etat: "erreur", erreur: String(e.message || e) };
      } finally {
        inflight.delete(id);
      }
    })());
  }
  return inflight.get(id);
}

/* ---------------- fichier éditorial NoxLab ---------------- */

export const ETATS = ["Disponible", "Nouveauté", "Travail en cours", "En développement", "Expérimental", "Bientôt disponible"];
/** Disponibilité publique (distincte de l'état de développement : NoxPanel est « Disponible » ET « En développement »). */
export const DISPOS = ["Disponible", "Nouveauté", "Bientôt disponible"];
export const ICONES = ["site", "facebook", "facebook-groupe", "instagram", "tiktok", "x", "youtube", "spotify", "applemusic", "amazonmusic", "youtubemusic", "gumroad", "discord", "luna", "nvidia", "xbox", "noxius", "noxpanel", "observatory", "vaelys", "ordosanctus"];

const str = (x, n = 200) => (typeof x === "string" ? x.trim().slice(0, n) : "");
function link(x) {
  try {
    const u = new URL(str(x, 500));
    return u.protocol === "https:" ? u.href : "";
  } catch { return ""; }
}
function image(x) {
  const v = str(x, 500);
  if (/^[a-z0-9-]+\.webp$/.test(v)) return "chrome://noxbrowser/content/noxhub/img/" + v; // illustration intégrée
  if (/^media:[a-z0-9-]+\.(webp|jpg|png)$/.test(v)) return v; // illustration publiée avec le fichier éditorial
  return link(v);
}
const etat = (x) => (ETATS.includes(x) ? x : "");
// « expire » (AAAA-MM-JJ, facultatif) : l'élément disparaît de lui-même le lendemain, même sans nouvelle publication.
const today = () => new Date().toLocaleDateString("sv-SE");
const live = (x) => !(typeof x?.expire === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.expire) && x.expire < today());
const list = (a, n, f) => (Array.isArray(a) ? a.filter(live).slice(0, n).map(f).filter((x) => x.titre || x.nom) : []);

/**
 * Valide le fichier éditorial : seuls les champs connus sont gardés, les états hors de la liste officielle sont
 * retirés, aucun pourcentage d'avancement n'est accepté, et une date n'est affichée que si le fichier en donne une.
 */
export function validate(j) {
  if (!j || j.format !== 1 || j.produit !== "NoxHub") throw new Error("fichier éditorial d'un autre format");
  const item = (x) => ({ titre: str(x?.titre, 120), texte: str(x?.texte, 300), date: str(x?.date, 40), etat: etat(x?.etat),
    type: str(x?.type, 40), lien: link(x?.lien), image: image(x?.image), libelle: str(x?.libelle, 60) });
  const projet = (x) => ({ nom: str(x?.nom, 60), texte: str(x?.texte, 300), etat: etat(x?.etat), disponibilite: DISPOS.includes(x?.disponibilite) ? x.disponibilite : "",
    lien: link(x?.lien), type: str(x?.type, 40), categorie: str(x?.categorie, 40), avant: x?.avant === true });
  return {
    publie: str(j.publie, 40),
    reseaux: list(j.reseaux, 16, (x) => ({ titre: str(x?.titre, 40), lien: link(x?.lien), icone: ICONES.includes(x?.icone) ? x.icone : "site", groupe: str(x?.groupe, 40) })).filter((x) => x.lien),
    une: list(j.une, 5, (x) => ({ ...item(x), surtitre: str(x?.surtitre, 40), sousTitre: str(x?.sousTitre, 120) })),
    noxlabel: {
      sorties: list(j.noxlabel?.sorties, 60, item), clips: list(j.noxlabel?.clips, 60, item),
      creations: list(j.noxlabel?.creations, 6, item), annonces: list(j.noxlabel?.annonces, 6, item),
      liens: list(j.noxlabel?.liens, 8, item),
    },
    labo: list(j.labo, 150, projet),
    bientot: list(j.bientot, 6, item),
    gaming: {
      calendrier: list(j.gaming?.calendrier, 20, item), aSuivre: list(j.gaming?.aSuivre, 12, item),
      // NB-12 : article gaming à la une, sélections éditoriales, « Hier et aujourd'hui »
      une: list(j.gaming?.une, 5, (x) => ({ ...item(x), surtitre: str(x?.surtitre, 40), sousTitre: str(x?.sousTitre, 160), source: link(x?.source) })),
      categories: Object.fromEntries(["moinsCher", "nostalgie", "alternatif"].map((k) => [k, { image: image(j.gaming?.categories?.[k]?.image), texte: str(j.gaming?.categories?.[k]?.texte, 120) }])),
      boutiques: list(j.gaming?.boutiques, 20, (x) => ({ ...item(x), icone: ICONES.includes(x?.icone) ? x.icone : "" })),
      nostalgie: list(j.gaming?.nostalgie, 20, (x) => ({ ...item(x), source: link(x?.source) })),
      alternatif: list(j.gaming?.alternatif, 20, (x) => ({ ...item(x), source: link(x?.source) })),
      hier: list(j.gaming?.hier, 12, (x) => ({ titre: str(x?.titre, 80), texte: str(x?.texte, 300), lien: link(x?.lien), source: link(x?.source),
        avant: { titre: str(x?.avant?.titre, 60), texte: str(x?.avant?.texte, 80), image: image(x?.avant?.image) },
        apres: { titre: str(x?.apres?.titre, 60), texte: str(x?.apres?.texte, 80), image: image(x?.apres?.image) } })),
    },
    // Chroniques du joueur, par Noxius : uniquement des textes fournis par l'auteur (jamais rédigés à sa place)
    chroniques: list(j.chroniques, 60, (x) => ({ titre: str(x?.titre, 120), resume: str(x?.resume, 400), article: str(x?.article, 20000), date: str(x?.date, 40),
      image: image(x?.image), lien: link(x?.lien), auteur: str(x?.auteur, 40) || "Noxius" })),
    // Fond éditorial de l'en-tête (suit l'article à la une si absent)
    fond: image(j.fond),
    // Empreintes SHA-256 des illustrations publiées avec le fichier (vérifiées avant affichage)
    medias: Object.fromEntries(Object.entries(j.medias && typeof j.medias === "object" ? j.medias : {})
      .filter(([k, v]) => /^[a-z0-9-]+\.(webp|jpg|png)$/.test(k) && /^[0-9a-f]{64}$/.test(v)).slice(0, 200)),
  };
}

let bundled = null;
async function readBundled() {
  if (!bundled) bundled = validate(await (await fetch(BUNDLED)).json());
  return bundled;
}
// Version publiée et signée retenue dès qu'elle est au moins aussi récente que la copie intégrée
const newer = (a, b) => (a.publie || "") >= (b.publie || "");

/**
 * Fichier éditorial : version intégrée au navigateur, remplacée par la version publiée SIGNÉE par NoxLab
 * (noxhub.json à côté du manifeste NoxUpdate, ou noxbrowser.noxhub.editorialURL) quand elle est plus récente.
 * Un fichier altéré ou non signé est ignoré.
 */
let edInflight = null;
export async function editorial({ force = false } = {}) {
  const base = await readBundled();
  const c = await readCache("editorial");
  const pick = (remote, etatR) => (remote && newer(remote, base) ? { etat: etatR, source: "NoxLab (signé)", ...remote } : { etat: "integre", source: "intégré", ...base });
  const cached = c ? (() => { try { return validate(JSON.parse(c.body)); } catch { return null; } })() : null;
  if (!allowed("editorial")) return pick(cached, "cache");
  const url = Services.prefs.getStringPref(P + "editorialURL", "").trim() || "noxhub.json";
  const local = /^file:/i.test(url) || (!/^[a-z]+:/i.test(url) && /^file:/i.test(Services.prefs.getStringPref("noxbrowser.update.manifestURL", "")));
  if (cached && !force && !local && Date.now() - c.lu < EDITORIAL_TTL && Date.now() >= c.lu) { stats.depuisCache++; return pick(cached, "cache"); }
  if (!edInflight) {
    edInflight = (async () => {
      try {
        const { readSigned } = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxUpdate.sys.mjs");
        const text = await readSigned(url, 1024 * 1024);
        if (!local) { stats.requetes++; stats.octets += text.length; }
        const v = validate(JSON.parse(text));
        if (!c || c.body !== text) await writeCache("editorial", text);
        return pick(v, "frais");
      } catch {
        return pick(cached, "cache");
      } finally {
        edInflight = null;
      }
    })();
  }
  return edInflight;
}

/* ---------------- NB-12 : illustrations publiées avec le fichier éditorial ---------------- */

const mediaDir = () => PathUtils.join(cacheDir(), "medias");
/**
 * Illustration « media:nom.webp » : lue dans le cache du profil, sinon à côté du fichier éditorial (dépôt local ou
 * HTTPS), puis contrôlée par son empreinte SHA-256 donnée dans le fichier éditorial SIGNÉ. Rend les octets (la page en
 * fait une adresse blob:) ; null si absente, altérée ou non autorisée.
 */
export async function media(ref, ed) {
  const name = /^media:([a-z0-9-]+\.(webp|jpg|png))$/.exec(ref || "")?.[1];
  const sha = name && ed?.medias?.[name];
  if (!sha) return null;
  const { readHashed } = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxUpdate.sys.mjs");
  const file = PathUtils.join(mediaDir(), name);
  try { const b = await readHashed(PathUtils.toFileURI(file), sha); stats.depuisCache++; return b; } catch {}
  if (!allowed("media")) return null;
  try {
    const ed0 = Services.prefs.getStringPref(P + "editorialURL", "").trim() || "noxhub.json";
    const base = /^[a-z]+:/i.test(ed0) ? ed0 : new URL(ed0, Services.prefs.getStringPref("noxbrowser.update.manifestURL", "")).href;
    const bytes = await readHashed(new URL("medias/" + name, base).href, sha);
    if (!/^file:/i.test(base)) { stats.requetes++; stats.octets += bytes.length; }
    await IOUtils.makeDirectory(mediaDir(), { ignoreExisting: true, createAncestors: true });
    await IOUtils.write(file, bytes, { tmpPath: file + ".tmp" });
    return bytes;
  } catch (e) {
    console.warn("[NoxHub] illustration", name, e.message || e);
    return null;
  }
}

/* ---------------- NB-12 : musique dans la barre latérale (panneaux Floorp existants) ---------------- */

const PANELS_PREF = "floorp.panelSidebar.data";
export const MUSIQUE = [
  { id: "nox-panel-ytmusic", nom: "YouTube Music", url: "https://music.youtube.com/", icone: "youtubemusic" },
  { id: "nox-panel-spotify", nom: "Spotify", url: "https://open.spotify.com/", icone: "spotify" },
  { id: "nox-panel-deezer", nom: "Deezer", url: "https://www.deezer.com/fr/", icone: "deezer" },
  { id: "nox-panel-amazonmusic", nom: "Amazon Music", url: "https://music.amazon.fr/", icone: "amazonmusic" },
];
function panels() {
  try { const d = JSON.parse(Services.prefs.getStringPref(PANELS_PREF, "")); return Array.isArray(d?.data) ? d : { data: [] }; } catch { return { data: [] }; }
}
/** Panneaux de musique présents dans la barre latérale. */
export const musicPanels = () => MUSIQUE.filter((m) => panels().data.some((p) => p.id === m.id || p.url === m.url)).map((m) => m.id);
/**
 * Ajoute ou retire un service de musique de la barre latérale. Panneau Web ordinaire de Floorp : chargé seulement à son
 * ouverture, la lecture continue quand il est masqué, « Décharger » (clic droit sur l'icône) libère sa mémoire.
 */
export function setMusicPanel(id, on) {
  const m = MUSIQUE.find((x) => x.id === id);
  if (!m) return;
  const d = panels();
  d.data = d.data.filter((p) => p.id !== m.id && p.url !== m.url);
  if (on) {
    // avant les panneaux intégrés (favoris, historique…), après les panneaux Web existants
    const i = d.data.findIndex((p) => p.type === "static");
    // logo intégré : Floorp n'a pas à télécharger l'icône du site
    d.data.splice(i < 0 ? d.data.length : i, 0, { id: m.id, url: m.url, width: 0, type: "web", icon: `chrome://noxbrowser/content/noxhub/img/logos/${m.icone}.svg` });
  }
  Services.prefs.setStringPref(PANELS_PREF, JSON.stringify(d));
}

/* ---------------- NB-11 : onglet NoxHub permanent ---------------- */
/*
 * Onglet épinglé natif de Firefox, toujours le premier, dans chaque fenêtre de navigation ordinaire (ni privée, ni
 * fenêtre surgissante). Protégé contre la fermeture (croix, Ctrl+W, clic molette, menu, « fermer les autres / tous »),
 * le déplacement, le désépinglage, la duplication et le détachement. La fenêtre entière se ferme normalement (croix
 * de la fenêtre, Alt+F4). Les liens ouverts depuis NoxHub vont dans de vrais onglets.
 * Aucune minuterie : écouteurs d'événements d'onglets seulement. Un onglet non consulté reste en veille (onglet épinglé
 * restauré à la demande ; la page n'actualise rien tant qu'elle n'est pas affichée).
 */
export const HUB_URL = "chrome://noxbrowser/content/noxhub/index.html";
const HUB_KEY = "noxHub";
const isHubURL = (spec) => typeof spec === "string" && spec.startsWith("chrome://noxbrowser/content/noxhub/");
export const permanentEnabled = () => Services.prefs.getBoolPref(P + "permanentTab", true);

function hubCandidate(win, tab) {
  try {
    if (win.SessionStore.getCustomTabValue(tab, HUB_KEY) === "1") return true;
  } catch {}
  const b = tab.linkedBrowser;
  let lazy = null;
  try { lazy = win.SessionStore.getLazyTabValue(tab, "url"); } catch {}
  return isHubURL(b?.currentURI?.spec) || isHubURL(b?.userTypedValue) || isHubURL(lazy);
}
export const isHubTab = (tab) => tab?.getAttribute?.("nox-hub") === "true";

function eligible(win) {
  const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
  return !!win.gBrowser && win.toolbar?.visible !== false && !PrivateBrowsingUtils.isWindowPrivate(win);
}

/** Un seul onglet NoxHub par fenêtre, épinglé, en première position. */
function ensureHub(win) {
  if (!permanentEnabled() || !eligible(win) || win.closed) return null;
  const gb = win.gBrowser;
  const hubs = gb.tabs.filter((t) => isHubTab(t) || hubCandidate(win, t));
  let hub = hubs.find(isHubTab) || hubs[0];
  // Doublons (session restaurée + page d'accueil, anciens onglets NoxHub) : retirés, le premier est gardé
  for (const t of hubs) if (t !== hub) { win.__noxHubAllowClose = t; gb.removeTab(t, { animate: false, skipSessionStore: false }); win.__noxHubAllowClose = null; }
  if (!hub) hub = gb.addTrustedTab(HUB_URL, { index: 0, inBackground: gb.tabs.length > 1 && !(gb.tabs.length === 1 && gb.selectedBrowser.currentURI.spec === "about:blank") });
  hub.setAttribute("nox-hub", "true");
  try { win.SessionStore.setCustomTabValue(hub, HUB_KEY, "1"); } catch {}
  if (!hub.pinned) gb.pinTab(hub);
  if (gb.tabs[0] !== hub) { try { gb.moveTabTo(hub, { tabIndex: 0 }); } catch {} }
  return hub;
}

function protectWindow(win) {
  if (win.__noxHubProtected || !eligible(win)) return;
  win.__noxHubProtected = true;
  const gb = win.gBrowser;
  const allowed = (t) => !permanentEnabled() || !isHubTab(t) || win.__noxHubAllowClose === t || win.closed || win.__noxHubWindowClosing;
  // Fermeture : toutes les commandes passent par removeTab / removeTabs (croix, Ctrl+W, clic molette, menus)
  const removeTab = gb.removeTab;
  gb.removeTab = function (tab, opts) { if (!allowed(tab)) return; return removeTab.call(this, tab, opts); };
  const removeTabs = gb.removeTabs;
  gb.removeTabs = function (tabs, opts) { return removeTabs.call(this, [...tabs].filter(allowed), opts); };
  // Détachement dans une nouvelle fenêtre, duplication
  const replaceTabsWithWindow = gb.replaceTabsWithWindow;
  if (replaceTabsWithWindow) gb.replaceTabsWithWindow = function (tabs, opts) {
    const list = (Array.isArray(tabs) ? tabs : [tabs]).filter((t) => !isHubTab(t));
    return list.length ? replaceTabsWithWindow.call(this, list.length === 1 ? list[0] : list, opts) : null;
  };
  const duplicateTab = gb.duplicateTab;
  gb.duplicateTab = function (tab, ...rest) { if (isHubTab(tab) && permanentEnabled()) return tab; return duplicateTab.call(this, tab, ...rest); };
  win.addEventListener("close", () => { win.__noxHubWindowClosing = true; }, true);
  // Onglets présents à l'ouverture de la fenêtre (page d'accueil en chargement) : seuls candidats au dédoublonnage
  win.__noxHubInitial = new WeakSet(gb.tabs);
  // Bouton Accueil (et Alt+Début) : ramène à l'onglet NoxHub permanent, sans remplacer la page en cours
  const cmds = win.BrowserCommands;
  if (cmds?.home) {
    const home = cmds.home;
    cmds.home = function (event, ...rest) {
      const hub = permanentEnabled() && gb.tabs.find(isHubTab);
      const url = win.HomePage?.get?.(win) || "";
      if (hub && isHubURL(url.split("|")[0])) { gb.selectedTab = hub; return; }
      return home.call(this, event, ...rest);
    };
  }
  const tc = gb.tabContainer;
  // Toujours épinglé, toujours premier
  tc.addEventListener("TabUnpinned", (e) => { if (isHubTab(e.target) && permanentEnabled()) gb.pinTab(e.target); });
  tc.addEventListener("TabMove", (e) => {
    if (isHubTab(e.target) && permanentEnabled() && gb.tabs[0] !== e.target) win.setTimeout(() => { try { gb.moveTabTo(e.target, { tabIndex: 0 }); } catch {} }, 0);
  });
  // Pas de glisser-déposer de l'onglet NoxHub (ni déplacement, ni détachement)
  tc.addEventListener("dragstart", (e) => {
    if (permanentEnabled() && isHubTab(e.target?.closest?.("tab"))) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  // Menu contextuel : actions sans objet pour l'onglet NoxHub masquées
  const menu = win.document.getElementById("tabContextMenu");
  const HIDE = ["context_closeTab", "context_unpinTab", "context_unpinSelectedTabs", "context_duplicateTab", "context_duplicateTabs", "context_moveTabOptions",
    "context_openTabInWindow", "context_openTabInMiniWindow", "context_sendTabToDevice", "context_unloadTab", "context_moveTabToSplitView", "context_addTabToGroup", "context_moveTabToGroup"];
  menu?.addEventListener("popupshowing", (e) => {
    if (e.target !== menu) return;
    const hub = permanentEnabled() && isHubTab(win.TabContextMenu?.contextTab) && gb.selectedTabs.length <= 1;
    for (const id of HIDE) {
      const it = win.document.getElementById(id);
      if (!it) continue;
      if (hub) { if (!it.hidden) { it.hidden = true; it.setAttribute("nox-hub-hidden", "true"); } }
      else if (it.hasAttribute("nox-hub-hidden")) { it.removeAttribute("nox-hub-hidden"); it.hidden = false; }
    }
  });
  // Navigation dans l'onglet NoxHub (barre d'adresse, favori, historique) : ouverte dans un vrai onglet, NoxHub reste
  gb.addTabsProgressListener({
    // Page d'accueil d'une NOUVELLE FENÊTRE (premier onglet, déjà là à l'ouverture) : pas de doublon, l'onglet
    // permanent est affiché à sa place. 0.8.1 : un nouvel onglet (Ctrl+T, bouton « + ») n'est jamais fermé ; il
    // affiche NoxHub comme page de nouvel onglet.
    onLocationChange(browser, progress, request, location) {
      if (!permanentEnabled() || !progress?.isTopLevel || !isHubURL(location?.spec)) return;
      const tab = gb.getTabForBrowser(browser);
      const hub = gb.tabs.find(isHubTab);
      if (!tab || !hub || tab === hub || !win.__noxHubInitial?.has(tab) || (browser.sessionHistory?.count ?? 1) > 1) return;
      win.__noxHubInitial.delete(tab);
      win.setTimeout(() => {
        if (!tab.closing && gb.tabs.includes(tab)) {
          const sel = gb.selectedTab === tab;
          gb.removeTab(tab, { animate: false });
          if (sel) gb.selectedTab = hub;
        }
      }, 0);
    },
    onStateChange(browser, progress, request, flags) {
      if (!permanentEnabled() || !(flags & Ci.nsIWebProgressListener.STATE_START) || !(flags & Ci.nsIWebProgressListener.STATE_IS_DOCUMENT) || !progress?.isTopLevel) return;
      const tab = gb.getTabForBrowser(browser);
      if (!isHubTab(tab)) return;
      let uri;
      try { uri = request.QueryInterface(Ci.nsIChannel).originalURI; } catch { return; }
      if (!uri || isHubURL(uri.spec) || uri.spec === "about:blank" || !/^(https?|file|about|view-source|moz-extension):/.test(uri.scheme + ":")) return;
      request.cancel(Cr.NS_BINDING_ABORTED);
      win.setTimeout(() => {
        const principal = Services.scriptSecurityManager.createNullPrincipal({});
        const t = gb.addTab(uri.spec, { triggeringPrincipal: uri.schemeIs("about") ? Services.scriptSecurityManager.getSystemPrincipal() : principal, index: gb.tabs.length });
        gb.selectedTab = t;
        if (!isHubURL(browser.currentURI.spec)) browser.fixupAndLoadURIString(HUB_URL, { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
        win.gURLBar?.handleRevert?.();
      }, 0);
    },
  });
}

function setupWindow(win) {
  if (!eligible(win)) return;
  protectWindow(win);
  ensureHub(win);
  // Page d'accueil d'une nouvelle fenêtre encore en chargement : seconde passe, une seule fois
  win.setTimeout(() => ensureHub(win), 0);
  // Session restaurée dans cette fenêtre (démarrage, NoxSession, « restaurer la session ») : pas de doublon
  win.addEventListener("SSWindowRestored", () => ensureHub(win));
}

let tabStarted = false;
/** Démarré une fois (noxbrowser.cfg) ; s'applique à chaque fenêtre de navigation ordinaire. */
export function startTab() {
  if (tabStarted) return;
  tabStarted = true;
  for (const w of Services.wm.getEnumerator("navigator:browser")) {
    if (w.gBrowserInit?.delayedStartupFinished) setupWindow(w);
  }
  Services.obs.addObserver((subject) => setupWindow(subject), "browser-delayed-startup-finished");
  Services.obs.addObserver(() => { for (const w of Services.wm.getEnumerator("navigator:browser")) ensureHub(w); }, "sessionstore-windows-restored");
}
