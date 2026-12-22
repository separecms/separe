// The llms.txt configuration: which plugin options it is made of, how the header and the fully custom text are stored
// per site and language, the block types, the defaults and the checks. Pure ES module shared by the server (routes,
// MCP tools, history) and the Studio editor, so both read and write the options the same way.
//
// Storage (all plugin options, validated by the options schema in manifest.json):
//   llmsMode            generated | blocks | custom
//   blocks              ordered blocks: geoSection (generated), geoLinks (hand-written links), geoText, geoCitation,
//                       geoUsage, geoOrganization, geoContact, geoMeta; each with a `_key` and optional `site` / `lang`
//   entries             per-document overrides by id: { id, lang?, pin?, title?, description? }
//   llmsSiteName, summary, notes, customMarkdown    perSite: the header and the custom file of a site's default language
//   variants            the same four for another language (and site): { site?, lang, llmsSiteName?, summary?, notes?, customMarkdown? }
//   combine, languageLabels                     one file per language (default) or every language / site in one file
//   llmsFull, fullMaxKb, fullOptional, fullPreamble, markdownFields             llms-full.txt
import { isObj, typeLabel } from './text.js'

export const MODES = ['generated', 'blocks', 'custom']
export const COMBINE = ['none', 'languages', 'sites']
export const LANGUAGE_LABELS = ['suffix', 'sections']
export const PREAMBLES = ['header', 'index']

/** Option keys that make up the llms.txt and llms-full.txt configuration (history snapshots, the editor's draft). */
export const LLMS_KEYS = ['llmsTxt', 'llmsMode', 'llmsSiteName', 'summary', 'notes', 'blocks', 'entries', 'variants', 'customMarkdown', 'combine', 'languageLabels', 'llmsFull', 'fullMaxKb', 'fullOptional', 'fullPreamble', 'markdownFields']
/** The perSite keys among them (stored per site in the `sites` option). */
export const SITE_KEYS = ['llmsSiteName', 'summary', 'notes', 'customMarkdown']
/** Header fields: the variant / option key and what the editor calls it. */
export const HEADER_KEYS = { title: 'llmsSiteName', summary: 'summary', notes: 'notes' }

/** The block types an editor can add, in menu order. `section: true` blocks list links. */
export const BLOCK_TYPES = {
  geoSection: { title: 'Generated section', section: true, description: 'Published pages of some types, with an optional GROQ filter, order and limit.' },
  geoLinks: { title: 'Custom links', section: true, description: 'Hand-written links: external docs, pricing, API reference.' },
  geoText: { title: 'Text', description: 'Free Markdown: who you are, who you work for, what to read first.' },
  geoCitation: { title: 'Citation policy', description: 'The name to cite and the primary source.' },
  geoUsage: { title: 'Usage and license', description: 'How AI models may use the content, license and copyright.' },
  geoOrganization: { title: 'Organization', description: 'Legal name, address, company ids, contacts, websites and profiles (from the SEO site identity where empty).' },
  geoContact: { title: 'Contact', description: 'One contact line: email, phone, URL.' },
  geoMeta: { title: 'Metadata', description: 'Last updated, sitemap, llms-full.txt, Markdown twins and other languages.' },
}

const KEY = /^[A-Za-z0-9_-]{1,64}$/
const ORDER = /^[A-Za-z_][\w.]*(?:\s+(?:asc|desc))?(?:\s*,\s*[A-Za-z_][\w.]*(?:\s+(?:asc|desc))?)*$/i
const ABSOLUTE = /^https?:\/\/[^\s/]+/i
const str = (v) => (typeof v === 'string' ? v.trim() : '')
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

