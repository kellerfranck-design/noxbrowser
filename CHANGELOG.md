# Journal des versions

## 0.8.6 Alpha — 20 décembre 2026 (navigateur par défaut à l'installation)

- **Installation : « Faire de NoxBrowser mon navigateur par défaut »**, case cochée par défaut. À la fin, Windows
  ouvre la page « Applications par défaut » de NoxBrowser : un clic sur « Définir par défaut » confirme. Le choix
  reste celui de l'utilisateur : NoxBrowser n'écrit jamais dans les réglages protégés de Windows.

## 0.8.5 Alpha — 15 décembre 2026 (barre de favoris agrandissable)

- **Taille de la barre de favoris** : « Personnaliser NoxHub » → « Barre de favoris » : Normale, Grande ou Très
  grande. Le texte et les icônes des favoris grossissent dans toutes les fenêtres, sans toucher au reste de
  l'interface (confort de lecture). Réglage enregistré dans le profil.

## 0.8.4 Alpha — 15 décembre 2026 (sécurité : Firefox 162.0.1 ; bouclier NoxGuard)

- **Sécurité : moteur Firefox 162.0.1** (binaires officiels de Mozilla), qui corrige la faille de gravité élevée
  MFSA 2026-142 présente dans Firefox 162.0.
- **Bouclier vert sur une installation neuve** : la protection Google contre les faux sites (Safe Browsing), qui
  demande une clé personnelle, est facultative. Non configurée, elle ne rend plus le bouclier orange ; elle reste
  signalée dans le panneau NoxGuard (« Protection Google à configurer (facultatif) », avec le bouton de configuration)
  et sur NoxHub. L'orange et le rouge restent réservés aux vrais problèmes (faille connue, listes en retard ou en
  échec, protections désactivées).
- **Page de téléchargement** : procédure simplifiée pour ajouter la protection Google ; l'empreinte de
  l'installateur est expliquée (vérification facultative, rien à saisir).

## 0.8.3 Alpha — 15 décembre 2026 (une seule barre latérale)

- **Une seule barre latérale** : la barre de NoxBrowser (panneaux web, à gauche). La barre latérale de Firefox
  (onglets, marque-pages, chatbot, historique, mots de passe), qui faisait doublon, est masquée et son bouton retiré de
  la barre d'outils (il peut être remis par « Personnaliser la barre d'outils »). Les marque-pages (Ctrl+B) et
  l'historique (Ctrl+H) restent accessibles. Avec les onglets verticaux de Firefox, qui vivent dans cette barre, elle
  reste affichée.

## 0.8.2 Alpha — 15 décembre 2026 (distribution publique)

- **Mises à jour et contenu NoxHub en ligne** : NoxUpdate et NoxHub lisent désormais le canal public de NoxBrowser
  sur GitHub au lieu d'un dossier de ce PC. Toute personne qui installe NoxBrowser reçoit donc les nouvelles versions,
  la une et les chroniques. Les fichiers restent signés et vérifiés comme avant ; les installateurs sont publiés dans
  les versions (Releases) du dépôt public.
- **Installation : emplacement au choix.** L'installateur ouvre une fenêtre avec le dossier d'installation (bouton
  « Parcourir… ») et le raccourci Bureau. Le dossier doit être vide ou nouveau (il est supprimé en entier à la
  désinstallation), ou contenir déjà NoxBrowser ; un dossier qui demande des droits administrateur (Program Files) est
  refusé avec une explication. Une installation existante est mise à jour là où elle se trouve.
