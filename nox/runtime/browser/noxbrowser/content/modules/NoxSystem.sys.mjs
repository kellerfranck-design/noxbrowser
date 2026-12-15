// SPDX-License-Identifier: MPL-2.0
/**
 * NoxSystem — indices système locaux utilisés par NoxSession et NoxWatch, et
 * classement de la cause probable d'un arrêt de session.
 *
 * Tout est lu localement, rien n'est envoyé :
 *  - heure de démarrage de Windows (GetTickCount64) et mémoire disponible
 *    (GlobalMemoryStatusEx), via js-ctypes, sans dépendance ajoutée ;
 *  - journaux d'événements Windows (wevtutil.exe, outil intégré à Windows), lus
 *    UNIQUEMENT au démarrage qui suit un arrêt anormal, filtrés sur la période de la
 *    session interrompue : plantage ou blocage de floorp.exe (Application Error 1000,
 *    Application Hang 1002), arrêt anormal de Windows (Kernel-Power 41, EventLog 6008,
 *    écran bleu WER 1001), arrêt normal de Windows (EventLog 6006, Kernel-General 13).
 *
 * Ces indices permettent de distinguer des cas ; ils ne permettent PAS de diagnostiquer
 * le matériel. Une cause est donnée comme « établie » seulement si un événement l'atteste.
 */

const isWin = Services.appinfo.OS === "WINNT";
let k32 = null;
let fn = null;

function kernel32() {
  if (!isWin) return null;
  if (fn) return fn;
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  k32 = ctypes.open("kernel32.dll");
  const MEMORYSTATUSEX = new ctypes.StructType("MEMORYSTATUSEX", [
    { dwLength: ctypes.uint32_t }, { dwMemoryLoad: ctypes.uint32_t },
    { ullTotalPhys: ctypes.uint64_t }, { ullAvailPhys: ctypes.uint64_t },
    { ullTotalPageFile: ctypes.uint64_t }, { ullAvailPageFile: ctypes.uint64_t },
    { ullTotalVirtual: ctypes.uint64_t }, { ullAvailVirtual: ctypes.uint64_t },
    { ullAvailExtendedVirtual: ctypes.uint64_t },
  ]);
  fn = {
    ctypes,
    MEMORYSTATUSEX,
    tick: k32.declare("GetTickCount64", ctypes.winapi_abi, ctypes.uint64_t),
    mem: k32.declare("GlobalMemoryStatusEx", ctypes.winapi_abi, ctypes.bool, MEMORYSTATUSEX.ptr),
  };
  return fn;
}

const num = (u64) => Number(u64.toString());

/** Heure (ms epoch) du dernier démarrage de Windows, ou null. Inclut le temps de veille. */
export function bootTime() {
  try {
    const f = kernel32();
    return f ? Date.now() - num(f.tick()) : null;
  } catch (e) {
    console.error("[NoxSystem] bootTime", e);
    return null;
  }
}

/** Mémoire physique : { totalMB, availMB, loadPct } (Windows), ou null. */
export function memoryStatus() {
  try {
    const f = kernel32();
    if (!f) return null;
    const st = new f.MEMORYSTATUSEX();
    st.dwLength = f.MEMORYSTATUSEX.size;
    if (!f.mem(st.address())) return null;
    return {
      totalMB: Math.round(num(st.ullTotalPhys) / 1048576),
      availMB: Math.round(num(st.ullAvailPhys) / 1048576),
      loadPct: st.dwMemoryLoad,
    };
  } catch (e) {
    console.error("[NoxSystem] memoryStatus", e);
    return null;
  }
}

/* ---------------- journaux d'événements Windows ---------------- */

const EVENT_QUERIES = {
  Application:
    "*[System[(Provider[@Name='Application Error'] and EventID=1000) or (Provider[@Name='Application Hang'] and EventID=1002)] and System[TimeCreated[@SystemTime>='%SINCE%']]]",
  System:
    "*[System[(Provider[@Name='Microsoft-Windows-Kernel-Power'] and EventID=41) or (Provider[@Name='EventLog'] and (EventID=6008 or EventID=6006)) or (Provider[@Name='Microsoft-Windows-Kernel-General'] and EventID=13) or (Provider[@Name='Microsoft-Windows-WER-SystemErrorReporting'] and EventID=1001)] and System[TimeCreated[@SystemTime>='%SINCE%']]]",
};

