// SPDX-License-Identifier: MPL-2.0
/**
 * NoxWatch (intégration expérimentale dans NoxBrowser) — journal local des anomalies
 * du navigateur. Rien ne quitte la machine.
 *
 * Ce qui est noté (données de Firefox uniquement) :
 *  - arrêt inattendu de la session précédente, avec le dernier état connu ;
 *  - plantage d'un processus (contenu, GPU) ;
 *  - script de page qui bloque un processus (rapport de blocage de Firefox) ;
 *  - blocage du processus principal (retard d'au moins 5 s du relevé périodique) ;
 *  - CPU élevé prolongé, mémoire en forte hausse ;
 *  - nouvelles erreurs graphiques signalées par gfxInfo ;
 *  - mémoire de Windows presque saturée (notification « memory-pressure » de Firefox).
 * Chaque relevé garde aussi la mémoire disponible de Windows et le nombre de processus,
 * fenêtres et onglets ; les 10 derniers relevés restent dans state.json, avec la dernière
 * sauvegarde NoxSession valide, pour le diagnostic qui suit un incident (NB-04).
 * Ce module ne diagnostique PAS le matériel : un plantage ou un blocage peut avoir
 * beaucoup de causes. La surveillance matérielle de NoxWatch sera un programme séparé,
 * qui fonctionnera même navigateur fermé ou bloqué.
 *
 * Coût : un relevé requestProcInfo (~30 ms) et l'écriture d'un petit fichier d'état
 * toutes les 60 s (réglable). Désactivable : noxbrowser.watch.enabled = false.
 * Stockage : <profil>/noxwatch/, rotation des journaux, plafond noxbrowser.watch.maxTotalKB.
 */

const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
const { AsyncShutdown } = ChromeUtils.importESModule("resource://gre/modules/AsyncShutdown.sys.mjs");
const NoxSystem = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxSystem.sys.mjs");

const P = "noxbrowser.watch.";
const pref = {
  enabled: () => Services.prefs.getBoolPref(P + "enabled", true),
  interval: () => Math.max(15, Services.prefs.getIntPref(P + "intervalSec", 60)) * 1000,
  maxTotalKB: () => Math.max(64, Services.prefs.getIntPref(P + "maxTotalKB", 1024)),
  maxFiles: () => Math.min(20, Math.max(2, Services.prefs.getIntPref(P + "maxFiles", 4))),
  cpuPct: () => Math.max(10, Services.prefs.getIntPref(P + "cpuThresholdPct", 80)),
  cpuSamples: () => Math.max(2, Services.prefs.getIntPref(P + "cpuSustainedSamples", 3)),
};

const HANG_MS = 5000;          // retard du relevé au-delà duquel on note un blocage
const SLEEP_GUESS_MS = 600000; // au-delà : probablement une mise en veille du PC, pas un blocage
const MEM_WINDOW_MS = 30 * 60000;

let started = false;
let dir = "";
let logPath = "";
let statePath = "";
let timer = null;
let expectedAt = 0;
let prevCpu = null;        // { at, total, perPid: Map }
let cpuHigh = 0;
let cpuAlerted = false;
let memHistory = [];       // [{ at, mb }]
let memAlertAt = 0;
let gfxFailures = 0;
let sleeping = false;
let queue = Promise.resolve();
const hangSeen = new Map(); // childID -> dernier signalement
let session = null;
let lastState = null;
let history = [];          // 10 derniers relevés
let previousRun = null;    // state.json de la session précédente, lu au démarrage
let lastSession = null;    // dernière sauvegarde NoxSession { id, at, kind }
let lowMemAt = 0;
const HISTORY = 10;

