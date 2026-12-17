// Dataset detail (GET /v1/projects/:pid/datasets/:name, MCP get_dataset, the Studio's Settings › Data › Datasets › <name>):
// what a dataset is, what it holds, who can reach it and what can be done with it, in one cheap answer.
//
//   dataset      id, name, visibility, created, default
//   urls         the API endpoints of the dataset, and a `separe` client snippet
//   documents    published and draft documents, versions in open releases, and the same per document type
//   assets       image and file assets: count and bytes
//   history      stored revisions and transactions, with the project's retention settings
//   lastWrite    when the dataset last changed, and who changed it
//   storage      bytes on disk: not measured (datasets share one database), with a note
//   requests     API requests of the last 7 days from analytics, Studio traffic left out (analytics:read)
//   access       what anonymous callers can read; for admins also the tokens, roles, CORS origins and webhooks
//   operations   every action on the dataset with its route, MCP tool, permission and whether the caller may run it
//   unavailable  the fields the server could not answer, each with the reason
//
// Counts come from the store's indexes (ContentStore.stats), never from reading every document body.
import type { App } from '../server/context.ts'
import { activeFreeze, publicFreeze } from './freeze.ts' // TES-536
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import { isAgentCaller, routeBoundary } from '../auth/agent-boundaries.ts'
import { privateTypes, fullyPrivateTypes } from './visibility.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { releases } from '../releases/service.ts'
import { historySettings } from './retention.ts'
import { moduleEnabled } from '../modules.ts'
import { analytics } from '../analytics/index.ts'
import { effectiveAnalytics } from '../analytics/settings.ts'
import { Approx, parseDims, parseRange } from '../analytics/filters.ts'
import { totalsFor } from '../analytics/report.ts'
import type { Dataset } from '../store/types.ts'
import { authorLabels } from '../identity/author-label.ts' // 0.121: one author resolver

export interface DatasetOperation {
  id: 'setDefault' | 'visibility' | 'copy' | 'export' | 'backup' | 'promote' | 'retention' | 'delete' | 'freeze' | 'unfreeze'
  label: string
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
  body?: Record<string, unknown>
  /** The MCP tool that does the same, when there is one (otherwise `call_api` with method and path). */
  mcp: string | null
  permission: 'content:read' | 'admin'
  allowed: boolean
  /** Why the caller cannot run it (missing permission, the default dataset, a store without revisions …). */
  reason?: string
  /** What the operation changes, for a confirmation step. */
  effect: string
}

