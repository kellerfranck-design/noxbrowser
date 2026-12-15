// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — barre latérale intelligente.
 *  - Politique par panneau : permanent, manuel, automatique (délai), économique.
 *  - Un panneau masqué passe « en veille » comme un onglet d'arrière-plan
 *    (rendu arrêté, minuteurs ralentis) : la page et ses connexions restent vivantes,
 *    les conversations sont conservées.
 *  - Jamais de déchargement automatique d'un panneau occupé (voir activity.ts).
 *  - État visible sur chaque icône, icônes personnalisées, séparateurs, groupes.
 * S'appuie sur la barre latérale de Floorp (signaux partagés de panel-sidebar/data)
 * et sur le patch nox/patches/0001-panel-sidebar-hooks.patch.
 */
import { onCleanup } from "@nora/solid-xul";
import { createEffect, on } from "solid-js";
import { noraComponent, NoraComponentBase } from "#features-chrome/utils/base";
import {
  isPanelSidebarEnabled,
  isPanelSidebarVisible,
  panelSidebarData,
  selectedPanelId,
  setPanelSidebarData,
} from "../panel-sidebar/data/data.ts";
import { contextPanel } from "../panel-sidebar/components/sidebar-contextMenu.tsx";
import { busyReasons, NetworkTracker } from "./activity.ts";
import {
  contentBrowser,
  getLayout,
  getPolicy,
  GROUP_COLORS,
  hostBrowser,
  panelLabel,
  type PanelState,
  POLICY_LABELS,
  POLICY_MODES,
  type PolicyMode,
  PREF_AUTO_DELAY,
  PREF_DEFAULT_POLICY,
  PREF_LAYOUT,
  PREF_POLICIES,
  PREF_SUSPEND_HIDDEN,
  setLayout,
  setPolicy,
  STATE_LABELS,
} from "./model.ts";
import css from "./style.css?inline";

interface PanelCtx {
  unloadPanel: (id: string, keepSelection?: boolean) => void;
}

const RETRY_MS = 60_000;
const XHTML = "http://www.w3.org/1999/xhtml";

/** Moteur exposé aux autres fonctions NoxBrowser (moniteur de ressources). */
export interface NoxSidebarEngine {
  state(id: string): PanelState;
  busy(id: string): Promise<string[]>;
  lastBlocked(id: string): string[] | undefined;
  pendingUnload(id: string): number | undefined;
  /** Requêtes HTTP encore en cours du panneau (diagnostic). */
  requests(id: string): string[];
}

@noraComponent(import.meta.hot)
export default class NoxSidebar extends NoraComponentBase {
  // NoraComponentBase appelle init() depuis son constructeur, avant l'initialisation des
  // champs de la sous-classe : les champs sont donc déclarés sans valeur (« declare »)
  // et initialisés ici.
  private declare net: NetworkTracker;
  private declare timers: Map<string, { at: number; handle: number }>;
  private declare blocked: Map<string, string[]>;
  private declare visibleId: string | null;
  private declare refreshQueued: boolean;
  private declare contentRetries: number;

