/* SPDX-License-Identifier: MPL-2.0
 * NoxControl — gestionnaire de ressources de NoxBrowser.
 *
 * Page chrome:// (privilégiée, chargée dans le processus principal). Toutes les valeurs
 * affichées viennent de Firefox :
 *  - mémoire et CPU : ChromeUtils.requestProcInfo(), PAR PROCESSUS ; une page partage
 *    souvent son processus avec d'autres, c'est indiqué à chaque ligne ;
 *  - réseau : requêtes HTTP observées depuis l'ouverture de la page (http-on-modify-request /
 *    http-on-stop-request), observateurs retirés dès que la page est masquée ou fermée ;
 *  - états et protections : modules nox-tabs (gNoxTabs) et nox-sidebar (gNoxSidebar).
 * NB-07 : un seul relevé partagé avec l'indicateur de la barre d'outils (NoxWatch.subscribe), toutes les 3 à 5 s,
 * uniquement quand la page (ou l'indicateur) est visible ; consommation réelle de NoxBrowser et du PC (Gecko et
 * compteurs de Windows), pics, comparaison selon l'activité et coût de la surveillance.
 */
"use strict";

const $ = (id) => document.getElementById(id);
const fmtMem = (b) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} Go` : `${Math.round(b / 1024 ** 2)} Mo`);
const fmtBytes = (b) => (b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} Mo` : b >= 1024 ? `${Math.round(b / 1024)} Ko` : `${b} o`);
const fmtPct = (p) => (p === null || p === undefined ? "mesure…" : `${p.toFixed(1)} %`);
const ago = (t) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
};
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const topWin = () => window.browsingContext.topChromeWindow;
const browserWindows = () => [...Services.wm.getEnumerator("navigator:browser")];
const NoxWatch = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxWatch.sys.mjs");

/* ---------------- réseau, seulement page visible ---------------- */
const net = new Map(); // browserId -> { req, bytes }
const netObserver = {
  observe(subject, topic) {
    let ch;
    try { ch = subject.QueryInterface(Ci.nsIHttpChannel); } catch { return; }
    const id = ch.browserId;
    if (!id) return;
    let n = net.get(id);
    if (!n) net.set(id, (n = { req: 0, bytes: 0 }));
    if (topic === "http-on-modify-request") n.req++;
    else { try { n.bytes += ch.transferSize || 0; } catch { /* canal libéré */ } }
  },
};
let netOn = false;
let netSince = 0;
function netStart() {
  if (netOn) return;
  Services.obs.addObserver(netObserver, "http-on-modify-request");
  Services.obs.addObserver(netObserver, "http-on-stop-request");
  netOn = true;
  if (!netSince) netSince = Date.now();
}
function netStop() {
  if (!netOn) return;
  Services.obs.removeObserver(netObserver, "http-on-modify-request");
  Services.obs.removeObserver(netObserver, "http-on-stop-request");
  netOn = false;
}
const netCell = (browserId) => {
  const n = net.get(browserId);
  return n ? `${n.req} req. · ${fmtBytes(n.bytes)}` : "—";
};