/** The dataset detail as the caller may see it. The caller must hold content:read on the dataset (the route checks). */
export function datasetDetail(app: App, a: Access, ds: Dataset) {
  const project = app.project(a.projectId)
  const admin = can(a, 'admin')
  const isDefault = project.settings.defaultDataset === ds.name
  const unavailable: { field: string; reason: string }[] = []
  const stats = app.store.stats(ds)

  // ---- documents per type: only the types this caller may read (WS-B read scopes; private form types need a grant)
  const schema = app.schemas.get(project.id)
  const priv = privateTypes(schema) // TES-455: with per-document types (store counts include their private documents)
  const fullyPrivate = fullyPrivateTypes(schema)
  const titles = new Map(schema.documentTypes().map((t) => [t.name, t.title ?? t.name]))
  // C15: the type-level read rule; a type that can hold private documents is counted only with its private content.
  const visibleType = (t: string) => admin || app.content.canReadType({ access: a, project, ds }, t, priv.has(t) ? 'private' : 'any')
  let membership: { type: string; releaseId: string }[] = []
  try { membership = releases(app).store.openMembership(ds.id) } catch (e) { unavailable.push({ field: 'documents.versions', reason: `Releases could not be read: ${(e as Error).message}` }) }
  const versionsByType = new Map<string, number>()
  for (const v of membership) if (visibleType(v.type)) versionsByType.set(v.type, (versionsByType.get(v.type) ?? 0) + 1)
  const rows = new Map(stats.types.filter((t) => !ASSET_TYPES.has(t.type) && visibleType(t.type)).map((t) => [t.type, { ...t, versions: 0 }]))
  for (const [type, n] of versionsByType) {
    const r = rows.get(type) ?? { type, published: 0, drafts: 0, versions: 0 }
    r.versions = n
    rows.set(type, r)
  }
  const types = [...rows.values()]
    .map((t) => ({ type: t.type, title: titles.get(t.type) ?? t.type, inSchema: titles.has(t.type), private: fullyPrivate.has(t.type), published: t.published, drafts: t.drafts, versions: t.versions, total: t.published + t.drafts }))
    .sort((x, y) => y.total - x.total || x.type.localeCompare(y.type))
  const sum = (k: 'published' | 'drafts' | 'versions') => types.reduce((n, t) => n + t[k], 0)
  const hiddenTypes = stats.types.filter((t) => !ASSET_TYPES.has(t.type) && !visibleType(t.type)).length
  if (hiddenTypes) unavailable.push({ field: 'documents.types', reason: `${hiddenTypes} document type(s) are left out: your role or token may not read them` })

  // ---- assets
  const assetRow = (type: string) => stats.types.find((t) => t.type === type)?.published ?? 0
  const assets = { images: { count: assetRow('separe.imageAsset'), bytes: stats.assetBytes['separe.imageAsset'] ?? 0 }, files: { count: assetRow('separe.fileAsset'), bytes: stats.assetBytes['separe.fileAsset'] ?? 0 }, count: 0, bytes: 0 }
  assets.count = assets.images.count + assets.files.count
  assets.bytes = assets.images.bytes + assets.files.bytes

  // ---- history and retention
  const retention = historySettings(project.settings)

  // ---- the last write and who made it
  const lastWrite = stats.lastWrite ? { at: stats.lastWrite.at, transactionId: stats.lastWrite.transactionId, author: stats.lastWrite.author ? authorLabels(app, project.id, { email: admin })(stats.lastWrite.author) : null } : null

  // ---- storage on disk
  const storage = { bytes: null, note: 'Not measured: every dataset of the server shares one database, so a dataset\'s share of it is not known without reading every row. Asset bytes are exact.' }

  // ---- requests of the last 7 days (analytics, Studio traffic left out)
  const requests = requestsOf(app, a, ds, unavailable)

  // ---- access
  const anonymous = ds.visibility === 'public'
    ? 'Anyone can query the published documents of public document types without a token. Drafts, versions, private types (form submissions) and private assets need a token with content:read.'
    : 'Nothing is readable without a token: every query, document and private asset needs a token or session with content:read on this dataset.'
  const access: Record<string, unknown> = { visibility: ds.visibility, anonymous }
  if (admin) {
    const roles = (() => { try { return app.identity.store.roles(project.id) } catch { return [] } })()
    access.tokens = app.admin.tokens(project.id).filter((t) => !t.datasets || t.datasets.includes(ds.name)).map((t) => ({
      id: t.id, label: t.label, role: t.role ?? null, permissions: t.permissions, datasets: t.datasets ?? null, scope: t.datasets ? 'dataset' : 'all',
      agent: !!t.agentPolicy || t.credential === 'personal', lastUsedAt: t.lastUsedAt,
    }))
    access.roles = roles.filter((r) => !r.datasets || r.datasets.includes(ds.name)).map((r) => ({ id: r.id, name: r.name, permissions: r.permissions, datasets: r.datasets ?? null, scope: r.datasets ? 'dataset' : 'all', members: (r as { members?: number }).members ?? 0 }))
    access.cors = app.admin.cors(project.id).map((o) => ({ origin: o.origin, allowCredentials: o.allowCredentials }))
    access.webhooks = app.admin.hooks(project.id).filter((h) => h.datasetId === ds.id).map((h) => ({ id: h.id, name: h.name, url: h.url, events: h.events, enabled: h.enabled, consecutiveFailures: h.consecutiveFailures }))
  } else unavailable.push({ field: 'access.tokens', reason: 'Tokens, roles, CORS origins and webhooks are shown to project admins only' })

  return {
    dataset: { id: ds.id, name: ds.name, visibility: ds.visibility, createdAt: ds.createdAt, default: isDefault, frozen: admin ? activeFreeze(ds) : publicFreeze(activeFreeze(ds)) }, // TES-536: who froze it, for admins
    urls: urlsOf(app, project.id, ds.name),
    client: clientSnippet(app, project.id, ds.name, ds.visibility),
    documents: { published: sum('published'), drafts: sum('drafts'), versions: sum('versions'), releases: new Set(membership.filter((v) => visibleType(v.type)).map((v) => v.releaseId)).size, types },
    assets,
    history: { ...stats.history, retention: { enabled: retention.retention, days: retention.days, keepLast: retention.keepLast } },
    lastWrite,
    storage,
    requests,
    access,
    operations: operationsOf(app, a, project.id, ds, isDefault),
    unavailable,
  }
}

