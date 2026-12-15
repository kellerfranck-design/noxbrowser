/* SPDX-License-Identifier: MPL-2.0
 * NoxSession — page de récupération (chrome://, processus principal).
 * Toute la logique est dans NoxSession.sys.mjs ; cette page ne fait qu'afficher et demander.
 */
"use strict";

const NoxSession = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxSession.sys.mjs");
const $ = (id) => document.getElementById(id);
const fmtBytes = (b) => (b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} Mo` : b >= 1024 ? `${Math.round(b / 1024)} Ko` : `${b} o`);
const fmtDate = (t) => new Date(t).toLocaleString();
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function say(id, text, bad = false) {
  const n = $(id);
  n.textContent = text;
  n.classList.toggle("bad", bad);
}
async function guard(id, fn) {
  try { return await fn(); } catch (e) {
    console.error(e);
    say(id, `Échec : ${e.message || e}`, true);
    return null;
  }
}

function pickFile(save, title, defaultName) {
  return new Promise((resolve) => {
    const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    fp.init(window.browsingContext, title, save ? Ci.nsIFilePicker.modeSave : Ci.nsIFilePicker.modeOpen);
    if (defaultName) fp.defaultString = defaultName;
    if (defaultName?.endsWith(".md")) fp.appendFilter("Markdown", "*.md");
    else fp.appendFilter("Session (NoxSession, Firefox)", "*.json;*.noxsession;*.jsonlz4");
    fp.appendFilters(Ci.nsIFilePicker.filterAll);
    fp.open((r) => resolve(r === Ci.nsIFilePicker.returnCancel ? null : fp.file.path));
  });
}

/* ---------------- résumé et incident ---------------- */

async function renderSummary() {
  const st = await NoxSession.status();
  const box = $("summary");
  box.replaceChildren();
  const add = (v, l) => { const d = el("div"); d.append(el("b", "", v), el("span", "", l)); box.append(d); };
  add(st.latest ? new Date(st.latest.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—", "dernière sauvegarde");
  add(String(st.count), "sauvegardes");
  add(fmtBytes(st.bytes), "sur le disque");
  const inc = st.lastIncident;
  if (inc) {
    $("incident-section").hidden = false;
    $("incident-when").textContent = `analysé le ${fmtDate(inc.at)}${inc.consecutive > 1 ? ` · ${inc.consecutive} incidents de suite` : ""}`;
    const t = $("incident-title");
    t.replaceChildren(document.createTextNode(inc.label[0].toUpperCase() + inc.label.slice(1)));
    t.append(el("span", "conf", inc.confidence === "établie" ? "cause établie" : inc.confidence === "probable" ? "cause probable" : "cause inconnue"));
    $("incident-clues").replaceChildren(...(inc.clues ?? []).map((c) => el("li", "", c)));
  }
  const p = st.perf.filter((x) => !x.skipped);
  const k = st.perf.filter((x) => x.skipped);
  const avg = (a, f) => (a.length ? a.reduce((s, x) => s + x[f], 0) / a.length : null);
  const parts = [];
  if (p.length) parts.push(`écriture : ${avg(p, "ms").toFixed(0)} ms en moyenne (dont ${avg(p, "syncMs").toFixed(0)} ms de calcul), ${fmtBytes(avg(p, "bytes"))}`);
  if (k.length) parts.push(`contrôle sans changement : ${avg(k, "ms").toFixed(0)} ms`);
  $("cost").textContent = parts.length ? `Coût mesuré dans cette session — ${parts.join(" · ")}` : "";
  return st;
}

async function renderIncidents() {
  const list = $("incidents");
  list.replaceChildren();
  const items = await NoxSession.incidents(20);
  if (!items.length) {
    list.append(el("li", "empty", "Aucun incident enregistré."));
    return;
  }
  for (const i of items) {
    const li = el("li");
    li.append(el("time", "", fmtDate(i.at)), el("span", "type", i.confidence), document.createTextNode(i.label));
    if (i.clues?.length) li.append(el("pre", "", i.clues.join("\n")));
    list.append(li);
  }
}

/* ---------------- liste des sauvegardes ---------------- */

let current = null; // description de la génération ouverte

function contentText(s) {
  if (!s) return "";
  const bits = [`${s.windows} fenêtre${s.windows > 1 ? "s" : ""}`, `${s.tabs} onglet${s.tabs > 1 ? "s" : ""}`];
  if (s.pinned) bits.push(`${s.pinned} épinglé${s.pinned > 1 ? "s" : ""}`);
  if (s.panels) bits.push(`${s.panels} conversation${s.panels > 1 ? "s" : ""} de panneau`);
  return bits.join(" · ");
}

function renderGens() {
  const gens = NoxSession.list();
  const body = $("gens").tBodies[0];
  body.replaceChildren();
  $("gens-hint").textContent = gens.length ? `${gens.length} sauvegarde${gens.length > 1 ? "s" : ""}, de la plus récente à la plus ancienne` : "";
  if (!gens.length) {
    const tr = el("tr");
    const td = el("td", "empty", "Aucune sauvegarde pour l'instant : la première est créée au prochain changement de session, ou avec « Créer un point de sauvegarde ».");
    td.colSpan = 6;
    tr.append(td);
    body.append(tr);
    return;
  }
  for (const g of gens) {
    const tr = el("tr");
    if (current?.id === g.id) tr.className = "current";
    const type = el("td");
    type.append(el("span", `kind ${g.kind}`, g.kindLabel));
    if (g.label) type.append(el("span", "note", g.label));
    const check = el("td", g.check === "ok" ? "ok" : g.check ? "bad" : "hint", g.check === "ok" ? "valide" : g.check ? `illisible : ${g.check}` : "non vérifiée");
    const actions = el("td", "actions");
    const open = el("button", "", "Voir");
    open.type = "button";
    open.addEventListener("click", () => openGen(g.id));
    const del = el("button", "danger", "Supprimer");
    del.type = "button";
    del.addEventListener("click", async () => {
      if (!confirm(`Supprimer définitivement la sauvegarde du ${fmtDate(g.createdAt)} ?`)) return;
      await NoxSession.remove(g.id);
      if (current?.id === g.id) { current = null; $("detail").hidden = true; }
      refresh();
    });
    actions.append(open, del);
    tr.append(el("td", "num", fmtDate(g.createdAt)), type, el("td", "", contentText(g.stats)), el("td", "num", fmtBytes(g.bytes)), check, actions);
    body.append(tr);
  }
}

async function refresh() {
  await renderSummary();
  renderGens();
  renderIncidents();
}

/* ---------------- détail d'une sauvegarde ---------------- */

async function openGen(id) {
  const d = await guard("gens-status", () => NoxSession.describe(id));
  renderGens();
  if (!d) return;
  current = d;
  $("detail").hidden = false;
  $("detail-hint").textContent = `${d.kindLabel} du ${fmtDate(d.createdAt)}${d.filtered?.formFields ? ` · ${d.filtered.formFields} champ(s) sensible(s) exclu(s)` : ""}`;
  say("detail-status", "");
  const tree = $("tree");
  tree.replaceChildren();
  for (const w of d.windows) {
    const box = el("div", "win");
    const head = el("div", "win-head");
    const all = el("input");
    all.type = "checkbox";
    all.checked = true;
    all.setAttribute("aria-label", `Tous les onglets de la fenêtre ${w.index + 1}`);
    const g = w.geometry;
    head.append(all, el("strong", "", `Fenêtre ${w.index + 1}`), el("span", "hint", `${w.tabs.length} onglets${g.width ? ` · ${g.width}×${g.height}${g.mode && g.mode !== "normal" ? ` (${g.mode === "maximized" ? "agrandie" : g.mode})` : ""}` : ""}`));
    const ul = el("ul");
    for (const t of w.tabs) {
      const li = el("li");
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = true;
      cb.dataset.win = w.index;
      cb.dataset.tab = t.index;
      const label = el("span", "t", t.title);
      label.title = t.url;
      li.append(cb, label);
      const chips = el("span", "chips");
      if (t.pinned) chips.append(el("span", "chip strong", "épinglé"));
      if (t.form) chips.append(el("span", "chip", "brouillon"));
      if (t.workspace) chips.append(el("span", "chip", "espace de travail"));
      if (t.history > 1) chips.append(el("span", "chip", `${t.history} pages d'historique`));
      li.append(chips, el("span", "h", t.host));
      ul.append(li);
    }
    all.addEventListener("change", () => { for (const c of ul.querySelectorAll("input")) c.checked = all.checked; });
    box.append(head, ul);
    tree.append(box);
  }
  const pl = $("panels-list");
  pl.replaceChildren();
  const convs = d.panels.filter((p) => p.current && p.current !== p.home);
  if (convs.length) {
    pl.append(el("p", "hint", "Conversations des panneaux IA (adresses seulement ; le contenu reste chez le service) :"));
    const ul = el("ul");
    for (const p of convs) ul.append(el("li", "", `${p.host} — ${p.current}`));
    pl.append(ul);
  }
  $("restore-panels").disabled = !convs.length;
  $("restore-config").disabled = !d.prefs.length;
  $("detail").scrollIntoView({ block: "start" });
}

