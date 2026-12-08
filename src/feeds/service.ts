// 0.99 (TES-557): the feeds module's service: one memo (src/cache/computed.ts, as the sitemap uses it) for the site's
// configuration and catalog, the item selection of a site and language, and each rendered feed. Every key names all
// inputs (content version, routing settings, schema version, feed settings, site, language, scope, format, caller), so
// nothing is invalidated: a change makes new keys and old entries age out.
import type { App } from '../server/context.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'
import type { RouteIndex } from '../i18n/permalinks.ts'
import type { DatasetView } from '../query/evaluate.ts'
import { ComputedCache, stampKey } from '../cache/computed.ts'
import { httpCachePolicy } from '../cache/settings.ts'
import { routingStamp, visibleIndex } from '../i18n/routeIndex.ts'
import { limitsTypes, scopeReads } from '../auth/permissions.ts'
import { filterView } from '../query/index.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { VERSION } from '../version.ts'
import { feedsStamp, itemAuthorIds, siteFeedConfig, type FeedFormat, type SiteFeedConfig } from './config.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { feedCatalog, feedEntries, feedModel, feedSelection, type FeedCatalog, type FeedSelection, type FeedSpec } from './build.ts'
import { renderFeed } from './render.ts'

export interface FeedRequest { project: Project; ds: Dataset; access?: Access; site?: string | null; fallbackOrigin?: string }
export interface RenderedFeed { body: string; bytes: number; lastModified: string | null; items: number; types: string[] }

type Value = { bytes: number } & ({ kind: 'catalog'; catalog: FeedCatalog; index: RouteIndex; view: DatasetView } | { kind: 'selection'; selection: FeedSelection } | ({ kind: 'feed' } & RenderedFeed))

/** What a caller-specific answer depends on: callers with one scope share entries; anonymous callers share theirs. */
export function accessStamp(a: Access | undefined): string {
  if (!a || a.principal.kind === 'anonymous') return 'anonymous'
  const p = a.principal as { kind: string; user?: { id: string }; token?: { id: string }; credential?: { id: string } }
  return stampKey(p.kind, p.user?.id ?? p.token?.id ?? '', p.credential?.id ?? '', [...a.perms].sort(), a.datasets, a.types, a.userTypes ?? null, a.extraTypes ?? null)
}

export class FeedService {
  app: App
  // Feeds are small (at most 100 items); 64 MB keeps thousands of them and the selections of large sites.
  memo = new ComputedCache<Value>({ maxEntries: 2048, maxBytes: 64 * 1024 * 1024, maxEntryBytes: 32 * 1024 * 1024, sizeOf: (v) => v.bytes })

  constructor(app: App) { this.app = app }

  /** The key of everything a project's feeds read: content, routing, schema, feed settings and the caller. */
  stamp(r: FeedRequest): string {
    const { project, ds } = r
    return stampKey('feeds', project.id, ds.id, this.app.admin.contentVersion(ds.id), routingStamp(project.settings), this.app.schemas.get(project.id).version,
      feedsStamp(project), this.app.config.publicUrl, project.settings.cache ?? null, r.site ?? '', r.fallbackOrigin ?? '', accessStamp(r.access))
  }