- **Correctif : dossier avec accents.** Installé dans un dossier dont le chemin contient des accents (« Jeux vidéo »,
  compte Windows « Gérard »…), NoxBrowser ne démarrait pas (« Couldn't read application.ini »). Le lanceur transmet
  désormais l'identité de NoxBrowser au moteur par un chemin relatif dans ce cas ; les redémarrages sont couverts.
- Page de téléchargement (Netlify) et dépôt public du code source (licence MPL-2.0) préparés.

## 0.8.1 Alpha — 14 décembre 2026 (correctif : ouverture des onglets)

- **Ctrl+T et le bouton « + » ouvrent de nouveau un onglet.** Depuis la 0.7.2, le nouvel onglet (qui affiche
  NoxHub) était refermé aussitôt par la protection anti-doublon de l'onglet NoxHub permanent. Cette protection ne
  s'applique plus qu'à la page d'accueil d'une nouvelle fenêtre.
- **Nouvel onglet** : NoxHub sert de page de nouvel onglet ; un raccourci ou une recherche s'y ouvre dans ce même
  onglet. L'onglet NoxHub épinglé ouvre toujours ses liens dans de nouveaux onglets.
- **Bouton Accueil** : ramène à l'onglet NoxHub épinglé, sans remplacer la page en cours.
- Tests de l'onglet permanent complétés par ces cas.

## 0.8.0 Alpha — 11 décembre 2026 (NB-12 : NoxHub, le gaming d'abord)

- **Nouvelle page NoxHub**, d'après la maquette validée :
  - grand en-tête avec image de fond, recherche arrondie, bouton « Personnaliser » ;
  - accès rapides avec les vrais logos et une tuile « Ajouter » ;
  - article gaming à la une, qui change avec le contenu éditorial ;
  - cartes « Jouer moins cher », « Nostalgie », « Gaming alternatif » ;
  - « Les chroniques du joueur — par Noxius » ;
  - colonne de droite : « Bons plans du moment » (3 promotions, logo de la boutique), « Hier et aujourd'hui »,
    carte NoxLabel ;
  - plus bas : laboratoire NoxLab, « Nos univers sur le Web », l'univers Noxius, « Bientôt ».
- **Fenêtres des rubriques**, construites seulement à l'ouverture :
  - Jouer moins cher : jeux gratuits, promotions, boutiques officielles ;
  - Nostalgie : hier et aujourd'hui, classiques ;
  - Gaming alternatif : sélection NoxLab (portages, recompilations, moteurs libres, émulation), cloud gaming, mods et
    graphismes, MMORPG, actualités, sorties à suivre.
- **Personnalisation** dans une seule fenêtre, tout en local :
  - fond éditorial, image personnelle ou aucun ;
  - couleur d'accentuation ;
  - rubriques affichées et leur ordre ;
  - musique dans la barre latérale ;
  - mode minimaliste conservé.
  - L'ancien agencement est repris automatiquement.
- **Musique** : YouTube Music, Spotify, Deezer et Amazon Music, en panneaux de la barre latérale.
  - Chargés seulement à leur ouverture ; la lecture continue quand le panneau est masqué.
  - « Décharger » libère la mémoire.
- **Contenu éditorial** : nouvelles rubriques gaming et chroniques (textes fournis par l'auteur uniquement).
  - Illustrations publiées avec le contenu, contrôlées par leur empreinte signée.
  - Images en ligne seulement depuis des sources officielles.
- **Sobriété** :
  - au chargement, seules les promotions sont lues ; les autres sources attendent leur fenêtre ;
  - aucune lecture automatique ni animation continue ; horloge et menu retirés.
- **PHILOSOPHIE.md** : la ligne du projet, à lire par toute personne et toute IA avant d'intervenir.

## 0.7.3 Alpha — 11 décembre 2026 (NB-11 : logos officiels dans NoxHub)

- **Vrais logos en couleur** des réseaux et plateformes : YouTube, YouTube Music, Spotify, Apple Music, Amazon Music,
  Instagram, TikTok, Facebook, X, Gumroad, Discord, et les emblèmes des sites NoxLab (Noxius, NoxPanel,
  Nox Observatory, Chroniques de Vaelys, Ordo Sanctus).
  - Fichiers SVG intégrés au navigateur (environ 60 Ko) : aucune requête réseau pour les afficher.
  - 30 pixels, sans cadre ni filtre gris, espacés ; nom de la plateforme au survol.
  - Page et groupe Facebook distincts (pictogramme « groupe »).
  - Une seule rangée de réseaux sur l'accueil (carte NoxLabel) : la rangée du bas de page est retirée.
- **Raccourcis** : logo du site reconnu (YouTube, Luna, GeForce NOW, Xbox, sites NoxLab…) ; site inconnu : initiale.
- **Cloud gaming** : logos Luna, NVIDIA GeForce NOW et Xbox sur les boutons d'accès.
- Dessins des logos : Simple Icons (CC0), couleurs officielles des marques.

## 0.7.2 Alpha — 10 décembre 2026 (NB-11 : onglet NoxHub permanent, catalogue NoxLab)

- **Onglet NoxHub permanent.** Onglet épinglé natif de Firefox, toujours à l'extrême gauche, sans croix.
  - Il ne se ferme ni par Ctrl+W, ni par clic molette, ni par le menu contextuel, ni par « Fermer les autres onglets »
    ou « Fermer tous les onglets ».
  - Il ne se déplace pas, ne se désépingle pas, ne se duplique pas et ne se détache pas dans une autre fenêtre.
  - Fermer le dernier onglet classique ramène sur NoxHub ; la fenêtre entière se ferme normalement (croix, Alt+F4).
  - Restauré au démarrage avec la session, sans doublon ; une nouvelle fenêtre a le sien, une fenêtre privée non.
  - Les liens de NoxHub, la recherche et une adresse saisie dans cet onglet s'ouvrent dans de vrais onglets.
  - Aucune minuterie ajoutée : NoxHub non affiché ne fait aucune requête.
  - Intégré au module NoxHub existant ; réglage `noxbrowser.noxhub.permanentTab` (activé).
- **Catalogue NoxLab.**
  - Laboratoire : disponibilité publique distincte de l'état de développement (NoxPanel : « Disponible » et
    « En développement »), catégories, sélection de 4 projets sur l'accueil.
  - « Tout le laboratoire » et « Toute la discographie et les clips » : catalogue filtrable, construit seulement à
    l'ouverture et libéré à la fermeture.
  - Rangée discrète d'icônes des réseaux officiels (site, YouTube, Spotify, Apple Music, Amazon Music,
    YouTube Music, Instagram, TikTok, Facebook, Gumroad).
- Test `scripts/test/nb11/onglet-permanent-test.py` : 18/18.

## 0.7.1 Alpha — 10 décembre 2026 (NB-11 : actualisation sans intervention)

- **Contenu NoxHub toujours à jour, sans redémarrage.**
  - Le fichier éditorial local est relu à chaque affichage de NoxHub : un fichier de 5 Ko, aucune requête réseau.
  - Un onglet NoxHub déjà ouvert se met à jour quand on y revient.
  - Pour un dépôt en ligne, la relecture se fait au plus une fois par heure.
- **Bouton ↻ discret** dans l'en-tête de NoxHub : il relit tout de suite le contenu NoxLab et l'onglet gaming
  affiché, et vérifie les mises à jour du navigateur.
- **Nouvelle version de NoxBrowser signalée sans recherche manuelle.**
  - La détection reste automatique : 2 minutes après le démarrage, puis toutes les 6 heures.
  - Elle se voit désormais : petite pastille sur l'icône NoxGuard (orange, rouge s'il s'agit de sécurité), infobulle,
    et ligne « … est disponible — ouvrir » dans NoxHub.
  - Aucune fenêtre ni bandeau imposé.
