# Philosophie de NoxBrowser

> **NOXBROWSER — La passion du jeu. La liberté du Web.**
> Ne jamais sacrifier la simplicité pour ajouter une fonctionnalité.

Ce document s'impose à toute personne et à toute IA qui travaille sur NoxBrowser, sur NoxHub ou sur leur contenu.
Il est lu avant toute évolution. En cas de doute, la règle la plus sobre l'emporte.

## 1. Ce qu'est NoxBrowser

Un navigateur pour les joueurs : **moderne, personnalisable, nostalgique, léger et évolutif**.

- Faire mieux avec moins. Éviter les erreurs des « navigateurs gaming » chargés : effets permanents, sons, publicités,
  boutiques intégrées, processus en arrière-plan.
- Réutiliser l'existant (composants, barres latérales, système éditorial, NoxUpdate) avant de créer quoi que ce soit.
- Une fonction qui ralentit, encombre ou complique n'entre pas, même si elle est séduisante.

## 2. NoxHub : le gaming d'abord

Ordre de la page (personnalisable par l'utilisateur, ordre par défaut) :

1. Recherche et **accès rapides** : vrais logos, ajout, retrait et ordre libres.
2. **À la une** : un article gaming, avec une illustration qui change avec le contenu. Aucun univers imposé en permanence.
3. **Jouer moins cher · Nostalgie · Gaming alternatif**.
4. **Les chroniques du joueur — par Noxius**.
5. Colonne de droite : **Bons plans du moment**, **Hier et aujourd'hui**, carte NoxLabel discrète.
6. Plus bas : le **laboratoire NoxLab**, les sites (**Nos univers sur le Web**), **l'univers Noxius**, « Bientôt ».

Chaque rubrique montre peu d'éléments ; le reste est dans une fenêtre « Tout voir », construite seulement à l'ouverture.

## 3. Ligne éditoriale

- **Sujets** : jeux gratuits et promotions, boutiques moins chères, bundles, rétro, émulation et préservation,
  recompilation et portages PC, remakes, remasters et mods, MMORPG et serveurs communautaires (dont WoW Forever),
  jeux indépendants, innovations graphiques.
- **Hier et aujourd'hui** : un jeu d'autrefois et la meilleure façon d'y jouer aujourd'hui.
- **Sources fiables et autorisées** uniquement : éditeurs, boutiques officielles, dépôts officiels des projets.
  Prix, dates, liens et disponibilités sont vérifiés avant publication.
- **Émulation et portages** : seulement des projets légaux. Toujours rappeler qu'il faut posséder le jeu original.
  Aucun lien vers des copies de jeux.
- **Rien d'inventé** : ni actualité, ni pourcentage d'avancement, ni date de sortie, ni prix.
- **Partenariats futurs** : jamais de publicité intrusive, jamais de lien d'affiliation non déclaré.

## 4. Les chroniques du joueur

- Ce sont les textes de **Noxius** (publiés par exemple sur Facebook).
- Une IA peut les mettre en forme et les publier, **uniquement à partir d'un texte, d'un article ou d'une illustration
  fournis par l'auteur**.
- **Ne jamais inventer un article ou un avis au nom de l'auteur.** Ne jamais résumer à sa place un texte qu'il n'a pas donné.
- Champs : titre, illustration, résumé, article complet s'il est fourni, lien vers la publication d'origine.

## 5. Personnalisation

- Tout est local, dans le profil. Aucun compte, aucun envoi.
- Une seule fenêtre « Personnaliser » : mode riche ou minimaliste, fond (éditorial, image personnelle, aucun),
  couleur d'accentuation, rubriques (affichage et ordre), musique dans la barre latérale, sources gaming.
- Le mode minimaliste reste disponible : recherche et raccourcis, aucune requête réseau.

## 6. Sobriété technique

- Aucun processus permanent, aucun service Windows, aucune IA nécessaire au fonctionnement du navigateur.
- Chargement à la demande, cache local, images légères et différées, aucune requête inutile.
- Aucune lecture automatique, aucune animation lourde ou continue, aucune minuterie de rafraîchissement.
- **Musique** : panneaux Web de la barre latérale (YouTube Music, Spotify, Deezer, Amazon Music), chargés seulement à
  leur ouverture. La lecture continue quand le panneau est masqué ; « Décharger » libère la mémoire. Aucun lecteur maison.
- Mesurer avant et après chaque évolution de NoxHub (`measurements/`).

## 7. Ce qui ne doit jamais régresser

- Maintenance du moteur, NoxGuard et NoxUpdate (signature, clé protégée), compatibilité des extensions et leurs mises à
  jour natives, permissions des extensions.
- NoxSession, NoxControl, DRM (Widevine), cloud gaming (Luna, GeForce NOW, Xbox Cloud), les deux barres latérales,
  l'onglet NoxHub permanent.
- Le profil et les données personnelles de l'utilisateur.

## 8. Méthode pour chaque évolution

1. Point de contrôle Git (étiquette `checkpoint-avant-nbXX`) ; vérifier la numérotation des chantiers.
2. Mesure de référence.
3. Développement sur des copies `_work` et des profils de test uniquement.
4. Tests de non-régression complets **avant** toute publication NoxUpdate.
5. Mesure après, rapport `reports/NB-XX-….md`, CHANGELOG, STATE.

La tâche quotidienne de 9 h (`noxhub-quotidien`) applique cette philosophie : elle ne publie rien s'il n'y a rien de
nouveau et de vérifié.