  init() {
    this.net = new NetworkTracker();
    this.timers = new Map();
    this.blocked = new Map();
    this.visibleId = null;
    this.refreshQueued = false;
    this.contentRetries = 0;
    const style = document!.createElement("style");
    style.id = "nox-sidebar-style";
    style.textContent = css;
    document!.head!.appendChild(style);

    const engine: NoxSidebarEngine = {
      state: (id) => this.state(id),
      busy: (id) => busyReasons(contentBrowser(document!, id), this.net),
      lastBlocked: (id) => this.blocked.get(id),
      pendingUnload: (id) => this.timers.get(id)?.at,
      requests: (id) => {
        const b = contentBrowser(document!, id);
        return b ? this.net.pending(b.browserId) : [];
      },
    };
    (window as unknown as { gNoxSidebar?: NoxSidebarEngine }).gNoxSidebar = engine;

    // Visibilité : effet réactif sur les signaux natifs de la barre latérale.
    createEffect(
      on(
        () => (isPanelSidebarEnabled() && isPanelSidebarVisible() ? selectedPanelId() : null),
        (visible) => this.onVisibilityChange(visible),
      ),
    );
    // La liste des panneaux change (ajout, suppression, réordonnancement, icône).
    createEffect(on(panelSidebarData, () => this.refreshAll()));

    // Chargement / déchargement des navigateurs et rendu des icônes : événementiel.
    const mo = new MutationObserver(() => this.scheduleRefresh());
    const watchTargets = () => {
      for (const id of ["panel-sidebar-browser-box", "panel-sidebar-select-box"]) {
        const el = document!.getElementById(id);
        if (el && !el.hasAttribute("data-nox-observed")) {
          mo.observe(el, { childList: true, subtree: id === "panel-sidebar-select-box" });
          el.setAttribute("data-nox-observed", "true");
        }
      }
    };
    watchTargets();
    const startTimer = setTimeout(() => {
      watchTargets();
      this.installContextMenu();
      this.refreshAll();
    }, 1500);

    const prefObserver = () => this.scheduleRefresh();
    for (const p of [PREF_POLICIES, PREF_LAYOUT, PREF_DEFAULT_POLICY, PREF_AUTO_DELAY]) {
      Services.prefs.addObserver(p, prefObserver);
    }

    onCleanup(() => {
      clearTimeout(startTimer);
      mo.disconnect();
      for (const id of ["panel-sidebar-browser-box", "panel-sidebar-select-box"]) {
        document?.getElementById(id)?.removeAttribute("data-nox-observed");
      }
      for (const p of [PREF_POLICIES, PREF_LAYOUT, PREF_DEFAULT_POLICY, PREF_AUTO_DELAY]) {
        Services.prefs.removeObserver(p, prefObserver);
      }
      for (const t of this.timers.values()) clearTimeout(t.handle);
      this.timers.clear();
      this.net.dispose();
      document?.getElementById("nox-sidebar-style")?.remove();
      document?.getElementById("nox-ctx-root")?.remove();
      document?.getElementById("nox-ctx-sep")?.remove();
      delete (window as unknown as { gNoxSidebar?: NoxSidebarEngine }).gNoxSidebar;
    });
  }

  /* ---------------- visibilité, veille, politiques ---------------- */

  private onVisibilityChange(visible: string | null) {
    const previous = this.visibleId;
    this.visibleId = visible;
    if (visible) {
      this.cancelUnload(visible);
      this.setForeground(visible, true);
    }
    if (previous && previous !== visible) this.onHidden(previous);
    this.scheduleRefresh();
  }

  private onHidden(id: string) {
    if (!hostBrowser(document!, id)) return;
    const policy = getPolicy(id);
    if (policy.mode !== "permanent" && Services.prefs.getBoolPref(PREF_SUSPEND_HIDDEN, true)) {
      this.setForeground(id, false);
    }
    if (policy.mode === "eco") this.scheduleUnload(id, 0);
    else if (policy.mode === "auto") this.scheduleUnload(id, policy.delayMin * 60_000);
  }

  /** Mise en veille / réveil, comme pour un onglet d'arrière-plan. */
  private setForeground(id: string, active: boolean) {
    const b = contentBrowser(document!, id);
    if (b && b.docShellIsActive !== active) b.docShellIsActive = active;
  }

  private scheduleUnload(id: string, delay: number) {
    this.cancelUnload(id);
    const handle = setTimeout(() => this.tryUnload(id), delay) as unknown as number;
    this.timers.set(id, { at: Date.now() + delay, handle });
  }

  private cancelUnload(id: string) {
    const t = this.timers.get(id);
    if (t) clearTimeout(t.handle);
    this.timers.delete(id);
    this.blocked.delete(id);
  }

  private async tryUnload(id: string) {
    this.timers.delete(id);
    if (id === this.visibleId || !hostBrowser(document!, id)) return;
    const mode = getPolicy(id).mode;
    if (mode !== "auto" && mode !== "eco") return;
    const isWeb = panelSidebarData().find((p) => p.id === id)?.type === "web";
    const content = contentBrowser(document!, id);
    const reasons = isWeb && !content
      ? ["page en cours d'initialisation"]
      : await busyReasons(content, this.net);
    if (id === this.visibleId) return;
    if (reasons.length) {
      // Tâche active : on réessaie plus tard, sans jamais forcer.
      this.scheduleUnload(id, RETRY_MS);
      this.blocked.set(id, reasons);
      this.scheduleRefresh();
      return;
    }
    this.blocked.delete(id);
    const ctx = (globalThis as unknown as { gNoxPanelSidebar?: PanelCtx }).gNoxPanelSidebar;
    ctx?.unloadPanel(id, true);
    this.scheduleRefresh();
  }

  state(id: string): PanelState {
    if (!hostBrowser(document!, id)) return "unloaded";
    if (id === this.visibleId) return "active";
    const b = contentBrowser(document!, id);
    return b && !b.docShellIsActive ? "suspended" : "hidden";
  }

