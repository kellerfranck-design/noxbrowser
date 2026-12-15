# Architecture — moteur Firefox officiel + interface Floorp (depuis NB-06)

> **NB-06 (NoxBrowser 0.5.0)** : le moteur n'est plus celui de Floorp (Floorp-Runtime) mais les **binaires officiels de
> Firefox**, signés par Mozilla et non modifiés. L'interface Floorp (couches au-dessus de la double ligne ci-dessous)
> est reprise telle quelle, construite depuis ses sources. Voir la section 14 et `reports/NB-06-moteur-firefox.md`.
> Les sections 1 à 10 décrivent l'étude initiale de Floorp (7 décembre 2026) et restent valables pour l'interface.

Étude réalisée sur `upstream/floorp` @ `e35f2466` (tag `v12.21.4`, Firefox 161.0), le 7 décembre 2026.
Sources principales : `docs/development/architecture-overview.mdx` (documentation officielle générée), `tools/feles-build.ts`, `tools/src/*`, `floorp-runtime.lock.json`.

## 0. Contrainte d'environnement : AppData virtualisé (MSIX) — à lire avant toute intervention

Incident du 8 décembre 2026 (`reports/NB-05c-incident-msix.md`). Un assistant qui travaille depuis une application empaquetée
(application Claude pour Windows : paquet `Claude_pzs8sxrjxfjjc`) voit un AppData **virtualisé** :

- Toute écriture dans `%APPDATA%` ou `%LOCALAPPDATA%` (profils, `profiles.ini`, sauvegardes, journaux) peut atterrir dans
  `%LOCALAPPDATA%\Packages\<paquet>\LocalCache\Roaming|Local\…`. L'assistant et tout ce qu'il lance voient une vue fusionnée ;
  NoxBrowser lancé par l'utilisateur depuis le bureau ne voit **que** le vrai dossier.
- Les processus lancés par l'assistant n'ont pas nécessairement d'identité de paquet (`GetCurrentPackageFullName` : aucun
  paquet), mais la redirection s'applique quand même. Détection fiable : `NoxEnv.AppDataRedirectedTo()` (`nox/common/NoxEnv.cs`),
  qui crée une sonde dans `%APPDATA%` et la cherche dans les copies privées des paquets.
- Ne sont pas redirigés : `%LOCALAPPDATA%\Programs` (installation), Documents (dépôt, `_work`, profils de test), Bureau, autres disques.

Conséquences de conception :
- NB-05d : le lanceur ne dépend plus de rien de tout cela (gestion native des profils par Gecko, voir §12).
  `NoxMigration.exe` et l'installateur compilent `NoxEnv.cs` :
  - l'assistant de migration refuse de s'exécuter en environnement isolé ;
  - l'installateur ignore `/removedata` en mode silencieux et n'examine pas l'état des profils en environnement isolé.
- Diagnostic de lancement : `%APPDATA%\NoxLab\NoxBrowser-lancement.log`, écrit par le navigateur (`NoxLaunchLog.sys.mjs`) :
  profil réellement utilisé, « NOUVEAU » au premier démarrage d'un profil. Ni adresse ni nom d'utilisateur.
- Validation : un lancement fait par l'assistant n'est jamais une preuve pour l'installation de l'utilisateur. Le profil
  personnel se migre et se répare avec un outil lancé par l'utilisateur ; l'assistant teste sur des profils de test passés par `-profile`.

## 1. Vue d'ensemble

```
┌──────────────────────────────────────────────────────────────┐
│  Floorp OS API (serveur local d'automatisation, désactivé)   │  browser-features/modules/modules/os-server
├──────────────────────────────────────────────────────────────┤
│  Pages complètes : Réglages, Accueil, Nouvel onglet, Notes…   │  browser-features/pages-*   (React + Tailwind, Vite)
├──────────────────────────────────────────────────────────────┤
│  Interface du navigateur : 36 fonctions « chrome »            │  browser-features/chrome    (SolidJS + XUL, Vite)
│  (barre latérale, onglets, workspaces, split-view, gestes…)   │
├──────────────────────────────────────────────────────────────┤
│  Pont de démarrage (dev : HTTP localhost / prod : chrome://)  │  bridge/startup, bridge/loader-*
├──────────────────────────────────────────────────────────────┤
│  Modules privilégiés ESM + 25 Window Actors                   │  browser-features/modules
├──────────────────────────────────────────────────────────────┤
│  Patchs JS des modules Firefox (27) + préférences (80)        │  tools/patches, static/gecko/pref/override.ini
╞══════════════════════════════════════════════════════════════╡
│  FLOORP-RUNTIME : Gecko compilé (C++/Rust), binaire verrouillé │  Floorp-Projects/Floorp-Runtime  ← NON recompilé
└──────────────────────────────────────────────────────────────┘
```

Tout ce qui est au-dessus de la double ligne se modifie **sans recompiler Gecko**.

## 2. Composants

### 2.1 Runtime (Gecko)
- Dépôt séparé : `Floorp-Projects/Floorp-Runtime` (lignée « Noraneko » de NyanRus).
- Version verrouillée par `floorp-runtime.lock.json` : ref `daily-1188`, commit `accff142`, Firefox **161.0**, build `20261124142337`.
- Livré en artefact binaire par plateforme (`floorp-windows-x86_64-moz-artifact.zip`, 136 Mo). Le SHA-256 est inscrit dans le lock et vérifié au téléchargement (`tools/src/initializer.ts`, HTTPS obligatoire, redirections limitées).
- Deux distributions possibles pour le développement :
  - `debug` (par défaut) : dernière build de debug, depuis `dev-assets.floorp.app` ;
  - `release` (`FLOORP_DEV_RUNTIME_DISTRIBUTION=release`) : l'artefact verrouillé de GitHub. **Choix retenu pour NoxBrowser** : reproductible, vérifié, et ses performances sont représentatives.

### 2.2 Couche Firefox modifiée sans compilation
- `tools/patches/*.patch` (27) : correctifs appliqués aux **modules JavaScript** de Firefox (BrowserGlue, SessionStore, CustomizableUI, SearchService, MigrationUtils…) par `Patcher.run("apply")`.
- `static/gecko/pref/override.ini` : 80 préférences par défaut, verrouillables avec le préfixe `@`.

### 2.3 Modules privilégiés
`browser-features/modules` : modules `.sys.mts` exécutés avec les privilèges du navigateur. `BrowserGlue.sys.mts` enregistre 25 *Window Actors* (`NRPanelSidebar`, `NRSettings`, `NRWorkspaces`, `NRTabManager`…), qui servent de passerelle entre les pages et le navigateur.

### 2.4 Interface « chrome »
`browser-features/chrome/common/<fonction>/index.ts`, découverts automatiquement. Les 36 fonctions sont : addons, browser-share-mode, browser-tab-color, chrome-css, command-palette, context-menu, designs, external-browser, firefox-sidebar, flex-order, hub-panel-menu, idle-memory-reclaim, keyboard-shortcut, modal-parent, mouse-gesture, **panel-sidebar**, private-container, profile-manager, pwa, qr-code-generator, reboot-panel-menu, reverse-sidebar-position, split-view, statusbar, tab, **tab-auto-unload**, tab-inline-edit, tab-refresh, tab-stacks, tab-strip-wheel-guard, tabbar, ui-custom, undo-closed-tab, window-drag, workspaces, zen-mode.
Technologies : SolidJS avec rendu XUL (`libs/solid-xul`).

### 2.5 Pages
`browser-features/pages-{settings,welcome,newtab,notes,profile-manager,aboutDialog,modal-child,workflow-progress}` : React, Tailwind et Vite. Les réglages exposent 19 routes.

### 2.6 Floorp OS API
Serveur local d'automatisation (120 routes : onglets, scraping, workspaces), désactivé par défaut (`floorp.os.enabled = false`). À garder désactivé dans NoxBrowser tant qu'il n'y a pas de besoin, pour réduire la surface d'attaque.

