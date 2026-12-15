// SPDX-License-Identifier: MPL-2.0
/**
 * NoxAbout (NB-06b) : Paramètres → À propos de NoxBrowser.
 *
 * Firefox 162 affiche dans cette rubrique son propre système de mise à jour (groupe « updates » de about:preferences) :
 * il est désactivé par la politique de NoxBrowser (DisableAppUpdate, les mises à jour de Mozilla ne doivent pas
 * remplacer NoxBrowser) et annonçait donc « Mises à jour désactivées par votre organisation », avec la version et
 * les notes de Firefox. Ce groupe est masqué (pas réactivé) et remplacé par NoxUpdate :
 *   version de NoxBrowser, moteur Gecko réellement exécuté (et conformité avec la construction), interface,
 *   recherche, téléchargement et installation avec progression, notes de version, historique des versions,
 *   dernière vérification, retour arrière sécurisé (garde du profil, voir NoxUpdate.rollback).
 * La lettre d'information de Mozilla (inscription à la newsletter Firefox) est masquée : elle ne concerne pas
 * NoxBrowser. L'aide de Firefox reste accessible (elle s'applique au moteur).
 * La page est privilégiée (processus principal) : le module y insère ses éléments directement, sans privilège de plus.
 */
const NoxUpdate = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxUpdate.sys.mjs");
const HTML = "http://www.w3.org/1999/xhtml";
const CARD_ID = "nox-update-card";
let started = false;

const CSS = `
setting-group[groupid="updates"], setting-group[groupid="newsletter"], setting-group[groupid="mozillaNewsletter"] { display: none !important; }
#${CARD_ID} { display: block; margin-block: 0 24px; padding: 16px 20px; border: 1px solid var(--border-color-card, var(--in-content-box-border-color, #8885));
  border-radius: 8px; background: var(--background-color-box, var(--in-content-box-background, transparent)); color: var(--text-color, inherit); font: menu; font-size: 1em; }
#${CARD_ID} h3 { margin: 0 0 4px; font-size: 1.15em; font-weight: 600; }
#${CARD_ID} .nx-sub { margin: 0 0 12px; opacity: .8; }
#${CARD_ID} dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0 0 12px; }
#${CARD_ID} dt { opacity: .75; }
#${CARD_ID} dd { margin: 0; }
#${CARD_ID} .nx-ok { color: var(--icon-color-success, #2ac3a2); }
#${CARD_ID} .nx-warn { color: var(--icon-color-warning, #ffa436); }
#${CARD_ID} .nx-err { color: var(--icon-color-critical, #e22850); }
#${CARD_ID} .nx-status { margin: 8px 0; font-weight: 600; }
#${CARD_ID} .nx-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin: 8px 0 12px; }
#${CARD_ID} button { font: inherit; padding: 6px 14px; border-radius: 4px; border: 1px solid var(--button-border-color, #8886);
  background: var(--button-background-color, ButtonFace); color: var(--button-text-color, ButtonText); cursor: pointer; }
#${CARD_ID} button.primary { background: var(--button-background-color-primary, AccentColor); color: var(--button-text-color-primary, AccentColorText); border-color: transparent; }
#${CARD_ID} button:disabled { opacity: .5; cursor: default; }
#${CARD_ID} progress { width: 220px; }
#${CARD_ID} details { margin: 8px 0; }
#${CARD_ID} summary { cursor: pointer; font-weight: 600; }
#${CARD_ID} .nx-notes { white-space: pre-wrap; margin: 6px 0; line-height: 1.4; }
#${CARD_ID} .nx-hist h4 { margin: 10px 0 2px; font-size: 1em; }
#${CARD_ID} .nx-hist ul { margin: 2px 0 6px; padding-inline-start: 20px; }
#${CARD_ID} .nx-small { font-size: .9em; opacity: .75; }
#${CARD_ID} .nx-msg { margin-top: 6px; }
#${CARD_ID} .nx-busy::before { content: ""; display: inline-block; width: 10px; height: 10px; margin-inline-end: 8px; vertical-align: -1px; border-radius: 50%;
  border: 2px solid currentColor; border-top-color: transparent; animation: nx-spin .8s linear infinite; }
@keyframes nx-spin { to { transform: rotate(360deg); } }
`;