  /** The published route index as the caller sees it, and the public view of the dataset (for type-limited callers, narrowed too). */
  #inputs(r: FeedRequest): { index: RouteIndex; view: DatasetView } {
    this.app.routes.ensureSynced(r.project, r.ds)
    const index = visibleIndex(this.app.routes.index(r.project, r.ds, 'published'), r.access, { ds: r.ds, perspective: 'published' })
    let view = this.app.content.publicView(r.ds, r.project.id)
    if (r.access && limitsTypes(r.access) && r.ds.visibility !== 'public') { const a = r.access; view = filterView(view, (d) => ASSET_TYPES.has(d._type) || scopeReads(a, d._type)) }
    return { index, view }
  }

  /** The feed configuration of a site (`site` unknown or empty: the first site). */
  configOf(project: Project, index: RouteIndex, site?: string | null): SiteFeedConfig {
    const cfg = (site && index.configs.get(site)) || index.config()
    const routed = new Set(index.types.keys())
    const titles = new Map([...index.types].map(([k, v]) => [k, v.titleField]))
    return siteFeedConfig(project.settings, this.app.schemas.get(project.id), cfg?.site ?? '', routed, titles)
  }

  /** The catalog of a site's feeds (memoized). */
  async catalog(r: FeedRequest): Promise<{ catalog: FeedCatalog; index: RouteIndex; view: DatasetView; stamp: string }> {
    const stamp = this.stamp(r)
    const v = await this.memo.get(`${stamp}:catalog`, () => {
      const { index, view } = this.#inputs(r)
      const config = this.configOf(r.project, index, r.site)
      const site = (r.project.settings.sites ?? []).find((s) => s.id === config.site)
      const catalog = feedCatalog({ config, index, schema: this.app.schemas.get(r.project.id), view, siteTitle: site?.name || r.project.name,
        separeBase: `${this.app.config.publicUrl}/p/${encodeURIComponent(r.project.id)}/v1/feeds/${encodeURIComponent(r.ds.name)}`, fallbackOrigin: r.fallbackOrigin })
      return { kind: 'catalog' as const, catalog, index, view, bytes: 2048 + catalog.feeds.length * 600 }
    }) as Extract<Value, { kind: 'catalog' }>
    return { catalog: v.catalog, index: v.index, view: v.view, stamp }
  }

  async #selection(r: FeedRequest, stamp: string, c: { catalog: FeedCatalog; index: RouteIndex; view: DatasetView }, lang: string): Promise<FeedSelection> {
    const v = await this.memo.get(`${stamp}:selection:${lang}`, () => {
      const selection = feedSelection({ config: c.catalog.config, index: c.index, view: c.view, schema: this.app.schemas.get(r.project.id), lang })
      return { kind: 'selection' as const, selection, bytes: 1024 + selection.all.length * 64 + [...selection.byRef.values()].reduce((n, l) => n + l.length * 8, 0) }
    }) as Extract<Value, { kind: 'selection' }>
    return v.selection
  }

  /** One feed rendered in one format (memoized: each format of each feed is rendered once per change). */
  async render(r: FeedRequest, feed: FeedSpec, format: FeedFormat): Promise<RenderedFeed> {
    const c = await this.catalog(r)
    const v = await this.memo.get(`${c.stamp}:feed:${feed.key}:${format}`, async () => {
      const sel = await this.#selection(r, c.stamp, c, feed.lang)
      const entries = feedEntries(sel, feed)
      const model = feedModel({ catalog: c.catalog, feed, entries, index: c.index, view: c.view, schema: this.app.schemas.get(r.project.id), projectId: r.project.id,
        publicUrl: this.app.config.publicUrl, version: VERSION, ttl: Math.max(1, Math.ceil(httpCachePolicy(r.project.settings).maxAge / 60)) })
      const body = renderFeed(format, model)
      return { kind: 'feed' as const, body, bytes: body.length * 2 + 256, lastModified: model.items.length ? model.updated : null, items: model.items.length, types: [...new Set(entries.map((e) => e.type))] }
    }) as Extract<Value, { kind: 'feed' }>
    return { body: v.body, bytes: v.bytes, lastModified: v.lastModified, items: v.items, types: v.types }
  }

  /** The feed of one scope (`?type=`, `?term=`, `?author=`, else the site's) in a language (else the site's default). */
  find(catalog: FeedCatalog, index: RouteIndex, q: { lang?: string; type?: string; term?: string; author?: string }): FeedSpec | undefined {
    const cfg = index.configs.get(catalog.site) ?? index.config()
    const lang = q.lang || cfg?.defaultLanguage || ''
    const key = q.term ? `term:${q.term}:${lang}` : q.author ? `author:${q.author}:${lang}` : q.type ? `type:${q.type}:${lang}` : `site:${lang}`
    return catalog.byKey.get(key)
  }

  /** The feeds that list a document on a site (WebSub): the site and type feeds of its languages and its terms' and authors' feeds. */
  affected(catalog: FeedCatalog, index: RouteIndex, doc: { _id: string; _type: string } & Record<string, unknown>, schema?: SchemaIndex): FeedSpec[] {
    const id = doc._id.replace(/^drafts\./, '')
    const t = catalog.config.types.find((x) => x.type === doc._type && x.enabled)
    if (!t) return []
    const langs = new Set(index.groupRowsOf(catalog.site, id).filter((r) => r.kind === 'current' && r.docId === id).map((r) => r.lang))
    if (!langs.size) {
      // Unpublished or deleted: it left the feeds of every language it was in.
      for (const l of (index.configs.get(catalog.site) ?? index.config())?.languages ?? []) langs.add(l.id)
    }
    const refs = new Set<string>(itemAuthorIds(doc, schema?.get(doc._type), t.fields)) // TES-569: every author of a byline
    for (const f of t.fields.categories) {
      const v = doc[f]
      for (const x of Array.isArray(v) ? v : [v]) if (x && typeof x === 'object' && typeof (x as { _ref?: unknown })._ref === 'string') refs.add(String((x as { _ref: string })._ref).replace(/^drafts\./, ''))
    }
    return catalog.feeds.filter((f) => langs.has(f.lang) && (f.scope === 'site' || (f.scope === 'type' && f.type === doc._type) || (!!f.ref && refs.has(f.ref))))
  }
}

const services = new WeakMap<App, FeedService>()
/** The app's feed service (created on first use). */
export function feeds(app: App): FeedService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new FeedService(app)))
  return s
}
