// SPDX-License-Identifier: MPL-2.0
/**
 * NoxCompat (NB-08), côté pages : script de processus chargé une fois dans chaque processus de contenu (même
 * mécanisme que le module de compatibilité de Firefox ; aucun processus ajouté). À la création de chaque document,
 * avant les scripts du site, l'hôte est cherché dans la liste partagée par NoxCompat (sharedData) ; seules les pages
 * des hôtes d'une règle reçoivent les correctifs qu'elle nomme. Chaque correctif est écrit ici ; une règle ne fait que
 * le nommer. Rien n'est ajouté si le moteur a déjà la fonction.
 */
"use strict";
(() => {
  if (globalThis.__noxCompatProcess) return;
  globalThis.__noxCompatProcess = true;

  const CORRECTIFS = {
    // Web Audio : AudioParam.cancelAndHoldAtTime n'existe pas dans Gecko. Équivalent utilisé par Luna lui-même
    // pour Firefox : annuler les changements programmés à partir de t, puis garder la valeur actuelle à t.
    cancelAndHoldAtTime(win) {
      const proto = win.wrappedJSObject.AudioParam?.prototype;
      if (!proto || "cancelAndHoldAtTime" in proto) return;
      Cu.exportFunction(function cancelAndHoldAtTime(t) {
        const v = this.value;
        this.cancelScheduledValues(t);
        this.setValueAtTime(v, t);
        return this;
      }, proto, { defineAs: "cancelAndHoldAtTime" });
    },
  };

  Services.obs.addObserver((doc) => {
    try {
      const win = doc?.defaultView;
      if (!win || !doc.nodePrincipal?.isContentPrincipal) return;
      const host = doc.nodePrincipal.host ? win.location.hostname : "";
      const list = host && Services.cpmm.sharedData.get("NoxCompat:correctifs")?.[host];
      if (!list) return;
      for (const name of list) {
        try { CORRECTIFS[name]?.(win); } catch (e) { console.error("[NoxCompat]", name, e); }
      }
    } catch (e) { console.error("[NoxCompat]", e); }
  }, "document-element-inserted");
})();
