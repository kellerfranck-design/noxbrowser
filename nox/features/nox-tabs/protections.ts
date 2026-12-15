// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — protections des onglets ordinaires contre le déchargement automatique.
 *
 * Chaque raison vient d'un signal natif de Firefox ; aucune n'est estimée. L'absence de
 * requête réseau ne suffit jamais : un onglet n'est déchargé que si AUCUNE des protections
 * ci-dessous ne s'applique, et Firefox refuse encore lui-même (discardBrowser) une page
 * qui signale un travail non terminé ou affiche une boîte de dialogue.
 */
import { NetworkTracker } from "../nox-sidebar/activity.ts";

const { webrtcUI } = ChromeUtils.importESModule("resource:///modules/webrtcUI.sys.mjs") as {
  webrtcUI: { browserHasStreams: (b: unknown) => boolean };
};
// SessionStore : global des fenêtres de navigation (son module a changé d'emplacement selon les versions).
const SessionStore = (globalThis as unknown as {
  SessionStore: {
    getTabState: (tab: unknown) => string;
    getCustomTabValue: (tab: unknown, key: string) => string;
    setCustomTabValue: (tab: unknown, key: string, v: string) => void;
    deleteCustomTabValue: (tab: unknown, key: string) => void;
  };
}).SessionStore;
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs") as {
  Downloads: { ALL: number; getList: (t: number) => Promise<DownloadList> };
};

interface DownloadLike {
  stopped: boolean;
  source: { url: string; browsingContextId?: number };
}
interface DownloadList {
  getAll(): Promise<DownloadLike[]>;
  addView(v: object): Promise<void>;
  removeView(v: object): Promise<void>;
}

export type Tab = XULElement & {
  pinned: boolean;
  selected: boolean;
  soundPlaying?: boolean;
  pictureinpicture?: boolean;
  undiscardable?: boolean;
  lastAccessed: number;
  linkedPanel?: string;
  label: string;
  linkedBrowser: {
    browserId: number;
    outerWindowID: number;
    isRemoteBrowser: boolean;
    docShellIsActive: boolean;
    currentURI: { spec: string; asciiHost?: string };
    webProgress?: { isLoadingDocument: boolean };
    browsingContext?: {
      id: number;
      mediaController?: { isPlaying: boolean; isAudible: boolean };
      currentWindowGlobal?: {
        hasActivePeerConnections?: () => boolean;
        permitUnload: (action: string, timeout: number) => Promise<boolean>;
      };
    };
  };
};

export const PREF_AI_HOSTS = "noxbrowser.tabs.aiHosts";
export const PREF_PROTECTED_SITES = "noxbrowser.tabs.protectedSites";
const PROTECT_KEY = "noxProtected";

const DEFAULT_AI_HOSTS = [
  "chatgpt.com", "chat.openai.com", "claude.ai", "gemini.google.com", "chat.mistral.ai",
  "perplexity.ai", "copilot.microsoft.com", "chat.deepseek.com", "grok.com", "aistudio.google.com",
];

function readList(pref: string, fallback: string[]): string[] {
  try {
    const raw = Services.prefs.getStringPref(pref, "");
    const v = raw ? JSON.parse(raw) : fallback;
    return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim().toLowerCase()) : fallback;
  } catch {
    return fallback;
  }
}
export const aiHosts = () => readList(PREF_AI_HOSTS, DEFAULT_AI_HOSTS);
export const protectedSites = () => readList(PREF_PROTECTED_SITES, []);
export function setProtectedSites(list: string[]) {
  Services.prefs.setStringPref(PREF_PROTECTED_SITES, JSON.stringify([...new Set(list.map((s) => s.trim().toLowerCase()).filter(Boolean))]));
}

/** « example.com » couvre aussi ses sous-domaines ; « *.example.com » seulement les sous-domaines. */
export function hostMatches(host: string, pattern: string): boolean {
  if (!host) return false;
  if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1));
  return host === pattern || host.endsWith("." + pattern);
}

