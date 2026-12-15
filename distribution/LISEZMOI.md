# Distribution publique de NoxBrowser

## Principe

| Élément | Où | Rôle |
|---|---|---|
| Page de téléchargement | Netlify, `https://noxbrowser.netlify.app` (dossier `site/` du dépôt public) | présentation, bouton « Télécharger » |
| Installateur (180 Mo) | GitHub, versions (Releases) de `kellerfranck-design/noxbrowser` | téléchargé par le bouton et par NoxUpdate |
| Canal des mises à jour | GitHub, dossier `canal/alpha/` du dépôt public | `noxupdate.json`, `noxhub.json`, illustrations, **tous signés** |
| Code source (MPL-2.0) | GitHub, même dépôt | obligation de la licence |

Depuis la 0.8.2, NoxBrowser lit ses mises à jour et le contenu de NoxHub à l'adresse
`https://raw.githubusercontent.com/kellerfranck-design/noxbrowser/main/canal/alpha/noxupdate.json`.
Les signatures (clé protégée de Windows) sont vérifiées comme avant : un hébergeur compromis ne peut pas pousser une
fausse version ni un faux contenu.

Le dépôt public est **séparé** du dépôt de travail : il est reconstruit dans `_dist/depot-public` sans l'historique
privé, sans rapports, mesures, profils, clés ni fichiers de travail. Auteur des commits : « NoxLab » avec l'adresse
anonyme GitHub. Un contrôle bloque toute donnée personnelle ou secrète.

## Ce qui n'est jamais publié

- votre profil, vos mots de passe, favoris, historique, cookies (ils sont dans `%APPDATA%\NoxLab\NoxBrowser`, jamais
  dans le programme ni dans le dépôt) ;
- la clé privée de signature ;
- `maintenance.json` (veille de ce PC, vite périmée en ligne ; NoxBrowser l'ignore quand il est absent) ;
- `reports/`, `measurements/`, `_work/`, `STATE.md`, `UPDATING.md`, scripts de test et de maintenance.

## Préparer (local, rien en ligne)

```
python -I -X utf8 scripts/distribution/preparer-distribution.py
```

Refuse si le moteur n'est pas la dernière version de Firefox, ou si `nox/release.json` ne pointe pas vers le canal public.
Essai complet hors ligne : `--test-base http://127.0.0.1:8765`, puis `scripts/test/nb12/distribution-test.py avant|apres`.

## Première mise en ligne (avec l'accord de l'utilisateur)

1. `python -I -X utf8 scripts/distribution/preparer-distribution.py --publier` : crée le dépôt public, l'envoie et
   publie la version `v0.8.2` avec son installateur (compte GitHub déjà connecté sur ce PC).
2. **Netlify, à faire par l'utilisateur** (connexion à son compte) : *Add new site → Import an existing project →
   GitHub → kellerfranck-design/noxbrowser*. Laisser la commande de construction vide, dossier de publication `site`
   (lu dans `netlify.toml`). Nom du site : `noxbrowser` (*Site configuration → Change site name*). Si ce nom est pris,
   choisir un autre nom et le reporter dans `distribution/config.json` (`site`) : seule la page en dépend, pas les
   mises à jour.
3. Vérifier la page, le bouton et la mise à jour d'une 0.8.1 vers la 0.8.2 sur un PC de test.

## Ensuite

- Contenu NoxHub du jour : `publier-editorial.py`, puis `preparer-distribution.py --contenu --publier`.
- Nouvelle version : construire, `preparer-distribution.py`, puis `--publier`.
- La maintenance automatique (NB-09) publie toujours dans `updates/alpha` (ce PC) : une version de sécurité doit
  ensuite être mise en ligne avec `--publier`.