async function wevtutil(log, sinceIso) {
  const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");
  const exe = PathUtils.join(Services.dirsvc.get("SysD", Ci.nsIFile).path, "wevtutil.exe");
  const proc = await Subprocess.call({
    command: exe,
    arguments: ["qe", log, "/q:" + EVENT_QUERIES[log].replace("%SINCE%", sinceIso), "/f:xml", "/c:50", "/rd:true"],
    stderr: "pipe",
  });
  let out = "";
  let chunk;
  while ((chunk = await proc.stdout.readString())) out += chunk;
  const { exitCode } = await proc.wait();
  if (exitCode !== 0) throw new Error(`wevtutil ${log} : code ${exitCode}`);
  return out;
}

function parseEvents(xml) {
  const out = [];
  for (const m of xml.matchAll(/<Event [\s\S]*?<\/Event>/g)) {
    const ev = m[0];
    const provider = /<Provider Name=['"]([^'"]+)['"]/.exec(ev)?.[1] ?? "";
    const id = Number(/<EventID[^>]*>(\d+)<\/EventID>/.exec(ev)?.[1] ?? 0);
    const at = /<TimeCreated SystemTime=['"]([^'"]+)['"]/.exec(ev)?.[1] ?? "";
    const data = [...ev.matchAll(/<Data(?: Name=['"]([^'"]*)['"])?>([^<]*)<\/Data>/g)].map((d) => ({ name: d[1] ?? "", value: d[2] }));
    out.push({ provider, id, at, data });
  }
  return out;
}

/**
 * Événements Windows utiles depuis `since` (ms epoch). Chaque journal est lu à part : une
 * erreur de lecture est rapportée, pas masquée.
 * @returns {{ events: object[], errors: string[] }}
 */
export async function windowsEvents(since) {
  const res = { events: [], errors: [] };
  if (!isWin) return res;
  const sinceIso = new Date(since).toISOString();
  for (const log of ["Application", "System"]) {
    try {
      res.events.push(...parseEvents(await wevtutil(log, sinceIso)).map((e) => ({ log, ...e })));
    } catch (e) {
      res.errors.push(String(e.message || e));
    }
  }
  return res;
}

/** L'événement concerne-t-il le processus floorp.exe de PID `pid` ? */
function isOurProcess(ev, exeName, pid) {
  const values = ev.data.map((d) => d.value.trim());
  if (!values.some((v) => v.toLowerCase() === exeName)) return false;
  if (!pid) return true;
  const hex = "0x" + pid.toString(16);
  const pidField = ev.data.find((d) => /processid/i.test(d.name));
  if (pidField) return pidField.value.trim().toLowerCase() === hex || Number(pidField.value) === pid;
  // Journal sans noms de champs : on cherche le PID en hexadécimal parmi les valeurs
  return values.some((v) => v.toLowerCase() === hex);
}

/* ---------------- classement ---------------- */

export const KINDS = {
  "fermeture-normale": "fermeture normale",
  "plantage-navigateur": "plantage du navigateur",
  "blocage-arrete": "navigateur bloqué puis fermé de force",
  "arret-windows-inattendu": "arrêt inattendu de Windows",
  "arret-windows": "arrêt ou redémarrage de Windows pendant que le navigateur était ouvert",
  "fermeture-interrompue": "fermeture du navigateur interrompue",
  "arret-force": "arrêt forcé du navigateur",
  "inconnue": "cause inconnue",
};

