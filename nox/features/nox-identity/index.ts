// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — identité de l'interface :
 *  - thème sombre NoxLab (feuille statique, rechargée à chaud en dev) ;
 *  - icône NoxBrowser sur la fenêtre et la barre des tâches (Windows) ;
 *  - page d'accueil NoxHub comme nouvel onglet.
 * Copié dans browser-features/chrome/common/nox-identity par scripts/apply-nox.ps1.
 */
import { onCleanup } from "@nora/solid-xul";
import { noraComponent, NoraComponentBase } from "#features-chrome/utils/base";
import themeCss from "./theme.css?inline";

const THEME_PREF = "noxbrowser.theme.enabled";
const NEWTAB_PREF = "floorp.newtab.overrides.newtaburl";
const ICON_URL = "chrome://noxbrowser/content/icons/noxbrowser-256.png";
const STYLE_ID = "noxbrowser-theme";

@noraComponent(import.meta.hot)
export default class NoxIdentity extends NoraComponentBase {
  init() {
    this.applyTheme();
    const observer = () => this.applyTheme();
    Services.prefs.addObserver(THEME_PREF, observer);
    onCleanup(() => {
      Services.prefs.removeObserver(THEME_PREF, observer);
      document?.getElementById(STYLE_ID)?.remove();
    });

    this.applyWindowIcon();
    this.applyNewTab();
  }

  private applyTheme() {
    document?.getElementById(STYLE_ID)?.remove();
    if (!Services.prefs.getBoolPref(THEME_PREF, true)) return;
    const style = document!.createElement("style");
    style.id = STYLE_ID;
    style.textContent = themeCss;
    document!.head!.appendChild(style);
  }

  /** Même API que le gestionnaire d'icônes de Floorp (CustomIconManager). */
  private applyWindowIcon() {
    if (Services.appinfo.OS !== "WINNT") return;
    const win = window;
    fetch(ICON_URL)
      .then((r) => r.arrayBuffer())
      .then((buf) => {
        const imgTools = Cc["@mozilla.org/image/tools;1"].getService(
          Ci.imgITools,
        );
        const image = imgTools.decodeImageFromArrayBuffer(buf, "image/png");
        const uiUtils = Cc["@mozilla.org/windows-ui-utils;1"].getService(
          Ci.nsIWindowsUIUtils,
        );
        uiUtils.setWindowIcon(win, image, image);
      })
      .catch((e) => this.logger?.warn("NoxBrowser window icon failed", e));
  }

  /** En dev, Floorp pointe le nouvel onglet vers son serveur Vite : on réapplique NoxHub. */
  private applyNewTab() {
    const url = Services.prefs.getStringPref(NEWTAB_PREF, "");
    if (!url.startsWith("chrome://noxbrowser/")) return;
    const { AboutNewTab } = ChromeUtils.importESModule(
      "resource:///modules/AboutNewTab.sys.mjs",
    );
    const set = () => {
      if (AboutNewTab.newTabURL !== url) AboutNewTab.newTabURL = url;
    };
    set();
    // Le module de démarrage de Floorp peut écraser la valeur un peu plus tard en dev.
    const timer = setTimeout(set, 3000);
    onCleanup(() => clearTimeout(timer));
  }
}
