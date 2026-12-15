/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
// NoxHub (NB-11, NB-12 : le gaming d'abord) : page d'accueil. La page ne fait elle-même aucune requête : les contenus en ligne viennent de
// NoxHubData.sys.mjs (cache local, actualisé seulement à l'affichage et quand il est périmé). Tout contenu reçu est
// inséré comme TEXTE (textContent), jamais comme HTML. Aucune lecture automatique de son ou de vidéo.
"use strict";

const Data = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxHubData.sys.mjs");
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (v !== undefined && v !== null && v !== "") e.setAttribute(k, v);
  }
  e.append(...kids.filter((k) => k !== null && k !== undefined && k !== ""));
  return e;
};
/** N'accepte que http(s). Retourne null si l'adresse n'est pas valable. */
function safeUrl(value) {
  const v = String(value ?? "").trim();
  if (!v) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}
const httpsOnly = (v) => { const u = safeUrl(v); return u && u.startsWith("https://") ? u : ""; };
const fmtDate = (d) => (isNaN(d) ? "" : d.toLocaleDateString("fr-BE", { day: "numeric", month: "short" }));

/* ======================= agencement ======================= */

// NB-12 : chaque rubrique a sa colonne (principale, droite, bas) ; l'ordre personnalisé s'applique dans la colonne.
let L = Data.layout();
const COLS = { main: "#col-main", side: "#col-side", bas: "#col-bas" };
function applyLayout() {
  const minimal = L.mode === "minimal";
  document.body.classList.toggle("minimal", minimal);
  for (const s of L.sections) {
    const sec = $(`section[data-id="${s.id}"]`);
    if (!sec) continue;
    $(COLS[Data.COLONNE[s.id]] || "#col-main").append(sec); // l'ordre du document suit l'ordre choisi
    sec.hidden = !s.on || (minimal && s.id !== "raccourcis");
  }
  $("#col-side").hidden = minimal || !$$("#col-side > section").some((x) => !x.hidden);
  document.body.classList.toggle("no-side", $("#col-side").hidden);
  applyLook();
}
const sectionOn = (id) => L.mode !== "minimal" && !!L.sections.find((s) => s.id === id)?.on;
function saveLayout() {
  Data.setLayout(L);
  applyLayout();
  loadAll();
}

/* ======================= apparence : fond et couleur ======================= */

