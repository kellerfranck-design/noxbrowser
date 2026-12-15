// SPDX-License-Identifier: MPL-2.0
/**
 * NoxGuard, interface (NB-05e) : une seule icône discrète dans la barre d'outils, un seul panneau.
 *
 * - Icône (bouclier) : vert = protections opérationnelles, orange = protection partielle, rouge = problème critique.
 * - Panneau : état global, alertes classées (rouge, orange, information) avec leur explication et l'action
 *   utile (mettre à jour les listes, vérifier, télécharger ou installer une mise à jour NoxUpdate), lien vers le
 *   détail dans NoxControl. Remplace les barres de notification répétées et le bandeau de NoxHub.
 * - Bouton déplaçable ou retirable comme tout bouton (Personnaliser la barre d'outils) ; retiré, l'état reste
 *   dans NoxControl et une alerte rouge nouvelle ouvre toujours une barre (une seule fois, voir NoxGuard.notify).
 */
const { CustomizableUI } = ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs");
const NoxGuard = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxGuard.sys.mjs");
const NoxUpdate = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxUpdate.sys.mjs");

const WIDGET_ID = "nox-guard-button";
const VIEW_ID = "nox-guard-view";
const CSS = "chrome://noxbrowser/content/noxguard/noxguard.css";
const HTML = "http://www.w3.org/1999/xhtml";
let current = { niveau: "vert", titre: "Protections : vérification…", alertes: [] };
let created = false;

/* NB-06f : vérification manuelle partagée par toutes les fenêtres (un seul « Vérifier maintenant » à la fois),
   conservée si le panneau est fermé puis rouvert ; le panneau ouvert se met à jour en direct. */
let uiError = null; // erreur de la dernière action du panneau (Télécharger, Installer)
let manual = null; // { debut, enCours, resultat?: { date, veille, maj } }
const uiListeners = new Set();
function uiChanged() { for (const fn of uiListeners) { try { fn(); } catch (e) { console.error("[NoxGuard] panneau", e); } } }

export function manualCheck() {
  if (manual?.enCours) return manual.promise;
  manual = { debut: Date.now(), enCours: true };
  uiChanged();
  // Veille de sécurité (NoxGuard) et NoxUpdate en parallèle ; NoxUpdate ne lance jamais deux vérifications
  const p = Promise.allSettled([NoxGuard.checkUpdates({ manual: true }), NoxUpdate.check({ manual: true })]).then(([g, u]) => {
    const veille = g.status === "fulfilled" ? g.value : { ok: false, message: String(g.reason?.message || g.reason) };
    const maj = u.status === "fulfilled" ? u.value : { etat: "echec", message: String(u.reason?.message || u.reason) };
    manual = { debut: manual.debut, enCours: false, resultat: { date: Date.now(), veille, maj } };
    NoxGuard.refresh();
    uiChanged();
    return manual.resultat;
  });
  manual.promise = p;
  return p;
}

const fmtMo = (n) => (n / 1048576).toLocaleString("fr-FR", { maximumFractionDigits: 0 });
const hhmm = (t) => new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

