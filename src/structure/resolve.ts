// Resolves a structure path into panes: expands dynamic items, applies role/site/type visibility, computes badges.
// Badge counts and dynamic sources are cached per dataset generation, so a desk refresh costs map lookups.
import { runQuery, type DatasetView, type Doc } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { humanize } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import { isPrivateType, canReadTypeIn, privacyOf, type Privacy } from '../content/visibility.ts'
import { can, type Access } from '../auth/permissions.ts'
import { isObj, stableStringify } from '../lib/json.ts'
import { DEFAULT_FOLDERS, defaultItemFor } from './defaults.ts'
import { structureCoverage } from './coverage.ts'
import { itemId, slugify, MAX_DEPTH } from './validate.ts'
import {
  ITEM_KINDS, type BadgeTone, type DocumentListSpec, type DynamicItem, type DynamicSource, type ResolvedBadge, type ResolvedItem,
  type ResolveResult, type Structure, type StructureIssue, type StructureItem,
} from './types.ts'

export interface SiteInfo { id: string; name?: string; title?: string }

interface ResolveEnv {
  schema: SchemaIndex
  structure: Structure
  source: 'custom' | 'default'
  version: number
  /** Drafts perspective of the dataset (what editors see). */
  view: DatasetView
  /** Cache scope: dataset id + store generation. */
  datasetId: string
  generation: number
  access: Access
  dataset: string
  sites: SiteInfo[]
  /** Currently selected site (WS-C), if any. */
  site?: string
  defaultLocale: string
  /** Inspect mode (Settings › Structure, agents): rows carry `source`, the JSON path of the item that produced them. */
  inspect?: boolean
  /** TES-556: restricted documents the reader is not invited to (base ids) and their signature (part of the cache scope). */
  hidden?: { ids: ReadonlySet<string>; sig: string }
  /** TES-883: the document types pinned to the top of the root for everyone (settings.content.pinned). */
  pinned?: readonly string[]
}

type Vars = Record<string, unknown>
/** The section label of the pinned types. */
const PINNED = 'Pinned'
interface Entry {
  id: string
  item: StructureItem
  vars: Vars
  dynamic?: string
  section?: string
  /** Validator path of the JSON item that produced the entry (inspect mode). */
  src?: string
}

// ------------------------------------------------------------------ permissions

const visibilityOf = (t: TypeDef) => (t as any).visibility ?? (t as any).options?.visibility

/**
 * Whether a principal may see documents of a type in the desk. Private types (WS-I) need content:read on the dataset;
 * WS-B can narrow this further by attaching `canReadType(type, dataset)` to the Access object.
 */
export function canReadType(access: Access, t: TypeDef, dataset: string, privacy: Privacy): boolean {
  // Anonymous principals never see the desk, and private types are never exposed to them anywhere.
  if (access.principal.kind === 'anonymous') return false
  if (!can(access, 'content:read', dataset)) return false
  // C15: the type-level read rule; a type whose documents are private by default needs its private content (TES-217 R-01).
  if (!canReadTypeIn(access, privacy, t.name, dataset, visibilityOf(t) === 'private' ? 'private' : 'any')) return false
  const hook = (access as any).canReadType
  if (typeof hook === 'function' && hook(t.name, dataset) === false) return false
  return true
}

/** Role names used for `roles` / `hiddenFor` (built-in role, plus WS-B custom roles when present). */
function rolesOf(access: Access): string[] {
  const out = new Set<string>()
  if (access.principal.kind === 'token') out.add('token')
  if (access.role) out.add(access.role)
  const extra = (access as any).roles
  if (Array.isArray(extra)) for (const r of extra) if (typeof r === 'string') out.add(r)
  // WS-B custom roles match by id or by name.
  const custom = access.customRole as unknown
  if (typeof custom === 'string') out.add(custom)
  else if (isObj(custom)) { if (typeof custom.id === 'string') out.add(custom.id); if (typeof custom.name === 'string') out.add(custom.name) }
  return [...out]
}

// ------------------------------------------------------------------ cache

