// Plugin settings screens (2026-11-17, owner): a plugin's settings live on their own pages, apart from the plugin's
// detail page (what it is). A manifest (or the definition) declares them:
//
//   "settings": [
//     { "id": "general", "title": "Reading speed", "scope": "project", "icon": "Gauge", "fields": ["wordsPerMinute", "fields"] },
//     { "id": "providers", "title": "Providers", "scope": "instance",
//       "sections": [{ "title": "OpenAI", "description": "…", "fields": ["openaiApiKey", "openaiModel"] }] },
//     { "id": "preview", "title": "Preview", "scope": "project", "component": "palette-preview" }
//   ]
//
// 2026-11-17 (owner: "designed for non-humans"): project pages may ask for a live `preview` next to the form (the
// plugin's `settingsPreview` draws it from the unsaved values, src/plugins/settings-api.ts); the manifest's `about`
// orients people (what the plugin does, where its results show, what is set where, the guide); option fields carry
// presentation hints in `options` (choices with descriptions and previews, units, sliders, examples, fallbacks,
// advanced, …), checked by checkFieldHints below. The Studio's settings form (admin/src/components/plugins/SettingsForm.tsx)
// reads them.
//
// TES-517 (C12): every option has one home.
// - scope "project": Settings › Plugin settings › <plugin> in each project where the plugin is on (project admins).
//   What a project leaves unset comes from the server's separe.config entry (`{ use, options }`), else the default.
// - scope "instance": Server admin › Plugin settings › <plugin> (instance admins), only for the options the manifest lists in
//   `instanceOnlyOptions`: API keys, providers and server limits that no project changes. No option is on both.
// - `fields` (or `sections` of fields) name options of the options schema: the Studio renders the form from it. A
//   `component` names a settings component of the plugin's Studio module (`defineStudioPlugin({ settings: { … } })`).
// - TES-517 (C1): `tool` ("<tool>" or "<tool>#<tab>") on a project fields page says one of the plugin's Studio tools edits
//   these options (Share images, AI visibility › llms.txt): the settings screen links there instead of showing a second
//   form. The API reads and writes the page like any other, so agents keep one path.
//
// A plugin with options and no `settings` gets one "Settings" page per scope with every option that has its home there.
// Pages exist only while the plugin is on (instance: on for the server; project: on in the project).
import { isObj, clone, type Obj } from '../lib/json.ts'
import type { FieldDef } from '../schema/types.ts'
import { SITES_OPTION, perSiteFields, withSiteOptions } from './options.ts'

export type SettingsScope = 'instance' | 'project'
export const SETTINGS_SCOPES: readonly SettingsScope[] = ['instance', 'project']

export interface SettingsSection { title?: string; description?: string; fields: string[] }
export interface SettingsPage {
  id: string
  title: string
  description?: string
  scope: SettingsScope
  /** A lucide icon name for the page's tab (the plugin's own icon names the plugin in the navigation). */
  icon?: string
  /** Options shown on the page, in order (or `sections`, or `component`). */
  fields?: string[]
  sections?: SettingsSection[]
  /** A settings component of the plugin's Studio module (project pages only). */
  component?: string
  /** A Studio tool of the plugin that edits these options ("share-images", "ai#llms"); the settings screen links there (project pages). */
  tool?: string
  /** TES-892: the part of the plugin the page belongs to (shown while the part is on); a list: shown while one of them is on. */
  part?: string | string[]
  /** Sort key within the scope (default: the declaration order). */
  order?: number
  /** A live preview next to the form, drawn by the plugin's `settingsPreview` from the unsaved values (project fields pages). */
  preview?: SettingsPreview | true
  /** What the page says while none of `fields` has a value ("No deploy targets yet"). */
  empty?: SettingsEmpty
}
export interface SettingsEmpty { fields: string[]; title: string; description?: string }
export interface SettingsPreview { title?: string; description?: string; /** Width / height, e.g. "1200/630" (default 16/9). */ aspect?: string }
/** A page as the API and the Studio see it: sections always present (a `fields` page is one untitled section). */
export interface ResolvedSettingsPage extends Omit<SettingsPage, 'fields' | 'preview'> { sections: SettingsSection[]; generated?: boolean; preview?: SettingsPreview }