const iso = (t = Date.now()) => new Date(t).toISOString();
/** Site d'un processus ; jamais celui d'un processus de navigation privée. */
const siteOf = (origin) => (/privateBrowsingId=[1-9]/.test(origin || "") ? "(navigation privée)" : (origin || "").replace(/^https?:\/\//, "").replace(/\^.*$/, ""));
const mb = (b) => Math.round(b / 1048576);

function write(fn) {
  queue = queue.then(fn).catch((e) => console.error("[NoxWatch]", e));
  return queue;
}

/** Ajoute un événement au journal (une ligne JSON). */
export function log(type, msg, data = {}) {
  if (!started) return Promise.resolve();
  const line = JSON.stringify({ t: iso(), type, msg, data }) + "\n";
  return write(async () => {
    await IOUtils.writeUTF8(logPath, line, { mode: "appendOrCreate" });
    await rotateIfNeeded();
  });
}

async function rotateIfNeeded() {
  const files = pref.maxFiles();
  const perFile = Math.floor((pref.maxTotalKB() * 1024) / files);
  const st = await IOUtils.stat(logPath).catch(() => null);
  if (!st || st.size < perFile) return;
  for (let i = files - 1; i >= 1; i--) {
    const from = i === 1 ? logPath : PathUtils.join(dir, `noxwatch.${i - 1}.jsonl`);
    const to = PathUtils.join(dir, `noxwatch.${i}.jsonl`);
    if (await IOUtils.exists(from)) await IOUtils.move(from, to, { noOverwrite: false });
  }
  // Fichiers au-delà de la limite (si maxFiles a été réduit)
  for (let i = files; i < 20; i++) {
    const p = PathUtils.join(dir, `noxwatch.${i}.jsonl`);
    if (await IOUtils.exists(p)) await IOUtils.remove(p);
  }
}

async function saveState(clean) {
  if (!started) return;
  const body = JSON.stringify({ session: { ...session, clean }, last: lastState, history, noxsession: lastSession });
  await IOUtils.writeUTF8(statePath, body, { tmpPath: statePath + ".tmp" });
}

/* ---------------- relevé périodique ---------------- */

async function tick() {
  timer = null;
  if (!started) return;
  const now = Date.now();
  const late = now - expectedAt;
  if (!sleeping && late >= HANG_MS && late < SLEEP_GUESS_MS) {
    log("blocage-interface", `Le processus principal du navigateur n'a pas répondu pendant environ ${Math.round(late / 1000)} s.`,
      { retardMs: late });
  }
  try {
    const info = await ChromeUtils.requestProcInfo();
    const procs = [{ pid: info.pid, type: "browser", origin: "", memory: info.memory, cpuTime: info.cpuTime }, ...info.children];
    const totalMem = procs.reduce((s, p) => s + p.memory, 0);
    const totalCpu = procs.reduce((s, p) => s + p.cpuTime, 0);
    const perPid = new Map(procs.map((p) => [p.pid, p.cpuTime]));
    let cpuPct = null;
    let top = [];
    if (prevCpu && now > prevCpu.at) {
      const dt = (now - prevCpu.at) * 1e6; // ns
      const deltas = procs.map((p) => ({ p, d: p.cpuTime - (prevCpu.perPid.get(p.pid) ?? p.cpuTime) }));
      cpuPct = Math.max(0, deltas.reduce((s, x) => s + Math.max(0, x.d), 0) / dt * 100);
      top = deltas.sort((a, b) => b.d - a.d).slice(0, 3)
        .map((x) => ({ type: x.p.type, site: siteOf(x.p.origin), cpuPct: +(Math.max(0, x.d) / dt * 100).toFixed(1), memMB: mb(x.p.memory) }));
    }
    prevCpu = { at: now, total: totalCpu, perPid };

    // CPU élevé prolongé (en % d'un cœur, tous processus du navigateur)
    if (cpuPct !== null && cpuPct >= pref.cpuPct()) {
      cpuHigh++;
      if (cpuHigh >= pref.cpuSamples() && !cpuAlerted) {
        cpuAlerted = true;
        log("cpu-prolonge", `Utilisation CPU du navigateur élevée depuis environ ${Math.round(cpuHigh * pref.interval() / 60000)} min (${cpuPct.toFixed(0)} % d'un cœur).`, { cpuPct: +cpuPct.toFixed(1), top });
      }
    } else {
      if (cpuAlerted) log("cpu-retour", "Utilisation CPU du navigateur revenue sous le seuil.", { cpuPct: cpuPct === null ? null : +cpuPct.toFixed(1) });
      cpuHigh = 0;
      cpuAlerted = false;
    }

    // Mémoire en forte hausse : +50 % et au moins +1 Go en 30 min
    const totalMB = mb(totalMem);
    memHistory.push({ at: now, mb: totalMB });
    memHistory = memHistory.filter((m) => now - m.at <= MEM_WINDOW_MS);
    const oldest = memHistory[0];
    if (oldest && now - oldest.at >= MEM_WINDOW_MS / 2 && totalMB - oldest.mb >= 1024 && totalMB >= oldest.mb * 1.5 && now - memAlertAt > MEM_WINDOW_MS) {
      memAlertAt = now;
      const topMem = [...procs].sort((a, b) => b.memory - a.memory).slice(0, 3).map((p) => ({ type: p.type, site: siteOf(p.origin), memMB: mb(p.memory) }));
      log("memoire-hausse", `Mémoire du navigateur passée de ${oldest.mb} à ${totalMB} Mo en ${Math.round((now - oldest.at) / 60000)} min.`, { avantMB: oldest.mb, apresMB: totalMB, top: topMem });
    }

    checkGfx();

    let windows = 0;
    let tabs = 0;
    for (const w of Services.wm.getEnumerator("navigator:browser")) {
      windows++;
      tabs += w.gBrowser?.tabs.length ?? 0;
    }
    const sys = NoxSystem.memoryStatus();
    lastState = { t: iso(now), memMB: totalMB, memAvailMB: sys?.availMB ?? null, memLoadPct: sys?.loadPct ?? null, cpuPct: cpuPct === null ? null : +cpuPct.toFixed(1), processes: procs.length, windows, tabs, top, gfxErrors: gfxFailures };
    history.push(lastState);
    if (history.length > HISTORY) history = history.slice(-HISTORY);
    await write(() => saveState(false));
  } catch (e) {
    console.error("[NoxWatch] relevé", e);
  }
  schedule();
}

function schedule() {
  if (!started) return;
  const ms = pref.interval();
  expectedAt = Date.now() + ms;
  timer = setTimeout(tick, ms);
}

function checkGfx() {
  try {
    const gfx = Cc["@mozilla.org/gfx/info;1"].getService(Ci.nsIGfxInfo);
    const failures = gfx.getFailures({}) ?? [];
    if (failures.length > gfxFailures) {
      log("graphique", "Firefox signale de nouvelles erreurs graphiques.", { erreurs: failures.slice(gfxFailures, gfxFailures + 10) });
    }
    gfxFailures = failures.length;
  } catch { /* gfxInfo indisponible */ }
}

/* ---------------- observateurs ---------------- */

const observer = {
  observe(subject, topic, data) {
    try {
      if (topic === "ipc:content-shutdown") {
        const bag = subject.QueryInterface(Ci.nsIPropertyBag2);
        const abnormal = bag.hasKey("abnormal") && bag.getPropertyAsBool("abnormal");
        if (!abnormal) return;
        const dump = bag.hasKey("dumpID") ? bag.getPropertyAsAString("dumpID") : "";
        log("plantage-processus", "Un processus de contenu s'est arrêté anormalement (onglets ou panneaux concernés à recharger).",
          { childID: bag.hasKey("childID") ? bag.getPropertyAsUint64("childID") : null, rapportDePlantage: !!dump });
      } else if (topic === "compositor:process-aborted") {
        log("plantage-gpu", "Le processus graphique (GPU) de Firefox s'est arrêté ; Firefox le relance ou passe au rendu logiciel.", {});
      } else if (topic === "process-hang-report") {
        const r = subject.QueryInterface(Ci.nsIHangReport);
        const last = hangSeen.get(r.childID) ?? 0;
        if (Date.now() - last < 60000) return;
        hangSeen.set(r.childID, Date.now());
        let site = "";
        try { site = new URL(r.scriptFileName).hostname; } catch { /* script interne */ }
        log("script-bloquant", "Un script de page a bloqué un processus de contenu (rapport de blocage de Firefox).", { site, extension: r.addonId || null });
      } else if (topic === "memory-pressure") {
        if (data !== "low-memory" || Date.now() - lowMemAt < 600000) return;
        lowMemAt = Date.now();
        const sys = NoxSystem.memoryStatus();
        log("memoire-faible", "Firefox signale que la mémoire de Windows est presque saturée.", { memoireDisponibleMo: sys?.availMB ?? null, chargePct: sys?.loadPct ?? null });
      } else if (topic === "quit-application-granted") {
        if (session) session.shutdownRequested = true;
        write(() => saveState(false));
      } else if (topic === "sleep_notification") {
        sleeping = true;
      } else if (topic === "wake_notification") {
        sleeping = false;
        expectedAt = Date.now() + pref.interval();
      } else if (topic === "nsPref:changed" && data === P + "enabled") {
        if (pref.enabled()) start();
        else stop();
      }
    } catch (e) {
      console.error("[NoxWatch]", e);
    }
  },
};
const TOPICS = ["ipc:content-shutdown", "compositor:process-aborted", "process-hang-report", "sleep_notification", "wake_notification", "memory-pressure", "quit-application-granted"];

/* ---------------- démarrage / arrêt ---------------- */

let prefObserved = false;
let shutdownBlocker = null;

export async function start() {
  if (!prefObserved) {
    Services.prefs.addObserver(P + "enabled", observer);
    prefObserved = true;
  }
  if (started || !pref.enabled()) return;
  started = true;
  dir = PathUtils.join(PathUtils.profileDir, "noxwatch");
  logPath = PathUtils.join(dir, "noxwatch.jsonl");
  statePath = PathUtils.join(dir, "state.json");
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });

  // Session précédente : terminée proprement ?
  const prev = await IOUtils.readJSON(statePath).catch(() => null);
  previousRun = prev;
  if (prev?.session && prev.session.clean === false) {
    let crashId = null;
    try { crashId = Services.appinfo.lastRunCrashID || null; } catch { /* rapporteur de plantage absent */ }
    log("arret-inattendu", "La session précédente ne s'est pas terminée normalement (plantage, arrêt forcé, coupure ou redémarrage du PC).",
      { debutSession: prev.session.start, dernierEtatConnu: prev.last ?? null, rapportDePlantageFirefox: crashId });
  }
  session = { start: iso(), pid: Services.appinfo.processID, version: Services.appinfo.version, shutdownRequested: false };
  lastState = null;
  history = [];
  await write(() => saveState(false));
  log("demarrage", "Navigateur démarré.", { version: session.version });

  for (const t of TOPICS) Services.obs.addObserver(observer, t);
  shutdownBlocker = () => write(async () => {
    await IOUtils.writeUTF8(logPath, JSON.stringify({ t: iso(), type: "arret", msg: "Arrêt normal du navigateur.", data: {} }) + "\n", { mode: "appendOrCreate" });
    await saveState(true);
  });
  AsyncShutdown.profileBeforeChange.addBlocker("NoxWatch : état de fin de session", shutdownBlocker);

  checkGfx();
  prevCpu = null;
  schedule();
}

