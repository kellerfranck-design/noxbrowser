/* SPDX-License-Identifier: MPL-2.0 */
/* NoxSystem — lecture des compteurs GPU de Windows (PDH) hors du fil principal (NB-07).
 * ChromeWorker démarré par NoxSystem.GpuCounters seulement pendant la surveillance en direct, et arrêté avec
 * elle : aucun processus ni fil permanent. Script classique de ChromeWorker (js-ctypes y est global).
 * Messages : { op: "read", id, pids } -> { id, r, ms } ; { op: "close" }. ms = temps de calcul de ce fil. */
"use strict";

const PDH_FMT_LARGE = 0x400, PDH_FMT_DOUBLE = 0x200, PDH_FMT_NOCAP100 = 0x8000, PDH_MORE_DATA = 0x800007d2;
const GPU_COUNTERS = {
  engine: "\\GPU Engine(*)\\Utilization Percentage",
  procDed: "\\GPU Process Memory(*)\\Dedicated Usage",
  procShared: "\\GPU Process Memory(*)\\Shared Usage",
  adDed: "\\GPU Adapter Memory(*)\\Dedicated Usage",
  adShared: "\\GPU Adapter Memory(*)\\Shared Usage",
  processes: "\\System\\Processes",
};

/**
 * Requête PDH ouverte uniquement pendant la surveillance (fermée dès qu'elle s'arrête).
 * read(pids) : GPU du PC et des processus `pids` (définition du Gestionnaire des tâches : par moteur, somme des
 * processus, puis le moteur le plus chargé), mémoire vidéo dédiée et partagée, nombre de processus de Windows.
 */
class GpuCounters {
  constructor() {
    this.error = null;
    this.samples = 0;
    try {
      this.ctypes = ctypes;
      this.lib = ctypes.open("pdh.dll");
      const H = ctypes.voidptr_t;
      this.Open = this.lib.declare("PdhOpenQueryW", ctypes.winapi_abi, ctypes.uint32_t, ctypes.char16_t.ptr, ctypes.uintptr_t, H.ptr);
      this.Add = this.lib.declare("PdhAddEnglishCounterW", ctypes.winapi_abi, ctypes.uint32_t, H, ctypes.char16_t.ptr, ctypes.uintptr_t, H.ptr);
      this.Collect = this.lib.declare("PdhCollectQueryData", ctypes.winapi_abi, ctypes.uint32_t, H);
      this.Array = this.lib.declare("PdhGetFormattedCounterArrayW", ctypes.winapi_abi, ctypes.uint32_t, H, ctypes.uint32_t, ctypes.uint32_t.ptr, ctypes.uint32_t.ptr, ctypes.voidptr_t);
      this.Close = this.lib.declare("PdhCloseQuery", ctypes.winapi_abi, ctypes.uint32_t, H);
      // PDH_FMT_COUNTERVALUE_ITEM_W : nom (pointeur), statut (DWORD), alignement, valeur (double ou LONGLONG)
      this.ItemD = new ctypes.StructType("NoxPdhItemD", [{ name: ctypes.char16_t.ptr }, { status: ctypes.uint32_t }, { pad: ctypes.uint32_t }, { v: ctypes.double }]);
      this.ItemL = new ctypes.StructType("NoxPdhItemL", [{ name: ctypes.char16_t.ptr }, { status: ctypes.uint32_t }, { pad: ctypes.uint32_t }, { v: ctypes.int64_t }]);
      const q = H();
      let r = this.Open(null, 0, q.address());
      if (r) throw new Error("PdhOpenQuery 0x" + r.toString(16));
      this.q = q;
      this.h = {};
      for (const [k, path] of Object.entries(GPU_COUNTERS)) {
        const h = H();
        r = this.Add(q, path, 0, h.address());
        if (r) { if (k === "engine") throw new Error(`compteur « GPU Engine » absent (0x${r.toString(16)})`); continue; }
        this.h[k] = h;
      }
      this.Collect(q); // premier relevé : base des taux d'utilisation
    } catch (e) {
      this.error = "compteurs GPU de Windows indisponibles : " + (e.message || e);
      this.close();
    }
  }