const PAGE_ID = /^[a-z][a-z0-9-]{0,47}$/
const COMPONENT = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const LUCIDE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/
const PAGE_KEYS = new Set(['id', 'title', 'description', 'scope', 'icon', 'fields', 'sections', 'component', 'order', 'preview', 'empty', 'tool', 'part'])
const TOOL_REF = /^[a-z][a-z0-9-]{0,47}(#[a-z0-9][a-z0-9-]{0,47})?$/
const PREVIEW_KEYS = new Set(['title', 'description', 'aspect'])
const ASPECT = /^\d{1,5}\s*\/\s*\d{1,5}$/
const SECTION_KEYS = new Set(['title', 'description', 'fields'])
const MAX_PAGES = 12
const MEDIA = new Set(['image', 'file', 'gallery'])

/** Does an option hold an asset at any depth? Those are set per project, where the media library is. */
export function usesMedia(f: FieldDef): boolean {
  const x = f as unknown as { fields?: FieldDef[]; of?: FieldDef[] }
  return MEDIA.has(f.type) || (x.fields ?? []).some(usesMedia) || (x.of ?? []).some(usesMedia)
}

/**
 * Check a `settings` declaration. `options` is the options schema when known (the definition's or the manifest's), so
 * field names can be checked; `instanceOnly` the manifest's `instanceOnlyOptions`.
 */
export function checkSettings(settings: unknown, options: FieldDef[] | null, instanceOnly: string[] = [], parts: string[] = []): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!Array.isArray(settings)) return { errors: ['settings must be a list of pages: [{ "id", "title", "scope", "fields" | "sections" | "component" }]'], warnings }
  const byName = options ? new Map(options.map((f) => [f.name, f])) : null
  const seen = new Set<string>()
  const placed = new Set<string>()
  const count: Record<string, number> = {}
  settings.forEach((p, i) => {
    const at = `settings[${i}]`
    if (!isObj(p)) { errors.push(`${at} must be an object`); return }
    const id = typeof p.id === 'string' ? p.id : ''
    const where = id ? `settings "${id}"` : at
    if (!PAGE_ID.test(id)) errors.push(`${at}.id must match ${PAGE_ID} (lowercase, digits, "-")`)
    if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 60) errors.push(`${where}: title is required (up to 60 characters)`)
    if (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 400)) errors.push(`${where}: description must be a text of up to 400 characters`)
    if (p.scope !== 'instance' && p.scope !== 'project') { errors.push(`${where}: scope must be "project" (each project's Settings) or "instance" (Server admin › Plugin settings, instanceOnlyOptions only)`); return }
    const key = `${p.scope}:${id}`
    if (id && seen.has(key)) errors.push(`${where}: two ${p.scope} pages have this id`)
    seen.add(key)
    count[p.scope] = (count[p.scope] ?? 0) + 1
    if (p.icon !== undefined && (typeof p.icon !== 'string' || !LUCIDE.test(p.icon))) errors.push(`${where}: icon must be a lucide icon name, e.g. "Gauge"`)
    if (p.order !== undefined && (typeof p.order !== 'number' || !Number.isFinite(p.order))) errors.push(`${where}: order must be a number`)
    if (p.tool !== undefined) {
      if (typeof p.tool !== 'string' || !TOOL_REF.test(p.tool)) errors.push(`${where}: tool must name a Studio tool of the plugin, e.g. "share-images" or "ai#llms"`)
      if (p.scope !== 'project') errors.push(`${where}: tool is for project pages (the Studio tools live in projects)`)
      if (p.component !== undefined || p.preview !== undefined) errors.push(`${where}: a tool page has no component or preview (the tool shows them)`)
    }
    const kinds = ['fields', 'sections', 'component'].filter((k) => p[k] !== undefined)
    if (kinds.length !== 1) { errors.push(`${where}: give exactly one of fields, sections or component`); return }
    if (p.part !== undefined && !(Array.isArray(p.part) ? p.part.length > 0 && p.part.every((x) => parts.includes(x)) : parts.includes(p.part as string))) errors.push(`${where}: part must be one of the plugin's parts, or a list of them${parts.length ? ` (${parts.join(', ')})` : ''}`)
    const extra = Object.keys(p).filter((k) => !PAGE_KEYS.has(k))
    if (extra.length) warnings.push(`${where}: unknown key(s) ${extra.join(', ')}`)
    if (p.preview !== undefined) {
      const pv = p.preview
      if (pv !== true && !isObj(pv)) errors.push(`${where}: preview must be true or { title?, description?, aspect? }`)
      else if (isObj(pv)) {
        if (pv.title !== undefined && (typeof pv.title !== 'string' || pv.title.length > 60)) errors.push(`${where}: preview.title must be a text of up to 60 characters`)
        if (pv.description !== undefined && (typeof pv.description !== 'string' || pv.description.length > 400)) errors.push(`${where}: preview.description must be a text of up to 400 characters`)
        if (pv.aspect !== undefined && (typeof pv.aspect !== 'string' || !ASPECT.test(pv.aspect))) errors.push(`${where}: preview.aspect must be "<width>/<height>", e.g. "1200/630"`)
        const px = Object.keys(pv).filter((k) => !PREVIEW_KEYS.has(k))
        if (px.length) warnings.push(`${where}: unknown preview key(s) ${px.join(', ')}`)
      }
      if (p.component !== undefined) errors.push(`${where}: a component page draws its own preview; preview is for fields and sections pages`)
      if (p.scope === 'instance') errors.push(`${where}: preview is for project pages (instance pages hold keys and providers)`)
    }
    if (p.component !== undefined) {
      if (typeof p.component !== 'string' || !COMPONENT.test(p.component)) errors.push(`${where}: component must name a settings component of the Studio module, e.g. "deploy-targets"`)
      if (p.scope === 'instance') errors.push(`${where}: component pages are project pages (the Server admin area loads no plugin Studio modules); use fields or sections on instance pages`)
      return
    }
    const sections: unknown[] = p.fields !== undefined ? [{ fields: p.fields }] : Array.isArray(p.sections) ? p.sections : []
    if (p.sections !== undefined && (!Array.isArray(p.sections) || !p.sections.length)) { errors.push(`${where}: sections must be a non-empty list of { title?, description?, fields }`); return }
    const onPage = new Set<string>()
    sections.forEach((s, j) => {
      const sat = p.fields !== undefined ? where : `${where} sections[${j}]`
      if (!isObj(s)) { errors.push(`${sat} must be an object`); return }
      if (s.title !== undefined && (typeof s.title !== 'string' || s.title.length > 80)) errors.push(`${sat}: title must be a text of up to 80 characters`)
      if (s.description !== undefined && (typeof s.description !== 'string' || s.description.length > 400)) errors.push(`${sat}: description must be a text of up to 400 characters`)
      const sx = Object.keys(s).filter((k) => !SECTION_KEYS.has(k))
      if (sx.length) warnings.push(`${sat}: unknown key(s) ${sx.join(', ')}`)
      if (!Array.isArray(s.fields) || !s.fields.length || s.fields.some((f) => typeof f !== 'string')) { errors.push(`${sat}: fields must be a non-empty list of option names`); return }
      for (const name of s.fields as string[]) {
        if (onPage.has(name)) errors.push(`${where}: "${name}" is listed twice`)
        onPage.add(name)
        placed.add(`${p.scope}:${name}`)
        if (name === SITES_OPTION) { errors.push(`${where}: "${SITES_OPTION}" is generated; list the perSite options themselves`); continue }
        const f = byName?.get(name)
        if (byName && !f) { errors.push(`${where}: "${name}" is not an option of this plugin`); continue }
        if (p.scope === 'project' && instanceOnly.includes(name)) errors.push(`${where}: "${name}" is in instanceOnlyOptions, so it belongs on an instance page`)
        if (p.scope === 'instance' && !instanceOnly.includes(name)) errors.push(`${where}: "${name}" is set per project (its server-wide default is the separe.config entry); an instance page lists only instanceOnlyOptions such as keys and providers`)
        if (p.scope === 'instance' && f && usesMedia(f)) errors.push(`${where}: "${name}" holds an image or file, which is set in each project (the media library is there); put it on a project page`)
      }
    })
    if (p.empty !== undefined) {
      const e = p.empty
      if (!isObj(e) || typeof e.title !== 'string' || !e.title.trim() || e.title.length > 80 || !Array.isArray(e.fields) || !e.fields.length || e.fields.some((x) => typeof x !== 'string')) {
        errors.push(`${where}: empty must be { fields: [option names], title, description? } (what the page says while none of them is set)`)
      } else {
        if (e.description !== undefined && (typeof e.description !== 'string' || e.description.length > 400)) errors.push(`${where}: empty.description must be a text of up to 400 characters`)
        const off = (e.fields as string[]).filter((x) => !onPage.has(x))
        if (off.length) errors.push(`${where}: empty.fields must be options on this page (${off.join(', ')} are not)`)
      }
    }
  })
  for (const s of SETTINGS_SCOPES) if ((count[s] ?? 0) > MAX_PAGES) errors.push(`settings: at most ${MAX_PAGES} ${s} pages`)
  if (byName && !errors.length) {
    const orphans = [...byName.keys()].filter((n) => !placed.has(`instance:${n}`) && !placed.has(`project:${n}`))
    if (orphans.length) warnings.push(`settings: option(s) ${orphans.join(', ')} are on no settings page (only the API and separe.config set them)`)
  }
  return { errors, warnings }
}