const ACCENTS = ["#E0392B", "#F2A93B", "#3FB27F", "#3E8EDE", "#8E6CF0", "#E04F9A"];
const FOND_FILE = () => PathUtils.join(PathUtils.profileDir, "noxhub-fond.img");
const look = () => ({ fond: Services.prefs.getStringPref("noxbrowser.noxhub.fond", "editorial"), accent: Services.prefs.getStringPref("noxbrowser.noxhub.accent", "") });
let persoURL = null;
async function applyLook() {
  const { fond, accent } = look();
  if (/^#[0-9a-f]{6}$/i.test(accent)) document.documentElement.style.setProperty("--nox-red", accent);
  else document.documentElement.style.removeProperty("--nox-red");
  const img = $("#hero-img");
  if (L.mode === "minimal" || fond === "aucun") { img.hidden = true; return; }
  if (fond === "perso") {
    try {
      if (!persoURL) persoURL = URL.createObjectURL(new Blob([await IOUtils.read(FOND_FILE())]));
      img.src = persoURL;
      img.hidden = false;
    } catch { img.hidden = true; }
    return;
  }
  // fond éditorial : image de fond publiée, sinon celle de l'article à la une affiché
  const ref = ED?.fond || currentUne()?.image;
  if (ref) await setImg(img, ref); else img.hidden = true;
}

/* ======================= éditorial ======================= */

let ED = null;
const STATE_CLASS = { "Disponible": "s-ok", "Nouveauté": "s-new", "Travail en cours": "s-wip", "En développement": "s-dev", "Expérimental": "s-exp", "Bientôt disponible": "s-soon" };
const badge = (etat) => (etat ? el("span", { class: "badge " + (STATE_CLASS[etat] || ""), text: etat }) : null);
const linkOrText = (x, cls) => (httpsOnly(x.lien) ? el("a", { href: httpsOnly(x.lien), class: cls, text: x.titre || x.nom }) : el("span", { class: cls, text: x.titre || x.nom }));

// Illustrations : intégrées (chrome:), HTTPS (chargement différé, sans référent) ou publiées avec le fichier
// éditorial (« media: », empreinte vérifiée, servies depuis le cache du profil).
const blobs = new Map();
async function setImg(img, ref) {
  img.hidden = !ref;
  if (!ref) { img.removeAttribute("src"); return; }
  if (ref.startsWith("media:")) {
    let u = blobs.get(ref);
    if (!u) {
      const bytes = await Data.media(ref, ED);
      if (!bytes) { img.hidden = true; return; }
      u = URL.createObjectURL(new Blob([bytes]));
      blobs.set(ref, u);
    }
    img.src = u;
  } else {
    img.referrerPolicy = "no-referrer";
    img.src = ref;
  }
}
const imgEl = (ref, attrs = {}) => { const i = el("img", { alt: "", loading: "lazy", decoding: "async", ...attrs }); setImg(i, ref); return i; };

function renderList(ul, items) {
  ul.textContent = "";
  for (const x of items) {
    const meta = [x.type, x.date].filter(Boolean).join(" · ");
    ul.append(el("li", {}, linkOrText(x, "t"), meta ? el("span", { class: "m", text: meta }) : null, x.texte ? el("span", { class: "d", text: x.texte }) : null, badge(x.etat)));
  }
  ul.hidden = !items.length;
}

// À la une : articles gaming (fichier éditorial), sinon l'ancienne une NoxLab
let uneIndex = 0;
const uneItems = () => (ED?.gaming?.une?.length ? ED.gaming.une : ED?.une || []);
const currentUne = () => uneItems()[Math.min(uneIndex, uneItems().length - 1)];
function renderUne() {
  const items = uneItems();
  const sec = $('section[data-id="une"]');
  sec.classList.toggle("empty", !items.length);
  if (!items.length) return;
  const x = currentUne();
  setImg($(".une-img", sec), x.image);
  $(".kicker", sec).textContent = x.surtitre;
  $(".kicker", sec).hidden = !x.surtitre;
  $(".une-title", sec).textContent = x.titre;
  $(".une-sub", sec).textContent = x.sousTitre || x.texte;
  const cta = $(".cta", sec);
  cta.hidden = !httpsOnly(x.lien);
  if (!cta.hidden) { cta.href = httpsOnly(x.lien); cta.textContent = (x.libelle || "Lire l'article") + " →"; }
  const dots = $(".dots", sec);
  dots.textContent = "";
  if (items.length > 1) items.forEach((it, i) => {
    const b = el("button", { type: "button", role: "tab", "aria-label": it.titre, "aria-selected": String(i === uneIndex) });
    b.addEventListener("click", () => { uneIndex = i; renderUne(); if (look().fond === "editorial" && !ED.fond) applyLook(); });
    dots.append(b);
  });
}

// Accueil = sélection : quelques éléments par rubrique ; le reste dans « Tout voir », construit seulement à l'ouverture.
const HOME = { sorties: 3, clips: 2, labo: 3, sites: 3, chroniques: 3 };
// Logos officiels en couleur, fichiers SVG intégrés au navigateur (img/logos) : aucune requête réseau
const LOGO_DIR = "img/logos/";
function socialLink(r) {
  const icone = r.icone === "facebook" && r.groupe === "groupe" ? "facebook-groupe" : r.icone;
  // « site » : logo du site NoxLab correspondant s'il est connu (Noxius, NoxPanel…)
  const src = (icone === "site" && logoFor(r.lien)) || LOGO_DIR + icone + ".svg";
  const a = el("a", { href: r.lien, title: r.titre, "aria-label": r.titre, class: "soc" });
  a.append(el("img", { src, "aria-hidden": "true", width: "30", height: "30" }));
  return a;
}
// Raccourcis : logo selon le site (liste locale) ; site inconnu : initiale
const HOST_LOGOS = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, "youtube"], [/^music\.youtube\.com$/, "youtubemusic"],
  [/(^|\.)spotify\.com$/, "spotify"], [/^music\.apple\.com$/, "applemusic"], [/^music\.amazon\./, "amazonmusic"], [/(^|\.)deezer\.com$/, "deezer"],
  [/(^|\.)luna\.amazon\./, "luna"], [/(^|\.)geforcenow\.com$|(^|\.)nvidia\.com$/, "nvidia"], [/(^|\.)xbox\.com$/, "xbox"],
  [/(^|\.)facebook\.com$/, "facebook"], [/(^|\.)instagram\.com$/, "instagram"], [/(^|\.)tiktok\.com$/, "tiktok"],
  [/^(www\.)?(x|twitter)\.com$/, "x"], [/(^|\.)discord\.(com|gg)$/, "discord"], [/^noxlab\.gumroad\.com$/, "noxlab"],
  [/(^|\.)gumroad\.com$/, "gumroad"], [/(^|\.)twitch\.tv$/, "twitch"], [/(^|\.)reddit\.com$/, "reddit"],
  [/(^|\.)steampowered\.com$|(^|\.)steamcommunity\.com$/, "steam"], [/(^|\.)gog\.com$/, "gog"], [/(^|\.)epicgames\.com$/, "epicgames"],
  [/(^|\.)humblebundle\.com$/, "humble"], [/(^|\.)itch\.io$/, "itch"],
  [/^noxius-officiel\.netlify\.app$/, "noxius"], [/^nox-panel\.netlify\.app$/, "noxpanel"],
  [/^nox-observatory\.netlify\.app$/, "observatory"], [/^chroniques-de-vaelys\.netlify\.app$/, "vaelys"],
  [/^ordo-sanctus\.netlify\.app$/, "ordosanctus"],
];
function logoFor(url) {
  let host = "";
  try { host = new URL(url).hostname; } catch { return null; }
  // le plus précis d'abord (music.youtube.com avant youtube.com)
  const hit = HOST_LOGOS.filter(([re]) => re.test(host)).sort((a, b) => b[0].source.length - a[0].source.length)[0];
  if (!hit) return null;
  return hit[1] === "noxlab" ? "chrome://noxbrowser/content/icons/noxbrowser.svg" : LOGO_DIR + hit[1] + ".svg";
}
function projectItem(p) {
  const logo = p.lien && logoFor(p.lien);
  return el("li", { class: "eco-card" },
    el("div", { class: "p-head" }, logo ? el("img", { src: logo, "aria-hidden": "true", width: "26", height: "26" }) : null, linkOrText(p, "p-name")),
    el("span", { class: "badges" }, badge(p.disponibilite), p.etat !== p.disponibilite ? badge(p.etat) : null),
    p.texte ? el("span", { class: "d", text: p.texte }) : null);
}
const isSite = (p) => /site/i.test(p.categorie || "");

function renderChroniques() {
  const items = ED.chroniques || [];
  const ul = $(".chron-list");
  ul.textContent = "";
  for (const [i, c] of items.slice(0, HOME.chroniques).entries()) {
    const b = el("button", { type: "button", class: "chron-item" }, c.image ? imgEl(c.image, { width: "120", height: "68" }) : null,
      el("span", {}, el("b", { text: c.titre }), el("span", { class: "m", text: [c.date, c.auteur].filter(Boolean).join(" · ") }), c.resume ? el("span", { class: "d", text: c.resume }) : null));
    b.addEventListener("click", () => openArticle(i));
    ul.append(el("li", {}, b));
  }
  if (!items.length) ul.append(el("li", { class: "muted", text: "Les premières chroniques arrivent bientôt." }));
  const more = $('[data-more="chroniques"]');
  more.hidden = items.length <= HOME.chroniques;
  more.textContent = `Toutes les chroniques (${items.length}) →`;
}

// « Hier et aujourd'hui » : un jeu par jour (sélection NoxLab), le reste dans Nostalgie
function renderHier() {
  const items = ED.gaming?.hier || [];
  const box = $(".hier .ha");
  box.textContent = "";
  $('section[data-id="hier"]').classList.toggle("empty", !items.length);
  if (!items.length) return;
  const day = Math.floor(Date.now() / 86_400_000);
  box.append(hierBlock(items[day % items.length]));
}
function hierBlock(x) {
  const fig = (f) => el("figure", {}, f.image ? imgEl(f.image, { width: "240", height: "112" }) : el("div", { class: "ph" }, el("span", { text: f.titre })),
    el("figcaption", {}, el("b", { text: f.titre }), el("span", { text: f.texte })));
  return el("div", { class: "ha-item" },
    el("div", { class: "ha-pair" }, fig(x.avant), el("span", { class: "arrow", "aria-hidden": "true", text: "→" }), fig(x.apres)),
    x.texte ? el("p", { class: "d", text: x.texte }) : null,
    httpsOnly(x.lien) ? el("a", { class: "small", href: httpsOnly(x.lien), text: (x.titre || "En savoir plus") + " →" }) : null);
}

