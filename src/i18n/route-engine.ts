// TES-570: the published route index of a dataset, kept up to date write by write.
//
// buildRouteIndex (permalinks.ts) computes every URL of a dataset from scratch, which is linear in the dataset: about
// a second per publish at 50,000 routed documents when it ran inside every commit. RouteEngine produces the same
// RouteIndex (the same rows in the same order, the same conflicts, problems, groups and aliases) and then follows
// writes: a change recomputes only the units it can affect. A unit is what buildRouteIndex places together: one
// document, or one translation group of a document-level type. Each unit records the documents and translation groups
// it looked up while its paths were computed (the parent chain of a page tree with the parents' translations, the
// primary category and its parents, also lookups that found nothing), so a write recomputes:
//   - the units of the written documents (their old and new translation group),
//   - every unit that looked up a written document or the translation group it left or joined.
// Then only the paths those units claimed before or claim now are resolved again (older document first, current
// before fallback before archive and app routes). test/route-sync.test.ts compares the engine with buildRouteIndex
// after random writes.
import {
  RouteIndex, routeKey, innerPath, placePath, absoluteUrl, patternFor, permalinkBase, pathnameParams, typeRouteInfo,
  existsIn, languageChain, byAge, groupOf, langOfDoc,
  type RouteDoc, type RouteRow, type RouteConflict, type RouteProblem, type RoutingConfig, type TypeLike, type TypeRouteInfo, type PathContext,
} from './permalinks.ts'
import { redirectKey } from '../../sdk/i18n.js'

/**
 * The part of a row's place in the index order the row does not carry itself. buildRouteIndex orders each site's
 * rows: current rows by document age (`_createdAt`, then id) and language, then fallback rows by type, unit age and
 * language, then archive and app routes in settings order.
 */
type Order = string | readonly [string, string] | number
/** Sort key of a problem (problems are rare): site, type, unit age, language. */
type Rank = readonly (string | number)[]

const TIER: Record<RouteRow['kind'], number> = { current: 0, fallback: 1, archive: 2, app: 3 }
/** byAge's comparison: localeCompare, as buildRouteIndex sorts. */
const cmpStr = (a: string, b: string) => (a === b ? 0 : a.localeCompare(b))
function cmpRank(a: Rank, b: Rank): number {
  for (let i = 0; i < a.length && i < b.length; i++) {
    const x = a[i], y = b[i]
    if (x === y) continue
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : cmpStr(String(x), String(y))
    if (c) return c
  }
  return a.length - b.length
}

/** What one unit contributes: candidate rows, problems, documents of its group, and what it looked up. */
interface Unit {
  type: string
  group: string
  /** Current and fallback candidate rows, with their order (parallel). */
  rows: RouteRow[]
  order: Order[]
  problems: RouteProblem[]
  problemRank: Rank[]
  /** Base ids that join the translation group (RouteIndex.groupOfDoc): none, one or several. */
  docs: string | string[] | null
  /** Document ids and translation groups (groupDep) the unit looked up. */
  deps: string[]
}

/** The documents the engine reads: the published state now, or the state a write would leave (checkWrite). */
interface Lookup {
  doc(id: string): RouteDoc | undefined
  /** Documents of a document-level type in a translation group (any site, any order). */
  members(type: string, group: string): RouteDoc[]
}

export interface RouteChange { before?: RouteDoc | null; after?: RouteDoc | null }

/** Candidate rows of a path: one, or several sorted (the first one wins). */
type Claims = RouteRow | RouteRow[]

const NONE: never[] = []
const groupDep = (type: string, group: string) => `\u0001${type}\u0000${group}`
const baseId = (id: string) => id.replace(/^drafts\./, '')
const strOf = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const keyOf = (r: Pick<RouteRow, 'site' | 'origin' | 'path'>) => routeKey(r.site, r.origin, r.path)
const firstOf = (c: Claims | undefined) => (Array.isArray(c) ? c[0] : c)
const listOf = (c: Claims | undefined): RouteRow[] => (c === undefined ? NONE : Array.isArray(c) ? c : [c])

