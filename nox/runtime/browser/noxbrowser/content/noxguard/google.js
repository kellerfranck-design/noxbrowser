/* SPDX-License-Identifier: MPL-2.0
 * NoxGuard, page « protection Google » (NB-06b) : procédure en français, test de la clé, enregistrement et
 * redémarrage. Page chrome:// privilégiée ; la requête de test est faite par NoxGuard (testPersonalKey).
 * La clé n'est jamais affichée, ni dans la page ni dans un journal.
 */
"use strict";
const NoxGuard = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxGuard.sys.mjs");
const $ = (id) => document.getElementById(id);
let tested = "";

function openLink(url) {
  const w = Services.wm.getMostRecentWindow("navigator:browser");
  w?.openWebLinkIn(url, "tab");
}
for (const b of document.querySelectorAll("[data-url]")) {
  b.addEventListener("click", (e) => { e.preventDefault(); openLink(b.dataset.url); });
}

async function refresh() {
  const p = await NoxGuard.protectionStatus();
  const google = p.fournisseurs.filter((f) => f.fournisseur.startsWith("google"));
  const at = p.google?.autotest;
  const st = $("state");
  const downloaded = google.length && google.every((g) => g.etat === "a-jour");
  // NB-06c : « active » seulement après un téléchargement confirmé ET un test de détection réussi
  if (p.cle !== "personnelle") { st.textContent = "non configurée"; st.className = "warn"; }
  else if (downloaded && at?.hameconnage && at?.malveillant) { st.textContent = "active (détection vérifiée)"; st.className = "ok"; }
  else if (downloaded) { st.textContent = "listes téléchargées, vérification de la détection…"; st.className = "warn"; }
  else if (google.some((g) => g.etat === "echec")) { st.textContent = "en échec"; st.className = "err"; }
  else { st.textContent = "clé enregistrée, téléchargement non confirmé"; st.className = "warn"; }
  $("key-current").textContent = p.cle === "personnelle"
    ? "Une clé personnelle est enregistrée" + (google.length ? ` ; listes Google : ${google.map((g) => g.etat === "a-jour" ? "à jour" : g.raison || g.etat).join(", ")}` : "") + "."
    : "Aucune clé enregistrée.";
  $("remove").hidden = p.cle !== "personnelle";
  $("real").hidden = p.cle !== "personnelle";
  if (p.google) {
    const g5 = google.find((g) => g.fournisseur === "google5");
    const body = $("lists");
    body.textContent = "";
    for (const l of p.google.listes) {
      const tr = document.createElement("tr");
      // NB-06d : « enregistrée » lu dans le service de classification de Gecko (pas d'après des fichiers)
      const state = !l.demandee ? ["réservée aux partenaires de Google", "warn"]
        : g5?.etat === "echec" ? ["en échec", "err"]
        : l.enregistree && g5?.derniereMaj ? ["téléchargée et enregistrée", "ok"]
        : g5?.derniereMaj && l.enregistree === false ? ["absente du service de classification", "err"] : ["en attente", "warn"];
      for (const [t, c] of [[l.libelle], [l.v5], state]) { const td = document.createElement("td"); td.textContent = t; if (c) td.className = c; tr.append(td); }
      body.append(tr);
    }
    const ISSUE = { initialisation: "premières listes reçues", modifiee: "listes actualisées", inchangee: "aucun changement depuis la précédente", echec: "échec" };
    const di = g5?.derniereIssue;
    $("real-date").textContent = (g5?.derniereMaj ? "dernier téléchargement réussi : " + new Date(g5.derniereMaj).toLocaleString("fr-FR") : "")
      + (di ? ` ; dernière mise à jour (${new Date(di.date).toLocaleString("fr-FR")}) : ${ISSUE[di.issue] ?? di.issue}${di.issue === "echec" ? " (" + di.resultat + ")" : ""}` : "")
      + (g5?.prochaineMaj ? ` ; prochaine : ${new Date(g5.prochaineMaj).toLocaleString("fr-FR")}` : "");
    const f = (v) => v === true ? "détectée ✓" : v === false ? "NON détectée" : "non testée";
    $("selftest").textContent = at ? `Test de détection (${new Date(at.date).toLocaleString("fr-FR")}) : adresse de test d'hameçonnage ${f(at.hameconnage)}, adresse de test de logiciel malveillant ${f(at.malveillant)}.` : "Test de détection : pas encore effectué (il est lancé automatiquement après le téléchargement des listes).";
  }
}

$("run-selftest").addEventListener("click", async () => {
  $("run-selftest").disabled = true;
  try { await NoxGuard.detectionSelfTest(); NoxGuard.refresh(); await refresh(); }
  finally { $("run-selftest").disabled = false; }
});

function show(ok, text) {
  const r = $("result");
  r.textContent = text;
  r.className = "result " + (ok ? "ok" : "err");
}

$("key").addEventListener("input", () => { $("save").disabled = $("key").value.trim() !== tested || !tested; });

$("test").addEventListener("click", async () => {
  const key = $("key").value.trim();
  $("test").disabled = true;
  show(true, "Test en cours…");
  try {
    const r = await NoxGuard.testPersonalKey(key);
    show(r.ok, r.raison);
    tested = r.ok ? key : "";
    $("save").disabled = !r.ok;
  } finally { $("test").disabled = false; }
});

function restart() {
  const cancel = Cc["@mozilla.org/supports-PRBool;1"].createInstance(Ci.nsISupportsPRBool);
  Services.obs.notifyObservers(cancel, "quit-application-requested", "restart");
  if (cancel.data) { show(false, "Redémarrage annulé : la clé sera utilisée au prochain démarrage."); return; }
  Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit | Ci.nsIAppStartup.eRestart);
}

$("save").addEventListener("click", () => {
  const key = $("key").value.trim();
  if (!key || key !== tested) return;
  try {
    NoxGuard.setPersonalKey(key);
    $("key").value = "";
    tested = "";
    show(true, "Clé enregistrée. Redémarrage de NoxBrowser…");
    setTimeout(restart, 800);
  } catch (e) { show(false, String(e.message || e)); }
});

$("remove").addEventListener("click", () => {
  NoxGuard.setPersonalKey("");
  show(true, "Clé retirée ; elle ne sera plus utilisée après le redémarrage.");
  refresh();
});

refresh().catch((e) => show(false, String(e.message || e)));