export function stop() {
  if (!started) return;
  log("arret-surveillance", "Surveillance NoxWatch désactivée.");
  if (timer) clearTimeout(timer);
  timer = null;
  for (const t of TOPICS) Services.obs.removeObserver(observer, t);
  if (shutdownBlocker) AsyncShutdown.profileBeforeChange.removeBlocker(shutdownBlocker);
  shutdownBlocker = null;
  // Désactivé volontairement : la session est marquée propre pour ne pas signaler un faux arrêt.
  write(() => saveState(true)).then(() => { started = false; });
}

/** Derniers événements (du plus récent au plus ancien), journaux tournés compris. */
export async function recent(limit = 200) {
  const d = dir || PathUtils.join(PathUtils.profileDir, "noxwatch");
  const out = [];
  const paths = [PathUtils.join(d, "noxwatch.jsonl")];
  for (let i = 1; i < 20; i++) paths.push(PathUtils.join(d, `noxwatch.${i}.jsonl`));
  for (const p of paths) {
    if (out.length >= limit) break;
    const text = await IOUtils.readUTF8(p).catch(() => null);
    if (text === null) continue;
    const lines = text.trim().split("\n").reverse();
    for (const l of lines) {
      if (out.length >= limit) break;
      try { out.push(JSON.parse(l)); } catch { /* ligne tronquée */ }
    }
  }
  return out;
}