function selection() {
  const map = new Map();
  for (const cb of $("tree").querySelectorAll("li input:checked")) {
    const w = Number(cb.dataset.win);
    if (!map.has(w)) map.set(w, []);
    map.get(w).push(Number(cb.dataset.tab));
  }
  return [...map].map(([window, tabs]) => ({ window, tabs }));
}

$("sel-all").addEventListener("click", () => { for (const c of $("tree").querySelectorAll("input")) c.checked = true; });
$("sel-none").addEventListener("click", () => { for (const c of $("tree").querySelectorAll("input")) c.checked = false; });
$("restore-sel").addEventListener("click", async () => {
  const sel = selection();
  if (!sel.length) return say("detail-status", "Aucun onglet coché.");
  say("detail-status", "Restauration…");
  const r = await guard("detail-status", () => NoxSession.restoreSelection(current.id, sel, { load: $("opt-load").checked }));
  if (r) say("detail-status", `${r.tabs} onglet(s) restauré(s) dans ${r.windows} nouvelle(s) fenêtre(s).`);
  refresh();
});
$("restore-panels").addEventListener("click", async () => {
  const r = await guard("detail-status", () => NoxSession.restorePanels(current.id));
  if (r) say("detail-status", `${r.loaded} conversation(s) rouverte(s)${r.pending ? `, ${r.pending} à la prochaine ouverture du panneau` : ""}.`);
});
$("restore-config").addEventListener("click", async () => {
  if (!confirm("Remplacer la configuration NoxBrowser actuelle (panneaux, politiques, NoxHub, NoxControl, espaces de travail) par celle de cette sauvegarde ? L'état actuel est d'abord sauvegardé.")) return;
  const r = await guard("detail-status", () => NoxSession.restoreConfig(current.id));
  if (!r) return;
  say("detail-status", `${r.changed.length} réglage(s) restauré(s).${r.restartAdvised ? " Redémarrage conseillé pour la barre latérale et les espaces de travail." : ""}`);
  refresh();
});
$("export").addEventListener("click", async () => {
  const path = await pickFile(true, "Exporter la sauvegarde", `noxsession-${current.id}.json`);
  if (!path) return;
  const r = await guard("detail-status", () => NoxSession.exportGeneration(current.id, path, { forms: $("opt-forms").checked }));
  if (r) say("detail-status", `Exporté (${fmtBytes(r.bytes)}).`);
});