/**
 * Classe la fin de la session précédente. Fonction pure (testable avec des indices fictifs).
 * @param {object} ev indices :
 *   clean            la session s'est terminée normalement (NoxSession)
 *   firefoxCrashed   avis de SessionStore (session restée « running »), ou null
 *   crashReportId    identifiant de rapport de plantage de Firefox, ou null
 *   shutdownRequested la fermeture avait été demandée (quit-application-granted)
 *   lastAlive        dernier signe de vie connu (ms epoch), ou null
 *   pid              PID du processus principal de la session interrompue
 *   bootTime         démarrage actuel de Windows (ms epoch), ou null
 *   events           événements Windows (windowsEvents), ou null si non lus
 *   eventErrors      erreurs de lecture des journaux
 *   exeName          nom de l'exécutable (« floorp.exe »)
 * @returns {{ kind, label, confidence, clues: string[] }}
 */
export function classify(ev) {
  const clues = [];
  const out = (kind, confidence) => ({ kind, label: KINDS[kind], confidence, clues });
  if (ev.clean) {
    if (ev.firefoxCrashed) clues.push("Firefox considère pourtant la session comme interrompue : avis divergents.");
    return ev.firefoxCrashed ? out("inconnue", "inconnue") : out("fermeture-normale", "établie");
  }
  const exe = (ev.exeName || "floorp.exe").toLowerCase();
  const events = ev.events ?? [];
  const after = (e) => !ev.lastAlive || Date.parse(e.at) >= ev.lastAlive - 120000;
  const appCrash = events.find((e) => e.provider === "Application Error" && e.id === 1000 && isOurProcess(e, exe, ev.pid));
  const appHang = events.find((e) => e.provider === "Application Hang" && e.id === 1002 && isOurProcess(e, exe, ev.pid));
  const bugcheck = events.find((e) => e.provider === "Microsoft-Windows-WER-SystemErrorReporting" && e.id === 1001 && after(e));
  const dirty = events.find((e) => ((e.provider === "Microsoft-Windows-Kernel-Power" && e.id === 41) || (e.provider === "EventLog" && e.id === 6008)) && after(e));
  const cleanOs = events.find((e) => ((e.provider === "EventLog" && e.id === 6006) || (e.provider === "Microsoft-Windows-Kernel-General" && e.id === 13)) && after(e));
  const rebooted = ev.bootTime && ev.lastAlive ? ev.bootTime > ev.lastAlive : null;

  if (ev.lastAlive) clues.push(`Dernier signe de vie du navigateur : ${new Date(ev.lastAlive).toLocaleString()}.`);
  if (ev.events === null || ev.events === undefined) clues.push("Journaux d'événements Windows non consultés.");
  for (const e of ev.eventErrors ?? []) clues.push(`Lecture d'un journal Windows impossible : ${e}.`);

  if (ev.crashReportId) {
    clues.push(`Rapport de plantage de Firefox présent (${ev.crashReportId}).`);
    return out("plantage-navigateur", "établie");
  }
  if (appCrash) {
    clues.push(`Windows a enregistré un plantage de ${exe} (Application Error 1000, ${appCrash.at}).`);
    return out("plantage-navigateur", "établie");
  }
  if (appHang) {
    clues.push(`Windows a enregistré que ${exe} ne répondait plus avant sa fermeture (Application Hang 1002, ${appHang.at}).`);
    return out("blocage-arrete", "établie");
  }
  if (rebooted) {
    clues.push(`Windows a redémarré (${new Date(ev.bootTime).toLocaleString()}) après le dernier signe de vie du navigateur.`);
    if (bugcheck) {
      clues.push(`Écran bleu enregistré par Windows (WER 1001, ${bugcheck.at}).`);
      return out("arret-windows-inattendu", "établie");
    }
    if (dirty) {
      clues.push(`Windows signale un arrêt sans fermeture correcte (${dirty.provider} ${dirty.id}, ${dirty.at}) : coupure, plantage système, réinitialisation…`);
      return out("arret-windows-inattendu", "établie");
    }
    if (cleanOs) {
      clues.push(`Windows s'est arrêté normalement (${cleanOs.provider} ${cleanOs.id}, ${cleanOs.at}) sans que le navigateur ait fini de se fermer.`);
      if (ev.shutdownRequested) clues.push("La fermeture du navigateur avait commencé.");
      return out("arret-windows", "établie");
    }
    clues.push("Aucun événement Windows ne précise la nature de l'arrêt.");
    return out(ev.shutdownRequested ? "arret-windows" : "arret-windows-inattendu", "probable");
  }
  if (ev.shutdownRequested) {
    clues.push("La fermeture du navigateur avait été demandée mais ne s'est pas terminée (arrêt forcé ou plantage pendant la fermeture).");
    return out("fermeture-interrompue", "probable");
  }
  if (rebooted === false && Array.isArray(ev.events) && !(ev.eventErrors ?? []).length) {
    clues.push("Windows n'a pas redémarré et n'a enregistré ni plantage ni blocage du navigateur : processus probablement arrêté de force (Gestionnaire des tâches, taskkill, autre programme), ou plantage non signalé.");
    return out("arret-force", "probable");
  }
  if (ev.firefoxCrashed === false) clues.push("Firefox ne signale pas d'interruption : indices contradictoires.");
  return out("inconnue", "inconnue");
}

