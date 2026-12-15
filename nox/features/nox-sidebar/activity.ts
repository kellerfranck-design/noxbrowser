// SPDX-License-Identifier: MPL-2.0
/**
 * NoxBrowser — détection d'une tâche active dans un panneau, à partir de signaux
 * natifs de Firefox uniquement (aucune estimation) :
 *  - lecture audio / vidéo (MediaController du contexte de navigation) ;
 *  - micro, caméra, partage d'écran (webrtcUI) ;
 *  - document en cours de chargement ;
 *  - requêtes HTTP en cours (réponse d'une IA en streaming, envoi de fichier…) ;
 *  - la page refuse d'être quittée (gestionnaire beforeunload, testé sans dialogue).
 * Au moindre doute, le panneau est considéré comme occupé : on ne décharge pas.
 */
import type { PanelBrowser } from "./model.ts";

const { webrtcUI } = ChromeUtils.importESModule(
  "resource:///modules/webrtcUI.sys.mjs",
) as {
  webrtcUI: {
    getActiveStreams: (
      camera: boolean,
      microphone: boolean,
      screen: boolean,
      window: boolean,
    ) => { browser?: unknown }[];
  };
};

const START = "http-on-modify-request";
const STOP = "http-on-stop-request";

type Channel = { browserId: number; status: number; isPending(): boolean; URI: { spec: string } };
const PRUNE_AT = 64;

/**
 * Suit les requêtes HTTP des panneaux web chargés. Le décompte repose sur
 * nsIRequest.isPending() et sur le statut du canal au moment de la vérification : un canal
 * redirigé (NS_BINDING_REDIRECTED, remplacé par un autre canal) ou annulé ne déclenche
 * pas toujours http-on-stop-request et reste « pending » ; un simple compteur dériverait. Les observateurs ne sont actifs que si un panneau web est
 * chargé ; ils ne font qu'une recherche dans un ensemble par requête.
 */
export class NetworkTracker {
  private watched = new Set<number>();
  private inflight = new Map<number, Set<Channel>>();
  private registered = false;

  private observer = {
    QueryInterface: ChromeUtils.generateQI(["nsIObserver"]),
    observe: (subject: nsISupports, topic: string) => {
      if (!(subject instanceof Ci.nsIHttpChannel)) return;
      const ch = subject as unknown as Channel;
      if (!this.watched.has(ch.browserId)) return;
      let set = this.inflight.get(ch.browserId);
      if (topic === START) {
        if (!set) this.inflight.set(ch.browserId, (set = new Set()));
        set.add(ch);
        if (set.size > PRUNE_AT) this.prune(set);
      } else {
        set?.delete(ch);
      }
    },
  };

  private prune(set: Set<Channel>) {
    for (const ch of set) {
      let pending = false;
      try {
        pending = ch.isPending() && Components.isSuccessCode(ch.status);
      } catch { /* canal libéré */ }
      if (!pending) set.delete(ch);
    }
  }

  setWatched(ids: number[]) {
    const next = new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0));
    for (const id of this.inflight.keys()) if (!next.has(id)) this.inflight.delete(id);
    this.watched = next;
    if (next.size && !this.registered) {
      Services.obs.addObserver(this.observer, START);
      Services.obs.addObserver(this.observer, STOP);
      this.registered = true;
    } else if (!next.size && this.registered) {
      this.dispose();
    }
  }

  /** Adresses des requêtes encore en cours pour ce panneau. */
  pending(browserId: number): string[] {
    const set = this.inflight.get(browserId);
    if (!set) return [];
    this.prune(set);
    return [...set].map((ch) => ch.URI.spec);
  }

  isWatching(browserId: number): boolean {
    return this.watched.has(browserId);
  }

  dispose() {
    if (!this.registered) return;
    Services.obs.removeObserver(this.observer, START);
    Services.obs.removeObserver(this.observer, STOP);
    this.registered = false;
    this.inflight.clear();
  }
}

/** Raisons concrètes pour lesquelles le panneau ne doit pas être déchargé maintenant. */
export async function busyReasons(
  browser: PanelBrowser | null,
  net: NetworkTracker,
): Promise<string[]> {
  if (!browser) return [];
  const reasons: string[] = [];
  const bc = browser.browsingContext;
  try {
    const mc = bc?.mediaController;
    if (mc && (mc.isPlaying || mc.isAudible)) reasons.push("lecture audio ou vidéo");
  } catch { /* contrôleur indisponible */ }
  try {
    if (webrtcUI.getActiveStreams(true, true, true, true).some((s) => s.browser === browser)) {
      reasons.push("micro, caméra ou partage d'écran");
    }
  } catch { /* webrtcUI indisponible */ }
  if (browser.webProgress?.isLoadingDocument) reasons.push("chargement en cours");
  if (net.isWatching(browser.browserId)) {
    const n = net.pending(browser.browserId).length;
    if (n > 0) reasons.push(`${n} requête${n > 1 ? "s" : ""} réseau en cours`);
  } else {
    // Pas observé depuis le chargement : on ne peut rien affirmer, donc prudence.
    reasons.push("activité réseau non observée");
  }
  try {
    const wgp = bc?.currentWindowGlobal;
    if (wgp && !(await wgp.permitUnload("dontUnload", 1000))) {
      reasons.push("la page signale un travail non terminé");
    }
  } catch { /* fenêtre en cours de remplacement : prudence */
    reasons.push("état de la page indisponible");
  }
  return reasons;
}
