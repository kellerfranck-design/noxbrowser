// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — modèle de la barre latérale : politiques par panneau, disposition
 * (séparateurs, groupes) et accès aux navigateurs des panneaux.
 * Les données propres à NoxBrowser vivent dans des préférences séparées
 * (noxbrowser.sidebar.*) : la liste des panneaux de Floorp n'est jamais altérée
 * par des types qu'elle ne connaît pas.
 */

export type PolicyMode = "permanent" | "auto" | "eco" | "manual";
export const POLICY_MODES: PolicyMode[] = ["permanent", "auto", "eco", "manual"];

export interface PanelPolicy {
  mode: PolicyMode;
  /** minutes d'inactivité avant déchargement (mode « auto ») */
  delayMin?: number;
}

export interface PanelGroup {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
  members: string[];
}

export interface SidebarLayout {
  separators: string[];
  groups: PanelGroup[];
}

export type PanelState = "active" | "hidden" | "suspended" | "unloaded";

export const PREF_POLICIES = "noxbrowser.sidebar.policies";
export const PREF_DEFAULT_POLICY = "noxbrowser.sidebar.defaultPolicy";
export const PREF_AUTO_DELAY = "noxbrowser.sidebar.autoDelayMinutes";
export const PREF_LAYOUT = "noxbrowser.sidebar.layout";
export const PREF_SUSPEND_HIDDEN = "noxbrowser.sidebar.suspendHidden";

export const GROUP_COLORS = ["#E0392B", "#F2C230", "#8F8B83", "#4F8FBF", "#5DA06A"];

function readJson<T>(pref: string, fallback: T): T {
  try {
    const raw = Services.prefs.getStringPref(pref, "");
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function isMode(v: unknown): v is PolicyMode {
  return typeof v === "string" && (POLICY_MODES as string[]).includes(v);
}

export function defaultMode(): PolicyMode {
  const v = Services.prefs.getStringPref(PREF_DEFAULT_POLICY, "manual");
  return isMode(v) ? v : "manual";
}

export function defaultDelay(): number {
  return Math.max(1, Services.prefs.getIntPref(PREF_AUTO_DELAY, 15));
}

export function getPolicy(panelId: string): Required<PanelPolicy> {
  const all = readJson<Record<string, PanelPolicy>>(PREF_POLICIES, {});
  const p = all[panelId];
  return {
    mode: p && isMode(p.mode) ? p.mode : defaultMode(),
    delayMin: p && Number.isFinite(p.delayMin) && (p.delayMin ?? 0) > 0
      ? Math.round(p.delayMin as number)
      : defaultDelay(),
  };
}

export function setPolicy(panelId: string, change: Partial<PanelPolicy>) {
  const all = readJson<Record<string, PanelPolicy>>(PREF_POLICIES, {});
  all[panelId] = { ...getPolicy(panelId), ...change };
  Services.prefs.setStringPref(PREF_POLICIES, JSON.stringify(all));
}

export function getLayout(): SidebarLayout {
  const l = readJson<Partial<SidebarLayout>>(PREF_LAYOUT, {});
  return {
    separators: Array.isArray(l.separators) ? l.separators.filter((s) => typeof s === "string") : [],
    groups: Array.isArray(l.groups)
      ? l.groups.filter((g) => g && typeof g.id === "string" && Array.isArray(g.members)).map((g) => ({
        id: g.id,
        name: String(g.name ?? "").slice(0, 40),
        color: typeof g.color === "string" ? g.color : GROUP_COLORS[0],
        collapsed: g.collapsed === true,
        members: g.members.filter((m) => typeof m === "string"),
      }))
      : [],
  };
}

export function setLayout(layout: SidebarLayout) {
  Services.prefs.setStringPref(PREF_LAYOUT, JSON.stringify(layout));
}

/* ---------- navigateurs des panneaux ---------- */

export interface PanelBrowser extends XULElement {
  browsingContext: {
    isActive: boolean;
    associatedWindow?: Window;
    mediaController?: { isPlaying: boolean; isAudible: boolean };
    currentWindowGlobal?: {
      permitUnload: (action: string, timeout: number) => Promise<boolean>;
    };
  } | null;
  docShellIsActive: boolean;
  browserId: number;
  outerWindowID: number;
  isRemoteBrowser: boolean;
  webProgress?: { isLoadingDocument: boolean };
  currentURI?: { spec: string };
  frameLoader?: { remoteTab?: { osPid: number } };
}

/** Le <browser> hôte du panneau dans la barre latérale (absent = panneau déchargé). */
export function hostBrowser(doc: Document, panelId: string): PanelBrowser | null {
  return doc.getElementById(`sidebar-panel-${panelId}`) as unknown as PanelBrowser | null;
}

/**
 * Le navigateur du contenu. Un panneau web embarque une fenêtre browser.xhtml qui
 * contient le vrai navigateur du site (floorpWebPanelContentBrowser).
 */
export function contentBrowser(doc: Document, panelId: string): PanelBrowser | null {
  const host = hostBrowser(doc, panelId);
  if (!host) return null;
  const child = host.browsingContext?.associatedWindow as
    | (Window & { floorpWebPanelContentBrowser?: PanelBrowser })
    | undefined;
  return child?.floorpWebPanelContentBrowser ?? null;
}

export function panelLabel(panel: { id: string; type: string; url?: string | null }): string {
  if (panel.type === "web" && panel.url) {
    try {
      return new URL(panel.url).hostname.replace(/^www\./, "");
    } catch {
      return panel.url;
    }
  }
  const map: Record<string, string> = {
    "floorp//bookmarks": "Marque-pages",
    "floorp//history": "Historique",
    "floorp//downloads": "Téléchargements",
    "floorp//notes": "Notes",
  };
  return map[panel.url ?? ""] ?? panel.id;
}

export const POLICY_LABELS: Record<PolicyMode, string> = {
  permanent: "Permanent — reste actif une fois masqué",
  manual: "Manuel — mis en veille une fois masqué, déchargé seulement à la demande",
  auto: "Automatique — déchargé après une période d'inactivité",
  eco: "Économique — déchargé dès qu'il est masqué",
};

export const STATE_LABELS: Record<PanelState, string> = {
  active: "affiché",
  hidden: "masqué (actif)",
  suspended: "en veille",
  unloaded: "déchargé",
};