/* ---------------- compteurs natifs de Windows pour la consommation en direct (NB-07) ----------------
 * CPU de tout le PC : GetSystemTimes (kernel32). GPU et mémoire vidéo : compteurs de performance de Windows
 * (PDH, pdh.dll ; les mêmes que le Gestionnaire des tâches) : « GPU Engine » (utilisation par moteur et par
 * processus), « GPU Process Memory » (mémoire vidéo dédiée et partagée par processus), « GPU Adapter Memory »
 * (par carte) et « System\Processes ». Aucun pilote, aucun processus : appels directs depuis le navigateur.
 * Une mesure indisponible est rendue comme telle (null + raison), jamais remplacée par une estimation. */

let w32 = null;
function win32() {
  if (!isWin) return null;
  if (w32) return w32;
  const { ctypes } = ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs");
  const k = k32 || ctypes.open("kernel32.dll");
  k32 = k;
  const u = ctypes.open("user32.dll");
  const FILETIME = new ctypes.StructType("FILETIME", [{ lo: ctypes.uint32_t }, { hi: ctypes.uint32_t }]);
  const H = ctypes.voidptr_t;
  w32 = {
    ctypes, FILETIME,
    GetActiveProcessorCount: k.declare("GetActiveProcessorCount", ctypes.winapi_abi, ctypes.uint32_t, ctypes.uint16_t),
    GetSystemTimes: k.declare("GetSystemTimes", ctypes.winapi_abi, ctypes.bool, FILETIME.ptr, FILETIME.ptr, FILETIME.ptr),
    OpenProcess: k.declare("OpenProcess", ctypes.winapi_abi, H, ctypes.uint32_t, ctypes.bool, ctypes.uint32_t),
    CloseHandle: k.declare("CloseHandle", ctypes.winapi_abi, ctypes.bool, H),
    QueryFullProcessImageNameW: k.declare("QueryFullProcessImageNameW", ctypes.winapi_abi, ctypes.bool, H, ctypes.uint32_t, ctypes.char16_t.ptr, ctypes.uint32_t.ptr),
    GetForegroundWindow: u.declare("GetForegroundWindow", ctypes.winapi_abi, H),
    GetWindowThreadProcessId: u.declare("GetWindowThreadProcessId", ctypes.winapi_abi, ctypes.uint32_t, H, ctypes.uint32_t.ptr),
  };
  return w32;
}
const ft = (f) => f.hi * 4294967296 + f.lo;

/** Temps processeur cumulés de tout le PC (unités de 100 ns), ou null. Le noyau inclut l'inactivité. */
export function systemTimes() {
  try {
    const w = win32();
    if (!w) return null;
    const i = new w.FILETIME(), k = new w.FILETIME(), u = new w.FILETIME();
    if (!w.GetSystemTimes(i.address(), k.address(), u.address())) return null;
    return { idle: ft(i), kernel: ft(k), user: ft(u) };
  } catch (e) {
    console.error("[NoxSystem] systemTimes", e);
    return null;
  }
}