- Test `scripts/test/nb11/actualisation-test.py` : 9/9.

## 0.7.0 Alpha — 10 décembre 2026 (NB-11 : NoxHub 2.0)

Même moteur (Firefox 162.0 officiel). Détail : `reports/NB-11-noxhub-2.md`.

- **NoxHub 2.0**, page d'accueil vivante. Six rubriques :
  - à la une ;
  - Création & NoxLabel : sorties, clips et instrumentaux, créations et coulisses, prochainement ;
  - le laboratoire : six états éditoriaux, sans pourcentage ni date inventée ;
  - Gaming Corner :
    - jeux PC gratuits (GamerPower), promotions (CheapShark) ;
    - actualités (jeuxvideo.com, Gamekult), RPG et MMORPG (MMORPG.com), mods et graphismes (DSOGaming) ;
    - sorties et jeux à suivre, sélectionnés par NoxLab ;
    - accès Luna, GeForce NOW et Xbox Cloud ;
  - accès rapides : tes raccourcis personnels, conservés ;
  - « Bientôt sur NoxLab ».
- **Personnalisation** : chaque rubrique peut être masquée ou déplacée, ainsi que chaque onglet du Gaming Corner.
  Accueil riche ou minimaliste, au choix. La barre de recherche reste centrale.
- **Contenu éditorial séparé du navigateur** (`editorial/noxhub.json`).
  - Publié signé avec la clé NoxUpdate par `scripts/noxhub/publier-editorial.py`, sans mise à jour du navigateur.
  - Un fichier altéré est ignoré.
  - Les éléments expirés disparaissent d'eux-mêmes.
- **Sobriété**
  - Aucun processus ni minuterie supplémentaire.
  - Requêtes anonymes, et seulement à l'affichage, quand le cache local est périmé (2 à 6 h).
  - Aucune requête en mode minimaliste ou contenus en ligne désactivés.
  - Images chargées à la demande, aucune lecture automatique.
- **Tâche quotidienne de 9 h** (Claude) : contenu NoxHub vérifié, publié seulement s'il y a du nouveau, et contrôle
  de sécurité (`scripts/maintenance/bilan-quotidien.py`, lecture seule) en deuxième filet de la maintenance NB-09.

## 0.6.0 Alpha — 10 décembre 2026 (NB-10 : vidéos protégées, Prime Video)

Même moteur (Firefox 162.0 officiel). Détail : `reports/NB-10-video-protegee.md`.

