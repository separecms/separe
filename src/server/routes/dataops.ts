// WS-E data ops API: export/import, snapshots, backup targets + schedules, promote, deploy, field rename,
// and the object store other Separe instances push snapshots into (internal/ARCHITECTURE.md §18.5).
import { exceptionOf } from '../../inbox/document-reviews.ts' // TES-584
import { isNoteDoc } from '../../notes/model.ts' // TES-586
import type { Doc } from '../../query/index.ts'
import { othersPersonalNote } from '../../notes/access.ts' // TES-586
import type { Context } from 'hono'
import { freezeBy } from '../../content/freeze.ts' // TES-536
import { env } from '../../config.ts'
import { Readable } from 'node:stream'
import { createReadStream, createWriteStream, mkdtempSync, rmSync, statSync, statfsSync, existsSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import type { App } from '../context.ts'
import { SepareError, badRequest, forbidden } from '../../lib/errors.ts'
import { can, type Access } from '../../auth/permissions.ts'
import { dataops } from '../../dataops/service.ts'
import { renameField } from '../../dataops/migrate.ts'
import { checkKey } from '../../dataops/targets/types.ts'
import { streamExport } from '../../dataops/archive.ts'
import { importNotion, COLUMN_KINDS } from '../../dataops/notion/import.ts' // TES-482 (N4)
import { resolveSelection, hasSelection } from '../../dataops/selection.ts' // TES-517 C13
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'
import { readPaging, MAX_PAGE_SIZE, pageArray } from '../../lib/paging.ts' // TES-364
import { projectPolicy } from '../../backups/policy.ts' // TES-430
import { organizationBackups } from '../../backups/organization.ts' // TES-925
import { storageBytes } from '../../organizations/usage.ts'
import { quotaExceeded } from '../../organizations/access.ts'
import { assertCommentsExport } from '../../comments/service.ts' // feat/comment-attachments: comments in exports
import type { SnapshotKind } from '../../dataops/snapshots.ts' // TES-736
import { snapshotKinds, snapshotViews, withView } from '../../dataops/snapshot-view.ts' // TES-736
const wantsComments = (v: unknown) => v === true || v === '1' || v === 'true'

/** TES-364: sort keys of the snapshot list. */
const SNAPSHOT_SORTS = ['created', 'label', 'kind', 'size'] as const

const MAX_IMPORT_BYTES = env.positive('SEPARE_MAX_IMPORT_MB') * 1024 * 1024
/** TES-482 (N4): a Notion export is read in memory, so it has its own, lower ceiling. */
const NOTION_MAX_ZIP_BYTES = Math.min(MAX_IMPORT_BYTES, 512 * 1048576)

async function* limited(body: ReadableStream<Uint8Array> | null, max: number): AsyncGenerator<Uint8Array> {
  if (!body) return
  let n = 0
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    n += chunk.byteLength
    if (n > max) throw new SepareError(413, 'too_large', `Upload exceeds ${Math.round(max / 1048576)} MB (SEPARE_MAX_IMPORT_MB)`)
    yield chunk
  }
}

const list = (v: string | undefined) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined)
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')

