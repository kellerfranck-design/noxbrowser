# NoxBrowser

**La passion du jeu. La liberté du Web.** Un navigateur gaming moderne, personnalisable, nostalgique et léger,
pour Windows 10 et 11 (64 bits).

- Télécharger : https://nox-lab.netlify.app/noxbrowser/
- Versions et notes de mise à jour : https://github.com/kellerfranck-design/noxbrowser/releases
- Version actuelle : 0.8.6 Alpha, moteur Firefox 162.0.1 (binaires officiels de
  Mozilla) et interface Floorp 12.21.5.

NoxBrowser est un projet indépendant de NoxLab. Il n'est affilié ni à Mozilla ni à Floorp. « Firefox » est une marque
de la Mozilla Foundation ; « Floorp » est une marque de son développeur. Voir [NOTICE.md](NOTICE.md).

## Contenu de ce dépôt

| Chemin | Rôle |
|---|---|
| `nox/` | toutes les modifications NoxBrowser (interface, NoxHub, NoxUpdate, NoxGuard, installateur, patchs Floorp) |
| `scripts/` | récupération de Floorp, application de `nox/`, construction et publication |
| `upstream.lock.json` | version et commit exacts de Floorp utilisés |
| `canal/alpha/` | canal des mises à jour lu par NoxBrowser : fichiers **signés** (manifeste, contenu NoxHub, illustrations) |
| `site/` | page de téléchargement (Netlify) |

Les installateurs sont joints aux versions (Releases). NoxBrowser vérifie la signature du manifeste (ECDSA P-256,
clé publique dans `nox/update/`) puis la taille et l'empreinte SHA-256 de l'installateur avant de l'installer.

## Construire

1. `scripts/fetch-upstream.ps1` : clone de Floorp à la version de `upstream.lock.json`.
2. `scripts/apply-nox.ps1` : application de `nox/`.
3. `python -I -X utf8 scripts/package/release.py` : interface, moteur Firefox officiel vérifié, installateur.

## Licence

Mozilla Public License 2.0 (voir [LICENSE](LICENSE)). Polices Archivo : SIL Open Font License 1.1.
