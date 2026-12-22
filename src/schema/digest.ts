// Compact, agent-readable descriptions of a project's content model (MCP instructions + llms.txt).
import { translateModes } from './i18n.ts' // TES-247
import { requiresHumanReview } from '../ai/provenance.ts' // TES-560
import type { FieldDef, MemberDef, Rule, SchemaDefinition, TypeDef } from './types.ts'
import { skillsLlms } from '../skills/index.ts' // TES-270
import type { SchemaIndex } from './builtins.ts'
import type { Project, ProjectSettings } from '../store/types.ts'
import { pageBuilderLlms, pageBuilderRule } from './pagebuilder.ts'
import { memberUsages } from './members.ts' // 2026-11-22
import { fieldTypeIn, type FieldTypeDef } from './fields/index.ts' // WS-L
import { isCondition, type Condition } from './fields/shared/conditions.ts'
import { commentsEnabled, publishDates, schedulingEnabled } from './dates.ts' // 0.29; TES-521: comments
import { embargoField } from '../content/embargo.ts' // TES-559
import { featuredImageField } from './featured.ts' // 0.43 (TES-413)
import { correctionsField } from './corrections.ts' // TES-567
import { editorOptions } from '../editor/expand.ts' // 0.54 (TES-443)
import { primaryFields } from './primary.ts' // 0.44 (TES-424)
import { bylineField } from './byline.ts' // TES-569
import { isPrivateField, privateFieldNames } from './private-fields.ts' // TES-858

const rules = (f: FieldDef | MemberDef): Rule[] => {
  const v = f.validation
  return (v == null ? [] : Array.isArray(v) ? v : [v]).filter((r): r is Rule => !('expr' in r))
}

/** Object types of the schema being described (they win over registry types of the same name). */
let objectNames = new Set<string>()

/** Compact notation of a field's type for the digest (WS-L: from the field type registry). */
export function describeFieldType(f: FieldDef | MemberDef): string {
  const def = fieldTypeIn(f.type, (n) => objectNames.has(n))
  return def?.describe ? def.describe(f, { describe: describeFieldType }) : f.type
}

/** WS-L: a condition in one short line, e.g. `hasCta==true && kind in [a,b]`. */
function describeCondition(c: Condition | undefined, depth = 0): string {
  if (!c || typeof c !== 'object' || depth > 4) return ''
  if ('all' in c) return c.all.map((x) => describeCondition(x, depth + 1)).join(' && ')
  if ('any' in c) return c.any.map((x) => { const t = describeCondition(x, depth + 1); return 'all' in (x as object) ? `(${t})` : t }).join(' || ')
  if ('not' in c) return `!(${describeCondition(c.not, depth + 1)})`
  const v = c.op === 'empty' || c.op === 'notEmpty' ? '' : ` ${JSON.stringify(c.value)}`
  return `${c.field} ${c.op}${v}`
}

export function describeField(f: FieldDef): string {
  const rs = rules(f)
  let s = `${f.name}:${describeFieldType(f)}`
  if (f.localized) s += '[L]'
  if (rs.some((r) => r.required === true && (r.level ?? 'error') === 'error')) s += '*'
  const max = rs.find((r) => r.max !== undefined && (r.level ?? 'error') === 'error')?.max
  const min = rs.find((r) => r.min !== undefined && (r.level ?? 'error') === 'error')?.min
  if (min !== undefined) s += ` ≥${min}`
  if (max !== undefined) s += ` ≤${max}`
  if (f.type === 'slug' && f.options?.source) s += ` ←${f.options.source}`
  // WS-L, TES-517 C8: conditional fields (not validated while hidden; required while the condition holds).
  if (isCondition(f.hidden)) s += ` [hidden if ${describeCondition(f.hidden).slice(0, 80)}]`
  const when = rs.find((r) => isCondition(r.required))?.required
  if (isCondition(when)) s += ` [*if ${describeCondition(when).slice(0, 80)}]`
  if (f.description && f.type !== 'message') s += ` (${f.description.slice(0, 120)})`
  return s
}

/** WS-L: field types used anywhere in a schema (as written), in registry order. */
function fieldTypesUsed(def: SchemaDefinition): FieldTypeDef[] {
  const used = new Set<string>()
  const walk = (fields: (FieldDef | MemberDef)[] | undefined, depth: number) => {
    if (!Array.isArray(fields) || depth > 8) return
    for (const f of fields) {
      if (!f || typeof f !== 'object') continue
      used.add(f.type)
      if (Array.isArray(f.fields) && f.fields.every((x) => typeof x === 'object')) walk(f.fields, depth + 1)
      walk(f.of, depth + 1)
    }
  }
  for (const t of def.types) walk(t.fields, 0)
  const objects = new Set(def.types.filter((t) => t.type === 'object').map((t) => t.name))
  return [...used].map((n) => fieldTypeIn(n, (x) => objects.has(x))).filter((d): d is FieldTypeDef => !!d)
}

/** Types whose value shape the general rules already explain. */
const PLAIN = new Set(['string', 'text', 'number', 'boolean', 'email', 'url', 'slug', 'date', 'datetime', 'reference', 'image', 'file', 'block', 'array', 'object', 'json', 'message'])

/** WS-L: one "how to write it" line per non-trivial field type the schema uses. */
function valueShapes(def: SchemaDefinition, withGroq = false): string[] {
  return fieldTypesUsed(def).filter((t) => !PLAIN.has(t.name)).map((t) => {
    const hint = t.agentHint({ name: 'example', type: t.name })
    return `- ${t.name}: ${hint}${withGroq && t.groq ? ` · GROQ: ${t.groq}` : ''}`
  })
}

interface DigestContext {
  dataset: string
  locales: string[]
  defaultLocale: string
  counts?: Record<string, number>
  /** WS-C: project sites and locale fallbacks */
  sites?: { id: string; name: string; url?: string; locales?: string[] }[]
  fallbacks?: Record<string, string[]>
  /** WS-K: URL rules (routed types and their patterns), from routingDigest(). */
  routing?: string[]
  /** TES-521: the comments part is on: types with comments (all but forms, unless options.comments: false) are marked with the comment tools. */
  comments?: boolean
}