export async function status() {
  const d = dir || PathUtils.join(PathUtils.profileDir, "noxwatch");
  let bytes = 0;
  for (const c of await IOUtils.getChildren(d).catch(() => [])) bytes += (await IOUtils.stat(c).catch(() => ({ size: 0 }))).size ?? 0;
  return { enabled: pref.enabled(), running: started, dir: d, bytes, maxTotalKB: pref.maxTotalKB(), intervalSec: pref.interval() / 1000, lastState };
}

export async function clear() {
  await write(async () => {
    const d = dir || PathUtils.join(PathUtils.profileDir, "noxwatch");
    for (const c of await IOUtils.getChildren(d).catch(() => [])) if (/noxwatch(\.\d+)?\.jsonl$/.test(c)) await IOUtils.remove(c);
  });
  return log("journal-efface", "Journal effacé par l'utilisateur.");
}

/** state.json de la session précédente (lu au démarrage), ou null. */
export function previous() {
  return previousRun;
}

/** Derniers relevés (au plus 10), du plus ancien au plus récent. */
export function history_() {
  return history.slice();
}
export { history_ as history };

/** Note la dernière sauvegarde NoxSession valide ; écrite avec le prochain relevé. */
export function noteSession(info) {
  lastSession = info;
}

/* ================= Consommation en direct (NB-07) =================
 * Un seul échantillonneur pour NoxControl et l'indicateur de la barre d'outils. Il ne tourne que si l'un d'eux
 * est visible (relevé toutes les 3 à 5 s, noxbrowser.monitor.intervalSec, 4 par défaut) et s'arrête aussitôt
 * sinon : aucun processus, aucun fil, aucune requête Windows ouverte quand personne ne regarde.
 * Sources : Gecko (ChromeUtils.requestProcInfo : mémoire et temps CPU de chaque processus du navigateur ;
 * nsIGfxInfo : mémoire de la carte graphique) et Windows (NoxSystem : CPU du PC, compteurs GPU et mémoire
 * vidéo, mémoire physique). Le coût de la surveillance est mesuré à chaque relevé. */

const MP = "noxbrowser.monitor.";
const mon = {
  interval: () => Math.min(5, Math.max(3, Services.prefs.getIntPref(MP + "intervalSec", 4))) * 1000,
  seuil: (k, d) => Services.prefs.getIntPref(MP + "seuil." + k, d),
};
const RING = 225; // 15 min à 4 s
const AI_PANELS = /^nox-panel-(chatgpt|claude|gemini|lechat|mistral|perplexity|copilot|deepseek|grok)/;
const AI_HOSTS_DEFAULT = ["chatgpt.com", "chat.openai.com", "claude.ai", "gemini.google.com", "chat.mistral.ai", "perplexity.ai", "copilot.microsoft.com", "chat.deepseek.com", "grok.com", "aistudio.google.com"];
const IGNORED_GPU_APPS = new Set(["dwm.exe", "csrss.exe", "explorer.exe"]); // composition de l'affichage de Windows

const watchers = new Map(); // fonction -> { active }
let liveTimer = null;
let liveRunning = false;
let gpu = null;
let prevLive = null; // { at, sys, cpu: Map(pid -> ns) }
let liveSince = null;
let lastSample = null;
let ring = [];
let sessionMax = {};
const episodes = {}; // indicateur -> pic en cours
let peaks = null; // pics terminés (persistés)
let comparison = {};
const cost = { n: 0, mainMs: 0, mainMax: 0, workerMs: 0, workerMax: 0, wallMs: 0, wallMax: 0 };

const PEAKS = {
  navCpu: { label: "CPU de NoxBrowser", unite: "%", seuil: () => mon.seuil("navCpuPct", 15) },
  navGpu: { label: "GPU de NoxBrowser", unite: "%", seuil: () => mon.seuil("navGpuPct", 20) },
  navMem: { label: "Mémoire de NoxBrowser", unite: "o", seuil: () => mon.seuil("navMemMo", 3072) * 1048576 },
  navVram: { label: "Mémoire vidéo dédiée de NoxBrowser", unite: "o", seuil: () => mon.seuil("navVramMo", 1024) * 1048576 },
  pcCpu: { label: "CPU du PC", unite: "%", seuil: () => mon.seuil("pcCpuPct", 80) },
  pcGpu: { label: "GPU du PC", unite: "%", seuil: () => mon.seuil("pcGpuPct", 80) },
};
const CONTEXTES = { seul: "NoxBrowser seul (sans panneau IA, Messenger ni jeu)", ia: "Panneaux IA ouverts", messenger: "Messenger actif", jeu: "Jeu ou application 3D en cours" };