/* ---------------- processus ---------------- */
const prevCpu = new Map();
function readProcs(info, now) {
  const pct = (pid, ns) => {
    const p = prevCpu.get(pid);
    prevCpu.set(pid, { ns, at: now });
    return p && now > p.at ? Math.max(0, ((ns - p.ns) / 1e6 / (now - p.at)) * 100) : null;
  };
  const procs = [{ pid: info.pid, type: "navigateur (principal)", origin: "", memory: info.memory, cpu: pct(info.pid, info.cpuTime), pages: [] }];
  const byWindow = new Map();
  for (const c of info.children) {
    const p = { pid: c.pid, type: c.type, origin: (c.origin || "").replace(/^https?:\/\//, ""), memory: c.memory, cpu: pct(c.pid, c.cpuTime), pages: [] };
    procs.push(p);
    for (const w of c.windows || []) byWindow.set(w.outerWindowId, p);
  }
  return { procs, byWindow };
}
const procCell = (p) => {
  if (!p) return el("td", "num", "—");
  const td = el("td", "num", `${fmtMem(p.memory)} · ${fmtPct(p.cpu)}`);
  if (p.pages.length > 1) td.append(el("span", "note", `processus partagé par ${p.pages.length} pages`));
  return td;
};

/* ---------------- profils ---------------- */
const PROFILES = [
  ["performance", "Performance", "Réactivité d'abord : rien n'est déchargé automatiquement ; panneaux masqués laissés actifs."],
  ["balanced", "Équilibré", "Onglets inactifs déchargés après {b} min s'ils ne sont pas protégés ; panneaux masqués en veille."],
  ["economy", "Économie", "Onglets et panneaux inactifs déchargés après {e} min, s'ils ne sont pas protégés."],
];
function renderProfiles() {
  const cur = Services.prefs.getStringPref("noxbrowser.resources.profile", "balanced");
  const b = Services.prefs.getIntPref("noxbrowser.tabs.balancedDelayMinutes", 30);
  const e = Services.prefs.getIntPref("noxbrowser.tabs.economyDelayMinutes", 10);
  const box = $("profiles");
  box.replaceChildren();
  for (const [id, label, text] of PROFILES) {
    const btn = el("button", "profile");
    btn.type = "button";
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", String(id === cur));
    btn.append(el("strong", "", label), el("span", "", text.replace("{b}", b).replace("{e}", e)));
    btn.addEventListener("click", () => {
      Services.prefs.setStringPref("noxbrowser.resources.profile", id);
      renderProfiles();
    });
    box.append(btn);
  }
}

/* ---------------- onglets ---------------- */
const pendingForce = new WeakSet();
const STATE = { active: "affiché", background: "en arrière-plan", unloaded: "déchargé" };

function tabRows(byWindow) {
  const rows = [];
  for (const w of browserWindows()) {
    const eng = w.gNoxTabs;
    if (!eng) continue;
    for (const r of eng.rows()) rows.push({ ...r, eng, proc: byWindow.get(r.outerWindowID) });
  }
  return rows;
}

function renderTabs(rows) {
  const body = $("tabs").querySelector("tbody");
  body.replaceChildren();
  const loaded = rows.filter((r) => r.state !== "unloaded").length;
  const eng = topWin().gNoxTabs;
  const st = eng?.stats();
  $("tabs-hint").textContent = `${rows.length} onglets · ${loaded} chargés · ${rows.length - loaded} déchargés` +
    (st ? ` · déchargés automatiquement depuis le démarrage : ${st.autoUnloaded}` : "");
  rows.sort((a, b) => (b.proc?.memory ?? -1) - (a.proc?.memory ?? -1));
  for (const r of rows) {
    const tr = el("tr");
    const t = el("td");
    t.append(el("div", "title", r.title || r.url), el("div", "host", r.host || r.url));
    const s = el("td");
    s.append(el("span", `state ${r.state}`, STATE[r.state]));
    if (r.state === "background") s.append(el("span", "note", `inactif depuis ${ago(r.lastAccessed)}`));
    if (r.autoUnloadAt && !r.reasons.length) s.append(el("span", "note", r.autoUnloadAt <= Date.now() ? "déchargement à la prochaine vérification" : `déchargement auto. dans ${ago(2 * Date.now() - r.autoUnloadAt)}`));
    const prot = el("td");
    const chips = el("div", "chips");
    for (const reason of r.reasons.filter((x) => x !== "affiché")) {
      chips.append(el("span", /protégé|IA|épinglé/.test(reason) ? "chip strong" : "chip", reason));
    }
    prot.append(chips);
    const act = el("td", "actions");
    if (r.state === "background") {
      const forcing = pendingForce.has(r.tab);
      const un = el("button", forcing ? "danger" : "", forcing ? "Décharger quand même" : "Décharger");
      un.type = "button";
      un.addEventListener("click", async () => {
        const res = await r.eng.unload(r.tab, forcing);
        if (!res.ok && res.reasons.length && !forcing) {
          pendingForce.add(r.tab);
          un.title = `Protections : ${res.reasons.join(", ")}`;
        } else pendingForce.delete(r.tab);
        refresh();
      });
      act.append(un);
    }
    const pr = el("button", "", r.eng.isProtected(r.tab) ? "Ne plus protéger" : "Protéger");
    pr.type = "button";
    pr.addEventListener("click", () => {
      r.eng.protect(r.tab, !r.eng.isProtected(r.tab));
      refresh();
    });
    act.append(pr);
    tr.append(t, s, procCell(r.proc), el("td", "num", r.state === "unloaded" ? "—" : netCell(r.tab.linkedBrowser.browserId)), prot, act);
    body.append(tr);
  }
}

/* ---------------- panneaux ---------------- */
const PANEL_STATE = { active: "affiché", hidden: "masqué (actif)", suspended: "en veille", unloaded: "déchargé" };
const POLICY = { permanent: "Permanent", auto: "Automatique", eco: "Économique", manual: "Manuel" };
function panelLabel(p) {
  if (p.type === "web" && p.url) {
    try { return new URL(p.url).hostname.replace(/^www\./, ""); } catch { return p.url; }
  }
  return { "floorp//bookmarks": "Marque-pages", "floorp//history": "Historique", "floorp//downloads": "Téléchargements", "floorp//notes": "Notes" }[p.url] || p.url || p.id;
}
function renderPanels(byWindow) {
  const win = topWin();
  const doc = win.document;
  const body = $("panels").querySelector("tbody");
  body.replaceChildren();
  let data = [];
  try { data = JSON.parse(Services.prefs.getStringPref("floorp.panelSidebar.data", "{}")).data || []; } catch { /* préférence illisible */ }
  let policies = {};
  try { policies = JSON.parse(Services.prefs.getStringPref("noxbrowser.sidebar.policies", "{}")); } catch { /* idem */ }
  const def = Services.prefs.getStringPref("noxbrowser.sidebar.defaultPolicy", "manual");
  for (const p of data) {
    const host = doc.getElementById(`sidebar-panel-${p.id}`);
    const cb = host?.browsingContext?.associatedWindow?.floorpWebPanelContentBrowser;
    const state = win.gNoxSidebar ? win.gNoxSidebar.state(p.id) : host ? "hidden" : "unloaded";
    const proc = cb ? byWindow.get(cb.outerWindowID) : undefined;
    const tr = el("tr");
    tr.append(el("td", "title", panelLabel(p)));
    const s = el("td");
    s.append(el("span", `state ${state}`, PANEL_STATE[state] || state));
    const blocked = win.gNoxSidebar?.lastBlocked(p.id);
    if (blocked) s.append(el("span", "note", `conservé : ${blocked.join(", ")}`));
    tr.append(s, state === "unloaded" ? el("td", "num", "—") : proc ? procCell(proc) : el("td", "num", "processus principal (page interne)"));
    tr.append(el("td", "num", cb ? netCell(cb.browserId) : "—"));
    const mode = policies[p.id]?.mode || def;
    tr.append(el("td", "", `${POLICY[mode] || mode}${policies[p.id] ? "" : " (profil)"}`));
    const act = el("td", "actions");
    if (state !== "unloaded" && state !== "active") {
      const b = el("button", "", "Décharger");
      b.type = "button";
      b.addEventListener("click", () => {
        win.gNoxPanelSidebar?.unloadPanel(p.id, true);
        setTimeout(refresh, 300);
      });
      act.append(b);
    }
    tr.append(act);
    body.append(tr);
  }
}

/* ---------------- processus les plus gourmands ---------------- */
function renderProcs(procs) {
  const body = $("procs").querySelector("tbody");
  body.replaceChildren();
  for (const p of [...procs].sort((a, b) => b.memory - a.memory).slice(0, 12)) {
    const tr = el("tr");
    tr.append(el("td", "", p.origin ? `${p.origin} (${p.type})` : p.type), el("td", "num", fmtMem(p.memory)), el("td", "num", fmtPct(p.cpu)));
    tr.append(el("td", "host", p.pages.join(" · ") || "—"));
    body.append(tr);
  }
}

function renderSummary(procs, tabs, sample) {
  const total = procs.reduce((s, p) => s + p.memory, 0);
  const cpu = sample.navigateur.cpu;
  const cores = sample.pc.coeurs;
  const box = $("summary");
  box.replaceChildren();
  const add = (v, l) => {
    const d = el("div");
    d.append(el("b", "", v), el("span", "", l));
    box.append(d);
  };
  add(fmtMem(total), "mémoire (somme des processus)");
  add(cpu === null ? "mesure…" : `${cpu.toFixed(1)} %`, `CPU de la machine (${cores} threads)`);
  add(String(procs.length), "processus");
  add(`${tabs.filter((t) => t.state !== "unloaded").length}/${tabs.length}`, "onglets chargés");
  add(netOn ? String([...net.values()].reduce((s, n) => s + n.req, 0)) : "—", `requêtes depuis ${new Date(netSince).toLocaleTimeString().slice(0, 5)}`);
}

/* ---------------- boucle : relevé partagé de NoxWatch ---------------- */
let busy = false;
let lastSample = null;
async function refresh(sample = lastSample) {
  if (busy || !sample) return;
  busy = true;
  lastSample = sample;
  try {
    const { procs, byWindow } = readProcs(sample.procInfo, sample.t);
    const tabs = tabRows(byWindow);
    for (const t of tabs) t.proc?.pages.push(`onglet « ${(t.title || t.host).slice(0, 30)} »`);
    renderPanelsPages(byWindow);
    renderSummary(procs, tabs, sample);
    renderTabs(tabs);
    renderPanels(byWindow);
    renderProcs(procs);
    await renderConso(sample);
  } catch (e) {
    console.error("[NoxControl]", e);
  } finally {
    busy = false;
  }
}
function renderPanelsPages(byWindow) {
  const doc = topWin().document;
  for (const host of doc.querySelectorAll("#panel-sidebar-browser-box > browser")) {
    const cb = host.browsingContext?.associatedWindow?.floorpWebPanelContentBrowser;
    const p = cb && byWindow.get(cb.outerWindowID);
    if (p) p.pages.push(`panneau ${host.id.replace("sidebar-panel-", "").replace("nox-panel-", "")}`);
  }
}
let unsubscribe = null;
function startLoop() {
  netStart();
  unsubscribe ??= NoxWatch.subscribe((smp) => refresh(smp), { active: () => document.visibilityState === "visible" });
  NoxWatch.wake();
}
function stopLoop() {
  netStop(); // les relevés s'arrêtent d'eux-mêmes si plus rien n'est visible (indicateur compris)
}
document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? startLoop() : stopLoop()));
window.addEventListener("unload", () => { stopLoop(); unsubscribe?.(); unsubscribe = null; });