interface CacheSlot { generation: number; scope: string; values: Map<string, unknown> }
const CACHE = new Map<string, CacheSlot>()
const CACHE_LIMIT = 2000
let cacheStats = { hits: 0, misses: 0 }
export const structureCacheStats = () => ({ ...cacheStats })

function cached<T>(env: ResolveEnv, scope: string, key: string, compute: () => T): T {
  const slotKey = `${env.datasetId}|${scope}`
  let slot = CACHE.get(slotKey)
  if (!slot || slot.generation !== env.generation) {
    slot = { generation: env.generation, scope, values: new Map() }
    CACHE.set(slotKey, slot)
    if (CACHE.size > 200) for (const k of CACHE.keys()) { if (CACHE.size <= 100) break; if (k !== slotKey) CACHE.delete(k) }
  }
  if (slot.values.has(key)) { cacheStats.hits++; return slot.values.get(key) as T }
  cacheStats.misses++
  const v = compute()
  if (slot.values.size >= CACHE_LIMIT) slot.values.clear()
  slot.values.set(key, v)
  return v
}

// ------------------------------------------------------------------ resolver

/** The documents of a list pane. Site-scoped types (WS-C) are narrowed to the selected site, like the Studio's lists. */
function composeListQuery(spec: Pick<DocumentListSpec, 'filter' | 'siteTypes'>, projection = ''): string {
  const site = spec.siteTypes?.length ? ' && (!(_type in $_siteTypes) || $site in _sites)' : ''
  return `*[_type in $_types${spec.filter ? ` && (${spec.filter})` : ''}${site}]${projection}`
}

export class StructureResolver {
  env: ResolveEnv
  docTypes = new Map<string, TypeDef>()
  readable = new Set<string>()
  roles: string[]
  view: DatasetView
  scope: string
  warnings: StructureIssue[] = []

  constructor(env: ResolveEnv) {
    this.env = env
    for (const t of env.schema.documentTypes()) this.docTypes.set(t.name, t)
    const hidden: string[] = []
    const privacy = privacyOf(env.schema)
    for (const t of this.docTypes.values()) {
      if (canReadType(env.access, t, env.dataset, privacy)) this.readable.add(t.name)
      else hidden.push(t.name)
    }
    this.roles = rolesOf(env.access)
    this.scope = hidden.length ? 'h:' + hidden.sort().join(',') : 'all'
    this.view = hidden.length ? hideTypes(env.view, new Set(hidden)) : env.view
    // TES-556 (security review S2): dynamic sources and badges never see restricted documents the reader is not invited
    // to, and readers with different sets never share a cached value.
    if (env.hidden?.ids.size) {
      this.scope += `|r:${env.hidden.sig}`
      this.view = hideIds(this.view, env.hidden.ids)
    }
  }

  resolve(path: string[]): ResolveResult {
    const result = this.resolveRootOnly()
    let entries = this.root()
    for (let i = 0; i < path.length; i++) {
      const seg = path[i]
      const e = entries.find((x) => x.id === seg)
      const p = path.slice(0, i + 1).join('/')
      if (!e) {
        if (i === 0) {
          const legacy = this.legacy(path) ?? this.throughFolder(path)
          if (legacy) return legacy
        }
        result.notFound = seg
        break
      }
      const it = e.item
      const title = this.titleOf(it, e)
      const icon = this.iconOf(it)
      if (it.kind === 'group' || (it.kind === 'dynamic' && it.display === 'folder')) {
        entries = it.kind === 'group' ? this.expand(it.children, e.vars, i + 1, e.src && `${e.src}.children`) : this.generate(it, e.vars, e.src)
        result.panes.push({ kind: 'list', path: p, id: e.id, title, ...(icon ? { icon } : {}), items: entries.map((x) => this.toResolved(x)), types: this.reaches(entries) })
        continue
      }
      if (it.kind === 'type' || it.kind === 'list') {
        result.panes.push({ kind: 'documents', path: p, id: e.id, title, ...(icon ? { icon } : {}), list: this.listSpec(e) })
        result.rest = path.slice(i + 1)
        break
      }
      if (it.kind === 'document') {
        const documentId = this.docTarget(it, path[i + 1])
        if (documentId === null) {
          // WS-C per-site singleton with no site selected (or a specific site's id in the URL): one row per site.
          result.panes.push({ kind: 'documents', path: p, id: e.id, title, ...(icon ? { icon } : {}), list: this.listSpec(e) })
          result.rest = path.slice(i + 1)
          break
        }
        result.panes.push({ kind: 'document', path: p, id: e.id, title, ...(icon ? { icon } : {}), type: it.type, documentId })
        result.rest = path.slice(i + 1)
        if (result.rest[0] === documentId) result.rest.shift()
        break
      }
      result.notFound = seg
      break
    }
    if (this.warnings.length) result.warnings = this.warnings
    return result
  }