const peaksPath = () => PathUtils.join(PathUtils.profileDir, "noxwatch", "pics.json");
async function loadPeaks() {
  if (peaks) return peaks;
  peaks = (await IOUtils.readJSON(peaksPath()).catch(() => null))?.pics ?? [];
  return peaks;
}
function savePeaks() {
  const list = peaks.slice(-50);
  peaks = list;
  write(async () => {
    await IOUtils.makeDirectory(PathUtils.parent(peaksPath()), { ignoreExisting: true });
    await IOUtils.writeJSON(peaksPath(), { format: 1, pics: list }, { tmpPath: peaksPath() + ".tmp" });
  });
}

/** Pages IA et Messenger chargées (panneaux et onglets) et processus qui les hébergent. */
function pagesConnues(procOfWindow) {
  let aiHosts = AI_HOSTS_DEFAULT;
  try { const v = JSON.parse(Services.prefs.getStringPref("noxbrowser.tabs.aiHosts", "")); if (Array.isArray(v)) aiHosts = v; } catch { /* défaut */ }
  const isAi = (h) => aiHosts.some((a) => h === a || h.endsWith("." + a));
  const isMessenger = (h) => h === "messenger.com" || h.endsWith(".messenger.com");
  const r = { iaPanneaux: [], iaOnglets: [], messenger: [], pids: { ia: new Set(), messenger: new Set() } };
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const doc = win.document;
    for (const host of doc.querySelectorAll('browser[id^="sidebar-panel-"]')) {
      const id = host.id.replace(/^sidebar-panel-/, "");
      const cb = host.browsingContext?.associatedWindow?.floorpWebPanelContentBrowser;
      if (!cb) continue;
      const h = hostOf(cb.currentURI?.spec);
      const pid = procOfWindow.get(cb.outerWindowID);
      if (/^nox-panel-messenger/.test(id) || isMessenger(h)) { r.messenger.push(h || id); if (pid) r.pids.messenger.add(pid); }
      else if (AI_PANELS.test(id) || isAi(h)) { r.iaPanneaux.push(h || id); if (pid) r.pids.ia.add(pid); }
    }
    for (const tab of win.gBrowser?.tabs ?? []) {
      const b = tab.linkedBrowser;
      if (!b || !tab.linkedPanel || tab.hasAttribute("pending")) continue; // onglet déchargé
      const h = hostOf(b.currentURI?.spec);
      const pid = procOfWindow.get(b.outerWindowID);
      if (isMessenger(h)) { r.messenger.push(h); if (pid) r.pids.messenger.add(pid); }
      else if (isAi(h)) { r.iaOnglets.push(h); if (pid) r.pids.ia.add(pid); }
    }
  }
  return r;
}