- **Prime Video refusait toute lecture (« Vidéo indisponible », sans code d'erreur).** Les autres navigateurs du même
  moteur la lisaient.
  - Cause : la vérification d'authenticité du navigateur par Widevine (« VMP »). Le moteur de Firefox cherche son
    exécutable sous le nom fixe `firefox.exe` pour transmettre à Widevine les fichiers à vérifier.
  - Dans NoxBrowser, ce fichier était renommé `noxbrowser.exe` : Widevine jugeait le navigateur non vérifié, et Prime
    Video refusait la licence.
  - Correction : `firefox.exe` et `firefox.exe.sig` d'origine Mozilla restent en place, inchangés, à côté de
    `noxbrowser.exe`. Aucun réglage, aucune protection, aucune identification modifiés ; le profil n'est pas touché.
- Contrôle permanent dans `engine-security.py` (aussi exécuté par la maintenance automatique NB-09).
- Diagnostic utilisateur `scripts\diagnostic-video-protegee.cmd` (lecture seule) et sondes de lecture sans compte
  (`scripts/test/nb10/`).

## 0.5.9 Alpha — 10 décembre 2026 (NB-09 : maintenance automatique de la sécurité)

Même moteur (Firefox 162.0 officiel). Détail : `reports/NB-09-maintenance-automatique.md` ; procédure :
`UPDATING.md`, « Maintenance automatique ».

- Maintenance sans IA :
  - une tâche planifiée de Windows (toutes les 4 h, et à l'ouverture de session si la dernière veille est
    ancienne) surveille Firefox et les bulletins de Mozilla ;
  - si une Firefox plus récente existe : elle la construit dans un arbre indépendant, la teste (13 suites) et la
    publie, signée, dans le dépôt NoxUpdate local ;
  - aucun processus permanent ; jamais de réveil du PC ; travail lourd différé pendant les jeux, le plein écran,
    une forte charge ou sur batterie.
- Échec (signature de Mozilla invalide, couche Floorp inapplicable, construction, tests) : publication bloquée,
  rapport précis, « intervention requise » affichée. Téléchargement coupé : nouvel essai automatique.
- Clé de signature protégée :
  - magasin de clés de Windows, non exportable ;
  - copie de secours chiffrée par mot de passe ;
  - la publication automatique refuse l'ancien fichier en clair (`scripts\proteger-cle-signature.cmd`).
- NoxGuard et page À propos : une ligne « Maintenance automatique » donne :
  - la dernière et la prochaine vérification ;
  - l'état du moteur ;
  - le correctif en préparation ou différé ;
  - l'intervention requise.
  Elle est lue dans un état signé à côté du manifeste et ignorée s'il est altéré. NoxUpdate vérifie le dépôt
  toutes les 6 h (au lieu de 24).
- Veille sans l'outil `gh` (API publique de GitHub, fichiers bruts des bulletins). Un téléchargement tronqué de
  Firefox est signalé comme tel (jamais comme fichier complet).

## 0.5.8 Alpha — 10 décembre 2026 (NB-08 : compatibilité cloud gaming et multimédia)

Même moteur (Firefox 162.0 officiel). L'identification globale ne change pas. Aucune protection, aucun processus,
aucune extension. Détail : `reports/NB-08-compatibilite-cloud-gaming.md`.

- NoxCompat : règles de compatibilité par service. Chaque règle donne une liste d'hôtes exacts, une identification
  (Chrome ou Edge, construite par NoxBrowser) appliquée au seul onglet qui les affiche, et des correctifs nommés
  (liste fermée, jamais de code dans une règle). L'identification normale revient dès que l'onglet change d'hôte.
- Règle `amazon-luna` : Luna ne lance ses jeux « direct build » dans le navigateur que pour Chrome, Edge et Safari
  mobile (constaté dans son code). Sur `luna.amazon.*` : identification Chrome, plus le correctif
  `cancelAndHoldAtTime` (fonction Web Audio absente de Gecko, utilisée par Luna avec l'identification Chrome).
- Xbox Cloud Gaming, GeForce NOW, Netflix, Prime Video : étudiés, aucun refus fondé sur le navigateur, donc aucune
  règle. Le lancement d'un jeu et la lecture demandent tes comptes : à vérifier par toi.
- Mises à jour des règles par NoxUpdate : champ `compat` du manifeste signé, appliqué dès la vérification, sans
  nouvelle version. Désactivation complète : `noxbrowser.compat.enabled`.
- Tests : `scripts/test/nb08/compat-test.py`.

## 0.5.7 Alpha — 10 décembre 2026 (NB-07 : consommation en temps réel)

Même moteur (Firefox 162.0 officiel). Aucun nouveau module, aucun pilote, aucun processus permanent. Détail :
`reports/NB-07-consommation-temps-reel.md`.

- NoxControl, nouvelle section « Consommation en temps réel » en tête de page. Pour NoxBrowser et pour le PC entier,
  côte à côte : CPU, mémoire vive, GPU, mémoire vidéo dédiée et partagée, nombre de processus. La source de chaque
  mesure est indiquée. Une mesure indisponible est affichée comme telle, jamais estimée.
- Graphiques des 15 dernières minutes. Mémoire et CPU des panneaux IA et de Messenger.
- Comparaison selon l'activité : NoxBrowser seul, panneaux IA ouverts, Messenger actif, jeu ou application 3D en
  cours (application hors NoxBrowser qui charge le GPU).
- Historique des pics : seuils réglables, durée, situation, processus le plus actif ; conservé dans le profil,
  effaçable.
- Indicateur compact facultatif dans la barre d'outils (« CPU 3 % · 1,8 Go · GPU 5 % », désactivé par défaut).
  Un clic ouvre NoxControl.
- Un seul relevé partagé toutes les 4 s (réglable de 3 à 5 s), seulement quand l'indicateur est affiché dans une
  fenêtre non réduite ou quand NoxControl est visible. Sinon, aucune mesure. NoxControl n'a plus sa propre boucle
  de 2 s.
- Compteurs de Windows (PDH) lus dans un fil séparé, ouvert seulement pendant la surveillance. Le coût de la
  surveillance est mesuré et affiché.
- Tests : `scripts/test/nb07/consommation-test.py`.

## 0.5.6 Alpha — 9 décembre 2026 (NB-06f suite : configuration personnelle définitive)

Même moteur (Firefox 162.0 officiel). Seul changement : la reprise d'Opera GX, impossible autrement (voir
`reports/NB-06f-configuration-personnelle.md`, § 1).

- NoxImport, étape « opera » : lecture seule du profil Opera GX actuel, fusion sans doublon, la donnée la plus récente
  l'emporte. Favoris manquants, visites depuis l'importation Floorp, mots de passe déchiffrés en mémoire dans la
  session de l'utilisateur (DPAPI), cookies et connexions. Liste des sites à reconnecter (noms seulement). Bilan en
  nombres, aucune valeur journalisée.
- uBlock Origin : si le paquet manque, installation du paquet officiel d'addons.mozilla.org (signature vérifiée).
- Script d'importation : Opera GX inclus, sauvegarde intégrale à chaque passage, page Windows « Applications par
  défaut » de NoxBrowser ouverte à la fin.
- Nouveaux scripts : `configurer-edge-secours.cmd` (Edge de secours, mises à jour conservées) et
  `nettoyage-final-opera-floorp.cmd` (après validation seulement).

## 0.5.5 Alpha — 9 décembre 2026 (NB-06f : NoxUpdate en direct, votre profil personnel)

Même moteur (Firefox 162.0 officiel). Détail : `reports/NB-06f-noxupdate-profil.md`.

- NoxUpdate dans le panneau du bouclier NoxGuard : carte « Mises à jour » mise à jour en direct, sans fermer ni rouvrir
  le panneau. « Vérifier maintenant » affiche aussitôt une animation et reste désactivé pendant la vérification ;
  résultat explicite : à jour, mise à jour disponible, erreur de connexion (serveur injoignable) ou autre erreur.
- Téléchargement : progression réelle (pourcentage et Mo reçus, y compris depuis le dépôt local, copié par blocs),
  puis étape « Vérification de l'intégrité » (empreinte SHA-256 du manifeste signé), « Prêt à installer », et à
  l'installation « Préparation de l'installation ». L'état est conservé si le panneau est fermé puis rouvert.
- Une seule vérification à la fois : les demandes simultanées (panneau, page À propos, minuterie) partagent la même.
- Page « À propos de NoxBrowser » synchronisée avec le panneau (mêmes étapes, même progression).
- NoxImport : applique une fois, au démarrage, la personnalisation préparée par
  `scripts/importer-donnees-noxbrowser.cmd`, par fusion (rien n'est écrasé) : cookies absents ajoutés, uBlock Origin
  installé avec ses réglages, nom de profil, barre latérale (Messenger ajouté), profil de performances, restauration
  des onglets, thème sombre, quelques préférences de navigation d'une liste fermée. Bilan affiché en nombres.
- Script d'importation : en une opération, sauvegarde intégrale, copie des favoris, de l'historique et des mots de
  passe (NoxMigration), préparation de la personnalisation, mise à jour vers 0.5.5 si besoin, relance.
- Tests : `scripts/test/nb06f/personnalisation-test.py`.

## 0.5.4 Alpha — 9 décembre 2026 (NB-06d, complément : démarrage et navigateur par défaut)

Corrections constatées dans la session Windows réelle. Même moteur (Firefox 162.0 officiel). Détail :
`reports/NB-06d-complement-demarrage.md`.

- Fenêtre « Documents » au démarrage : ce n'était pas un sélecteur de fichiers mais l'Explorateur de fichiers.
  « Définir par défaut » (proposition de démarrage ou Paramètres) lançait `explorer.exe ms-settings:…` ; Windows 11
  prend ce paramètre pour un chemin et ouvre Documents au lieu des Paramètres. La page des Paramètres Windows est
  désormais ouverte par le mécanisme standard d'ouverture des liens (ShellExecute), comme Firefox.
- Navigateur par défaut : comme les Paramètres ne s'ouvraient pas, le choix n'était jamais fait dans Windows et la
  proposition revenait à chaque démarrage. Nouvelle proposition NoxBrowser, réponse mémorisée : « Définir par
  défaut », « Plus tard » (redemandé dans 7 jours), « Ne plus me demander » (réactivable dans Paramètres →
  « Toujours vérifier… »). L'inscription Windows est vérifiée, et réparée si besoin, avant chaque proposition ; un
  problème restant y est indiqué au lieu d'être masqué.
- Aucun sélecteur de fichiers n'est ouvert au démarrage (vérifié sur des démarrages successifs) ; l'importation des
  données reste facultative (NoxHub, au clic).
- Tests : `scripts/test/nb06d/demarrage.py`.

## 0.5.3 Alpha — 9 décembre 2026 (NB-06d, diagnostic réel des protections)

Correction du diagnostic de NoxGuard constatée dans la session Windows réelle avec 0.5.2. Même moteur (Firefox 162.0
officiel). Détail : `reports/NB-06d-diagnostic-protections.md`.

- NoxGuard : fausse alerte « mise à jour signalée réussie mais aucune liste enregistrée sur le disque » corrigée (Google
  et Mozilla). NoxGuard cherchait les bases dans le profil principal (Roaming) ; Gecko les range dans le profil local
  (Local\…\safebrowsing). Les listes étaient bien téléchargées et utilisées.
- NoxGuard : l'état des listes est lu dans le service de classification de Gecko (tables réellement chargées), plus
  d'après la présence de fichiers ; chaque mise à jour est classée : premières listes reçues, listes actualisées,
  aucun changement, échec (avec son fournisseur).
- NoxGuard : un échec passager après une mise à jour réussie ne déclenche plus d'alerte (les listes en place restent
  utilisées et Gecko réessaie) ; alerte « en retard » si les listes ont plus de 24 h.
- NoxUpdate : relance après une mise à jour avec le profil principal ET son dossier local (comme Gecko après ses propres
  mises à jour), au lieu de « -profile », qui confondait les deux pour un profil non inscrit dans profiles.ini (caches
  écrits dans le profil principal, cache de démarrage non purgé).
- Tests : `scripts/test/nb06d/` (profil principal et profil local séparés, mise à jour 0.5.2 → 0.5.3).

## 0.5.2 Alpha — 9 décembre 2026 (NB-06c, Safe Browsing et intégration Windows)

Corrections constatées dans la session Windows réelle avec 0.5.1. Même moteur (Firefox 162.0 officiel). Détail :
`reports/NB-06c-safebrowsing-windows.md`.

- Protection Google : erreur « download error: 404 » corrigée à la source. Firefox 162 télécharge toutes les listes
  Google en une seule requête Safe Browsing v5 ; deux d'entre elles (fichiers malveillants connus, liste blanche des
  téléchargements) sont réservées aux partenaires de Google, et une seule liste refusée faisait échouer l'ensemble.
  NoxBrowser ne demande plus que les listes accessibles à la clé personnelle, relevées auprès de Google.