  items(k, fmt) {
    const h = this.h[k];
    if (!h) return null;
    const size = this.ctypes.uint32_t(0), count = this.ctypes.uint32_t(0);
    let r = this.Array(h, fmt, size.address(), count.address(), null);
    if (r !== PDH_MORE_DATA || !size.value) return r === 0 ? [] : null;
    const buf = this.ctypes.uint8_t.array(size.value)();
    r = this.Array(h, fmt, size.address(), count.address(), buf.address());
    if (r) return null;
    const T = fmt & PDH_FMT_DOUBLE ? this.ItemD : this.ItemL;
    const arr = this.ctypes.cast(buf.address(), T.array(count.value).ptr).contents;
    const out = [];
    const I = this.ctypes.Int64;
    for (let i = 0; i < count.value; i++) {
      const it = arr[i];
      if (it.status > 1) continue; // PDH_CSTATUS_VALID_DATA (0) ou NEW_DATA (1) seulement
      const v = T === this.ItemD ? it.v : I.hi(it.v) * 4294967296 + I.lo(it.v);
      out.push([it.name.readString(), v]);
    }
    return out;
  }

  /** @param {number[]} pidList processus de NoxBrowser */
  read(pidList) {
    const pids = new Set(pidList);
    if (this.error) return { error: this.error };
    const r = this.Collect(this.q);
    if (r) return { error: "relevé PDH en échec (0x" + r.toString(16) + ")" };
    this.samples++;
    const pidOf = (n) => Number(/^pid_(\d+)_/.exec(n)?.[1] ?? 0);
    const out = { pret: this.samples >= 1 };
    // Utilisation : par moteur (carte + moteur), somme des processus ; GPU = moteur le plus chargé
    const eng = this.items("engine", PDH_FMT_DOUBLE | PDH_FMT_NOCAP100);
    if (eng) {
      const pc = new Map(), nav = new Map(), perPid = new Map();
      for (const [n, v] of eng) {
        const key = n.replace(/^pid_\d+_/, "");
        const pid = pidOf(n);
        pc.set(key, (pc.get(key) ?? 0) + v);
        if (pids.has(pid)) nav.set(key, (nav.get(key) ?? 0) + v);
        const p = perPid.get(pid) ?? new Map();
        p.set(key, (p.get(key) ?? 0) + v);
        perPid.set(pid, p);
      }
      const max = (m) => Math.min(100, Math.max(0, ...m.values()));
      out.gpuPc = pc.size ? max(pc) : 0;
      out.gpuNav = nav.size ? max(nav) : 0;
      // Moteur le plus chargé par processus hors NoxBrowser (pour reconnaître un jeu ou une application 3D)
      out.autres = [...perPid].filter(([pid]) => pid && !pids.has(pid)).map(([pid, m]) => ({ pid, gpu: max(m) })).filter((x) => x.gpu >= 1).sort((a, b) => b.gpu - a.gpu).slice(0, 3);
    } else out.gpuErreur = "utilisation GPU illisible";
    const sum = (list, filter) => (list ? list.filter(([n]) => filter(n)).reduce((s, [, v]) => s + v, 0) : null);
    const pd = this.items("procDed", PDH_FMT_LARGE), ps = this.items("procShared", PDH_FMT_LARGE);
    out.vramDedNav = sum(pd, (n) => pids.has(pidOf(n)));
    out.vramSharedNav = sum(ps, (n) => pids.has(pidOf(n)));
    out.vramDedPc = sum(this.items("adDed", PDH_FMT_LARGE), () => true);
    out.vramSharedPc = sum(this.items("adShared", PDH_FMT_LARGE), () => true);
    const pr = this.items("processes", PDH_FMT_LARGE);
    out.processusPc = pr && pr.length ? pr[0][1] : null;
    return out;
  }

  close() {
    try { if (this.q) this.Close(this.q); } catch { /* déjà fermée */ }
    this.q = null;
    try { this.lib?.close(); } catch { /* idem */ }
    this.lib = null;
  }
}

let counters = null;
self.onmessage = (e) => {
  const m = e.data || {};
  if (m.op === "close") { counters?.close(); counters = null; self.close(); return; }
  if (m.op !== "read") return;
  const t0 = performance.now();
  let r;
  try {
    if (!counters) { counters = new GpuCounters(); r = counters.error ? { error: counters.error } : { pret: false }; }
    else r = counters.read(m.pids || []);
  } catch (err) { r = { error: "compteurs GPU de Windows : " + (err.message || err) }; }
  self.postMessage({ id: m.id, r, ms: performance.now() - t0 });
};
