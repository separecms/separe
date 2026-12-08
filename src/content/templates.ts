// TES-482 (N1, 0.84): page and database templates, the pure part (no store, no permissions).
//
// A template is an ordinary document of its type with the system field `_template: true`. The rules every read path
// asks (src/content/visibility.ts, src/content/views.ts):
//  - a template is always private (`isPrivateDoc`), so anonymous readers, the website, sitemaps, llms.txt, feeds,
//    webhooks without private data and share images never see it;
//  - it is in no caller's view by default (queries, views, lists, the desk, page trees, search): only the templates
//    routes and tools list it, and only for principals who may write content (`content:write`), never for a read token;
//  - `_template` belongs to the document, not to a version, and never changes after the document is created: a page
//    becomes a template only as a copy (Save as template), and a template becomes a page only as a copy (New from
//    template). So no write turns public content private or the other way around.
// A tree type's template carries its child pages: they are templates too (each one hidden by the same one question),
// under the template's root page. A template's root page has no parent.
//
// Placeholders, resolved when a document is created from a template (resolvePlaceholders):
//   "@me"                     user fields (one or several) and person properties: the person who creates it
//   "@today", "@today+7d"     date and datetime fields and date properties: the day, in the project's time zone
//   "@now"                    date and datetime fields and date properties: the moment it is created
//   "$parent"                 references, lists of references and relation properties: the page it is created under
// A placeholder that has nothing to resolve to (an automation has no "@me", a top-level page no "$parent") leaves the
// value empty. Text placeholders ("{{title}}") are deliberately not part of templates: the title and any other value
// are set by whoever creates the document (the Studio's title box, `attributes` of the API and the automation step),
// which is simpler and covers what text placeholders would.
import { isObj, clone, type Obj } from '../lib/json.ts'
import type { DatasetView, Doc } from '../query/index.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { ASSET_TYPES, type SchemaIndex } from '../schema/builtins.ts'
import { isPerSite } from '../schema/i18n.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { SepareError } from '../lib/errors.ts'
import { dayStart, isRelativeDay, localToday, relativeDay } from '../views/relative.ts'

/** The system field that marks a template. */
export const TEMPLATE = '_template'
/** The system field with a template's description (the New menu shows it). Templates only. */
export const TEMPLATE_DESCRIPTION = '_templateDescription'
export const TEMPLATE_KEYS = [TEMPLATE, TEMPLATE_DESCRIPTION] as const
export const MAX_TEMPLATE_DESCRIPTION = 280
/** The most pages one template copies (its root page and every page below it). */
export const MAX_TEMPLATE_PAGES = 200

export const ME = '@me'
export const NOW = '@now'
export const PARENT = '$parent'

/** Is this document a template? */
export const isTemplate = (d: unknown): boolean => isObj(d) && d[TEMPLATE] === true

/**
 * May documents of this type have templates? Every document type except singletons (one document), form submission
 * types (their documents come from visitors), taxonomies (terms are a code list) and the built-in types.
 */
export function templatesAllowed(t: TypeDef | undefined): boolean {
  return !!t && t.type === 'document' && t.singleton !== true && !isPerSite(t) && !t.form?.enabled && !t.taxonomy && !ASSET_TYPES.has(t.name) && !t.name.startsWith('separe.')
}

/** 422 for a type that cannot have templates. */
export function noTemplates(type: string): SepareError {
  return new SepareError(422, 'templates_not_supported', `Documents of type "${type}" cannot have templates`, {
    details: { type },
    hint: 'Templates are for document types other than singletons, form submission types and taxonomies',
  })
}

/** A tree type (its templates carry their child pages). */
const isTree = (t: TypeDef | undefined) => isObj(t?.tree) && !t!.taxonomy

/**
 * A template (or a page) and the pages below it (tree types), root first, then level by level in display order. `view` is the
 * drafts perspective (what the editor shows). Only templates of the same type count; at most MAX_TEMPLATE_PAGES.
 */
