// TES-892: the plugins `geo` (AI visibility) and `og` (Share images) are parts of `seo` (0.214). Migration 117 moved what
// a server had stored; this file reads what reaches a server from outside its database, and nothing else knows the old
// names:
//   - website addresses people and crawlers hold: share cards in published HTML, llms.txt, Markdown pages, and the routes
//     a website calls until it is deployed with the new client;
//   - config entries `builtin:geo` and `builtin:og` in separe.config.*;
//   - plugin settings in a snapshot or an export of an older server.
import type { PluginEntry } from '../../sdk/schema.js'
import { isObj, type Obj } from '../lib/json.ts'
import { builtinName } from './builtin.ts'

/** Which part each plugin became, and the options that got another name because the parts share one list. */
const FORMER: Record<string, { part: string; options: Record<string, string>; defaultOn: boolean }> = {
  geo: { part: 'ai', options: { siteName: 'llmsSiteName', training: 'aiTraining', search: 'aiSearch' }, defaultOn: true },
  og: { part: 'images', options: { siteName: 'cardSiteName', appliesTo: 'cardTypes' }, defaultOn: false },
}

const ADDRESSES: [RegExp, string][] = [
  [/^\/plugins\/geo\/([^/]+)\/(llms\.txt|llms-full\.txt|md|jsonld|hits)$/, '/plugins/seo/$1/$2'],
  [/^\/plugins\/geo\/([^/]+)\/robots$/, '/plugins/seo/$1/robots?only=ai'],
  [/^\/plugins\/og\/([^/]+)\/(card\/[^/]+\/[^/]+)$/, '/plugins/seo/$1/$2'],
  [/^\/plugins\/og\/([^/]+)\/info$/, '/plugins/seo/$1/cards/info'],
]

/** The address that answers a kept website address now (with its query), or null. */
export function keptAddress(url: string): string | null {
  const u = new URL(url)
  for (const [from, to] of ADDRESSES) {
    if (!from.test(u.pathname)) continue
    const next = new URL(u.pathname.replace(from, to), u)
    for (const [k, v] of u.searchParams) if (!next.searchParams.has(k)) next.searchParams.append(k, v)
    return next.href
  }
  return null
}

const rename = (o: Obj, names: Record<string, string>): Obj => Object.fromEntries(Object.entries(o).map(([k, v]) => [names[k] ?? k, v]))

/** Options of a former plugin with the names they have in seo: also per site, and in the llms.txt language variants. */
function optionsOf(name: string, options: Obj): Obj {
  const { options: names } = FORMER[name]
  const out = rename(options, names)
  if (Array.isArray(out.sites)) out.sites = out.sites.map((s) => (isObj(s) ? rename(s, names) : s))
  if (name === 'geo' && Array.isArray(out.variants)) out.variants = out.variants.map((v) => (isObj(v) ? rename(v, { siteName: 'llmsSiteName' }) : v))
  return out
}

/** Two option objects of the merged plugin: keys side by side, `sites` merged per site. */
function mergeOptions(a: Obj, b: Obj): Obj {
  const out: Obj = { ...a, ...b }
  if (Array.isArray(a.sites) && Array.isArray(b.sites)) {
    const sites = (a.sites as Obj[]).map((s) => ({ ...s }))
    for (const s of b.sites as Obj[]) { const own = sites.find((x) => x.site === s.site); if (own) Object.assign(own, s); else sites.push({ ...s }) }
    out.sites = sites
  }
  return out
}

/**
 * Config entries for `builtin:geo` and `builtin:og` as one `builtin:seo` entry with parts, and a warning per entry. The
 * defaults for projects stay what they were: `enabled: false` on an entry turns its part off, not the plugin.
 */
export function foldFormerEntries(entries: PluginEntry[]): { entries: PluginEntry[]; warnings: string[] } {
  const former = entries.filter((e) => builtinName(e)! in FORMER)
  if (!former.length) return { entries, warnings: [] }
  const seo = entries.find((e) => builtinName(e) === 'seo')
  const given = (isObj(seo) ? seo : { use: 'builtin:seo' }) as Obj
  const parts: Obj = isObj(given.parts) ? { ...given.parts } : {}
  let options: Obj = isObj(given.options) ? given.options : {}
  if (given.enabled === false && parts.search === undefined) parts.search = false
  for (const e of former) {
    const name = builtinName(e)!
    const o = (isObj(e) ? e : {}) as Obj
    if (isObj(o.options)) options = mergeOptions(options, optionsOf(name, o.options))
    if (typeof o.enabled === 'boolean' && parts[FORMER[name].part] === undefined) parts[FORMER[name].part] = o.enabled
  }
  const { enabled: _enabled, ...rest } = given
  const merged = { ...rest, use: 'builtin:seo', options, parts } as unknown as PluginEntry
  const at = seo ?? former[0]
  return {
    entries: entries.flatMap((e) => (e === at ? [merged] : former.includes(e) ? [] : [e])),
    warnings: former.map((e) => { const n = builtinName(e)!; return `config entry builtin:${n} is read as the ${FORMER[n].part} part of builtin:seo; write { use: 'builtin:seo', options, parts: { ${FORMER[n].part}: true } } instead` }),
  }
}

/**
 * A project's `settings.plugins` from an older server with geo and og moved into seo: what migration 117 did to the
 * projects that were here.
 */
export function foldFormerSettings(plugins: Obj): Obj {
  const names = Object.keys(FORMER).filter((n) => isObj(plugins[n]))
  if (!names.length) return plugins
  const out: Obj = { ...plugins }
  const seo = (isObj(out.seo) ? out.seo : {}) as Obj
  const on: Record<string, boolean> = { search: seo.enabled !== false }
  const parts: Obj = seo.enabled === false ? { search: false } : {}
  let options: Obj = isObj(seo.options) ? seo.options : {}
  for (const [n, f] of Object.entries(FORMER)) {
    const s = (names.includes(n) ? out[n] : {}) as Obj
    on[f.part] = typeof s.enabled === 'boolean' ? s.enabled : f.defaultOn
    if (typeof s.enabled === 'boolean') parts[f.part] = s.enabled
    if (isObj(s.options)) options = mergeOptions(options, optionsOf(n, s.options))
    if (names.includes(n)) delete out[n]
  }
  const { enabled: _enabled, parts: _parts, options: _options, ...rest } = seo
  const off = !Object.values(on).some(Boolean)
  // Nothing on: the plugin is off, and Search comes back with it when somebody turns it on.
  if (off) delete parts.search
  out.seo = {
    ...rest, ...(off ? { enabled: false } : seo.enabled === true ? { enabled: true } : {}),
    ...(Object.keys(parts).length ? { parts } : {}), ...(Object.keys(options).length ? { options } : {}),
  }
  return out
}