async function sample() {
  const t0 = ChromeUtils.now();
  const info = await ChromeUtils.requestProcInfo();
  const t1 = ChromeUtils.now();
  const now = Date.now();
  const procs = [{ pid: info.pid, type: "browser", origin: "", memory: info.memory, cpuTime: info.cpuTime, windows: [] }, ...info.children];
  const pids = new Set(procs.map((p) => p.pid));
  const sys = NoxSystem.systemTimes();
  const cores = NoxSystem.logicalProcessors();
  if (!cores) throw new Error("nombre de processeurs illisible : CPU non mesuré");
  const procOfWindow = new Map();
  for (const c of info.children) for (const w of c.windows || []) procOfWindow.set(w.outerWindowId, c.pid);

  // CPU : temps processeur de chaque processus entre deux relevés, en % de toute la machine (comme le PC)
  const cpuMap = new Map(procs.map((p) => [p.pid, p.cpuTime]));
  let navCpu = null;
  const pidCpu = new Map();
  if (prevLive && now > prevLive.at) {
    const dtNs = (now - prevLive.at) * 1e6;
    let s = 0;
    for (const p of procs) {
      const before = prevLive.cpu.get(p.pid);
      if (before === undefined) continue; // processus nouveau : compté au relevé suivant
      const d = Math.max(0, p.cpuTime - before);
      pidCpu.set(p.pid, (d / dtNs) * 100 / cores);
      s += d;
    }
    navCpu = Math.min(100, (s / dtNs) * 100 / cores);
  }
  const pcCpu = prevLive ? NoxSystem.systemCpuPct(prevLive.sys, sys) : null;
  const mem = NoxSystem.memoryStatus();
  const tg0 = ChromeUtils.now();
  const g = gpu ? await gpu.read(pids) : { error: "compteurs GPU fermés" };
  const tg1 = ChromeUtils.now();
  let vramCap = null;
  try { const mbCap = Cc["@mozilla.org/gfx/info;1"].getService(Ci.nsIGfxInfo).adapterRAM; if (mbCap > 0) vramCap = mbCap * 1048576; } catch { /* inconnu */ }

  // Contextes : panneaux IA, Messenger, jeu (application hors NoxBrowser qui charge fortement le GPU)
  const pages = pagesConnues(procOfWindow);
  let jeu = null;
  const fg = NoxSystem.foregroundPid();
  for (const a of g.autres ?? []) {
    if (a.gpu < mon.seuil("jeuGpuPct", 25)) break;
    const name = NoxSystem.processName(a.pid);
    if (name && IGNORED_GPU_APPS.has(name.toLowerCase())) continue;
    jeu = { nom: name ?? `processus ${a.pid}`, gpu: +a.gpu.toFixed(1), premierPlan: a.pid === fg };
    break;
  }
  const part = (set) => {
    const list = procs.filter((p) => set.has(p.pid));
    return list.length ? { processus: list.length, memoire: list.reduce((s, p) => s + p.memory, 0), cpu: navCpu === null ? null : list.reduce((s, p) => s + (pidCpu.get(p.pid) ?? 0), 0) } : null;
  };
  const top = [...procs].sort((a, b) => (pidCpu.get(b.pid) ?? 0) - (pidCpu.get(a.pid) ?? 0))[0];
  const s = {
    t: now,
    intervalle: mon.interval(),
    navigateur: {
      cpu: navCpu, memoire: procs.reduce((x, p) => x + p.memory, 0), processus: procs.length,
      gpu: g.error ? null : g.gpuNav ?? null, vramDediee: g.error ? null : g.vramDedNav ?? null, vramPartagee: g.error ? null : g.vramSharedNav ?? null,
    },
    pc: {
      cpu: pcCpu, coeurs: cores,
      memoireUtilisee: mem ? (mem.totalMB - mem.availMB) * 1048576 : null, memoireTotale: mem ? mem.totalMB * 1048576 : null,
      gpu: g.error ? null : g.gpuPc ?? null, vramDediee: g.error ? null : g.vramDedPc ?? null, vramPartagee: g.error ? null : g.vramSharedPc ?? null,
      vramCapacite: vramCap, processus: g.error ? null : g.processusPc ?? null,
    },
    gpuErreur: g.error ?? g.gpuErreur ?? null,
    contextes: { ia: pages.iaPanneaux.length > 0, messenger: pages.messenger.length > 0, jeu },
    parts: { ia: part(pages.pids.ia), messenger: part(pages.pids.messenger) },
    pages: { iaPanneaux: pages.iaPanneaux, iaOnglets: pages.iaOnglets, messenger: pages.messenger },
    plusActif: top && navCpu !== null ? { type: top.type, site: siteOf(top.origin), cpu: +(pidCpu.get(top.pid) ?? 0).toFixed(1) } : null,
    procInfo: info, // pour NoxControl (détail par onglet et panneau) : un seul relevé Gecko par cycle
  };
  prevLive = { at: now, sys, cpu: cpuMap };
  const t2 = ChromeUtils.now();
  // Coût : calcul sur le fil principal (hors attentes du relevé Gecko et des compteurs GPU, faits sur d'autres
  // fils), temps de calcul du fil des compteurs GPU, durée totale
  const main = (tg0 - t1) + (t2 - tg1);
  const fil = g.ms ?? 0;
  cost.n++; cost.mainMs += main; cost.mainMax = Math.max(cost.mainMax, main);
  cost.workerMs += fil; cost.workerMax = Math.max(cost.workerMax, fil);
  cost.wallMs += t2 - t0; cost.wallMax = Math.max(cost.wallMax, t2 - t0);
  s.cout = { filPrincipalMs: +main.toFixed(2), filGpuMs: +fil.toFixed(2), dureeMs: +(t2 - t0).toFixed(1) };
  return s;
}

function account(s) {
  const n = s.navigateur, p = s.pc;
  const point = { t: s.t, navCpu: n.cpu, navMem: n.memoire, navGpu: n.gpu, navVram: n.vramDediee, pcCpu: p.cpu, pcGpu: p.gpu };
  ring.push(point);
  if (ring.length > RING) ring = ring.slice(-RING);
  // Maxima de la session de surveillance
  for (const [k, v] of Object.entries(point)) if (k !== "t" && v !== null && v !== undefined && !(sessionMax[k]?.v >= v)) sessionMax[k] = { v, t: s.t };
  // Comparaison par contexte (un relevé peut compter dans plusieurs contextes)
  const keys = [];
  if (s.contextes.ia) keys.push("ia");
  if (s.contextes.messenger) keys.push("messenger");
  if (s.contextes.jeu) keys.push("jeu");
  if (!keys.length) keys.push("seul");
  for (const k of keys) {
    const c = comparison[k] ??= { n: 0, duree: 0, sum: {}, cnt: {}, max: {} };
    c.n++; c.duree += s.intervalle;
    for (const [m, v] of [["navCpu", n.cpu], ["navMem", n.memoire], ["navGpu", n.gpu], ["navVram", n.vramDediee], ["pcCpu", p.cpu], ["pcGpu", p.gpu], ["iaMem", s.parts.ia?.memoire], ["messengerMem", s.parts.messenger?.memoire]]) {
      if (v === null || v === undefined) continue;
      c.sum[m] = (c.sum[m] ?? 0) + v; c.cnt[m] = (c.cnt[m] ?? 0) + 1; c.max[m] = Math.max(c.max[m] ?? 0, v);
    }
  }
  // Pics : épisode au-dessus du seuil, gardé avec sa valeur maximale, sa durée et le contexte
  const ctx = [s.contextes.ia && "panneaux IA", s.contextes.messenger && "Messenger", s.contextes.jeu && `jeu ou application 3D (${s.contextes.jeu.nom})`].filter(Boolean);
  for (const [k, def] of Object.entries(PEAKS)) {
    const v = point[k];
    const e = episodes[k];
    if (v !== null && v !== undefined && v >= def.seuil()) {
      if (!e) episodes[k] = { indicateur: k, libelle: def.label, unite: def.unite, seuil: def.seuil(), debut: s.t, fin: s.t, max: v, aMax: s.t, contexte: ctx, processus: s.plusActif };
      else { e.fin = s.t; if (v > e.max) Object.assign(e, { max: v, aMax: s.t, contexte: ctx, processus: s.plusActif }); }
    } else if (e && v !== null && v !== undefined) {
      delete episodes[k];
      e.dureeS = Math.round((e.fin - e.debut + s.intervalle) / 1000);
      peaks.push(e);
      savePeaks();
    }
  }
}