export function templatePages(view: DatasetView, root: Doc, type: TypeDef | undefined, keep: (d: Doc) => boolean = () => true): Doc[] {
  const out = [root]
  if (!isTree(type)) return out
  const kids = new Map<string, Doc[]>()
  const wanted = isTemplate(root) // the pages below a template are templates, below a page pages (Save as template)
  for (const d of view.byType(root._type)) {
    if (isTemplate(d) !== wanted || !keep(d)) continue
    const p = parentOf(d)
    if (!p) continue
    let l = kids.get(p)
    if (!l) kids.set(p, (l = []))
    l.push(d)
  }
  const order = (a: Doc, b: Doc) => (typeof a.order === 'number' ? a.order : Infinity) - (typeof b.order === 'number' ? b.order : Infinity) || a._id.localeCompare(b._id)
  const seen = new Set([root._id])
  for (let i = 0; i < out.length && out.length < MAX_TEMPLATE_PAGES; i++) {
    for (const c of (kids.get(out[i]._id) ?? []).sort(order)) {
      if (seen.has(c._id) || out.length >= MAX_TEMPLATE_PAGES) continue
      seen.add(c._id)
      out.push(c)
    }
  }
  return out
}

// ------------------------------------------------------------------------------------------------ placeholders

/** What placeholders resolve to. */
export interface PlaceholderEnv {
  /** "@me": the user id of the person creating the document (null: an automation, a token for nobody). */
  me: string | null
  /** The moment of creation (ms). */
  now: number
  /** The project's time zone ("@today"). */
  tz: string
  /** "$parent": the page the document is created under (null: none). */
  parent: string | null
}

const REMOVE = Symbol('remove')
type Resolved = unknown | typeof REMOVE

/** "@today", "@today±Nd" or "@now" as a day (YYYY-MM-DD), else undefined. */
function dayOf(v: unknown, env: PlaceholderEnv): string | undefined {
  if (v === NOW) return localToday(env.now, env.tz)
  return isRelativeDay(v) ? relativeDay(v as string, localToday(env.now, env.tz)) : undefined
}

/** A placeholder in a datetime value: "@now" the moment, "@today±Nd" the start of that day in the project's zone. */
function momentOf(v: unknown, env: PlaceholderEnv): string | undefined {
  if (v === NOW) return new Date(env.now).toISOString()
  return isRelativeDay(v) ? dayStart(relativeDay(v as string, localToday(env.now, env.tz)), env.tz) : undefined
}

const isUserMe = (v: unknown) => v === ME || (isObj(v) && v._type === 'userRef' && v.id === ME)
const isParentRef = (v: unknown) => isObj(v) && v._ref === PARENT

/** The member definition of an array item. */
function memberOf(of: MemberDef[] | undefined, item: unknown): MemberDef | undefined {
  if (!of?.length) return undefined
  const t = isObj(item) && typeof item._type === 'string' ? item._type : undefined
  return (t ? of.find((m) => (m.name ?? m.type) === t) ?? of.find((m) => m.type === t) : undefined) ?? (of.length === 1 ? of[0] : undefined)
}

class Walker {
  schema: SchemaIndex
  env: PlaceholderEnv
  paths: string[] = []
  tokens = new Set<string>()
  constructor(schema: SchemaIndex, env: PlaceholderEnv) { this.schema = schema; this.env = env }

  /** The object type a field or member of `type` names, when it is one. */
  named(type: string): TypeDef | undefined {
    const t = this.schema.get(type)
    return t?.type === 'object' ? t : undefined
  }