function renderEditorial() {
  if (!ED) return;
  renderUne();
  // Rubriques gaming : illustration éditoriale, sinon illustration intégrée
  for (const b of $$(".cat")) {
    const c = ED.gaming?.categories?.[b.dataset.cat] || {};
    setImg($("img", b), c.image || "chrome://noxbrowser/content/noxhub/img/gaming.webp");
    if (c.texte) $(".cat-txt > span", b).textContent = c.texte;
  }
  renderChroniques();
  renderHier();
  const nl = ED.noxlabel;
  renderList($('#noxius [data-list="sorties"]'), (nl.sorties || []).slice(0, HOME.sorties));
  renderList($('#noxius [data-list="clips"]'), (nl.clips || []).slice(0, HOME.clips));
  const total = (nl.sorties?.length || 0) + (nl.clips?.length || 0);
  const mNl = $('[data-more="noxlabel"]');
  mNl.hidden = (nl.sorties?.length || 0) <= HOME.sorties && (nl.clips?.length || 0) <= HOME.clips;
  mNl.textContent = `Toute la discographie et les clips (${total}) →`;
  // Laboratoire (hors sites) : projets mis en avant ; sites : nos univers sur le Web
  const projets = ED.labo.filter((p) => !isSite(p)), sites = ED.labo.filter(isSite);
  const avant = projets.filter((p) => p.avant);
  $('#labo [data-list="labo"]').replaceChildren(...(avant.length ? avant : projets).slice(0, HOME.labo).map(projectItem));
  const mLab = $('[data-more="labo"]');
  mLab.hidden = ED.labo.length <= HOME.labo;
  mLab.textContent = `Découvrir tous nos logiciels et projets (${ED.labo.length}) →`;
  const sAvant = sites.filter((p) => p.avant || !/noxius/i.test(p.nom));
  $('#sites [data-list="sites"]').replaceChildren(...sAvant.slice(0, HOME.sites).map(projectItem));
  $('section[data-id="sites"]').classList.toggle("empty", !sites.length);
  // Réseaux officiels : une seule rangée, dans l'univers Noxius
  $('#noxius [data-list="reseaux"]').replaceChildren(...(ED.reseaux || []).map(socialLink));
  const soon = $('section[data-id="bientot"] ul');
  soon.textContent = "";
  for (const x of ED.bientot) soon.append(el("li", {}, linkOrText(x, "t"), el("span", { class: "m", text: x.etat || x.type })));
  $('section[data-id="bientot"]').classList.toggle("empty", !ED.bientot.length);
  $("#ed-source").textContent = `Contenus NoxLab : ${ED.source}${ED.publie ? ", " + new Date(ED.publie).toLocaleDateString("fr-BE") : ""}. `;
  if (look().fond === "editorial") applyLook();
}

async function loadEditorial(force = false) {
  try {
    ED = await Data.editorial({ force });
    renderEditorial();
  } catch (e) {
    console.error("[NoxHub] éditorial", e);
  }
}

/* ======================= fenêtre « Tout voir » ======================= */

// Une seule boîte de dialogue, construite à l'ouverture et vidée à la fermeture (rien ne reste en mémoire).
const dlg = $("#catalogue");
function openDialog(titre, tabs, first) {
  const body = $(".cat-body", dlg), filters = $(".cat-filters", dlg);
  $("#cat-title").textContent = titre;
  body.textContent = "";
  filters.textContent = "";
  const show = (k) => {
    $$("button", filters).forEach((b) => b.setAttribute("aria-selected", String(b.dataset.k === k)));
    const t = tabs.find((x) => x.k === k);
    body.replaceChildren(el("p", { class: "muted", text: "Chargement…" }));
    Promise.resolve(t.render(body)).catch((e) => { console.error("[NoxHub]", k, e); body.replaceChildren(el("p", { class: "muted", text: "Contenu illisible pour le moment." })); });
  };
  if (tabs.length > 1) for (const t of tabs) {
    const b = el("button", { type: "button", role: "tab", text: t.nom });
    b.dataset.k = t.k;
    b.addEventListener("click", () => show(t.k));
    filters.append(b);
  }
  filters.hidden = tabs.length < 2;
  if (!dlg.open) dlg.showModal();
  show(first || tabs[0].k);
}
// (l'événement « close » arrive en différé : ne pas vider une fenêtre rouverte entre-temps)
dlg.addEventListener("close", () => { if (!dlg.open) $(".cat-body", dlg).textContent = ""; });

const pickList = (items, empty) => (body) => {
  if (!items?.length) return body.replaceChildren(el("p", { class: "muted", text: empty }));
  const ul = el("ul", { class: "list picks" });
  for (const x of items) ul.append(el("li", {}, x.image ? imgEl(x.image, { width: "120", height: "56" }) : null,
    el("span", {}, linkOrText(x, "t"), [x.type, x.date].some(Boolean) ? el("span", { class: "m", text: [x.type, x.date].filter(Boolean).join(" · ") }) : null,
      x.texte ? el("span", { class: "d", text: x.texte }) : null, httpsOnly(x.source) && x.source !== x.lien ? el("a", { class: "src", href: x.source, text: "source" }) : null)));
  body.replaceChildren(ul);
};
const live = (tab) => (body) => renderSource(tab, body);