export class RouteEngine {
  readonly index = new RouteIndex()
  readonly configs: RoutingConfig[]
  #typeIdx = new Map<string, number>()
  #cfgIdx = new Map<string, number>()
  #langIdx: Map<string, number>[]
  #taxonomies = new Set<string>()
  #source: (id: string) => RouteDoc | undefined
  #keep: (d: RouteDoc) => boolean
  #base: Lookup
  /** Document-level types: type → translation group → ids of its published documents. */
  #members = new Map<string, Map<string, Set<string>>>()
  /** type → group (a document id for other types) → unit. */
  #units = new Map<string, Map<string, Unit>>()
  #unitCount = 0
  /** Dependency (a document id or groupDep) → units that looked it up. */
  #revDeps = new Map<string, Set<Unit>>()
  /** Candidate rows per path: current rows and fallback rows (the first one wins). */
  #cur = new Map<string, Claims>()
  #fb = new Map<string, Claims>()
  /** Archive and app routes: the first one per path, fixed by the settings. */
  #statics = new Map<string, RouteRow>()
  #order = new Map<RouteRow, Order>()
  #conflicts = new Map<string, RouteConflict[]>()
  /** The row each conflict reports (its place in the order). */
  #conflictRow = new Map<RouteConflict, RouteRow>()
  #conflictList: RouteConflict[] | null = null
  #problemUnits = new Set<Unit>()
  #problemList: RouteProblem[] | null = null
  /** Lowercased path → the stored paths with that spelling, for paths not already in lower case (see #lowerAdd). */
  #lower = new Map<string, string[]>()
  /** Lazily built: `site|redirectKey(path)` → current rows on the primary origin (automatic redirect clean-up). */
  #claimed: Map<string, number> | null = null