- Protection Google : le test de la clé emploie l'API v5 du moteur et télécharge réellement un extrait des listes
  (l'ancien test interrogeait l'API v4 et ne téléchargeait rien) ; bouclier orange tant que le premier téléchargement
  n'est pas confirmé, puis test réel de détection avec les adresses de test de Google.
- Navigateur par défaut : « Définir par défaut » ouvre directement la page NoxBrowser des Paramètres Windows
  (Applications par défaut) ; l'état réel est lu dans les choix de Windows. Le moteur cherchait les identifiants de
  Firefox et ne pouvait ni changer ni reconnaître le navigateur par défaut.
- Intégration Windows : seules les associations http, https, .html et .htm sont proposées en bloc (plus les PDF ni
  les images) ; inscription réécrite et vérifiée à chaque mise à jour NoxUpdate, réparée automatiquement si besoin ;
  aucun épinglage ni association PDF imposés.
- Tests : `scripts/test/nb06c/` (listes Safe Browsing, autotest de détection, intégration Windows, liens externes,
  mise à jour 0.5.1 → 0.5.2).

## 0.5.1 Alpha — 8 décembre 2026 (NB-06b, NoxUpdate et NoxGuard en conditions réelles)

Corrections constatées après la mise à jour réelle 0.4.0 → 0.5.0. Même moteur (Firefox 162.0 officiel). Détail :
`reports/NB-06b-noxupdate-noxguard.md`.