// Cloud gaming : accès directs (logos locaux), aussi pour les profils qui ont leurs propres raccourcis
const CLOUD = [
  { titre: "Amazon Luna", texte: "Cloud gaming d'Amazon, inclus avec Prime pour une sélection de jeux.", lien: "https://luna.amazon.fr/", image: LOGO_DIR + "luna.svg" },
  { titre: "GeForce NOW", texte: "Vos jeux Steam, Epic, GOG, Ubisoft et Xbox en streaming par NVIDIA.", lien: "https://play.geforcenow.com/", image: LOGO_DIR + "nvidia.svg" },
  { titre: "Xbox Cloud Gaming", texte: "Les jeux Game Pass en streaming.", lien: "https://www.xbox.com/fr-FR/play", image: LOGO_DIR + "xbox.svg" },
];
const CATEGORIES = {
  moinsCher: () => ["Jouer moins cher", [
    L.gaming.gratuits && { k: "gratuits", nom: "Jeux gratuits", render: live("gratuits") },
    L.gaming.promos && { k: "promos", nom: "Promotions", render: live("promos") },
    { k: "boutiques", nom: "Boutiques et bundles", render: pickList(ED?.gaming?.boutiques?.map((b) => ({ ...b, image: b.image || (b.icone ? LOGO_DIR + b.icone + ".svg" : "") })), "Aucune boutique sélectionnée pour l'instant.") },
  ].filter(Boolean)],
  nostalgie: () => ["Nostalgie", [
    { k: "hier", nom: "Hier et aujourd'hui", render: (body) => { const items = ED?.gaming?.hier || []; body.replaceChildren(...(items.length ? items.map(hierBlock) : [el("p", { class: "muted", text: "Rien de sélectionné pour l'instant." })])); } },
    { k: "nostalgie", nom: "Classiques et rétro", render: pickList(ED?.gaming?.nostalgie, "Aucune sélection pour l'instant.") },
  ]],
  alternatif: () => ["Gaming alternatif", [
    { k: "alternatif", nom: "Sélection NoxLab", render: pickList(ED?.gaming?.alternatif, "Aucune sélection pour l'instant.") },
    { k: "cloud", nom: "Cloud gaming", render: pickList(CLOUD, "") },
    L.gaming.tech && { k: "tech", nom: "Mods et graphismes", render: live("tech") },
    L.gaming.rpg && { k: "rpg", nom: "MMORPG", render: live("rpg") },
    L.gaming.actus && { k: "actus", nom: "Actualités", render: live("actus") },
    L.gaming.calendrier && { k: "calendrier", nom: "Sorties à suivre", render: live("calendrier") },
  ].filter(Boolean)],
};
function openCategory(k, tab) {
  const [titre, tabs] = CATEGORIES[k]();
  openDialog(titre, tabs, tab);
}
$$(".cat").forEach((b) => b.addEventListener("click", () => openCategory(b.dataset.cat)));
$$("[data-open]").forEach((b) => b.addEventListener("click", () => openCategory(b.dataset.open)));

function openArticle(i) {
  const c = ED?.chroniques?.[i];
  if (!c) return;
  openDialog(c.titre, [{ k: "a", nom: "", render: (body) => {
    const paras = (c.article || c.resume || "").split(/\n\s*\n/).filter(Boolean).map((t) => el("p", { text: t.trim() }));
    body.replaceChildren(el("article", { class: "article" }, c.image ? imgEl(c.image, { class: "art-img" }) : null,
      el("p", { class: "m", text: [c.date, "par " + c.auteur].filter(Boolean).join(" · ") }), ...paras,
      httpsOnly(c.lien) ? el("p", {}, el("a", { href: httpsOnly(c.lien), text: "Lire la publication originale →" })) : null));
  } }]);
}
function openCatalogue(kind) {
  if (!ED) return;
  if (kind === "chroniques") {
    return openDialog("Les chroniques du joueur", [{ k: "c", nom: "", render: (body) => {
      const ul = el("ul", { class: "list picks" });
      ED.chroniques.forEach((c, i) => {
        const b = el("button", { type: "button", class: "chron-item" }, c.image ? imgEl(c.image, { width: "120", height: "68" }) : null, el("span", {}, el("b", { text: c.titre }), el("span", { class: "m", text: c.date }), el("span", { class: "d", text: c.resume })));
        b.addEventListener("click", () => openArticle(i));
        ul.append(el("li", {}, b));
      });
      body.replaceChildren(ul);
    } }]);
  }
  if (kind === "labo") {
    const cats = [...new Set(ED.labo.map((p) => p.categorie || p.type).filter(Boolean))];
    return openDialog("Le laboratoire NoxLab", ["", ...cats].map((c) => ({ k: c || "tout", nom: c || "Tout", render: (body) => {
      body.replaceChildren(el("ul", { class: "eco-grid" }, ...ED.labo.filter((p) => !c || (p.categorie || p.type) === c).map(projectItem)));
    } })));
  }
  openDialog("NoxLabel — discographie et clips", [["Sorties", ED.noxlabel.sorties], ["Clips et instrumentaux", ED.noxlabel.clips]].filter(([, x]) => x?.length).map(([nom, items]) => ({ k: nom, nom, render: (body) => {
    const ul = el("ul", { class: "list" });
    renderList(ul, items);
    body.replaceChildren(ul, el("p", { class: "socials" }, ...(ED.reseaux || []).map(socialLink)));
  } })));
}
$$("[data-more]").forEach((b) => b.addEventListener("click", () => openCatalogue(b.dataset.more)));
$(".nl-link").addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); $("#noxius").scrollIntoView({ block: "start" }); });

/* ======================= sources gaming en direct ======================= */

const ATTRIB = {
  gratuits: ["GamerPower", "https://www.gamerpower.com/"], promos: ["CheapShark", "https://www.cheapshark.com/"],
  actus: ["jeuxvideo.com et Gamekult", "https://www.jeuxvideo.com/"], rpg: ["MMORPG.com", "https://www.mmorpg.com/"],
  tech: ["DSOGaming", "https://www.dsogaming.com/"], calendrier: ["NoxLab", ""],
};
const STORES = { 1: ["Steam", "steam"], 7: ["GOG", "gog"], 11: ["Humble Store", "humble"], 25: ["Epic Games Store", "epicgames"] };