/* ---------------- actions générales ---------------- */

$("restore-latest").addEventListener("click", async () => {
  say("quick-status", "Recherche de la dernière sauvegarde valide…");
  const g = await guard("quick-status", () => NoxSession.latestValid());
  if (!g) return say("quick-status", "Aucune sauvegarde valide.", true);
  const sel = g.session.windows.map((w, i) => ({ window: i, tabs: w.tabs.map((_, j) => j) }));
  const r = await guard("quick-status", () => NoxSession.restoreSelection(g.id, sel, { load: $("opt-load").checked }));
  if (r) say("quick-status", `Sauvegarde du ${fmtDate(g.createdAt)} : ${r.tabs} onglet(s) dans ${r.windows} fenêtre(s).`);
  refresh();
});
$("checkpoint").addEventListener("click", async () => {
  say("gens-status", "Sauvegarde…");
  const r = await guard("gens-status", () => NoxSession.capture("manuel", { label: $("checkpoint-label").value.trim(), force: true, flush: true }));
  if (r) say("gens-status", `Point de sauvegarde créé (${fmtBytes(r.bytes)}).`);
  $("checkpoint-label").value = "";
  refresh();
});
$("import").addEventListener("click", async () => {
  const path = await pickFile(false, "Importer une session");
  if (!path) return;
  const r = await guard("gens-status", () => NoxSession.importFile(path));
  if (r) say("gens-status", `Importé : ${contentText(r.stats)}. Ouvrez-la avec « Voir » pour choisir quoi restaurer.`);
  refresh();
});
$("verify").addEventListener("click", async () => {
  say("gens-status", "Vérification…");
  const r = await guard("gens-status", () => NoxSession.verifyAll());
  if (r) say("gens-status", r.bad.length ? `${r.ok} valide(s), ${r.bad.length} illisible(s) mise(s) à l'écart.` : `${r.ok} sauvegarde(s) valide(s).`, r.bad.length > 0);
  refresh();
});
$("diag").addEventListener("click", async () => {
  const d = await guard("diag-status", () => NoxSession.diagnostic({ anonymize: $("opt-anon").checked }));
  if (!d) return;
  const path = await pickFile(true, "Exporter le diagnostic", d.filename);
  if (!path) return;
  await guard("diag-status", () => IOUtils.writeUTF8(path, d.text));
  say("diag-status", `Diagnostic enregistré (${fmtBytes(new TextEncoder().encode(d.text).length)}).`);
});

