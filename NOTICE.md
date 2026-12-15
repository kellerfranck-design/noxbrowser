# Licences et marques

## Licence de NoxBrowser

NoxBrowser est distribué sous **Mozilla Public License 2.0 (MPL-2.0)**. Le texte complet est dans [`upstream/floorp/LICENSE`](https://github.com/Floorp-Projects/Floorp/blob/v12.21.4/LICENSE) et sur https://www.mozilla.org/MPL/2.0/.

Obligations MPL-2.0 retenues pour ce projet :
- Tout fichier MPL modifié reste sous MPL-2.0 et conserve son en-tête de licence.
- Si un binaire NoxBrowser est distribué à des tiers, le code source correspondant des fichiers MPL doit être rendu disponible.
- Les nouveaux fichiers NoxBrowser portent l'en-tête `SPDX-License-Identifier: MPL-2.0`.
- Les fichiers Floorp modifiés par un patch (`nox/patches/`) restent sous MPL-2.0 ; le patch lui-même est le code source de la modification.

## Composants amont (repris de la notice Floorp v12.21.4)

| Composant | Licence | Source |
|---|---|---|
| Mozilla Firefox / Gecko | MPL-2.0 | https://www.mozilla.org/firefox/ |
| Floorp | MPL-2.0 | https://github.com/Floorp-Projects/Floorp |
| Floorp-Runtime / Noraneko | MPL-2.0 | https://github.com/Floorp-Projects/Floorp-Runtime |
| Firefox UI Fix (Lepton) | MPL-2.0 | https://github.com/black7375/Firefox-UI-Fix |
| userChromeCSS Loader | MIT | auteur : Griever |
| Paxmod | MIT | https://github.com/numirias/paxmod |
| Fushra Pulse | MPL-2.0 | https://github.com/pulse-browser/browser |

## Ressources propres à NoxBrowser

| Ressource | Licence | Emplacement |
|---|---|---|
| Icône et logo NoxBrowser (« N » rouge incliné, palette Noxius) | MPL-2.0, création NoxLab | `nox/brand/` (générés par `generate-icons.py`, `generate-wordmark.py`) |
| Polices Archivo et Archivo Black (Omnibus-Type) | SIL Open Font License 1.1 | `nox/runtime/browser/noxbrowser/content/fonts/` (texte de licence : `OFL-Archivo.txt`), Archivo Black aussi embarquée dans les logos SVG |

Les dépendances npm/JSR (SolidJS, React, Vite, Tailwind…) sont listées dans `upstream/floorp/package.json` et `deno.lock`, chacune avec sa propre licence. Un inventaire complet est prévu en NB-01.

## Marques — à respecter avant toute distribution

- **« Floorp »** est une marque déposée de son développeur, et son logo est protégé par le droit d'auteur (README Floorp, section *License*).
- **« Firefox »** et ses logos sont des marques de la Mozilla Foundation.

Conséquence : un binaire NoxBrowser destiné à d'autres personnes doit porter son **propre nom et ses propres icônes**, et ne doit pas se présenter comme Floorp ou Firefox. Depuis NB-01, l'interface visible porte le nom et l'icône NoxBrowser (voir `reports/NB-01-validation.md`). Depuis NB-05c (0.2.0), l'exécutable du moteur s'appelle `noxbrowser.exe`, les illustrations et logos Firefox/Floorp sont remplacés et l'installateur enregistre NoxBrowser sous son propre nom. Restent, faute de recompilation (voir `reports/NB-05c-identite.md`, §3.3 et §4) : les informations de version et l'icône intégrées aux binaires signés (« Floorp », « Mozilla Corporation »). Les mentions « Floorp VPN » désignent un service opéré par d'autres et sont gardées telles quelles. Les mentions légales de Floorp et Mozilla sont conservées volontairement (page À propos : « Moteur Floorp © 2024 Floorp Projects »).