  /** Legacy `/content/<type>[/<id>]` URLs: redirect to where the type lives in the structure, or show it as a virtual pane. */
  legacy(path: string[]): ResolveResult | null {
    const t = this.docTypes.get(path[0])
    if (!t || !this.readable.has(t.name)) return null
    let rest = path.slice(1)
    if (t.singleton === true && rest[0] === t.name) rest = rest.slice(1)
    const canonical = this.findCanonical(t)
    if (canonical && canonical.join('/') !== path[0]) {
      const r = this.resolve([...canonical, ...rest])
      if (!r.notFound) return { ...r, redirect: [...canonical, ...rest].join('/') }
    }
    const env = this.env
    const base = this.resolveRootOnly()
    const title = t.title ?? humanize(t.name)
    if (t.singleton === true) base.panes.push({ kind: 'document', path: t.name, id: t.name, title, type: t.name, documentId: t.name })
    else base.panes.push({ kind: 'documents', path: t.name, id: t.name, title, list: { types: [t.name], filter: null, params: { site: env.site ?? null }, ordering: [], initialValues: {}, siteTypes: this.siteTypes([t.name]) } })
    base.rest = rest
    return base
  }

  /**
   * TES-883: an address through a folder of the generated structure (`taxonomies/category/<id>`) in a project whose root
   * is flat: the type's own place, or the root for the folder itself. A structure the project made answers for itself.
   */
  throughFolder(path: string[]): ResolveResult | null {
    if (this.env.source !== 'default' || !DEFAULT_FOLDERS.has(path[0])) return null
    if (path.length === 1) return { ...this.resolveRootOnly(), redirect: '' }
    const r = this.legacy(path.slice(1)) ?? this.resolve(path.slice(1))
    return r.notFound ? null : { ...r, redirect: r.redirect ?? path.slice(1).join('/') }
  }

  resolveRootOnly(): ResolveResult {
    const env = this.env
    const entries = this.root()
    return { source: env.source, version: env.version, rest: [], panes: [{ kind: 'list', path: '', id: '', title: env.structure.title || 'Content', items: entries.map((e) => this.toResolved(e)), types: this.reaches(entries) }] }
  }

