// WS-K (TES-131): the server side of the route index.
//  - Current, fallback and archive URLs are computed in memory by the pure engine (permalinks.ts) from the published
//    view. Both storage modes share it, like the query mirror and the reverse-reference index (ARCHITECTURE §17).
//  - TES-570: the published index is a RouteEngine (route-engine.ts): built once per dataset, schema version and
//    routing settings, then kept up to date by every commit (the `routes` commit listener, `advance`), so a write
//    costs the documents it touches and the ones whose URLs depend on them, not the dataset. It is rebuilt when the
//    chain of commits breaks (a write by another process, a rolled-back write, a write of more than a quarter of the
//    dataset), the schema version changes or the routing settings change.
//  - `route_paths` (000_baseline.sql, in the admin database of both modes) keeps the last synced snapshot. A sync diffs
//    the fresh index against it: paths that disappeared become `previous` rows (answered with 308), new paths replace
//    stale rows. Syncs run after every publish/unpublish/delete, after routing settings change, and lazily before a
//    resolve when the content changed outside the API (bulk imports). A sync reads and writes only the paths that
//    changed since the last one, and the rows of documents that appeared or disappeared since (`#pending`); a full
//    sync (every row) runs when that is unknown: the first sync of a dataset in this process, after the index was
//    rebuilt, after settings changes and for POST /v1/projects/:pid/routes/rebuild (syncProject).
//  - Publishing a document whose URL another document already has fails with 409 path_conflict (checkWrite).
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Doc } from '../query/index.ts'
import type { ContentStore, Dataset, PreparedWrite, Project, ProjectSettings } from '../store/types.ts'
import type { AdminStore } from '../store/sqlite/admin-store.ts'
import type { SchemaService } from '../schema/service.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { TypeDef, ValidationIssue } from '../schema/types.ts'
import type { ContentService, Ctx } from '../content/service.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { scopeReads, limitsTypes, type Access } from '../auth/permissions.ts'
import { privacyOf, isPrivateDoc } from '../content/visibility.ts'
import {
  type RouteConflict, type RouteDoc, type RouteIndex, type RouteRow, type RoutingConfig, type SettingsLike, type TypeLike,
  buildRouteIndex, documentPaths, routeKey, routingConfigs, typeRouteInfo,
} from './permalinks.ts'
import { linkFor, sitemapRows, type PreviousLookup, type PreviousRow, type SitemapRow } from './resolver.ts'
import type { RedirectService } from './redirects.ts'
import { baseOf } from '../lib/names.ts'
import { RouteEngine, type RouteChange } from './route-engine.ts'

type Perspective = 'published' | 'drafts'

/** The routing-relevant part of project settings (a change invalidates every index of the project). */
export function routingStamp(s: Partial<ProjectSettings>): string {
  const sites = (s.sites ?? []).map((x) => ({ id: x.id, url: x.url, i18n: x.i18n }))
  return createHash('sha1').update(JSON.stringify([s.i18n ?? null, sites, s.preview?.url ?? null])).digest('hex').slice(0, 16)
}

/** Schema types as the engine sees them (expanded: taxonomies are document types here). */
export const routeTypes = (schema: SchemaIndex): TypeLike[] => schema.documentTypes() as TypeLike[]

/**
 * Index over an arbitrary document set (dry runs, write checks). TES-455: private documents (of types with per-document
 * visibility) have no URL: they resolve to 404 and stay out of sitemaps, llms.txt and separe::url().
 */
export function indexFor(settings: SettingsLike, schema: SchemaIndex, docs: Iterable<Doc>): RouteIndex {
  const list: RouteDoc[] = []
  const priv = privacyOf(schema)
  for (const d of docs) if (!d._id.startsWith('drafts.') && !isPrivateDoc(d, priv)) list.push(d)
  return buildRouteIndex({ configs: routingConfigs(settings), types: routeTypes(schema), docs: list })
}

/**
 * A principal that cannot read some types (C15 type scopes) must not see their URLs. The index holds public documents
 * only (indexFor), so the type part of the read rule is all that is left to apply.
 * TES-532: published routes of a public dataset are what an anonymous visitor sees, so every caller gets them (a
 * type-limited token gets no fewer URLs than the public: SEO meta, GEO, sitemaps). The type scope applies to drafts
 * and to private datasets.
 */