/* ---------------- réglages ---------------- */

function loadSettings() {
  const s = NoxSession.getSettings();
  for (const [k, v] of Object.entries(s)) {
    const input = $("s-" + k);
    if (!input) continue;
    if (input.type === "checkbox") input.checked = v;
    else input.value = v;
  }
}
$("save-settings").addEventListener("click", async () => {
  const values = {};
  for (const k of Object.keys(NoxSession.SETTINGS)) {
    const input = $("s-" + k);
    values[k] = input.type === "checkbox" ? input.checked : Number(input.value);
  }
  await guard("settings-status", () => NoxSession.setSettings(values));
  loadSettings();
  say("settings-status", "Réglages enregistrés.");
  refresh();
});

/* ---------------- confidentialité stricte des formulaires ---------------- */

function loadStrict() {
  const on = Services.prefs.getBoolPref("noxbrowser.session.strictFormPrivacy", true);
  $("strict-forms").checked = on;
  $("strict-state").textContent = on ? "stricte : aucun formulaire conservé" : "comportement de Firefox";
}
$("strict-forms").addEventListener("change", async (e) => {
  const on = e.target.checked;
  say("strict-status", on ? "Nettoyage des données de formulaires enregistrées…" : "");
  const r = await guard("strict-status", () => NoxSession.setStrictFormPrivacy(on));
  loadStrict();
  if (!r) return;
  if (on) {
    const files = Object.values(r.firefox).filter((n) => typeof n === "number" && n > 0).length;
    say("strict-status", `Activée. Contenus retirés de ${files} fichier(s) de session de Firefox et de ${r.noxsession} sauvegarde(s) NoxSession.`);
  } else {
    say("strict-status", "Désactivée : Firefox conserve de nouveau les brouillons de formulaires.");
  }
  refresh();
});

loadSettings();
loadStrict();
refresh();