  #root?: Entry[]
  /**
   * The rows of the root: the pinned types first (TES-883), then the structure. A pinned type is a shortcut to its item
   * (title, icon, ordering), and the item stays in its folder. A type a custom structure already has at the root keeps
   * its place there; the generated structure moves it up. A type the structure hides from this reader is not pinned for them.
   */
  root(): Entry[] {
    if (this.#root) return this.#root
    const entries = this.expand(this.env.structure.items, {}, 0, 'items')
    if (!this.env.pinned?.length) return (this.#root = entries)
    const generated = this.env.source === 'default'
    const written = new Set(structureCoverage(this.env.structure, this.env.schema).reached.map((r) => r.type))
    const shown = this.reaches(entries)
    const pins: Entry[] = []
    const moved = new Set<Entry>()
    for (const name of new Set(this.env.pinned)) {
      const t = this.docTypes.get(name)
      if (!t || !this.readable.has(name)) continue
      const own = this.placeOf(t, entries)
      if (own && entries.includes(own.entry)) {
        if (!generated) continue
        moved.add(own.entry)
        pins.push({ ...own.entry, section: PINNED })
        continue
      }
      if (written.has(name) && !shown.includes(name)) continue
      const item = own?.entry.item ?? defaultItemFor(t)
      pins.push({ ...(own?.entry ?? { vars: {} }), item, id: name, section: PINNED })
    }
    if (!pins.length) return (this.#root = entries)
    const rest = entries.filter((e) => !moved.has(e))
    const used = new Set(rest.map((e) => e.id))
    for (const e of pins) { while (used.has(e.id)) e.id = `pinned-${e.id}`; used.add(e.id) }
    while (rest[0]?.item.kind === 'divider' && !rest[0].item.title) rest.shift()
    const line: Entry[] = rest.length && rest[0].item.kind !== 'divider' ? [{ id: '', item: { kind: 'divider' }, vars: {} }] : []
    return (this.#root = this.tidy([...pins, ...line, ...rest]))
  }

  /** The document types the rows reach at any depth, in the structure's order. */
  reaches(entries: Entry[], depth = 0): string[] {
    const out = new Set<string>()
    for (const { item: it, vars } of entries) {
      if (it.kind === 'type' || it.kind === 'document') out.add(it.type)
      else if (it.kind === 'list') for (const t of this.typesOf(it.types)) out.add(t)
      else if (it.kind === 'group' && depth < MAX_DEPTH) for (const t of this.reaches(this.expand(it.children, vars, depth + 1), depth + 1)) out.add(t)
      else if (it.kind === 'dynamic' && isObj(it.child) && depth < MAX_DEPTH) for (const t of this.reaches([{ id: '', item: it.child, vars }], depth + 1)) if (this.readable.has(t)) out.add(t)
    }
    return [...out]
  }

  findCanonical(t: TypeDef): string[] | null { return this.placeOf(t, this.root())?.path ?? null }

  /** The type's own item (not a filtered one) nearest to the root of `entries`, with its path. */
  placeOf(t: TypeDef, from: Entry[]): { path: string[]; entry: Entry } | null {
    const walk = (entries: Entry[], prefix: string[], depth: number): { path: string[]; entry: Entry } | null => {
      if (depth > MAX_DEPTH) return null
      for (const e of entries) {
        const it = e.item
        if (it.kind === 'type' && it.type === t.name && !it.filter) return { path: [...prefix, e.id], entry: e }
        if (it.kind === 'document' && it.type === t.name && t.singleton) return { path: [...prefix, e.id], entry: e }
      }
      for (const e of entries) {
        if (e.item.kind === 'group') {
          const r = walk(this.expand(e.item.children, e.vars, depth + 1, e.src && `${e.src}.children`), [...prefix, e.id], depth + 1)
          if (r) return r
        }
      }
      return null
    }
    return walk(from, [], 0)
  }

  // -------------------------------------------------------------- expansion

  visible(item: StructureItem): boolean {
    const it = item as any
    if (Array.isArray(it.roles) && it.roles.length && !this.roles.some((r) => it.roles.includes(r))) return false
    if (Array.isArray(it.hiddenFor) && it.hiddenFor.some((r: string) => this.roles.includes(r))) return false
    if (Array.isArray(it.sites) && it.sites.length && this.env.site && !it.sites.includes(this.env.site)) return false
    return true
  }

  /** Whether an item can be shown at all (its types exist and are readable). */
  usable(item: StructureItem, depth: number): boolean {
    switch (item.kind) {
      case 'type': case 'document': return this.readable.has(item.type)
      case 'list': return this.typesOf(item.types).length > 0
      case 'dynamic': {
        const s = item.source as any
        if (s?.distinct) return this.readable.has(s.distinct.type)
        if (s?.taxonomy) return this.readable.has(s.taxonomy)
        return true
      }
      case 'group': {
        // Hide groups whose every static child is unusable (e.g. all private for this role); keep intentionally empty ones.
        if (!Array.isArray(item.children) || !item.children.length || depth > MAX_DEPTH) return true
        return item.children.some((c) => isObj(c) && (c.kind === 'divider' ? false : this.visible(c) && (c.kind === 'documentTypes' || this.usable(c, depth + 1))))
      }
      default: return true
    }
  }

  /**
   * 0.54: the item shows only private documents (`visibility: "private"` types): a type or document item of a private
   * type, a list whose readable types are all private, or a group whose every shown child is private. TES-455: types
   * with per-document visibility can hold public documents, so they are not marked.
   */
  isPrivate(item: StructureItem, depth: number): boolean {
    const priv = (n: string) => isPrivateType(this.docTypes.get(n))
    switch (item.kind) {
      case 'type': case 'document': return priv(item.type)
      case 'list': { const ts = this.typesOf(item.types); return ts.length > 0 && ts.every(priv) }
      case 'group': {
        if (!Array.isArray(item.children) || depth > MAX_DEPTH) return false
        const shown = item.children.filter((c) => isObj(c) && c.kind !== 'divider' && this.visible(c) && (c.kind === 'documentTypes' || this.usable(c, depth + 1)))
        return shown.length > 0 && shown.every((c) => this.isPrivate(c, depth + 1))
      }
      default: return false
    }
  }

  typesOf(types: string[] | undefined): string[] {
    const list = Array.isArray(types) && types.length ? types : [...this.docTypes.values()].filter((t) => t.type === 'document').map((t) => t.name)
    return list.filter((n) => this.readable.has(n))
  }

  /** `base`: the JSON path of `items` (`items`, `items[2].children`, …), recorded on each entry for inspect mode. */
  expand(items: StructureItem[] | undefined, vars: Vars, depth: number, base?: string): Entry[] {
    const out: Entry[] = []
    const used = new Set<string>()
    const push = (e: Entry, generated: boolean) => {
      if (!e.id && e.item.kind !== 'divider') return
      if (e.id && used.has(e.id)) {
        if (!generated) return
        let n = 2
        while (used.has(`${e.id}-${n}`)) n++
        e = { ...e, id: `${e.id}-${n}` }
      }
      if (e.id) used.add(e.id)
      out.push(e)
    }
    for (const [index, raw] of (items ?? []).entries()) {
      if (!isObj(raw) || !ITEM_KINDS.includes((raw as any).kind)) continue
      const src = base ? `${base}[${index}]` : undefined
      let item = raw as StructureItem
      if (!this.visible(item)) continue
      if (item.kind === 'documentTypes') {
        const exclude = new Set(Array.isArray(item.exclude) ? item.exclude : [])
        for (const t of this.docTypes.values()) {
          if (t.type !== 'document' || exclude.has(t.name) || !this.readable.has(t.name)) continue
          const d = defaultItemFor(t)
          push({ id: itemId(d), item: d, vars, src }, false)
        }
        continue
      }
      if (item.kind === 'dynamic' && item.display !== 'folder') {
        if (!this.usable(item, depth)) continue
        for (const e of this.generate(item, vars, src)) push(e, true)
        continue
      }
      if (item.kind === 'type' && this.docTypes.get(item.type)?.singleton === true) {
        const { filter: _f, params: _p, ordering: _o, initialValues: _i, ...restItem } = item
        item = { ...restItem, kind: 'document', type: item.type }
      }
      if (!this.usable(item, depth)) continue
      push({ id: item.kind === 'divider' ? '' : itemId(item), item, vars, src }, false)
    }
    return this.tidy(out)
  }

  /**
   * Dividers left over after filtering: no trailing or doubled ones (the later of two that has a title stays), and none
   * at the start unless it is the heading of the rows below it.
   */
  tidy(entries: Entry[]): Entry[] {
    const tidy: Entry[] = []
    for (const e of entries) {
      if (e.item.kind === 'divider') {
        if (tidy[tidy.length - 1]?.item.kind === 'divider') { if (!e.item.title) continue; tidy.pop() }
        else if (!tidy.length && !e.item.title) continue
      }
      tidy.push(e)
    }
    while (tidy.length && tidy[tidy.length - 1].item.kind === 'divider') tidy.pop()
    return tidy
  }

  /** Generated entries of a dynamic item. */
  generate(dyn: DynamicItem, vars: Vars, src?: string): Entry[] {
    if (!isObj(dyn.child)) return []
    const values = this.sourceValues(dyn.source, vars, Math.min(Math.max(1, Number(dyn.limit) || 50), 200))
    const out: Entry[] = []
    const used = new Set<string>()
    values.forEach((v, i) => {
      const scope: Vars = { ...vars, value: v.value, title: v.title }
      const child = substitute(dyn.child, scope) as StructureItem
      const c = child as any
      if (!c.title) c.title = v.title
      if (!c.icon && v.icon) c.icon = v.icon
      if (!this.visible(child) || !this.usable(child, 0)) return
      let id = typeof (dyn.child as any).id === 'string' && (dyn.child as any).id ? String(c.id) : slugify(String(v.value)) || `item-${i + 1}`
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/.test(id)) id = slugify(id) || `item-${i + 1}`
      let unique = id
      for (let n = 2; used.has(unique); n++) unique = `${id}-${n}`
      used.add(unique)
      out.push({ id: unique, item: child, vars: scope, dynamic: dyn.id, ...(dyn.display !== 'folder' && dyn.title ? { section: dyn.title } : {}), ...(src ? { src: `${src}.child` } : {}) })
    })
    return out
  }

  sourceValues(src: DynamicSource, vars: Vars, limit: number): { value: unknown; title: string; icon?: string }[] {
    const env = this.env
    const s = src as any
    if (!isObj(s)) return []
    const key = `dyn|${stableStringify(s)}|${stableStringify(vars)}|${env.site ?? ''}|${limit}`
    try {
      return cached(env, this.scope, key, () => {
        let out: { value: unknown; title: string; icon?: string }[] = []
        if (typeof s.query === 'string') {
          const r = runQuery(s.query, this.view, { site: env.site ?? null, ...vars, ...(isObj(s.params) ? s.params : {}) }, { defaultLocale: env.defaultLocale })
          for (const x of Array.isArray(r) ? r : []) {
            if (x === null || x === undefined) continue
            if (isObj(x)) {
              const value = x.value ?? x._id ?? x.id ?? x.slug
              if (value === undefined || value === null) continue
              out.push({ value: scalar(value), title: text(x.title ?? x.name, env.defaultLocale) || String(scalar(value)), ...(typeof x.icon === 'string' ? { icon: x.icon } : {}) })
            } else out.push({ value: x, title: String(x) })
          }
        } else if (typeof s.taxonomy === 'string') {
          const terms = this.view.byType(s.taxonomy)
          out = terms.map((d) => ({ value: d._id, title: text(d.title ?? d.name, env.defaultLocale) || d._id, order: typeof d.order === 'number' ? d.order : Infinity }))
            .sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)).map(({ value, title }) => ({ value, title }))
        } else if (s.sites === true) {
          out = env.sites.map((x) => ({ value: x.id, title: x.name ?? x.title ?? x.id }))
        } else if (isObj(s.distinct) && typeof s.distinct.type === 'string' && typeof s.distinct.field === 'string') {
          const seen = new Map<string, { value: unknown; title: string }>()
          for (const d of this.view.byType(s.distinct.type)) {
            const v = getPath(d, s.distinct.field)
            if (v === null || v === undefined || v === '' || typeof v === 'object') continue
            const k = typeof v + ':' + String(v)
            const t = typeof s.distinct.titleField === 'string' ? text(getPath(d, s.distinct.titleField), env.defaultLocale) : ''
            const prev = seen.get(k)
            if (!prev) seen.set(k, { value: v, title: t || String(v) })
            else if (t && prev.title === String(v)) prev.title = t
          }
          out = [...seen.values()].sort((a, b) => a.title.localeCompare(b.title))
        }
        return out.slice(0, limit)
      })
    } catch (e) {
      this.warnings.push({ path: '', message: `Dynamic source failed: ${(e as Error).message}`, level: 'warning' })
      return []
    }
  }

  // -------------------------------------------------------------- output

  /**
   * The document a document item opens. Classic singletons use the type name; WS-C per-site singletons follow the
   * site switcher (`<type>--<site>`), or return null to list one row per site (also when the URL names a site's id).
   */
  docTarget(it: StructureItem & { kind: 'document' }, next?: string): string | null {
    const t = this.docTypes.get(it.type)
    if (t?.singleton === true) return t.name
    if (t?.singleton === 'perSite') {
      if (it.documentId) return it.documentId
      if (next && next.startsWith(`${t.name}--`)) return null
      return this.env.site ? `${t.name}--${this.env.site}` : null
    }
    return it.documentId ?? it.type
  }

  /** Types among `types` whose documents carry `_sites` (only relevant while a site is selected). */
  siteTypes(types: string[]): string[] {
    if (!this.env.site) return []
    return types.filter((n) => { const t = this.docTypes.get(n) as any; return t && (t.siteScoped === true || t.singleton === 'perSite') })
  }

  titleOf(it: StructureItem, e?: Entry): string {
    const x = it as any
    if (typeof x.title === 'string' && x.title) return x.title
    if (it.kind === 'type' || it.kind === 'document') { const t = this.docTypes.get(it.type); return t?.title ?? humanize(it.type) }
    if (it.kind === 'tool') return humanize(it.tool)
    return e?.id ? humanize(e.id) : ''
  }

  iconOf(it: StructureItem): string | undefined {
    const x = it as any
    if (typeof x.icon === 'string' && x.icon) return x.icon
    if (it.kind === 'type' || it.kind === 'document') return this.docTypes.get(it.type)?.icon
    return undefined
  }

  listSpec(e: Entry): DocumentListSpec {
    const it = e.item as any
    const types = it.kind === 'type' || it.kind === 'document' ? [it.type].filter((n: string) => this.readable.has(n)) : this.typesOf(it.types)
    const filter = typeof it.filter === 'string' && it.filter.trim() ? it.filter.trim() : null
    return {
      types, filter,
      params: { site: this.env.site ?? null, ...e.vars, ...(isObj(it.params) ? it.params : {}) },
      ordering: Array.isArray(it.ordering) ? it.ordering.filter((o: any) => isObj(o) && typeof o.field === 'string').map((o: any) => ({ field: o.field, direction: o.direction === 'desc' ? 'desc' : 'asc' })) : [],
      initialValues: isObj(it.initialValues) ? it.initialValues : {},
      siteTypes: this.siteTypes(types),
    }
  }

  toResolved(e: Entry): ResolvedItem {
    const it = e.item
    const out: ResolvedItem = { id: e.id, kind: it.kind as ResolvedItem['kind'], title: this.titleOf(it, e), opens: null }
    const icon = this.iconOf(it)
    if (icon) out.icon = icon
    if (typeof (it as any).description === 'string') out.description = (it as any).description
    switch (it.kind) {
      case 'group': out.opens = 'list'; break
      case 'dynamic': out.opens = 'list'; break
      case 'type': case 'list': out.opens = 'documents'; if (it.kind === 'type') out.type = it.type; break
      case 'document': {
        out.type = it.type
        const id = this.docTarget(it)
        if (id === null) out.opens = 'documents'
        else { out.opens = 'document'; out.documentId = id }
        break
      }
      case 'link': out.opens = 'link'; out.url = it.url; break
      case 'tool': out.opens = 'tool'; out.plugin = it.plugin; out.tool = it.tool; break
    }
    if (this.isPrivate(it, 0)) out.private = true
    if (e.dynamic) out.dynamic = e.dynamic
    if (e.section) out.section = e.section
    if (this.env.inspect && e.src) out.source = e.src
    const badge = this.badge(e)
    if (badge) out.badge = badge
    return out
  }

  badge(e: Entry, depth = 0): ResolvedBadge | undefined {
    const it = e.item as any
    const b = it.badge
    if (b === undefined || b === null) return
    const tone: BadgeTone = isObj(b) && typeof b.tone === 'string' ? b.tone as BadgeTone : 'default'
    const env = this.env
    let query: string
    let params: Record<string, unknown>
    // A folder's badge as the sum of its children's badges: same site filter, read scope and status as what it contains.
    if (isObj(b) && b.from !== undefined && typeof b.query !== 'string') {
      if (it.kind !== 'group' || depth > MAX_DEPTH) return
      const ids = (Array.isArray(b.from) ? b.from : [b.from]).filter((x): x is string => typeof x === 'string')
      const children = this.expand(it.children, e.vars, depth + 1, e.src && `${e.src}.children`)
      let count = 0, found = false
      for (const id of ids) {
        const c = children.find((x) => x.id === id)
        const cb = c && this.badge(c, depth + 1)
        if (cb) { count += cb.count; found = true }
      }
      return found ? { count, tone } : undefined
    }
    if (b === 'count' || (isObj(b) && typeof b.query !== 'string')) {
      if (it.kind !== 'type' && it.kind !== 'list') return
      const spec = this.listSpec(e)
      if (!spec.types.length) return { count: 0, tone }
      // `filter`: the subset of the item's own list (e.g. "new" submissions of one form), still narrowed to the site.
      const extra = isObj(b) && typeof b.filter === 'string' && b.filter.trim() ? b.filter.trim() : null
      if (extra) spec.filter = spec.filter ? `(${spec.filter}) && (${extra})` : extra
      query = `count(${composeListQuery(spec)})`
      params = { ...spec.params, ...(isObj(b) && isObj(b.params) ? b.params : {}), _types: spec.types, ...(spec.siteTypes.length ? { _siteTypes: spec.siteTypes } : {}) }
    } else if (isObj(b) && typeof b.query === 'string') {
      query = b.query
      params = { site: env.site ?? null, ...e.vars, ...(isObj(it.params) ? it.params : {}), ...(isObj(b.params) ? b.params : {}) }
    } else return
    try {
      const r = cached(env, this.scope, `badge|${query}|${stableStringify(params)}`, () => runQuery(query, this.view, params, { defaultLocale: env.defaultLocale }))
      const count = typeof r === 'number' ? r : Array.isArray(r) ? r.length : null
      if (count === null || !Number.isFinite(count)) return
      return { count, tone }
    } catch (err) {
      this.warnings.push({ path: e.id, message: `Badge query failed: ${(err as Error).message}`, level: 'warning' })
      return
    }
  }
}

// ------------------------------------------------------------------ helpers

function hideTypes(v: DatasetView, hidden: Set<string>): DatasetView {
  let all: Doc[] | undefined
  return {
    all: () => (all ??= v.all().filter((d) => !hidden.has(d._type))),
    byType: (t) => (hidden.has(t) ? [] : v.byType(t)),
    byId: (id) => { const d = v.byId(id); return d && hidden.has(d._type) ? undefined : d },
  }
}

function hideIds(v: DatasetView, ids: ReadonlySet<string>): DatasetView {
  const hides = (d: Doc) => ids.has(String(d._id).replace(/^drafts\./, ''))
  let all: Doc[] | undefined
  const types = new Map<string, Doc[]>()
  return {
    all: () => (all ??= v.all().filter((d) => !hides(d))),
    byType: (t) => { let l = types.get(t); if (!l) types.set(t, (l = v.byType(t).filter((d) => !hides(d)))); return l },
    byId: (id) => { const d = v.byId(id); return d && hides(d) ? undefined : d },
  }
}

function getPath(doc: unknown, path: string): unknown {
  let cur: any = doc
  for (const k of path.split('.')) { if (!isObj(cur)) return undefined; cur = cur[k] }
  return cur
}
const scalar = (v: unknown) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : JSON.stringify(v))
function text(v: unknown, locale: string): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number') return String(v)
  if (isObj(v)) {
    if (typeof v[locale] === 'string') return v[locale] as string
    const first = Object.values(v).find((x) => typeof x === 'string')
    return (first as string) ?? ''
  }
  return ''
}

/** Replace `$value` / `$title` in a template (not inside GROQ `filter` / `query` strings, which get them as parameters). */
function substitute(v: unknown, vars: Vars, key = ''): unknown {
  if (typeof v === 'string') {
    if (key === 'filter' || key === 'query') return v
    if (v === '$value' && 'value' in vars) return vars.value
    if (v === '$title' && 'title' in vars) return vars.title
    return v.replace(/\$(value|title)\b/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m))
  }
  if (Array.isArray(v)) return v.map((x) => substitute(x, vars, key))
  if (isObj(v)) {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = substitute(x, vars, k)
    return out
  }
  return v
}
