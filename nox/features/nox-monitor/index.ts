// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — moniteur de ressources (bouton « Ressources » de la barre d'outils).
 *
 * Mesures réelles uniquement, via ChromeUtils.requestProcInfo() (la source
 * d'about:processes) :
 *  - mémoire = mémoire propre (USS) du processus qui héberge la page ;
 *  - CPU = temps processeur consommé par ce processus entre deux relevés, en % d'un cœur.
 * Firefox ne mesure plus la mémoire page par page (requestPerformanceMetrics a été
 * retiré) : quand un processus héberge plusieurs pages, on l'indique au lieu de
 * répartir un chiffre inventé.
 * Coût nul tant que le panneau est fermé ; relevé toutes les 2 s quand il est ouvert.
 * Désactivable : noxbrowser.monitor.enabled = false.
 */
import { onCleanup } from "@nora/solid-xul";
import { noraComponent, NoraComponentBase } from "#features-chrome/utils/base";
import { panelSidebarData } from "../panel-sidebar/data/data.ts";
import {
  contentBrowser,
  getPolicy,
  hostBrowser,
  panelLabel,
  POLICY_LABELS,
  STATE_LABELS,
} from "../nox-sidebar/model.ts";
import type { NoxSidebarEngine } from "../nox-sidebar/index.ts";
import css from "./style.css?inline";

const { CustomizableUI } = ChromeUtils.importESModule(
  "moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs",
);

const WIDGET_ID = "nox-resources-button";
const VIEW_ID = "nox-resources-view";
const PREF_ENABLED = "noxbrowser.monitor.enabled";
const INTERVAL_MS = 2000;
const XHTML = "http://www.w3.org/1999/xhtml";

interface ProcWindow { outerWindowId: number; documentURI?: { spec: string } | null }
interface ProcChild {
  pid: number;
  type: string;
  origin?: string;
  memory: number;
  cpuTime: number;
  windows?: ProcWindow[];
}
interface ProcInfo { pid: number; memory: number; cpuTime: number; children: ProcChild[] }

type MonitorWindow = Window & { gNoxMonitorStart?: () => void; gNoxMonitorStop?: () => void };

/** Fenêtre du panneau affiché (la cible de l'événement n'expose pas toujours ownerGlobal). */
function monitorWindow(e: Event): MonitorWindow | null {
  const t = (e?.target ?? null) as (Element & { ownerGlobal?: Window }) | null;
  return (t?.ownerGlobal ?? t?.ownerDocument?.defaultView ??
    Services.wm.getMostRecentWindow("navigator:browser")) as MonitorWindow | null;
}

const fmtMem = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} Go` : `${Math.round(b / 1024 ** 2)} Mo`;

@noraComponent(import.meta.hot)
export default class NoxMonitor extends NoraComponentBase {
  // Champs initialisés dans init() : voir la remarque de nox-sidebar/index.ts.
  private declare timer: number | null;
  private declare prev: Map<number, { cpu: number; at: number }>;

  init() {
    this.timer = null;
    this.prev = new Map();
    const style = document!.createElement("style");
    style.id = "nox-monitor-style";
    style.textContent = css;
    document!.head!.appendChild(style);

    const view = this.buildView();
    const apply = () => this.syncWidget();
    Services.prefs.addObserver(PREF_ENABLED, apply);
    apply();

    onCleanup(() => {
      Services.prefs.removeObserver(PREF_ENABLED, apply);
      this.stop();
      view.remove();
      document?.getElementById("nox-monitor-style")?.remove();
    });
  }

  private syncWidget() {
    const enabled = Services.prefs.getBoolPref(PREF_ENABLED, true);
    const exists = !!CustomizableUI.getWidget(WIDGET_ID)?.provider &&
      CustomizableUI.getWidget(WIDGET_ID).type !== "custom";
    if (!enabled) {
      if (exists) CustomizableUI.destroyWidget(WIDGET_ID);
      this.stop();
      return;
    }
    if (exists) return;
    CustomizableUI.createWidget({
      id: WIDGET_ID,
      type: "view",
      viewId: VIEW_ID,
      label: "Ressources",
      tooltiptext: "Ressources NoxBrowser : mémoire et CPU mesurés des panneaux et onglets",
      removable: true,
      defaultArea: CustomizableUI.AREA_NAVBAR,
      onViewShowing: (e: Event) => monitorWindow(e)?.gNoxMonitorStart?.(),
      onViewHiding: (e: Event) => monitorWindow(e)?.gNoxMonitorStop?.(),
    });
  }

  private buildView(): Element {
    const doc = document!;
    doc.getElementById(VIEW_ID)?.remove();
    const view = doc.createXULElement("panelview");
    view.id = VIEW_ID;
    view.className = "PanelUI-subView";
    view.setAttribute("title", "Ressources");
    const body = doc.createXULElement("vbox");
    body.className = "panel-subview-body";
    const root = doc.createElementNS(XHTML, "div");
    root.id = "nox-monitor-root";
    body.appendChild(root);
    view.appendChild(body);
    doc.getElementById("mainPopupSet")?.appendChild(view);
    const w = window as unknown as { gNoxMonitorStart?: () => void; gNoxMonitorStop?: () => void };
    w.gNoxMonitorStart = () => this.start();
    w.gNoxMonitorStop = () => this.stop();
    return view;
  }

  private start() {
    this.stop();
    this.prev.clear();
    const tick = async () => {
      await this.refresh();
      if (this.timer !== null) this.timer = setTimeout(tick, INTERVAL_MS) as unknown as number;
    };
    this.timer = 0;
    void tick();
  }

  private stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async refresh() {
    const doc = document;
    const root = doc?.getElementById("nox-monitor-root");
    if (!doc || !root) return;
    const info = (await ChromeUtils.requestProcInfo()) as unknown as ProcInfo;
    const now = Date.now();
    const cpuPct = (pid: number, cpuNs: number): number | null => {
      const p = this.prev.get(pid);
      this.prev.set(pid, { cpu: cpuNs, at: now });
      if (!p || now <= p.at) return null;
      return ((cpuNs - p.cpu) / 1e6 / (now - p.at)) * 100;
    };
    const parentCpu = cpuPct(info.pid, info.cpuTime);
    const byPid = new Map<number, ProcChild & { pct: number | null; pages: string[] }>();
    for (const c of info.children) byPid.set(c.pid, { ...c, pct: cpuPct(c.pid, c.cpuTime), pages: [] });
    const procOfWindow = new Map<number, number>();
    for (const c of info.children) for (const w of c.windows ?? []) procOfWindow.set(w.outerWindowId, c.pid);

    // Pages connues : onglets et panneaux de cette fenêtre.
    const gBrowser = (window as unknown as {
      gBrowser: { tabs: { label: string; linkedBrowser: { outerWindowID: number } }[] };
    }).gBrowser;
    for (const t of gBrowser.tabs) {
      const pid = procOfWindow.get(t.linkedBrowser.outerWindowID);
      if (pid) byPid.get(pid)?.pages.push(`onglet « ${t.label.slice(0, 40)} »`);
    }
    const engine = (window as unknown as { gNoxSidebar?: NoxSidebarEngine }).gNoxSidebar;
    const panelRows: Node[] = [];
    for (const p of panelSidebarData()) {
      const name = panelLabel(p);
      const loaded = !!hostBrowser(doc, p.id);
      const cb = contentBrowser(doc, p.id);
      const pid = cb ? procOfWindow.get(cb.outerWindowID) : undefined;
      if (pid) byPid.get(pid)?.pages.push(`panneau ${name}`);
      // Sous-cadres hébergés dans d'autres processus (vérification anti-robot, lecteur…).
      const extra = new Set<number>();
      for (const bc of cb?.browsingContext?.getAllBrowsingContextsInSubtree() ?? []) {
        const sp = procOfWindow.get(bc.currentWindowGlobal?.outerWindowId ?? -1);
        if (sp && sp !== pid) extra.add(sp);
      }
      for (const sp of extra) byPid.get(sp)?.pages.push(`sous-cadre du panneau ${name}`);
      const state = engine ? engine.state(p.id) : loaded ? "hidden" : "unloaded";
      panelRows.push(this.panelRow(
        name, state, p.id, pid ? byPid.get(pid) : undefined, engine,
        [...extra].map((sp) => byPid.get(sp)).filter((x) => !!x),
      ));
    }

    root.replaceChildren();
    const h = (tag: string, text: string, cls?: string) => {
      const el = doc.createElementNS(XHTML, tag);
      el.textContent = text;
      if (cls) el.className = cls;
      return el;
    };
    root.append(
      h("p", "Mesures réelles de Firefox (comme about:processes), relevées toutes les 2 s tant que ce panneau est ouvert. Mémoire = mémoire propre du processus ; CPU = % d'un cœur.", "nox-mon-note"),
      h("h3", "Panneaux de la barre latérale"),
      ...panelRows,
      h("h3", "Processus"),
    );
    const total = info.memory + info.children.reduce((s, c) => s + c.memory, 0);
    root.append(this.procRow("Navigateur (processus principal)", info.memory, parentCpu, []));
    const procs = [...byPid.values()].sort((a, b) => b.memory - a.memory);
    for (const c of procs.slice(0, 12)) {
      const label = c.origin ? c.origin.replace(/^https?:\/\//, "") : c.type;
      root.append(this.procRow(label, c.memory, c.pct, c.pages));
    }
    if (procs.length > 12) root.append(h("p", `… et ${procs.length - 12} autres processus (détail : about:processes)`, "nox-mon-note"));
    root.append(h("p", `Total : ${fmtMem(total)} · ${info.children.length + 1} processus`, "nox-mon-total"));
    const link = h("button", "Ouvrir about:processes", "nox-mon-link");
    link.addEventListener("click", () => {
      (window as unknown as { openTrustedLinkIn: (u: string, w: string) => void }).openTrustedLinkIn("about:processes", "tab");
    });
    const control = h("button", "Ouvrir NoxControl", "nox-mon-link nox-mon-primary");
    control.addEventListener("click", () => {
      (window as unknown as { openTrustedLinkIn: (u: string, w: string) => void })
        .openTrustedLinkIn("chrome://noxbrowser/content/noxcontrol/index.html", "tab");
    });
    root.append(control, link);
  }

  private panelRow(
    name: string,
    state: string,
    id: string,
    proc: (ProcChild & { pct: number | null; pages: string[] }) | undefined,
    engine: NoxSidebarEngine | undefined,
    subframes: (ProcChild & { pct: number | null; pages: string[] })[] = [],
  ): Node {
    const doc = document!;
    const row = doc.createElementNS(XHTML, "div");
    row.className = `nox-mon-row nox-state-${state}`;
    const policy = POLICY_LABELS[getPolicy(id).mode].split(" — ")[0];
    const blocked = engine?.lastBlocked(id);
    const pending = engine?.pendingUnload(id);
    let detail = `${STATE_LABELS[state as keyof typeof STATE_LABELS] ?? state} · ${policy}`;
    if (pending && !blocked) detail += ` · déchargement à ${new Date(pending).toLocaleTimeString().slice(0, 5)}`;
    if (blocked) detail += ` · conservé : ${blocked.join(", ")}`;
    let figures = "—";
    if (proc) {
      const shared = proc.pages.length > 1 ? ` (processus partagé : ${proc.pages.length} pages)` : "";
      figures = `${fmtMem(proc.memory)} · ${proc.pct === null ? "CPU : mesure…" : `CPU ${proc.pct.toFixed(1)} %`}${shared}`;
    } else if (state !== "unloaded") {
      figures = "dans le processus principal (page interne)";
    }
    if (subframes.length) {
      detail += ` · sous-cadres dans d'autres processus : ${
        subframes.map((c) => `${(c.origin ?? c.type).replace(/^https?:\/\//, "")} ${fmtMem(c.memory)}`).join(", ")
      } (non additionnés)`;
    }
    for (const [cls, text] of [["nox-mon-name", name], ["nox-mon-fig", figures], ["nox-mon-detail", detail]]) {
      const el = doc.createElementNS(XHTML, "span");
      el.className = cls;
      el.textContent = text;
      row.appendChild(el);
    }
    return row;
  }

  private procRow(label: string, mem: number, pct: number | null, pages: string[]): Node {
    const doc = document!;
    const row = doc.createElementNS(XHTML, "div");
    row.className = "nox-mon-row";
    const cells: [string, string][] = [
      ["nox-mon-name", label],
      ["nox-mon-fig", `${fmtMem(mem)} · ${pct === null ? "CPU : mesure…" : `CPU ${pct.toFixed(1)} %`}`],
    ];
    if (pages.length) cells.push(["nox-mon-detail", pages.join(" · ")]);
    for (const [cls, text] of cells) {
      const el = doc.createElementNS(XHTML, "span");
      el.className = cls;
      el.textContent = text;
      row.appendChild(el);
    }
    return row;
  }
}