async function liveTick() {
  liveTimer = null;
  if (!anyActive()) return pauseLive();
  liveRunning = true;
  try {
    gpu ??= new NoxSystem.GpuCounters();
    await loadPeaks();
    const s = await sample();
    lastSample = s;
    account(s);
    for (const [fn, w] of watchers) { if (w.active()) try { fn(s); } catch (e) { console.error("[NoxWatch] direct", e); } }
  } catch (e) {
    console.error("[NoxWatch] relevé direct", e);
  }
  if (anyActive()) liveTimer = setTimeout(liveTick, mon.interval());
  else pauseLive();
}

function anyActive() {
  for (const w of watchers.values()) { try { if (w.active()) return true; } catch { /* fenêtre fermée */ } }
  return false;
}

function pauseLive() {
  if (liveTimer) clearTimeout(liveTimer);
  liveTimer = null;
  liveRunning = false;
  gpu?.close();
  gpu = null;
  prevLive = null; // après une pause, la première mesure de CPU repart de zéro (affichée « mesure… »)
  for (const e of Object.values(episodes)) { if (e) { e.dureeS = Math.round((e.fin - e.debut) / 1000); e.interrompu = true; peaks?.push(e); } }
  for (const k of Object.keys(episodes)) delete episodes[k];
  if (peaks) savePeaks();
}

/**
 * S'abonne aux relevés en direct. `active()` dit si l'abonné est visible ; quand aucun ne l'est, les relevés
 * s'arrêtent. Retourne la fonction de désabonnement.
 */
export function subscribe(fn, { active = () => true } = {}) {
  watchers.set(fn, { active });
  liveSince ??= Date.now();
  wake();
  return () => { watchers.delete(fn); if (!anyActive()) pauseLive(); };
}

/** À appeler quand un abonné redevient visible (fenêtre restaurée, page affichée). */
export function wake() {
  if (!liveTimer && !liveRunning && anyActive()) liveTimer = setTimeout(liveTick, 0);
}

/** État de la surveillance en direct : dernier relevé, historique court, pics, comparaison, coût. */
export async function live() {
  await loadPeaks();
  const avg = (c, m) => (c.cnt[m] ? c.sum[m] / c.cnt[m] : null);
  return {
    actif: liveRunning || !!liveTimer, depuis: liveSince, intervalleS: mon.interval() / 1000, dernier: lastSample, historique: ring.slice(),
    maxSession: { ...sessionMax },
    pics: [...peaks].reverse(), picsEnCours: Object.values(episodes).filter(Boolean),
    comparaison: Object.fromEntries(Object.entries(comparison).map(([k, c]) => [k, {
      libelle: CONTEXTES[k], releves: c.n, dureeS: Math.round(c.duree / 1000),
      moyenne: Object.fromEntries(Object.keys(c.sum).map((m) => [m, avg(c, m)])), max: { ...c.max },
    }])),
    cout: cost.n ? { releves: cost.n, filPrincipalMoyenMs: cost.mainMs / cost.n, filPrincipalMaxMs: cost.mainMax,
      filGpuMoyenMs: cost.workerMs / cost.n, filGpuMaxMs: cost.workerMax, dureeMoyenneMs: cost.wallMs / cost.n, dureeMaxMs: cost.wallMax,
      // calcul NoxBrowser (fil principal + fil des compteurs GPU) rapporté à l'intervalle ; le relevé Gecko des
      // processus et le coût propre de PDH dans Windows sont dans la mesure A/B du rapport
      partDUnCoeurPct: ((cost.mainMs + cost.workerMs) / cost.n) / mon.interval() * 100 } : null,
    seuils: Object.fromEntries(Object.entries(PEAKS).map(([k, d]) => [k, { libelle: d.label, seuil: d.seuil(), unite: d.unite }])),
  };
}

/** Efface l'historique des pics (fichier compris) et la comparaison de la session. */
export async function clearLive() {
  peaks = [];
  savePeaks();
  comparison = {};
  sessionMax = {};
  ring = [];
  for (const k of Object.keys(cost)) cost[k] = 0;
  liveSince = watchers.size ? Date.now() : null;
}

/* ---------------- indicateur de la barre d'outils ---------------- */
const IND_ID = "nox-conso-button";
const IND_PREF = MP + "indicator";
const fmtGo = (b) => (b === null || b === undefined ? "—" : b >= 1073741824 ? `${(b / 1073741824).toFixed(1).replace(".", ",")} Go` : `${Math.round(b / 1048576)} Mo`);
const fmtP = (v) => (v === null || v === undefined ? "…" : `${Math.round(v)} %`);
let indUnsub = null;
let indStarted = false;