const resolvePage = (p: SettingsPage): ResolvedSettingsPage => {
  const { fields, preview, ...rest } = clone(p) as Omit<SettingsPage, 'preview'> & { preview?: SettingsPreview | true }
  return { ...rest, ...(preview ? { preview: preview === true ? {} : preview } : {}), sections: fields ? [{ fields }] : rest.sections ?? [] }
}

/**
 * The settings pages of a plugin: the declared ones (sorted by `order`, then declaration), or for a plugin that declares
 * none but has options, one generated "Settings" page per scope with the options whose home is there (instance: the
 * `instanceOnlyOptions`; project: the rest).
 */
export function settingsPagesOf(declared: SettingsPage[] | undefined | null, options: FieldDef[], instanceOnly: string[]): ResolvedSettingsPage[] {
  if (Array.isArray(declared)) {
    // A declaration with mistakes is refused at load (checkSettings); catalog listings of unloaded plugins skip bad pages.
    return declared.filter((p) => isObj(p) && typeof p.id === 'string' && (p.scope === 'instance' || p.scope === 'project') && (Array.isArray(p.fields) || Array.isArray(p.sections) || typeof p.component === 'string'))
      .map((p, i) => ({ p, i })).sort((a, b) => (a.p.order ?? a.i) - (b.p.order ?? b.i) || a.i - b.i).map(({ p }) => resolvePage(p))
  }
  const out: ResolvedSettingsPage[] = []
  const inst = options.filter((f) => instanceOnly.includes(f.name) && !usesMedia(f)).map((f) => f.name)
  const proj = options.filter((f) => !instanceOnly.includes(f.name)).map((f) => f.name)
  if (inst.length) out.push({ id: 'general', title: 'Settings', scope: 'instance', sections: [{ fields: inst }], generated: true })
  if (proj.length) out.push({ id: 'general', title: 'Settings', scope: 'project', sections: [{ fields: proj }], generated: true })
  return out
}

