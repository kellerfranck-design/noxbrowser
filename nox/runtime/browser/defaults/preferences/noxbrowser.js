/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */
// NoxBrowser — préférences par défaut. Chargé après firefox.js (ordre alphabétique),
// donc ces valeurs remplacent celles de Floorp pour tout profil neuf.
// Un utilisateur peut toujours les modifier : ce sont des valeurs par défaut, pas des verrous.

// --- Barre latérale : à gauche, redimensionnable, panneaux conservés quand ils sont masqués
pref("floorp.panelSidebar.config", '{"globalWidth":440,"autoUnload":false,"position_start":false,"displayed":true,"webExtensionRunningEnabled":false,"overlay":false,"openOnHover":false}');
pref("floorp.panelSidebar.data", '{"data":[{"id":"nox-panel-chatgpt","url":"https://chatgpt.com/","width":0,"type":"web"},{"id":"nox-panel-claude","url":"https://claude.ai/new","width":0,"type":"web"},{"id":"nox-panel-gemini","url":"https://gemini.google.com/app","width":0,"type":"web"},{"id":"nox-panel-lechat","url":"https://chat.mistral.ai/chat","width":0,"type":"web"},{"id":"nox-panel-perplexity","url":"https://www.perplexity.ai/","width":0,"type":"web"},{"id":"default-panel-bookmarks","url":"floorp//bookmarks","width":0,"type":"static"},{"id":"default-panel-history","url":"floorp//history","width":0,"type":"static"},{"id":"default-panel-downloads","url":"floorp//downloads","width":0,"type":"static"},{"id":"default-panel-notes","url":"floorp//notes","width":0,"type":"static"}]}');

// --- Accueil local NoxHub (aucune requête réseau au chargement)
pref("floorp.newtab.overrides.newtaburl", "chrome://noxbrowser/content/noxhub/index.html");

// --- Apparence sombre
pref("extensions.activeThemeID", "firefox-compact-dark@mozilla.org");
pref("layout.css.prefers-color-scheme.content-override", 0);
pref("noxbrowser.theme.enabled", true);

// --- Sobriété : pas d'onglet de notes de version bloquant au premier lancement
// (valeurs reconnues par Floorp : disabled | blocking | support ; prise en compte seulement si confirmée)
// browser.startup.homepage/page et floorp.releaseNotes.* : définis dans noxbrowser.cfg (firefox.js est chargé après ce fichier).

// --- NoxSession (NB-04) : sauvegardes en générations et récupération après incident
// Profil : <profil>/noxsession/. Réglables depuis la page NoxSession (chrome://noxbrowser/content/noxsession/index.html).
pref("noxbrowser.session.enabled", true);
pref("noxbrowser.session.intervalMinutes", 10);  // génération automatique, seulement si la session a changé
pref("noxbrowser.session.keepAuto", 24);         // générations automatiques et de fin de session gardées
pref("noxbrowser.session.keepManual", 20);       // points manuels et imports gardés (jamais supprimés par l'âge)
pref("noxbrowser.session.keepDays", 14);         // âge maximal des générations automatiques
pref("noxbrowser.session.maxTotalMB", 100);      // plafond disque (les plus anciennes automatiques partent d'abord)
pref("noxbrowser.session.resumePanels", true);   // panneaux IA : rouvrir la dernière conversation (adresse seulement)
pref("noxbrowser.session.safeRestore", true);    // reprise prudente après un ou plusieurs incidents
pref("noxbrowser.session.strictFormPrivacy", true);  // NB-05b : activé par défaut ; aucun formulaire conservé (Firefox et NoxSession), voir setStrictFormPrivacy

// NoxGuard (NB-05b) : état des listes de protection et veille des mises à jour de sécurité.
pref("noxbrowser.guard.updateCheck", true);        // vérification quotidienne (Mozilla, GitHub ; rien n'est téléchargé)
pref("noxbrowser.guard.updateIntervalHours", 24);
pref("noxbrowser.guard.staleDays", 7);             // alerte si aucune vérification réussie depuis N jours

// NoxUpdate (NB-05e) : mises à jour signées de NoxBrowser (installé et portable), voir NoxUpdate.sys.mjs.
// L'adresse du manifeste est fixée à la construction (nox/release.json, « update.manifestURL »).
pref("noxbrowser.update.enabled", true);           // vérification automatique (2 min après le démarrage, puis toutes les 24 h)
pref("noxbrowser.update.autoDownload", true);      // téléchargement en arrière-plan ; l'installation reste un clic
pref("noxbrowser.update.intervalHours", 24);

// NB-05d : importation des données depuis le navigateur (assistant natif de Firefox), proposée dans NoxHub.
pref("noxbrowser.import.offer", true);             // carte « Importer vos données » de NoxHub ; false après « Ne plus afficher »