/** Carte « Mises à jour » du panneau : état courant de NoxUpdate et de la vérification manuelle. */
function updateCard(doc) {
  const st = NoxUpdate.status();
  const card = el(doc, "div", "nox-g-update");
  card.id = "nox-g-update";
  const line = el(doc, "div", "nox-g-uline");
  const text = el(doc, "div", "nox-g-utext");
  const actions = el(doc, "div", "nox-g-actions");
  const d = st.disponible;
  const spin = () => line.append(el(doc, "span", "nox-g-spinner"));
  const btn = (label, fn, primary) => {
    const b = el(doc, "button", primary ? "primary" : "", label);
    b.addEventListener("click", async () => {
      for (const x of card.querySelectorAll("button")) x.disabled = true;
      uiError = null;
      try { await fn(); } catch (e) { uiError = String(e.message || e); }
      refreshCards();
    });
    return b;
  };
  let etat;
  if (!st.installation?.empaquetee) { etat = "dev"; text.textContent = "Version de développement : mises à jour gérées à part."; }
  else if (st.operation === "telechargement") {
    etat = "telechargement";
    const o = st.octets;
    text.textContent = `Téléchargement de NoxBrowser ${d?.displayVersion ?? ""} : ${st.progression ?? 0} %` + (o ? ` (${fmtMo(o.recus)} / ${fmtMo(o.total)} Mo)` : "");
    const p = el(doc, "progress", "nox-g-progress"); p.max = 100; p.value = st.progression ?? 0;
    card.append(line, p);
  } else if (st.operation) { etat = st.operation; spin(); text.textContent = st.etape; }
  else if (manual?.enCours || st.verificationEnCours) { etat = "verification"; spin(); text.textContent = "Recherche de mises à jour…"; }
  else if (d && st.pret === d.version) {
    etat = "pret";
    text.textContent = `NoxBrowser ${d.displayVersion} est prêt à être installé : signature et empreinte vérifiées.`;
    actions.append(btn("Installer et redémarrer", () => NoxUpdate.install(), true));
  } else if (d) {
    etat = "disponible";
    text.textContent = `NoxBrowser ${d.displayVersion} est disponible${d.securite ? " (correctifs de sécurité)" : ""}.`;
    actions.append(btn("Télécharger", () => NoxUpdate.download(), true));
  } else if (st.erreur) {
    etat = "erreur";
    text.textContent = st.erreur.connexion ? "Erreur de connexion : serveur de mises à jour injoignable." : st.erreur.texte;
  } else if (st.derniereVerification) {
    etat = "a-jour";
    text.textContent = `NoxBrowser ${NoxGuard.embedded().noxbrowser} est à jour (vérifié à ${hhmm(st.derniereVerification)}).`;
  } else { etat = "inconnu"; text.textContent = "Mises à jour : pas encore vérifiées."; }
  if (uiError && !st.operation) text.textContent += " " + uiError;
  card.dataset.etat = etat;
  line.prepend(el(doc, "span", "nox-g-dot " + ({ "a-jour": "vert", erreur: "rouge", disponible: d?.securite ? "rouge" : "orange", pret: "orange" }[etat] ?? "")));
  line.append(text);
  if (!card.contains(line)) card.prepend(line);
  if (manual?.resultat && !manual.enCours && Date.now() - manual.resultat.date < 10 * 60000) {
    const v = manual.resultat.veille;
    card.append(el(doc, "div", "nox-g-text", (v.ok ? "Veille de sécurité vérifiée" : "Veille de sécurité : " + (v.message || "vérification impossible")) + ` (${hhmm(manual.resultat.date)}).`));
  }
  // NB-09 : maintenance automatique, en une ligne discrète (rien si ce dépôt n'en publie pas)
  const mt = st.maintenance;
  if (mt?.derniereVerification) {
    const jour = (x) => { const t = new Date(x); return isNaN(t) ? "?" : t.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); };
    const c = mt.correctif || {};
    const moteur = mt.intervention ? "intervention requise — " + String(mt.intervention.raison || "").replace(/\.+$/, "")
      : c.etat === "en-preparation" ? `correctif en préparation (Firefox ${c.cible})`
      : c.etat === "differe" ? `correctif Firefox ${c.cible} différé (${c.raison || "PC occupé"})`
      : c.etat === "publie" && d ? `mise à jour disponible (Firefox ${c.cible})`
      : mt.moteur?.etat === "a-jour" ? `moteur Firefox ${mt.moteur.publie} à jour`
      : mt.moteur?.etat ? `moteur Firefox ${mt.moteur.publie} (dernière : ${mt.moteur.derniereFirefox})` : "";
    const m = el(doc, "div", "nox-g-text", `Maintenance automatique : vérifiée le ${jour(mt.derniereReussite || mt.derniereVerification)}, prochaine vers ${jour(mt.prochaineVerification)}${moteur ? " ; " + moteur : ""}.`);
    m.id = "nox-g-maintenance";
    if (mt.intervention) m.dataset.etat = "intervention";
    card.append(m);
  }
  if (actions.childNodes.length) card.append(actions);
  return card;
}