  /** A value of a field or member; REMOVE when a placeholder leaves it empty. */
  value(def: FieldDef | MemberDef, v: unknown, path: string, depth: number): Resolved {
    if (depth > 12 || v === null || v === undefined) return v
    switch (def.type) {
      case 'date': { const d = dayOf(v, this.env); return d === undefined ? v : this.hit(path, d, v) }
      case 'datetime': { const d = momentOf(v, this.env); return d === undefined ? v : this.hit(path, d, v) }
      case 'user': {
        const one = (x: unknown): Resolved => (isUserMe(x) ? this.hit(path, this.env.me ? { ...(isObj(x) ? x : {}), _type: 'userRef', id: this.env.me } : REMOVE, ME) : x)
        if (Array.isArray(v)) return this.list(v.map(one))
        return one(v)
      }
      case 'reference': return isParentRef(v) ? this.hit(path, this.env.parent ? { ...(v as Obj), _ref: this.env.parent } : REMOVE, PARENT) : v
      case 'array': {
        if (!Array.isArray(v)) return v
        if (def.of?.some((m) => m.type === 'block') && !def.of.some((m) => m.type !== 'block' && m.type !== 'image')) return v // Portable Text: kept as written
        return this.list(v.map((item, i) => {
          if (isParentRef(item)) return this.hit(`${path}[${i}]`, this.env.parent ? { ...(item as Obj), _ref: this.env.parent } : REMOVE, PARENT)
          const m = memberOf(def.of, item)
          return m && m.type !== 'block' ? this.value(m, item, `${path}[${i}]`, depth + 1) : item
        }))
      }
      default: {
        const fields = def.fields ?? this.named(def.type)?.fields
        if (fields?.length && isObj(v)) return this.object(fields, v, path, depth + 1)
        return v
      }
    }
  }

  /** The fields of an object value (copied only when something changes). */
  object(fields: FieldDef[], v: Obj, path: string, depth: number): Obj {
    let out: Obj | null = null
    for (const f of fields) {
      if (!(f.name in v)) continue
      const at = path ? `${path}.${f.name}` : f.name
      const cur = v[f.name]
      let next: Resolved
      if (f.localized && isObj(cur) && f.type !== 'object') {
        let changed = false
        const map: Obj = {}
        for (const [loc, lv] of Object.entries(cur)) {
          const r = this.value(f, lv, `${at}.${loc}`, depth)
          if (r !== lv) changed = true
          if (r !== REMOVE) map[loc] = r
        }
        next = changed ? map : cur
      } else next = this.value(f, cur, at, depth)
      if (next === cur) continue
      out ??= { ...v }
      if (next === REMOVE) delete out[f.name]
      else out[f.name] = next
    }
    return out ?? v
  }

  /** A list without the items a placeholder removed. */
  list(items: Resolved[]): unknown[] {
    return items.filter((x) => x !== REMOVE)
  }

  /** Record a placeholder at `path` (`token`: "@me", "@today…", "@now" or "$parent") and return what it resolves to. */
  hit(path: string, v: Resolved, token: unknown): Resolved {
    this.paths.push(path)
    this.tokens.add(typeof token === 'string' && token.startsWith('@today') ? '@today' : String(token))
    return v
  }
}

/**
 * Resolve the placeholders of a document of `type` (a copy; the input is not changed). Returns the document and the
 * paths that held a placeholder.
 */
export function resolvePlaceholders(doc: Obj, type: TypeDef, schema: SchemaIndex, env: PlaceholderEnv): { doc: Obj; paths: string[] } {
  const w = new Walker(schema, env)
  const out = w.object(type.fields ?? [], doc, '', 0)
  // A list the walker rebuilt is equal to the input when nothing in it was a placeholder: keep the input's identity.
  return { doc: w.paths.length ? out : doc, paths: w.paths }
}

/**
 * The template as validation sees it: its placeholders resolved to sample values (today, the writer, no parent), so a
 * date field holding "@today" or a user field holding "@me" is valid in a template. Paths stay the same.
 */
export function templateSample(doc: Doc, type: TypeDef | undefined, schema: SchemaIndex, me: string | null, tz: string, parent: string | null = null): Doc {
  if (!type) return doc
  return resolvePlaceholders(doc, type, schema, { me, now: Date.now(), tz, parent }).doc as Doc
}

/** The placeholders a template uses ("@me", "@today", "@now", "$parent"): the list of templates shows them. */
export function placeholdersIn(doc: Obj, type: TypeDef, schema: SchemaIndex): string[] {
  const w = new Walker(schema, { me: 'probe', now: 0, tz: 'UTC', parent: 'probe' })
  w.object(type.fields ?? [], doc, '', 0)
  return [...w.tokens].sort()
}

/** The attributes of a template as the new document gets them: user fields and system fields of a page, without the template's own. */
export function withoutTemplateKeys(d: Obj): Obj {
  const out = clone(d)
  for (const k of TEMPLATE_KEYS) delete out[k]
  return out
}