export function tabHost(tab: Tab): string {
  try {
    return tab.linkedBrowser.currentURI.asciiHost?.toLowerCase() ?? "";
  } catch {
    return "";
  }
}

export const isUnloaded = (tab: Tab) => !tab.linkedPanel || tab.hasAttribute("pending");

export function isUserProtected(tab: Tab): boolean {
  try {
    return SessionStore.getCustomTabValue(tab, PROTECT_KEY) === "1";
  } catch {
    return false;
  }
}
export function setUserProtected(tab: Tab, on: boolean) {
  if (on) SessionStore.setCustomTabValue(tab, PROTECT_KEY, "1");
  else SessionStore.deleteCustomTabValue(tab, PROTECT_KEY);
  syncUndiscardable(tab);
}

/**
 * Les protections explicites (choix de l'utilisateur, conversations IA) sont aussi
 * communiquées au déchargeur natif de Firefox (tab.undiscardable).
 */
export function syncUndiscardable(tab: Tab) {
  const explicit = isUserProtected(tab) || sitePolicy(tab) !== null;
  if (explicit) {
    tab.undiscardable = true;
    tab.setAttribute("nox-protected", "true");
  } else if (tab.getAttribute("nox-protected") === "true") {
    tab.undiscardable = false;
    tab.removeAttribute("nox-protected");
  }
}

function sitePolicy(tab: Tab): string | null {
  const host = tabHost(tab);
  if (!host) return null;
  if (protectedSites().some((p) => hostMatches(host, p))) return "site protégé";
  if (aiHosts().some((p) => hostMatches(host, p))) return "conversation IA";
  return null;
}

/* ---------------- téléchargements en cours (suivis par vue, sans interrogation) ---------------- */

class DownloadWatch {
  private active = new Map<DownloadLike, { bc?: number; host: string }>();
  private list: DownloadList | null = null;
  private view = {
    onDownloadAdded: (d: DownloadLike) => this.update(d),
    onDownloadChanged: (d: DownloadLike) => this.update(d),
    onDownloadRemoved: (d: DownloadLike) => this.active.delete(d),
  };
  private users = 0;
  /** Partagé par toutes les fenêtres : compteur d'utilisateurs. */
  async start() {
    if (this.users++ > 0) return;
    this.list = await Downloads.getList(Downloads.ALL);
    await this.list.addView(this.view);
  }
  stop() {
    if (--this.users > 0) return;
    this.users = 0;
    this.list?.removeView(this.view);
    this.list = null;
    this.active.clear();
  }
  private update(d: DownloadLike) {
    if (d.stopped) {
      this.active.delete(d);
      return;
    }
    let host = "";
    try {
      host = new URL(d.source.url).hostname.toLowerCase();
    } catch { /* URL non HTTP */ }
    this.active.set(d, { bc: d.source.browsingContextId, host });
  }
  /** Téléchargement en cours lancé depuis cet onglet (identifiant de contexte, sinon même site). */
  from(tab: Tab): boolean {
    const bc = tab.linkedBrowser.browsingContext?.id;
    const host = tabHost(tab);
    for (const d of this.active.values()) {
      if (d.bc ? d.bc === bc : host && hostMatches(d.host, host)) return true;
    }
    return false;
  }
}
export const downloads = new DownloadWatch();

/* ---------------- formulaires modifiés (données de SessionStore) ---------------- */

type Flusher = { flush: (browser: unknown) => Promise<void> };
let flusher: Flusher | null | undefined;
function tabStateFlusher(): Flusher | null {
  if (flusher !== undefined) return flusher;
  for (const url of [
    "moz-src:///browser/components/sessionstore/TabStateFlusher.sys.mjs",
    "resource:///modules/sessionstore/TabStateFlusher.sys.mjs",
  ]) {
    try {
      return (flusher = (ChromeUtils.importESModule(url) as { TabStateFlusher: Flusher }).TabStateFlusher);
    } catch { /* emplacement suivant */ }
  }
  return (flusher = null);
}

