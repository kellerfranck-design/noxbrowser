// SPDX-License-Identifier: MPL-2.0
/**
 * NoxLayout (0.8.3) : une seule barre latérale, celle de NoxBrowser (panneaux web, à gauche).
 * La barre latérale de Firefox (lanceur : onglets, marque-pages, chatbot, historique, mots de passe) faisait doublon :
 *  - son lanceur (élément sidebar-main, dans #sidebar-container) est masqué dans chaque fenêtre ;
 *  - son bouton de la barre d'outils (sidebar-button) est retiré une fois par profil (repère
 *    noxbrowser.layout.firefoxSidebarRemoved) : on peut le remettre par « Personnaliser la barre d'outils ».
 * Exception : avec les onglets verticaux de Firefox (sidebar.verticalTabs), les onglets vivent dans ce lanceur,
 * qui reste alors affiché. Les panneaux eux-mêmes (Ctrl+B marque-pages, Ctrl+H historique) restent disponibles.
 * Aucune minuterie, aucune donnée lue ou écrite hors de ces deux réglages.
 */
const { CustomizableUI } = ChromeUtils.importESModule("moz-src:///browser/components/customizableui/CustomizableUI.sys.mjs");

const PREF_DONE = "noxbrowser.layout.firefoxSidebarRemoved";
const PREF_VTABS = "sidebar.verticalTabs";
const ATTR = "nox-firefox-sidebar-hidden";
const CSS = "data:text/css," + encodeURIComponent(`:root[${ATTR}] sidebar-main { display: none !important; }`);
let started = false;

const verticalTabs = () => Services.prefs.getBoolPref(PREF_VTABS, false);

function apply(win) {
  try {
    if (!win.__noxLayoutSheet) {
      win.windowUtils.loadSheetUsingURIString(CSS, win.windowUtils.AUTHOR_SHEET);
      win.__noxLayoutSheet = true;
    }
    win.document.documentElement.toggleAttribute(ATTR, !verticalTabs());
  } catch (e) { console.error("[NoxLayout]", e); }
}

function removeButtonOnce() {
  if (Services.prefs.getBoolPref(PREF_DONE, false) || verticalTabs()) return;
  try {
    if (CustomizableUI.getPlacementOfWidget("sidebar-button")) CustomizableUI.removeWidgetFromArea("sidebar-button");
    Services.prefs.setBoolPref(PREF_DONE, true);
  } catch (e) { console.error("[NoxLayout] bouton", e); }
}

/** Démarré une fois (noxbrowser.cfg). */
export function start() {
  if (started) return;
  started = true;
  const all = () => { for (const w of Services.wm.getEnumerator("navigator:browser")) apply(w); };
  for (const w of Services.wm.getEnumerator("navigator:browser")) if (w.gBrowserInit?.delayedStartupFinished) apply(w);
  Services.obs.addObserver((win) => { apply(win); removeButtonOnce(); }, "browser-delayed-startup-finished");
  Services.prefs.addObserver(PREF_VTABS, all);
}