  private constructor(configs: RoutingConfig[], types: TypeLike[], source: (id: string) => RouteDoc | undefined, keep: (d: RouteDoc) => boolean) {
    this.configs = configs
    this.#source = source
    this.#keep = keep
    const idx = this.index
    const typeDefs = new Map(types.map((t) => [t.name, t]))
    for (const t of types) if (t.taxonomy) this.#taxonomies.add(t.name)
    for (const [name, p] of Object.entries(configs[0]?.permalinks ?? {})) {
      const t = typeDefs.get(name)
      if (!t || (t.type && t.type !== 'document') || (t.visibility === 'private' && t.perDocumentVisibility !== true) || !p || typeof p !== 'object' || typeof p.pattern !== 'string') continue
      this.#typeIdx.set(name, idx.types.size)
      idx.types.set(name, typeRouteInfo(t, p))
    }
    configs.forEach((cfg, i) => { idx.configs.set(cfg.site, cfg); if (!this.#cfgIdx.has(cfg.site)) this.#cfgIdx.set(cfg.site, i) })
    this.#langIdx = configs.map((cfg) => new Map(cfg.languages.map((l, i) => [l.id, i])))
    this.#base = { doc: (id) => this.#doc(id), members: (type, g) => this.#membersOf(type, g) }
    // Conflicts and problems are sorted when read (checks and reports read them, never a page).
    Object.defineProperty(idx, 'conflicts', { configurable: true, enumerable: true, get: () => (this.#conflictList ??= this.#sortedConflicts()) })
    Object.defineProperty(idx, 'problems', { configurable: true, enumerable: true, get: () => (this.#problemList ??= this.#sortedProblems()) })
  }

  /** The full build: every published document (`docs`), the same input as buildRouteIndex. */
  static build(input: { configs: RoutingConfig[]; types: TypeLike[]; docs: Iterable<RouteDoc>; source: (id: string) => RouteDoc | undefined; keep: (d: RouteDoc) => boolean }): RouteEngine {
    const e = new RouteEngine(input.configs, input.types, input.source, input.keep)
    const single: [string, string][] = []
    for (const d of input.docs) {
      if (!d || typeof d._id !== 'string' || d._id.startsWith('drafts.') || !e.#keep(d)) continue
      if (e.#merged(d)) { e.#alias(d); continue }
      const info = e.index.types.get(d._type)
      if (!info) continue
      if (info.documentI18n) e.#join(d._type, groupOf(d), d._id)
      else single.push([d._type, d._id])
    }
    const units: [string, string][] = single
    for (const [type, groups] of e.#members) for (const g of groups.keys()) units.push([type, g])
    for (const [type, g] of units) {
      const u = e.#compute(type, g, e.#base)
      if (u) e.#add(u, null)
    }
    for (const m of [e.#cur, e.#fb]) for (const l of m.values()) if (Array.isArray(l)) l.sort(e.#cmp)
    e.#statics = e.#staticRows()
    e.#resolveAll()
    return e
  }

  /** Routed units (documents, or translation groups of document-level types). */
  get size(): number { return this.#unitCount }

  /** Rows of this index in index order. */
  sortRows(rows: RouteRow[]): RouteRow[] { return rows.sort(this.#cmp) }

  // ---------------------------------------------------------------- following writes

  /**
   * Follow a write: `changes` maps each published id the write touched to the document before and after it (absent:
   * not published). The source must already return the state after the write. Returns the paths whose row changed.
   */
  apply(changes: Map<string, RouteChange>): Set<string> {
    const dirty = this.#dirty(changes)
    for (const [id, c] of changes) {
      const before = this.#filter(c.before), after = this.#filter(c.after)
      this.index.aliases.delete(id)
      if (before && this.index.types.get(before._type)?.documentI18n) this.#leave(before._type, groupOf(before), id)
      if (after && this.#merged(after)) this.#alias(after)
      else if (after && this.index.types.get(after._type)?.documentI18n) this.#join(after._type, groupOf(after), id)
    }
    const next: [Unit | undefined, Unit | undefined][] = [...dirty.values()].map(([type, g]) => [this.#units.get(type)?.get(g), this.#compute(type, g, this.#base)])
    const affected = new Set<string>()
    const removed: RouteRow[] = []
    for (const [old] of next) if (old) this.#remove(old, affected, removed)
    for (const [, u] of next) if (u) this.#add(u, affected)
    const changed = new Set<string>()
    for (const k of affected) if (this.#resolve(k)) changed.add(k)
    for (const k of affected) this.#relower(k.toLowerCase())
    for (const r of removed) this.#order.delete(r)
    return changed
  }

  /**
   * The URL conflicts a write would introduce (checkWrite): conflicts after the write that are not there now, in the
   * order buildRouteIndex lists them. Nothing is changed.
   */
  newConflicts(changes: Map<string, RouteChange>): RouteConflict[] {
    const after = new Map<string, RouteDoc | undefined>()
    for (const [id, c] of changes) { const d = this.#filter(c.after); after.set(id, d && !this.#merged(d) ? d : undefined) }
    const look: Lookup = {
      doc: (id) => (after.has(id) ? after.get(id) : this.#doc(id)),
      members: (type, g) => {
        const out = this.#membersOf(type, g).filter((d) => !after.has(d._id))
        for (const d of after.values()) if (d && d._type === type && groupOf(d) === g) out.push(d)
        return out
      },
    }
    const gone = new Set<RouteRow>()
    const added = new Map<string, RouteRow[]>()
    const temp: RouteRow[] = []
    try {
      for (const [type, g] of this.#dirty(changes).values()) {
        const old = this.#units.get(type)?.get(g)
        if (old) for (const r of old.rows) if (r.kind === 'current') gone.add(r)
        const u = this.#compute(type, g, look)
        if (u) u.rows.forEach((row, i) => {
          if (row.kind !== 'current') return
          this.#order.set(row, u.order[i]) // until the end of the check: the new rows' place in the order
          temp.push(row)
          const k = keyOf(row)
          let l = added.get(k)
          if (!l) added.set(k, (l = []))
          l.push(row)
        })
      }
      const keys = new Set<string>([...gone].map(keyOf).concat([...added.keys()]))
      const out: RouteConflict[] = []
      for (const k of keys) {
        const claims = listOf(this.#cur.get(k)).filter((r) => !gone.has(r)).concat(added.get(k) ?? NONE).sort(this.#cmp)
        const known = new Set((this.#conflicts.get(k) ?? NONE).map(conflictKey))
        for (const [c, row] of this.#conflictsOf(claims)) if (!known.has(conflictKey(c))) { out.push(c); this.#conflictRow.set(c, row) }
      }
      out.sort((a, b) => this.#cmp(this.#conflictRow.get(a)!, this.#conflictRow.get(b)!))
      for (const c of out) this.#conflictRow.delete(c)
      return out
    } finally {
      for (const r of temp) this.#order.delete(r)
    }
  }

  /** Is `path` (any spelling: redirectKey) a current URL on the primary origin of `site`? (automatic redirects) */
  claimed(site: string, key: string): boolean {
    if (!this.#claimed) {
      this.#claimed = new Map()
      for (const r of this.index.rows) this.#claim(r, 1)
    }
    return (this.#claimed.get(`${site}|${key}`) ?? 0) > 0
  }

  /** The current path of a document in a language on a site, or undefined. */
  currentPath(site: string, docId: string, lang: string): string | undefined {
    for (const r of this.index.groupRowsOf(site, docId)) if (r.docId === docId && r.lang === lang && r.kind === 'current') return r.path
    return undefined
  }

  /** Units whose paths a change can move: the written documents' units and every unit that looked them up. */
  #dirty(changes: Map<string, RouteChange>): Map<string, [string, string]> {
    const out = new Map<string, [string, string]>()
    const deps = (dep: string) => { for (const u of this.#revDeps.get(dep) ?? NONE) out.set(`${u.type}\u0000${u.group}`, [u.type, u.group]) }
    for (const [id, c] of changes) {
      deps(id)
      for (const d of [c.before, c.after]) {
        if (!d) continue
        const info = this.index.types.get(d._type)
        if (!info) continue
        const g = info.documentI18n ? groupOf(d) : id
        out.set(`${d._type}\u0000${g}`, [d._type, g])
        if (info.documentI18n) deps(groupDep(d._type, g))
      }
    }
    return out
  }

  // ---------------------------------------------------------------- documents

  #filter(d: RouteDoc | null | undefined): RouteDoc | undefined {
    return d && typeof d._id === 'string' && !d._id.startsWith('drafts.') && this.#keep(d) ? d : undefined
  }

  /** WS-H: taxonomy terms merged into another term are not routed; their URLs redirect to the surviving term. */
  #merged(d: RouteDoc): boolean { return !!d.mergedInto && this.#taxonomies.has(d._type) }
  #alias(d: RouteDoc) {
    const to = d.mergedInto as { _ref?: unknown }
    if (typeof to?._ref === 'string') this.index.aliases.set(baseId(d._id), baseId(to._ref))
  }

  /** A published document as buildRouteIndex sees it (not private, not a merged term). */
  #doc(id: string): RouteDoc | undefined {
    const d = this.#filter(this.#source(id))
    return d && !this.#merged(d) ? d : undefined
  }

  #join(type: string, g: string, id: string) {
    let byGroup = this.#members.get(type)
    if (!byGroup) this.#members.set(type, (byGroup = new Map()))
    let s = byGroup.get(g)
    if (!s) byGroup.set(g, (s = new Set()))
    s.add(id)
  }
  #leave(type: string, g: string, id: string) {
    const byGroup = this.#members.get(type)
    const s = byGroup?.get(g)
    if (s?.delete(id) && !s.size) byGroup!.delete(g)
  }
  #membersOf(type: string, g: string): RouteDoc[] {
    const out: RouteDoc[] = []
    for (const id of this.#members.get(type)?.get(g) ?? NONE) { const d = this.#doc(id); if (d && d._type === type && groupOf(d) === g) out.push(d) }
    return out
  }

  // ---------------------------------------------------------------- one unit (the loop body of buildRouteIndex)

  #compute(type: string, group: string, look: Lookup): Unit | undefined {
    const info = this.index.types.get(type) as TypeRouteInfo
    const ti = this.#typeIdx.get(type)!
    let deps: Set<string> | null = null
    const dep = (k: string) => { (deps ??= new Set()).add(k) }
    const docs = new Set<string>()
    const u: Unit = { type, group, rows: NONE, order: NONE, problems: NONE, problemRank: NONE, docs: null, deps: NONE }
    const push = (row: RouteRow, order: Order) => {
      if (u.rows === NONE) { u.rows = []; u.order = [] }
      u.rows.push(row)
      u.order.push(order)
    }
    for (let ci = 0; ci < this.configs.length; ci++) {
      const cfg = this.configs[ci]
      if (!cfg.languages.length) continue
      const permalink = cfg.permalinks[type]
      if (!permalink) continue
      const onSite = (d: RouteDoc) => !info.siteScoped || !cfg.site || (Array.isArray(d._sites) && (d._sites as string[]).includes(cfg.site))
      let members: Map<string, RouteDoc> | null = null
      let first: RouteDoc
      if (info.documentI18n) {
        dep(groupDep(type, group))
        const list = look.members(type, group).filter(onSite).sort(byAge)
        if (!list.length) continue
        members = new Map()
        for (const d of list) { const l = langOfDoc(d, cfg.defaultLanguage); if (!members.has(l)) members.set(l, d) }
        first = list[0]
      } else {
        const d = look.doc(group)
        if (!d || d._type !== type || !onSite(d)) continue
        first = d
      }
      const age = [String(first._createdAt ?? ''), first._id] as const
      const ctx: PathContext = {
        cfg, info, permalink,
        doc: (id) => { dep(id); const d = look.doc(id); return d && onSite(d) && d._type === type ? d : undefined },
        translation: (g, l) => { dep(groupDep(type, g)); return this.#firstIn(look, type, g, l, cfg, onSite) },
        any: (id) => { dep(id); return look.doc(id) },
      }
      const policy = permalink.untranslated ?? cfg.routing.untranslated ?? 'hide'
      const present = new Map<string, RouteDoc>()
      cfg.languages.forEach((lang, li) => {
        const d = members ? members.get(lang.id) : first
        if (!d || !existsIn(d, info, lang.id, cfg.defaultLanguage)) return
        const r = innerPath(ctx, d, lang.id)
        if (!r.ok) {
          if (u.problems === NONE) { u.problems = []; u.problemRank = [] }
          u.problems.push({ site: cfg.site, id: baseId(d._id), type, lang: lang.id, code: r.code, message: r.message, field: r.code === 'slug_missing' ? info.slugField : r.code === 'category_missing' ? info.categoryArray : info.parentField })
          u.problemRank.push([ci, ti, age[0], age[1], li])
          return
        }
        present.set(lang.id, d)
        const placed = placePath(cfg, lang, r.path)
        push({ site: cfg.site, ...placed, lang: lang.id, docId: baseId(d._id), groupId: group, type, kind: 'current', updatedAt: strOf(d._updatedAt) }, String(d._createdAt ?? ''))
      })
      for (const d of present.values()) docs.add(baseId(d._id))
      if (members) for (const d of members.values()) docs.add(baseId(d._id))
      if (policy !== 'fallback' || !present.size) continue
      const langIds = cfg.languages.map((l) => l.id)
      for (const lang of cfg.languages) {
        if (present.has(lang.id)) continue
        const src = languageChain(cfg, lang.id, langIds).find((l) => present.has(l))
        if (!src) continue
        const d = present.get(src)!
        const r = innerPath(ctx, d, lang.id, src)
        if (!r.ok) continue
        push({ site: cfg.site, ...placePath(cfg, lang, r.path), lang: lang.id, docId: baseId(d._id), groupId: group, type, kind: 'fallback', sourceLang: src, updatedAt: strOf(d._updatedAt) }, age)
      }
    }
    u.docs = docs.size === 0 ? null : docs.size === 1 ? docs.values().next().value! : [...docs]
    if (deps) u.deps = [...(deps as Set<string>)]
    return u.rows.length || u.problems.length || u.docs !== null || u.deps.length ? u : undefined
  }

  /** Document-level types: the first published member of a group in `lang` on the config's site (by age). */
  #firstIn(look: Lookup, type: string, g: string, lang: string, cfg: RoutingConfig, onSite: (d: RouteDoc) => boolean): RouteDoc | undefined {
    let best: RouteDoc | undefined
    for (const d of look.members(type, g)) if (onSite(d) && langOfDoc(d, cfg.defaultLanguage) === lang && (!best || byAge(d, best) < 0)) best = d
    return best
  }

  // ---------------------------------------------------------------- claims and resolution

  /** The index order of two rows (see Order); every row compared has its order in #order. */
  #cmp = (a: RouteRow, b: RouteRow): number => {
    if (a === b) return 0
    const ca = this.#cfgIdx.get(a.site)!, cb = this.#cfgIdx.get(b.site)!
    if (ca !== cb) return ca - cb
    const ta = TIER[a.kind], tb = TIER[b.kind]
    if (ta !== tb) return ta - tb
    const oa = this.#order.get(a)!, ob = this.#order.get(b)!
    if (ta >= 2) return (oa as number) - (ob as number)
    const langs = this.#langIdx[ca]
    if (ta === 0) return cmpStr(oa as string, ob as string) || cmpStr(a.docId, b.docId) || langs.get(a.lang)! - langs.get(b.lang)!
    const [xa, ya] = oa as readonly [string, string], [xb, yb] = ob as readonly [string, string]
    return (this.#typeIdx.get(a.type)! - this.#typeIdx.get(b.type)!) || cmpStr(xa, xb) || cmpStr(ya, yb) || langs.get(a.lang)! - langs.get(b.lang)!
  }

  #add(u: Unit, affected: Set<string> | null) {
    let byGroup = this.#units.get(u.type)
    if (!byGroup) this.#units.set(u.type, (byGroup = new Map()))
    if (!byGroup.has(u.group)) this.#unitCount++
    byGroup.set(u.group, u)
    u.rows.forEach((r, i) => { this.#order.set(r, u.order[i]); this.#claimPath(r.kind === 'current' ? this.#cur : this.#fb, r, affected) })
    if (u.problems.length) { this.#problemUnits.add(u); this.#problemList = null }
    if (typeof u.docs === 'string') this.index.groupOfDoc.set(u.docs, u.group)
    else if (u.docs) for (const id of u.docs) this.index.groupOfDoc.set(id, u.group)
    for (const dep of u.deps) {
      let s = this.#revDeps.get(dep)
      if (!s) this.#revDeps.set(dep, (s = new Set()))
      s.add(u)
    }
  }

  /** Take a unit out (a write removes every changed unit before it adds the new ones: a document is in one unit). */
  #remove(u: Unit, affected: Set<string>, removed: RouteRow[]) {
    const byGroup = this.#units.get(u.type)
    if (byGroup?.get(u.group) === u) { byGroup.delete(u.group); this.#unitCount-- }
    for (const r of u.rows) { this.#unclaimPath(r.kind === 'current' ? this.#cur : this.#fb, r, affected); removed.push(r) }
    if (this.#problemUnits.delete(u)) this.#problemList = null
    if (typeof u.docs === 'string') this.index.groupOfDoc.delete(u.docs)
    else if (u.docs) for (const id of u.docs) this.index.groupOfDoc.delete(id)
    for (const dep of u.deps) {
      const s = this.#revDeps.get(dep)
      if (s?.delete(u) && !s.size) this.#revDeps.delete(dep)
    }
  }

  /** Add a candidate row to its path; `affected` null: the full build (sorted once at the end). */
  #claimPath(m: Map<string, Claims>, r: RouteRow, affected: Set<string> | null) {
    const k = keyOf(r)
    affected?.add(k)
    const c = m.get(k)
    if (c === undefined) m.set(k, r)
    else if (!Array.isArray(c)) m.set(k, !affected || this.#cmp(c, r) <= 0 ? [c, r] : [r, c])
    else if (!affected) c.push(r)
    else sortedInsert(c, r, this.#cmp)
  }

  #unclaimPath(m: Map<string, Claims>, r: RouteRow, affected: Set<string>) {
    const k = keyOf(r)
    affected.add(k)
    const c = m.get(k)
    if (c === r) m.delete(k)
    else if (Array.isArray(c)) {
      const i = c.indexOf(r)
      if (i >= 0) c.splice(i, 1)
      if (c.length === 1) m.set(k, c[0])
    }
  }

  /** The row that wins a path: the oldest current row, else the first fallback row, else an archive or app route. */
  #winner(k: string): RouteRow | undefined { return firstOf(this.#cur.get(k)) ?? firstOf(this.#fb.get(k)) ?? this.#statics.get(k) }

  /** Bring one path up to date; true when its row changed. */
  #resolve(k: string): boolean {
    const idx = this.index
    const before = idx.byKey.get(k)
    const now = this.#winner(k)
    this.#setConflicts(k)
    if (before === now) return false
    if (before) {
      sortedRemove(idx.rows, before, this.#cmp)
      const gk = `${before.site}\u0000${before.groupId}`
      const g = idx.byGroup.get(gk)
      if (g) { const i = g.indexOf(before); if (i >= 0) g.splice(i, 1); if (!g.length) idx.byGroup.delete(gk) }
      if (this.#claimed) this.#claim(before, -1)
    }
    if (now) {
      idx.byKey.set(k, now)
      sortedInsert(idx.rows, now, this.#cmp)
      const gk = `${now.site}\u0000${now.groupId}`
      let g = idx.byGroup.get(gk)
      if (!g) idx.byGroup.set(gk, (g = []))
      sortedInsert(g, now, this.#cmp)
      if (this.#claimed) this.#claim(now, 1)
      if (!before) this.#lowerAdd(k)
    } else {
      idx.byKey.delete(k)
      this.#lowerRemove(k)
    }
    return true
  }

  /**
   * byLowerKey (case-insensitive lookups) is the first row in row order among the paths that differ only in case.
   * #lower lists those paths for a lowercased key that some path not in lower case maps to; a path already in lower
   * case and alone (the common case) needs no entry.
   */
  #lowerAdd(k: string) {
    const lower = k.toLowerCase()
    const list = this.#lower.get(lower)
    if (list) list.push(k)
    else if (k !== lower) this.#lower.set(lower, this.index.byKey.has(lower) ? [lower, k] : [k])
  }
  #lowerRemove(k: string) {
    const lower = k.toLowerCase()
    const list = this.#lower.get(lower)
    if (!list) return
    const i = list.indexOf(k)
    if (i >= 0) list.splice(i, 1)
    if (!list.some((x) => x !== lower)) this.#lower.delete(lower)
  }
  #relower(lower: string) {
    const list = this.#lower.get(lower)
    let best: RouteRow | undefined
    if (!list) best = this.index.byKey.get(lower)
    else for (const x of list) { const r = this.index.byKey.get(x)!; if (!best || this.#cmp(r, best) < 0) best = r }
    if (best) this.index.byLowerKey.set(lower, best)
    else this.index.byLowerKey.delete(lower)
  }

  #claim(r: RouteRow, n: number) {
    if (r.kind !== 'current' || r.origin) return
    const k = `${r.site}|${redirectKey(r.path)}`
    const v = (this.#claimed!.get(k) ?? 0) + n
    if (v > 0) this.#claimed!.set(k, v)
    else this.#claimed!.delete(k)
  }

  /** Conflicts of a path's current candidates (sorted): every later document against the first one. */
  #conflictsOf(claims: RouteRow[]): [RouteConflict, RouteRow][] {
    if (claims.length < 2) return NONE
    const owner = claims[0]
    const out: [RouteConflict, RouteRow][] = []
    for (let i = 1; i < claims.length; i++) {
      const row = claims[i]
      if (owner.docId === row.docId) continue // the same document in two languages (strategy "none"): the first language keeps it
      const cfg = this.index.configs.get(row.site) ?? { primaryOrigin: '' }
      out.push([{ site: row.site, origin: row.origin, path: row.path, url: absoluteUrl(cfg, row.origin, row.path), lang: row.lang, id: row.docId, type: row.type,
        conflictsWith: { id: owner.docId, type: owner.type, lang: owner.lang } }, row])
    }
    return out
  }

  #setConflicts(k: string) {
    const old = this.#conflicts.get(k)
    const claims = this.#cur.get(k)
    if (!old && !Array.isArray(claims)) return
    if (old) for (const c of old) this.#conflictRow.delete(c)
    const next = Array.isArray(claims) ? this.#conflictsOf(claims) : NONE
    if (next.length) {
      for (const [c, row] of next) this.#conflictRow.set(c, row)
      this.#conflicts.set(k, next.map(([c]) => c))
    } else this.#conflicts.delete(k)
    if (old || next.length) this.#conflictList = null
  }

  #sortedConflicts(): RouteConflict[] {
    const all: RouteConflict[] = []
    for (const l of this.#conflicts.values()) all.push(...l)
    return all.sort((a, b) => this.#cmp(this.#conflictRow.get(a)!, this.#conflictRow.get(b)!))
  }

  #sortedProblems(): RouteProblem[] {
    const all: { p: RouteProblem; rank: Rank }[] = []
    for (const u of this.#problemUnits) u.problems.forEach((p, i) => all.push({ p, rank: u.problemRank[i] }))
    return all.sort((a, b) => cmpRank(a.rank, b.rank)).map((x) => x.p)
  }

  /** Archive pages and app-defined routes (fixed by the settings), in the order buildRouteIndex adds them. */
  #staticRows(): Map<string, RouteRow> {
    const out = new Map<string, RouteRow>()
    let seq = 0
    const put = (row: RouteRow) => { const k = keyOf(row); if (!out.has(k)) { out.set(k, row); this.#order.set(row, seq++) } }
    for (const cfg of this.configs) {
      if (!cfg.languages.length) continue
      for (const [type] of this.index.types) {
        const p = cfg.permalinks[type]
        if (!p?.archive) continue
        for (const lang of cfg.languages) {
          const base = permalinkBase(patternFor(p, lang.id))
          if (base) put({ site: cfg.site, ...placePath(cfg, lang, base), lang: lang.id, docId: '', groupId: `archive:${type}`, type, kind: 'archive' })
        }
      }
      for (const [key, byLang] of Object.entries(cfg.pathnames)) {
        if (pathnameParams(key).length) continue
        for (const lang of cfg.languages) put({ site: cfg.site, ...placePath(cfg, lang, byLang[lang.id] === '/' ? '' : byLang[lang.id] ?? key), lang: lang.id, docId: '', groupId: `app:${key}`, type: '', kind: 'app' })
      }
    }
    return out
  }

  /** The full build's resolution: every path once, rows sorted once. */
  #resolveAll() {
    const idx = this.index
    const won: [string, RouteRow][] = []
    for (const m of [this.#cur, this.#fb, this.#statics] as Map<string, Claims>[]) {
      for (const k of m.keys()) {
        if (idx.byKey.has(k)) continue
        const r = this.#winner(k)!
        idx.byKey.set(k, r)
        won.push([k, r])
        if (Array.isArray(this.#cur.get(k))) this.#setConflicts(k)
      }
    }
    won.sort((a, b) => this.#cmp(a[1], b[1]))
    for (const [k, r] of won) {
      idx.rows.push(r)
      const lower = k.toLowerCase()
      if (!idx.byLowerKey.has(lower)) idx.byLowerKey.set(lower, r)
      const gk = `${r.site}\u0000${r.groupId}`
      const g = idx.byGroup.get(gk)
      if (g) g.push(r)
      else idx.byGroup.set(gk, [r])
    }
    for (const [k] of won) if (k !== k.toLowerCase()) this.#lowerAdd(k)
  }
}

const conflictKey = (c: RouteConflict) => `${c.site}|${c.origin}|${c.path}|${c.id}|${c.conflictsWith.id}`

/** Insert into an array sorted by `cmp` (binary search). */
function sortedInsert<T>(list: T[], x: T, cmp: (a: T, b: T) => number) {
  let lo = 0, hi = list.length
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (cmp(list[mid], x) <= 0) lo = mid + 1; else hi = mid }
  list.splice(lo, 0, x)
}

/** Remove an item from an array sorted by `cmp`. */
function sortedRemove<T>(list: T[], x: T, cmp: (a: T, b: T) => number) {
  let lo = 0, hi = list.length
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (cmp(list[mid], x) < 0) lo = mid + 1; else hi = mid }
  for (let i = lo; i < list.length && cmp(list[i], x) === 0; i++) if (list[i] === x) { list.splice(i, 1); return }
  const i = list.indexOf(x) // orders that compare equal (localeCompare ties): still remove it
  if (i >= 0) list.splice(i, 1)
}