/**
 * SessionStore ne relève les saisies que par intervalles : avant une décision de déchargement,
 * on lui demande un relevé immédiat de l'onglet (borné à 1,5 s).
 */
async function flushTab(tab: Tab) {
  const f = tabStateFlusher();
  if (!f) return;
  await Promise.race([f.flush(tab.linkedBrowser).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
}

function hasFormData(node: unknown, depth = 0): boolean {
  if (!node || typeof node !== "object" || depth > 12) return false;
  const o = node as Record<string, unknown>;
  const fd = o.formdata as Record<string, unknown> | undefined;
  if (fd && typeof fd === "object") {
    for (const k of ["id", "xpath", "innerHTML"]) {
      const v = fd[k];
      if (v && (typeof v === "string" ? v.length : Object.keys(v as object).length)) return true;
    }
  }
  for (const child of (o.children as unknown[]) ?? []) if (hasFormData(child, depth + 1)) return true;
  return false;
}

export function hasUnsavedForm(tab: Tab): boolean {
  try {
    // Les saisies sont rangées au niveau de l'onglet (tabData.formdata, avec cadres en children) ;
    // les anciennes versions les plaçaient dans l'entrée d'historique courante.
    const state = JSON.parse(SessionStore.getTabState(tab)) as { entries?: unknown[]; index?: number };
    const entry = state.entries?.[(state.index ?? 1) - 1];
    return hasFormData(state) || hasFormData(entry);
  } catch {
    return false;
  }
}

/* ---------------- synthèse ---------------- */

/** Protections immédiates (sans appel asynchrone) : pour l'affichage. */
export function quickReasons(tab: Tab, net: NetworkTracker): string[] {
  const r: string[] = [];
  const b = tab.linkedBrowser;
  if (tab.selected || b.docShellIsActive) r.push("affiché");
  if (tab.pinned) r.push("onglet épinglé");
  if (isUserProtected(tab)) r.push("protégé par vous");
  const site = sitePolicy(tab);
  if (site) r.push(site);
  if (isUnloaded(tab)) return r;
  if (tab.soundPlaying) r.push("son en cours");
  // Un média coupé ne signale rien (ni soundplaying, ni contrôleur média) : prudence.
  else if (tab.hasAttribute("muted")) r.push("onglet en sourdine (lecture possible)");
  if (tab.pictureinpicture) r.push("image dans l'image");
  try {
    const mc = b.browsingContext?.mediaController;
    if (mc?.isPlaying && !tab.soundPlaying) r.push("média en lecture");
  } catch { /* contrôleur indisponible */ }
  try {
    if (webrtcUI.browserHasStreams(b) || b.browsingContext?.currentWindowGlobal?.hasActivePeerConnections?.()) {
      r.push("micro, caméra ou appel");
    }
  } catch { /* webrtcUI indisponible */ }
  if (tab.hasAttribute("busy") || b.webProgress?.isLoadingDocument) r.push("chargement en cours");
  if (tab.hasAttribute("attention")) r.push("nouveau contenu non consulté");
  if (downloads.from(tab)) r.push("téléchargement en cours");
  if (hasUnsavedForm(tab)) r.push("formulaire modifié");
  if (net.isWatching(b.browserId)) {
    const n = net.pending(b.browserId).length;
    if (n > 0) r.push(`${n} requête${n > 1 ? "s" : ""} réseau en cours`);
  } else {
    r.push("activité réseau non observée");
  }
  return r;
}

/** Toutes les protections, y compris « la page signale un travail non terminé » (sans dialogue). */
export async function allReasons(tab: Tab, net: NetworkTracker): Promise<string[]> {
  if (!isUnloaded(tab)) await flushTab(tab);
  const r = quickReasons(tab, net);
  if (isUnloaded(tab)) return r;
  try {
    const wgp = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
    if (wgp && !(await wgp.permitUnload("dontUnload", 1000))) r.push("la page signale un travail non terminé");
  } catch {
    r.push("état de la page indisponible");
  }
  return r;
}