export function registerDataops(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  const ops = () => dataops(app)
  const admin = (c: Context<Env>) => { const a = access(c, c.req.param('pid')!); need(a, 'admin'); return a }
  const P = '/v1/projects/:pid'

  // ---------------------------------------------------------------- export / import
  // TES-517 C13: one archive format. GET takes the options as query parameters, POST the same as a JSON body (for long
  // id lists). A selection (ids, query, references) needs one dataset.
  const exportArchive = async (c: Context<Env>, o: Record<string, unknown>) => {
    const a = access(c, c.req.param('pid')!)
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
    const off = (v: unknown) => v === false || v === '0' || v === 'false'
    const single = str(o.dataset)
    const datasets = single ? [single] : Array.isArray(o.datasets) ? o.datasets.map(String) : list(str(o.datasets))
    // A single-dataset export needs read access to that dataset; project exports (settings, all datasets) need admin.
    if (datasets?.length === 1 && single) need(a, 'content:read', single)
    else need(a, 'admin')
    const project = app.project(a.projectId)
    for (const d of datasets ?? []) app.dataset(project, d)
    if (!single && hasSelection(o)) throw new SepareError(400, 'bad_request', 'ids and query select documents of one dataset', { hint: 'Pass dataset=<name> with ids or query' })
    const kind = single ? 'dataset' : 'project'
    const isAdmin = can(a, 'admin')
    // C15: a type scope also limits what a non-admin can export (the types canReadType allows).
    let types = Array.isArray(o.types) ? o.types.map(String) : list(str(o.types))
    const readable = isAdmin ? null : app.content.readableTypes({ access: a, project })
    if (readable) types = types ? types.filter((t) => readable.includes(t)) : readable
    if (types && !types.length) throw forbidden('content:read (no readable document types)')
    // TES-217: non-admin exports contain what the principal can read (private assets follow their documents) and no settings beyond locales/sites.
    const readsIt = (d: { _id: string; _type: string }, dataset: string) => app.content.canRead({ project, ds: app.dataset(project, dataset), access: a }, d as never, 'raw')
    // TES-586: notes go with the caller's read access to them, admins included (personal notes: their author's only).
    const withNotes = isAdmin && (datasets ?? app.admin.datasets(a.projectId).map((d) => d.name)).some((n) => app.content.hasNotes(app.dataset(project, n)))
    const visible = !isAdmin ? readsIt : withNotes ? (d: { _id: string; _type: string }, dataset: string) => !isNoteDoc(d) || readsIt(d, dataset) : undefined
    const selection = single ? resolveSelection(app, { project, ds: app.dataset(project, single), access: a }, o) : undefined
    const withComments = wantsComments(o.comments)
    if (withComments) assertCommentsExport(app, a, datasets ?? app.admin.datasets(a.projectId).map((d) => d.name))
    // TES-858: private fields only for exporters with content:private-fields (admins have it).
    const redact = isAdmin ? undefined : (d: Doc, dataset: string) => app.content.redact({ project, ds: app.dataset(project, dataset), access: a }, d)
    const { stream, done } = ops().export(a.projectId, { datasets, kind, assets: !off(o.assets), drafts: !off(o.drafts), types, roles: isAdmin, visible, redact, publicSettings: !isAdmin, selection, ...(withComments ? { comments: { admin: isAdmin } } : {}) })
    app.activity.record({ action: 'dataops.export', projectId: a.projectId, dataset: single ?? null, details: { kind, types: types ?? null, ...(withComments ? { comments: true } : {}), ...(selection ? { selected: selection.ids.length, query: !!str(o.query), references: selection.references } : {}) }, actor: a })
    done.catch((e) => console.warn(`[separe] export failed: ${(e as Error).message}`))
    const name = `${a.projectId}-${single ?? 'project'}-${stamp()}.tar.gz`
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers: { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' } })
  }
  http.get(`${P}/export`, (c) => exportArchive(c, c.req.query()))
  http.post(`${P}/export`, async (c) => {
    const b = await body(c)
    return exportArchive(c, { ...c.req.query(), ...(b && typeof b === 'object' && !Array.isArray(b) ? b : {}) })
  })

  // ---------------------------------------------------------------- TES-517 C13, TES-622: the one archive import
  //   POST /p/:pid/v1/import/:dataset?dryRun=1&conflict=skip|overwrite|newIds&as=draft|published&sourceDataset=&schema=1&settings=1&allowRemoteAssets=1&comments=0
  //   body: the archive (a Separe or Sanity .tar.gz, or NDJSON)
  // Through the write pipeline: content:write (assets:write for files, content:publish with as=published); the
  // archive's schema and settings need admin. Overwriting documents takes a safety snapshot first.
  http.post('/p/:pid/:ver/import/:dataset', { dryRun: true }, async (c) => {
    const ctx = h.pctx(c)
    const q = c.req.query()
    // Before the body is read: only callers who may import get to send one.
    need(ctx.access, 'content:write', ctx.ds.name)
    const schema = bool(q.schema), settings = bool(q.settings)
    if (schema || settings) need(ctx.access, 'admin')
    if (schema) need(ctx.access, 'schema:write')
    const r = await ops().import(ctx, limited(c.req.raw.body, MAX_IMPORT_BYTES), {
      dryRun: bool(q.dryRun), conflict: q.conflict || undefined, as: q.as || undefined, sourceDataset: q.sourceDataset || undefined,
      schema, settings, allowRemoteAssets: bool(q.allowRemoteAssets), comments: q.comments === undefined ? undefined : bool(q.comments),
    })
    if (!r.dryRun) {
      app.activity.record({ action: 'dataops.import', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access,
        details: { format: r.format, counts: r.counts, conflict: r.conflict, as: r.as, schema: r.schema.applied, settings: r.settings, source: r.source?.projectId ?? null, transactionId: r.transactionId ?? null, safetySnapshot: r.safetySnapshot ?? null } })
    }
    return c.json(r, r.dryRun ? 200 : 201)
  })

  // ---------------------------------------------------------------- TES-482 (N4): a Notion export into one dataset
  //   POST /p/:pid/v1/import/:dataset/notion?dryRun=1&pageType=&publish=1&overwrite=1&columns=<JSON>   body: the .zip (Markdown & CSV)
  // content:write (assets:write for files, schema:write when types are created, content:publish with publish=1).
  http.post('/p/:pid/:ver/import/:dataset/notion', { dryRun: true }, async (c) => {
    const ctx = h.pctx(c)
    need(ctx.access, 'content:write', ctx.ds.name) // before the body is read
    const q = c.req.query()
    let columns: Record<string, Record<string, string>> | undefined
    if (q.columns) {
      try { columns = JSON.parse(q.columns) } catch { throw badRequest('columns must be JSON: { "<database>": { "<column>": "<kind>" } }') }
      if (!columns || typeof columns !== 'object' || Array.isArray(columns)) throw new SepareError(400, 'bad_request', 'columns must be an object', { hint: `{ "<database title>": { "<column>": "${COLUMN_KINDS.join('" | "')}" } }` })
    }
    // Review: one buffer, not the chunks plus their copy: preallocated from Content-Length, else grown by doubling.
    const declared = Number(c.req.header('content-length'))
    let buf = new Uint8Array(Number.isFinite(declared) && declared > 0 && declared <= NOTION_MAX_ZIP_BYTES ? declared : 1048576)
    let size = 0
    for await (const chunk of limited(c.req.raw.body, NOTION_MAX_ZIP_BYTES)) {
      if (size + chunk.byteLength > buf.byteLength) { const next = new Uint8Array(Math.min(NOTION_MAX_ZIP_BYTES, Math.max(buf.byteLength * 2, size + chunk.byteLength))); next.set(buf.subarray(0, size)); buf = next }
      buf.set(chunk, size)
      size += chunk.byteLength
    }
    const r = await importNotion(app, ctx, buf.subarray(0, size), { dryRun: bool(q.dryRun), pageType: q.pageType || undefined, publish: bool(q.publish), overwrite: bool(q.overwrite), columns: columns as never })
    if (!r.dryRun) app.activity.record({ action: 'dataops.import_notion', projectId: ctx.project.id, dataset: ctx.ds.name, details: { documents: r.documents, types: r.types.filter((t) => t.action === 'create').map((t) => t.name), assets: r.assets.uploaded, transactionIds: r.transactionIds ?? [] }, actor: ctx.access })
    return c.json(r, r.dryRun ? 200 : 201)
  })

  // ---------------------------------------------------------------- backup targets
  http.get(`${P}/backup/kinds`, (c) => { admin(c); return c.json({ kinds: ops().kinds(), secretKeyConfigured: env.isSet('SEPARE_SECRET_KEY') }) })
  http.get(`${P}/backup/targets`, (c) => { const a = admin(c); return c.json({ targets: ops().listTargets(a.projectId), secretKeyConfigured: env.isSet('SEPARE_SECRET_KEY') }) })
  // TES-213: host-reaching target settings (local paths, ssh/rclone, env: references) are for instance admins.
  const actor = (a: Access) => ({ instanceAdmin: a.principal.kind === 'user' && a.principal.user.isInstanceAdmin })
  /**
   * TES-925: may the caller remove what the organization's backup policy keeps? A person who administers the
   * organization (or the server); never a token, an agent or a see-as session.
   */
  const organizationAdmin = (a: Access) => {
    const p = a.principal
    if (p.kind !== 'user' || p.agent || p.projectScope) return false
    const oid = app.admin.project(a.projectId)?.organizationId
    return p.user.isInstanceAdmin || (!!oid && app.identity.orgs.role(oid, p.user.id) === 'administrator')
  }
  // TES-430: who made a snapshot, for the backup history.
  const who = (a: Access) => (a.principal.kind === 'user' ? a.principal.user.email : a.principal.kind === 'token' ? `token:${a.principal.token.label}` : a.principal.kind)
  http.post(`${P}/backup/targets`, async (c) => { const a = admin(c); const target = ops().createTarget(a.projectId, await body(c), actor(a)); app.activity.record({ action: 'backup_target.create', projectId: a.projectId, target: { type: 'backup_target', id: target.id }, details: { name: target.name, kind: target.kind }, actor: a }); return c.json({ target }, 201) })
  http.patch(`${P}/backup/targets/:id`, async (c) => { const a = admin(c); const target = ops().updateTarget(a.projectId, c.req.param('id'), await body(c), actor(a)); app.activity.record({ action: 'backup_target.update', projectId: a.projectId, target: { type: 'backup_target', id: target.id }, actor: a }); return c.json({ target }) })
  http.delete(`${P}/backup/targets/:id`, (c) => { const a = admin(c); ops().deleteTarget(a.projectId, c.req.param('id')); app.activity.record({ action: 'backup_target.delete', projectId: a.projectId, target: { type: 'backup_target', id: c.req.param('id') }, actor: a }); return c.json({ ok: true }) })
  http.post(`${P}/backup/targets/:id/test`, async (c) => { const a = admin(c); return c.json(await ops().testTarget(a.projectId, c.req.param('id'))) })

  // TES-430: whether an instance admin turned this project's backups off (Server admin › Backups › Projects), and why.
  http.get(`${P}/backup/policy`, (c) => {
    const a = admin(c)
    const p = projectPolicy(app, a.projectId)
    // TES-925: the organization's policy, read-only (null: the project decides itself).
    return c.json({ enabled: !p, policy: p ? { reason: p.reason || null, at: p.at } : null, organization: organizationBackups(app).planOf(a.projectId), organizationAdmin: organizationAdmin(a), hint: p ? 'Manual and scheduled snapshots are off; safety snapshots and copies to another server still run. Ask an instance admin to turn them on again.' : null })
  })

  // ---------------------------------------------------------------- schedules
  http.get(`${P}/backup/schedules`, (c) => { const a = admin(c); return c.json({ schedules: ops().listSchedules(a.projectId) }) })
  http.post(`${P}/backup/schedules`, async (c) => { const a = admin(c); const schedule = ops().createSchedule(a.projectId, await body(c)); app.activity.record({ action: 'backup_schedule.create', projectId: a.projectId, target: { type: 'backup_schedule', id: schedule.id }, details: { cron: schedule.cron }, actor: a }); return c.json({ schedule }, 201) })
  http.patch(`${P}/backup/schedules/:id`, async (c) => {
    const a = admin(c)
    const b = await body(c)
    const schedule = ops().updateSchedule(a.projectId, c.req.param('id'), b)
    app.activity.record({ action: 'backup_schedule.update', projectId: a.projectId, target: { type: 'backup_schedule', id: schedule.id }, details: { fields: Object.keys(b), cron: schedule.cron, enabled: schedule.enabled }, actor: a })
    return c.json({ schedule })
  })
  http.delete(`${P}/backup/schedules/:id`, (c) => { const a = admin(c); ops().deleteSchedule(a.projectId, c.req.param('id')); app.activity.record({ action: 'backup_schedule.delete', projectId: a.projectId, target: { type: 'backup_schedule', id: c.req.param('id') }, actor: a }); return c.json({ ok: true }) })
  http.post(`${P}/backup/schedules/:id/run`, async (c) => {
    const a = admin(c)
    const s = ops().store.schedule(a.projectId, c.req.param('id'))
    if (!s) throw new SepareError(404, 'not_found', 'Schedule not found')
    const snapshot = await ops().runScheduleNow(s)
    app.activity.record({ action: 'backup_schedule.run', projectId: a.projectId, target: { type: 'backup_schedule', id: s.id }, details: { snapshot: snapshot?.id }, actor: a })
    return c.json({ snapshot, schedule: ops().store.schedule(a.projectId, s.id) })
  })

  // ---------------------------------------------------------------- snapshots
  http.get(`${P}/snapshots`, async (c) => {
    const a = admin(c)
    const target = c.req.query('target') || undefined
    const kinds = snapshotKinds(c.req.query('kind'))
    let snapshots = await ops().snapshots.list(a.projectId, { target, rescan: bool(c.req.query('rescan')) })
    if (kinds) snapshots = snapshots.filter((s) => kinds.includes(s.kind as SnapshotKind))
    // TES-364: page / pageSize / sort (created, label, kind, size) / order. TES-736: size is the full size (what it added for older rows).
    const p = readPaging(c.req.query(), { sorts: SNAPSHOT_SORTS, defaultSort: 'created', defaultPageSize: MAX_PAGE_SIZE })
    const { rows, ...info } = pageArray(snapshots, p, { created: (s) => s.createdAt, label: (s) => s.label, kind: (s) => s.kind, size: (s) => s.summary?.totalBytes ?? s.summary?.bytes })
    // TES-736: who made each one, its schedule, and the snapshot a safety snapshot was taken before restoring.
    return c.json({ snapshots: withView(app, ops().store, a.projectId, rows), ...info })
  })
  http.post(`${P}/snapshots`, async (c) => {
    const a = admin(c)
    const b = await body(c)
    const kind = b.kind === 'migration' ? 'migration' : 'manual'
    const snapshot = await ops().snapshots.create(a.projectId, { target: b.target, datasets: b.datasets, label: b.label, kind, actor: who(a), by: freezeBy(a), activity: false })
    app.activity.record({ action: 'snapshot.create', projectId: a.projectId, target: { type: 'snapshot', id: snapshot.id }, details: { target: snapshot.targetId, kind, label: snapshot.label }, actor: a })
    return c.json({ snapshot }, 201)
  })
  http.post(`${P}/snapshots/rescan`, async (c) => { const a = admin(c); const b = await body(c); return c.json(await ops().snapshots.rescan(a.projectId, b.target ?? 'local')) })
  http.post(`${P}/snapshots/prune`, async (c) => {
    const a = admin(c)
    const b = await body(c)
    const target = b.target ?? 'local'
    const { retention, ...pruned } = await ops().prune(a.projectId, target, { retention: b.retention || undefined, organizationAdmin: organizationAdmin(a) })
    app.activity.record({ action: 'snapshot.prune', projectId: a.projectId, target: { type: 'snapshot', id: 'prune' }, details: { target, deletedBlobs: pruned.deletedBlobs, ...(retention ? { deleted: retention.deleted.length } : {}) }, actor: a })
    return c.json({ retention, ...pruned })
  })
  // TES-736: without ?target, the target that holds it (local first). With the sizes, who made it, its schedule and the
  // restored snapshot of a safety snapshot. Its activity: GET …/activity?targetType=snapshot&target=<id> (activity:read).
  http.get(`${P}/snapshots/:id`, async (c) => {
    const a = admin(c)
    const id = c.req.param('id')
    const info = await ops().snapshots.inspect(a.projectId, id, ops().snapshots.holding(a.projectId, id, c.req.query('target')))
    const row = ops().store.snapshot(a.projectId, id, info.targetId) ?? { id, projectId: a.projectId, targetId: info.targetId, kind: info.kind, label: info.label, scheduleId: info.scheduleId ?? null, createdAt: info.createdAt, summary: { datasets: [], schemaVersion: 0, assets: 0, bytes: 0, encrypted: info.encrypted } }
    const [view] = snapshotViews(app, ops().store, a.projectId, [row])
    return c.json({ ...info, ...view, activity: { path: `/v1/projects/${a.projectId}/activity?targetType=snapshot&target=${encodeURIComponent(id)}`, allowed: can(a, 'activity:read') } })
  })
  http.get(`${P}/snapshots/:id/diff`, async (c) => {
    const a = admin(c)
    const q = c.req.query()
    return c.json(await ops().snapshots.diff(a.projectId, c.req.param('id'), { target: ops().snapshots.holding(a.projectId, c.req.param('id'), q.target), against: q.against || 'live', againstTarget: q.againstTarget || undefined, datasets: list(q.datasets), limit: queryInt(q.limit, { def: 500 }) }))
  })
  http.post(`${P}/snapshots/:id/restore`, { dryRun: true }, async (c) => {
    const a = admin(c)
    const b = await body(c)
    if (b.schema !== false && !b.ids && !can(a, 'schema:write')) throw forbidden('schema:write')
    const from = ops().snapshots.holding(a.projectId, c.req.param('id'), b.target)
    const r = await ops().restore(a.projectId, c.req.param('id'), {
      target: from, datasets: b.datasets, ids: b.ids, schema: b.schema, settings: !!b.settings, dryRun: !!b.dryRun || bool(c.req.query('dryRun')),
      mapDatasets: b.mapDatasets, notify: !!b.notify, author: a.author, ...(b.discussions === false ? { discussions: false } : {}), // TES-585
      ...(b.redirects === false ? { redirects: false } : {}), // TES-750
      by: freezeBy(a), freezeLabel: b.copy === true ? 'copy from another server' : undefined, // TES-536: the restored datasets are frozen while it runs
    })
    if (!r.dryRun) app.activity.record({ action: 'snapshot.restore', projectId: a.projectId, target: { type: 'snapshot', id: r.snapshotId }, details: { target: from, datasets: r.datasets.map((d) => ({ dataset: d.dataset, upserted: d.upserted, deleted: d.deleted })), ids: b.ids ?? null, schema: r.schema, safetySnapshot: r.safetySnapshot, ...(r.discussions ? { discussions: r.discussions.discussions, posts: r.discussions.posts } : {}) }, actor: a })
    return c.json(r)
  })
  http.post(`${P}/snapshots/:id/copy`, async (c) => {
    const a = admin(c)
    const b = await body(c)
    if (!b.to) throw badRequest('to (target) is required')
    const from = ops().snapshots.holding(a.projectId, c.req.param('id'), b.from)
    const snapshot = await ops().snapshots.copy(a.projectId, c.req.param('id'), from, b.to)
    app.activity.record({ action: 'snapshot.copy', projectId: a.projectId, target: { type: 'snapshot', id: c.req.param('id') }, details: { from, to: b.to }, actor: a })
    return c.json({ snapshot }, 201)
  })
  http.delete(`${P}/snapshots/:id`, async (c) => {
    const a = admin(c)
    const id = c.req.param('id')
    const target = ops().snapshots.holding(a.projectId, id, c.req.query('target'))
    await ops().snapshots.delete(a.projectId, id, target, { organizationAdmin: organizationAdmin(a) })
    app.activity.record({ action: 'snapshot.delete', projectId: a.projectId, target: { type: 'snapshot', id }, details: { target }, actor: a })
    return c.json({ ok: true })
  })
  http.get(`${P}/snapshots/:id/download`, async (c) => {
    const a = admin(c)
    // TES-586 (security review): a snapshot holds every note, so a restore is complete; a download is a copy for a
    // person. Only the instance admin downloads other people's personal notes (as with server backups); a project admin
    // gets the archive without them (and without the files only those notes use).
    const from = ops().snapshots.holding(a.projectId, c.req.param('id'), c.req.query('target'))
    const omit = othersPersonalNote(a) ?? undefined
    const { source, removed, cleanup } = await ops().snapshots.exportSource(a.projectId, c.req.param('id'), from, { omit })
    // A download hands the project's data out of the server.
    app.activity.record({ action: 'snapshot.download', projectId: a.projectId, target: { type: 'snapshot', id: c.req.param('id') }, details: { target: from, ...(removed ? { personalNotesLeftOut: removed } : {}) }, actor: a })
    const { stream, done } = streamExport(source)
    done.finally(cleanup).catch(() => {})
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers: { 'content-type': 'application/gzip', 'content-disposition': `attachment; filename="${a.projectId}-snapshot-${c.req.param('id')}.tar.gz"`, 'cache-control': 'no-store' } })
  })

  // ---------------------------------------------------------------- promote, deploy, rename
  http.post(`${P}/datasets/:name/promote`, { dryRun: true }, async (c) => {
    const a = admin(c)
    const b = await body(c)
    if (!b.to || typeof b.to !== 'string') throw new SepareError(400, 'bad_request', 'to (target dataset) is required', { hint: 'Send { "to": "<dataset>", "dryRun": true } first to see the diff; createTarget: true creates a new target dataset' })
    const r = await ops().promote(a.projectId, c.req.param('name'), b.to, { mode: b.mode, deleteMissing: !!b.deleteMissing, ids: b.ids, dryRun: !!b.dryRun, createTarget: !!b.createTarget, notify: b.notify, author: a.author, by: freezeBy(a), review: { access: a, ...exceptionOf(b) },
      ...(typeof b.redirects === 'boolean' ? { redirects: b.redirects } : {}) }) // TES-744
    const rd = r.redirects
    if (!r.dryRun) app.activity.record({ action: 'dataset.promote', projectId: a.projectId, dataset: b.to, target: { type: 'dataset', id: b.to }, details: { from: c.req.param('name'), mode: r.mode, added: r.diff.added, changed: r.diff.changed, removed: r.diff.removed, safetySnapshot: (r as { safetySnapshot?: string }).safetySnapshot,
      redirects: rd.carried ? { created: rd.created, updated: rd.updated } : { left: rd.left } }, actor: a })
    return c.json(r)
  })
  // C4 (TES-517): copy this project to another Separe server (it was POST …/deploy).
  http.post(`${P}/copy-to-server`, { dryRun: true }, async (c) => {
    const a = admin(c)
    const b = await body(c)
    if (!b.target) throw badRequest('target (a "separe" backup target) is required')
    const r = await ops().copyToServer(a.projectId, b.target, { datasets: b.datasets, snapshotId: b.snapshotId, from: b.from, schema: b.schema, settings: b.settings, dryRun: !!b.dryRun, label: b.label, mapDatasets: b.mapDatasets, by: freezeBy(a) })
    if (!r.dryRun) app.activity.record({ action: 'dataops.copied_to_server', projectId: a.projectId, target: { type: 'snapshot', id: r.snapshotId }, details: { target: r.target }, actor: a })
    return c.json(r)
  })
  http.post(`${P}/migrate/rename-field`, { dryRun: true }, async (c) => {
    const a = admin(c)
    const b = await body(c)
    if (b.schema !== false) need(a, 'schema:write')
    if (!b.type || !b.from || !b.to) throw badRequest('type, from and to are required')
    const r = await renameField(app, a.projectId, { type: b.type, from: b.from, to: b.to, datasets: b.datasets, schema: b.schema, dryRun: !!b.dryRun, author: a.author, by: freezeBy(a) })
    if (!r.dryRun) app.activity.record({ action: 'schema.rename_field', projectId: a.projectId, target: { type: 'type', id: b.type }, details: { from: b.from, to: b.to, snapshot: r.snapshot }, actor: a })
    return c.json(r)
  })

  // ---------------------------------------------------------------- object store for pushes from other instances
  const storeKey = (c: Context<Env>) => {
    const prefix = `/v1/projects/${c.req.param('pid')}/backup/store/`
    const raw = c.req.path.startsWith(prefix) ? c.req.path.slice(prefix.length) : ''
    let key: string
    try { key = raw.split('/').map(decodeURIComponent).join('/') } catch { throw badRequest('Invalid key encoding') }
    return checkKey(key)
  }
  const local = (pid: string) => ops().snapshots.open(pid, 'local').target
  http.get(`${P}/backup/store`, async (c) => { const a = admin(c); return c.json({ items: await local(a.projectId).list(c.req.query('prefix') ?? '') }) })
  http.on(['GET', 'HEAD'], `${P}/backup/store/*`, async (c) => {
    const a = admin(c)
    const key = storeKey(c)
    const t = local(a.projectId)
    if (c.req.method === 'HEAD') return c.body(null, (await t.exists(key)) ? 200 : 404)
    // TES-570: streamed from the file (a snapshot of a large dataset is hundreds of MB).
    const file = join((t as unknown as { root: string }).root, ...key.split('/'))
    const st = existsSync(file) ? statSync(file) : null
    if (!st?.isFile()) throw new SepareError(404, 'not_found', `Object ${key} not found`)
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(st.size), 'cache-control': 'no-store' } })
  })
  /**
   * TES-925: while the organization's policy keeps this project's backups on the server disk, a push may add objects
   * (another server copying to this project) but not replace or remove what a snapshot of the policy needs.
   */
  const keepStored = async (pid: string, key: string, replacing: boolean) => {
    if (!/^(snapshots|blobs)\//i.test(key) || !organizationBackups(app).policyFor(pid)?.targets.includes('local')) return
    if (replacing && !(await local(pid).exists(key))) return
    organizationBackups(app).assertOwn(pid, `Object ${key} cannot be ${replacing ? 'replaced' : 'removed'}`)
  }
  /** Bytes in a project's local store (its snapshots and the objects other instances pushed). */
  const storeBytes = async (pid: string) => (await local(pid).list('')).reduce((n, i) => n + (i.size ?? 0), 0)
  http.put(`${P}/backup/store/*`, async (c) => {
    const a = admin(c)
    const key = storeKey(c)
    await keepStored(a.projectId, key, true)
    const dir = mkdtempSync(join(tmpdir(), 'separe-store-'))
    try {
      const file = join(dir, 'upload')
      await pipeline(Readable.from(limited(c.req.raw.body, MAX_IMPORT_BYTES)), createWriteStream(file))
      const size = statSync(file).size
      // TES-450: pushes must not fill the server's disk. (1) Keep the larger of 1 GiB and 5 % of the
      // disk free. (2) With an organization storage quota, the stores of its projects count next to its assets.
      const target = local(a.projectId) as { root?: string }
      let at = target.root ?? env.str('SEPARE_DATA_DIR')!
      while (!existsSync(at) && dirname(at) !== at) at = dirname(at)
      const fs = statfsSync(at)
      const free = fs.bavail * fs.bsize, reserve = Math.max(1024 ** 3, fs.blocks * fs.bsize * 0.05)
      if (size > free - reserve) {
        throw new SepareError(507, 'insufficient_storage', `Not enough free disk space for ${size} bytes: the server keeps ${Math.round(reserve / 1024 ** 2)} MB free`,
          { details: { size, free, reserve }, hint: 'Delete old objects with DELETE …/backup/store/<key>, prune snapshots, or give the server more disk' })
      }
      const project = app.project(a.projectId)
      const orgId = project?.organizationId
      const limit = orgId ? app.identity.orgs.get(orgId)?.quotas.storageBytes : undefined
      if (orgId && typeof limit === 'number') {
        let stores = 0
        for (const pid of app.identity.orgs.projectIds(orgId)) stores += await storeBytes(pid)
        const usage = storageBytes(app, orgId, true) + stores
        if (usage + size > limit) throw quotaExceeded('storageBytes', limit, usage, 409, size)
      }
      await local(a.projectId).put(key, { file })
    } finally { rmSync(dir, { recursive: true, force: true }) }
    return c.json({ ok: true, key }, 201)
  })
  http.delete(`${P}/backup/store/*`, async (c) => { const a = admin(c); const key = storeKey(c); await keepStored(a.projectId, key, false); await local(a.projectId).delete(key); return c.json({ ok: true }) })
}