### 2.7 Outillage
- **Deno 2.x** : orchestration (`deno task feles-build`). Un espace de travail regroupe `libs/*`, `browser-features/*`, `bridge/*` et `i18n`.
- **Vite** : compilation de chaque paquet d'interface.
- Dépendances : 19 dépendances et 16 dépendances de développement (`package.json`), installées par `deno install`.
- Sous-module optionnel : `Floorp-Sapphillon-Plugins` (plugins de l'OS API), non nécessaire au démarrage.

## 3. Mécanismes de compilation

| Commande | Ce qu'elle fait | Coût |
|---|---|---|
| `feles-build dev` | Télécharge le runtime, applique les patchs JS et les préférences, compile l'interface avec Vite, injecte, puis lance le navigateur sur des serveurs de dev à rechargement à chaud (port 5181) | Léger : quelques minutes de Vite, pas de C++ |
| `feles-build stage` | Comme `dev`, mais avec les ressources de production (`chrome://`) | Léger |
| `feles-build test` | Build de test et exécution des tests colocalisés | Léger à moyen |
| `feles-build build --phase before-mach / after-mach` | Étapes de l'empaquetage officiel, autour de `mach` (outil de build Mozilla) | Utilisé par la CI de Floorp |
| Build complet du runtime (dépôt Floorp-Runtime) | Compilation C++/Rust de Gecko | **Très lourd** (plusieurs heures, 20 threads, plus de 40 Go). **Exclu** pour NoxBrowser |

Profils de développement : `upstream/floorp/_dist/profile/…`, ou profils temporaires isolés générés par `browser_launcher.ts`. Le code empêche explicitement d'hériter des cookies et identifiants d'un profil partagé. L'identité de dev est « noraneko-dev ».

## 4. Ce que NoxBrowser peut modifier, par niveau de coût

| Niveau | Exemples | Recompilation |
|---|---|---|
| A. Préférences | valeurs par défaut, verrouillages (`override.ini`) | aucune |
| B. Interface chrome | barre latérale, onglets, panneaux, raccourcis, CSS | Vite (secondes, rechargement à chaud en dev) |
| C. Pages | réglages, nouvel onglet, accueil | Vite |
| D. Modules privilégiés et patchs JS Firefox | comportement de session, recherche, import | Vite et patch, pas de C++ |
| E. Identité | nom, icônes, chaînes (`BRANDING`, `i18n/`, `static/gecko/custom-app-icons`) | Vite, puis empaquetage |
| F. Moteur Gecko (C++/Rust) | rendu, réseau, JS engine | **build complet** : hors périmètre |

## 5. Mises à jour de sécurité

Les correctifs de sécurité de Gecko arrivent par le **runtime**, pas par le code applicatif. Pour en profiter, NoxBrowser doit :
1. rester un **jeu de modifications appliqué par-dessus un tag Floorp** (et non un fork qui diverge) ;
2. passer à chaque nouveau tag Floorp, qui avance `floorp-runtime.lock.json` vers une version Firefox corrigée ;
3. garder ses modifications dans des fonctions isolées et des patchs courts, pour que le rebasage reste rapide.

Le détail est dans [ROADMAP.md](ROADMAP.md).

## 6. Couche NoxBrowser (`nox/`) — depuis NB-01

Toutes les modifications NoxBrowser vivent dans `nox/`, versionné dans ce dépôt. `upstream/floorp` reste un clone officiel : `scripts/apply-nox.ps1` y applique la couche de façon idempotente, et `-Revert` remet tout en état (fichiers suivis par `git checkout`, runtime depuis `_dist/nox-backup`).

```
nox/
├─ brand/                 icônes et logo (sources + générateurs Pillow)
├─ features/nox-identity/ fonction chrome SolidJS  → browser-features/chrome/common/nox-identity (ignorée par git amont)
├─ upstream-overrides/    fichiers amont remplacés tels quels (logos des pages internes)
├─ i18n-rename.json       règles « Floorp → NoxBrowser » dans les textes visibles, avec exceptions légales
├─ tools/rename_i18n.py   applique ces règles (remplacement textuel ciblé, diff minimal, idempotent)
└─ runtime/               fichiers copiés dans le runtime non empaqueté (_dist/bin/floorp)
   ├─ noxbrowser.cfg + defaults/pref/noxbrowser-autoconfig.js   autoconfiguration Firefox standard
   └─ browser/
      ├─ defaults/preferences/noxbrowser.js   valeurs par défaut (barre latérale, IA, nouvel onglet, thème)
      ├─ chrome/en-US/…/brand.{properties,dtd}, localization/en-US/branding/brand.ftl
      └─ noxbrowser/  paquet chrome://noxbrowser/ : NoxHub, icônes, polices, l10n, NoxBranding.sys.mjs
```

| Besoin | Mécanisme | Pourquoi celui-là |
|---|---|---|
| Nom « NoxBrowser » en anglais | `brand.ftl`, `brand.properties` et `brand.dtd` du runtime remplacés | fichiers lus directement, aucun binaire touché |
| Nom en français (paquet de langue Mozilla) | `NoxBranding.sys.mjs` ajoute une source Fluent `branding/brand.ftl` **dans la méta-source du paquet de langue**, à son démarrage (`webextension-langpack-startup`, observé depuis `noxbrowser.cfg`) | Fluent ne combine que des sources d'une même méta-source, et la fenêtre est traduite (et mise en cache) avant le chargement des fonctions chrome |
| Titre de fenêtre | `override chrome://branding/locale/brand.properties` dans `noxbrowser.manifest` | même principe que Floorp en production |
| Textes Floorp → NoxBrowser | `rename_i18n.py` sur `i18n/*/*.json`, `pages-*/locales/*.json`, `<title>` et `productName` | modifications visibles en diff, réversibles, réappliquées après chaque mise à jour |
| Thème sombre, icône de fenêtre | fonction `nox-identity` (CSS statique + `nsIWindowsUIUtils.setWindowIcon`) | rechargement à chaud, désactivable (`noxbrowser.theme.enabled`) |
| NoxHub | page `chrome://noxbrowser/content/noxhub/index.html`, CSP stricte, liens dans la préférence `noxbrowser.noxhub.links` | locale, sans réseau au chargement ; les pages `chrome://` n'ont pas de `localStorage` |
| Préférences par défaut | `noxbrowser.js` ; celles que `firefox.js` redéfinit passent par `defaultPref()` dans `noxbrowser.cfg` | `firefox.js` est chargé après `noxbrowser.js` |

Points d'attention lors d'une mise à jour amont :
- le runtime réécrit à la volée « Firefox → Floorp » et « Mozilla → Ablaze » dans les chaînes des paquets de langue (code compilé) : les textes NoxBrowser évitent ces deux mots, et les vrais noms des services Mozilla (Firefox Relay, Mozilla VPN…) sont écrits avec leur première lettre échappée en Fluent (`{ "F" }irefox`) pour échapper à la réécriture ;
- les nouvelles chaînes « Floorp » des traductions sont prises automatiquement par le renommage ; vérifier les exceptions de `i18n-rename.json` ;
- l'étape amont `custom-app-icons` resynchronise des icônes à chaque lancement : `apply-nox.ps1` passe avant elle et les icônes NoxBrowser ont été vérifiées intactes.

## 7. Barre latérale intelligente et ressources — depuis NB-02

### Patchs amont courts (`nox/patches/*.patch`)
Quand une fonction NoxBrowser a besoin d'un point d'accroche que l'amont n'expose pas, on ajoute un patch de quelques lignes plutôt que de remplacer un fichier entier. `apply-nox.ps1` les applique avec `git apply` (ignorés s'ils sont déjà appliqués, **erreur bloquante** s'ils ne s'appliquent plus après une mise à jour amont, pour qu'on le voie tout de suite) ; `-Revert` restaure les fichiers touchés.

`0001-panel-sidebar-hooks.patch` (3 fichiers, 6 lignes utiles) :
- expose le contrôleur de la barre latérale (`globalThis.gNoxPanelSidebar`) ;
- `unloadPanel(id, keepSelection)` : décharger sans fermer le panneau affiché ;
- `getFaviconURLForPanel` renvoie `panel.icon` s'il existe (icônes personnalisées).

### `nox-sidebar` : politiques, veille, personnalisation
| Politique | Panneau masqué | Déchargement |
|---|---|---|
| Permanent | reste actif (rendu et minuteurs normaux) | jamais automatique |
| Manuel (défaut) | mis **en veille** | seulement sur demande (menu natif « Décharger ») |
| Automatique | en veille | après N min sans être affiché (15 par défaut, réglable par panneau) |
| Économique | en veille | dès qu'il est masqué |

- **Veille** = `docShellIsActive = false` sur le navigateur de contenu du panneau : exactement l'état d'un onglet d'arrière-plan de Firefox (rendu arrêté, minuteurs ralentis). La page, sa session et ses connexions restent vivantes : une réponse d'IA en cours continue d'arriver.
- **Garde « tâche active »** (`activity.ts`) : avant tout déchargement automatique, on vérifie des signaux natifs uniquement : lecture audio/vidéo (`MediaController`), micro/caméra/partage d'écran (`webrtcUI`), document en chargement, requêtes HTTP en cours du panneau, `permitUnload` sans dialogue. Au moindre doute, le panneau est conservé et on réessaie 60 s plus tard ; la raison est affichée dans l'infobulle.
- **Requêtes en cours** : observateurs `http-on-modify-request` / `http-on-stop-request`, filtrés par `browserId`, actifs seulement si un panneau web est chargé. Le décompte se fait au moment de la vérification avec `isPending()` et le statut du canal : un canal redirigé (`NS_BINDING_REDIRECTED`) ne reçoit jamais d'événement de fin.
- **Aucune interrogation périodique** : tout est piloté par les signaux SolidJS de l'amont (panneau affiché, données), un `MutationObserver` sur la barre, et un minuteur par panneau en attente de déchargement.
- **Personnalisation** (menu contextuel d'un panneau → « NoxBrowser ») : politique, délai, icône (fichier image réduit à 32 px, stocké en `data:` dans `panel.icon`), séparateur, groupes colorés repliables. Le glisser-déposer, l'ajout de sites, la largeur par panneau, le masquage complet de la barre et les boutons précédent/suivant/recharger sont **natifs** : on ne les a pas réécrits.
- Stockage : `noxbrowser.sidebar.policies`, `.layout`, `.defaultPolicy`, `.autoDelayMinutes`, `.suspendHidden`. La liste des panneaux de l'amont (`floorp.panelSidebar.data`) n'accueille aucun type inconnu : son validateur réinitialiserait toute la liste.

### `nox-monitor` : bouton « Ressources »
- Source : `ChromeUtils.requestProcInfo()` (celle d'about:processes). Mémoire = mémoire propre (USS) du **processus** ; CPU = temps processeur consommé entre deux relevés, en % d'un cœur. Le premier relevé affiche « mesure… » plutôt qu'un chiffre inventé.
- Firefox ne mesure plus la mémoire page par page (`requestPerformanceMetrics` a disparu) : quand un processus héberge plusieurs pages, c'est indiqué (« processus partagé »). Les sous-cadres d'un panneau hébergés ailleurs (vérification anti-robot, lecteur) sont listés à part, sans être additionnés.
- Coût nul panneau fermé ; un relevé (~30 ms) toutes les 2 s quand il est ouvert. Désactivable : `noxbrowser.monitor.enabled = false`.

### Pages de réglages (NB-01b)
`nox-tokens.css` est importé après `tokens.css` et force la palette NoxLab, y compris contre la palette « purple » de Chakra que `globals.css` réinjecte via `.floorp-standard-ui` (spécificité doublée). Quelques couleurs codées en dur sont remplacées par `i18n-rename.json` (« literals »).

## 8. Gestion des ressources — depuis NB-03

### `nox-tabs` : onglets ordinaires, protections, profils
- **Déchargement** : uniquement par le mécanisme natif (`gBrowser.prepareDiscardBrowser` puis `discardBrowser`). SessionStore restaure l'onglet au clic, avec l'historique, la position et les saisies de formulaire. Firefox refuse de lui-même un onglet affiché, une page qui signale un travail non terminé ou qui affiche une boîte de dialogue.
- **Protections** (`protections.ts`), toutes issues de signaux natifs. Un onglet n'est déchargé automatiquement que si **aucune** ne s'applique :
  - onglet affiché, épinglé ;
  - protégé par l'utilisateur (case du menu contextuel, stockée par SessionStore : `noxProtected`) ;
  - site protégé (`noxbrowser.tabs.protectedSites`) ou conversation IA (`noxbrowser.tabs.aiHosts`) ;
  - son en cours, onglet en sourdine (un média coupé n'émet aucun signal), image dans l'image, média en lecture, micro, caméra ou appel ;
  - chargement en cours, contenu non consulté (`attention`) ;
  - téléchargement en cours (vue sur `Downloads`, par `browsingContextId`) ;
  - formulaire modifié : relevé immédiat par `TabStateFlusher`, puis `formdata` de l'onglet ;
  - requêtes HTTP en cours (même suivi que NB-02) ou activité réseau non observée ;
  - `permitUnload("dontUnload")`.

  L'absence de requête réseau n'est jamais une preuve suffisante.
- **Déchargeur natif** : les protections explicites (utilisateur, sites, IA) posent aussi `tab.undiscardable`, que le déchargeur de Firefox en cas de mémoire basse respecte. Un liseré jaune marque ces onglets.
- **Profils** (`noxbrowser.resources.profile`) :

  | Profil | Onglets inactifs | Panneaux de la barre |
  |---|---|---|
  | Performance | jamais déchargés | politique par défaut « Manuel », panneaux masqués **laissés actifs** |
  | Équilibré (défaut) | déchargés après 30 min (`noxbrowser.tabs.balancedDelayMinutes`) | « Manuel », mis en veille une fois masqués |
  | Économie | déchargés après 10 min (`noxbrowser.tabs.economyDelayMinutes`) | « Automatique » après 10 min, veille |

  Le profil ne change que les valeurs **par défaut**. Les protections d'un onglet et la politique choisie pour un panneau restent prioritaires. En profil Performance aucun minuteur n'existe ; sinon, une vérification par minute, qui ne parcourt que les onglets inactifs depuis le délai.
- `window.gNoxTabs` : `rows()`, `reasons(tab)`, `unload(tab, force)`, `protect`, `setProfile`, `checkNow`, `stats`.

### NoxControl (`chrome://noxbrowser/content/noxcontrol/index.html`)
Page privilégiée, ouverte depuis le moniteur « Ressources » : bouton « Ouvrir NoxControl ». Sa CSP n'autorise que des ressources `chrome:`.
- **Synthèse** : mémoire (somme des processus), CPU de la machine, processus, onglets chargés, requêtes.
- **Profils**.
- **Onglets** : état, inactivité, échéance de déchargement, processus hôte, réseau depuis l'ouverture, protections. Bouton « Décharger », puis « Décharger quand même » si une protection s'applique.
- **Panneaux** : état, processus, politique, déchargement.
- **Processus les plus gourmands**, listes de sites protégés et d'IA, NoxWatch.
- Les chiffres de processus sont présentés **comme tels** : « processus partagé par N pages », jamais comme une mesure par page.
- Relevé toutes les 2 s **seulement quand la page est visible**. Les observateurs réseau ne sont actifs que pendant ce temps.

### NoxWatch (`chrome://noxbrowser/content/modules/NoxWatch.sys.mjs`), expérimental
- Démarré par `noxbrowser.cfg` (`final-ui-startup`). Un relevé toutes les 60 s (`requestProcInfo`, un seul appel), aucune autre interrogation : le reste arrive par des notifications de Firefox.
- **Événements** :

  | Événement | Signal Firefox |
  |---|---|
  | plantage de processus | `ipc:content-shutdown` anormal |
  | plantage du processus GPU | `compositor:process-aborted` |
  | script bloquant | `process-hang-report` |
  | blocage de l'interface | relevé en retard ≥ 5 s, hors mise en veille du PC |
  | CPU prolongé | ≥ 80 % d'un cœur sur 3 relevés |
  | hausse de mémoire | + 1 Go et × 1,5 en 30 min |
  | nouvelles erreurs graphiques | `nsIGfxInfo.getFailures` |
  | arrêt inattendu | session précédente non close, avec son dernier état connu |
  | démarrage et arrêt | — |
- **Stockage** : `<profil>/noxwatch/noxwatch.jsonl`, rotation en `noxwatch.N.jsonl`.
  - Plafond `noxbrowser.watch.maxTotalKB` (1 024 Ko), `maxFiles` (4) ; dernier état dans `state.json`.
  - Rien ne quitte la machine. Désactivable : `noxbrowser.watch.enabled`.
- Aucune conclusion matérielle n'est tirée. Un futur NoxWatch matériel devra être un outil **séparé** du navigateur (voir ROADMAP).

### Confidentialité
- `0002-favicons-sans-google.patch` : l'icône de repli d'un panneau et d'une tuile de la nouvelle page est `https://<site>/favicon.ico`, au lieu du service de favicons de Google.
- `noxbrowser.cfg` (valeurs par défaut, modifiables) :
  - `floorp.notifications.enabled = false` : notifications distantes de Floorp, relevées toutes les 6 h ;
  - `floorp.experiments.manifestUrl` vide, `participationPolicy = never` : expériences de Floorp.
- Mises à jour, Safe Browsing et listes de protection : **inchangés**.

## 9. Session persistante et récupération — depuis NB-04

### Ce que Firefox et Floorp font déjà (non dupliqué)
- **SessionStore** enregistre toutes les 15 s, par écriture atomique : fenêtres, onglets, épinglés, historique des onglets, positions et tailles, brouillons de formulaires, groupes, onglets et fenêtres fermés. Il garde 4 fichiers, essayés dans cet ordre au démarrage : `sessionstore.jsonlz4` (fermeture propre), `recovery.jsonlz4`, `recovery.baklz4`, `previous.jsonlz4`, puis `upgrade.jsonlz4-*`. Il ne retire que les champs de type mot de passe et les numéros de carte valides **écrits sans espaces** : le test NB-04 a retrouvé dans ses propres fichiers un numéro de carte saisi avec des espaces, un IBAN et un code à usage unique. NoxSession ne réduit pas ce risque dans les fichiers de Firefox, mais ne le recopie pas dans les siens.
- Après un plantage, si la restauration automatique est active (`browser.startup.page = 3`, valeur NoxBrowser), Firefox **restaure toujours tout**, sans page de choix : `SessionStartup.sessionType` vaut `RESUME`, et la page `about:sessionrestore` n'apparaît que dans le mode `RECOVER`.
- Les **espaces de travail** de Floorp suivent les onglets : attribut `floorpWorkspaceId`, persistant par SessionStore. Leur organisation est dans `floorp.workspaces.v4.store`, et Floorp en garde une copie toutes les 15 min pendant 7 jours (`<profil>/workspaces/backup`).
- Les **panneaux web** de Floorp ne mémorisent que leur adresse de départ. L'élément `#sidebar-panel-<id>` charge un petit `browser.xhtml`, et la page web est dans son navigateur interne (`floorpWebPanelContentBrowser`).

### NoxSession (`chrome://noxbrowser/content/modules/NoxSession.sys.mjs`)
- **Démarrage** : `noxbrowser.cfg` appelle `prepare()` dès `final-ui-startup`, pour copier l'état de session lu par Firefox avant que celui-ci ne le libère (`sessionstore-windows-restored`). `start()` est ensuite appelé après NoxWatch.
- **Générations** (`<profil>/noxsession/generations/*.jsonlz4`) : état de session filtré, plus la configuration NoxBrowser, plus l'adresse de la conversation de chaque panneau.
  - Types : automatique (toutes les `intervalMinutes`, 10 par défaut, **seulement si le contenu a changé**, comparé par une empreinte qui ignore les données volatiles) ; point manuel ; fin de session (état lu au démarrage) ; état à l'incident ; avant restauration ; importée.
  - Écriture : fichier temporaire compressé, vidage disque (`flush`), puis renommage. L'empreinte SHA-256 du contenu est vérifiée à chaque lecture. Une génération illisible est mise à l'écart dans `corrompues/` (5 gardées) ; un `.tmp` orphelin (arrêt pendant l'écriture) est écarté au démarrage. `index.json` est reconstruit s'il est illisible.
  - Rétention : `keepAuto` (24), `keepManual` (20), `keepDays` (14, générations automatiques seulement), 10 incidents et 10 états « avant restauration », plafond `maxTotalMB` (100). La plus récente n'est jamais supprimée.
- **Filtrage** (avant tout écrit) : fenêtres privées (`PrivacyFilter`), onglets du conteneur privé de Floorp, cookies de session, `sessionStorage`, icônes en `data:` volumineuses. Dans les formulaires, sont retirés les champs dont le nom évoque un mot de passe, un code, une carte, un IBAN ou un compte, ainsi que les valeurs qui ressemblent à un numéro de carte (contrôle de Luhn, espaces et tirets ignorés) ou à un IBAN (format et clé de contrôle modulo 97, pour ne pas écarter un texte ordinaire). Le formulaire des pages `about:sessionrestore` et `about:welcomeback` est retiré en entier, ainsi que toute valeur qui contient elle-même une session : leur champ caché `sessionData` porte la session précédente complète, **non filtrée** (fuite trouvée par le test NB-04 après deux incidents de suite, corrigée). Le reste des brouillons est conservé.
- **Configuration** sauvegardée avec chaque génération : préférences `noxbrowser.*` (sauf `noxbrowser.session.runtime.*` et `test.*`), `floorp.panelSidebar.data/config`, `floorp.workspaces.v4.*`, `floorp.workspaces.enabled`. La restauration n'écrit que ces préférences ; une génération importée n'en apporte aucune.
- **Panneaux IA** : l'adresse courante d'un panneau est mémorisée seulement si elle reste sur le **même hôte** que l'adresse configurée. Elle est relevée chaque minute (en mémoire), à la demande de fermeture et avec chaque génération, puis écrite dans `state.json` quand elle change. À la création du panneau, la dernière conversation est rouverte (`resumePanels`). Ni le contenu, ni l'historique interne du panneau ne sont conservés.
- **Cause de l'arrêt** (`NoxSystem.sys.mjs`, fonction pure `classify`, testée avec des indices fictifs) :

  | Résultat | Indice décisif |
  |---|---|
  | fermeture normale | `state.json` : `running = false` |
  | plantage du navigateur (établi) | rapport de plantage Firefox, ou *Application Error 1000* de Windows pour `floorp.exe` **avec le même PID** |
  | navigateur bloqué puis fermé (établi) | *Application Hang 1002* pour ce PID |
  | arrêt inattendu de Windows (établi ou probable) | démarrage de Windows postérieur au dernier signe de vie ; *Kernel-Power 41*, *EventLog 6008* ou écran bleu (*WER 1001*) |
  | arrêt de Windows pendant que le navigateur était ouvert | redémarrage avec *EventLog 6006* / *Kernel-General 13* |
  | fermeture interrompue (probable) | fermeture demandée (`quit-application-granted`), jamais terminée |
  | arrêt forcé (probable) | même démarrage de Windows, journaux lisibles, aucun plantage ni blocage enregistré |
  | inconnue | indices manquants ou contradictoires |

  Le démarrage de Windows est lu par `GetTickCount64` et la mémoire disponible par `GlobalMemoryStatusEx`, via js-ctypes, sans dépendance ajoutée. Les journaux sont lus par `wevtutil.exe`, **uniquement au démarrage qui suit un arrêt anormal**, et seulement sur la période de la session interrompue.
- **Reprise prudente** (`safeRestore`, recopié dans `state.json` parce que `noxbrowser.cfg` s'exécute avant la lecture des préférences de l'utilisateur) :
  - après **1 incident**, les onglets épinglés ne se rechargent qu'à leur ouverture (seul l'onglet affiché se charge) ;
  - après **2 incidents de suite**, `browser.startup.page = 1` et `max_resumed_crashes = 0`, **valeurs par défaut de ce lancement seulement**. Firefox passe alors en mode `RECOVER` et affiche sa page de restauration sélective.

  NoxSession remet ces valeurs par défaut dès que les fenêtres sont restaurées. Une barre de notification indique la cause probable et ouvre la page de récupération.
- **Restauration** : `restoreSelection(id, [{window, tabs}], {load})` ouvre **une nouvelle fenêtre par fenêtre d'origine**, avec sa position et sa taille. Sans `load`, un onglet NoxHub est affiché et rien d'autre n'est chargé ; les épinglés aussi attendent leur ouverture. Avant chaque restauration, une génération « avant restauration » est créée. Il y a aussi `restorePanels` et `restoreConfig`.
- **Export / import** : l'export est du JSON lisible, sans brouillons sauf demande. L'import accepte un export NoxSession ou une session Firefox ou Floorp (`.jsonlz4`, `.json`), avec un nettoyage strict : adresses `http(s)` et `about:blank|newtab|home` seulement, aucun formulaire, stockage, conteneur ni principal importé. Le principal est recréé pour le site. Limites : 20 Mo, 20 fenêtres, 2 000 onglets, 50 entrées d'historique par onglet.
- **Diagnostic local** (`diagnostic({anonymize})`) : Markdown et bloc JSON, prévu pour être lu par une personne ou une IA. Il contient les versions, la mémoire, la carte et le pilote graphiques, les erreurs graphiques, la dernière cause d'arrêt et ses indices, les 20 derniers incidents, les 10 derniers relevés NoxWatch et les 200 derniers événements. Les sites sont remplacés par `site-N` et les chemins personnels masqués. Il ne contient aucune adresse de page, aucun titre, aucun formulaire.

### NoxWatch, liaison avec NoxSession
- Chaque relevé ajoute la mémoire disponible de Windows et le nombre d'erreurs graphiques. Les 10 derniers relevés, la dernière sauvegarde NoxSession et la demande de fermeture sont gardés dans `state.json`.
- Nouveaux événements : `memoire-faible` (`memory-pressure`), `cause-probable`, `noxsession-*` (écriture interrompue, génération mise à l'écart, index reconstruit, restauration).
- Les sites des processus de **navigation privée** ne sont jamais notés : « (navigation privée) ».

### Page NoxSession (`chrome://noxbrowser/content/noxsession/index.html`)
Accessible depuis NoxControl (section NoxWatch) et depuis la notification d'incident. Elle comprend :
- le dernier incident et ses indices ;
- la restauration rapide de la dernière sauvegarde valide ;
- la liste des sauvegardes, avec leur vérification ;
- le contenu d'une sauvegarde : fenêtres, onglets à cocher, conversations des panneaux ;
- la restauration sélective, la restauration des panneaux et celle de la configuration ;
- l'export et l'import ;
- le diagnostic ;
- les réglages de fréquence et de rétention.

### Tests et mode dev
- Le `user.js` du mode dev de Floorp (`tools/src/dev_env_manager.ts`, réécrit à chaque lancement) et les préférences recommandées de Marionette mettent `browser.sessionstore.resume_from_crash` à `false` : en dev, Firefox ne reprend donc **jamais** une session après un plantage. Pour tester les conditions réelles, `noxbrowser.cfg` verrouille cette préférence à `true` **seulement** si la variable d'environnement `NOXBROWSER_TEST_REAL_RECOVERY=1` est définie (le banc de test la définit, et désactive `remote.prefs.recommended`). Sans cette variable, rien ne change.
- La préférence `noxbrowser.session.test.pauseBeforeRenameMs` insère une pause avant le renommage final d'une génération, pour pouvoir interrompre une écriture. Elle ne sert qu'une fois : NoxSession l'efface dès qu'elle est utilisée.
- Banc reproductible : `scripts/test/nb04/run-nb04.py` (étapes `unit setup normal kill kill2 restore interrupt corrupt crash leaks import measure`, ou une partie d'entre elles), résultats dans `measurements/nb04/results.json`.

## 10. Version autonome (Alpha) — depuis NB-05

### Principe
L'Alpha ne contient **aucun binaire recompilé ni modifié** : elle reprend les fichiers de l'installation officielle de Floorp
(`C:\Program Files\Ablaze Floorp`, binaires signés par SignPath Foundation) et ne remplace que des **archives de ressources**
(`omni.ja`) et des fichiers de configuration. Construction : `python -I -X utf8 scripts/package/build_alpha.py`.

| Étape (`build_alpha.py`) | Ce qui est fait |
|---|---|
| `check_source()` | version, BuildID et version de Gecko de l'installation officielle comparés à `nox/release.json` et `upstream.lock.json` ; signature Authenticode valide et émise par SignPath pour `floorp.exe`, `xul.dll`, `plugin-container.exe`, `mozglue.dll`, `nss3.dll` |
| `build_ui()` | `apply-nox.ps1` puis `feles-build build --phase before-mach` (Vite, production, priorité basse) : interface Floorp + fonctions NoxBrowser, **sans serveur de dev** |
| copie du moteur | tout le dossier officiel, **sauf** le service de mise à jour (`updater.exe`, `update-settings.ini`…), l'agent « navigateur par défaut », le désinstalleur Floorp, `application.ini` |
| `repack()` | `omni.ja` (GRE) : `chrome/noraneko/` remplacé par l'interface construite (1 087 fichiers), marque `brandings.ftl` ; `browser/omni.ja` : marque NoxBrowser, icônes, préférences NoxBrowser, modules et pages `noxbrowser/**` |
| identité | `core/browser/noxbrowser.ini` (Vendor `NoxLab`, Name `NoxBrowser`, RemotingName `noxbrowser`, profil `%APPDATA%\NoxLab\NoxBrowser`) ; version Gecko et identifiant d'application inchangés (compatibilité des extensions et du paquet de langue) |
| distribution | `distribution/policies.json` (`DisableAppUpdate`), `distribution/distribution.ini` (fenêtre « À propos »), paquet de langue français signé par Mozilla |
| exécutables NoxLab | `NoxBrowser.exe` (lanceur), `Uninstall.exe`, `NoxMigration.exe` : C# compilé par le `csc.exe` fourni avec Windows (.NET Framework 4) |
| paquets | `dist/NoxBrowser-0.1.0-alpha-win64-setup.exe`, `…-portable.zip`, `SHA256SUMS.txt` ; `SHA256SUMS-files.txt` (empreinte de chaque fichier installé) |

### Arborescence installée (`%LOCALAPPDATA%\Programs\NoxBrowser`, par utilisateur, sans droits d'administrateur)
```
NoxBrowser.exe        lanceur : XUL_APP_FILE=core\browser\noxbrowser.ini puis core\noxbrowser.exe (arguments transmis tels quels ; aucune logique de profil depuis NB-05d)
NoxMigration.exe      assistant de migration Floorp -> NoxBrowser (console, hors ligne)
Uninstall.exe         désinstallation (données conservées par défaut)
core\                 moteur Floorp officiel signé + ressources NoxBrowser
core.previous\        version précédente gardée par l'installateur (retour arrière : setup /rollback)
LICENSE-MPL-2.0.txt, NOTICE.md, SHA256SUMS-files.txt
```
Registre (HKCU seulement) : entrée « Applications installées » (`…\Uninstall\NoxBrowser`) et identifiant de barre des tâches
(`Software\Mozilla\NoxBrowser\TaskBarIDs` : chemin de `core` → `NoxLab.NoxBrowser`, lu par Firefox dans `WinTaskbar.cpp`,
même identifiant porté par les raccourcis). **Le navigateur par défaut n'est jamais modifié.**

Version portable : même dossier + `portable.ini` ; le lanceur ajoute `-profile <dossier>\Data\profile`.

### Fenêtre « À propos »
Patch `nox/patches/0003-aboutdialog-noxbrowser.patch` : nom de l'application, version NoxBrowser (`noxbrowser.displayVersion`)
et ligne moteur « Floorp x · Firefox y · build z » lues à l'exécution ; mentions Floorp et licences conservées.

### Assistant de migration (`nox/migration/NoxMigration.cs`)
Copie de fichiers d'un profil Floorp **fermé** (verrou `parent.lock` vérifié) vers un profil NoxBrowser fermé, par catégories
(favoris/historique, mots de passe, cookies et données de sites, extensions, formulaires, session, données Floorp, préférences).
Source ouverte en lecture seule ; cible sauvegardée entièrement avant écriture (taille vérifiée) et restaurable (`/restaurer`).
Les mots de passe sont copiés **sous forme chiffrée** (`logins.json`/`logins.db` + `key4.db`) : jamais lus, déchiffrés ni journalisés.
`prefs.js` est fusionné en excluant les préférences propres à l'installation, à la mise à jour, à NoxBrowser, à Sync et à l'interface,
ainsi que (0.1.1) toutes les préférences de **sécurité** (`PrefsSecurite`) et d'**identité** NoxBrowser (`PrefsIdentite`).
`floorp.panelSidebar.data` est fusionné (panneaux Floorp puis panneaux IA de NoxBrowser absents, sans doublon d'adresse) ;
le dossier `chrome` (userChrome/userContent) est copié dans `chrome-floorp-importe`, inactif.
Les modules fournis par NoxBrowser (paquet de langue) sont réinstallés au démarrage suivant.

### Confidentialité stricte des formulaires (NoxSession)
`setStrictFormPrivacy(true)` : `browser.sessionstore.privacy_level = 2` (Firefox ne relève plus aucun champ), puis retrait des
formulaires déjà enregistrés : onglets/fenêtres fermés qui en contiennent (oubliés), fichiers `sessionstore*` et sauvegardes
NoxSession (réécrits). Option de la page NoxSession ; **active par défaut depuis 0.1.1** (`privacy_level` 2 par défaut dans
`noxbrowser.cfg`). Au démarrage : `prepare()` retire les formulaires de l'état lu par Firefox avant la restauration (onglets
non chargés), puis `enforceStrictForms()` nettoie mémoire, fichiers natifs et sauvegardes ; `strictStatus()` donne le dernier
contrôle. Désactiver remet `privacy_level` à 0.

### Veille de sécurité
`scripts/package/check_upstream.py` (lecture seule), `scripts/package/release.py` et procédure [UPDATING.md](UPDATING.md).

### Signature des extensions (0.1.1)
`noxbrowser.cfg` verrouille `xpinstall.signatures.required` et `extensions.langpacks.signatures.required` à `true` quand
`appinfo.name` vaut « NoxBrowser » (le runtime de développement n'est pas concerné). NoxGuard appelle
`XPIDatabase.verifySignatures()` 10 s après le démarrage (Firefox ne le fait que toutes les 24 h).

### NoxGuard (`chrome://noxbrowser/content/modules/NoxGuard.sys.mjs`, 0.1.1)
Démarré par `noxbrowser.cfg` après NoxWatch. État des listes Safe Browsing par fournisseur (`nsIUrlListManager.getProvider`,
préférences `browser.safebrowsing.provider.<p>.lastupdatetime`, fichiers, notifications `safebrowsing-update-finished`) :
`a-jour` / `en-retard` (> 48 h) / `echec` (jamais, ou pas de clé Google). Veille amont quotidienne
(`noxbrowser.guard.updateCheck`, `updateIntervalHours`, `staleDays`) : product-details, API GitHub de Floorp, bulletins MFSA ;
verdicts `a-jour`, `attente-amont`, `mise-a-jour`, `securite`, `echec`. État dans `<profil>/noxguard/state.json`. Alertes :
barre de notification (une fois par jour et par sujet), bandeau NoxHub, section « Protections et mises à jour » de NoxControl,
journal NoxWatch. Clé Safe Browsing personnelle facultative (`noxbrowser.guard.safebrowsingKey`), substituée dans les adresses
`%GOOGLE_SAFEBROWSING_API_KEY%` sur la branche par défaut, jamais affichée ni journalisée.

## 11. Identité NoxLab et indépendance — depuis NB-05c (0.2.0)

Tout se fait à la construction (`scripts/package/build_alpha.py`) ou à l'exécution, sans recompiler ni toucher aux
binaires signés. Rapport complet et références restantes : `reports/NB-05c-identite.md`.

| Besoin | Mécanisme |
|---|---|
| Exécutable du moteur | `floorp.exe` renommé `core/noxbrowser.exe` (Authenticode porte sur le contenu) ; le lanceur retombe sur `floorp.exe` pour un retour arrière vers `core.previous` |
| Textes Firefox, anglais | `.ftl` en-US corrigés sur place dans les deux `omni.ja` par `nox/tools/rebrand_l10n.py` (texte seulement : placeables, balises et commentaires intacts ; produits Mozilla et textes juridiques échappés) |
| Textes Firefox, français | paquet de langue signé intact ; copies corrigées dans `chrome://noxbrowser/content/l10n/fr/`, liste générée `NoxL10nOverrides.sys.mjs`, ajoutées par `NoxBranding.registerForLangpack` à la `L10nFileSource` du paquet (fichier entier, la source ajoutée l'emporte) ; anciens `.properties` par `override` chrome dans `noxbrowser.manifest` |
| Interface Floorp | `nox/i18n-rename.json` (renommage, exceptions, littéraux du code) puis `nox/i18n-overrides.json` (réécritures par clé, fr et en) via `rename_i18n.py` ; patchs `0003` (fenêtre À propos) et `0005` (Hub sans notes de version) |
| Images héritées | `brand_images()` : `kit-*`, `*fox*`, `firefox*` (sauf outils de développement et `firefox-view.svg`) → logo couleur, logo symbolique (`context-fill`) ou PNG 256 ; fond et icône de navigation privée de Floorp |
| Services et promotions | `nox/runtime/policies.json` → `distribution/policies.json` (politiques d'entreprise Firefox, `Services.policies.status == 1`) ; compléments par `defaultPref`/`lockPref` dans `noxbrowser.cfg` |
| Windows | `Setup.cs` : ProgIDs `NoxBrowserHTML`/`NoxBrowserURL`, `StartMenuInternet\NoxBrowser\Capabilities`, `RegisteredApplications`, `OpenWithProgids`, `App Paths` (HKCU) ; retirés à la désinstallation ; jamais navigateur par défaut automatiquement |

Contrôles : `scripts/test/nb05c/identity-check.py` (identité, politiques, protections) et `features-check.py`
(fonctions NoxBrowser sur la version installée) ; audit exhaustif `scripts/audit/identity_audit.py`.

## 12. Installation et profils — depuis NB-05d (0.3.0)

Gestion **native** des profils par Gecko. Détail et tests : `reports/NB-05d-installation-profils.md`.

- Lanceur `NoxBrowser.exe` : transmet l'identité (`XUL_APP_FILE` → `core\browser\noxbrowser.ini` : `Name=NoxBrowser`,
  `Vendor=NoxLab`, `Profile=NoxLab\NoxBrowser`, `RemotingName=noxbrowser`) et démarre `core\noxbrowser.exe`. Rien d'autre.
- Premier lancement : Gecko crée `%APPDATA%\NoxLab\NoxBrowser\profiles.ini`, `installs.ini` et le profil
  `Profiles\<x>.default-release`, dédié à l'installation (empreinte du dossier `core`). Lancements suivants : même profil.
- Installateur : ne crée aucun profil, ne migre rien. Seule exception, à l'installation et hors environnement isolé : une
  liste de profils qui ne désigne que des dossiers disparus est renommée `.orphelin-<date>` (conservée) pour éviter le
  message natif « Profile Missing ». Raccourcis : NoxBrowser (menu Démarrer, Bureau en option), dossier
  « NoxBrowser - outils » : Gestionnaire de profils (`-ProfileManager`), Importer depuis Floorp (`NoxMigration.exe`).
- Importation : assistant natif de Firefox (`MigrationUtils.showMigrationWizard`), proposé par la carte « Importer vos
  données » de NoxHub (préférence `noxbrowser.import.offer`) ; `EnableProfileMigrator=0` empêche l'import automatique au
  premier démarrage.
- Tests : `scripts/test/nb05d/fresh-install-test.py` (copie du programme installé, dossier de profils neuf, lancements sans
  option de profil) ; option de test de l'installateur `/test-etat-profils=<dossier>` (dossier explicite uniquement).


## 13. Sécurité, mises à jour et interface — depuis NB-05e (0.4.0)

Détail et tests : `reports/NB-05e-securite-maj-ux.md`.

- **NoxGuard** (`modules/NoxGuard.sys.mjs`) : état des listes de protection (fournisseurs lus comme Firefox, 15 min de
  grâce au démarrage, motif d'échec de Firefox), veille des bulletins Mozilla et des versions Floorp, clé Safe Browsing
  personnelle (avec `excludeFromGoogleSafeBrowsingKeyCheck`, seulement si une clé existe). `level()` : vert / orange /
  rouge. Une seule barre de notification, pour une alerte rouge nouvelle (mémorisée dans `noxguard/state.json`).
- **NoxGuardUI** (`modules/NoxGuardUI.sys.mjs`, `content/noxguard/`) : bouton `nox-guard-button` (CustomizableUI, barre de
  navigation par défaut) et panneau `nox-guard-view` ; NoxHub n'affiche plus qu'une ligne d'état.
- **NoxUpdate** (`modules/NoxUpdate.sys.mjs`) : manifeste `noxupdate.json` signé ECDSA P-256 (clé publique intégrée,
  `nox/update/noxupdate-cle-publique.jwk.json`), paquet = installateur `setup.exe` (taille, SHA-256), téléchargé dans
  `<programme>\noxupdate\`. Installation : `setup.exe /S /maj /attendre=<pid> /relancer /verifier /dir=<programme>
  /profil=<profil> [/portable]` ; la nouvelle version écrit `noxupdate\ok-<version>.json` au démarrage ; sans elle en
  3 min l'installateur remet `core.previous` et écrit `noxupdate\echec-<version>.json`. Source :
  `noxbrowser.update.manifestURL` (fixée par `nox/release.json`, « update »). Publication :
  `scripts/package/noxupdate_publish.py` (clé privée `%USERPROFILE%\.noxlab`, jamais dans le dépôt), outil
  `nox/tools/NoxSign.cs`.
- **Thème** : jetons Firefox 161 dans `nox/features/nox-identity/theme.css` ; pages internes : `content/theme/pages.css`
  (feuille utilisateur, `@-moz-document` + thème sombre), enregistrée par `modules/NoxTheme.sys.mjs`.
- **Icônes des panneaux IA** : `content/panel-icons/`, choisies par l'hôte de l'adresse du panneau
  (patch `0006-icones-panneaux-ia.patch`) ; une icône choisie par l'utilisateur reste prioritaire.
- Tests : `scripts/test/nb05e/` (`sb-diagnostic.py`, `guard-check.py`, `color-audit.py`, `prepare-versions.py`,
  `noxupdate-test.py`).

## 14. Moteur Firefox officiel — depuis NB-06 (0.5.0)

### Principe
```
┌──────────────────────────────────────────────────────────────┐
│  Couche NoxBrowser (nox/) : NoxHub, NoxControl, NoxGuard,     │  inchangée (modules ESM, pages, thème, lanceur)
│  NoxUpdate, NoxSession, NoxWatch, barre latérale intelligente │
├──────────────────────────────────────────────────────────────┤
│  Interface Floorp construite depuis ses sources (Vite)        │  upstream/floorp @ commit épinglé (12.21.5)
│  + 31 correctifs JS de modules Firefox + 77 préférences       │  appliqués par prepare_firefox.py
╞══════════════════════════════════════════════════════════════╡
│  FIREFOX OFFICIEL : binaires signés Mozilla, NON modifiés     │  archive.mozilla.org, GPG + SHA256SUMS + Authenticode
└──────────────────────────────────────────────────────────────┘
```
Les seules différences compilées entre Floorp-Runtime et Firefox, côté Windows, ne sont pas utilisées par NoxBrowser
(API de jetons de profils privés de Floorp, raccourcis « sans remplacement », lanceur de bureau) ou sont remplacées sans
compilation : réécriture « Firefox → Floorp » des textes (remplacée par `rebrand_l10n.py`, déjà en place), invalidation
du cache de démarrage (`buildid2` de Floorp → BuildID propre à chaque construction dans `noxbrowser.ini`).

### Chaîne de construction
| Étape | Outil | Contrôles |
|---|---|---|
| moteur | `scripts/package/prepare_firefox.py --version X` | GPG (clé de Mozilla épinglée), `SHA256SUMS`, Authenticode « Mozilla Corporation » sur les exécutables et bibliothèques ; 7-Zip pour les `omni.ja` « optimisés » de Mozilla |
| couche Floorp | idem | `tools/patches` de Floorp appliqués par `git apply` (échec = arrêt), `override.ini` → `firefox.js`, `chrome.manifest` (interface `noraneko`), injection de `chrome_root.js` dans `browser.xhtml` (outil `xhtml.ts` de Floorp), icônes |
| NoxBrowser | `scripts/package/build_alpha.py` | version / BuildID / signataire = `nox/release.json` (section `engine`), commit de l'interface identique partout ; images de marque Mozilla toutes remplacées ; icône des fenêtres (`chrome/icons/default`) |
| intégration | `scripts/package/update_engine.py` | prépare, met à jour `release.json` et `upstream.lock.json`, construit, installe une copie de test et lance les contrôles |

### Identité et confidentialité
- `noxbrowser.ini` : `Version` = version de Firefox (compatibilité des extensions et du paquet de langue Mozilla),
  `BuildID` = date de construction NoxBrowser, **pas** de section `[Crash Reporter]` (aucun rapport envoyé à Mozilla).
- Exclus du paquet : `updater.exe`, `maintenanceservice*.exe`, `default-browser-agent.exe`, `private_browsing.exe`,
  `desktop-launcher`, `application.ini`, désinstalleur. `firefox.exe` → `noxbrowser.exe` (et son `.sig`, exigé par Widevine).
- Clés d'API de Mozilla jamais utilisées : NoxGuard vide les adresses Google Safe Browsing sans clé personnelle ;
  `browser.region.network.url` vide (service de localisation de Mozilla). La géolocalisation des sites passe par Windows.
- Signature des extensions : exigée par le moteur Mozilla (`MOZ_REQUIRE_SIGNING`) et en plus verrouillée par l'autoconfig.

### Profils et retour arrière
- Gecko ne compare que la **version majeure** pour la rétrogradation : au sein de 162.x, mise à jour et retour arrière
  sont libres ; le changement de BuildID vide seulement le cache de démarrage.
- Changement de version majeure (161 → 162…) : l'installateur copie le profil (`<profil>.sauvegarde-<date>`,
  `noxbrowser-sauvegarde.json`, deux copies gardées) avant la bascule ; sans copie, pas de mise à jour.
- Retour vers un moteur plus ancien (`/rollback`, ou retour automatique de NoxUpdate) : restauration de la copie, profil
  actuel gardé (`<profil>.remplace-<date>`) ; refus sans copie, ou sans accord (`/restaurer-profil` en silencieux).
- Les moteurs de Mozilla (`MOZ_BLOCK_PROFILE_DOWNGRADE`) refusent eux-mêmes un profil d'une version majeure plus récente.

### Tests
`scripts/test/nb06/engine-security.py` (moteur, signatures, bulletins, Fission, bac à sable, extensions, Safe Browsing,
sites, outils de développement) et `engine-update-test.py` (0.4.0 → 0.5.0 par NoxUpdate, copies et restaurations du
profil, retour automatique avec changement de moteur).

## 15. NoxUpdate dans les Paramètres, NoxGuard lié au moteur exécuté — NB-06b (0.5.1)

- **NoxGuard** : version et build Gecko lus dans le processus (`platformVersion`, `platformBuildID`), comparés au moteur
  déclaré par la construction (`noxbrowser-release.json`, `engine.firefox` / `engine.buildID`) ; différence : alerte
  rouge. Au démarrage, un changement de moteur (dans `state.moteur`, ou à défaut dans le moteur de la dernière
  vérification) déclenche le recalcul du verdict à partir des bulletins de Mozilla enregistrés (`judge()`) : une faille
  n'est retirée que si son bulletin la déclare corrigée dans la version exécutée ; vérification en ligne 20 s après
  (`moteurAConfirmer`). Un échec de vérification est enregistré à part (`derniereTentative`) et n'efface pas le verdict.
  Alertes typées (`categorie` : moteur, protection, mise-a-jour, veille, option) ; `engineStatus()` pour l'état du
  moteur seul.
- **NoxAbout.sys.mjs** : observe `document-element-inserted` pour `about:preferences` (page privilégiée du processus
  principal), masque les groupes `updates` et `newsletter` de la rubrique « À propos » de Firefox 162 et insère la
  carte NoxUpdate (version, moteur, actions, progression, notes, historique, retour arrière). La politique
  `DisableAppUpdate` reste en place.
- **NoxUpdate** : `currentRelease()` (notes et historique embarqués par `build_alpha.py` depuis CHANGELOG.md via
  `scripts/package/changelog.py`), `previousRelease()` (core.previous), `rollback()` (`Uninstall.exe /rollback
  /attendre=<pid> /relancer /profil=…`), historique par profil (`retour-<date>.json` écrit par l'outil).
- **Patchs** : `0003` (fenêtre À propos : état NoxUpdate), `0007` (page À propos du Hub : version du moteur).
- **Protection Google** : `chrome://noxbrowser/content/noxguard/google.html` (procédure, `NoxGuard.testPersonalKey`).
- Tests : `scripts/test/nb06b/upgrade-regression.py`.

## 16. Safe Browsing v5 avec clé personnelle, intégration Windows — NB-06c (0.5.2)

- **Listes Google** : Firefox 162 demande toutes les listes du fournisseur `google5` en une seule requête
  `GET v5/hashLists:batchGet?names=…` (une requête par adresse de mise à jour, `UrlClassifierListManager`). Les noms v5
  viennent de `THREAT_NAME_CONV_TABLE_V5` (relevés dans `xul.dll`) : `goog-phish-proto` → `se-4b`,
  `goog-malware-proto` → `mw-4b`, `goog-unwanted-proto` → `uws-4b`, `goog-harmful-proto` → `pha-4b`,
  `goog-globalcache-proto` → `gc-32b`, `goog-badbinurl-proto` → `mwb-4b`, `goog-downloadwhite-proto` → `csdda-32b`.
  Les deux dernières ne sont pas publiques ; une liste refusée fait échouer toute la requête. `NoxGuard.applyGoogleLists`
  (branche par défaut, appelée par `prepare()` depuis `noxbrowser.cfg` avant `SafeBrowsing.init`) restreint
  `provider.google5.lists` aux listes accessibles à la clé (relevé `v5/hashLists`, préférence
  `noxbrowser.guard.google.listesAccessibles`, à défaut les listes publiques documentées) et vide
  `provider.google4.lists` (sinon les tables retirées retomberaient sur l'API v4, aux mêmes restrictions).
- **Confirmation** : `state.google.configuration` date la configuration en vigueur ; une liste Google n'est « à jour »
  qu'après un téléchargement réussi postérieur (sinon « en-attente », orange). Test réel de détection
  (`detectionSelfTest`, `nsIUrlClassifierDBService.lookup` avec complétion `v5/hashes:search`) sur les adresses de test
  de Google, après chaque téléchargement réussi (au plus une fois par jour). Test de la clé : relevé v5 puis
  téléchargement d'essai limité (`sizeConstraints.maxUpdateEntries=1024`) des listes qui seront demandées.
- **NoxDefault.sys.mjs** : remplace, sur l'objet interne de `ShellService`, `isDefaultBrowser(Async)`,
  `isDefaultHandlerFor`, `setDefaultBrowser`, `setAsDefault`, `setAsDefaultPDFHandler` et les épinglages. État lu dans
  `UrlAssociations\<proto>\UserChoiceLatest\ProgId` (sinon `UserChoice`) ; « Définir par défaut » ouvre
  `ms-settings:defaultapps?registeredAppUser=NoxBrowser`. Contrôle de l'inscription ; réparation par
  `Uninstall.exe /reparer-integration`, seulement pour l'installation inscrite (`Uninstall\NoxBrowser\InstallLocation`).
- **Installateur** : `RegisterCapabilities` (installation, mise à jour, réparation) recrée `Capabilities`
  (http, https, .html, .htm), garde les autres types dans `OpenWithProgids`, retire les inscriptions `Firefox*`/`Floorp*`
  qui visent le dossier installé, prévient Windows (`SHChangeNotify`) et vérifie l'inscription relue. Les clés UserChoice
  ne sont jamais écrites. Tests : `/test-inscription=NoxBrowserTest…`, `/test-desinscription=…`.
- Tests : `scripts/test/nb06c/safebrowsing-windows.py`.

## 17. Diagnostic natif des listes, profil local — NB-06d (0.5.3)

- **Emplacement** : Gecko range les bases Safe Browsing dans le profil LOCAL (`ProfLD\safebrowsing`, sous
  `%LOCALAPPDATA%`), pas dans le profil principal (`ProfD`, `%APPDATA%`). NoxGuard ne déduit plus rien des fichiers :
  `NoxGuard.storedTables()` lit `nsIUrlClassifierDBService.getTables` (tables chargées et leur état), et
  `protectionStatus()` donne par fournisseur `enregistrees`, `manquantes`, `derniereIssue`, plus `stockage`
  (dossier, nombre de fichiers, tables du service).
- **Issue des mises à jour** : `safebrowsing-update-begin` (fournisseur) puis `safebrowsing-update-finished` (résultat) ;
  `recordOutcome` compare des empreintes de l'état des tables (`state.listes[fournisseur]` dans
  `noxguard/state.json`, sans donnée personnelle) : `initialisation`, `modifiee`, `inchangee`, `echec`.
- **États** : « incomplet » (réussite mais tables absentes du service, orange) ; échec postérieur à une réussite sans
  alerte tant que les listes ont moins de 24 h (« en retard » au-delà).
- **Relance NoxUpdate** : `Setup.cs Launch` relance avec `XRE_PROFILE_PATH` + `XRE_PROFILE_LOCAL_PATH` (dossier local
  transmis par `/profil-local=`, sinon calculé `%APPDATA%\…` → `%LOCALAPPDATA%\…`) ; `-profile` seulement si les deux
  dossiers sont identiques (portable, profil hors AppData).
- Tests : `scripts/test/nb06d/protections-diagnostic.py` (profil principal et local séparés, comme une installation
  normale ; les tests précédents, lancés avec `-profile`, les confondaient).

## 18. Démarrage et proposition « navigateur par défaut » — NB-06d complément (0.5.4)

- **Ouverture des Paramètres Windows** (`NoxDefault.openWindowsSettings`) : `nsIExternalProtocolService
  .getProtocolHandlerInfo("ms-settings")`, action `useSystemDefault`, `launchWithURI` (ShellExecute, sans boîte de
  dialogue du moteur). Jamais `explorer.exe <adresse>` : Windows 11 l'interprète comme un chemin et ouvre Documents.
- **Proposition de démarrage** : `DefaultBrowserCheck.prompt` et `willCheckDefaultBrowser` (moz-src, objet partagé)
  remplacés par NoxDefault au démarrage. Trois choix ; `noxbrowser.default.nextPrompt` (secondes) : +7 jours pour
  « Plus tard », +1 jour après « Définir par défaut » ; « Ne plus me demander » → `browser.shell.checkDefaultBrowser`
  = false (case « Toujours vérifier » des Paramètres). Inscription vérifiée (`registration()`), réparée si possible,
  problème restant affiché dans la proposition.
- Diagnostic : `NoxDefault.lastPromptAnswer()`, `lastSettingsRequest()` (méthode, adresse, erreur éventuelle).
- Tests : `scripts/test/nb06d/demarrage.py` ; sonde des sélecteurs de fichiers pour copies de test
  `scripts/test/nb06d/filepicker-sonde.js` (ajoutée au `noxbrowser.cfg` de la copie, variable `NOX_FP_LOG`).


## 19. NoxUpdate en direct, personnalisation par fusion — NB-06f (0.5.5)

- **État partagé de NoxUpdate** (`NoxUpdate.status()`) : `operation` ∈ `verification`, `telechargement`, `controle`
  (empreinte SHA-256 du paquet), `preparation` (installateur revérifié avant la fermeture), `installation`,
  `retour-arriere` ; `etape` (libellé commun, `ETAPES`), `progression` (%), `octets` `{recus, total}`,
  `verificationEnCours`. Abonnés notifiés au plus toutes les 150 ms (`tick`), immédiatement aux changements d'étape.
- **Une vérification à la fois** : `check()` renvoie la promesse en cours (`checking`) à tout appelant.
- **Erreur de connexion** distinguée (`erreur.connexion`, `dernierResultat.connexion`) : `TypeError`/NetworkError de
  `fetch`, fichier de dépôt introuvable.
- **Dépôt local** : copie par blocs de 4 Mo (`IOUtils.read` avec `offset`), progression réelle comme en HTTPS.
- **Panneau NoxGuard** (`NoxGuardUI`) : carte `#nox-g-update` et bouton `#nox-g-check` régénérés seuls
  (`refreshCards`) à chaque notification de NoxUpdate, tant que le panneau est ouvert (`ViewShowing` → abonnement,
  `ViewHiding` → désabonnement) ; `manualCheck()` (veille NoxGuard + NoxUpdate en parallèle), unique pour toutes les
  fenêtres, état gardé au niveau du module (réouverture du panneau). Les alertes `noxupdate` / `noxupdate-erreur`
  sont affichées dans la carte, plus dans la liste.
- **Page À propos** (`NoxAbout`) : même `status()`, même `etape`, re-rendue à chaque notification.
- **NoxImport** (`NoxImport.sys.mjs`, démarré par `noxbrowser.cfg` après `browser-delayed-startup-finished`) :
  `<profil>/noxbrowser-import/configuration.json` (format 1) préparé navigateur fermé par
  `scripts/importer-donnees-noxbrowser.ps1`. Étapes : nom du profil (gestionnaire de profils de Firefox s'il est
  actif, sinon `nsIToolkitProfileService`), panneaux web reconnus par leur hôte (aucun doublon), `position_start:
  false` (= gauche), `autoUnload: false`, profil de performances (`noxbrowser.resources.profile` + valeurs de la
  barre latérale), `browser.startup.page` ramené à la valeur par défaut 3 (la reprise prudente de NoxSession reste
  possible), thème, préférences d'une liste fermée jamais déjà choisies, cookies (`Services.cookies.add` si
  `cookieExists` est faux ; conteneurs et expirés ignorés), uBlock Origin (`AddonManager.getInstallForFile`,
  identifiant interne d'origine posé dans `extensions.webextensions.uuids` pour retrouver
  `storage/default/moz-extension+++<id>`). Puis `rapport.json` (nombres seulement), configuration renommée
  `configuration-appliquee-<date>.json`, copie des cookies supprimée, barre d'information.
- **Script** : sonde d'isolation MSIX, NoxMigration (sauvegarde intégrale vérifiée puis favoris, mots de passe,
  formulaires), dépôt de la personnalisation, mise à jour par l'installateur du dépôt local (SHA-256 du manifeste,
  `pending.json` comme NoxUpdate, `/maj /relancer /verifier /profil=<profil préparé>`).
- Tests : `scripts/test/nb06f/personnalisation-test.py` (profil de test lancé explicitement : Gecko ignore la variable
  APPDATA et utiliserait sinon le dossier Windows réel).
