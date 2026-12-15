// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — gestion intelligente des onglets ordinaires (NB-03).
 *
 * - Profil Performance : rien n'est déchargé automatiquement.
 * - Profils Équilibré / Économie : un onglet non affiché depuis N minutes est déchargé par
 *   gBrowser.discardBrowser() (mécanisme natif, restauré par SessionStore au clic), sauf si
 *   une protection s'applique (voir protections.ts).
 * - Une vérification par minute et par fenêtre, seulement si le profil décharge : on compare
 *   lastAccessed, aucune mesure système. Les protections ne sont évaluées que pour les
 *   onglets devenus candidats.
 * - « Protéger cet onglet » dans le menu contextuel des onglets (mémorisé par SessionStore).
 */
import { onCleanup } from "@nora/solid-xul";
import { noraComponent, NoraComponentBase } from "#features-chrome/utils/base";
import { NetworkTracker } from "../nox-sidebar/activity.ts";
import {
  allReasons,
  downloads,
  isUnloaded,
  isUserProtected,
  PREF_AI_HOSTS,
  PREF_PROTECTED_SITES,
  quickReasons,
  setUserProtected,
  syncUndiscardable,
  type Tab,
  tabHost,
} from "./protections.ts";
import {
  applyProfileToSidebar,
  currentProfile,
  PREF_BALANCED_DELAY,
  PREF_ECONOMY_DELAY,
  PREF_PROFILE,
  profileInfo,
  type ProfileId,
} from "./profiles.ts";
import css from "./style.css?inline";

const CHECK_MS = 60_000;

type TabState = "active" | "background" | "unloaded";
export interface TabRow {
  tab: Tab;
  title: string;
  url: string;
  host: string;
  state: TabState;
  lastAccessed: number;
  outerWindowID: number;
  pinned: boolean;
  reasons: string[];
  lastBlocked?: string[];
  autoUnloadAt: number | null;
}
export interface NoxTabsEngine {
  rows(): TabRow[];
  reasons(tab: Tab): Promise<string[]>;
  unload(tab: Tab, evenIfProtected?: boolean): Promise<{ ok: boolean; reasons: string[] }>;
  protect(tab: Tab, on: boolean): void;
  isProtected(tab: Tab): boolean;
  profile(): ProfileId;
  setProfile(id: ProfileId): void;
  checkNow(): Promise<number>;
  stats(): { autoUnloaded: number; lastCheck: number };
}

type GBrowser = {
  tabs: Tab[];
  tabContainer: EventTarget;
  prepareDiscardBrowser: (t: Tab) => Promise<void>;
  discardBrowser: (t: Tab) => boolean;
};

@noraComponent(import.meta.hot)
export default class NoxTabs extends NoraComponentBase {
  // Champs initialisés dans init() (la classe de base appelle init() depuis son constructeur).
  private declare net: NetworkTracker;
  private declare timer: number | null;
  private declare blocked: WeakMap<Tab, string[]>;
  private declare autoUnloaded: number;
  private declare lastCheck: number;
  private declare checking: boolean;

  private get gBrowser(): GBrowser {
    return (window as unknown as { gBrowser: GBrowser }).gBrowser;
  }

