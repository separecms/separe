// Plugin options: the options schema is a list of Separe fields, validated with the regular schema engine.
// TES-327: `image` options (an asset reference, resolved to its URL in ctx.options) and per-site options: a top-level
// field with `perSite: true` takes a value per site of the project, stored in the generated `sites` option.
import type { FieldDef } from '../schema/types.ts'
import { SchemaIndex } from '../schema/builtins.ts'
import { checkSchema } from '../schema/meta.ts'
import { validateDocument } from '../schema/validate.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { isPrivateLibraryFile } from '../content/visibility.ts' // TES-982

const OPTIONS_TYPE = 'pluginOptions'
const DISALLOWED = new Set(['reference', 'file', 'slug', 'block'])
/** The generated option that holds per-site values: `[{ site, <perSite field>: value, … }]`. */
export const SITES_OPTION = 'sites'
const SECRET_TYPES = new Set(['string', 'text', 'url'])

/** Problems with a plugin's options schema itself (reported at load time). */
export function checkOptionsSchema(fields: FieldDef[]): string[] {
  const issues = checkSchema({ types: [{ name: OPTIONS_TYPE, type: 'document', fields }] }).map((i) => `${i.path.replace(/^types\[0\]\./, 'options')}: ${i.message}`)
  const walk = (list: FieldDef[] | undefined, path: string) => {
    for (const f of list ?? []) {
      const p = `${path}.${f.name ?? '?'}`
      if (DISALLOWED.has(f.type)) issues.push(`${p}: field type "${f.type}" is not supported in plugin options`)
      if (f.localized) issues.push(`${p}: plugin options cannot be localized`)
      if (f.options?.secret && path !== 'options') issues.push(`${p}: only top-level options can be secret`)
      if (f.options?.secret && !SECRET_TYPES.has(f.type)) issues.push(`${p}: secret options must be string, text or url`)
      if ((f as { perSite?: unknown }).perSite !== undefined && path !== 'options') issues.push(`${p}: only top-level options can be perSite`)
      if ((f as { perSite?: unknown }).perSite === true && f.options?.secret) issues.push(`${p}: secret options cannot be perSite`)
      walk(f.fields, p)
      for (const m of f.of ?? []) { if (DISALLOWED.has(m.type)) issues.push(`${p}[]: "${m.type}" is not supported in plugin options`); walk(m.fields, `${p}[]`) }
    }
  }
  walk(fields, 'options')
  if (perSiteFields(fields).length && fields.some((f) => f.name === SITES_OPTION)) issues.push(`options.${SITES_OPTION}: the name is taken by the per-site values of the perSite options; rename this option`)
  return issues
}

/** TES-327: the top-level option fields that take a value per site. */
export const perSiteFields = (fields: FieldDef[]) => fields.filter((f) => (f as { perSite?: unknown }).perSite === true)

const optionalRule = (r: unknown) => (isObj(r) ? { ...r, required: undefined } : r)

/**
 * The options schema as forms and validation see it in a project with these sites: the declared fields, plus (when a
 * field is perSite and the project has sites) the `sites` array, one entry per site with the site id and the perSite
 * fields (all optional: an empty value falls back to the project-wide one).
 */
export function withSiteOptions(fields: FieldDef[], siteIds: string[]): FieldDef[] {
  const per = perSiteFields(fields)
  if (!per.length || !siteIds.length) return fields
  const copies = per.map((f) => {
    const { perSite: _p, initialValue: _i, ...rest } = clone(f) as FieldDef & { perSite?: boolean }
    const v = rest.validation
    return { ...rest, ...(v !== undefined ? { validation: (Array.isArray(v) ? v.map(optionalRule) : optionalRule(v)) as FieldDef['validation'] } : {}) } as FieldDef
  })
  const site = { name: 'site', type: 'string', title: 'Site', validation: { required: true }, options: { list: siteIds.map((id) => ({ title: id, value: id })) } } as unknown as FieldDef
  return [...fields, {
    name: SITES_OPTION, type: 'array', title: 'Per-site values', description: 'Values for one site (Settings › Websites). An empty field uses the value above.',
    of: [{ type: 'object', name: 'pluginSiteOptions', title: 'Site', fields: [site, ...copies] }],
  } as unknown as FieldDef]
}