  /* ---------------- rafraîchissement des décorations ---------------- */

  private scheduleRefresh() {
    if (this.refreshQueued) return;
    this.refreshQueued = true;
    queueMicrotask(() => {
      this.refreshQueued = false;
      this.refreshAll();
    });
  }

  private refreshAll() {
    const doc = document;
    if (!doc) return;
    const panels = panelSidebarData();
    // Réseau : on observe tous les panneaux web chargés (filtre par identifiant, sans boucle).
    this.net.setWatched(
      panels.filter((p) => p.type === "web")
        .map((p) => contentBrowser(doc, p.id)?.browserId ?? 0),
    );
    // Le navigateur de contenu d'un panneau web apparaît un peu après son hôte : on
    // revérifie brièvement (au plus 50 × 200 ms) pour l'observer dès sa création.
    const awaiting = panels.some((p) =>
      p.type === "web" && hostBrowser(doc, p.id) && !contentBrowser(doc, p.id)
    );
    if (!awaiting) this.contentRetries = 0;
    else if (this.contentRetries++ < 50) setTimeout(() => this.scheduleRefresh(), 200);
    // Un panneau chargé hors de l'écran au démarrage d'une politique reçoit son traitement.
    for (const p of panels) {
      if (p.id !== this.visibleId && hostBrowser(doc, p.id) && !this.timers.has(p.id)) {
        const mode = getPolicy(p.id).mode;
        if ((mode === "eco" || mode === "auto") && !this.blocked.has(p.id)) this.onHidden(p.id);
      }
    }
    this.decorate(panels.map((p) => p.id));
  }

  private decorate(order: string[]) {
    const doc = document!;
    const layout = getLayout();
    const groupOf = new Map<string, (typeof layout.groups)[number]>();
    for (const g of layout.groups) for (const m of g.members) groupOf.set(m, g);
    const seps = new Set(layout.separators);
    for (const id of order) {
      const btn = doc.querySelector(`.panel-sidebar-panel[data-panel-id="${CSS.escape(id)}"]`);
      const wrap = btn?.parentElement;
      if (!btn || !wrap) continue;
      const state = this.state(id);
      wrap.setAttribute("data-nox-state", state);
      const policy = getPolicy(id);
      const blocked = this.blocked.get(id);
      const pending = this.timers.get(id);
      let tip = `${STATE_LABELS[state]} · ${POLICY_LABELS[policy.mode].split(" — ")[0]}`;
      if (policy.mode === "auto") tip += ` (${policy.delayMin} min)`;
      if (pending && !blocked) tip += ` · déchargement prévu à ${new Date(pending.at).toLocaleTimeString().slice(0, 5)}`;
      if (blocked) tip += ` · conservé : ${blocked.join(", ")}`;
      wrap.setAttribute("tooltiptext", tip);
      wrap.setAttribute("title", tip);
      // Nom lisible pour les lecteurs d'écran (l'amont expose l'URL interne, ex. « floorp//notes »).
      const data = panelSidebarData().find((p) => p.id === id);
      if (data) btn.setAttribute("aria-label", `${panelLabel(data)} — ${tip}`);
      wrap.toggleAttribute("data-nox-sep", seps.has(id));
      const g = groupOf.get(id);
      if (g) {
        const visibleMembers = g.members.filter((m) => order.includes(m));
        const head = visibleMembers[0] === id;
        wrap.setAttribute("data-nox-group", g.id);
        (wrap as HTMLElement).style.setProperty("--nox-group-color", g.color);
        wrap.toggleAttribute("data-nox-group-head", head);
        wrap.toggleAttribute("data-nox-collapsed-hidden", g.collapsed && !head);
        if (head && g.collapsed) wrap.setAttribute("data-nox-group-count", `+${visibleMembers.length - 1}`);
        else wrap.removeAttribute("data-nox-group-count");
        if (head) wrap.setAttribute("tooltiptext", `Groupe « ${g.name} »${g.collapsed ? " (replié)" : ""} · ${tip}`);
      } else {
        for (const a of ["data-nox-group", "data-nox-group-head", "data-nox-collapsed-hidden", "data-nox-group-count"]) {
          wrap.removeAttribute(a);
        }
        (wrap as HTMLElement).style.removeProperty("--nox-group-color");
      }
    }
  }

  /* ---------------- menu contextuel ---------------- */