/* ---------------- listes de sites ---------------- */
function readList(pref, fallback) {
  try {
    const v = JSON.parse(Services.prefs.getStringPref(pref, ""));
    return Array.isArray(v) ? v : fallback;
  } catch { return fallback; }
}
function loadLists() {
  $("protected-sites").value = readList("noxbrowser.tabs.protectedSites", []).join("\n");
  const ai = readList("noxbrowser.tabs.aiHosts", null);
  $("ai-hosts").value = (ai || ["chatgpt.com", "chat.openai.com", "claude.ai", "gemini.google.com", "chat.mistral.ai", "perplexity.ai", "copilot.microsoft.com", "chat.deepseek.com", "grok.com", "aistudio.google.com"]).join("\n");
}
$("save-lists").addEventListener("click", () => {
  const parse = (id) => [...new Set($(id).value.split(/\s+/).map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))];
  Services.prefs.setStringPref("noxbrowser.tabs.protectedSites", JSON.stringify(parse("protected-sites")));
  Services.prefs.setStringPref("noxbrowser.tabs.aiHosts", JSON.stringify(parse("ai-hosts")));
  loadLists();
  $("lists-status").textContent = "Enregistré.";
  refresh();
});

/* ---------------- NoxWatch ---------------- */
const INFO_TYPES = new Set(["demarrage", "arret", "cpu-retour", "journal-efface", "arret-surveillance"]);
async function renderWatch() {
  const st = await NoxWatch.status();
  $("watch-enabled").checked = st.enabled;
  $("watch-status").textContent = `${st.running ? "active" : "inactive"} · ${fmtBytes(st.bytes)} sur ${st.maxTotalKB} Ko max · relevé toutes les ${st.intervalSec} s`;
  const list = $("events");
  list.replaceChildren();
  const events = await NoxWatch.recent(100);
  if (!events.length) {
    list.append(el("li", "empty", "Aucun événement enregistré."));
    return;
  }
  for (const ev of events) {
    const li = el("li");
    const time = el("time", "", new Date(ev.t).toLocaleString());
    li.append(time, el("span", INFO_TYPES.has(ev.type) ? "type info" : "type", ev.type), document.createTextNode(ev.msg));
    if (ev.data && Object.keys(ev.data).length) li.append(el("pre", "", JSON.stringify(ev.data, null, 1)));
    list.append(li);
  }
}
$("watch-enabled").addEventListener("change", (e) => {
  Services.prefs.setBoolPref("noxbrowser.watch.enabled", e.target.checked);
  setTimeout(renderWatch, 300);
});
$("watch-refresh").addEventListener("click", renderWatch);
$("watch-clear").addEventListener("click", async () => {
  await NoxWatch.clear();
  renderWatch();
});
$("watch-folder").addEventListener("click", async () => {
  const st = await NoxWatch.status();
  const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  f.initWithPath(st.dir);
  try { f.reveal(); } catch { /* explorateur indisponible */ }
});
$("open-processes").addEventListener("click", () => topWin().openTrustedLinkIn("about:processes", "tab"));
$("open-noxsession").addEventListener("click", () => topWin().openTrustedLinkIn("chrome://noxbrowser/content/noxsession/index.html", "tab"));