- NoxGuard : état de sécurité recalculé à chaque changement de moteur ; les alertes de Firefox 161 restaient affichées
  après le passage à Firefox 162 (vérification de la veille réutilisée pendant 24 h). Une faille n'est retirée que si
  le bulletin de Mozilla la déclare corrigée dans le moteur exécuté, puis une vérification en ligne confirme (20 s).
- NoxGuard : moteur réellement exécuté vérifié (version et build Gecko comparés à ceux de la construction) ; libellé
  « moteur Firefox 162.0 (binaires officiels de Mozilla) » au lieu de « Floorp null ».
- NoxGuard : état du moteur affiché à part ; alertes classées (moteur, protections, mises à jour, veille, protection
  facultative) ; une vérification échouée n'efface plus le dernier verdict établi.
- Paramètres → À propos de NoxBrowser : NoxUpdate remplace le bloc de mise à jour de Firefox (« Mises à jour désactivées
  par votre organisation ») : version, moteur, recherche, téléchargement, installation, progression, notes, historique,
  dernière vérification, retour arrière sécurisé. Le système de mise à jour de Firefox reste désactivé.
- Fenêtre À propos : état NoxUpdate et accès direct aux mises à jour ; page À propos du Hub : version du moteur
  correcte (affichait « Firefox unknown »).
- Protection Google : page de configuration en français ouverte depuis NoxGuard (4 étapes, test de la clé avant
  enregistrement, redémarrage) ; protections complémentaires présentées (bloqueur de contenu, DNS filtrant).
- Retour arrière lancé depuis les Paramètres : l'outil attend la fermeture, applique la garde du profil et rouvre
  NoxBrowser sur le même profil.
- NoxUpdate : notes de version complètes (puces entières).
- Paramètres : bandeau « Votre navigateur est géré par votre organisation » remplacé par « Certains réglages sont
  fixés par NoxBrowser (sécurité, confidentialité, mises à jour) » (ce sont les politiques de NoxBrowser lui-même).
- Tests : `scripts/test/nb06b/upgrade-regression.py` (0.4.0 → 0.5.0 → 0.5.1 → 0.5.2 et retour arrière depuis les
  Paramètres).

## 0.5.0 Alpha — 8 décembre 2026 (NB-06, moteur Firefox officiel)

Mise à jour de sécurité : moteur **Firefox 162.0 officiel** (binaires signés par Mozilla, non modifiés), qui corrige
MFSA 2026-136 (114 CVE, dont 62 élevées) et MFSA 2026-139. Aucun bulletin ouvert. Détail : `reports/NB-06-moteur-firefox.md`.

- Moteur : binaires de Mozilla téléchargés depuis archive.mozilla.org et vérifiés (signature GPG de Mozilla, SHA256SUMS,
  Authenticode « Mozilla Corporation ») ; interface Floorp (12.21.5, sources) et couche NoxBrowser posées dessus sans
  compilation. La sécurité ne dépend plus du calendrier de Floorp : `scripts/package/update_engine.py` intègre une
  nouvelle version de Firefox en une commande (vérification, construction, contrôles).
- Profil : copie de sécurité automatique avant tout changement de version majeure du moteur ; un retour arrière vers un
  moteur plus ancien restaure cette copie au lieu de rouvrir le profil (profil actuel gardé à côté), ou est refusé.
- Safe Browsing : la clé Google compilée par Mozilla n'est jamais utilisée (réservée à Firefox) ; toutes les adresses
  Google sont vides sans clé personnelle ; service de localisation de Mozilla coupé.
- Compatibilité : identification des sites identique à Firefox 162 ; fenêtre « conditions d'utilisation » de Firefox
  non affichée (son texte renommé était faux) ; images de marque de Mozilla remplacées (logotypes, icône des fenêtres).
- NoxGuard : veille directe des versions de Firefox ; nouveau format de notification des listes (Firefox 162) reconnu.
- À propos, réglages : « moteur Firefox (Mozilla), interface Floorp ».
- Tests : `scripts/test/nb06/engine-security.py`, `engine-update-test.py`.

## 0.4.0 Alpha — 8 décembre 2026 (NB-05e, sécurité, mises à jour et interface)

Usage local uniquement : moteur Firefox 161.0, failles élevées connues (MFSA 2026-136 et 2026-139) jusqu'à Floorp
12.21.5 (Firefox 162), qui sera livré par NoxUpdate. Détail : `reports/NB-05e-securite-maj-ux.md`.

- NoxGuard : une icône bouclier dans la barre d'outils (vert : protections opérationnelles, orange : protection
  partielle, rouge : problème critique) et un panneau unique avec les explications et les actions. Plus de barres de
  notification à chaque démarrage ni de bandeau dans NoxHub : seule une alerte rouge nouvelle est signalée, une fois.