function parseRss(text, source) {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) return [];
  return [...doc.querySelectorAll("item, entry")].slice(0, 15).map((it) => {
    const t = (sel) => it.querySelector(sel)?.textContent?.trim() || "";
    const href = it.querySelector("link")?.getAttribute("href") || t("link");
    return { titre: t("title").slice(0, 160), lien: httpsOnly(href), date: new Date(t("pubDate") || t("updated") || t("published")), source };
  }).filter((x) => x.titre && x.lien);
}
function status(res, label) {
  if (res.etat === "hors-ligne") return el("p", { class: "muted", text: `${label} : source injoignable, contenu du ${new Date(res.lu).toLocaleString("fr-BE")} affiché.` });
  return null;
}
function emptyMsg(res) {
  if (res.etat === "desactive") return "Contenus en ligne désactivés (réglages de NoxHub).";
  if (res.etat === "erreur") return "Source injoignable pour le moment. Rien n'est inventé : réessayez plus tard.";
  return "Rien à afficher pour le moment.";
}
const attrib = (tab) => { const [nom, site] = ATTRIB[tab]; return site ? el("p", { class: "attrib small" }, "Source : ", el("a", { href: site, text: nom })) : null; };
const freeGames = (j) => { const now = Date.now(); return (Array.isArray(j) ? j : []).filter((g) => g.status === "Active" && (!g.end_date || g.end_date === "N/A" || new Date(g.end_date.replace(" ", "T")) > now)); };
function dealItem(d, big = false) {
  const [store, logo] = STORES[d.storeID] || ["boutique", ""];
  return el("li", { class: "deal" }, httpsOnly(d.thumb) ? imgEl(httpsOnly(d.thumb), { width: big ? "120" : "96", height: big ? "45" : "36", class: "thumb" }) : el("span"),
    el("span", { class: "g-txt" }, el("a", { class: "t", href: "https://www.cheapshark.com/redirect?dealID=" + encodeURIComponent(d.dealID), text: String(d.title).slice(0, 120) }),
      el("span", { class: "price" }, el("span", { class: "pct", text: `−${Math.round(+d.savings)} %` }), ` ${d.salePrice} $`, el("s", { text: ` ${d.normalPrice} $` }))),
    logo ? el("img", { class: "store", src: LOGO_DIR + logo + ".svg", title: store, alt: store, width: "22", height: "22" }) : null);
}

/** Contenu d'une source en direct dans une boîte (fenêtres « Tout voir »). */
async function renderSource(tab, box, force = false) {
  if (tab === "calendrier") {
    const cal = ED?.gaming?.calendrier || [], suivre = ED?.gaming?.aSuivre || [];
    const out = [];
    if (cal.length) { const ul = el("ul", { class: "list" }); renderList(ul, cal); out.push(el("h3", { text: "Calendrier des sorties" }), ul); }
    if (suivre.length) { const ul = el("ul", { class: "list" }); renderList(ul, suivre); out.push(el("h3", { text: "Jeux à suivre" }), ul); }
    return box.replaceChildren(...(out.length ? out : [el("p", { class: "muted", text: "Aucune sortie sélectionnée par NoxLab pour l'instant." })]));
  }
  const [nom] = ATTRIB[tab];
  if (tab === "gratuits" || tab === "promos") {
    const res = await Data.get(tab, { force });
    if (!res.body) return box.replaceChildren(el("p", { class: "muted", text: emptyMsg(res) }));
    const j = JSON.parse(res.body);
    if (tab === "gratuits") {
      const items = freeGames(j).slice(0, 12);
      const ul = el("ul", { class: "games" });
      for (const g of items) {
        const fin = g.end_date && g.end_date !== "N/A" ? "jusqu'au " + fmtDate(new Date(g.end_date.replace(" ", "T"))) : "";
        ul.append(el("li", {}, httpsOnly(g.thumbnail) ? imgEl(httpsOnly(g.thumbnail), { width: "120", height: "56" }) : el("span"),
          el("span", { class: "g-txt" }, el("a", { href: httpsOnly(g.open_giveaway_url) || httpsOnly(g.gamerpower_url), class: "t", text: String(g.title || "").replace(/ Giveaway$/, "").slice(0, 120) }),
            el("span", { class: "m", text: [String(g.platforms || "").slice(0, 60), g.worth && g.worth !== "N/A" ? "valeur " + g.worth : "", fin].filter(Boolean).join(" · ") }))));
      }
      return box.replaceChildren(...[status(res, nom), items.length ? ul : el("p", { class: "muted", text: "Aucun jeu PC gratuit en cours." }), attrib(tab)].filter(Boolean));
    }
    const ul = el("ul", { class: "deals" }, ...(Array.isArray(j) ? j : []).slice(0, 12).map((d) => dealItem(d, true)));
    return box.replaceChildren(...[status(res, nom), ul, el("p", { class: "muted small", text: "Prix en dollars américains relevés par CheapShark ; le prix final est celui de la boutique." }), attrib(tab)].filter(Boolean));
  }
  const ids = tab === "actus" ? ["actus", "actus2"] : [tab];
  const all = await Promise.all(ids.map((id) => Data.get(id, { force })));
  let items = [];
  for (const [i, res] of all.entries()) if (res.body) items.push(...parseRss(res.body, Data.SOURCES[ids[i]].nom));
  items.sort((a, b) => (b.date || 0) - (a.date || 0));
  items = items.slice(0, 12);
  if (!items.length) return box.replaceChildren(el("p", { class: "muted", text: emptyMsg(all[0]) }));
  const ul = el("ul", { class: "list" });
  for (const x of items) ul.append(el("li", {}, el("a", { class: "t", href: x.lien, text: x.titre }), el("span", { class: "m", text: [x.source, fmtDate(x.date)].filter(Boolean).join(" · ") })));
  box.replaceChildren(...[status(all[0], nom), ul, attrib(tab)].filter(Boolean));
}

// Bons plans du moment : 3 promotions (cache de 6 h), lues seulement quand la rubrique est affichée
async function renderBonsPlans(force = false) {
  const ul = $(".deals-mini"), at = $("#bonsplans .attrib");
  try {
    const res = L.gaming.promos ? await Data.get("promos", { force }) : { etat: "desactive" };
    if (!res.body) return ul.replaceChildren(el("li", { class: "muted", text: emptyMsg(res) }));
    const j = JSON.parse(res.body);
    ul.replaceChildren(...(Array.isArray(j) ? j : []).slice(0, 3).map((d) => dealItem(d)));
    at.replaceChildren("Source : ", el("a", { href: ATTRIB.promos[1], text: "CheapShark" }), " · prix en $");
  } catch (e) {
    console.error("[NoxHub] bons plans", e);
    ul.replaceChildren(el("li", { class: "muted", text: "Contenu illisible pour le moment." }));
  }
}
let dealsSeen = false;
const io = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting) && !dealsSeen) { dealsSeen = true; io.disconnect(); renderBonsPlans(); }
});

function loadAll() {
  if (L.mode === "minimal") return;
  if (L.sections.some((s) => s.on && s.id !== "raccourcis")) loadEditorial();
  if (sectionOn("bonsplans")) { if (!dealsSeen) io.observe($("#bonsplans")); else renderBonsPlans(); }
}