  init() {
    this.net = new NetworkTracker();
    this.timer = null;
    this.blocked = new WeakMap();
    this.autoUnloaded = 0;
    this.lastCheck = 0;
    this.checking = false;

    const style = document!.createElement("style");
    style.id = "nox-tabs-style";
    style.textContent = css;
    document!.head!.appendChild(style);

    void downloads.start().catch(() => {});
    const tc = this.gBrowser.tabContainer;
    const onTabs = () => this.watchTabs();
    const onNav = (e: Event) => syncUndiscardable(e.target as Tab);
    tc.addEventListener("TabOpen", onTabs);
    tc.addEventListener("TabClose", onTabs);
    tc.addEventListener("TabBrowserInserted", onTabs);
    tc.addEventListener("TabAttrModified", onNav);
    this.watchTabs();
    for (const t of this.gBrowser.tabs) syncUndiscardable(t);

    const onProfile = () => {
      applyProfileToSidebar();
      this.schedule();
    };
    const onLists = () => {
      for (const t of this.gBrowser.tabs) syncUndiscardable(t);
    };
    Services.prefs.addObserver(PREF_PROFILE, onProfile);
    Services.prefs.addObserver(PREF_BALANCED_DELAY, onProfile);
    Services.prefs.addObserver(PREF_ECONOMY_DELAY, onProfile);
    Services.prefs.addObserver(PREF_AI_HOSTS, onLists);
    Services.prefs.addObserver(PREF_PROTECTED_SITES, onLists);
    this.schedule();

    const menuCleanup = this.installTabMenu();

    const engine: NoxTabsEngine = {
      rows: () => this.rows(),
      reasons: (tab) => allReasons(tab, this.net),
      unload: (tab, force) => this.unload(tab, !!force),
      protect: (tab, on) => setUserProtected(tab, on),
      isProtected: (tab) => isUserProtected(tab),
      profile: () => currentProfile(),
      setProfile: (id) => Services.prefs.setStringPref(PREF_PROFILE, id),
      checkNow: () => this.check(),
      stats: () => ({ autoUnloaded: this.autoUnloaded, lastCheck: this.lastCheck }),
    };
    (window as unknown as { gNoxTabs?: NoxTabsEngine }).gNoxTabs = engine;

    onCleanup(() => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      tc.removeEventListener("TabOpen", onTabs);
      tc.removeEventListener("TabClose", onTabs);
      tc.removeEventListener("TabBrowserInserted", onTabs);
      tc.removeEventListener("TabAttrModified", onNav);
      Services.prefs.removeObserver(PREF_PROFILE, onProfile);
      Services.prefs.removeObserver(PREF_BALANCED_DELAY, onProfile);
      Services.prefs.removeObserver(PREF_ECONOMY_DELAY, onProfile);
      Services.prefs.removeObserver(PREF_AI_HOSTS, onLists);
      Services.prefs.removeObserver(PREF_PROTECTED_SITES, onLists);
      this.net.dispose();
      downloads.stop();
      menuCleanup();
      document?.getElementById("nox-tabs-style")?.remove();
      delete (window as unknown as { gNoxTabs?: NoxTabsEngine }).gNoxTabs;
    });
  }

  /** Observe les requêtes de tous les onglets chargés (recherche dans un ensemble par requête). */
  private watchTabs() {
    this.net.setWatched(this.gBrowser.tabs.filter((t) => !isUnloaded(t)).map((t) => t.linkedBrowser.browserId));
  }

  private schedule() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (profileInfo().tabDelayMin === null) return;
    this.timer = setInterval(() => void this.check(), CHECK_MS) as unknown as number;
  }

  /** Décharge les onglets inactifs non protégés ; renvoie le nombre d'onglets déchargés. */
  private async check(): Promise<number> {
    const delay = profileInfo().tabDelayMin;
    if (delay === null || this.checking) return 0;
    this.checking = true;
    this.lastCheck = Date.now();
    let n = 0;
    try {
      this.watchTabs();
      const limit = Date.now() - delay * 60_000;
      for (const tab of [...this.gBrowser.tabs]) {
        if (isUnloaded(tab) || tab.selected || tab.lastAccessed > limit) continue;
        const reasons = await allReasons(tab, this.net);
        if (reasons.length) {
          this.blocked.set(tab, reasons);
          continue;
        }
        if (await this.discard(tab)) {
          n++;
          this.blocked.delete(tab);
        } else {
          this.blocked.set(tab, ["Firefox a refusé (page occupée ou boîte de dialogue)"]);
        }
      }
    } finally {
      this.checking = false;
    }
    this.autoUnloaded += n;
    return n;
  }

  private async discard(tab: Tab): Promise<boolean> {
    try {
      await this.gBrowser.prepareDiscardBrowser(tab);
      if (isUnloaded(tab) || tab.selected) return false;
      return this.gBrowser.discardBrowser(tab);
    } catch {
      return false;
    }
  }

  private async unload(tab: Tab, force: boolean): Promise<{ ok: boolean; reasons: string[] }> {
    if (isUnloaded(tab)) return { ok: true, reasons: [] };
    if (tab.selected) return { ok: false, reasons: ["onglet affiché"] };
    const reasons = await allReasons(tab, this.net);
    const hard = reasons.filter((r) => r === "affiché");
    if (hard.length || (reasons.length && !force)) return { ok: false, reasons };
    // Même forcé, Firefox garde la main : beforeunload et boîtes de dialogue sont respectés.
    const ok = await this.discard(tab);
    return { ok, reasons: ok ? [] : ["Firefox a refusé (page occupée ou boîte de dialogue)"] };
  }

  private rows(): TabRow[] {
    const delay = profileInfo().tabDelayMin;
    return this.gBrowser.tabs.map((tab) => {
      const unloaded = isUnloaded(tab);
      const state: TabState = unloaded ? "unloaded" : tab.selected || tab.linkedBrowser.docShellIsActive ? "active" : "background";
      return {
        tab,
        title: tab.label,
        url: tab.linkedBrowser.currentURI?.spec ?? "",
        host: tabHost(tab),
        state,
        lastAccessed: tab.lastAccessed,
        outerWindowID: unloaded ? 0 : tab.linkedBrowser.outerWindowID,
        pinned: tab.pinned,
        reasons: quickReasons(tab, this.net),
        lastBlocked: this.blocked.get(tab),
        autoUnloadAt: delay === null || state !== "background" ? null : tab.lastAccessed + delay * 60_000,
      };
    });
  }

  private installTabMenu(): () => void {
    const doc = document!;
    const menu = doc.getElementById("tabContextMenu");
    if (!menu) return () => {};
    const item = doc.createXULElement("menuitem");
    item.id = "nox-tab-protect";
    item.setAttribute("type", "checkbox");
    item.setAttribute("label", "Protéger cet onglet du déchargement");
    const anchor = doc.getElementById("context_unloadTab") ?? doc.getElementById("context_closeTab");
    if (anchor) anchor.before(item);
    else menu.appendChild(item);
    const ctxTab = () => (window as unknown as { TabContextMenu?: { contextTab?: Tab } }).TabContextMenu?.contextTab;
    const onShowing = (e: Event) => {
      if (e.target !== menu) return;
      const t = ctxTab();
      item.hidden = !t;
      if (t) item.setAttribute("checked", String(isUserProtected(t)));
    };
    const onCommand = () => {
      const t = ctxTab();
      if (t) setUserProtected(t, !isUserProtected(t));
    };
    menu.addEventListener("popupshowing", onShowing);
    item.addEventListener("command", onCommand);
    return () => {
      menu.removeEventListener("popupshowing", onShowing);
      item.remove();
    };
  }
}