/**
 * TES-368: what a dataset holds, for the dry runs of delete and copy (counts from the store's indexes): documents
 * (published, drafts, document types), assets and stored revisions.
 */
export function datasetContents(app: App, ds: Dataset) {
  const s = app.store.stats(ds)
  const docs = s.types.filter((t) => !ASSET_TYPES.has(t.type))
  const assets = s.types.filter((t) => ASSET_TYPES.has(t.type)).reduce((n, t) => n + t.published + t.drafts, 0)
  return {
    documents: { published: docs.reduce((n, t) => n + t.published, 0), drafts: docs.reduce((n, t) => n + t.drafts, 0), types: docs.length },
    assets: { count: assets, bytes: Object.values(s.assetBytes).reduce((n, b) => n + b, 0) },
    revisions: s.history.revisions,
  }
}

/** The dataset's API endpoints (the delivery API takes `v1` or a dated version such as `v2026-11-01`). */
function urlsOf(app: App, pid: string, name: string) {
  const base = `${app.config.publicUrl}/p/${pid}/v1`
  return {
    api: base,
    query: `${base}/data/query/${name}`,
    doc: `${base}/data/doc/${name}/<id>`,
    mutate: `${base}/data/mutate/${name}`,
    actions: `${base}/data/actions/${name}`,
    assets: { images: `${base}/assets/images/${name}`, files: `${base}/assets/files/${name}` },
    media: `${app.mediaBase}/images/${pid}/${name}/`,
    live: `${base}/data/live/${name}`,
    export: `${app.config.publicUrl}/v1/projects/${pid}/export?dataset=${name}`,
  }
}

function clientSnippet(app: App, pid: string, name: string, visibility: Dataset['visibility']): string {
  return [
    "import { createClient } from 'separe'",
    '',
    'export const client = createClient({',
    `  apiHost: '${app.config.publicUrl}',`,
    `  projectId: '${pid}',`,
    `  dataset: '${name}',`,
    "  apiVersion: '2026-11-01',",
    visibility === 'private' ? '  token: process.env.SEPARE_READ_TOKEN, // a private dataset needs a token with content:read' : '  useCdn: true,',
    '})',
  ].join('\n')
}

function requestsOf(app: App, a: Access, ds: Dataset, unavailable: { field: string; reason: string }[]) {
  const off = (reason: string) => { unavailable.push({ field: 'requests', reason }); return null }
  if (!moduleEnabled(app, 'analytics', a.projectId)) return off('The analytics module is off for this project')
  if (!can(a, 'analytics:read', ds.name)) return off('Needs analytics:read')
  if (effectiveAnalytics(app.project(a.projectId).settings.analytics).enabled === false) return off('Analytics is turned off in the project settings')
  try {
    const c = analytics(app)
    if (!c.opts.enabled) return off('Analytics is not recording on this server')
    c.flush()
    const r = parseRange({ range: '7d' })
    const approx = new Approx()
    const f = { project: a.projectId, scope: a.datasets ?? null, dims: parseDims({ dataset: ds.name, 'not.source': 'studio' }, { instance: false, scope: a.datasets ?? null }) }
    const t = totalsFor({ c, f, r, approx })
    return {
      range: '7d', from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString(), excluded: ['studio'],
      requests: t.requests, errors: t.s4 + t.s5, serverErrors: t.s5, errorRate: t.errorRate, p95: t.p95,
      approximate: approx.list,
    }
  } catch (e) {
    return off(`Analytics could not be read: ${(e as Error).message}`)
  }
}

