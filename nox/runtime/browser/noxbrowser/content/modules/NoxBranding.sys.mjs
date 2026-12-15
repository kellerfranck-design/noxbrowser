// SPDX-License-Identifier: MPL-2.0
/**
 * Marque NoxBrowser dans les langues fournies par un paquet de langue.
 *
 * Le registre Fluent ne combine que des sources d'une même « méta-source » : on ajoute donc,
 * dans la méta-source de chaque paquet de langue, une source ne contenant que les fichiers de marque
 * (branding/brand.ftl, toolkit/branding/brandings.ftl).
 * Enregistrée après celle du paquet, elle est prioritaire pour ce seul fichier.
 * (L'anglais utilise le brand.ftl du runtime, déjà remplacé par scripts/apply-nox.ps1.)
 */
const BASE = "chrome://noxbrowser/content/l10n/";
const LOCALES = ["fr", "en-US"];

export function registerForLangpack(langpackId, languages) {
  const locales = (languages || []).filter((l) => LOCALES.includes(l));
  if (!langpackId || !locales.length) return;
  const reg = L10nRegistry.getInstance();
  const name = `noxbrowser-branding-${langpackId}`;
  if (reg.hasSource(name)) reg.removeSources([name]);
  // NB-05c : copies corrigées des autres textes du paquet de langue (liste générée à la fabrication ; absente en mode dev)
  let extra = {};
  try {
    extra = ChromeUtils.importESModule("chrome://noxbrowser/content/modules/NoxL10nOverrides.sys.mjs").OVERRIDES;
  } catch {}
  reg.registerSources([
    new L10nFileSource(name, langpackId, locales, `${BASE}{locale}/`, {},
      locales.flatMap((l) => [
        `${BASE}${l}/branding/brand.ftl`,
        `${BASE}${l}/toolkit/branding/brandings.ftl`,
        ...(extra[l] || []).map((rid) => `${BASE}${l}/${rid}`),
      ])),
  ]);
}