- NoxGuard : clé Safe Browsing personnelle réellement utilisée par Firefox (elle était ignorée faute de clé compilée) ;
  fausses alertes sur les listes Mozilla corrigées (démarrage, fournisseurs, motif d'échec) ; bouton « Mettre à jour
  les listes ».
- NoxUpdate : mises à jour intégrées de NoxBrowser, installé comme portable. Manifeste signé (ECDSA P-256), paquet
  vérifié (taille, SHA-256), installation en un clic, redémarrage sur le même profil, retour automatique à la version
  précédente si la nouvelle ne démarre pas. Dépôt local de ce PC (`updates\alpha`), publication HTTPS possible.
- Interface : couleurs NoxLab rétablies avec les jetons de Firefox 161 (barre d'onglets, barres d'outils, menus,
  infobulles, pages internes comme les Paramètres) : plus de gris violacés ; icônes héritées en couleur passées en
  monochrome ; vraies icônes des panneaux IA (ChatGPT, Claude, Gemini, Le Chat, Perplexity) intégrées au navigateur.
- Installateur : mode mise à jour (`/maj /attendre /relancer /verifier /portable /profil`), détection des processus de
  contenu du moteur, dossier courant hors de l'installation, échec toujours expliqué et ancienne version relancée.
- Tests : NoxUpdate de bout en bout 26/26 (portable, installé, manifeste altéré, retour arrière), NoxGuard 12/12.

## 0.3.0 Alpha — 8 décembre 2026 (NB-05d, installation autonome et profils natifs)

Usage local uniquement (MFSA 2026-136 et 2026-139 ouvertes en amont). Détail : `reports/NB-05d-installation-profils.md`.

- Profils gérés par Gecko, comme Firefox : profil NoxBrowser propre créé au premier lancement, puis rouvert à chaque
  lancement. Le lanceur ne fait plus que transmettre l'identité NoxBrowser au moteur : plus de vérifications ni de
  boîtes de dialogue de profil.
- Installation séparée de la migration : l'installateur ne crée aucun profil et ne migre rien. Une liste de profils qui
  ne désigne que des dossiers disparus est mise de côté (renommée, conservée) au lieu de bloquer le démarrage.
- Importation depuis le navigateur : carte « Importer vos données » dans NoxHub (assistant natif : Opera, Chrome, Edge,
  Firefox, fichiers de favoris et de mots de passe).
- Menu Démarrer : dossier « NoxBrowser - outils » (Gestionnaire de profils natif, Importer depuis Floorp).
- Supprimé : récupération depuis l'espace privé de l'application Claude (`NoxMigration.exe /recuperer-isole`),
  avertissement « environnement isolé » du lanceur et de l'installateur.
- Tests : installation neuve et 3 lancements 12/12, état des profils 3/3, identité 13/13, validation 10/10,
  fonctions 8/8, migration conforme.

## 0.2.0 Alpha — 8 décembre 2026 (NB-05c, identité NoxLab et indépendance)

Usage local uniquement : publication bloquée par MFSA 2026-136 et 2026-139 (high). Moteur inchangé : Floorp 12.21.4
(Firefox 161.0), binaires officiels signés. Détail et références restantes : `reports/NB-05c-identite.md`.

- Moteur renommé `core\noxbrowser.exe` (signature intacte) ; tuiles du menu Démarrer NoxBrowser.
- Textes Firefox en français et en anglais : « Firefox » désignant le navigateur devient « NoxBrowser » ; Mozilla nommé là
  où c'est Mozilla (certificats, politiques des modules) ; produits Mozilla réels et textes juridiques conservés.
  Paquet de langue signé laissé intact, corrections chargées par-dessus.
- Interface Floorp : Hub, barre latérale, paramètres, page À propos (versions du moteur, copyright Floorp rétabli),
  fenêtre À propos (canaux communautaires, politique de confidentialité et conditions de Floorp retirés ; projets
  d'origine cités).
- 71 illustrations et logos hérités (renard « Kit », logos Firefox, fond et icône de navigation privée de Floorp)
  remplacés par le logo NoxBrowser ; favicons du Hub et du nouvel onglet ; sélecteur d'icônes Firefox/Floorp verrouillé.
- Indépendance : politiques d'entreprise (`nox/runtime/policies.json`) pour la télémétrie, les études, les promotions,
  les contenus sponsorisés, la page de bienvenue et les marque-pages Mozilla par défaut ; encarts VPN, Relay et
  « épingler » coupés. Sécurité inchangée (Safe Browsing, signature des extensions, révocation).
- Windows : NoxBrowser enregistré comme navigateur (ProgIDs, capacités, `RegisteredApplications`, `App Paths`), sans
  jamais devenir le navigateur par défaut automatiquement ; supprimé proprement à la désinstallation.
- Lanceur : si le profil demandé est introuvable, propose de créer un nouveau profil (rien n'est supprimé : les fichiers
  de profil sont renommés `.introuvable-<date>`).
- Tests : `scripts/test/nb05c/identity-check.py` (13/13), `features-check.py` (8/8), validation complète 10/10.

## 0.1.1 Alpha, recompilée — 8 décembre 2026 (NB-05c, stabilisation)

- Incident : AppData virtualisé (MSIX) lorsque l'assistant travaille depuis l'application Claude. Voir `reports/NB-05c-incident-msix.md`.
- Lanceur :
  - diagnostic persistant `%APPDATA%\NoxLab\NoxBrowser-lancement.log` (contexte, profil demandé, profil utilisé, erreurs ; sans donnée personnelle) ;
  - refuse de lancer si le profil demandé est introuvable ;
  - ne crée plus de profil vide en silence quand des profils existent, ont existé ou se trouvent dans une copie isolée ;
  - avertit s'il est lancé depuis un environnement isolé.
- NoxMigration : refuse de s'exécuter en environnement isolé ; nouveau mode `/recuperer-isole` (aucune suppression, ancien dossier renommé).
- Installateur : contexte journalisé, avertissement en environnement isolé, `/removedata` ignoré en mode silencieux.
- Nouveau module `NoxLaunchLog.sys.mjs` : profil réellement ouvert par le navigateur, alerte si un nouveau profil est créé alors que d'autres existent.
- Publication bloquée : MFSA 2026-136 et 2026-139 (high), non corrigés dans Firefox 161.0 et en attente d'une mise à jour de Floorp.

## 0.1.1 Alpha — 8 décembre 2026 (NB-05b)

- Correctif après le premier lancement réel : le lanceur ne crée plus de profil vide quand profiles.ini est illisible ; plus d'about:welcome ni de guide Floorp ; listes Google signalées comme limite de niveau info ; icône de repli pour les panneaux latéraux (patch 0004).

Durcissement de sécurité et migration du profil quotidien. Moteur inchangé : Floorp 12.21.4 (Firefox 161.0, BuildID
`20261201172436`). Firefox 161.0.1 est publié mais pas encore repris par Floorp ; aucun bulletin critique ou élevé ouvert pour 161.0.

### Sécurité
- **Confidentialité stricte des formulaires active par défaut** (`privacy_level = 2`), réappliquée à chaque démarrage aux
  fichiers natifs de Firefox, y compris ceux d'un profil migré, avant la restauration des onglets.
- **Signature des extensions exigée et verrouillée** dans la version installée ; revérification des extensions installées à
  chaque démarrage (une extension non signée arrivée par migration est désactivée). Développement d'extensions non signées :
  environnement de développement, ou chargement temporaire `about:debugging`.
- **NoxGuard** : état réel des listes de protection (Safe Browsing Google, listes Mozilla) et veille quotidienne des mises à
  jour (Firefox, Floorp, bulletins Mozilla). Alertes dans une barre de notification, NoxHub et NoxControl ; alerte si aucune
  vérification réussie depuis 7 jours. Clé Safe Browsing personnelle facultative.
- Limite connue, affichée : Floorp est compilé sans clé Google Safe Browsing ; les listes Google ne se mettent pas à jour.
  Rapport prêt pour Floorp : `reports/NB-05b/floorp-issue-safebrowsing.md`.

### Migration
- L'assistant n'importe plus aucune préférence de sécurité ni d'identité NoxBrowser ; panneaux latéraux fusionnés (ceux de
  Floorp + panneaux IA de NoxBrowser) ; CSS personnel de Floorp conservé à part, jamais appliqué ; rapport des extensions.

### Outils
- `scripts/package/release.py` : veille, construction et empreintes en une commande.

## 0.1.0 Alpha — 8 décembre 2026

Première version autonome de NoxBrowser : elle s'installe et se lance sans outil de développement.

**Moteur** : Floorp 12.21.4 (`12.21.4@161.0`, BuildID `20261201172436`), Firefox 161.0. Binaires officiels signés par
SignPath Foundation, repris sans modification. Bulletins de sécurité couverts : jusqu'à MFSA 2026-131 (corrigé dans
Firefox 161). Firefox 161.0.1 (2 déc. 2026) ne contient pas de correctif de sécurité ; aucun bulletin critique ou élevé ouvert
au 8 déc. 2026 (`check_upstream.py`).