/** WS-C: digest context fields derived from project settings. */
export const i18nDigest = (s: Partial<Pick<ProjectSettings, 'sites' | 'i18n'>>): Pick<DigestContext, 'sites' | 'fallbacks' | 'routing'> => ({
  sites: s.sites?.map((x) => ({ id: x.id, name: x.name, url: x.url, locales: x.i18n?.languages })), fallbacks: s.i18n?.fallbacks, routing: routingDigest(s.i18n),
})

type DigestSettings = Pick<ProjectSettings, 'defaultDataset' | 'sites' | 'i18n'>

/** The digest context of a project (MCP instructions and prompts, describe_project, llms.txt): always with sites, fallbacks and URL rules. */
export function digestContext(s: DigestSettings, opts: { dataset?: string; counts?: Record<string, number> } = {}): DigestContext {
  return {
    dataset: opts.dataset ?? s.defaultDataset, locales: s.i18n.languages.map((l) => l.id), defaultLocale: s.i18n.defaultLanguage,
    ...(opts.counts ? { counts: opts.counts } : {}), ...i18nDigest(s),
  }
}

/** The llms.txt context of a project: its digest context plus ids, the base URL and the datasets. */
export function guideContext(project: Pick<Project, 'id' | 'name' | 'settings'>, baseUrl: string, datasets: { name: string; visibility: string }[], opts: { dataset?: string; mediaUrl?: string; projectHost?: string } = {}) {
  return { projectId: project.id, projectName: project.name, baseUrl, mediaUrl: opts.mediaUrl, projectHost: opts.projectHost, datasets, ...digestContext(project.settings, opts) }
}

/** WS-K: the subset of settings.i18n the digest describes. */
interface RoutingDigestInput { defaultLanguage: string; routing: { strategy: string }; languages: { id: string; enabled: boolean }[]; permalinks: Record<string, { pattern: string; localized?: Record<string, string> }> }

/** WS-K: one line per routed type (patterns per language) plus how to link internally. Empty when nothing is routed. */
function routingDigest(i18n: RoutingDigestInput | undefined): string[] | undefined {
  const routed = Object.entries(i18n?.permalinks ?? {})
  if (!i18n || !routed.length) return undefined
  const langs = i18n.languages.filter((l) => l.enabled).map((l) => l.id)
  return [
    `URLs (strategy ${i18n.routing.strategy}, default ${i18n.defaultLanguage}; the language prefix is added by the strategy): ` +
      routed.map(([t, p]) => `${t} ${p.pattern}${Object.entries(p.localized ?? {}).filter(([l]) => langs.includes(l)).map(([l, x]) => ` (${l}: ${x})`).join('')}`).join('; ') + '.',
    'Internal links: never build URLs by hand; project "href": separe::url(link.internal->, $lang) (null when the target has no URL in that language), or call get_document_urls / resolve_route.',
  ]
}