/** The option names a page shows. */
export const pageFields = (p: ResolvedSettingsPage): string[] => p.sections.flatMap((s) => s.fields)

/** A page's fields from the options schema, in page order (plus the per-site values of its perSite fields, in a project with sites). */
export function pageSchema(p: ResolvedSettingsPage, options: FieldDef[], siteIds: string[] = []): FieldDef[] {
  const byName = new Map(options.map((f) => [f.name, f]))
  const fields = pageFields(p).map((n) => byName.get(n)).filter((f): f is FieldDef => !!f)
  return p.scope === 'project' ? withSiteOptions(fields, siteIds) : fields
}

/** The perSite fields of a page (their per-site values travel in the generated `sites` option). */
export const pagePerSite = (p: ResolvedSettingsPage, options: FieldDef[]): string[] => {
  const names = new Set(pageFields(p))
  return perSiteFields(options).map((f) => f.name).filter((n) => names.has(n))
}

/**
 * Merge a page's per-site values into the stored `sites` list: for each site, the page's perSite fields come from
 * `incoming` (absent: removed), the other perSite fields are kept. Entries left with only `site` are dropped.
 */
export function mergeSiteEntries(current: unknown, incoming: unknown, pageKeys: string[]): Obj[] {
  const cur = Array.isArray(current) ? current.filter(isObj) as Obj[] : []
  const inc = Array.isArray(incoming) ? incoming.filter(isObj) as Obj[] : []
  const sites = [...new Set([...cur.map((e) => e.site), ...inc.map((e) => e.site)].filter((s): s is string => typeof s === 'string'))]
  const out: Obj[] = []
  for (const site of sites) {
    const base = { ...(cur.find((e) => e.site === site) ?? { site }) }
    for (const k of pageKeys) delete base[k]
    const add = inc.find((e) => e.site === site)
    if (add) for (const k of pageKeys) if (add[k] !== undefined && add[k] !== null && add[k] !== '') base[k] = clone(add[k])
    if (Object.keys(base).some((k) => k !== 'site')) out.push(base)
  }
  // Entries the person added for a site id that is not valid stay, so validation reports them.
  for (const e of inc) if (typeof e.site !== 'string') out.push(clone(e))
  return out
}