### Nouveau
- **Installateur Windows par utilisateur** (`NoxBrowser-0.1.0-alpha-win64-setup.exe`) : sans droits d'administrateur,
  raccourci Menu Démarrer (Bureau sur option `/desktop`), entrée dans « Applications installées », installation silencieuse `/S`.
  Ne modifie jamais le navigateur par défaut.
- **Version portable** (`…-portable.zip`) : profil dans `Data\profile`, aucune écriture dans le registre.
- **Identité NoxBrowser** : lanceur `NoxBrowser.exe` à l'icône NoxBrowser, profil `%APPDATA%\NoxLab\NoxBrowser` indépendant de
  Floorp, groupe de barre des tâches distinct (`NoxLab.NoxBrowser`), fenêtre « À propos » avec versions NoxBrowser, Floorp et Firefox.
- **Mises à jour** : réinstallation par-dessus (profil conservé), version précédente gardée dans `core.previous`, retour
  arrière `setup.exe /rollback`. Le service de mise à jour de Floorp est retiré : NoxBrowser ne peut pas être remplacé par Floorp.
- **Désinstallation** : demande s'il faut garder les données (oui par défaut ; sinon Corbeille). Opération en deux temps,
  sans rien laisser à moitié si un fichier est encore utilisé.
- **Assistant de migration Floorp → NoxBrowser** (`NoxMigration.exe`) : local, sauvegarde préalable, profil source jamais
  modifié, mots de passe copiés chiffrés sans jamais être lus, restauration en une commande.
- **Confidentialité stricte des formulaires** (page NoxSession) : plus aucun champ de formulaire conservé par Firefox ni par
  NoxSession, nettoyage vérifié des données existantes.
- Paquet de langue français (signé Mozilla) intégré.
- Outils : `scripts/package/build_alpha.py` (construction reproductible), `scripts/package/check_upstream.py` (veille de
  sécurité), procédure [UPDATING.md](UPDATING.md), tests `scripts/test/nb05/`.

### Corrigé
- Identifiant de barre des tâches écrit sous la clé lue réellement par Firefox (`Software\Mozilla\NoxBrowser\TaskBarIDs`).
- NoxSession : le mode strict oublie aussi les onglets fermés contenant des formulaires (sinon réécrits au prochain enregistrement).

### Limites connues
Voir `reports/NB-05-validation.md`, §Limites. En bref :
- `NoxBrowser.exe`, l'installateur et l'assistant **ne sont pas signés** : SmartScreen affichera « éditeur inconnu » pour un
  fichier téléchargé (avertissement de réputation, pas une détection). Le moteur reste signé par SignPath. Empreintes : `SHA256SUMS.txt`.
- Le processus du moteur s'appelle toujours `floorp.exe` ; le lancer directement (sans `NoxBrowser.exe`) démarre Floorp.
- Héritage Floorp : clé d'API Google Safe Browsing refusée par Google (listes Google non mises à jour ; les listes Mozilla et
  les pages de test sont bien bloquées) ; signature des extensions non exigée (`xpinstall.signatures.required = false`).
- Interface en français et en anglais seulement.
