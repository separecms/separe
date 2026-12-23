// TES-892: the parts of a plugin. A plugin that does several jobs (SEO: search, AI visibility, share images) may split
// what it adds into parts, each with its own switch, so a project turns on one job without the others.
//
//   manifest.json   "parts": [{ "name": "images", "title": "Share images", "description": "…", "defaultEnabled": false }]
//                   and "part": "images" on the settings pages of the part (a list: a page several parts share)
//   definition      parts: { images: { routes, mcpTools, schemaTypes, validators, dashboardWidgets } }
//
// The switch of a part is `<plugin>.<part>` in the same maps as the plugin's own switch (src/plugins/enablement.ts): the
// instance, the organization and the project. A part is on only where its plugin is on. While it is off, its routes answer
// 404 plugin_disabled and its tools, types, validators, widgets and settings pages are not there. What the plugin shares
// between parts (hooks, sitemap, typeOptions) belongs to the plugin, which reads `ctx.parts`.
//
// The runtime works with one definition: joinParts() adds what the parts bring to the plugin's own lists and remembers
// which part owns what.
import { isObj, type Obj } from '../lib/json.ts'

/** A part as the manifest lists it. */
export interface PartListing { name: string; title: string; description?: string; defaultEnabled?: boolean; guide?: string }

export interface PluginPart {
  name: string
  title: string
  description: string
  /** The docs page of the part (`guides/share-images`); without one the plugin's own guide. */
  guide?: string
  /** The project default: the config entry's `parts`, else the manifest's `defaultEnabled`, else on. */
  enabledByDefault: boolean
  routes?: (router: unknown, api: unknown) => void
  mcpTools?: (tc: unknown) => unknown[]
}

/** Which part owns a schema type, a validator, a dashboard widget (names without a part belong to the plugin). */
export interface PartOwners { types: Map<string, string>; validators: Map<string, string>; widgets: Map<string, string> }

export const PART_NAME = /^[a-z][a-z0-9-]{0,31}$/
const PART_KEYS = new Set(['routes', 'mcpTools', 'schemaTypes', 'validators', 'dashboardWidgets'])
const LISTING_KEYS = new Set(['name', 'title', 'description', 'defaultEnabled', 'guide'])

/** `seo.images` → ['seo', 'images']; a plugin's own name → ['seo', null]. */
export function splitSwitchName(name: string): [string, string | null] {
  const i = name.indexOf('.')
  return i < 0 ? [name, null] : [name.slice(0, i), name.slice(i + 1)]
}

/** Is something of one part, or of any of several, on? Without a part it belongs to the plugin: yes. */
export const anyPartOn = (part: string | string[] | undefined, on: (name: string) => boolean): boolean => !part?.length || [part].flat().some(on)

/** The switch names of a plugin: its own, then `<plugin>.<part>` for each part. */
export const switchNames = (lp: { name: string; parts: readonly { name: string }[] }): string[] => [lp.name, ...lp.parts.map((p) => `${lp.name}.${p.name}`)]

/** Problems of a manifest's `parts` (empty: fine). */
export function checkPartListing(v: unknown): string[] {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.some((p) => !isObj(p) || typeof p.name !== 'string' || !PART_NAME.test(p.name) || typeof p.title !== 'string' || !p.title.trim()
    || (p.description !== undefined && typeof p.description !== 'string') || (p.guide !== undefined && typeof p.guide !== 'string') || (p.defaultEnabled !== undefined && typeof p.defaultEnabled !== 'boolean') || Object.keys(p).some((k) => !LISTING_KEYS.has(k)))) {
    return ['parts must be a list of { "name", "title", "description"?, "defaultEnabled"?, "guide"? } (name: lowercase, digits, "-")']
  }
  const names = v.map((p) => (p as PartListing).name)
  return new Set(names).size === names.length ? [] : ['parts lists the same name twice']
}

/**
 * The plugin's definition with everything its parts add, the parts, and who owns what. `defaults` is the config entry's
 * `parts` ({ "images": true }). `error`: the definition and the manifest disagree.
 */
export function joinParts<D extends object>(def: D, listing: readonly PartListing[] | undefined, defaults: Obj = {}): { def: D; parts: PluginPart[]; owners: PartOwners } | { error: string } {
  const owners: PartOwners = { types: new Map(), validators: new Map(), widgets: new Map() }
  const own = (def as { parts?: unknown }).parts
  const listed = listing ?? []
  if (own === undefined && !listed.length) return Object.keys(defaults).length ? { error: 'the config entry sets parts, but the plugin has none' } : { def, parts: [], owners }
  if (!isObj(own)) return { error: 'the manifest lists parts, but the definition has none' }
  const names = listed.map((p) => p.name)
  const missing = [...Object.keys(own).filter((n) => !names.includes(n)), ...names.filter((n) => !isObj(own[n]))]
  if (missing.length) return { error: `parts of the definition and the manifest differ: ${[...new Set(missing)].join(', ')}` }
  const strange = Object.keys(defaults).filter((n) => !names.includes(n) || typeof defaults[n] !== 'boolean')
  if (strange.length) return { error: `the config entry's parts must be { "<part>": true | false } (${names.join(', ')}); check ${strange.join(', ')}` }

  const src = def as Obj
  const schemaTypes = [...(src.schemaTypes as { name: string }[] | undefined ?? [])]
  const validators: Obj = { ...(src.validators as Obj | undefined ?? {}) }
  const dashboardWidgets = [...(src.dashboardWidgets as { name: string }[] | undefined ?? [])]
  const parts: PluginPart[] = []
  for (const l of listed) {
    const p = own[l.name] as Obj
    const unknown = Object.keys(p).filter((k) => !PART_KEYS.has(k))
    if (unknown.length) return { error: `parts.${l.name}: unknown key ${unknown.join(', ')} (use ${[...PART_KEYS].join(', ')})` }
    for (const k of ['routes', 'mcpTools']) if (p[k] !== undefined && typeof p[k] !== 'function') return { error: `parts.${l.name}.${k} must be a function` }
    for (const t of (p.schemaTypes ?? []) as { name: string }[]) { schemaTypes.push(t); owners.types.set(t.name, l.name) }
    for (const [k, fn] of Object.entries((p.validators ?? {}) as Obj)) {
      if (k in validators) return { error: `parts.${l.name}: validator "${k}" exists twice` }
      validators[k] = fn; owners.validators.set(k, l.name)
    }
    for (const w of (p.dashboardWidgets ?? []) as { name: string }[]) { dashboardWidgets.push(w); owners.widgets.set(w.name, l.name) }
    parts.push({
      name: l.name, title: l.title, description: l.description ?? '', ...(l.guide ? { guide: l.guide } : {}),
      enabledByDefault: typeof defaults[l.name] === 'boolean' ? defaults[l.name] as boolean : l.defaultEnabled !== false,
      ...(p.routes ? { routes: p.routes as PluginPart['routes'] } : {}), ...(p.mcpTools ? { mcpTools: p.mcpTools as PluginPart['mcpTools'] } : {}),
    })
  }
  return {
    def: {
      ...def, ...(schemaTypes.length ? { schemaTypes } : {}), ...(Object.keys(validators).length ? { validators } : {}), ...(dashboardWidgets.length ? { dashboardWidgets } : {}),
      // The runtime runs a part's own functions; these say the plugin has routes and tools.
      ...(src.routes || parts.some((p) => p.routes) ? { routes: src.routes ?? (() => {}) } : {}),
      ...(src.mcpTools || parts.some((p) => p.mcpTools) ? { mcpTools: src.mcpTools ?? (() => []) } : {}),
    },
    parts, owners,
  }
}