function operationsOf(app: App, a: Access, pid: string, ds: Dataset, isDefault: boolean): DatasetOperation[] {
  const P = `/v1/projects/${pid}`
  const name = encodeURIComponent(ds.name)
  const admin = can(a, 'admin')
  const needAdmin = admin ? undefined : 'Needs the admin permission (project admins; tokens limited to some datasets never hold it)'
  const op = (o: Omit<DatasetOperation, 'allowed'> & { blocked?: string }): DatasetOperation => {
    const { blocked, ...rest } = o
    // TES-856: an agent sees a Studio-only operation as not allowed, with the reason (the route answers 403 studio_only).
    const studio = isAgentCaller(a.principal) && routeBoundary(app, rest.method, rest.path.split('?')[0], rest.body)?.tier === 'studio'
    const reason = (rest.permission === 'admin' ? needAdmin : can(a, 'content:read', ds.name) ? undefined : 'Needs content:read') ?? blocked
      ?? (studio ? 'Studio only for agents: a person does this in the Studio (agent boundaries)' : undefined)
    return { ...rest, allowed: !reason, ...(reason ? { reason } : {}) }
  }
  const other = ds.visibility === 'public' ? 'private' : 'public'
  const frozen = activeFreeze(ds)
  return [
    // TES-536: read-only for everyone (and back).
    frozen
      ? op({ id: 'unfreeze', label: 'Unfreeze', method: 'PATCH', path: `${P}/datasets/${name}`, body: { frozen: false }, mcp: 'update_dataset', permission: 'admin',
        effect: frozen.operation ? `Writes work again at once, although ${frozen.operation.label} still holds the freeze (use it when that operation stopped)` : 'Writes work again' })
      : op({ id: 'freeze', label: 'Freeze (read-only)', method: 'PATCH', path: `${P}/datasets/${name}`, body: { frozen: true, note: '<why>' }, mcp: 'update_dataset', permission: 'admin',
        effect: 'Every write to this dataset (Studio, API, MCP, imports, uploads, forms) is refused with 409 dataset_frozen until an admin unfreezes it; reads keep working' }),
    op({ id: 'setDefault', label: 'Set as default', method: 'PATCH', path: `${P}/datasets/${name}`, body: { default: true }, mcp: null, permission: 'admin',
      blocked: isDefault ? 'This is the default dataset already' : undefined,
      effect: 'The SDK, MCP tools, llms.txt and the Studio use this dataset when no dataset is given' }),
    op({ id: 'visibility', label: `Make ${other}`, method: 'PATCH', path: `${P}/datasets/${name}`, body: { visibility: other }, mcp: null, permission: 'admin',
      effect: other === 'private'
        ? 'Anonymous queries, documents and asset URLs of this dataset stop working: websites need a token with content:read'
        : 'Anyone can read the published documents of public types without a token; drafts and private types stay protected' }),
    op({ id: 'copy', label: 'Copy to a new dataset', method: 'POST', path: `${P}/datasets/${name}/copy`, body: { to: '<new name>' }, mcp: 'copy_dataset', permission: 'admin',
      effect: 'Creates a new dataset with every document (drafts included); asset files are shared, not duplicated' }),
    op({ id: 'export', label: 'Export', method: 'GET', path: `${P}/export?dataset=${name}`, mcp: 'export_dataset', permission: 'content:read',
      effect: 'Downloads a .tar.gz with the documents (NDJSON), assets and schema' }),
    op({ id: 'backup', label: 'Back up now', method: 'POST', path: `${P}/snapshots`, body: { datasets: [ds.name], label: `${ds.name} backup` }, mcp: 'create_snapshot', permission: 'admin',
      effect: 'Takes a snapshot of this dataset (documents, schema, settings and asset files) on the local backup target' }),
    op({ id: 'promote', label: 'Promote to another dataset', method: 'POST', path: `${P}/datasets/${name}/promote`, body: { to: '<dataset>', dryRun: true }, mcp: 'promote_dataset', permission: 'admin',
      blocked: app.admin.datasets(pid).length < 2 ? 'The project has one dataset: create or copy another one first' : undefined,
      effect: 'Copies this dataset\'s content into another dataset after a dry-run diff; a safety snapshot is taken first' }),
    op({ id: 'retention', label: 'Prune old revisions', method: 'POST', path: `${P}/history/prune`, body: { datasets: [ds.name], dryRun: true }, mcp: null, permission: 'admin',
      effect: 'Deletes revisions older than the retention period, keeping the newest ones per document; a dry run shows the count first' }),
    op({ id: 'delete', label: 'Delete dataset', method: 'DELETE', path: `${P}/datasets/${name}?confirm=${name}`, mcp: null, permission: 'admin',
      blocked: isDefault ? 'The default dataset cannot be deleted: make another dataset the default first' : undefined,
      effect: 'Deletes every document, asset document, revision, release and webhook of the dataset. This cannot be undone.' }),
  ]
}