/* ---------------- NB-07 : consommation en temps réel ---------------- */
const na = (why) => el("span", "na", why);
const pctOr = (v, why = "mesure…") => (v === null || v === undefined ? na(why) : `${v.toFixed(1)} %`);
const memOr = (v, why) => (v === null || v === undefined ? na(why) : fmtMem(v));
function cell(content, cls) {
  const td = el("td", cls);
  td.append(content);
  return td;
}
function renderConsoTable(s) {
  const n = s.navigateur, p = s.pc;
  const gpuWhy = s.gpuErreur || "mesure…";
  const rows = [
    ["CPU", pctOr(n.cpu), pctOr(p.cpu), `Gecko (temps processeur de chaque processus) · Windows (GetSystemTimes) ; en % de toute la machine (${p.coeurs} threads)`],
    ["Mémoire vive", memOr(n.memoire, "indisponible"), (() => { const f = document.createDocumentFragment(); f.append(p.memoireUtilisee === null ? na("indisponible") : `${fmtMem(p.memoireUtilisee)}`, el("span", "note", p.memoireTotale ? ` sur ${fmtMem(p.memoireTotale)}` : "")); return f; })(), "Gecko (mémoire propre de chaque processus, additionnée) · Windows (mémoire physique utilisée)"],
    ["GPU", pctOr(n.gpu, gpuWhy), pctOr(p.gpu, gpuWhy), "Windows, compteurs « GPU Engine » : moteur le plus chargé (comme le Gestionnaire des tâches)"],
    ["Mémoire vidéo dédiée", memOr(n.vramDediee, gpuWhy), (() => { const f = document.createDocumentFragment(); f.append(p.vramDediee === null ? na(gpuWhy) : fmtMem(p.vramDediee), el("span", "note", p.vramCapacite ? ` sur ${fmtMem(p.vramCapacite)} (carte, Gecko)` : "")); return f; })(), "Windows, « GPU Process Memory » et « GPU Adapter Memory »"],
    ["Mémoire vidéo partagée", memOr(n.vramPartagee, gpuWhy), memOr(p.vramPartagee, gpuWhy), "idem (mémoire vive utilisée par la carte graphique)"],
    ["Processus", String(n.processus), p.processus === null ? na(gpuWhy) : String(p.processus), "Gecko · Windows (« System\\Processes »)"],
  ];
  const body = $("conso").querySelector("tbody");
  body.replaceChildren(...rows.map(([label, a, b, src]) => {
    const tr = el("tr");
    tr.append(el("td", "title", label), cell(a, "big"), cell(b, "big"), el("td", "note", src));
    return tr;
  }));
}
function polyline(points, cls, max) {
  const NS = "http://www.w3.org/2000/svg";
  const out = [];
  let cur = [];
  const flush = () => { if (cur.length > 1) { const pl = document.createElementNS(NS, "polyline"); pl.setAttribute("class", cls); pl.setAttribute("points", cur.join(" ")); out.push(pl); } cur = []; };
  for (const [x, v] of points) {
    if (v === null || v === undefined) { flush(); continue; }
    cur.push(`${x.toFixed(1)},${(100 - Math.min(100, (v / max) * 100)).toFixed(1)}`);
  }
  flush();
  return out;
}
function renderGraphs(hist) {
  const end = Date.now(), span = 15 * 60000;
  const x = (t) => ((t - (end - span)) / span) * 600;
  const pts = (k) => hist.filter((h) => h.t > end - span).map((h) => [x(h.t), h[k]]);
  $("graph-pct").replaceChildren(...polyline(pts("pcCpu"), "pc", 100), ...polyline(pts("pcGpu"), "gpc", 100), ...polyline(pts("navGpu"), "gnav", 100), ...polyline(pts("navCpu"), "nav", 100));
  const maxMem = Math.max(1, ...hist.map((h) => h.navMem ?? 0)) * 1.1;
  $("graph-mem").replaceChildren(...polyline(pts("navMem"), "mem", maxMem));
  $("graph-mem-scale").textContent = `échelle : 0 à ${fmtMem(maxMem)}`;
}
function renderParts(s) {
  const body = $("conso-parts").querySelector("tbody");
  const row = (label, pages, part) => {
    const tr = el("tr");
    tr.append(el("td", "title", label), el("td", "host", pages.length ? [...new Set(pages)].join(", ") : "aucune"));
    if (!part) tr.append(el("td", "num", "—"), el("td", "num", "—"), el("td", "num", "—"));
    else tr.append(el("td", "num", String(part.processus)), el("td", "num", fmtMem(part.memoire)), cell(pctOr(part.cpu), "num"));
    return tr;
  };
  body.replaceChildren(row("Panneaux et onglets IA", [...s.pages.iaPanneaux, ...s.pages.iaOnglets.map((h) => h + " (onglet)")], s.parts.ia), row("Messenger", s.pages.messenger, s.parts.messenger));
}
function renderComparison(cmp) {
  const body = $("conso-cmp").querySelector("tbody");
  const order = ["seul", "ia", "messenger", "jeu"];
  const keys = order.filter((k) => cmp[k]);
  if (!keys.length) { body.replaceChildren(el("tr", "", "")); body.firstChild.append(el("td", "empty", "Pas encore de relevé.")); return; }
  const dur = (sec) => (sec >= 3600 ? `${(sec / 3600).toFixed(1)} h` : sec >= 60 ? `${Math.round(sec / 60)} min` : `${sec} s`);
  const mm = (c, k, f) => (c.moyenne[k] === undefined ? "—" : `${f(c.moyenne[k])} · ${f(c.max[k])}`);
  const p1 = (v) => `${v.toFixed(1)} %`;
  body.replaceChildren(...keys.map((k) => {
    const c = cmp[k];
    const tr = el("tr");
    tr.append(el("td", "title", c.libelle), el("td", "num", `${dur(c.dureeS)} (${c.releves} relevés)`), el("td", "num", mm(c, "navCpu", p1)), el("td", "num", mm(c, "navMem", fmtMem)),
      el("td", "num", mm(c, "navGpu", p1)), el("td", "num", c.moyenne.pcCpu === undefined ? "—" : p1(c.moyenne.pcCpu)), el("td", "num", c.moyenne.pcGpu === undefined ? "—" : p1(c.moyenne.pcGpu)));
    return tr;
  }));
}
function renderPeaks(live) {
  const list = $("conso-pics");
  const fmtV = (v, u) => (u === "%" ? `${v.toFixed(1)} %` : fmtMem(v));
  const items = [...live.picsEnCours.map((p) => ({ ...p, enCours: true })), ...live.pics];
  $("pics-hint").textContent = "seuils : " + Object.values(live.seuils).map((d) => `${d.libelle} ≥ ${fmtV(d.seuil, d.unite)}`).join(" · ") + " (réglables : noxbrowser.monitor.seuil.*)";
  if (!items.length) { list.replaceChildren(el("li", "empty", "Aucun pic enregistré pendant les périodes mesurées.")); return; }
  list.replaceChildren(...items.slice(0, 50).map((p) => {
    const li = el("li");
    li.append(el("time", "", new Date(p.aMax).toLocaleString()), el("span", "type", p.enCours ? "en cours" : `${p.dureeS} s`),
      document.createTextNode(`${p.libelle} : ${fmtV(p.max, p.unite)} (seuil ${fmtV(p.seuil, p.unite)})` + (p.contexte?.length ? ` · pendant : ${p.contexte.join(", ")}` : "") +
        (p.processus && p.processus.cpu ? ` · processus le plus actif : ${p.processus.site || p.processus.type} (${p.processus.cpu} %)` : "") + (p.interrompu ? " · mesure interrompue (surveillance arrêtée)" : "")));
    return li;
  }));
}
async function renderConso(s) {
  const live = await NoxWatch.live();
  $("tag-interval").textContent = $("conso-interval").textContent = String(live.intervalleS);
  $("conso-hint").textContent = `dernier relevé ${new Date(s.t).toLocaleTimeString()}` + (live.depuis ? ` · surveillance depuis ${new Date(live.depuis).toLocaleTimeString().slice(0, 5)}` : "") +
    (s.contextes.jeu ? ` · en cours : ${s.contextes.jeu.nom} (GPU ${Math.round(s.contextes.jeu.gpu)} %${s.contextes.jeu.premierPlan ? ", au premier plan" : ""})` : "");
  renderConsoTable(s);
  renderGraphs(live.historique);
  renderParts(s);
  renderComparison(live.comparaison);
  $("cmp-hint").textContent = "(périodes mesurées depuis l'ouverture de la surveillance ; un jeu = une application hors NoxBrowser qui charge le GPU)";
  renderPeaks(live);
  const c = live.cout;
  $("conso-cout").textContent = c ? `Coût de la surveillance (mesuré) : ${c.filPrincipalMoyenMs.toFixed(2)} ms de calcul sur le fil principal par relevé en moyenne (max ${c.filPrincipalMaxMs.toFixed(1)} ms) et ${c.filGpuMoyenMs.toFixed(1)} ms sur le fil des compteurs GPU (max ${c.filGpuMaxMs.toFixed(1)} ms), soit ${c.partDUnCoeurPct.toFixed(2)} % d'un cœur ; relevé complet ${c.dureeMoyenneMs.toFixed(1)} ms en moyenne (attentes comprises) ; ${c.releves} relevés.` : "";
}
const IND = "noxbrowser.monitor.indicator";
function renderIndicatorToggle() { $("ind-enabled").checked = Services.prefs.getBoolPref(IND, false); }
$("ind-enabled").addEventListener("change", (e) => Services.prefs.setBoolPref(IND, e.target.checked));
Services.prefs.addObserver(IND, renderIndicatorToggle);
window.addEventListener("unload", () => Services.prefs.removeObserver(IND, renderIndicatorToggle));
renderIndicatorToggle();
$("pics-clear").addEventListener("click", async () => { await NoxWatch.clearLive(); if (lastSample) renderConso(lastSample); });