/** Bouton « Vérifier maintenant » : désactivé avec animation pendant toute vérification. */
function checkButton(doc) {
  const busy = manual?.enCours || NoxUpdate.status().verificationEnCours || !!NoxUpdate.status().operation;
  const b = el(doc, "button", "nox-g-check" + (busy ? " busy" : ""));
  b.id = "nox-g-check";
  if (busy) b.append(el(doc, "span", "nox-g-spinner"));
  b.append(doc.createTextNode(manual?.enCours ? "Vérification…" : "Vérifier maintenant"));
  b.disabled = busy;
  b.addEventListener("click", () => { uiError = null; manualCheck(); });
  return b;
}

/** Remplace la carte et le bouton dans tous les panneaux ouverts (sans tout redessiner). */
function refreshCards() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const view = win.document.getElementById(VIEW_ID);
    if (!view) continue;
    const doc = view.ownerDocument;
    view.querySelector("#nox-g-update")?.replaceWith(updateCard(doc));
    view.querySelector("#nox-g-check")?.replaceWith(checkButton(doc));
  }
}

function paint(node) {
  node.setAttribute("nox-level", current.niveau);
  const n = current.alertes.filter((a) => a.niveau !== "info").length;
  // NB-11 : nouvelle version de NoxBrowser détectée automatiquement -> pastille sur l'icône (sans fenêtre ni bandeau)
  let maj = "";
  try {
    const st = NoxUpdate.status(), d = st.disponible;
    if (d) {
      node.setAttribute("nox-maj", d.securite ? "securite" : st.pret ? "pret" : "disponible");
      maj = ` — NoxBrowser ${d.displayVersion || d.version} ${st.pret ? "prêt à installer" : "disponible"}`;
    } else node.removeAttribute("nox-maj");
  } catch {}
  node.setAttribute("tooltiptext", `NoxGuard : ${current.titre}` + (n ? ` (${n} point${n > 1 ? "s" : ""} à voir)` : "") + maj);
}
function paintAll() {
  for (const inst of CustomizableUI.getWidget(WIDGET_ID)?.instances ?? []) { if (inst.node) paint(inst.node); }
}

