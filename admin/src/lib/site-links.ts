// TES-753: the public pages of separe.dev for each module and each first-party plugin. The website builds them from
// docs/releases/modules.json and plugins.json. One place for the address and the slug rule, so the Studio never spells
// it inline.

export const SITE_URL = 'https://separe.dev'

/**
 * The separe.dev page of a module (`/modules/<slug>/`) or of a first-party plugin (`/plugins/<name>/`). A module's slug
 * is its id with `_` as `-` (`type_locks` → `type-locks`); a plugin's is its name as it is.
 */
export function siteCatalogUrl(kind: 'module' | 'plugin', name: string): string {
  const slug = kind === 'module' ? name.replaceAll('_', '-') : name
  return `${SITE_URL}/${kind}s/${encodeURIComponent(slug)}/`
}