/** ~4 KB schema digest embedded in MCP tool descriptions and initialize.instructions. */
export function schemaDigest(schema: SchemaIndex, ctx: DigestContext, budget = 4000): string {
  const locs = ctx.locales.map((l) => (l === ctx.defaultLocale ? `${l}*` : l)).join(', ')
  const head = `Types (dataset ${ctx.dataset}; locales ${locs}):`
  // Taxonomy types as written (their built-in term fields are summarized); the others expanded, so term references show as term→x.
  const expanded = new Map(schema.expanded.types.map((t) => [t.name, t]))
  const written = { types: schema.def.types.map((t) => (t.taxonomy ? t : expanded.get(t.name) ?? t)) }
  objectNames = new Set(schema.def.types.filter((t) => t.type === 'object').map((t) => t.name))
  const lines = written.types.map((t) => typeLine(t, ctx.counts?.[t.name], schema.get(t.name)?.form?.statuses, !!ctx.comments) + pluginNote(t, schema.def))
  const rulesText = [
    'Rules: create/edit writes drafts ("drafts.<id>"); publish makes them live (needs content:publish).',
    'References: {"_type":"reference","_ref":"<published id>"}; an array of references lists each document once. Array items of objects need "_type" (\_key is auto-filled).',
    'Rich text is Portable Text: [{"_type":"block","style":"normal","children":[{"_type":"span","text":"..."}]}] (markdown strings are converted automatically: "- [ ] task" / "- [x] done" are to-do items; where a field holds them, "---" is a divider, "> [!NOTE]" (INFO, SUCCESS, WARNING) a callout, <details><summary>Title</summary>…</details> a toggle and "[TOC]" a table of contents).',
    'Localized fields ([L]) store {"<locale>": value}. Images: call upload_asset first and use the returned "imageValue"; an empty alt inherits the asset\'s alt text (set it once with update_assets), a non-empty alt overrides it. * = required.',
    ...(ctx.comments ? ['Comments (list_comments, add_comment): on every document type except forms and those marked [no comments].'] : []),
  ]
  if (schema.def.types.some((t) => t.taxonomy)) {
    rulesText.push('Taxonomies (code lists) hold terms with built-in title, slug, code, description, parent (hierarchical), order. term→x fields (references to a taxonomy) accept a term id, slug or code (normalized to references); list_terms shows the tree; separe::descendants($id) includes child terms in filters.')
  }
  if (schema.def.types.some((t) => t.tree && !t.taxonomy)) { // 0.37 (K1)
    rulesText.push('Page trees ([tree]) nest pages: built-in parent (reference to the same type; null = top level) and order (siblings, lower first). Cycles and maxDepth are refused; a page with child pages cannot be deleted until they move (move_page). Children: *[_type == "<type>" && parent._ref == $id] | order(order asc); breadcrumb: separe::ancestors($id); get_page_tree / get_document { format: "text" } browse them and search_documents { knowledge: true } searches them.')
  }
  if (schema.expanded.types.some((t) => featuredImageField(t))) { // 0.43 (TES-413)
    rulesText.push('[featured image: f] is the document\'s presentation image (an image field; set it like any image): the Studio shows it in lists and references, and the SEO plugin uses it as the share image when seo.ogImage is empty.')
  }
  rulesText.push(...editorRules(schema.expanded.types)) // 0.54 (TES-443, TES-449)
  if (schema.expanded.types.some((t) => t.type === 'document' && bylineField(t))) { // TES-569
    rulesText.push('[byline: f] is who wrote the document: people with roles in display order (the first author is the lead author). Write [{"person":"<id>","role":"author"|"photos"|"editing"|"contributor"}] or a list of ids (authors); each person once per role. SEO and GEO JSON-LD, feeds and author archives read it. An author\'s documents: *[references($id) && $id in f[role == "author"].person._ref].')
  }
  const logs = schema.expanded.types.flatMap((t) => { const f = correctionsField(t); return f ? [`${t.name}.${f}`] : [] }) // TES-567
  if (logs.length) {
    rulesText.push(`Corrections logs: ${logs.slice(0, 8).join(', ')}. Each item is { date, kind: correction|update|clarification, text }, newest first, shown to readers (and in JSON-LD as correction). After a change to a published document that readers should know about, add one with add_correction (publish: true publishes the draft with it); a typo fix needs none.`)
  }
  const primaries = schema.expanded.types.flatMap((t) => primaryFields(t).map((p) => `${t.name}.${p.field} (of ${p.array})`)) // 0.44 (TES-424)
  if (primaries.length) {
    rulesText.push(`Primary items: ${primaries.slice(0, 8).join(', ')}. The primary field is a reference to one of the list's items (WordPress's primary category): set it like any reference; a write that leaves it out uses the first item; it must stay one of the items (primary_not_in_list). Read it with e.g. primaryCategory->title; the SEO plugin uses it for breadcrumbs and articleSection, and permalinks for {category}.`)
  }
  const pb = pageBuilderRule(schema.def) // WS-G
  if (pb) rulesText.push(pb)
  const shapes = valueShapes(schema.def, budget > 4000) // WS-L (llms.txt also gets the GROQ notes)
  if (shapes.length) rulesText.push('Field values (loose input is normalized on write):', ...shapes)
  if (schema.expanded.types.some((t) => t.type === 'document' && privateFieldNames(t).length)) { // TES-858
    rulesText.push('[private] fields are private: only people and tokens with content:private-fields read and write them; websites, viewers and anonymous readers never get them (a query treats them as absent). Without the permission, leave them out of writes: their stored values are kept (403 private_field_forbidden on a change).')
  }
  if (schema.def.types.some((t) => /"(hidden|required)":\{/.test(JSON.stringify(t.fields ?? [])))) rulesText.push('[hidden if …] fields are hidden and not validated while the condition holds (their values are kept); [*if …] means required while it holds.')
  rulesText.push(...i18nRules(schema, ctx)) // WS-C
  if (ctx.routing) rulesText.push(...ctx.routing) // WS-K
  const text = [head, ...lines, ...rulesText].join('\n')
  if (text.length <= budget) return text
  // 0.121: over the budget, shorter type lines keep every type listed with its fields: brief lines (field names with
  // their type, no descriptions), then field names only. Plugin types are listed by name. The type lines get what the
  // rules leave of the budget, at least TYPES_MIN characters.
  const room = Math.max(budget - head.length - rulesText.join('\n').length - 2, TYPES_MIN)
  const own = written.types.filter((t) => !t.plugin)
  const plugins = pluginTypesLine(written.types)
  for (const brief of [true, false]) {
    const short = [...shortTypeLines(own, ctx.counts, brief), ...plugins]
    if (short.join('\n').length <= room) return [head, ...short, ...rulesText].join('\n')
  }
  return [head, `- ${schema.def.types.map((t) => t.name).join(', ')} (get_schema: every type with its fields)`, ...rulesText].join('\n')
}

/** The least room the type lines of a shortened digest get, however long the rules are. */
const TYPES_MIN = 1500

/** 0.121 (SIZE-1): the most the short digest of the MCP server instructions takes. */
export const INSTRUCTIONS_DIGEST_MAX = 1800

/**
 * 0.121 (SIZE-1): the content model in the MCP server instructions, which clients cut at 4,096 characters: the
 * project's own document types with their flags and counts, the write rules every first call needs, and where the
 * rest is (get_schema: every type with its fields, the page builder, field values, sites and URLs). At most
 * INSTRUCTIONS_DIGEST_MAX characters; the type list shortens to a count past it.
 */
export function instructionsDigest(schema: SchemaIndex, ctx: DigestContext): string {
  const locs = ctx.locales.map((l) => (l === ctx.defaultLocale ? `${l}*` : l)).join(', ')
  const docs = schema.def.types.filter((t) => t.type === 'document' && !t.plugin)
  const flag = (t: TypeDef) => `${t.taxonomy ? ' (taxonomy)' : ''}${t.singleton ? ' (singleton)' : ''}${t.tree ? ' [tree]' : ''}${t.i18n === 'document' ? ' [doc-i18n]' : ''}${editorOptions(schema.get(t.name) ?? t)?.mode === 'document' ? ' [document-mode]' : ''}${(t as { form?: { enabled?: boolean } }).form?.enabled ? ' (form)' : t.visibility === 'private' ? ' (private)' : ''}`
  const count = (t: TypeDef) => (ctx.counts?.[t.name] !== undefined ? ` ${ctx.counts[t.name]}` : '')
  const others = schema.def.types.length - docs.length
  const tail = others ? `; ${others} object and plugin types` : ''
  const rules = [
    'Rules: create/edit write drafts ("drafts.<id>"); publish makes them live. References: {"_type":"reference","_ref":"<published id>"}. Rich text is Portable Text (Markdown strings are converted). Localized fields store {"<locale>": value}. Images: upload_asset, then its "imageValue".',
    'get_schema (compact) has every type with its fields and the rules for page builders, field values, sites and URLs; get_schema { type } one type with the value shape of each field.',
  ]
  const head = `Content model (dataset ${ctx.dataset}; locales ${locs}). Document types (with their document counts):`
  let list = docs.map((t) => `${t.name}${flag(t)}${count(t)}`).join(', ') + tail
  const room = INSTRUCTIONS_DIGEST_MAX - head.length - rules.join('\n').length - 3
  if (list.length > room) list = `${docs.length} document types${tail} (get_schema lists them)`
  return [head, list, ...rules].join('\n')
}

/**
 * 0.121: short type lines of a digest over its budget. brief: document types with their fields as name:type (* required,
 * [L] localized, references with their targets); otherwise field names only. Object types share one line.
 */
function shortTypeLines(types: TypeDef[], counts: Record<string, number> | undefined, brief: boolean): string[] {
  const field = (f: FieldDef): string => {
    const req = rules(f).some((r) => r.required === true && (r.level ?? 'error') === 'error') ? '*' : ''
    if (!brief) return `${f.name}${req}`
    const to = (x: FieldDef | MemberDef) => (x.to ?? []).map((r) => r.type).join('|')
    const kind = f.type === 'reference' ? `→${to(f)}` : f.type === 'array' && f.of?.length && f.of.every((m) => m.type === 'reference') ? `[]→${f.of.map(to).join('|')}` : f.type === 'array' ? `[]${f.of?.some((m) => m.type === 'block') ? 'portable text' : (f.of ?? []).map((m) => m.name ?? m.type).slice(0, 4).join('|')}` : f.type
    return `${f.name}:${kind}${f.localized ? '[L]' : ''}${req}`
  }
  const docs = types.filter((t) => t.type === 'document').map((t) => {
    const flags = `${t.taxonomy ? ' (taxonomy)' : ''}${t.singleton ? ' (singleton)' : ''}${t.tree ? ' [tree]' : ''}${t.i18n === 'document' ? ' [doc-i18n]' : ''}${t.form?.enabled ? ' (form)' : t.visibility === 'private' ? ' (private)' : ''}`
    const n = counts?.[t.name]
    return `- ${t.name}${flags}${n !== undefined ? ` [${n} ${t.taxonomy ? 'terms' : 'docs'}]` : ''}: ${t.fields.map((f) => field(f) + (isPrivateField(t, f) ? '[private]' : '')).join(', ')}`
  })
  const objects = types.filter((t) => t.type === 'object')
  if (!objects.length) return docs
  return [...docs, brief ? `- Object types: ${objects.map((t) => `${t.name} (${t.fields.map(field).join(', ')})`).join('; ')}` : `- Object types: ${objects.map((t) => t.name).join(', ')}`]
}

/** 0.121: the plugins' types of a shortened digest, by plugin. */
function pluginTypesLine(types: TypeDef[]): string[] {
  const by = new Map<string, string[]>()
  for (const t of types) if (t.plugin) by.set(t.plugin, [...(by.get(t.plugin) ?? []), t.name])
  return by.size ? [`- Plugin types (get_schema { type } for their fields): ${[...by].map(([p, names]) => `${p}: ${names.join(', ')}`).join('; ')}`] : []
}

/**
 * 2026-11-22: a plugin's object type (a block or a section) says where it is used, or how to make it usable: the
 * editor only offers it in fields that list it.
 */
function pluginNote(t: TypeDef, def: SchemaDefinition): string {
  if (t.type !== 'object' || !t.plugin) return ''
  const used = memberUsages(def, t.name).map((u) => `${u.type}.${u.field}`)
  return used.length ? ` [plugin ${t.plugin}; in ${used.slice(0, 6).join(', ')}]` : ` [plugin ${t.plugin}; in no field yet: add_field_member]`
}

function typeLine(t: TypeDef, count?: number, statuses?: { value: string }[], comments = false): string {
  if (t.taxonomy) { // WS-H
    const kind = t.taxonomy.hierarchical ? `hierarchical taxonomy${t.taxonomy.maxDepth ? ` ≤${t.taxonomy.maxDepth} levels` : ''}` : 'flat taxonomy / code list'
    const extra = (t.fields ?? []).map(describeField)
    return `- ${t.name}${t.title ? ` "${t.title}"` : ''} (${kind})${count !== undefined ? ` [${count} terms]` : ''}:${t.description ? ` ${t.description.slice(0, 160)}` : ''} | title*, slug, code, description${t.taxonomy.hierarchical ? `, parent:term→${t.name}` : ''}, order${extra.length ? ` · ${extra.join(' · ')}` : ''}`
  }
  const singleton = t.singleton === 'perSite' ? ` (singleton per site, id "${t.name}--<site>")` : t.singleton ? ` (singleton, id "${t.name}")` : ''
  const flags = `${t.tree ? ` [tree${t.tree.maxDepth ? ` ≤${t.tree.maxDepth} levels` : ''}]` : ''}${t.siteScoped ? ' [sites]' : ''}${t.i18n === 'document' ? ' [doc-i18n]' : ''}${featuredFlag(t)}${bylineFlag(t)}${editorOptions(t)?.mode === 'document' ? ' [document-mode]' : ''}${datesFlag(t)}${comments && t.type === 'document' && !(t as { form?: unknown }).form && !t.name.startsWith('separe.') && !commentsEnabled(t) ? ' [no comments]' : ''}` // 0.37 (K1): page trees // WS-C; 0.29: publishing dates, scheduling
  // WS-I: private types and forms are marked so agents treat their content as personal data.
  // TES-455: per-document visibility: each document is public or private (`_visibility`), the type's visibility is the default.
  const privacy = `${t.perDocumentVisibility === true ? ` (per-document visibility: _visibility public|private, default ${t.visibility === 'private' ? 'private' : 'public'}${t.tree ? '; pages without their own inherit from their parent pages' : ''})` : t.visibility === 'private' ? ' (private: never public)' : ''}${t.form?.enabled ? ` (form; _submission.status ∈ ${(statuses ?? [{ value: 'new' }, { value: 'in_progress' }, { value: 'resolved' }, { value: 'spam' }]).map((s) => s.value).join('|')})` : ''}`
  const label = `${t.name}${t.title ? ` "${t.title}"` : ''}${t.type === 'object' ? ' (object type)' : ''}${singleton}${flags}${privacy}${count !== undefined ? ` [${count} docs]` : ''}`
  const desc = t.description ? ` ${t.description.slice(0, 160)}` : ''
  // TES-858: private fields are marked: only callers with content:private-fields read and write them.
  return `- ${label}:${desc} | ${t.fields.map((f) => describeField(f) + (t.type === 'document' && isPrivateField(t, f) ? ' [private]' : '')).join(' · ')}`
}

/** 0.54 (TES-443, TES-449): what document-mode types show where. */
function editorRules(types: TypeDef[]): string[] {
  const out: string[] = []
  const pages = types.map((t) => [t, editorOptions(t)] as const).filter(([, r]) => r?.mode === 'document')
  if (pages.length) {
    const desc = pages.slice(0, 8).map(([t, r]) => `${t.name} (title=${r!.title ?? '–'}, body=${r!.body ?? '–'}, properties: ${r!.properties.join(', ') || '–'}${(['icon', 'cover'] as const).filter((k) => r![k]).map((k) => `, ${k}`).join('')})`).join('; ')
    out.push(`[document-mode] types are Notion-style pages: the Studio shows the icon (an emoji string), the cover (an image), the title field as a large heading, the listed fields as properties and the body full width. Write them like any document. ${desc}. Saved table and board views of a type: list_views / query_view (rows with the view's columns, filters, sort and groups), upsert_view, delete_view.`)
  }
  // The article layout and panels change only where the Studio shows fields; documents are written as always.
  const laid = types.map((t) => [t, editorOptions(t)] as const).filter(([, r]) => r && (r.mode === 'article' || r.panels?.length))
  if (laid.length) {
    const desc = laid.slice(0, 8).map(([t, r]) => `${t.name} (${r!.mode}${r!.mode === 'article' ? `: title=${r!.title ?? '–'}, lead=${r!.lead ?? '–'}, body=${r!.body ?? '–'}, image=${r!.image ?? '–'}` : ''}; panels: ${(r!.panels ?? []).map((p) => `${p.name} [${p.position}] ${p.fields.join('/')}`).join(', ') || '–'})`).join('; ')
    out.push(`Editor layout: in the Studio, "article" types show the title, lead and body as a writing canvas and the other fields in panels (sidebar or below); "form" types with panels group fields the same way. Write them like any document; editor.panels in upsert_type changes the layout. ${desc}.`)
  }
  return out
}

/** TES-569: " [byline: byline]" (the type's byline field, options.byline or its first one). */
function bylineFlag(t: TypeDef): string {
  const f = t.type === 'document' ? bylineField(t) : undefined
  return f ? ` [byline: ${f.name}]` : ''
}

/** 0.43 (TES-413): " [featured image: mainImage]". */
function featuredFlag(t: TypeDef): string {
  const f = featuredImageField(t)
  return f ? ` [featured image: ${f}]` : ''
}

/** 0.29: " [dates: published=publishedAt (set on first publish), updated=updatedAt (set on publish unless minorChange)] [no scheduling]". */
function datesFlag(t: TypeDef): string {
  const d = publishDates(t)
  const parts = [d.published && `published=${d.published.name} (set on first publish)`, d.updated && `updated=${d.updated.name} (set on publish unless minorChange)`,
    d.planned && `planned=${d.planned.name} (when a draft is planned; the calendar reads it)`].filter(Boolean)
  const embargo = embargoField(t) // TES-559
  return `${parts.length ? ` [dates: ${parts.join(', ')}]` : ''}${schedulingEnabled(t) ? '' : ' [no scheduling]'}${embargo ? ` [embargo: ${embargo.name} (not published before this time)]` : ''}`
}

/** WS-C: rules agents need for sites and document-level translations (only when the schema uses them). */
function i18nRules(schema: SchemaIndex, ctx: DigestContext): string[] {
  const out: string[] = []
  const types = schema.documentTypes()
  const scoped = types.filter((t) => t.siteScoped || t.singleton === 'perSite')
  const docI18n = types.filter((t) => t.i18n === 'document')
  if (ctx.sites?.length) {
    out.push(`Sites: ${ctx.sites.map((s) => `${s.id}${s.locales?.length ? ` (${s.locales.join('/')})` : ''}`).join(', ')}. ` +
      (scoped.length ? `[sites] types carry "_sites": ["<site id>", ...] (default: all sites); query one site with *[_type == "x" && $site in _sites].` : ''))
    const perSite = types.filter((t) => t.singleton === 'perSite')
    if (perSite.length) out.push(`Per-site singletons (${perSite.map((t) => t.name).join(', ')}): create with {"site": "<site id>"}; id is "<type>--<site id>".`)
  }
  // TES-560: types that publish AI-written content only after a person reviewed it.
  const reviewed = types.filter((t) => requiresHumanReview(t))
  // TES-559: types whose documents are not published before their embargo time.
  const embargoes = types.filter((t) => embargoField(t))
  if (embargoes.length) {
    const t = embargoes[0], f = embargoField(t)!.name
    out.push(`Embargo (${embargoes.map((x) => `${x.name}.${embargoField(x)!.name}`).join(', ')}): a document whose embargo time is in the future cannot be published before then (409 embargoed on every publish path, with details.until). ` +
      `Schedule the publish at or after it (schedule_document { documentId, at: <the embargo time> }). List embargoed documents: query *[_type == "${t.name}" && ${f} > now()]{_id, title, ${f}} with perspective "drafts".`)
  }
  if (reviewed.length) out.push(`AI review (${reviewed.map((t) => t.name).join(', ')}): what you write there is published only after a person reviews it (409 human_review_required until then). Write drafts; a person reviews and publishes them (the Inbox).`)
  if (docI18n.length) {
    out.push(`[doc-i18n] types (${docI18n.map((t) => t.name).join(', ')}) keep one document per language: "_lang": "<locale>" (default ${ctx.defaultLocale}); ` +
      'translations set "_translationOf": "<source base id>". Create one with the translate action (run_document_actions, separe.action.document.translate; non-text fields are copied); ' +
      'read one with separe::translation(_id, $lang) and list a group with separe::translations(_id). Filter by language with _lang == $lang.')
    // TES-247: what translation does per field (options.translate); translators and translation jobs skip copy/ignore fields.
    const modes = docI18n.map((t) => {
      const m = translateModes(t, schema)
      const by = (k: string) => Object.entries(m).filter(([, v]) => v === k).map(([f]) => f)
      return `${t.name}${t.translationSync ? ' [sync]' : ''}: translate ${by('translate').join(', ') || '-'}; copy ${by('copy').join(', ') || '-'}${by('ignore').length ? `; ignore ${by('ignore').join(', ')}` : ''}`
    })
    out.push(`Field translation (options.translate): ${modes.join(' | ')}. Translate only "translate" fields; [sync] types copy "copy" fields from the source on every save (a translation opts out per field with "_syncUnlinked": ["<field>"]).`)
  }
  const fb = Object.entries(ctx.fallbacks ?? {}).filter(([, v]) => v?.length)
  if (fb.length) out.push(`Locale fallbacks for separe::locale(): ${fb.map(([k, v]) => `${k} → ${v.join(' → ')}`).join('; ')} → ${ctx.defaultLocale}.`)
  return out
}

/** Project-level llms.txt: everything an agent needs to work with this project over HTTP. */
export function llmsTxt(schema: SchemaIndex, ctx: DigestContext & { projectId: string; projectName: string; baseUrl: string; mediaUrl?: string; projectHost?: string; datasets: { name: string; visibility: string }[] }): string {
  const api = `${ctx.baseUrl}/p/${ctx.projectId}/v1`
  return `# ${ctx.projectName} (Separe project ${ctx.projectId})

> Headless content for this website. Content model below; query with GROQ-lite, write with mutations or actions.

## Datasets
${ctx.datasets.map((d) => `- ${d.name} (${d.visibility}${d.visibility === 'public' ? ': published content readable without a token' : ': token required'})`).join('\n')}

## Content model
${schemaDigest(schema, ctx, 20000)}

## Read
${ctx.projectHost ? `Project host (TES-417): ${ctx.projectHost}/<route> is the same API as ${api}/<route>, for websites and apps (token or anonymous; JS: createClient({apiHost: "${ctx.projectHost.replace(`//${ctx.projectId}.`, '//').replace(/\/v1$/, '')}", useProjectHostname: true, projectId, dataset})). Media, MCP and the Studio stay on ${ctx.baseUrl}.
` : ''}GET ${api}/data/query/<dataset>?query=<GROQ-lite>&$param=<JSON>&perspective=published|drafts|raw|release:<releaseId>
POST ${api}/data/query/<dataset>  {"query": "...", "params": {...}, "perspective": "drafts"}
Examples:
- *[_type == "post"] | order(publishedAt desc)[0...10]{_id, title, "slug": slug.current}
- *[_type == "post" && slug.current == $slug][0]{..., author->{name}, "imageUrl": separe::imageUrl(mainImage, {"w": 1200, "h": 630, "fit": "crop"})} (crop and hotspot applied; options are Sanity's image parameters: w, h, fit, fm, q, auto, dpr, blur, crop ("focalpoint" centres on the hotspot), "fp-x", "fp-y", "min-w", "max-w", "min-h", "max-h", bg, flip, or, sharp, sat, invert, pad)
- count(*[_type == "post" && references($authorId)])
- separe::locale(title, $lang) returns the localized value with fallback to ${ctx.defaultLocale}
- *[_type == "post" && count(topics[@._ref in separe::descendants($topicId)]) > 0] matches a term and all its child terms
- separe::ancestors($termId){title, "slug": slug.current} (breadcrumbs, root first) · separe::path(topic, $lang) gives "Parent / Child"
Taxonomy endpoints: GET ${api}/taxonomies/<dataset>/<taxonomy> (tree + usage; large ones: ?parent=<id> one level, ?q=<text> search) · POST …/<taxonomy>/import {csv|rows, dryRun} · POST …/<taxonomy>/merge {source, target, mode} · POST …/<taxonomy>/move {id, parent, before|after|index} · GET …/<taxonomy>/export?format=csv|json
- separe::href(link, $lang) turns a link field into its URL (internal links via the routing rules, files via their asset URL)
- separe::visible(sections) keeps array items that are not hidden ("_hidden") and inside their "_visibleFrom"/"_visibleUntil" window
Supported: filters, == != < <= > >= in match && || !, defined(), references(), count(), coalesce(), select(), order(), slices [0...10], projections {...}, -> dereference, ^ parent scope, pt::text(), lower(), upper(), now(), dateTime(), round(), math::sum/avg/min/max, array::unique/join/compact, string::split/startsWith, separe::locale(), separe::translation(id, $lang), separe::translations(id), separe::descendants/ancestors/path (taxonomies), separe::url(ref, $lang) (a document's URL path), separe::href(link, $lang) (a link field's URL), separe::imageUrl(image, {w, h, fit, fm, q, auto}) (an image URL with crop and hotspot), separe::imageAlt(image, $lang) (the field's alt, else the asset's alt text in that language), separe::videoSrc(video) / videoPoster(video, {w}) / videoTracks(video, $lang) (a video field's playable URL, poster URL and <track> list), | score(title match $q, boost(pred, 3)) then | order(_score desc), conditional projections {..., _type == "hero" => {heading}}, geo::distance/contains/intersects + geo::latLng(lat, lng), $identity (the caller's id), before()/after()/delta::changedAny/changedOnly/operation() (webhook filters only).

## Websites and apps (any framework)
Any stack can render this content: it is HTTPS + JSON. Read published content anonymously (public datasets) or with a content:read token on the server only (drafts, private datasets); never put a token in browser or app code.
JavaScript (any framework, Node, Deno, Bun, edge): package separe. createClient({apiHost, projectId, dataset}).fetch(query, params, {filterResponse: false}) → {result, cacheTags}; separe/image createImageUrlBuilder (crop, hotspot, srcset); separe/portable-text toHTML; separe/visual-editing enableVisualEditing (draft mode only); verifyPreviewSecret for draft-mode routes. Next.js adds separe/next helpers.
Caching: cache each query result under its cacheTags; a signed webhook (separe-signature: t=<unix>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>) or a live change event names the tags to drop (separe:${ctx.projectId}:type:<type>, separe:${ctx.projectId}:doc:<id>, separe:${ctx.projectId}:untyped). Every tag starts with the project (separe:${ctx.projectId}), so projects on one CDN zone never purge each other. Static sites: point a webhook at the host's deploy hook.
Draft preview: the Studio POSTs a 5-minute token as "secret" to the site's preview URL; verify it, set a signed draft cookie, then query with perspective=drafts and the server-side token, with no caching.
Guides: separe://docs/guides/frontend-integration.md, separe://docs/guides/frameworks/README.md (Next.js, Astro, SvelteKit, Nuxt, React Router, Angular, static sites, Swift, Kotlin, PHP, Python).
UI strings: GET ${api}/i18n/dictionary?locale=<lang> (resolved with fallbacks; createTranslator / getDictionary in separe). Write t('key', params, 'Default text'); missing keys register themselves in development with createMissingKeyReporter and a dictionary:register-only token (POST ${api}/i18n/dictionary/missing), or from the code with separe deploy (i18n.extract in separe.config.ts) / MCP register_dictionary_keys. Guide: separe://docs/guides/localization.md#auto-register-strings-from-your-frontend

## Forms
Submissions from website forms go into private types (never readable without a token), one type per website form. With a schema in code, define it there with defineForm({ name, fields }) and run "separe schema deploy". Otherwise create one from the site's form: POST ${ctx.baseUrl}/v1/projects/${ctx.projectId}/forms {title, fields: [{name, type: string|text|email|phone|url|number|boolean|date|select|file|reference, required?, min?, max?, pattern?, options?, to? (reference: public document type(s); the page sends the id in a hidden input), multiple?}] | html, notify?, origins?, dryRun?} → endpoint + embed snippets (MCP create_form; change with update_form; test with send_test_submission). Submit: POST ${api}/forms/<dataset>/<type> (JSON, form data or multipart; 422 validation_failed details carry field and message).

## Live changes (Server-Sent Events)
GET ${api}/data/live/<dataset>?perspective=published|drafts → text/event-stream. Events carry cache tags and ids, never content; refetch what changed.
change: {"type":"change","id":"<event id>","tags":["separe:${ctx.projectId}:type:post","separe:${ctx.projectId}:doc:<id>",...],"documentIds":["drafts.<id>"],"perspective":"published|drafts","at":"..."}
Also: welcome (first frame, lastEventId cursor), ping, restart (refetch everything; tags: ["separe:${ctx.projectId}"]), reconnect, goaway. Resume with the Last-Event-ID header or ?lastEventId=.
With a preview secret in the project, change and restart events carry "sig" (HMAC); website revalidation actions accept only signed tags (SEPARE_PREVIEW_SECRET or SEPARE_LIVE_SECRET on the site).
Agents over MCP: wait_for_changes {since?, timeoutSeconds?, types?, ids?} long-polls the same events and returns {events, cursor}; a waiting call counts against the credential's live connection cap (one wait loop per dataset).
${ctx.sites?.length ? `
## Sites
${ctx.sites.map((s) => `- ${s.id}: ${s.name}${s.url ? ` (${s.url})` : ''}${s.locales?.length ? `, locales ${s.locales.join(', ')}` : ''}`).join('\n')}
One site's content: *[_type == "post" && $site in _sites] with $site="${ctx.sites[0].id}"
` : ''}
${ctx.routing ? `## URLs
${ctx.routing.map((l) => `- ${l}`).join('\n')}
- GET ${api}/routes/<dataset>/resolve?path=/sk/clanky/ahoj&host=<host> → { status: 200 | 308 | 404, lang, type, id, canonical, alternates, switcher }
- GET ${api}/routes/<dataset>/doc/<id> → every language's URL · GET ${api}/routes/<dataset>/sitemap.xml (hreflang alternates)

` : ''}## Translations
- Field-level: localized fields store {"<locale>": value}; read with separe::locale(field, $lang).
- Document-level ([doc-i18n] types): one document per language with _lang; translations point at the source with _translationOf.
  *[_type == "post" && _lang == $lang && slug.current == $slug][0]{..., "alternates": separe::translations(_id){_lang, "slug": slug.current}}
  GET ${api}/data/translations/<dataset>?type=<type> returns the translation status matrix (missing/outdated/up-to-date).

${pageBuilderLlms(schema.def) ? pageBuilderLlms(schema.def) + '\n\n' : ''}## Write (Authorization: Bearer <token>)
POST ${api}/data/actions/<dataset> {"actions":[{"actionType":"sanity.action.document.create","attributes":{"_type":"post","title":"Hi"}}]} (Sanity's Actions API)
Action types (sanity.action.document.*): create {attributes:{_type,...}, publishedId?, ifExists?, site?}, edit {publishedId, patch:{set,unset,setIfMissing,insert,inc}}, publish {publishedId, ifDraftRevisionId?, minorChange?}, unpublish {publishedId}, discard {draftId}, delete {publishedId, force?}; Separe: separe.action.document.restore {publishedId, revision}, .translate {publishedId, lang, attributes?, copyTranslatable?}, .duplicate {publishedId, newId?, attributes?} (copies into a new draft; slugs get a suffix; not for singletons)
POST ${api}/data/mutate/<dataset>?dryRun=true {"mutations":[{"createOrReplace":{...}}, {"patch":{"id":"drafts.x","set":{"title":"Hi"}}}, {"delete":{"id":"..."}}]}
Validation errors return paths like "body[2].children[0].text" plus a keyedPath usable directly in patches.
Archived project: every write returns 409 project_archived (reads and delivery keep working). An admin unarchives it: POST ${ctx.baseUrl}/v1/projects/${ctx.projectId}/archive { "archived": false } (MCP set_project_archived { archived: false }).

## Releases and scheduled publishing
Group changes into a release, preview it with perspective=release:<releaseId>, publish all at once or at a set time. Writes need content:write; publish, schedule, revert and document schedules need content:publish.
Release and version writes are actions: POST ${api}/data/actions/<dataset> with
  {"actionType":"sanity.action.release.create","releaseId":"spring","metadata":{"title":"Spring sale","releaseType":"scheduled","intendedPublishAt":"2026-03-01T09:00:00Z"}}
  {"actionType":"sanity.action.document.edit","publishedId":"post-1","versionId":"versions.spring.post-1","patch":{"set":{"title":"Sale!"}}} (starts from the draft) · sanity.action.document.version.create {publishedId, versionId, document?|baseId?} · .version.unpublish {publishedId, versionId} · .version.discard {versionId}
  sanity.action.release.publish {releaseId} (send {"dryRun":true} first) · .schedule {releaseId, publishAt} · .unschedule · .archive · .unarchive · .delete · .edit {releaseId, patch:{set:{metadata:{...}}}} · separe.action.release.revert {releaseId} (a new release that undoes a published one)
Read: GET ${api}/releases/<dataset> · GET ${api}/releases/<dataset>/<releaseId> · …/<releaseId>/validation
One document at a time: POST ${api}/schedules/<dataset> {"documentId":"post-1","action":"publish"|"unpublish","at":"2026-03-01T09:00:00Z"} · GET ${api}/schedules/<dataset>?documentId= · DELETE ${api}/schedules/<dataset>/<scheduleId>
Read a release: *[_type == "post"] with perspective=release:<releaseId> (or the stack <releaseId>,drafts); versions keep their base _id.
Agents over MCP: create_release → add_to_release (one or many documents) → validate_release → run_document_actions [{"actionType":"sanity.action.release.publish","releaseId":"…"}] with dryRun first (or .schedule); schedule_document, list_schedules, cancel_schedule.

## Visual editing and previews
Content source maps: add resultSourceMap=true to a query → {result, resultSourceMap: {documents, paths, mappings}}: which document field each value came from (computed values are not mapped).
Stega: createClient({..., stega: {enabled: true, studioUrl}}) from separe hides that source in invisible characters inside result strings, so the Studio's Presentation tool can click-to-edit the draft-mode site. Before comparing, sorting, or putting a value into a URL, slug, class or attribute, strip it: import { stegaClean } from 'separe'; stegaClean(value). Per call: client.fetch(q, params, {stega: false}).
Where a document renders: GET ${api}/preview/<dataset>/doc/<id>?site=&lang= → {targets: [{site, lang, path, pageUrl, previewUrl}]} (drafts perspective; path null with a reason when it has no page).
Draft mode: POST ${api}/preview/<dataset>/token → {token} (5 minutes); POST it to the site's draft-mode route as "secret", never in a URL. Needs the project's preview secret (409 preview_secret_missing).
Preview not loading ("Invalid secret")? POST ${api}/preview/<dataset>/check {site?, path?} → {ok, checks: [{site, url, status, httpStatus?, message, hint?}]}: the server calls each site's draft-mode route with a fresh token.
Agents over MCP: get_document_urls {id, preview: true, site?, lang?, includeToken?} · check_preview {site?, path?} calls each site's draft-mode route and reports ok / invalid_secret / not_found / unreachable with a hint · decode_stega {text} finds the document and field behind text copied from a draft-mode page.
JavaScript sites outside Next.js: separe/preview (enableDraftMode, disableDraftMode, readDraftMode: a signed draft cookie), separe/webhooks (readWebhook: signature check and cache tags), separe/live (createQueryCache, startLive). Next.js: separe/next.

## Typed queries (TypeScript)
Website code: import { defineQuery } from 'separe'; const POSTS_QUERY = defineQuery('*[_type == "post"]{title, "slug": slug.current}'). Then npx separe typegen --url ${ctx.baseUrl} --project ${ctx.projectId} --token <content:read token> (or SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN in .env) --queries "src/**/*.{ts,tsx}" --out separe.types.ts generates the schema types plus PostsQueryResult, and client.fetch(POSTS_QUERY) returns that type.
POST ${ctx.baseUrl}/v1/projects/${ctx.projectId}/schema/typescript/queries {"queries":[{"name":"POSTS_QUERY","query":"*[_type == \\"post\\"]{title}"}]} → {queries: [{name, typeName, type, error?}]} (file: true adds typescript, the whole file). MCP: call_api with this route.

## Assets
POST ${api}/assets/images/<dataset>?filename=photo.jpg (raw bytes) | POST ${api}/assets/import/<dataset> {"url": "https://..."}
Image URLs: ${ctx.mediaUrl ?? ctx.baseUrl}/images/${ctx.projectId}/<dataset>/<sha1>-<w>x<h>.<ext>?w=800&h=600&fit=crop&fm=webp&q=75 (use the asset's url; files: …/files/<projectId>/<dataset>/<sha1>.<ext>)

## Automations
"When X happens, do Y" as JSON: one trigger and a list of steps; any value in a step's "with" may be {"expr": "<GROQ-lite>"} over $trigger, $steps.<id>, $vars, $item.
Format: GET ${ctx.baseUrl}/v1/projects/${ctx.projectId}/automations/schema.json · step and trigger types: …/automations/step-types, …/trigger-types
POST …/automations/validate {definition} · POST …/automations/dry-run {definition, sample|documentId} · PUT …/automations/<id> {definition, ifVersion} · PATCH …/automations/<id> {enabled} (needs automations:* permissions)
Agents over MCP: list_automation_step_types → upsert_automation {dryRun: true} (validation) → test_automation → upsert_automation → set_automation_enabled.
Runs: POST …/automations/<id>/run {input} (manual, mcp, schedule) · GET ${ctx.baseUrl}/v1/projects/${ctx.projectId}/automation-runs?status=failed · POST …/automation-runs/<runId>/retry · secrets: a person sets them in the Studio (Automations › Secrets)
Flow (0.10): parallel {branches: [[ids], [ids]]} · forEach with.concurrency 1-10 · waitFor {event: {type, …trigger fields}, filter with $event, timeout} · approval {title, assignees: {roles, users}, form?, timeout?} waits for a person; branch on $steps.<id>.decision == "approved".
Tasks: GET ${ctx.baseUrl}/v1/projects/${ctx.projectId}/tasks?kind=automation_step&mine=1 · POST …/tasks/decide {ids: [<id>], decision: approve|reject, comment?, input?} (answers {results: [{id, ok, task | error}]}). Agents decide only automation steps that set allowAgents (MCP: list_tasks, decide_task); otherwise tell the user a person must decide in the Studio (Inbox › All tasks).
Plugin steps: types "plugin:<plugin>/<step>" of plugins enabled in the project (listed by …/automations/step-types). Failure alerts: settings.alerts {afterFailures, notify: {roles, users}, webhook} · GET ${ctx.baseUrl}/v1/projects/${ctx.projectId}/automation-alerts · POST …/automation-alerts/<automationId>/acknowledge (MCP: list_automations shows each alert)
Example: {"id":"notify-on-publish","title":"Announce posts","trigger":{"type":"content.changed","events":["published"],"types":["post"]},"steps":[{"id":"slack","type":"http.request","with":{"url":{"secret":"SLACK_WEBHOOK_URL"},"json":{"expr":"{ \\"text\\": \\"Published: \\" + $trigger.document.title }"}}}]}

## MCP
Streamable HTTP MCP endpoint: ${ctx.baseUrl}/mcp (Authorization: Bearer <token>)

${skillsLlms(ctx.baseUrl)}`
}
