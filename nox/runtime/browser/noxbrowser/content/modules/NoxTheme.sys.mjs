// SPDX-License-Identifier: MPL-2.0
/**
 * NoxTheme (NB-05e) : couleurs NoxLab des pages internes de Firefox (about:preferences, about:addons…).
 * La fenêtre est stylée par la fonction nox-identity ; ces pages sont des documents à part. Une feuille de style
 * « utilisateur » limitée à leurs adresses (@-moz-document) et au thème sombre est enregistrée une fois.
 * Désactivable avec le thème NoxLab (noxbrowser.theme.enabled = false), pris en compte au prochain démarrage.
 */
const SHEET = "chrome://noxbrowser/content/theme/pages.css";
let done = false;

export function start() {
  if (done || !Services.prefs.getBoolPref("noxbrowser.theme.enabled", true)) return;
  done = true;
  const sss = Cc["@mozilla.org/content/style-sheet-service;1"].getService(Ci.nsIStyleSheetService);
  const uri = Services.io.newURI(SHEET);
  if (!sss.sheetRegistered(uri, sss.USER_SHEET)) sss.loadAndRegisterSheet(uri, sss.USER_SHEET);
}