export function visibleIndex(index: RouteIndex, access: Access | undefined, view: { ds: Pick<Dataset, 'visibility'>; perspective: string }): RouteIndex {
  if (!access || !limitsTypes(access)) return index
  if (view.perspective === 'published' && view.ds.visibility === 'public') return index
  return index.filter((r) => !r.type || scopeReads(access, r.type))
}

interface Cached { stamp: string; index: RouteIndex }
/** TES-570: the published index of a dataset: valid at `gen` for the schema version and routing settings in `base`. */
interface Published { base: string; gen: number; engine: RouteEngine }
/** TES-570: what changed since the last sync: paths whose row changed, documents that appeared or disappeared. */
interface Pending { engine: RouteEngine; keys: Set<string>; docs: Set<string> }
type StoredRow = Record<string, string>
/** Ids or paths per IN list (well below the parameter limits of both engines). */
const IN_CHUNK = 200
const STORED = 'SELECT site_id, origin, path, lang, doc_id, group_id, type, kind FROM route_paths'

interface SyncResult { added: number; removed: number; previous: number; urls: Map<string, { before: Record<string, string>; after: Record<string, string> }> }

export class RouteService {
  admin: AdminStore
  store: ContentStore
  schemas: SchemaService
  content: ContentService
  /** TES-248: the redirect manager (automatic redirects when published URLs change). */
  redirects?: RedirectService
  #cache = new Map<string, Cached>()
  #published = new Map<string, Published>()
  #pending = new Map<string, Pending>()
  /** TES-570: syncs since start, by kind: every row (`full`) or only what changed since the last sync (`changed`). */
  readonly syncs = { full: 0, changed: 0 }
  #previous = new Map<string, Map<string, PreviousRow>>()
  #synced = new Map<string, string>()
  /**
   * TES-288: datasets known to have no `route_paths` rows, with the routing stamp of the check. A project without
   * routing then makes no route query in its commits (one Postgres round trip each). Learned from the check itself;
   * cleared by this service's syncs (a sync that wrote rows; POST …/routes/rebuild and settings changes sync every dataset)
   * and by dropping the dataset. Rows only appear through a sync, and syncs that add rows only happen while the project
   * routes a type, when the check is not consulted.
   */
  #noRows = new Map<string, string>()

  constructor(deps: { admin: AdminStore; store: ContentStore; schemas: SchemaService; content: ContentService }) {
    this.admin = deps.admin
    this.store = deps.store
    this.schemas = deps.schemas
    this.content = deps.content
  }

  get db(): DatabaseSync { return this.admin.db }

  stamp(project: Project, ds: Dataset): string {
    return `${this.store.generation(ds)}|${this.schemas.get(project.id).version}|${routingStamp(project.settings)}`
  }

  /** True when the project routes at least one type. */
  routed(project: Project): boolean { return Object.keys(project.settings.i18n?.permalinks ?? {}).length > 0 }

  /** The cached index of a dataset: published documents, or the drafts overlay (preview). */
  index(project: Project, ds: Dataset, perspective: Perspective = 'published'): RouteIndex {
    if (perspective === 'published') return this.#engine(project, ds).index
    const key = `${ds.id}|${perspective}`
    const stamp = this.stamp(project, ds)
    const hit = this.#cache.get(key)
    if (hit && hit.stamp === stamp) return hit.index
    const schema = this.schemas.get(project.id)
    const docs = this.content.view(ds, perspective).all()
    const index = indexFor(project.settings, schema, docs) // TES-455: without private documents
    this.#cache.set(key, { stamp, index })
    return index
  }

  /** Schema version and routing settings: a change of either rebuilds the published index. */
  #base(project: Project): string { return `${this.schemas.get(project.id).version}|${routingStamp(project.settings)}` }