/** The per-site entries restricted to a page's perSite fields (what the page form shows). */
export function pageSiteEntries(current: unknown, pageKeys: string[]): Obj[] {
  const cur = Array.isArray(current) ? current.filter(isObj) as Obj[] : []
  return cur.map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => k === 'site' || pageKeys.includes(k)))).filter((e) => Object.keys(e).length > 1)
}

// ------------------------------------------------------------------------------------------------ presentation hints

/** The widgets a settings form offers for `options.widget` (beyond the field type's own input). */
export const SETTINGS_WIDGETS = ['font', 'documentTypes', 'datasets'] as const
const LAYOUTS = new Set(['cards', 'segmented', 'radio', 'dropdown', 'tags', 'grid', 'switch', 'checkbox'])
const HINT_STRINGS = ['unit', 'example', 'recommended', 'details', 'effect', 'docsAnchor'] as const
const ANCHOR = /^[a-z0-9][a-z0-9-]{0,99}$/
const PREVIEW_SRC = /^(https:\/\/|data:image\/|[A-Za-z0-9_][A-Za-z0-9_./-]*$)/

/**
 * Presentation hints of top-level option fields (`options.*`) for the settings form. Problems are warnings: the form
 * ignores a hint it cannot use (docs/reference/plugin-api/options-and-hooks.md#field-hints).
 */