  private installContextMenu() {
    const doc = document!;
    const popup = doc.getElementById("webpanel-context");
    if (!popup || doc.getElementById("nox-ctx-root")) return;
    const x = (tag: string, attrs: Record<string, string> = {}) => {
      const el = doc.createXULElement(tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      return el;
    };

    const sep = x("menuseparator", { id: "nox-ctx-sep" });
    const root = x("menu", { id: "nox-ctx-root", label: "NoxBrowser" });
    const rootPopup = x("menupopup");
    root.appendChild(rootPopup);

    // Politique
    const polMenu = x("menu", { label: "Fonctionnement du panneau" });
    const polPopup = x("menupopup");
    polMenu.appendChild(polPopup);
    const radios = new Map<PolicyMode, XULElement>();
    for (const mode of POLICY_MODES) {
      const item = x("menuitem", { type: "radio", name: "nox-policy", label: POLICY_LABELS[mode] });
      item.addEventListener("command", () => this.withPanel((id) => {
        setPolicy(id, { mode });
        if (id !== this.visibleId && hostBrowser(doc, id)) {
          this.cancelUnload(id);
          if (mode === "permanent") this.setForeground(id, true);
          this.onHidden(id);
        }
      }));
      radios.set(mode, item);
      polPopup.appendChild(item);
    }
    polPopup.appendChild(x("menuseparator"));
    const delayItem = x("menuitem", { label: "Délai d'inactivité…" });
    delayItem.addEventListener("command", () => this.withPanel((id) => {
      const value = { value: String(getPolicy(id).delayMin) };
      if (!Services.prompt.prompt(window, "NoxBrowser", "Décharger ce panneau après combien de minutes d'inactivité (mode automatique) ?", value, null, { value: false })) return;
      const n = Number.parseInt(value.value, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 1440) setPolicy(id, { delayMin: n, mode: "auto" });
    }));
    polPopup.appendChild(delayItem);

    // Icône
    const iconItem = x("menuitem", { label: "Changer l'icône…" });
    iconItem.addEventListener("command", () => this.withPanel((id) => this.pickIcon(id)));
    const iconReset = x("menuitem", { label: "Rétablir l'icône d'origine" });
    iconReset.addEventListener("command", () => this.withPanel((id) => this.updatePanel(id, { icon: null })));

    // Séparateur
    const sepItem = x("menuitem", { type: "checkbox", label: "Séparateur après ce panneau" });
    sepItem.addEventListener("command", () => this.withPanel((id) => {
      const l = getLayout();
      l.separators = l.separators.includes(id) ? l.separators.filter((s) => s !== id) : [...l.separators, id];
      setLayout(l);
    }));

    // Groupes
    const grpMenu = x("menu", { label: "Groupe" });
    const grpPopup = x("menupopup");
    grpMenu.appendChild(grpPopup);

    rootPopup.append(polMenu, x("menuseparator"), iconItem, iconReset, sepItem, grpMenu);
    popup.append(sep, root);

    popup.addEventListener("popupshowing", (e) => {
      if (e.target !== popup) return;
      const panel = contextPanel();
      const show = !!panel;
      sep.hidden = !show;
      root.hidden = !show;
      if (!panel) return;
      const policy = getPolicy(panel.id);
      for (const [mode, item] of radios) item.setAttribute("checked", String(mode === policy.mode));
      delayItem.setAttribute("label", `Délai d'inactivité : ${policy.delayMin} min…`);
      iconReset.hidden = !panel.icon;
      sepItem.setAttribute("checked", String(getLayout().separators.includes(panel.id)));
      this.fillGroupMenu(grpPopup, panel.id, x);
    });
  }

  private fillGroupMenu(
    popup: XULElement,
    id: string,
    x: (tag: string, attrs?: Record<string, string>) => XULElement,
  ) {
    while (popup.firstChild) popup.firstChild.remove();
    const layout = getLayout();
    const mine = layout.groups.find((g) => g.members.includes(id));
    const add = (label: string, fn: () => void, disabled = false) => {
      const item = x("menuitem", { label });
      if (disabled) item.setAttribute("disabled", "true");
      item.addEventListener("command", () => {
        try {
          fn();
        } catch (e) {
          console.error("[NoxSidebar]", e);
        }
      });
      popup.appendChild(item);
    };
    if (mine) {
      add(mine.collapsed ? `Déplier « ${mine.name} »` : `Replier « ${mine.name} »`, () => {
        const l = getLayout();
        const g = l.groups.find((y) => y.id === mine.id);
        if (g) g.collapsed = !g.collapsed;
        setLayout(l);
      });
      add("Renommer le groupe…", () => {
        const name = this.ask("Nom du groupe :", mine.name);
        if (!name) return;
        const l = getLayout();
        const g = l.groups.find((y) => y.id === mine.id);
        if (g) g.name = name;
        setLayout(l);
      });
      add("Retirer du groupe", () => {
        const l = getLayout();
        for (const g of l.groups) g.members = g.members.filter((m) => m !== id);
        l.groups = l.groups.filter((g) => g.members.length > 0);
        setLayout(l);
      });
      add("Dissoudre le groupe", () => {
        const l = getLayout();
        l.groups = l.groups.filter((g) => g.id !== mine.id);
        setLayout(l);
      });
      popup.appendChild(x("menuseparator"));
    }
    add("Nouveau groupe avec ce panneau…", () => {
      const name = this.ask("Nom du nouveau groupe :", "IA");
      if (!name) return;
      const l = getLayout();
      for (const g of l.groups) g.members = g.members.filter((m) => m !== id);
      l.groups = l.groups.filter((g) => g.members.length > 0);
      l.groups.push({
        id: `g${Date.now().toString(36)}`,
        name,
        color: GROUP_COLORS[l.groups.length % GROUP_COLORS.length],
        collapsed: false,
        members: [id],
      });
      setLayout(l);
    });
    for (const g of layout.groups) {
      if (g === mine) continue;
      add(`Ajouter au groupe « ${g.name} »`, () => this.addToGroup(id, g.id));
    }
  }

  /** Ajoute au groupe et place le panneau juste après le dernier membre (groupes contigus). */
  private addToGroup(id: string, groupId: string) {
    const l = getLayout();
    for (const g of l.groups) g.members = g.members.filter((m) => m !== id);
    const g = l.groups.find((y) => y.id === groupId);
    if (!g) return;
    const panels = [...panelSidebarData()];
    const from = panels.findIndex((p) => p.id === id);
    const lastMember = g.members.at(-1);
    if (from >= 0 && lastMember) {
      const [moved] = panels.splice(from, 1);
      const to = panels.findIndex((p) => p.id === lastMember);
      panels.splice(to + 1, 0, moved);
      setPanelSidebarData(panels);
    }
    g.members.push(id);
    l.groups = l.groups.filter((y) => y.members.length > 0);
    setLayout(l);
  }

  private ask(text: string, initial: string): string | null {
    const value = { value: initial };
    if (!Services.prompt.prompt(window, "NoxBrowser", text, value, null, { value: false })) return null;
    const v = value.value.trim().slice(0, 40);
    return v || null;
  }

  private withPanel(fn: (id: string) => void) {
    const id = contextPanel()?.id;
    if (!id) return;
    try {
      fn(id);
    } catch (e) {
      console.error("[NoxSidebar]", e);
    }
    this.scheduleRefresh();
  }

  private updatePanel(id: string, change: { icon?: string | null }) {
    setPanelSidebarData((prev) => prev.map((p) => (p.id === id ? { ...p, ...change } : p)));
  }

  /** Icône personnalisée : image locale réduite à 32 px, stockée en data: (aucun réseau). */
  private pickIcon(id: string) {
    const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
    fp.init(window.browsingContext, "Icône du panneau", Ci.nsIFilePicker.modeOpen);
    fp.appendFilters(Ci.nsIFilePicker.filterImages);
    fp.open(async (result: number) => {
      if (result !== Ci.nsIFilePicker.returnOK || !fp.file) return;
      try {
        const bytes = await IOUtils.read(fp.file.path, { maxBytes: 2 * 1024 * 1024 });
        const type = fp.file.leafName.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "image/*";
        const url = URL.createObjectURL(new Blob([bytes], { type }));
        const img = document!.createElementNS(XHTML, "img") as HTMLImageElement;
        img.src = url;
        await img.decode();
        const canvas = document!.createElementNS(XHTML, "canvas") as HTMLCanvasElement;
        canvas.width = canvas.height = 32;
        const g = canvas.getContext("2d")!;
        const s = Math.min(32 / img.naturalWidth, 32 / img.naturalHeight);
        const w = img.naturalWidth * s, h = img.naturalHeight * s;
        g.drawImage(img, (32 - w) / 2, (32 - h) / 2, w, h);
        URL.revokeObjectURL(url);
        this.updatePanel(id, { icon: canvas.toDataURL("image/png") });
      } catch (e) {
        console.error("[NoxSidebar] icône illisible", e);
        Services.prompt.alert(window, "NoxBrowser", "Cette image n'a pas pu être lue.");
      }
    });
  }
}