/* ======================= liens : toujours dans un vrai onglet ======================= */

// NoxHub reste en place (onglet permanent) : tout lien s'ouvre dans un nouvel onglet ; Ctrl/clic molette : en
// arrière-plan. Pages Web : sans privilège (principal nul) ; pages internes NoxBrowser : ouverture de confiance.
// Onglet NoxHub permanent : les liens vont dans de vrais onglets. NoxHub affiché comme page de nouvel onglet : le lien
// s'ouvre dans cet onglet (clic molette ou Ctrl : nouvel onglet en arrière-plan).
function isPermanentHub(top) {
  try { return top.gBrowser.getTabForBrowser(window.docShell.chromeEventHandler)?.getAttribute("nox-hub") === "true"; } catch { return true; }
}
function openOut(href, background = false) {
  const top = window.browsingContext.topChromeWindow;
  const where = background ? "tabshifted" : isPermanentHub(top) ? "tab" : "current";
  if (/^chrome:\/\/noxbrowser\/|^about:/.test(href)) top.openTrustedLinkIn(href, where);
  else top.openWebLinkIn(href, where, { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
}
function onLink(e) {
  const a = e.target.closest?.("a[href]");
  if (!a || a.getAttribute("href").startsWith("#") || (e.type === "click" && e.button !== 0) || (e.type === "auxclick" && e.button !== 1)) return;
  e.preventDefault();
  openOut(a.href, e.button === 1 || e.ctrlKey || e.metaKey);
}
document.addEventListener("click", onLink);
document.addEventListener("auxclick", onLink);

/* ======================= mise à jour du navigateur ======================= */

// État local de NoxUpdate (aucune requête) : une ligne discrète quand une nouvelle version est disponible ou prête.
const Update = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxUpdate.sys.mjs");
function showUpdate() {
  const st = Update.status(), d = st.disponible, b = $("#maj");
  b.hidden = !d;
  if (!d) return;
  b.textContent = `NoxBrowser ${d.displayVersion || d.version} ${st.pret ? "est prêt à installer" : "est disponible"}${d.securite ? " (sécurité)" : ""} — ouvrir`;
  b.classList.toggle("securite", !!d.securite);
}
$("#maj").addEventListener("click", () => {
  const btn = window.browsingContext.topChromeWindow.document.getElementById("nox-guard-button");
  if (btn) btn.click(); else location.href = "about:preferences#about";
});
const offUpdate = Update.onChange(() => showUpdate());
window.addEventListener("unload", offUpdate);

/* ======================= recherche ======================= */

$("#search").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = $("#q").value.trim();
  if (!q) return;
  const looksLikeUrl = !/\s/.test(q) && (/^https?:\/\//i.test(q) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(q));
  const target = looksLikeUrl ? safeUrl(q) : null;
  openOut(target || SEARCH_URL + encodeURIComponent(q));
  $("#q").value = "";
});

/* ======================= actualisation ======================= */

// Retour sur l'onglet NoxHub : le contenu publié entre-temps apparaît sans rechargement ni redémarrage
// (fichier éditorial local relu ; sources en ligne seulement si leur cache est périmé).
// NoxHub est une page interne du processus principal : le changement d'onglet ne lui envoie pas toujours
// « visibilitychange ». On écoute donc aussi la sélection d'onglet de la fenêtre (TabSelect), sans minuterie.
function onShown() {
  if (L.mode !== "minimal") loadAll();
  showUpdate();
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) onShown(); });
(() => {
  const top = window.browsingContext.topChromeWindow;
  const tabs = top?.gBrowser?.tabContainer;
  if (!tabs) return;
  const onSelect = () => { if (top.gBrowser.selectedBrowser?.contentWindow === window) onShown(); };
  tabs.addEventListener("TabSelect", onSelect);
  window.addEventListener("unload", () => tabs.removeEventListener("TabSelect", onSelect), { once: true });
})();
// Bouton discret : tout relire maintenant (contenu NoxLab, bons plans) et vérifier les mises à jour.
$("#refresh").addEventListener("click", async (e) => {
  const b = e.currentTarget;
  if (b.disabled) return;
  b.disabled = true;
  try {
    const tasks = [];
    if (L.mode !== "minimal") {
      tasks.push(loadEditorial(true));
      if (dealsSeen && sectionOn("bonsplans")) tasks.push(renderBonsPlans(true));
    }
    tasks.push(Update.check({ manual: true }).catch(() => {}));
    await Promise.all(tasks);
    showUpdate();
    b.title = "Contenus actualisés à " + new Date().toLocaleTimeString("fr-BE", { hour: "2-digit", minute: "2-digit" });
  } finally {
    b.disabled = false;
  }
});

$("#brand").addEventListener("click", (e) => { e.preventDefault(); window.scrollTo(0, 0); });

/* ======================= raccourcis personnels ======================= */