  /** TES-570: the published index of a dataset, built once and then kept up to date by `advance`. */
  #engine(project: Project, ds: Dataset): RouteEngine {
    const gen = this.store.generation(ds)
    const base = this.#base(project)
    const hit = this.#published.get(ds.id)
    if (hit && hit.gen === gen && hit.base === base) return hit.engine
    const schema = this.schemas.get(project.id)
    const priv = privacyOf(schema) // TES-455: private documents have no URL
    const raw = this.store.load(ds)
    const engine = RouteEngine.build({ configs: routingConfigs(project.settings), types: routeTypes(schema), docs: this.content.view(ds, 'published').all(),
      source: (id) => raw.get(id), keep: (d) => !isPrivateDoc(d as Doc, priv) })
    this.#published.set(ds.id, { base, gen, engine })
    return engine
  }

  /**
   * TES-570: the `routes` commit listener (every write, drafts and quiet writes included, inside the commit
   * transaction): the published index follows the write, and the paths and documents it changed are noted for the next
   * sync. A write the index cannot follow drops it (rebuilt on the next read, and the next sync is full).
   */
  advance(ctx: Ctx, write: PreparedWrite): void {
    const { ds } = ctx
    const hit = this.#published.get(ds.id)
    if (!hit) return
    const applied = this.store.lastApplied(ds)
    const touched = new Set<string>()
    for (const d of write.upserts) touched.add(baseOf(d._id))
    for (const id of write.deletes) touched.add(baseOf(id))
    const prev = write.previous
    if (!applied || !prev || hit.gen !== applied.from || hit.base !== this.#base(ctx.project) || (touched.size > 2000 && touched.size * 4 > hit.engine.size)) {
      this.#published.delete(ds.id)
      this.#pending.delete(ds.id)
      return
    }
    const raw = this.store.load(ds)
    const changes = new Map<string, RouteChange>()
    for (const d of write.upserts) if (!d._id.startsWith('drafts.')) changes.set(d._id, { before: prev.get(d._id), after: raw.get(d._id) })
    for (const id of write.deletes) if (!id.startsWith('drafts.')) changes.set(id, { before: prev.get(id), after: raw.get(id) })
    const moved = changes.size ? hit.engine.apply(changes) : undefined
    hit.gen = applied.to
    const p = this.#pending.get(ds.id)
    if (!p || p.engine !== hit.engine) return
    for (const k of moved ?? []) p.keys.add(k)
    // A document that appeared or disappeared (published or draft) changes what happens to its stored rows.
    const had = (id: string) => (prev.has(id) ? !!prev.get(id) : raw.has(id))
    for (const id of touched) if ((had(id) || had(`drafts.${id}`)) !== (raw.has(id) || raw.has(`drafts.${id}`))) p.docs.add(id)
  }

  /** 0.18: the published sitemap rows of a site as `access` sees it, before plugin `sitemap` hooks (SEO sitemap check). */
  sitemap(project: Project, ds: Dataset, access: Access | undefined, opts: { site?: string | null; fallbackOrigin?: string } = {}): SitemapRow[] {
    this.ensureSynced(project, ds)
    return sitemapRows(visibleIndex(this.index(project, ds, 'published'), access, { ds, perspective: 'published' }), opts)
  }

  // ---------------------------------------------------------------- previous paths (route_paths)

  #loadPrevious(project: Project, ds: Dataset): Map<string, PreviousRow> {
    const rows = this.db.prepare(`SELECT site_id, origin, path, lang, doc_id, group_id, type FROM route_paths WHERE project_id = ? AND dataset = ? AND kind = 'previous'`)
      .all(project.id, ds.id) as Record<string, string>[]
    const m = new Map<string, PreviousRow>()
    for (const r of rows) m.set(routeKey(r.site_id, r.origin, r.path), { site: r.site_id, origin: r.origin, path: r.path, lang: r.lang, docId: r.doc_id, groupId: r.group_id, type: r.type })
    this.#previous.set(ds.id, m)
    return m
  }

  previous(project: Project, ds: Dataset): PreviousLookup {
    const m = this.#previous.get(ds.id) ?? this.#loadPrevious(project, ds)
    return (site, origin, path) => m.get(routeKey(site, origin, path)) ?? m.get(routeKey(site, origin, path).toLowerCase())
  }

  /** Sync when the content or settings changed since the last sync (e.g. bulk imports outside the API). */
  ensureSynced(project: Project, ds: Dataset): void {
    if (this.#synced.get(ds.id) !== this.stamp(project, ds)) this.sync(project, ds)
  }

  /**
   * Diff the fresh index against the stored snapshot in one transaction. Vanished current paths of documents that
   * still exist become `previous` rows; a path claimed again replaces its stale row; rows of deleted documents go.
   * TES-570: only the paths that changed since the last sync and the rows of documents that appeared or disappeared
   * since are read and written, when this process followed every write since (else, or with `full`, every row).
   */
  sync(project: Project, ds: Dataset, opts: { full?: boolean } = {}): SyncResult {
    const engine = this.#engine(project, ds)
    const p = this.#pending.get(ds.id)
    const incremental = !opts.full && p?.engine === engine
    const r = incremental ? this.#syncChanged(project, ds, engine, p) : this.#syncAll(project, ds, engine)
    this.syncs[incremental ? 'changed' : 'full']++
    this.#pending.set(ds.id, { engine, keys: new Set(), docs: new Set() })
    this.#synced.set(ds.id, this.stamp(project, ds))
    return r
  }

  #syncAll(project: Project, ds: Dataset, engine: RouteEngine): SyncResult {
    const stored = this.db.prepare(`${STORED} WHERE project_id = ? AND dataset = ?`).all(project.id, ds.id) as StoredRow[]
    const fresh = new Map<string, RouteRow>()
    for (const r of engine.index.rows) if (r.kind !== 'archive' && r.kind !== 'app') fresh.set(routeKey(r.site, r.origin, r.path), r)
    const old = new Map(stored.map((r) => [routeKey(r.site_id, r.origin, r.path), r]))
    const r = this.#write(project, ds, engine, old, fresh)
    this.#loadPrevious(project, ds)
    return r
  }

  /** The paths in `p.keys` and the stored rows of the documents in `p.docs`: all that can differ from the last sync. */
  #syncChanged(project: Project, ds: Dataset, engine: RouteEngine, p: Pending): SyncResult {
    if (!p.keys.size && !p.docs.size) return { added: 0, removed: 0, previous: 0, urls: new Map() }
    const old = new Map<string, StoredRow>()
    const keys = new Set(p.keys)
    const docs = [...p.docs]
    for (let i = 0; i < docs.length; i += IN_CHUNK) {
      const ids = docs.slice(i, i + IN_CHUNK)
      const rows = this.db.prepare(`${STORED} WHERE project_id = ? AND dataset = ? AND doc_id IN (${ids.map(() => '?').join(',')})`).all(project.id, ds.id, ...ids) as StoredRow[]
      for (const r of rows) {
        const k = routeKey(r.site_id, r.origin, r.path)
        old.set(k, r)
        keys.add(k)
      }
    }
    // The other paths by the primary key (site, origin, path), one site and origin at a time.
    const bySite = new Map<string, { site: string; origin: string; paths: string[] }>()
    for (const k of keys) {
      if (old.has(k)) continue
      const [site, origin, path] = k.split('\u0000')
      const sk = `${site}\u0000${origin}`
      let g = bySite.get(sk)
      if (!g) bySite.set(sk, (g = { site, origin, paths: [] }))
      g.paths.push(path)
    }
    for (const g of bySite.values()) {
      for (let i = 0; i < g.paths.length; i += IN_CHUNK) {
        const paths = g.paths.slice(i, i + IN_CHUNK)
        const rows = this.db.prepare(`${STORED} WHERE project_id = ? AND dataset = ? AND site_id = ? AND origin = ? AND path IN (${paths.map(() => '?').join(',')})`)
          .all(project.id, ds.id, g.site, g.origin, ...paths) as StoredRow[]
        for (const r of rows) old.set(routeKey(r.site_id, r.origin, r.path), r)
      }
    }
    const rows: RouteRow[] = []
    for (const k of keys) { const r = engine.index.byKey.get(k); if (r && r.kind !== 'archive' && r.kind !== 'app') rows.push(r) }
    const fresh = new Map<string, RouteRow>()
    for (const r of engine.sortRows(rows)) fresh.set(routeKey(r.site, r.origin, r.path), r)
    // Stored rows in key order, the order of the primary key a full sync reads them in.
    const sorted = new Map([...old].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    return this.#write(project, ds, engine, sorted, fresh, this.#previous.get(ds.id))
  }

  /**
   * Write the difference between `old` (stored rows) and `fresh` (index rows) of the same paths. `prev`: the cached
   * previous paths, kept up to date here (a full sync reloads them instead).
   */
  #write(project: Project, ds: Dataset, engine: RouteEngine, old: Map<string, StoredRow>, fresh: Map<string, RouteRow>, prev?: Map<string, PreviousRow>): SyncResult {
    const raw = this.store.load(ds)
    const exists = (id: string) => raw.has(id) || raw.has(`drafts.${id}`)
    const urls: SyncResult['urls'] = new Map()
    const note = (id: string, side: 'before' | 'after', lang: string, path: string) => {
      let u = urls.get(id)
      if (!u) urls.set(id, (u = { before: {}, after: {} }))
      if (!u[side][lang]) u[side][lang] = path
    }
    let added = 0, removed = 0, previous = 0
    const now = nowIso()
    // TES-248: URL moves (old current path → the same document's new path in the same language and site).
    const moves: { site: string; lang: string; docId: string; from: string; to: string }[] = []
    const ins = this.db.prepare(`INSERT INTO route_paths (project_id,dataset,site_id,origin,path,lang,doc_id,group_id,type,kind,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (project_id,dataset,site_id,origin,path) DO UPDATE SET lang=excluded.lang, doc_id=excluded.doc_id, group_id=excluded.group_id, type=excluded.type, kind=excluded.kind, updated_at=excluded.updated_at`)
    const toPrev = this.db.prepare(`UPDATE route_paths SET kind = 'previous', updated_at = ? WHERE project_id = ? AND dataset = ? AND site_id = ? AND origin = ? AND path = ?`)
    const del = this.db.prepare('DELETE FROM route_paths WHERE project_id = ? AND dataset = ? AND site_id = ? AND origin = ? AND path = ?')
    // Inside the content commit transaction (TES-147 outbox) the sync nests as a savepoint and commits with the write.
    const nested = this.db.isTransaction
    this.db.exec(nested ? 'SAVEPOINT route_sync' : 'BEGIN IMMEDIATE')
    try {
      for (const [key, r] of old) {
        if (fresh.has(key)) continue
        const gone = !exists(r.doc_id)
        if (r.kind !== 'previous') { removed++; note(r.doc_id, 'before', r.lang, r.path) }
        if (gone) { del.run(project.id, ds.id, r.site_id, r.origin, r.path); prev?.delete(key) }
        else if (r.kind === 'current') {
          toPrev.run(now, project.id, ds.id, r.site_id, r.origin, r.path); previous++
          prev?.set(key, { site: r.site_id, origin: r.origin, path: r.path, lang: r.lang, docId: r.doc_id, groupId: r.group_id, type: r.type })
          const to = engine.currentPath(r.site_id, r.doc_id, r.lang)
          if (to && !r.origin) moves.push({ site: r.site_id, lang: r.lang, docId: r.doc_id, from: r.path, to })
        }
        else if (r.kind === 'fallback') del.run(project.id, ds.id, r.site_id, r.origin, r.path)
      }
      for (const [key, r] of fresh) {
        const o = old.get(key)
        if (o && o.kind === r.kind && o.doc_id === r.docId && o.lang === r.lang && o.group_id === r.groupId) continue
        if (!o || o.kind === 'previous' || o.doc_id !== r.docId) { added++; note(r.docId, 'after', r.lang, r.path) }
        ins.run(project.id, ds.id, r.site, r.origin, r.path, r.lang, r.docId, r.groupId, r.type, r.kind, now)
        prev?.delete(key)
      }
      this.redirects?.afterSync(project, ds, moves, (site, key) => engine.claimed(site, key))
      this.db.exec(nested ? 'RELEASE route_sync' : 'COMMIT')
    } catch (e) {
      this.db.exec(nested ? 'ROLLBACK TO route_sync' : 'ROLLBACK')
      if (nested) this.db.exec('RELEASE route_sync')
      if (prev) this.#previous.delete(ds.id) // reloaded on the next lookup
      throw e
    }
    // TES-288: only forget, never conclude "empty" here: a sync nested in a commit may still roll back.
    if (fresh.size || old.size) this.#noRows.delete(ds.id)
    return { added, removed, previous, urls }
  }

  /** Sync every dataset of a project in full (settings changes, POST …/routes/rebuild, restores). */
  syncProject(project: Project): Record<string, Omit<SyncResult, 'urls'>> {
    const out: Record<string, Omit<SyncResult, 'urls'>> = {}
    for (const ds of this.admin.datasets(project.id)) { const { urls: _u, ...r } = this.sync(project, ds, { full: true }); out[ds.name] = r }
    return out
  }

  /**
   * TES-960: a project without sites stores its paths under the site ''. When it gets sites, its website is the first of
   * them (and the other way round when the last sites are removed): the stored paths and the automatic redirects go with
   * it, so an address that was renamed earlier still answers with a redirect. Between the sync under the old settings
   * and the one under the new ones.
   */
  carrySite(projectId: string, from: string, to: string): void {
    const nested = this.db.isTransaction
    this.db.exec(nested ? 'SAVEPOINT carry_site' : 'BEGIN IMMEDIATE')
    try {
      this.db.prepare(`DELETE FROM route_paths WHERE project_id = ? AND site_id = ? AND EXISTS (SELECT 1 FROM route_paths o
        WHERE o.project_id = route_paths.project_id AND o.dataset = route_paths.dataset AND o.site_id = ? AND o.origin = route_paths.origin AND o.path = route_paths.path)`).run(projectId, to, from)
      this.db.prepare('UPDATE route_paths SET site_id = ? WHERE project_id = ? AND site_id = ?').run(to, projectId, from)
      this.redirects?.carrySite(projectId, from, to)
      this.db.exec(nested ? 'RELEASE carry_site' : 'COMMIT')
    } catch (e) {
      this.db.exec(nested ? 'ROLLBACK TO carry_site' : 'ROLLBACK')
      if (nested) this.db.exec('RELEASE carry_site')
      throw e
    }
    for (const ds of this.admin.datasets(projectId)) { this.#previous.delete(ds.id); this.#synced.delete(ds.id) }
  }

  dropDataset(ds: Dataset) {
    this.db.prepare('DELETE FROM route_paths WHERE dataset = ?').run(ds.id)
    this.#cache.delete(`${ds.id}|published`); this.#cache.delete(`${ds.id}|drafts`)
    this.#published.delete(ds.id); this.#pending.delete(ds.id)
    this.#previous.delete(ds.id); this.#synced.delete(ds.id); this.#noRows.delete(ds.id)
  }

  /** TES-288: does the dataset have stored route rows (current or previous)? Remembered while the answer is no. */
  hasRows(project: Project, ds: Dataset): boolean {
    const stamp = routingStamp(project.settings)
    if (this.#noRows.get(ds.id) === stamp) return false
    const has = !!this.db.prepare('SELECT 1 FROM route_paths WHERE project_id = ? AND dataset = ? LIMIT 1').get(project.id, ds.id)
    if (has) this.#noRows.delete(ds.id)
    else this.#noRows.set(ds.id, stamp)
    return has
  }

  /** After a commit with published changes: sync and return each event document's URLs (for webhook payloads). */
  afterCommit(ctx: Ctx, events: { doc: Doc }[]): (id: string) => { urls?: Record<string, string>; previousUrls?: Record<string, string> } | undefined {
    if (!this.routed(ctx.project) && !this.hasRows(ctx.project, ctx.ds)) return () => undefined
    const r = this.sync(ctx.project, ctx.ds)
    const index = this.index(ctx.project, ctx.ds)
    const cfg = index.config()
    return (id) => {
      const base = baseOf(id)
      if (!events.some((e) => baseOf(e.doc._id) === base)) return undefined
      const now: Record<string, string> = {}
      for (const row of index.groupRowsOf(cfg?.site ?? '', base)) if (row.docId === base && row.kind === 'current' && !now[row.lang]) now[row.lang] = row.path
      const changed = r.urls.get(base)
      const before = changed ? Object.fromEntries(Object.entries(changed.before).filter(([l, p]) => now[l] !== p)) : {}
      if (!Object.keys(now).length && !Object.keys(before).length) return undefined
      return { urls: now, ...(Object.keys(before).length ? { previousUrls: before } : {}) }
    }
  }

  // ---------------------------------------------------------------- write pipeline hooks (ContentService.routes)

  /**
   * 409 path_conflict when a write makes a published document claim a URL another document already has. Only
   * conflicts this write introduces count (pre-existing ones, e.g. after a schema import, never block unrelated publishes).
   */
  checkWrite(ctx: Ctx, w: { upserts: Doc[]; deletes: string[] }): void {
    if (!this.routed(ctx.project)) return
    const permalinks = ctx.project.settings.i18n?.permalinks ?? {}
    if (!w.upserts.some((d) => !d._id.startsWith('drafts.') && permalinks[d._type])) return
    // TES-570: the conflicts of the paths the write can move, against the published index (not a second full index).
    const engine = this.#engine(ctx.project, ctx.ds)
    const raw = this.store.load(ctx.ds)
    const changes = new Map<string, RouteChange>()
    for (const d of w.upserts) if (!d._id.startsWith('drafts.')) changes.set(d._id, { before: raw.get(d._id), after: d })
    for (const id of w.deletes) if (!id.startsWith('drafts.')) changes.set(id, { before: raw.get(id), after: null })
    const touched = new Set(w.upserts.map((d) => baseOf(d._id)))
    // Name the document being written first, even when it is the older one and keeps the path in the index.
    const fresh = engine.newConflicts(changes).map((c) => touched.has(c.id) || !touched.has(c.conflictsWith.id) ? c
      : { ...c, id: c.conflictsWith.id, type: c.conflictsWith.type, lang: c.conflictsWith.lang, conflictsWith: { id: c.id, type: c.type, lang: c.lang } })
      // WS-S (TES-238): a document the writer cannot read is not named.
      .map((c) => touched.has(c.conflictsWith.id) || this.#ownerVisible(ctx, c.conflictsWith.id) ? c : { ...c, conflictsWith: { id: HIDDEN_OWNER, type: HIDDEN_OWNER, lang: c.conflictsWith.lang } })
    if (fresh.length) throw pathConflictError(fresh)
  }

  /** WS-S (TES-238, audit R-02): may this principal learn which published document owns a URL? */
  #ownerVisible(ctx: Ctx, id: string): boolean {
    const d = this.store.load(ctx.ds).get(id)
    return !!d && this.content.canRead(ctx, d, 'published')
  }

  /** Editor feedback (validateDocs): URL conflicts and broken parent chains as issues on the slug / parent field. */
  issues(ctx: Ctx, doc: Doc): ValidationIssue[] {
    const project = ctx.project
    const p = project.settings.i18n?.permalinks?.[doc._type]
    if (!p) return []
    const schema = this.schemas.get(project.id)
    const type = schema.get(doc._type)
    if (!type) return []
    const published = this.index(project, ctx.ds)
    const view = this.content.view(ctx.ds, 'published')
    const self = { ...doc, _id: baseOf(doc._id) } as RouteDoc
    const info = typeRouteInfo(type as TypeLike, p)
    const groupOf = (d: RouteDoc) => (typeof d._translationOf === 'string' && d._translationOf ? d._translationOf : baseOf(d._id))
    const members = (g: string) => view.byType(doc._type).filter((d) => groupOf(d) === g)
    const lookup = {
      doc: (id: string) => (id === self._id ? self : view.byId(id)) as RouteDoc | undefined,
      translation: (g: string, l: string) => (members(g).find((d) => ((d._lang as string | undefined) ?? project.settings.i18n.defaultLanguage) === l)) as RouteDoc | undefined,
    }
    const out: ValidationIssue[] = []
    const seen = new Set<string>()
    for (const cfg of published.configs.values()) {
      if (info.siteScoped && cfg.site && !(Array.isArray(doc._sites) && (doc._sites as string[]).includes(cfg.site))) continue
      for (const e of documentPaths(cfg, type as TypeLike, self, lookup)) {
        if (e.problem && e.problemCode !== 'slug_missing' && !seen.has(e.problem)) { // a missing slug is the required rule's job
          seen.add(e.problem)
          const field = info.parentField ?? info.slugField
          out.push({ path: field, keyedPath: field, code: 'path_invalid', level: 'error', message: e.problem })
        }
        if (!e.path || e.kind !== 'current') continue
        const lang = cfg.languages.find((l) => l.id === e.lang)!
        const owner = published.get(cfg.site, lang.origin, e.path)
        if (!owner || owner.kind !== 'current' || owner.docId === self._id || owner.groupId === groupOf(self)) continue
        const key = `${cfg.site}|${e.path}`
        if (seen.has(key)) continue
        seen.add(key)
        const path = info.slugLocalized ? `${info.slugField}.${e.lang}` : `${info.slugField}.current` // where the editor shows slug issues
        out.push({ path, keyedPath: path, code: 'path_conflict', level: 'error', received: e.path,
          message: `URL ${e.path}${cfg.site ? ` (${cfg.site})` : ''} is already used by ${this.#ownerVisible(ctx, owner.docId) ? `${owner.type} "${owner.docId}"` : 'a document outside your read scope'}`,
          hint: 'Change the slug (or the parent), or change the other document first. URLs are unique per site and domain.' })
      }
    }
    return out
  }

  /** Routed types replace the per-type slug uniqueness check with path uniqueness. */
  uniqueExempt(project: Project, type: string, path: string): boolean {
    const p = project.settings.i18n?.permalinks?.[type]
    if (!p) return false
    const f = p.slugField || 'slug'
    return path === `${f}.current` || (path.startsWith(`${f}.`) && path.endsWith('.current') && path.split('.').length === 3)
  }

  /** `separe::url(ref, $lang, $site?)` for a query perspective. */
  urlOf(project: Project, ds: Dataset, perspective: string, access?: Access): (ref: unknown, lang: unknown, site?: unknown) => string | null {
    if (!this.routed(project)) return () => null
    let index: RouteIndex | undefined
    return (ref, lang, site) => {
      if (!index) {
        const p = perspective === 'drafts' ? 'drafts' : 'published'
        index = visibleIndex(this.index(project, ds, p), access, { ds, perspective: p })
      }
      return linkFor(index, ref, lang, site)
    }
  }

  /**
   * URL impact of new settings: how many current URLs change, and conflicts the new settings introduce. TES-960:
   * `view` is a document as the change leaves it (documents given to a website). A project's one website is the first
   * site once it has sites, so its pages are compared by path: the same page at the same path has not changed.
   */
  impact(project: Project, next: Partial<ProjectSettings>, view?: (ds: Dataset) => (d: Doc) => Doc): { changed: number; removed: number; added: number; conflicts: RouteConflict[]; samples: { id: string; lang: string; site: string; from: string | null; to: string | null }[] } {
    const schema = this.schemas.get(project.id)
    const ds = this.admin.dataset(project.id, project.settings.defaultDataset)
    if (!ds) return { changed: 0, removed: 0, added: 0, conflicts: [], samples: [] }
    const before = this.index(project, ds)
    const docs = this.content.view(ds, 'published').all()
    const after = indexFor(next as SettingsLike, schema, view ? docs.map(view(ds)) : docs)
    const first = (x: Partial<ProjectSettings>) => x.sites?.[0]?.id ?? ''
    const same = !first(project.settings) !== !first(next) // sites appear or go: '' and the first site are one website
    const was = (site: string) => (same && site === first(project.settings) ? first(next) : site)
    const map = (idx: RouteIndex, site: (s: string) => string) => {
      const m = new Map<string, { at: string; url: string }>()
      for (const r of idx.rows) if (r.kind === 'current') { const url = idx.url(r); m.set(`${site(r.site)}|${r.docId}|${r.lang}`, { at: same ? r.origin + r.path : url, url }) }
      return m
    }
    const [a, b] = [map(before, was), map(after, (s) => s)]
    let changed = 0, removed = 0, added = 0
    const samples: { id: string; lang: string; site: string; from: string | null; to: string | null }[] = []
    const sample = (k: string, from: string | null, to: string | null) => {
      if (samples.length >= 20) return
      const [site, id, lang] = k.split('|')
      samples.push({ id, lang, site, from, to })
    }
    for (const [k, { at, url }] of a) {
      const n = b.get(k)
      if (n === undefined) { removed++; sample(k, url, null) }
      else if (n.at !== at) { changed++; sample(k, url, n.url) }
    }
    for (const [k, { url }] of b) if (!a.has(k)) { added++; sample(k, null, url) }
    return { changed, removed, added, conflicts: newConflicts(before.conflicts.map((c) => ({ ...c, site: was(c.site) })), after.conflicts), samples }
  }

  configs(project: Project): RoutingConfig[] { return routingConfigs(project.settings) }
}

const conflictKey = (c: RouteConflict) => `${c.site}|${c.origin}|${c.path}|${c.id}|${c.conflictsWith.id}`
const newConflicts = (before: RouteConflict[], after: RouteConflict[]) => {
  const known = new Set(before.map(conflictKey))
  return after.filter((c) => !known.has(conflictKey(c)))
}

/** WS-S (TES-238): id and type of a conflicting document the principal cannot read. */
export const HIDDEN_OWNER = '(hidden)'

export function pathConflictError(conflicts: RouteConflict[]): SepareError {
  const c = conflicts[0]
  const owner = c.conflictsWith.id === HIDDEN_OWNER ? 'a document outside your read scope' : `${c.conflictsWith.type} "${c.conflictsWith.id}"`
  return new SepareError(409, 'path_conflict',
    `URL ${c.path}${c.site ? ` on site "${c.site}"` : ''} (${c.lang}) of ${c.type} "${c.id}" is already used by ${owner}` +
    (conflicts.length > 1 ? ` (+${conflicts.length - 1} more)` : ''),
    { details: { conflicts }, hint: 'Change the slug or parent of one of the documents, or adjust the permalink pattern. URLs are unique per site and domain.' })
}

export type { TypeDef }