const fmt = (iso) => (iso ? new Date(iso).toLocaleString("fr-FR", { dateStyle: "long", timeStyle: "short" }) : "jamais");

function el(doc, tag, attrs = {}, ...kids) {
  const e = doc.createElementNS(HTML, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

function maintenanceText(mt) {
  const c = mt.correctif || {};
  const etat = mt.intervention ? `intervention requise : ${String(mt.intervention.raison || "").replace(/\.+$/, "")} (rapport : ${mt.intervention.rapport || "_work/maintenance/rapports"})`
    : c.etat === "en-preparation" ? `correctif en préparation (moteur Firefox ${c.cible}, construction et tests automatiques)`
    : c.etat === "differe" ? `correctif Firefox ${c.cible} différé : ${c.raison || "PC occupé"}`
    : mt.moteur?.etat === "a-jour" ? `moteur Firefox ${mt.moteur.publie} : à jour` : `moteur publié Firefox ${mt.moteur?.publie} (dernière : ${mt.moteur?.derniereFirefox})`;
  return `dernière vérification ${fmt(mt.derniereReussite || mt.derniereVerification)}, prochaine vers ${fmt(mt.prochaineVerification)} — ${etat}.`;
}

async function render(card) {
  const doc = card.ownerDocument;
  const win = doc.defaultView;
  const st = NoxUpdate.status();
  const cur = await NoxUpdate.currentRelease();
  const prev = await NoxUpdate.previousRelease().catch(() => null);
  const msg = card.querySelector(".nx-msg")?.textContent || "";

  const eng = cur.moteur;
  const conforme = !eng.declare || (eng.declare.firefox === eng.firefox && (!eng.declare.buildID || eng.declare.buildID === eng.geckoBuildID));
  const engineDd = el(doc, "dd", {},
    `Firefox ${eng.firefox} (Gecko, build ${eng.geckoBuildID})` + (eng.declare?.signataire ? ` — binaires officiels de Mozilla` : ""), " ",
    el(doc, "span", { class: conforme ? "nx-ok" : "nx-err", text: conforme ? "✓ moteur exécuté conforme à la construction"
      : `⚠ moteur exécuté différent de celui de la construction (Firefox ${eng.declare.firefox}, build ${eng.declare.buildID})` }));

  const dl = el(doc, "dl", {},
    el(doc, "dt", { text: "Version" }), el(doc, "dd", { text: `NoxBrowser ${cur.displayVersion || cur.version} (canal ${cur.canal || "alpha"}) · build ${cur.build}` }),
    el(doc, "dt", { text: "Moteur" }), engineDd,
    cur.interface ? el(doc, "dt", { text: "Interface" }) : null,
    cur.interface ? el(doc, "dd", { text: `${cur.interface.nom} ${cur.interface.version} (sources, MPL 2.0)` }) : null,
    el(doc, "dt", { text: "Dernière vérification" }),
    el(doc, "dd", { text: fmt(st.derniereVerification) + (st.dernierResultat?.message ? ` — ${st.dernierResultat.message}` : "") }),
    // NB-09 : maintenance automatique (veille toutes les 4 h, correctif construit et testé automatiquement)
    st.maintenance ? el(doc, "dt", { text: "Maintenance" }) : null,
    st.maintenance ? el(doc, "dd", { id: "nox-update-maintenance", class: st.maintenance.intervention ? "nx-warn" : "",
      text: maintenanceText(st.maintenance) }) : null,
    el(doc, "dt", { text: "Source" }),
    el(doc, "dd", { class: "nx-small", text: st.source ? (st.source.startsWith("file:") ? "dépôt local sur ce PC (mises à jour signées NoxLab)" : st.source) : "aucune source configurée" }));

  // État et actions
  const d = st.disponible;
  let statusText, statusClass = "";
  if (!st.installation?.empaquetee) statusText = "Version de développement : mises à jour gérées à part.";
  else if (st.operation === "telechargement") statusText = `Téléchargement de NoxBrowser ${d?.displayVersion ?? ""} : ${st.progression ?? 0} %` +
    (st.octets ? ` (${Math.round(st.octets.recus / 1048576)} / ${Math.round(st.octets.total / 1048576)} Mo)` : "");
  else if (st.operation) statusText = st.etape; // NB-06f : vérification, contrôle d'intégrité, préparation, installation
  else if (d && st.pret === d.version) { statusText = `NoxBrowser ${d.displayVersion} est prêt à être installé${d.securite ? " (mise à jour de sécurité)" : ""}.`; statusClass = d.securite ? "nx-warn" : ""; }
  else if (d) { statusText = `NoxBrowser ${d.displayVersion} est disponible${d.securite ? " (mise à jour de sécurité)" : ""}.`; statusClass = d.securite ? "nx-warn" : ""; }
  else if (st.erreur) { statusText = st.erreur.connexion ? "Erreur de connexion : serveur de mises à jour injoignable. " + st.erreur.texte.replace(/^.*?:\s*/, "") : st.erreur.texte; statusClass = "nx-err"; }
  else if (st.derniereVerification) { statusText = `NoxBrowser ${cur.displayVersion} est à jour.`; statusClass = "nx-ok"; }
  else statusText = "Aucune vérification effectuée pour l'instant.";
  if (st.echec) { statusText += ` Dernière mise à jour (${st.echec.version}) annulée : ${st.echec.raison} ; version précédente restaurée automatiquement.`; }

  const out = el(doc, "div", { class: "nx-msg", text: msg });
  const run = (b, fn) => b.addEventListener("click", async () => {
    for (const x of card.querySelectorAll("button")) x.disabled = true;
    try { out.textContent = (await fn()) || ""; } catch (e) { out.textContent = String(e.message || e); }
    render(card).catch((e) => console.error("[NoxAbout]", e));
  });
  const actions = el(doc, "div", { class: "nx-actions" });
  const busy = !!st.operation || st.verificationEnCours;
  const bCheck = el(doc, "button", { id: "nox-update-check", text: "Rechercher des mises à jour" });
  bCheck.disabled = busy || !st.installation?.empaquetee;
  run(bCheck, async () => (await NoxUpdate.check({ manual: true })).message);
  actions.append(bCheck);
  if (d && st.pret !== d.version && st.operation !== "telechargement") {
    const b = el(doc, "button", { id: "nox-update-download", class: "primary", text: `Télécharger NoxBrowser ${d.displayVersion}` });
    b.disabled = busy;
    run(b, async () => { await NoxUpdate.download(); return "Téléchargement terminé : taille et empreinte SHA-256 conformes au manifeste signé."; });
    actions.append(b);
  }
  if (d && st.pret === d.version) {
    const b = el(doc, "button", { id: "nox-update-install", class: "primary", text: "Installer et redémarrer" });
    b.disabled = busy;
    run(b, () => NoxUpdate.install());
    actions.append(b);
  }
  if (st.operation === "telechargement") {
    const p = el(doc, "progress", { max: "100" });
    p.value = st.progression ?? 0;
    actions.append(p);
  }

  // Notes de version
  const notes = el(doc, "details", { open: "" },
    el(doc, "summary", { text: d ? `Notes de version de NoxBrowser ${d.displayVersion}` : `Notes de version de NoxBrowser ${cur.displayVersion}` }),
    el(doc, "div", { class: "nx-notes", text: (d ? (d.securite ? "Mise à jour de sécurité. " : "") + (d.notes || "") + (d.moteur?.firefox ? ` Moteur : Firefox ${d.moteur.firefox}.` : "") : cur.notes) || "Pas de notes pour cette version." }));
  if (!d) notes.removeAttribute("open");

  // Historique des versions (publiées) et des installations sur ce profil
  const hist = el(doc, "div", { class: "nx-hist" });
  for (const h of cur.historique) {
    hist.append(el(doc, "h4", { text: h.titre }));
    if (h.intro) hist.append(el(doc, "div", { class: "nx-small", text: h.intro }));
    const ul = el(doc, "ul");
    for (const p of h.points) ul.append(el(doc, "li", { text: p }));
    if (h.points.length) hist.append(ul);
  }
  if (st.historique?.length) {
    hist.append(el(doc, "h4", { text: "Sur ce profil" }));
    const ul = el(doc, "ul");
    for (const h of [...st.historique].reverse()) ul.append(el(doc, "li", { text: `${fmt(h.date)} : ${h.type === "retour-arriere" ? "retour arrière" : "mise à jour"} ${h.de} → ${h.vers}` }));
    hist.append(ul);
  }
  const history = el(doc, "details", {}, el(doc, "summary", { text: "Historique des versions" }), hist);

  // Retour arrière sécurisé
  const back = el(doc, "details", {}, el(doc, "summary", { text: "Retour arrière sécurisé" }));
  if (prev) {
    const older = prev.firefox && Number(String(prev.firefox).split(".")[0]) < Number(String(eng.firefox).split(".")[0]);
    back.append(el(doc, "p", { text: `Version conservée : NoxBrowser ${prev.displayVersion}${prev.firefox ? ` (moteur Firefox ${prev.firefox})` : ""}. ` +
      "Le retour arrière ferme NoxBrowser, restaure cette version et rouvre NoxBrowser sur le même profil. " +
      (older ? "Son moteur est plus ancien : votre profil ne sera pas rouvert tel quel (risque d'incompatibilité) ; il sera remplacé par la copie faite avant la mise à jour, avec votre accord. Le profil actuel est gardé à côté, rien n'est supprimé."
        : "Le moteur est de la même génération : le profil est rouvert tel quel.") }));
    const b = el(doc, "button", { id: "nox-update-rollback", text: `Revenir à NoxBrowser ${prev.displayVersion}…` });
    b.disabled = busy;
    run(b, async () => {
      // Tests uniquement (profils de test) : confirmation automatique, comme les autres préférences « test » de NoxUpdate
      const ok = Services.prefs.getBoolPref("noxbrowser.update.test.confirmRollback", false) || Services.prompt.confirmEx(win, "Retour arrière", `Revenir à NoxBrowser ${prev.displayVersion} ?\n\nNoxBrowser va se fermer puis redémarrer.` +
        (older ? "\n\nLe moteur de cette version est plus ancien : l'outil de retour arrière vous demandera l'accord pour restaurer la copie du profil faite avant la mise à jour." : ""),
        Services.prompt.STD_YES_NO_BUTTONS, null, null, null, null, {}) === 0;
      return ok ? NoxUpdate.rollback() : "Retour arrière annulé.";
    });
    back.append(el(doc, "div", { class: "nx-actions" }, b));
  } else {
    back.append(el(doc, "p", { text: "Aucune version précédente n'est conservée (première installation de cette version)." }));
  }

  card.replaceChildren(
    el(doc, "style", { text: CSS }),
    el(doc, "h3", { text: "NoxBrowser et ses mises à jour (NoxUpdate)" }),
    el(doc, "p", { class: "nx-sub", text: "Mises à jour signées par NoxLab, vérifiées (signature et empreinte) avant installation. Le système de mise à jour de Firefox est désactivé : il remplacerait NoxBrowser par Firefox." }),
    dl, el(doc, "div", { class: "nx-status " + statusClass + (st.operation && st.operation !== "telechargement" ? " nx-busy" : ""), text: statusText }), actions, out, notes, history, back);
}

function attach(doc) {
  const place = () => {
    const group = doc.querySelector('setting-group[groupid="updates"]');
    if (!group || doc.getElementById(CARD_ID)) return !!group;
    const card = el(doc, "div", { id: CARD_ID });
    group.before(card);
    render(card).catch((e) => console.error("[NoxAbout]", e));
    const off = NoxUpdate.onChange(() => { if (card.isConnected) render(card).catch(() => {}); });
    doc.defaultView.addEventListener("unload", off, { once: true });
    return true;
  };
  // Style posé tout de suite : le groupe natif n'apparaît jamais, même un instant
  doc.documentElement.append(el(doc, "style", { text: CSS }));
  if (place()) return;
  const mo = new doc.defaultView.MutationObserver(() => { if (place()) mo.disconnect(); });
  mo.observe(doc.documentElement, { childList: true, subtree: true });
  doc.defaultView.addEventListener("unload", () => mo.disconnect(), { once: true });
}

const observer = {
  observe(doc) {
    try {
      const uri = doc?.documentURI || "";
      if (!/^about:(preferences|settings)/.test(uri) || !doc.defaultView) return;
      doc.defaultView.addEventListener("DOMContentLoaded", () => {
        try { attach(doc); } catch (e) { console.error("[NoxAbout]", e); }
      }, { once: true });
    } catch (e) { console.error("[NoxAbout]", e); }
  },
};

export function start() {
  if (started) return;
  started = true;
  Services.obs.addObserver(observer, "document-element-inserted");
}