/** Problems with the per-site entries: unknown site ids and two entries for one site. */
export function checkSiteOptions(fields: FieldDef[], value: Obj, siteIds: string[]): { path: string; message: string }[] {
  if (!perSiteFields(fields).length || value[SITES_OPTION] === undefined) return []
  const list = value[SITES_OPTION]
  if (!Array.isArray(list)) return [{ path: SITES_OPTION, message: 'must be a list of { site, … } entries' }]
  const out: { path: string; message: string }[] = []
  const seen = new Set<string>()
  list.forEach((e, i) => {
    const site = isObj(e) ? e.site : undefined
    if (typeof site !== 'string' || !siteIds.includes(site)) out.push({ path: `${SITES_OPTION}[${i}].site`, message: siteIds.length ? `must be a site of this project (${siteIds.join(', ')})` : 'this project has no sites (Settings › Websites)' })
    else if (seen.has(site)) out.push({ path: `${SITES_OPTION}[${i}].site`, message: `"${site}" has two entries; keep one` })
    if (typeof site === 'string') seen.add(site)
  })
  return out
}

/** The options of one site: the per-site entry's non-empty values over the project-wide ones (perSite fields only). */
export function siteOptions(fields: FieldDef[], options: Obj, site?: string | null): Obj {
  const out = { ...options }
  const entry = site && Array.isArray(options[SITES_OPTION]) ? (options[SITES_OPTION] as unknown[]).find((e) => isObj(e) && e.site === site) as Obj | undefined : undefined
  if (entry) for (const f of perSiteFields(fields)) { const v = entry[f.name]; if (v !== undefined && v !== null && v !== '') out[f.name] = clone(v) }
  return out
}

/** An image option's asset as ctx.options shows it: the reference plus `url`, `width`, `height` and `alt`. */
export type AssetFinder = (id: string) => Obj | null | undefined

/**
 * TES-327: image options resolved for plugin code: each image value (top level, in objects, arrays and the per-site
 * entries) gains `url`, `width`, `height` and `alt` from its asset. Private or missing assets get no `url`.
 */
export function resolveImageOptions(fields: FieldDef[], value: Obj, find: AssetFinder): Obj {
  const walk = (list: FieldDef[] | undefined, v: unknown): unknown => {
    if (!isObj(v)) return v
    const out: Obj = { ...v }
    for (const f of list ?? []) {
      if (out[f.name] === undefined) continue
      out[f.name] = one(f, out[f.name])
    }
    return out
  }
  const one = (f: FieldDef, v: unknown): unknown => {
    if (f.type === 'image') return image(v)
    if (f.type === 'array' && Array.isArray(v)) return v.map((x) => { const m = (f.of ?? []).find((o) => !isObj(x) || !x._type || o.name === x._type || o.type === x._type) ?? f.of?.[0]; return m ? one(m as FieldDef, x) : x })
    if (f.fields && isObj(v)) return walk(f.fields, v)
    return v
  }
  const image = (v: unknown) => {
    const ref = isObj(v) && isObj(v.asset) && typeof v.asset._ref === 'string' ? v.asset._ref : null
    const a = ref ? find(ref) : null
    if (!isObj(v) || !a || a.private === true || isPrivateLibraryFile(a as never) || typeof a.url !== 'string') return v
    const dims = isObj(a.metadata) && isObj(a.metadata.dimensions) ? a.metadata.dimensions : {}
    return { ...v, url: a.url, ...(typeof dims.width === 'number' ? { width: dims.width } : {}), ...(typeof dims.height === 'number' ? { height: dims.height } : {}), alt: typeof v.alt === 'string' && v.alt ? v.alt : typeof a.altText === 'string' ? a.altText : '' }
  }
  return walk(withSiteOptions(fields, ['*']), value) as Obj
}

export const secretFields = (fields: FieldDef[]) => fields.filter((f) => f.options?.secret === true).map((f) => f.name)

/** `initialValue` of every top-level option field. */
export function optionDefaults(fields: FieldDef[]): Obj {
  const out: Obj = {}
  for (const f of fields) if (f.initialValue !== undefined) out[f.name] = clone(f.initialValue)
  return out
}

/** Validate options against the schema; returns errors (path + message) and the cleaned value (unknown keys dropped). */
export function validateOptions(fields: FieldDef[], value: unknown, opts: { lookup?: AssetFinder } = {}): { value: Obj; errors: { path: string; message: string }[] } {
  if (!isObj(value)) return { value: {}, errors: [{ path: '', message: 'options must be an object' }] }
  const known = new Set(fields.map((f) => f.name))
  const cleaned: Obj = {}
  for (const [k, v] of Object.entries(value)) if (known.has(k) && v !== undefined && v !== null) cleaned[k] = v
  const schema = new SchemaIndex({ types: [{ name: OPTIONS_TYPE, type: 'document', fields }] })
  const r = validateDocument({ ...cleaned, _id: 'options', _type: OPTIONS_TYPE }, schema, {
    locales: ['en'], defaultLocale: 'en', lookup: (id) => (opts.lookup?.(id) ?? undefined) as never, isUnique: () => true,
  })
  return { value: cleaned, errors: r.errors.map((e) => ({ path: e.path, message: e.message })) }
}
