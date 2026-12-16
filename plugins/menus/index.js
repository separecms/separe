// Menus: a built-in Separe plugin (src/plugins/builtin.ts), off in every project until a project turns it on.
// Plain-object definition: no `separe` import, so it loads from any folder. Identity, options and the listing data
// live in manifest.json; this file adds the code.
//
//   schema types   menu (a site-scoped document: title, locations, items) and menuItem (label, link, children)
//   validators     menus.locations, menus.depth, menus.item
//   options        locations (per site), maxDepth; checkOptions keeps location names valid and unique
//   routes         /plugins/menus/:pid/{location/:name, locations, usage/:id}
//   MCP tools      menus_location (a location's menu with resolved URLs), menus_overview
//   Studio         the tree editor of a menu's items, the locations picker, the "In menu" badge and the Menus page
//   Next.js        ./next.js (separe/next/menus: createMenus(client).location('header', { site, lang }))
//
// Docs: README.md and docs/guides/menus.md. Shared pure code lives in studio/lib so the Studio loads it too.
import { readFileSync } from 'node:fs'
import { schemaTypes } from './server/schema.js'
import { validators } from './server/validators.js'
import { routes } from './server/routes.js'
import { mcpTools } from './server/tools.js'
import { LOCATION_NAME } from './studio/lib/menus.js'

export const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

/** Location names are valid and unique in each list (the project's and each site's). */
function checkOptions({ options }) {
  const issues = []
  const check = (list, path) => {
    const seen = new Set()
    ;(Array.isArray(list) ? list : []).forEach((l, i) => {
      const name = l?.name
      if (typeof name !== 'string' || !LOCATION_NAME.test(name)) issues.push({ path: `${path}[${i}].name`, message: `"${name ?? ''}" is not a location name`, hint: 'Lowercase letters, digits and dashes, starting with a letter: header, footer-legal' })
      else if (seen.has(name)) issues.push({ path: `${path}[${i}].name`, message: `"${name}" is listed twice`, hint: 'Give each location its own name' })
      seen.add(name)
    })
  }
  check(options?.locations, 'locations')
  ;(Array.isArray(options?.sites) ? options.sites : []).forEach((s, i) => check(s?.locations, `sites[${i}].locations`))
  return issues
}

export default {
  apiVersion: manifest.compatibility.pluginApi,
  name: manifest.name,
  version: manifest.version,
  title: manifest.title,
  description: manifest.description,
  options: manifest.options,
  checkOptions,
  schemaTypes,
  validators,
  routes,
  mcpTools,
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
  /** Agent skills (plugin API 2): served at /v1/skills and as MCP resources where the plugin is on. */
  skills: new URL('./skills/', import.meta.url),
}
