// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — profils de fonctionnement (Performance, Équilibré, Économie).
 *
 * Un profil ne fixe que des valeurs PAR DÉFAUT :
 *  - délai d'inactivité avant déchargement automatique des onglets ordinaires ;
 *  - politique par défaut des panneaux de la barre latérale et mise en veille des panneaux masqués.
 * Les protections d'un onglet (épinglé, média, formulaire, site protégé…) et la politique
 * choisie pour un panneau précis restent toujours prioritaires.
 * Le déchargement natif de Firefox en cas de mémoire basse reste actif dans tous les profils.
 */

export type ProfileId = "performance" | "balanced" | "economy";
export const PROFILE_IDS: ProfileId[] = ["performance", "balanced", "economy"];

export const PREF_PROFILE = "noxbrowser.resources.profile";
export const PREF_BALANCED_DELAY = "noxbrowser.tabs.balancedDelayMinutes";
export const PREF_ECONOMY_DELAY = "noxbrowser.tabs.economyDelayMinutes";

export interface ProfileInfo {
  label: string;
  summary: string;
  /** minutes d'inactivité avant déchargement d'un onglet ; null = jamais automatiquement */
  tabDelayMin: number | null;
  sidebarDefault: "manual" | "auto";
  sidebarDelayMin: number;
  suspendHiddenPanels: boolean;
}

export const PROFILE_LABELS: Record<ProfileId, string> = {
  performance: "Performance",
  balanced: "Équilibré",
  economy: "Économie",
};

export function currentProfile(): ProfileId {
  const v = Services.prefs.getStringPref(PREF_PROFILE, "balanced");
  return (PROFILE_IDS as string[]).includes(v) ? (v as ProfileId) : "balanced";
}

export function profileInfo(id: ProfileId = currentProfile()): ProfileInfo {
  const balanced = Math.max(1, Services.prefs.getIntPref(PREF_BALANCED_DELAY, 30));
  const economy = Math.max(1, Services.prefs.getIntPref(PREF_ECONOMY_DELAY, 10));
  switch (id) {
    case "performance":
      return {
        label: PROFILE_LABELS.performance,
        summary: "Réactivité d'abord : aucun déchargement automatique, panneaux masqués laissés actifs.",
        tabDelayMin: null,
        sidebarDefault: "manual",
        sidebarDelayMin: 15,
        suspendHiddenPanels: false,
      };
    case "economy":
      return {
        label: PROFILE_LABELS.economy,
        summary: `Onglets inactifs déchargés après ${economy} min, panneaux après ${economy} min, s'ils ne sont pas protégés.`,
        tabDelayMin: economy,
        sidebarDefault: "auto",
        sidebarDelayMin: economy,
        suspendHiddenPanels: true,
      };
    default:
      return {
        label: PROFILE_LABELS.balanced,
        summary: `Onglets inactifs déchargés après ${balanced} min s'ils ne sont pas protégés ; panneaux masqués en veille, déchargés à la demande.`,
        tabDelayMin: balanced,
        sidebarDefault: "manual",
        sidebarDelayMin: 15,
        suspendHiddenPanels: true,
      };
  }
}

/** Reporte le profil sur les valeurs par défaut de la barre latérale (les politiques par panneau restent prioritaires). */
export function applyProfileToSidebar(id: ProfileId = currentProfile()) {
  const p = profileInfo(id);
  Services.prefs.setStringPref("noxbrowser.sidebar.defaultPolicy", p.sidebarDefault);
  Services.prefs.setIntPref("noxbrowser.sidebar.autoDelayMinutes", p.sidebarDelayMin);
  Services.prefs.setBoolPref("noxbrowser.sidebar.suspendHidden", p.suspendHiddenPanels);
}