/** A block key from a title: `Case studies` → `case-studies`, unique among `taken`. */
export function blockKey(title, taken = []) {
  const base = String(title ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'block'
  let k = base
  for (let i = 2; taken.includes(k); i++) k = `${base}-${i}`
  return k
}

/** The default generated sections: one per type with a permalink. */
export function defaultBlocks(routedTypes = []) {
  return routedTypes.filter((t) => !/^(separe|sanity|system)\./.test(t)).map((t) => ({ _type: 'geoSection', _key: t, title: typeLabel(t), types: [t] }))
}

/** The llms configuration out of plugin options: the LLMS_KEYS plus the per-site entries' llms keys. */
export function configOf(options = {}) {
  const out = {}
  for (const k of LLMS_KEYS) if (options[k] !== undefined) out[k] = clone(options[k])
  const sites = (Array.isArray(options.sites) ? options.sites : []).filter(isObj).map((e) => {
    const x = { site: e.site }
    for (const k of SITE_KEYS) if (e[k] !== undefined && e[k] !== null && e[k] !== '') x[k] = clone(e[k])
    return x
  }).filter((e) => Object.keys(e).length > 1)
  if (sites.length) out.sites = sites
  return out
}

/**
 * Plugin options with a configuration patch applied: LLMS_KEYS in the patch replace the option (null removes it);
 * `sites` entries merge into the existing per-site entries by site id, key by key, so other per-site options
 * (the crawler policy) stay as they are.
 */
export function mergeConfig(options = {}, patch = {}) {
  const out = { ...options }
  for (const k of LLMS_KEYS) {
    if (!(k in patch)) continue
    if (patch[k] === null) delete out[k]
    else out[k] = clone(patch[k])
  }
  if (Array.isArray(patch.sites)) {
    const sites = (Array.isArray(options.sites) ? options.sites : []).filter(isObj).map((e) => ({ ...e }))
    for (const e of patch.sites) {
      if (!isObj(e) || typeof e.site !== 'string') continue
      let cur = sites.find((x) => x.site === e.site)
      if (!cur) { cur = { site: e.site }; sites.push(cur) }
      for (const k of SITE_KEYS) {
        if (!(k in e)) continue
        if (e[k] === null || e[k] === '') delete cur[k]
        else cur[k] = clone(e[k])
      }
    }
    out.sites = sites.filter((x) => Object.keys(x).length > 1)
    if (!out.sites.length) delete out.sites
  }
  return out
}

/** The configuration with the patch applied (configOf ∘ mergeConfig): what the editor holds as its draft. */
export const applyPatch = (config, patch) => configOf(mergeConfig(mergeConfig({}, { ...config }), patch))

const variantOf = (config, site, lang) => {
  const list = Array.isArray(config.variants) ? config.variants.filter(isObj) : []
  return [list.find((v) => v.lang === lang && v.site && v.site === site), list.find((v) => v.lang === lang && !v.site)].filter(Boolean)
}
const siteEntry = (config, site) => (site && Array.isArray(config.sites) ? config.sites.find((e) => isObj(e) && e.site === site) : null)

/**
 * The value of a header key (`llmsSiteName`, `summary`, `notes`, `customMarkdown`) for a site and language, with where it
 * comes from: `variant` (this language), `site` (the site's own value), `project` (the project-wide value) or null.
 * `defaultLang` is the site's default language: other languages fall back to its value.
 */
export function valueOf(config, key, { site, lang, defaultLang } = {}) {
  if (lang && lang !== defaultLang) for (const v of variantOf(config, site, lang)) if (str(v[key])) return { value: v[key], source: 'variant' }
  const e = siteEntry(config, site)
  if (e && str(e[key])) return { value: e[key], source: 'site' }
  if (str(config[key])) return { value: config[key], source: 'project' }
  return { value: '', source: null }
}

/** The header of a site and language: `{ title, summary, notes }` (title empty: the site name applies). */
export function headerOf(config, where) {
  return { title: valueOf(config, 'llmsSiteName', where).value, summary: valueOf(config, 'summary', where).value, notes: valueOf(config, 'notes', where).value }
}

/**
 * Set header keys (or `customMarkdown`) for a site and language. The site's default language is stored in the perSite
 * options (project-wide when the project has at most one site, else in that site's entry), so Settings › Modules & plugins
 * shows the same values; another language in `variants`. Empty strings clear a value.
 */
export function setValues(config, { site, lang, defaultLang, siteCount = 0 }, values) {
  const next = clone(config) ?? {}
  if (!lang || lang === defaultLang) {
    if (siteCount > 1 && site) {
      const sites = Array.isArray(next.sites) ? next.sites : []
      let e = sites.find((x) => x.site === site)
      if (!e) { e = { site }; sites.push(e) }
      for (const [k, v] of Object.entries(values)) { if (str(v)) e[k] = v; else delete e[k] }
      next.sites = sites.filter((x) => Object.keys(x).length > 1)
      if (!next.sites.length) delete next.sites
    } else {
      for (const [k, v] of Object.entries(values)) { if (str(v)) next[k] = v; else delete next[k] }
    }
    return next
  }
  const variants = Array.isArray(next.variants) ? next.variants : []
  const scope = siteCount > 1 && site ? site : undefined
  let v = variants.find((x) => x.lang === lang && (x.site || undefined) === scope)
  if (!v) { v = { lang, ...(scope ? { site: scope } : {}) }; variants.push(v) }
  for (const [k, val] of Object.entries(values)) { if (str(val)) v[k] = val; else delete v[k] }
  next.variants = variants.filter((x) => SITE_KEYS.some((k) => str(x[k])))
  if (!next.variants.length) delete next.variants
  return next
}

/**
 * The value stored for exactly this site and language (where setValues writes it), without fallbacks: what an
 * editor field shows; the fallback (valueOf) is its placeholder.
 */
export function ownValue(config, key, { site, lang, defaultLang, siteCount = 0 } = {}) {
  if (!lang || lang === defaultLang) {
    if (siteCount > 1 && site) return siteEntry(config, site)?.[key] ?? ''
    return config[key] ?? ''
  }
  const scope = siteCount > 1 && site ? site : undefined
  const v = (Array.isArray(config.variants) ? config.variants : []).find((x) => x.lang === lang && (x.site || undefined) === scope)
  return v?.[key] ?? ''
}

/**
 * A configuration as a complete patch: every llms key (null when absent, so a removed value is cleared) and every
 * site's per-site llms values (null when absent). The editor sends it for previews and saves.
 */
export function fullPatch(config = {}, siteIds = []) {
  const out = {}
  for (const k of LLMS_KEYS) out[k] = config[k] === undefined ? null : config[k]
  const ids = [...new Set([...siteIds, ...(Array.isArray(config.sites) ? config.sites.map((e) => e?.site) : [])].filter(Boolean))]
  if (ids.length) out.sites = ids.map((site) => Object.fromEntries([['site', site], ...SITE_KEYS.map((k) => [k, siteEntry(config, site)?.[k] ?? null])]))
  return out
}

/** The override of a document in llms.txt: a language-specific entry first, then the one for every language. */
export function entryOf(config, id, lang) {
  const list = Array.isArray(config.entries) ? config.entries.filter(isObj) : []
  const base = String(id ?? '').replace(/^drafts\./, '')
  return list.find((e) => e.id === base && e.lang && e.lang === lang) ?? list.find((e) => e.id === base && !e.lang) ?? null
}

/** Set (or with an empty patch remove) the override of a document; `lang` scopes it to one language. */
export function setEntry(config, id, patch, lang) {
  const next = clone(config) ?? {}
  const base = String(id).replace(/^drafts\./, '')
  const list = (Array.isArray(next.entries) ? next.entries : []).filter((e) => !(e.id === base && (e.lang || undefined) === (lang || undefined)))
  const cur = (Array.isArray(config.entries) ? config.entries : []).find((e) => e.id === base && (e.lang || undefined) === (lang || undefined)) ?? {}
  const e = { ...cur, ...patch, id: base, ...(lang ? { lang } : {}) }
  for (const k of ['title', 'description']) if (!str(e[k])) delete e[k]
  if (e.pin !== true) delete e.pin
  if (Object.keys(e).some((k) => !['id', 'lang'].includes(k))) {
    // A pin keeps its place in the list (the pin order); new entries go last.
    const at = (Array.isArray(next.entries) ? next.entries : []).findIndex((x) => x.id === base && (x.lang || undefined) === (lang || undefined))
    list.splice(at < 0 ? list.length : at, 0, e)
  }
  next.entries = list
  if (!next.entries.length) delete next.entries
  return next
}

/** Give every block a unique `_key` (from its title or type) and drop blocks of unknown types' empty leftovers. */
export function normalizeBlocks(blocks) {
  if (!Array.isArray(blocks)) return blocks
  const taken = []
  return blocks.map((b) => {
    if (!isObj(b)) return b
    let k = typeof b._key === 'string' && KEY.test(b._key) && !taken.includes(b._key) ? b._key : blockKey(b.title || BLOCK_TYPES[b._type]?.title || b._type, taken)
    taken.push(k)
    return { ...b, _key: k }
  })
}

/**
 * Problems with a configuration, before it is saved: `{ path, message, level: 'error' | 'warning' }`. `env` names the
 * project's `siteIds` and `languages` (ids). The options schema checks types again on save.
 */
export function validateLlmsConfig(config = {}, { siteIds = [], languages = [] } = {}) {
  const issues = []
  const err = (path, message) => issues.push({ path, message, level: 'error' })
  const warn = (path, message) => issues.push({ path, message, level: 'warning' })
  const oneOf = (k, list) => { if (config[k] !== undefined && !list.includes(config[k])) err(k, `must be one of ${list.join(', ')}`) }
  oneOf('llmsMode', MODES)
  oneOf('combine', COMBINE)
  oneOf('languageLabels', LANGUAGE_LABELS)
  oneOf('fullPreamble', PREAMBLES)
  if (config.fullMaxKb !== undefined && !(Number.isInteger(config.fullMaxKb) && config.fullMaxKb >= 16 && config.fullMaxKb <= 8192)) err('fullMaxKb', 'must be a whole number from 16 to 8192')
  const scope = (b, p) => {
    if (b.site !== undefined && b.site !== '' && !siteIds.includes(b.site)) err(`${p}.site`, siteIds.length ? `must be a site of this project (${siteIds.join(', ')})` : 'this project has no sites')
    if (b.lang !== undefined && b.lang !== '' && languages.length && !languages.includes(b.lang)) err(`${p}.lang`, `must be a language of this project (${languages.join(', ')})`)
  }
  const url = (v, p, what = 'URL') => { if (str(v) && !ABSOLUTE.test(str(v))) err(p, `${what} must be absolute (https://…)`) }
  if (config.blocks !== undefined) {
    if (!Array.isArray(config.blocks)) err('blocks', 'must be a list of blocks')
    else {
      const keys = new Map()
      config.blocks.forEach((b, i) => {
        const p = `blocks[${i}]`
        if (!isObj(b) || !BLOCK_TYPES[b._type]) { err(p, `_type must be one of ${Object.keys(BLOCK_TYPES).join(', ')}`); return }
        if (b._key !== undefined) {
          if (!KEY.test(String(b._key))) err(`${p}._key`, 'letters, digits, "-" and "_" only (it names the block in {{section:<key>}})')
          else if (keys.has(b._key)) err(`${p}._key`, `"${b._key}" is also the key of blocks[${keys.get(b._key)}]`)
          else keys.set(b._key, i)
        }
        scope(b, p)
        if (b._type === 'geoSection') {
          if (!str(b.title)) err(`${p}.title`, 'A section needs a title')
          if (b.types !== undefined && (!Array.isArray(b.types) || b.types.some((t) => typeof t !== 'string'))) err(`${p}.types`, 'must be a list of type names')
          if (str(b.order) && !ORDER.test(str(b.order))) err(`${p}.order`, 'Use field names with asc/desc, e.g. "publishedAt desc"')
          if (b.limit !== undefined && b.limit !== null && !(Number.isInteger(b.limit) && b.limit >= 1 && b.limit <= 500)) err(`${p}.limit`, 'must be a whole number from 1 to 500')
        }
        if (b._type === 'geoLinks') {
          if (!str(b.title)) err(`${p}.title`, 'A section needs a title')
          const items = Array.isArray(b.items) ? b.items : []
          if (!items.length) warn(`${p}.items`, 'No links yet: the section is left out')
          items.forEach((x, j) => {
            if (!str(x?.title)) err(`${p}.items[${j}].title`, 'A link needs a title')
            if (!str(x?.url)) err(`${p}.items[${j}].url`, 'A link needs a URL')
            else url(x.url, `${p}.items[${j}].url`)
          })
        }
        if (b._type === 'geoText' && !str(b.markdown)) warn(`${p}.markdown`, 'Empty text: the block is left out')
        if (b._type === 'geoCitation') url(b.source, `${p}.source`, 'The primary source')
        if (b._type === 'geoUsage') { url(b.source, `${p}.source`); url(b.licenseUrl, `${p}.licenseUrl`) }
        if (b._type === 'geoContact') url(b.url, `${p}.url`)
        if (b._type === 'geoOrganization') {
          for (const k of ['websites', 'social', 'contacts']) (Array.isArray(b[k]) ? b[k] : []).forEach((x, j) => url(x?.url, `${p}.${k}[${j}].url`))
        }
      })
    }
  }
  if (config.entries !== undefined) {
    const seen = new Set()
    ;(Array.isArray(config.entries) ? config.entries : []).forEach((e, i) => {
      if (!isObj(e) || !str(e.id)) { err(`entries[${i}].id`, 'An override needs the document id'); return }
      const k = `${e.id}|${e.lang ?? ''}`
      if (seen.has(k)) err(`entries[${i}]`, `${e.id}${e.lang ? ` (${e.lang})` : ''} has two overrides; keep one`)
      seen.add(k)
      if (e.lang && languages.length && !languages.includes(e.lang)) err(`entries[${i}].lang`, `must be a language of this project (${languages.join(', ')})`)
    })
  }
  if (config.variants !== undefined) {
    const seen = new Set()
    ;(Array.isArray(config.variants) ? config.variants : []).forEach((v, i) => {
      if (!isObj(v) || !str(v.lang)) { err(`variants[${i}].lang`, 'A language variant needs its language'); return }
      scope(v, `variants[${i}]`)
      const k = `${v.site ?? ''}|${v.lang}`
      if (seen.has(k)) err(`variants[${i}]`, `${v.lang}${v.site ? ` on ${v.site}` : ''} has two variants; keep one`)
      seen.add(k)
    })
  }
  if (config.llmsMode === 'custom' && !str(config.customMarkdown) && !(config.sites ?? []).some((e) => str(e.customMarkdown)) && !(config.variants ?? []).some((v) => str(v.customMarkdown))) {
    warn('customMarkdown', 'Fully custom mode without a text: the file is generated until you write one')
  }
  return issues
}