renderProfiles();
loadLists();
renderWatch();
Services.prefs.addObserver("noxbrowser.resources.profile", renderProfiles);
window.addEventListener("unload", () => Services.prefs.removeObserver("noxbrowser.resources.profile", renderProfiles));
if (document.visibilityState === "visible") startLoop();

/* ---------------- NoxGuard : protections et mises à jour (NB-05b) ---------------- */
const NoxGuard = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxGuard.sys.mjs");
const NoxUpdate = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxUpdate.sys.mjs");
const ETATS = { "a-jour": "à jour", "en-retard": "en retard", echec: "en échec", "en-cours": "mise à jour en cours", "en-attente": "téléchargement non confirmé", incomplet: "incomplet" };
const MAJ = { "a-jour": "aucune", "attente-amont": "aucune grave (Firefox plus récent, pas encore intégré par Floorp)", "mise-a-jour": NoxGuard.engineType() === "firefox" ? "aucune grave ; nouvelle version de Firefox publiée" : "aucune grave ; nouveau Floorp publié", securite: "failles de sécurité ouvertes", echec: "vérification en échec" };
const fmtDate = (s) => (s ? new Date(s).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "jamais");

async function renderGuard() {
  const st = await NoxGuard.status();
  const e = st.embarque;
  $("guard-engine").textContent = e.moteur === "firefox"
    ? `NoxBrowser ${e.noxbrowser} · moteur Firefox ${e.firefox} (binaires Mozilla, Gecko ${e.geckoBuildID}) · build NoxBrowser ${e.buildID} · ${NoxGuard.engineStatus().texte}`
    : `NoxBrowser ${e.noxbrowser} · Floorp ${e.floorp} · Firefox ${e.firefox} · build ${e.buildID}`;
  const ul = $("guard-alerts");
  ul.replaceChildren(...(st.alertes.length ? st.alertes.map((a) => { const li = el("li", a.niveau); li.append(el("b", "", a.titre), el("span", "", a.texte)); return li; })
    : [el("li", "ok", "Aucune alerte : listes de protection à jour et moteur à jour à la dernière vérification.")]));
  renderUpdate();
  const tb = $("guard-lists");
  tb.replaceChildren(...st.protections.fournisseurs.map((p) => {
    const tr = el("tr");
    const name = el("td"); name.append(el("span", "title", p.fournisseur), el("span", "note", p.tables.join(", ")));
    tr.append(name, el("td", "state verdict-" + p.etat, ETATS[p.etat] || p.etat), el("td", "num", fmtDate(p.derniereMaj)), el("td", "note", p.raison || [p.enregistrees ? `${p.enregistrees.length} liste(s) enregistrée(s) dans le service de classification` : "", p.derniereIssue ? { initialisation: "premières listes reçues", modifiee: "listes actualisées", inchangee: "aucun changement à la dernière mise à jour", echec: "dernière tentative en échec" }[p.derniereIssue.issue] ?? "" : ""].filter(Boolean).join(" ; ")));
    return tr;
  }));
  const a = st.protections.activees;
  $("guard-switches").textContent = `Réglages : hameçonnage ${a.hameconnage ? "activé" : "DÉSACTIVÉ"}, logiciels malveillants ${a.logicielsMalveillants ? "activé" : "DÉSACTIVÉ"}, téléchargements ${a.telechargements ? "activé" : "DÉSACTIVÉ"}. Clé Google : ${st.protections.cle}. Un réglage activé ne protège que si ses listes sont à jour. Signature des extensions : ${st.signatures.exigee ? "exigée" : "NON exigée"}${st.signatures.verrouillee ? " (verrouillée)" : ""}${st.signatures.derniereVerification?.nonSignees?.length ? ", désactivées faute de signature : " + st.signatures.derniereVerification.nonSignees.join(", ") : ""}.`;
  const v = st.mises.derniereVerification;
  const verdict = $("guard-update-verdict");
  verdict.textContent = v ? MAJ[v.verdict] || v.verdict : "pas encore vérifié";
  verdict.className = v ? "verdict-" + v.verdict : "";
  $("guard-update-detail").textContent = v
    ? `${v.message || ""} Dernière vérification : ${fmtDate(v.date)} ; dernière réussie : ${fmtDate(st.mises.derniereReussite)}.`
    : "";
  $("guard-update-enabled").checked = st.mises.active;
  $("guard-key-status").textContent = st.protections.cle === "personnelle" ? "clé personnelle enregistrée" : "";
}
function renderUpdate() {
  const u = NoxUpdate.status();
  const d = u.disponible;
  const labels = { verification: "recherche…", telechargement: `téléchargement ${u.progression ?? 0} %`, installation: "installation…" };
  $("nu-state").textContent = !u.installation?.empaquetee ? "version de développement"
    : u.operation ? labels[u.operation] : d ? `NoxBrowser ${d.displayVersion} disponible${d.securite ? " (sécurité)" : ""}` : !u.source ? "aucune source configurée" : "à jour";
  $("nu-detail").textContent = [u.installation ? (u.installation.portable ? "version portable" : "version installée") : "",
    u.derniereVerification ? "dernière recherche : " + fmtDate(u.derniereVerification) : "",
    u.echec ? `mise à jour ${u.echec.version} annulée (${u.echec.raison}), version précédente restaurée` : "",
    u.erreur && !d ? u.erreur.texte : ""].filter(Boolean).join(" · ");
  $("nu-enabled").checked = u.active;
  const ready = d && NoxUpdate.alerts().some((a) => a.action === "noxupdate-installer");
  $("nu-download").hidden = !d || ready || !!u.operation;
  $("nu-install").hidden = !ready || !!u.operation;
}
NoxUpdate.onChange(() => renderUpdate());
$("nu-enabled").addEventListener("change", (ev) => Services.prefs.setBoolPref("noxbrowser.update.enabled", ev.target.checked));
const nuRun = (id, fn) => $(id).addEventListener("click", async () => {
  $(id).disabled = true;
  try { $("nu-status").textContent = (await fn()) || ""; } catch (err) { $("nu-status").textContent = String(err.message || err); }
  $(id).disabled = false;
  renderGuard();
});
nuRun("nu-check", async () => (await NoxUpdate.check({ manual: true })).message);
nuRun("nu-download", async () => { await NoxUpdate.download(); return "Téléchargé et vérifié (signature et SHA-256)."; });
nuRun("nu-install", () => NoxUpdate.install());
$("guard-lists-update").addEventListener("click", () => {
  try { $("guard-lists-status").textContent = `${NoxGuard.forceListUpdate()} listes demandées ; résultat dans une minute.`; } catch (err) { $("guard-lists-status").textContent = String(err.message || err); }
  setTimeout(renderGuard, 60000);
});
$("guard-update-enabled").addEventListener("change", (ev) => {
  Services.prefs.setBoolPref("noxbrowser.guard.updateCheck", ev.target.checked);
  renderGuard();
});
$("guard-check").addEventListener("click", async () => {
  $("guard-check").disabled = true;
  $("guard-check-status").textContent = "Vérification…";
  try {
    const r = await NoxGuard.checkUpdates({ manual: true });
    $("guard-check-status").textContent = r.ok ? "Terminé." : "Échec : " + r.erreur;
  } finally {
    $("guard-check").disabled = false;
    renderGuard();
  }
});
$("guard-key-save").addEventListener("click", () => {
  const input = $("guard-key");
  try {
    if (!input.value.trim()) throw new Error("Saisissez une clé, ou utilisez « Retirer ».");
    NoxGuard.setPersonalKey(input.value);
    $("guard-key-status").textContent = "Clé enregistrée ; redémarrez NoxBrowser pour l'utiliser.";
  } catch (err) {
    $("guard-key-status").textContent = String(err.message || err);
  }
  input.value = "";
  renderGuard();
});
$("guard-key-clear").addEventListener("click", () => {
  NoxGuard.setPersonalKey("");
  $("guard-key").value = "";
  $("guard-key-status").textContent = "Clé retirée ; redémarrez NoxBrowser.";
  renderGuard();
});
renderGuard();