// Les pages chrome:// n'ont pas de localStorage : les raccourcis sont gardés dans une préférence du profil
// (même préférence que NoxHub 1 : les raccourcis existants sont conservés).
const STORE_PREF = "noxbrowser.noxhub.links";
const SEARCH_URL = "https://www.google.com/search?q=";
const DEFAULT_LINKS = [
  { name: "YouTube", url: "https://www.youtube.com/", desc: "" },
  { name: "Twitch", url: "https://www.twitch.tv/", desc: "" },
  { name: "Discord", url: "https://discord.com/app", desc: "" },
  { name: "Steam", url: "https://store.steampowered.com/", desc: "" },
  { name: "GOG", url: "https://www.gog.com/fr/", desc: "" },
  { name: "Reddit", url: "https://www.reddit.com/", desc: "" },
  { name: "Luna", url: "https://luna.amazon.fr/", desc: "Cloud gaming Amazon." },
  { name: "GeForce NOW", url: "https://play.geforcenow.com/", desc: "Cloud gaming NVIDIA." },
  { name: "Xbox Cloud", url: "https://www.xbox.com/fr-FR/play", desc: "Xbox Cloud Gaming." },
];
let storageOk = true;
function load() {
  try {
    const raw = Services.prefs.getStringPref(STORE_PREF, "");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(sanitize).filter(Boolean);
    }
  } catch (e) {
    storageOk = false;
  }
  return DEFAULT_LINKS.map((l) => ({ ...l }));
}
function save() {
  try {
    Services.prefs.setStringPref(STORE_PREF, JSON.stringify(links));
  } catch (e) {
    storageOk = false;
    hint("Enregistrement impossible dans ce profil : les modifications seront perdues à la fermeture.");
  }
}
function sanitize(l) {
  if (!l || typeof l !== "object") return null;
  return { name: String(l.name ?? "").slice(0, 40), url: safeUrl(String(l.url ?? "")) ?? "", desc: String(l.desc ?? "").slice(0, 80) };
}
let links = load();
const tilesEl = $("#tiles");
const tpl = $("#tile-tpl");
function hint(text) {
  const h = $(".edit-bar .hint");
  if (h) h.textContent = text;
}
function render() {
  tilesEl.textContent = "";
  links.forEach((link, i) => {
    const li = tpl.content.firstElementChild.cloneNode(true);
    const a = li.querySelector(".tile-link");
    li.querySelector(".tile-name").textContent = link.name || "Sans nom";
    const logo = link.url && logoFor(link.url), box = li.querySelector(".tile-logo");
    if (logo) box.append(el("img", { src: logo, "aria-hidden": "true", width: "30", height: "30" }));
    else { box.textContent = (link.name || "?").trim().charAt(0).toUpperCase(); box.classList.add("mono"); }
    a.title = link.desc || (link.url ? new URL(link.url).host.replace(/^www\./, "") : "");
    if (link.url) a.href = link.url;
    else { li.classList.add("unset"); a.removeAttribute("href"); }
    const fName = li.querySelector(".f-name"), fUrl = li.querySelector(".f-url"), fDesc = li.querySelector(".f-desc");
    fName.value = link.name; fUrl.value = link.url; fDesc.value = link.desc;
    fName.addEventListener("change", () => { links[i].name = fName.value.slice(0, 40); save(); });
    fDesc.addEventListener("change", () => { links[i].desc = fDesc.value.slice(0, 80); save(); });
    fUrl.addEventListener("change", () => {
      const u = safeUrl(fUrl.value);
      fUrl.setAttribute("aria-invalid", u === null ? "true" : "false");
      if (u !== null) { links[i].url = u; save(); }
    });
    li.querySelector(".up").addEventListener("click", () => move(i, -1));
    li.querySelector(".down").addEventListener("click", () => move(i, 1));
    li.querySelector(".del").addEventListener("click", () => { links.splice(i, 1); save(); render(); });
    tilesEl.append(li);
  });
  // Dernière tuile : « Ajouter » (ouvre la modification des raccourcis)
  const add = el("li", { class: "tile tile-add" }, el("button", { type: "button", class: "tile-link", id: "edit", "aria-pressed": String(document.body.classList.contains("editing")) },
    el("span", { class: "tile-logo plus", "aria-hidden": "true", text: "+" }), el("span", { class: "tile-name", text: document.body.classList.contains("editing") ? "Terminer" : "Ajouter" })));
  add.firstChild.addEventListener("click", () => setEditing(!document.body.classList.contains("editing")));
  tilesEl.append(add);
}
function setEditing(on) {
  document.body.classList.toggle("editing", on);
  $("#edit-bar").hidden = !on;
  render();
}
function move(i, d) {
  const j = i + d;
  if (j < 0 || j >= links.length) return;
  [links[i], links[j]] = [links[j], links[i]];
  save();
  render();
}
$("#edit-done").addEventListener("click", () => setEditing(false));
$("#add").addEventListener("click", () => {
  links.push({ name: "Nouveau raccourci", url: "", desc: "" });
  save();
  render();
  tilesEl.querySelector(".tile:nth-last-child(2) .f-name")?.select();
});
$("#reset").addEventListener("click", () => {
  if (!confirm("Remettre les raccourcis par défaut ?")) return;
  links = DEFAULT_LINKS.map((l) => ({ ...l }));
  save();
  render();
});

/* ======================= réglages ======================= */

const NAMES = { raccourcis: "Accès rapides", une: "À la une", categories: "Jouer moins cher · Nostalgie · Gaming alternatif", chroniques: "Les chroniques du joueur",
  bonsplans: "Bons plans du moment", hier: "Hier et aujourd'hui", nlcard: "Carte NoxLabel", labo: "Le laboratoire NoxLab", sites: "Nos univers sur le Web",
  noxius: "L'univers Noxius", bientot: "Bientôt sur NoxLab" };