function el(doc, tag, cls, text) {
  const e = doc.createElementNS(HTML, tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

async function render(view) {
  const doc = view.ownerDocument;
  const win = doc.defaultView;
  let body = view.querySelector(".nox-g-body");
  if (!body) { body = el(doc, "div", "nox-g-body"); view.appendChild(body); }
  current = await NoxGuard.level().catch(() => current);
  paintAll();
  const emb = NoxGuard.embedded();
  const head = el(doc, "div", "nox-g-head");
  head.append(el(doc, "span", "nox-g-dot " + current.niveau), el(doc, "span", "", current.titre));
  const sub = el(doc, "div", "nox-g-sub", `NoxBrowser ${emb.noxbrowser} · ${NoxGuard.engineLabel(emb)}`);
  // NB-06b : état du moteur toujours affiché, à part des protections facultatives
  const es = NoxGuard.engineStatus();
  const engine = el(doc, "div", "nox-g-engine " + es.niveau);
  engine.append(el(doc, "span", "nox-g-dot " + (es.niveau === "attente" ? "orange" : es.niveau)),
    el(doc, "span", "", es.texte + (es.date ? ` (vérifié le ${new Date(es.date).toLocaleString("fr-FR")})` : "")));
  const ul = el(doc, "ul");
  const msg = el(doc, "div", "nox-g-msg");
  const act = (label, fn, primary) => {
    const b = el(doc, "button", primary ? "primary" : "", label);
    b.addEventListener("click", async () => {
      b.disabled = true;
      try { msg.textContent = (await fn()) || ""; } catch (e) { msg.textContent = String(e.message || e); }
      b.disabled = false;
      setTimeout(() => { if (view.isConnected) render(view); }, 400);
    });
    return b;
  };
  const GROUPS = [["moteur", "Moteur"], ["protection", "Protections"], ["mise-a-jour", "Mises à jour de NoxBrowser"],
    ["veille", "Veille de sécurité"], ["option", "Protection facultative non configurée"]];
  const alertes = current.alertes.filter((a) => !["noxupdate", "noxupdate-erreur"].includes(a.id));
  const sorted = GROUPS.flatMap(([c]) => alertes.filter((a) => (a.categorie ?? "protection") === c))
    .concat(alertes.filter((a) => !GROUPS.some(([c]) => c === (a.categorie ?? "protection"))));
  let lastCat = null;
  for (const a of sorted) {
    const cat = a.categorie ?? "protection";
    if (cat !== lastCat) { ul.append(el(doc, "li", "nox-g-group", GROUPS.find(([c]) => c === cat)?.[1] ?? "Autres")); lastCat = cat; }
    const li = el(doc, "li", a.niveau);
    li.append(el(doc, "div", "nox-g-title", a.titre), el(doc, "div", "nox-g-text", a.texte));
    const actions = el(doc, "div", "nox-g-actions");
    if (a.action === "listes") actions.append(act("Mettre à jour les listes", () => `${NoxGuard.forceListUpdate()} listes demandées : résultat dans une minute.`));
    if (a.action === "verifier") actions.append(act("Vérifier maintenant", () => manualCheck().then(() => "")));
    if (a.action === "details") actions.append(act("Détails…", () => { openControl(win); }));
    if (a.action === "cle") actions.append(act("Configurer la protection Google…", () => { openPage(win, "chrome://noxbrowser/content/noxguard/google.html"); }, true));
    if (a.action === "noxupdate-telecharger") actions.append(act("Télécharger", () => NoxUpdate.download().then(() => "Téléchargement terminé et vérifié."), true));
    if (a.action === "noxupdate-installer") actions.append(act("Installer et redémarrer", () => NoxUpdate.install(), true));
    if (a.progression != null) {
      const p = el(doc, "progress", "nox-g-progress");
      p.max = 100; p.value = a.progression;
      actions.append(p);
    }
    if (actions.childNodes.length) li.append(actions);
    ul.append(li);
  }
  if (!alertes.length) {
    const v = NoxGuard.lastCheck();
    const li = el(doc, "li", "ok");
    li.append(el(doc, "div", "nox-g-title", "Tout est en ordre"),
      el(doc, "div", "nox-g-text", "Listes de protection à jour, aucune faille connue dans le moteur exécuté" + (v ? ` (vérifié le ${new Date(v).toLocaleString("fr-FR")})` : "") + ", NoxBrowser à jour."));
    ul.append(li);
  }
  const foot = el(doc, "div", "nox-g-foot");
  foot.append(checkButton(doc), act("Détails…", () => { openControl(win); }));
  body.replaceChildren(head, sub, engine, updateCard(doc), ul, msg, foot);
}

function openPage(win, url) {
  win.PanelUI?.hide?.();
  win.document.getElementById("customizationui-widget-panel")?.hidePopup?.();
  win.openTrustedLinkIn(url, "tab");
}
function openControl(win) { openPage(win, "chrome://noxbrowser/content/noxcontrol/index.html#protections"); }

export function start() {
  if (created) return;
  created = true;
  CustomizableUI.createWidget({
    id: WIDGET_ID,
    type: "view",
    viewId: VIEW_ID,
    defaultArea: CustomizableUI.AREA_NAVBAR,
    label: "NoxGuard",
    tooltiptext: "NoxGuard : état des protections",
    onBeforeCreated(doc) {
      try { doc.defaultView.windowUtils.loadSheetUsingURIString(CSS, doc.defaultView.windowUtils.AUTHOR_SHEET); } catch {}
      if (!doc.getElementById(VIEW_ID)) {
        const view = doc.createXULElement("panelview");
        view.id = VIEW_ID;
        view.className = "PanelUI-subView";
        doc.getElementById("appMenu-viewCache")?.appendChild(view);
      }
    },
    onCreated(node) { paint(node); },
    onViewShowing(e) {
      const view = e.target;
      render(view).catch((err) => console.error("[NoxGuard] panneau", err));
      // NB-06f : panneau ouvert = mis à jour en direct (NoxUpdate : carte seule ; NoxGuard : panneau entier)
      const offU = NoxUpdate.onChange(() => refreshCards());
      const offG = NoxGuard.onChange(() => { if (view.isConnected) render(view).catch(() => {}); });
      const onUi = () => refreshCards();
      uiListeners.add(onUi);
      view.addEventListener("ViewHiding", () => { offU(); offG(); uiListeners.delete(onUi); }, { once: true });
    },
  });
  NoxGuard.onChange((lv) => { current = lv; paintAll(); });
  NoxUpdate.onChange(() => { paintAll(); NoxGuard.refresh(); });
}