let cpus = 0;
/** Nombre de processeurs logiques de tous les groupes (base des % « de toute la machine »). */
export function logicalProcessors() {
  if (cpus) return cpus;
  try { cpus = win32()?.GetActiveProcessorCount(0xffff /* ALL_PROCESSOR_GROUPS */) || 0; } catch { cpus = 0; }
  return cpus || null;
}

/** % d'utilisation du processeur de tout le PC entre deux relevés systemTimes(), ou null. */
export function systemCpuPct(a, b) {
  if (!a || !b) return null;
  const total = b.kernel - a.kernel + (b.user - a.user);
  if (!(total > 0)) return null;
  return Math.min(100, Math.max(0, ((total - (b.idle - a.idle)) / total) * 100));
}

const names = new Map(); // pid -> nom de l'exécutable (cache ; un pid réutilisé est revérifié après 60 s)
/** Nom de l'exécutable d'un processus (ex. « jeu.exe »), ou null s'il n'est pas lisible. */
export function processName(pid) {
  const c = names.get(pid);
  if (c && Date.now() - c.at < 60000) return c.name;
  let name = null;
  try {
    const w = win32();
    const h = w.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
    if (h && !h.isNull()) {
      try {
        const buf = w.ctypes.char16_t.array(1024)();
        const len = w.ctypes.uint32_t(1024);
        if (w.QueryFullProcessImageNameW(h, 0, buf, len.address())) name = buf.readString().split("\\").pop();
      } finally { w.CloseHandle(h); }
    }
  } catch { /* processus protégé ou terminé */ }
  names.set(pid, { name, at: Date.now() });
  return name;
}

/** Processus de la fenêtre au premier plan de Windows, ou null. */
export function foregroundPid() {
  try {
    const w = win32();
    const hwnd = w.GetForegroundWindow();
    if (!hwnd || hwnd.isNull()) return null;
    const pid = w.ctypes.uint32_t(0);
    w.GetWindowThreadProcessId(hwnd, pid.address());
    return pid.value || null;
  } catch { return null; }
}

/** Compteurs GPU de Windows (PDH) lus dans un ChromeWorker (NoxSystem-gpu.worker.js) : la lecture de quelque
 * 800 instances par js-ctypes coûte ~25 ms, hors du fil principal ici. Le fil n'existe que pendant la surveillance
 * en direct (close() l'arrête). read() renvoie la même forme qu'avant, plus `ms` (temps de calcul du fil). */
const { setTimeout, clearTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
export class GpuCounters {
  constructor() {
    this.error = isWin ? null : "Windows uniquement";
    this.pending = new Map();
    this.seq = 0;
    if (this.error) return;
    try {
      this.worker = new ChromeWorker("chrome://noxbrowser/content/modules/NoxSystem-gpu.worker.js");
      this.worker.onmessage = (e) => { const p = this.pending.get(e.data.id); if (p) { this.pending.delete(e.data.id); p({ ...e.data.r, ms: e.data.ms }); } };
      this.worker.onerror = (e) => { this.error = "compteurs GPU de Windows : " + (e.message || "fil de lecture en échec"); for (const p of this.pending.values()) p({ error: this.error }); this.pending.clear(); };
      this.read([]); // ouverture de la requête et premier relevé (base des taux d'utilisation)
    } catch (e) { this.error = "compteurs GPU de Windows indisponibles : " + (e.message || e); }
  }

  /** @param {Iterable<number>} pids processus de NoxBrowser ; délai maximal 5 s */
  read(pids) {
    if (this.error || !this.worker) return Promise.resolve({ error: this.error || "compteurs GPU fermés" });
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) resolve({ error: "compteurs GPU de Windows : pas de réponse en 5 s" }); }, 5000);
      this.pending.set(id, (r) => { clearTimeout(timer); if (r.error && !this.error && /indisponibles/.test(r.error)) this.error = r.error; resolve(r); });
      this.worker.postMessage({ op: "read", id, pids: [...pids] });
    });
  }

  close() {
    try { this.worker?.postMessage({ op: "close" }); } catch { /* déjà arrêté */ }
    this.worker = null;
    for (const p of this.pending.values()) p({ error: "compteurs GPU fermés" });
    this.pending.clear();
  }
}