function indicatorText(s) {
  const n = s?.navigateur;
  if (!n) return "NoxBrowser : mesure…";
  return `CPU ${fmtP(n.cpu)} · ${fmtGo(n.memoire)} · GPU ${s.gpuErreur ? "—" : fmtP(n.gpu)}`;
}
function indicatorTip(s) {
  if (!s) return "Consommation de NoxBrowser : première mesure en cours. Clic : NoxControl.";
  const n = s.navigateur, p = s.pc;
  return [
    "NoxBrowser (tous ses processus) :",
    `  CPU ${fmtP(n.cpu)} de la machine · mémoire ${fmtGo(n.memoire)} · ${n.processus} processus`,
    `  GPU ${fmtP(n.gpu)} · mémoire vidéo dédiée ${fmtGo(n.vramDediee)}, partagée ${fmtGo(n.vramPartagee)}`,
    "PC entier (tous les programmes) :",
    `  CPU ${fmtP(p.cpu)} · mémoire ${fmtGo(p.memoireUtilisee)} sur ${fmtGo(p.memoireTotale)} · GPU ${fmtP(p.gpu)}`,
    s.contextes.jeu ? `En cours : ${s.contextes.jeu.nom} (GPU ${Math.round(s.contextes.jeu.gpu)} %)` : "",
    s.gpuErreur ? `GPU : ${s.gpuErreur}` : "",
    `Relevé toutes les ${s.intervalle / 1000} s tant que cet indicateur est visible. Clic : NoxControl.`,
  ].filter(Boolean).join("\n");
}
function indicatorNodes() {
  const out = [];
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    const node = win.document.getElementById(IND_ID);
    if (node) out.push(node);
  }
  return out;
}
function paintIndicator(s) {
  for (const node of indicatorNodes()) {
    node.setAttribute("label", indicatorText(s));
    node.setAttribute("tooltiptext", indicatorTip(s));
    const hot = (s?.navigateur?.cpu ?? 0) >= PEAKS.navCpu.seuil() || (s?.navigateur?.gpu ?? 0) >= PEAKS.navGpu.seuil();
    node.toggleAttribute("nox-conso-haut", hot);
  }
}
/** Visible = au moins une fenêtre non réduite dont la barre affiche l'indicateur. Une fenêtre seulement recouverte
 * (par un jeu en plein écran, par exemple) continue d'être mesurée : c'est ce qui permet la comparaison avec un
 * jeu en cours. Réduire la fenêtre ou désactiver l'indicateur suspend les relevés. */
function indicatorVisible() {
  for (const node of indicatorNodes()) {
    const win = node.ownerDocument?.defaultView;
    if (win && win.windowState !== win.STATE_MINIMIZED && node.isConnected && node.getBoundingClientRect().width > 0) return true;
  }
  return false;
}

function syncIndicator() {
  const { CustomizableUI } = ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs");
  const on = Services.prefs.getBoolPref(IND_PREF, false);
  const exists = !!CustomizableUI.getWidget(IND_ID)?.provider && CustomizableUI.getWidget(IND_ID).type !== "custom";
  if (!on) {
    indUnsub?.();
    indUnsub = null;
    if (exists) CustomizableUI.destroyWidget(IND_ID);
    return;
  }
  if (!exists) {
    CustomizableUI.createWidget({
      id: IND_ID,
      type: "button",
      label: "NoxBrowser : mesure…",
      tooltiptext: "Consommation de NoxBrowser. Clic : NoxControl.",
      defaultArea: CustomizableUI.AREA_NAVBAR,
      removable: true,
      onBeforeCreated(doc) {
        try { doc.defaultView.windowUtils.loadSheetUsingURIString("chrome://noxbrowser/content/noxcontrol/indicateur.css", doc.defaultView.windowUtils.AUTHOR_SHEET); } catch { /* déjà chargée */ }
        const win = doc.defaultView;
        if (!win.gNoxConsoWake) {
          win.gNoxConsoWake = () => wake();
          win.addEventListener("visibilitychange", win.gNoxConsoWake);
          win.addEventListener("sizemodechange", win.gNoxConsoWake);
        }
      },
      onCreated(node) { paintIndicator(lastSample); },
      onCommand(e) {
        const win = e.target.ownerDocument.defaultView;
        win.switchToTabHavingURI("chrome://noxbrowser/content/noxcontrol/index.html#consommation", true, { ignoreFragment: "whenComparing" });
      },
    });
  }
  indUnsub ??= subscribe(paintIndicator, { active: indicatorVisible });
}

/** Démarre l'indicateur (selon noxbrowser.monitor.indicator), indépendamment du journal NoxWatch. */
export function startIndicator() {
  if (indStarted) return;
  indStarted = true;
  Services.prefs.addObserver(IND_PREF, () => syncIndicator());
  syncIndicator();
  // Le bouton retiré puis remis par « Personnaliser » : reprise des relevés
  const { CustomizableUI } = ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs");
  CustomizableUI.addListener({ onWidgetAdded: (id) => { if (id === IND_ID) wake(); }, onCustomizeEnd: () => wake() });
  Services.obs.addObserver(() => wake(), "browser-delayed-startup-finished");
}