const CNAMES = { main: "Colonne principale", side: "Colonne de droite", bas: "Suite de la page" };
const GNAMES = { gratuits: "Jeux gratuits (GamerPower)", promos: "Promotions (CheapShark)", actus: "Actualités (jeuxvideo.com, Gamekult)", rpg: "MMORPG (MMORPG.com)", tech: "Mods et graphismes (DSOGaming)", calendrier: "Sorties à suivre (NoxLab)" };
function fillSettings() {
  const d = $("#settings");
  $$('input[name="mode"]', d).forEach((r) => { r.checked = r.value === L.mode; });
  const { fond, accent } = look();
  $$('input[name="fond"]', d).forEach((r) => { r.checked = r.value === fond; });
  const fav = String(Services.prefs.getIntPref("noxbrowser.layout.bookmarksBarSize", 0));
  $$('input[name="favoris"]', d).forEach((r) => { r.checked = r.value === fav; });
  IOUtils.exists(FOND_FILE()).then((x) => { $("#set-fond-info").textContent = x ? "Image personnelle enregistrée dans ce profil." : ""; });
  const acc = $("#set-accents");
  acc.textContent = "";
  for (const c of ACCENTS) {
    const b = el("button", { type: "button", class: "swatch", role: "radio", "aria-checked": String((accent || ACCENTS[0]).toLowerCase() === c.toLowerCase()), title: c });
    b.style.background = c;
    b.addEventListener("click", () => { Services.prefs.setStringPref("noxbrowser.noxhub.accent", c === ACCENTS[0] ? "" : c); applyLook(); fillSettings(); });
    acc.append(b);
  }
  const ol = $("#set-sections");
  ol.textContent = "";
  for (const col of ["main", "side", "bas"]) {
    const ids = L.sections.filter((s) => Data.COLONNE[s.id] === col);
    ol.append(el("li", { class: "col-name", text: CNAMES[col] }));
    ids.forEach((s, n) => {
      const cb = el("input", { type: "checkbox" });
      cb.checked = s.on;
      cb.addEventListener("change", () => { s.on = cb.checked; saveLayout(); });
      const mv = (k) => {
        const j = L.sections.indexOf(ids[n + k]), i = L.sections.indexOf(s);
        [L.sections[i], L.sections[j]] = [L.sections[j], L.sections[i]];
        saveLayout(); fillSettings();
      };
      const up = el("button", { type: "button", class: "ghost", "aria-label": "Monter " + NAMES[s.id], text: "↑" });
      const down = el("button", { type: "button", class: "ghost", "aria-label": "Descendre " + NAMES[s.id], text: "↓" });
      up.disabled = n === 0;
      down.disabled = n === ids.length - 1;
      up.addEventListener("click", () => mv(-1));
      down.addEventListener("click", () => mv(1));
      ol.append(el("li", {}, el("label", {}, cb, " " + NAMES[s.id]), el("span", { class: "mv" }, up, down)));
    });
  }
  const mus = $("#set-musique");
  mus.textContent = "";
  const actifs = Data.musicPanels();
  for (const m of Data.MUSIQUE) {
    const cb = el("input", { type: "checkbox" });
    cb.checked = actifs.includes(m.id);
    cb.addEventListener("change", () => Data.setMusicPanel(m.id, cb.checked));
    mus.append(el("label", { class: "mus" }, cb, el("img", { src: LOGO_DIR + m.icone + ".svg", alt: "", width: "24", height: "24" }), " " + m.nom));
  }
  const g = $("#set-gaming");
  g.textContent = "";
  for (const k of Object.keys(L.gaming)) {
    const cb = el("input", { type: "checkbox" });
    cb.checked = L.gaming[k];
    cb.addEventListener("change", () => { L.gaming[k] = cb.checked; saveLayout(); });
    g.append(el("label", {}, cb, " " + GNAMES[k]));
  }
  $("#set-online").checked = Data.online();
  const st = Data.stats;
  $("#set-cache").textContent = `Cette session : ${st.requetes} requête(s), ${Math.round(st.octets / 1024)} Ko reçus, ${st.depuisCache} lecture(s) depuis le cache.`;
}
$("#settings-open").addEventListener("click", () => { fillSettings(); $("#settings").showModal(); });
$$('#settings input[name="mode"]').forEach((r) => r.addEventListener("change", () => { L.mode = r.value; saveLayout(); }));
// 0.8.5 : taille de la barre de favoris (appliquée par NoxLayout dans toutes les fenêtres)
$$('#settings input[name="favoris"]').forEach((r) => r.addEventListener("change", () => {
  Services.prefs.setIntPref("noxbrowser.layout.bookmarksBarSize", Number(r.value));
}));
$$('#settings input[name="fond"]').forEach((r) => r.addEventListener("change", async () => {
  if (r.value === "perso" && !(await IOUtils.exists(FOND_FILE()))) { $("#set-fond-fichier").click(); return; }
  Services.prefs.setStringPref("noxbrowser.noxhub.fond", r.value);
  applyLook();
}));
$("#set-fond-choisir").addEventListener("click", () => $("#set-fond-fichier").click());
// Image personnelle : copiée dans le profil (8 Mo au plus), jamais envoyée sur Internet
$("#set-fond-fichier").addEventListener("change", async (e) => {
  const f = e.target.files?.[0];
  e.target.value = "";
  if (!f) return fillSettings();
  if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size > 8 * 1024 * 1024) { $("#set-fond-info").textContent = "Image JPEG, PNG ou WebP de 8 Mo au plus."; return; }
  await IOUtils.write(FOND_FILE(), new Uint8Array(await f.arrayBuffer()), { tmpPath: FOND_FILE() + ".tmp" });
  if (persoURL) URL.revokeObjectURL(persoURL);
  persoURL = null;
  Services.prefs.setStringPref("noxbrowser.noxhub.fond", "perso");
  await applyLook();
  fillSettings();
});
$("#set-online").addEventListener("change", (e) => { Services.prefs.setBoolPref("noxbrowser.noxhub.online", e.target.checked); loadAll(); });
$("#set-clear").addEventListener("click", async () => { await Data.clearCache(); fillSettings(); });
$("#set-reset").addEventListener("click", () => { L = structuredClone(Data.DEFAULT_LAYOUT); saveLayout(); fillSettings(); });

/* ======================= démarrage ======================= */

applyLayout();
render();
showUpdate();
if (!storageOk) hint("Préférences du profil inaccessibles : les raccourcis par défaut sont affichés.");
loadAll();

// NB-05e : état NoxGuard en une ligne (même couleur que l'icône de la barre d'outils), sans bandeau d'alertes.
(async () => {
  try {
    const NoxGuard = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxGuard.sys.mjs");
    const lv = await NoxGuard.level();
    const a = document.getElementById("guard");
    const points = lv.alertes.filter((x) => x.niveau !== "info").map((x) => x.titre);
    a.className = "guard " + lv.niveau;
    // 0.8.4 : la protection Google facultative non configurée ne change pas la couleur, mais reste signalée
    if (!points.length && lv.alertes.some((x) => x.id === "google-sb")) points.push("protection Google facultative non configurée");
    a.textContent = "NoxGuard : " + lv.titre + (points.length ? " — " + points.join(", ") : "");
    a.hidden = false;
  } catch (e) {
    console.error("[NoxHub] NoxGuard", e);
  }
})();

// NB-05d : importation des données après le démarrage, par l'assistant natif de Firefox.
(() => {
  const PREF = "noxbrowser.import.offer";
  const box = document.getElementById("import");
  if (!Services.prefs.getBoolPref(PREF, true)) return;
  box.hidden = false;
  document.getElementById("import-go").addEventListener("click", () => {
    try {
      const { MigrationUtils } = ChromeUtils.importESModule("moz-src:///browser/components/migration/MigrationUtils.sys.mjs");
      const win = window.browsingContext.topChromeWindow;
      MigrationUtils.showMigrationWizard(win, { entrypoint: MigrationUtils.MIGRATION_ENTRYPOINTS.NEWTAB });
    } catch (e) {
      console.error("[NoxHub] importation", e);
      location.href = "about:preferences#general";
    }
  });
  document.getElementById("import-later").addEventListener("click", () => { box.hidden = true; });
  document.getElementById("import-never").addEventListener("click", () => {
    Services.prefs.setBoolPref(PREF, false);
    box.hidden = true;
  });
})();