export function checkFieldHints(options: FieldDef[] | null | undefined): string[] {
  const out: string[] = []
  for (const f of options ?? []) {
    const o = f.options as Record<string, unknown> | undefined
    if (!isObj(o)) continue
    const at = `options.${f.name}`
    for (const k of HINT_STRINGS) if (o[k] !== undefined && typeof o[k] !== 'string' && !(k === 'recommended' && typeof o[k] === 'number')) out.push(`${at}: options.${k} must be a string`)
    if (typeof o.docsAnchor === 'string' && !ANCHOR.test(o.docsAnchor)) out.push(`${at}: options.docsAnchor must be a heading anchor of the plugin's guide, e.g. "title-length"`)
    for (const k of ['advanced', 'slider', 'allowOther'] as const) if (o[k] !== undefined && typeof o[k] !== 'boolean') out.push(`${at}: options.${k} must be true or false`)
    if (o.slider === true && f.type !== 'number') out.push(`${at}: options.slider is for number options`)
    if (o.step !== undefined && (typeof o.step !== 'number' || !(o.step > 0))) out.push(`${at}: options.step must be a positive number`)
    if (o.layout !== undefined && (typeof o.layout !== 'string' || !LAYOUTS.has(o.layout))) out.push(`${at}: options.layout "${String(o.layout)}" is not one the form knows (cards, segmented, radio, dropdown, tags)`)
    if (o.widget !== undefined && !(SETTINGS_WIDGETS as readonly unknown[]).includes(o.widget)) out.push(`${at}: options.widget must be one of ${SETTINGS_WIDGETS.join(', ')}`)
    if ((o.widget === 'documentTypes' || o.widget === 'datasets') && !(f.type === 'array' && (f.of ?? []).every((m) => m.type === 'string'))) out.push(`${at}: options.widget "${String(o.widget)}" is for arrays of strings`)
    if (o.widget === 'font' && f.type !== 'string') out.push(`${at}: options.widget "font" is for string options`)
    for (const key of ['list', 'suggestions'] as const) {
      if (!Array.isArray(o[key])) continue
      (o[key] as unknown[]).forEach((c, i) => {
        if (!isObj(c)) return
        for (const k of ['title', 'description', 'preview'] as const) if (c[k] !== undefined && typeof c[k] !== 'string') out.push(`${at}: options.${key}[${i}].${k} must be a string`)
        if (typeof c.preview === 'string' && (!PREVIEW_SRC.test(c.preview) || c.preview.split('/').includes('..'))) out.push(`${at}: options.${key}[${i}].preview must be a path in the plugin's Studio folder ("previews/standard.svg"), an https URL or a data:image URL`)
      })
    }
  }
  return out
}

/** The manifest's `about`: what a plugin's settings screens say first. */
export interface PluginAbout {
  /** One or two plain sentences: what the plugin does. */
  summary?: string
  /** Where its results show up ("The SEO tab in the editor", "sitemap.xml"). */
  results?: string[]
  /** What instance admins set on the server-wide pages (Server admin › Plugin settings): keys, providers, server limits. */
  instance?: string
  /** What people usually set per project (Settings › Plugin settings). */
  project?: string
  /** The plugin's page in Separe's Help, e.g. "guides/seo" (first-party plugins; others link `docs`). */
  guide?: string
}
const ABOUT_KEYS = new Set(['summary', 'results', 'instance', 'project', 'guide'])
const GUIDE = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/

/** Check `about`: errors for wrong types, warnings for unknown keys. */
export function checkAbout(about: unknown): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (about === undefined) return { errors, warnings }
  if (!isObj(about)) return { errors: ['about must be an object: { summary, results, instance, project, guide }'], warnings }
  for (const k of ['summary', 'instance', 'project'] as const) if (about[k] !== undefined && (typeof about[k] !== 'string' || (about[k] as string).length > 400)) errors.push(`about.${k} must be a text of up to 400 characters`)
  if (about.results !== undefined && (!Array.isArray(about.results) || about.results.length > 8 || about.results.some((r) => typeof r !== 'string' || r.length > 120))) errors.push('about.results must be a list of up to 8 short texts (where the plugin\'s results show up)')
  if (about.guide !== undefined && (typeof about.guide !== 'string' || !GUIDE.test(about.guide))) errors.push('about.guide must be the path of a Help page without .md, e.g. "guides/seo"')
  const extra = Object.keys(about).filter((k) => !ABOUT_KEYS.has(k))
  if (extra.length) warnings.push(`about: unknown key(s) ${extra.join(', ')}`)
  return { errors, warnings }
}

/** The plugin's `about` (the definition's wins over the manifest's), cleaned for the API; null when there is none. */
export function aboutOf(def: { about?: unknown } | null | undefined, manifest: { about?: unknown } | null | undefined): PluginAbout | null {
  const a = def?.about ?? manifest?.about
  if (!isObj(a) || checkAbout(a).errors.length) return null
  const out: PluginAbout = {}
  for (const k of ['summary', 'instance', 'project', 'guide'] as const) if (typeof a[k] === 'string' && a[k]) out[k] = a[k] as string
  if (Array.isArray(a.results) && a.results.length) out.results = [...a.results] as string[]
  return out
}
