// WS-E MCP tools: snapshots and dataset export for agents. TES-368: copy, delete, promote and prune revisions of one dataset.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { dataops } from '../../dataops/service.ts'
import { isAssetDoc, isDraft } from '../../dataops/core.ts'
import { exportSourceFromApp, streamExport } from '../../dataops/archive.ts' // TES-517 C13
import { resolveSelection } from '../../dataops/selection.ts'
import { fetchUrl } from '../../media/media.ts'
import { allowPrivateNetwork } from '../../lib/outbound.ts'
import { env } from '../../config.ts'
import { can } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { callApi } from '../dispatch.ts'
import { readPaging, pageArray } from '../../lib/paging.ts' // TES-364
import { pagingProps } from './_api.ts'
import { assertCommentsExport } from '../../comments/service.ts' // feat/comment-attachments
import { freezeBy } from '../../content/freeze.ts' // TES-736: who made a snapshot
import type { SnapshotKind } from '../../dataops/snapshots.ts'
import type { SnapshotRow } from '../../dataops/store.ts'
import { snapshotKinds, withView, type SnapshotView } from '../../dataops/snapshot-view.ts'

const { obj, dataset } = toolHelpers
const INLINE_LIMIT = 1024 * 1024
/** TES-517 C13: archives travel through memory in a tool call (base64); larger ones go through the HTTP API. */
const MCP_ARCHIVE_BYTES = Math.min(20, env.positive('SEPARE_MAX_IMPORT_MB')) * 1048576
const MCP_BASE64_CHARS = 28 * 1048576 // ≈ 20 MB of bytes

registerToolProvider(({ app, project, access }): Tool[] => [
  {
    name: 'create_snapshot', toolset: 'admin', group: 'ops.backups', title: 'Create snapshot', perm: 'admin',
    annotations: { title: 'Create snapshot', ...ANN.write },
    description: 'Create a point-in-time snapshot (backup) of the project or some datasets: every document incl. drafts, schema, settings, asset files and the documents\' comments. Use before risky bulk edits; restore with restore_snapshot.',
    inputSchema: obj({ label: { type: 'string', description: 'Short note, e.g. "before bulk retagging"' }, datasets: { type: 'array', items: { type: 'string' }, description: 'Default: all datasets' }, target: { type: 'string', description: 'Backup target name (default "local")' } }),
    run: async (a) => {
      const s = await dataops(app).snapshots.create(project.id, { label: a.label, datasets: a.datasets, target: a.target, kind: 'manual', actor: access.principal.kind === 'user' ? access.principal.user.email : access.principal.kind === 'token' ? `token:${access.principal.token.label}` : access.principal.kind, by: freezeBy(access), activity: false })
      app.activity.record({ action: 'snapshot.create', projectId: project.id, target: { type: 'snapshot', id: s.id }, details: { target: s.targetId, via: 'mcp', kind: 'manual', label: s.label }, actor: access })
      return { id: s.id, target: a.target ?? 'local', createdAt: s.createdAt, datasets: s.summary.datasets, assets: s.summary.assets, uploadedAssets: s.uploadedAssets, size: { total: s.summary.totalBytes ?? null, added: s.summary.bytes } }
    },
  },
  {
    name: 'list_snapshots', toolset: 'admin', group: 'ops.backups', title: 'List snapshots', perm: 'admin',
    annotations: { title: 'List snapshots', ...ANN.read },
    description: 'List snapshots (newest first) with kind (manual, scheduled, safety, deploy, migration), label, who made it (createdBy: a person, a token, a schedule or the server), per-dataset document counts, '
      + 'the number of asset files, and size: total = what a restore brings back (its data and every file it references; null for older snapshots until get_snapshot reads them), '
      + 'added = what it stored on its target (files are shared by the snapshots of a target, so later snapshots add only their data and new files; null when unknown). '
      + 'A safety snapshot taken before a restore names the restored snapshot in restoreOf. get_snapshot shows one in full, with its activity.',
    inputSchema: obj({ target: { type: 'string', description: 'Backup target name (default: all targets)' }, kind: { type: 'string', description: 'Only these kinds: one or a comma list of manual, scheduled, safety, deploy, migration' }, ...pagingProps(['created', 'label', 'kind', 'size'], 30) }),
    run: async (a) => {
      const kinds = snapshotKinds(a.kind)
      let all = await dataops(app).snapshots.list(project.id, { target: a.target })
      if (kinds) all = all.filter((s) => kinds.includes(s.kind as SnapshotKind))
      // TES-364: one page with the paging fields (default: the newest 30).
      const p = readPaging(a, { sorts: ['created', 'label', 'kind', 'size'] as const, defaultSort: 'created', defaultPageSize: 30 })
      const { rows, ...info } = pageArray(all, p, { created: (s) => s.createdAt, label: (s) => s.label, kind: (s) => s.kind, size: (s) => s.summary?.totalBytes ?? s.summary?.bytes })
      const out = (s: SnapshotRow & SnapshotView) => ({
        id: s.id, target: s.targetId, kind: s.kind, label: s.label, createdAt: s.createdAt, createdBy: s.createdBy, ...(s.restoreOf ? { restoreOf: s.restoreOf } : {}),
        datasets: s.summary.datasets, assets: s.summary.assets, encrypted: s.summary.encrypted,
        size: { total: s.summary.totalBytes ?? null, added: s.summary.rescanned ? null : s.summary.bytes },
      })
      return { snapshots: withView(app, dataops(app).store, project.id, rows).map(out), ...info }
    },
  },
  {
    name: 'get_snapshot', toolset: 'admin', group: 'ops.backups', title: 'Snapshot details', perm: 'admin',
    annotations: { title: 'Snapshot details', ...ANN.read },
    description: 'One snapshot in full, as the Studio\'s snapshot page shows it: kind, label, createdAt, createdBy (a person, a token, a schedule or the server), schedule, target, encrypted, schema version and types, compression, '
      + 'per dataset the documents, drafts, asset documents and comments, the discussions, sizes (total: what a restore brings back; added: what it stored on its target, null when unknown; data: its packed documents, comments and discussions; files: the asset files it references; documents: the documents before compression), '
      + 'the number of asset files, missingAssets (files that were already gone from the server when it was taken: a restore brings back their documents without them), restoreOf for a safety snapshot taken before a restore, '
      + 'and activity: who created, copied, downloaded, restored or deleted it (on any target), newest first. activity is null with a hint when your role cannot read the activity log (activity:read). '
      + 'Restore with restore_snapshot; compare, copy, download and delete through call_api (…/snapshots/<id>/diff, /copy, /download, DELETE).',
    inputSchema: obj({ id: { type: 'string', description: 'The snapshot id (from list_snapshots)' }, target: { type: 'string', description: 'Backup target name or id (default: the target that holds it, local first)' } }, ['id']),
    run: async (a) => {
      const base = `/v1/projects/${project.id}/snapshots/${encodeURIComponent(String(a.id))}`
      const r = await callApi<Record<string, any>>(app, access.principal, { method: 'GET', path: base, query: a.target ? { target: a.target } : {} })
      const { assets, settings: _s, roles: _r, activity: link, missingAssets, ...rest } = r
      let activity: unknown = null, activityHint: string | undefined
      if (link?.allowed) {
        const log = await callApi<Record<string, any>>(app, access.principal, { method: 'GET', path: `/v1/projects/${project.id}/activity`, query: { targetType: 'snapshot', target: String(a.id), pageSize: 50, sort: 'time', order: 'desc' } })
        activity = (log.events ?? []).map((e: any) => ({ id: e.id, ts: e.ts, action: e.action, summary: e.summary, actor: { kind: e.actor?.kind, id: e.actor?.id ?? null, label: e.actor?.label ?? null }, via: e.via, outcome: e.outcome, details: e.details ?? null }))
      } else activityHint = 'Reading the activity of a snapshot needs activity:read (the activity log); ask a project admin to grant it'
      const missing = Array.isArray(missingAssets) ? missingAssets : []
      return { ...rest, assets: Array.isArray(assets) ? assets.length : 0, missingAssets: missing.slice(0, 50), ...(missing.length > 50 ? { missingAssetsTotal: missing.length } : {}), activity, ...(activityHint ? { activityHint } : {}) }
    },
  },
  {
    name: 'restore_snapshot', toolset: 'admin', group: 'ops.backups', title: 'Restore snapshot', perm: 'admin',
    annotations: { title: 'Restore snapshot', ...ANN.destructive }, confirm: true,
    description: 'Restore a snapshot (whole project, some datasets, or selected document ids). ALWAYS call with dryRun: true first and show the user the diff; then call again with confirm: true. A safety snapshot of the current state is taken automatically before writing. '
      + 'The restored documents\' comments are replaced by the snapshot\'s (datasets[].comments: restored, skipped, removed); nothing is notified. '
      + 'A restore of whole datasets also brings back the project discussions the snapshot holds that are gone (discussions: { discussions, posts }; merged, nothing newer is removed); discussions: false leaves them alone. '
      + 'It also puts back each restored dataset\'s redirects as the snapshot holds them (datasets[].redirects: restored, removed, unchanged; a promotion\'s safety snapshot undoes its redirect merge); redirects: false leaves them alone.',
    inputSchema: obj({
      id: { type: 'string' }, target: { type: 'string' }, datasets: { type: 'array', items: { type: 'string' } },
      ids: { type: 'array', items: { type: 'string' }, description: 'Restore only these documents (others untouched)' },
      schema: { type: 'boolean', description: 'Restore the schema too (default: true for full restores)' },
      discussions: { type: 'boolean', description: 'false: leave the project\'s discussions alone (default: bring back the ones that are gone)' },
      redirects: { type: 'boolean', description: 'false: leave the datasets\' redirects alone (default: a restore of whole datasets puts back the snapshot\'s)' },
      dryRun: { type: 'boolean', description: 'Only report what would change' },
    }, ['id']),
    run: async (a) => {
      const dryRun = a.dryRun === true // CON-4 (0.121): one rule: dryRun is opt-in, the restore needs confirm: true (the server checks it)
      // TES-309: through the HTTP route, so its checks (admin; schema:write unless only documents are restored) and audit entry apply.
      const r: Awaited<ReturnType<ReturnType<typeof dataops>['restore']>> = await callApi(app, access.principal, { method: 'POST', path: `/v1/projects/${project.id}/snapshots/${encodeURIComponent(a.id)}/restore`,
        body: { target: a.target, datasets: a.datasets, ids: a.ids, schema: a.schema, dryRun, ...(a.discussions === false ? { discussions: false } : {}), ...(a.redirects === false ? { redirects: false } : {}) } })
      return { ...r, datasets: r.datasets.map((d) => ({ ...d, diff: d.diff ? { added: d.diff.added, removed: d.diff.removed, changed: d.diff.changed, sample: d.diff.changes.slice(0, 30) } : undefined })) }
    },
  },
  {
    name: 'get_dataset', toolset: 'data', title: 'Dataset details', perm: 'content:read', group: 'content.read',
    annotations: { title: 'Dataset details', ...ANN.read },
    description: 'Technical details and statistics of one dataset (default: the project default dataset): visibility, default flag, created time and id; '
      + 'the API URLs (query, doc, mutate, actions, assets, live, export) and a ready `separe` client snippet; documents (published, drafts, versions in open releases) '
      + 'and the same per document type, sorted by size; assets (images, files: count and bytes); history (stored revisions, transactions, retention settings); '
      + 'lastWrite (time and author); storage (bytes on disk where measurable); requests of the last 7 days without Studio traffic (requests, errors, errorRate, p95; needs analytics:read); '
      + 'access (what anonymous callers can read; for admins the tokens, custom roles, CORS origins and webhooks that reach this dataset); '
      + 'operations: each action on the dataset (set default, visibility, copy, export, back up, promote, prune revisions, delete) with its HTTP route, MCP tool, permission, '
      + 'and allowed/reason for you. Run an operation with its MCP tool, or with call_api using method, path and body. `unavailable` lists fields the server could not answer and why. '
      + 'access and operations come as a summary (what reaches the dataset, and the operations you may run); detail: true returns them whole.',
    inputSchema: obj({ dataset, detail: { type: 'boolean', description: 'access and operations in full' } }),
    run: async (a, ctx) => {
      const r = await callApi<Record<string, any>>(app, access.principal, { method: 'GET', path: `/v1/projects/${project.id}/datasets/${encodeURIComponent(ctx.ds.name)}` })
      if (a.detail === true) return r
      // SIZE-8 (0.121): about 14,500 characters on the demo, a fifth of it access and operations.
      const count = (v: unknown) => (Array.isArray(v) ? v.length : undefined)
      const acc = r.access && typeof r.access === 'object' ? Object.fromEntries(Object.entries(r.access).map(([k, v]) => [k, Array.isArray(v) ? count(v) : v])) : r.access
      const ops = Array.isArray(r.operations) ? r.operations.filter((o: any) => o.allowed).map((o: any) => ({ id: o.id, mcp: o.mcp ?? null })) : r.operations
      return { ...r, access: acc, operations: ops, hint: 'detail: true returns access (the tokens, roles, CORS origins and webhooks) and every operation with its route, permission and why one is not allowed' }
    },
  },
  // TES-368: the operations get_dataset lists, as dedicated tools over their HTTP routes (same checks and limits).
  {
    name: 'copy_dataset', toolset: 'admin', title: 'Copy dataset', perm: 'admin', group: 'admin.datasets',
    annotations: { title: 'Copy dataset', ...ANN.write },
    description: 'Copy one dataset (default: the project default dataset) into a NEW dataset: every document, drafts included; asset files are shared, not duplicated. '
      + 'dryRun: true reports the new dataset and what it would hold (wouldCopy: documents, assets, revisions) without creating it. '
      + '`to` must be a new name (lowercase letters, digits, "-" and "_"); to update an existing dataset use promote_dataset. visibility defaults to the source\'s. Needs admin.',
    inputSchema: obj({
      dataset: { type: 'string', description: 'The dataset to copy (default: the project default dataset)' },
      target: { type: 'string', description: 'Name of the new dataset, e.g. "staging"' },
      visibility: { type: 'string', enum: ['public', 'private'], description: 'Visibility of the new dataset (default: the source\'s)' },
      dryRun: { type: 'boolean', description: 'Only report what the copy would create' },
    }, ['target']),
    run: (a, ctx) => callApi(app, access.principal, { method: 'POST', path: `/v1/projects/${project.id}/datasets/${encodeURIComponent(ctx.ds.name)}/copy`, body: { to: a.target, visibility: a.visibility, dryRun: a.dryRun === true } }),
  },
  {
    // FAM-8 (0.121): one tool for a dataset's own settings (it was set_dataset_frozen; creating, visibility and the
    // default were call_api only). TES-536: the freeze.
    name: 'update_dataset', toolset: 'admin', title: 'Create or change a dataset', perm: 'admin', group: 'admin.datasets',
    annotations: { title: 'Create or change a dataset', ...ANN.update },
    description: 'Create a dataset (create: "<name>", public unless visibility "private") or change one (dataset): visibility (private datasets need a token for every read), default: true (the SDK, MCP tools and the Studio use it when no dataset is given), '
      + 'frozen: true (read-only, with an optional note: every write is refused with 409 dataset_frozen; reads and delivery keep working) or false (writable again, also after an operation such as promote or a migration froze it and stopped). '
      + 'get_dataset shows a dataset in detail. dryRun: true reports the changes without saving. Needs admin.',
    inputSchema: obj({
      dataset: { type: 'string', description: 'The dataset to change (default: the project default dataset)' },
      create: { type: 'string', description: 'Create a dataset with this name (lowercase letters, digits, - and _); the other arguments then apply to it' },
      visibility: { type: 'string', enum: ['public', 'private'] },
      default: { type: 'boolean', enum: [true], description: 'Make it the project default dataset' },
      frozen: { type: 'boolean', description: 'true: read-only; false: writable again' },
      note: { type: 'string', maxLength: 200, description: 'Why (with frozen: true), e.g. "Content freeze for the launch"' },
      dryRun: { type: 'boolean', description: 'Only report the changes' },
    }),
    run: async (a, ctx) => {
      const changes = { ...(a.visibility !== undefined ? { visibility: a.visibility } : {}), ...(a.default === true ? { default: true } : {}), ...(a.frozen !== undefined ? { frozen: a.frozen } : {}), ...(a.note !== undefined ? { note: a.note } : {}) }
      const base = `/v1/projects/${project.id}/datasets`
      if (typeof a.create === 'string') {
        const name = a.create
        if (app.admin.dataset(project.id, name)) throw new SepareError(409, 'dataset_exists', `The dataset ${name} exists`, { hint: `Change it with update_dataset { dataset: "${name}", … }` })
        if (a.dryRun === true) return { dryRun: true, create: name, visibility: a.visibility ?? 'public', ...(Object.keys(changes).length ? { then: changes } : {}) }
        const made = await callApi(app, access.principal, { method: 'POST', path: base, body: { name, visibility: a.visibility ?? 'public' } })
        const { visibility: _v, ...rest } = changes
        return Object.keys(rest).length ? callApi(app, access.principal, { method: 'PATCH', path: `${base}/${encodeURIComponent(name)}`, body: rest }) : made
      }
      if (!Object.keys(changes).length) throw new SepareError(400, 'invalid_arguments', 'update_dataset: nothing to change', { hint: 'Pass create, visibility, default: true and/or frozen' })
      return callApi(app, access.principal, { method: 'PATCH', path: `${base}/${encodeURIComponent(ctx.ds.name)}`, body: { ...changes, dryRun: a.dryRun === true } })
    },
  },
  {
    name: 'delete_dataset', toolset: 'admin', title: 'Delete dataset', perm: 'admin', group: 'admin.datasets',
    annotations: { title: 'Delete dataset', ...ANN.destructive }, confirm: true,
    description: 'Delete one dataset and everything in it: documents (drafts included), asset documents, revisions, releases and webhooks of the dataset. This cannot be undone. '
      + 'Call it with dryRun: true first: wouldDelete counts the documents, assets and revisions that would go. Show it to the user, consider create_snapshot { datasets: [<name>] }, '
      + 'then call again with confirm: true. The default dataset cannot be deleted (make another one the default first). Needs admin.',
    inputSchema: obj({
      dataset: { type: 'string', description: 'The dataset to delete (required; never the default dataset)' },
      dryRun: { type: 'boolean', description: 'Only report what would be deleted' },
    }, ['dataset']),
    run: (a, ctx) => callApi(app, access.principal, { method: 'DELETE', path: `/v1/projects/${project.id}/datasets/${encodeURIComponent(ctx.ds.name)}`,
      query: a.dryRun === true ? { dryRun: 'true' } : { confirm: ctx.ds.name } }),
  },
  {
    name: 'prune_revisions', toolset: 'admin', title: 'Prune old revisions', perm: 'admin', group: 'ops.backups',
    annotations: { title: 'Prune old revisions', ...ANN.destructive }, confirm: true,
    description: 'Delete old revisions (document history) of one dataset by the project\'s retention settings (settings.history: days, keepLast; get_dataset shows them under history.retention), '
      + 'or by a stricter one-off days / keepLast. Revisions newer than the cutoff and the newest keepLast per document stay; documents themselves never change. '
      + 'Call it with dryRun: true first: the report says how many revisions would go (deleted, per dataset). Then call again with confirm: true. '
      + 'Needs admin.',
    inputSchema: obj({
      dataset,
      days: { type: 'integer', description: 'Keep revisions newer than this many days (default: the project setting)' },
      keepLast: { type: 'integer', description: 'Always keep this many newest revisions per document (default: the project setting)' },
      dryRun: { type: 'boolean', description: 'Only report what would be deleted' },
    }),
    run: (a, ctx) => callApi(app, access.principal, { method: 'POST', path: `/v1/projects/${project.id}/history/prune`,
      body: { datasets: [ctx.ds.name], days: a.days, keepLast: a.keepLast, dryRun: a.dryRun === true, via: 'mcp' } }),
  },
  {
    name: 'promote_dataset', toolset: 'admin', egress: true, title: 'Promote dataset', perm: 'admin', group: 'ops.copy',
    annotations: { title: 'Promote dataset', ...ANN.destructive }, confirm: true,
    description: 'Copy the content of one dataset (default: the project default dataset) into another one, e.g. staging → production. mode "published" (default) copies the published documents '
      + 'and keeps the target\'s drafts; "all" makes the target an exact copy (drafts included). deleteMissing removes published documents the source does not have; ids promotes only those documents. '
      + 'The managed redirects of the source go along (merged: the target keeps its own; a source with another destination in the target wins and is listed in redirects.conflicts), except with ids or redirects: false. '
      + 'Call it with dryRun: true first: diff counts added, changed and removed documents with a sample of the changes, redirects what happens to the redirects, draftsLeft the drafts that stay in the source. Show it to the user, then call again with confirm: true; '
      + 'a safety snapshot of the target is taken first (restore_snapshot undoes the documents; the snapshot holds no redirects). createTarget: true creates a missing target dataset. Needs admin.',
    inputSchema: obj({
      dataset: { type: 'string', description: 'The source dataset (default: the project default dataset)' },
      target: { type: 'string', description: 'The target dataset' },
      mode: { type: 'string', enum: ['published', 'all'], description: 'published (default): published documents only; all: an exact copy, drafts included' },
      deleteMissing: { type: 'boolean', description: 'Also remove published documents of the target that the source does not have' },
      ids: { type: 'array', items: { type: 'string' }, description: 'Promote only these documents (published ids); the redirects stay unless redirects: true' },
      redirects: { type: 'boolean', description: 'Carry the managed redirects (default: true, false with ids)' },
      createTarget: { type: 'boolean', description: 'Create the target dataset when it does not exist' },
      dryRun: { type: 'boolean', description: 'Only report the diff' },
    }, ['target']),
    run: async (a, ctx) => {
      const r = await callApi(app, access.principal, { method: 'POST', path: `/v1/projects/${project.id}/datasets/${encodeURIComponent(ctx.ds.name)}/promote`,
        body: { to: a.target, mode: a.mode, deleteMissing: a.deleteMissing, ids: a.ids, createTarget: a.createTarget, dryRun: a.dryRun === true, ...(typeof a.redirects === 'boolean' ? { redirects: a.redirects } : {}) } }) as { diff: { added: number; removed: number; changed: number; changes: unknown[] } }
      return { ...r, diff: { added: r.diff.added, changed: r.diff.changed, removed: r.diff.removed, sample: r.diff.changes.slice(0, 30) } }
    },
  },
  {
    name: 'export_dataset', toolset: 'data', title: 'Export dataset', perm: 'content:read', group: 'content.read',
    annotations: { title: 'Export dataset', ...ANN.read },
    description: 'Export a dataset, or a selection of it, as the one Separe archive (.tar.gz: NDJSON, the media files, the schema). '
      + 'Select documents with ids (document ids and/or asset ids), a GROQ-lite query (every _id in its result; it runs as you) and types; '
      + 'references: "direct" adds the documents they reference (one level). A selection carries only the media its documents use; both versions of a document come along '
      + '(drafts: false for published only). Returns counts and an authenticated download URL (send the same Bearer token; POST with a JSON body for long id lists). '
      + `archive: true also returns the archive as base64 (at most ${MCP_ARCHIVE_BYTES / 1048576} MB): pass it to import_archive in another project to move documents with their media. `
      + 'inline: true returns the NDJSON of small exports (≤ 1 MB). comments: true adds the documents\' comments with their files and reactions (private: off by default; needs comment access).',
    inputSchema: obj({
      dataset, drafts: { type: 'boolean', description: 'Include drafts (default true)' }, types: { type: 'array', items: { type: 'string' }, description: 'Only these document types (assets follow the documents)' },
      ids: { type: 'array', items: { type: 'string' }, description: 'Only these documents (published ids) and assets' },
      query: { type: 'string', description: 'Only the documents a GROQ-lite query returns, e.g. *[_type == "post" && category->slug.current == "news"]' },
      references: { type: 'string', enum: ['none', 'direct'], description: 'With ids or query: direct also exports the documents they reference (one level)' },
      assets: { type: 'boolean', description: 'Include the media files (default true)' },
      archive: { type: 'boolean', description: 'Also return the .tar.gz as base64 (for import_archive)' }, inline: { type: 'boolean' },
      comments: { type: 'boolean', description: 'Also the comments of the exported documents, with their files and reactions (private; default false)' },
    }),
    run: async (a, ctx) => {
      if (!can(access, 'content:read', ctx.ds.name)) throw new SepareError(403, 'forbidden', 'Missing permission: content:read')
      const isAdmin = can(access, 'admin')
      // TES-309: like GET …/export: a type scope (C15) limits the types; asking only for unreadable types is a 403.
      const readable = isAdmin ? null : app.content.readableTypes(ctx)
      const types: string[] | undefined = readable ? (a.types?.length ? a.types.filter((t: string) => readable.includes(t)) : readable) : a.types
      if (types && !types.length) throw new SepareError(403, 'forbidden', 'Missing permission: content:read (no readable document types)')
      const selection = resolveSelection(app, ctx, { ids: a.ids, query: a.query, references: a.references })
      const assets = a.assets !== false
      // feat/comment-attachments: comments only on request, for a caller who may read them.
      if (a.comments === true) assertCommentsExport(app, access, [ctx.ds.name])
      // TES-217: non-admin exports hold what the caller can read (private assets follow their documents) and no settings beyond locales and sites.
      const src = exportSourceFromApp(app, project.id, {
        datasets: [ctx.ds.name], kind: 'dataset', drafts: a.drafts !== false, types, assets, roles: isAdmin, publicSettings: !isAdmin, selection,
        visible: isAdmin ? undefined : (d) => app.content.canRead(ctx, d, 'raw'),
        ...(a.comments === true ? { comments: { admin: isAdmin } } : {}),
      })
      const docs = src.capture.datasets[0].docs ?? []
      const qs = new URLSearchParams({ dataset: ctx.ds.name, ...(a.drafts === false ? { drafts: '0' } : {}), ...(assets ? {} : { assets: '0' }), ...(types?.length ? { types: types.join(',') } : {}),
        ...(a.ids?.length ? { ids: a.ids.join(',') } : {}), ...(a.query ? { query: a.query } : {}), ...(selection && selection.references !== 'none' ? { references: selection.references } : {}), ...(a.comments === true ? { comments: '1' } : {}) })
      app.activity.record({ action: 'dataops.export', projectId: project.id, dataset: ctx.ds.name, details: { kind: 'dataset', types: types ?? null, via: 'mcp', ...(selection ? { selected: selection.ids.length, query: !!a.query, references: selection.references } : {}) }, actor: access })
      const out: Record<string, unknown> = {
        dataset: ctx.ds.name, documents: docs.filter((d) => !isAssetDoc(d)).length, drafts: docs.filter((d) => isDraft(d._id)).length, assets: docs.filter(isAssetDoc).length,
        downloadUrl: `${app.config.publicUrl}/v1/projects/${project.id}/export?${qs}`, auth: 'Send the same Bearer token',
      }
      if (a.archive) {
        const { stream, done } = streamExport(src, { assets })
        const parts: Buffer[] = []
        let size = 0
        for await (const chunk of stream) {
          size += (chunk as Buffer).length
          if (size > MCP_ARCHIVE_BYTES) {
            stream.destroy()
            throw new SepareError(413, 'too_large', `The archive is larger than ${MCP_ARCHIVE_BYTES / 1048576} MB, the limit of a tool result`, { hint: 'Select fewer documents, export with assets: false, or download it from downloadUrl and import it over HTTP (POST /p/<project>/v1/import/<dataset>)' })
          }
          parts.push(chunk as Buffer)
        }
        await done
        out.base64 = Buffer.concat(parts).toString('base64')
        out.bytes = size
      }
      if (a.inline) {
        // TES-570: the lines are counted, not joined, until the limit: a large dataset never becomes one string.
        const lines: string[] = []
        let bytes = 0
        for (const d of docs) {
          const line = JSON.stringify(d)
          bytes += Buffer.byteLength(line) + (lines.length ? 1 : 0)
          if (bytes > INLINE_LIMIT) break
          lines.push(line)
        }
        if (bytes > INLINE_LIMIT) out.inline = `Too large to inline (more than ${Math.round(INLINE_LIMIT / 1024)} KB); use downloadUrl`
        else out.ndjson = lines.join('\n')
      }
      return out
    },
  },
  // TES-482 (N4): a Notion export (Markdown & CSV .zip) through POST /p/:pid/v1/import/:dataset/notion.
  {
    name: 'import_notion', toolset: 'data', untrustedOutput: true, egress: true, title: 'Import a Notion export', perm: 'content:write', group: 'content.write',
    annotations: { title: 'Import a Notion export', ...ANN.destructive, openWorldHint: true /* a re-import replaces drafts */ },
    confirm: true, // 0.121 (CON-4): dryRun defaults to false like everywhere; a real import needs confirm: true
    policyFor: (a: { dryRun?: boolean; publish?: boolean }) => (a.dryRun !== true ? { group: a.publish ? 'content.publish' : 'content.write', readOnly: false } : { group: 'content.read', readOnly: true }),
    description: 'Import a Notion workspace export (Settings › Export, format Markdown & CSV, with subpages: a .zip) into this dataset. Pass base64 (≤ 20 MB) or a public https url. '
      + 'Run it with dryRun: true first: the report lists the types it creates (a Notion-style page type with a page tree, default notionPage, and one type per database with its columns as fields: '
      + 'select, multi-select, date, checkbox, number, URL, email, person (a project member, else text), relation (references)), the documents to create, update or leave unchanged, the files to upload, '
      + 'and what falls back (callouts, toggles, to-dos, equations, tables, code) or is not supported. Show it to the user, then call again with confirm: true. '
      + 'Creating types needs schema:write (or create them from the report\'s definitions first); files need assets:write; publish: true publishes (content:publish). '
      + 'pageType: an existing tree type with a rich-text body instead of notionPage. columns: { "<database>": { "<column>": "select" | "person" | "relation" | "skip" | "formula" | … } } overrides the guessed kinds. '
      + 'Ids are notion-<Notion id>: importing again leaves documents unchanged in Notion alone (edits made in Separe stay) and updates the others; a document changed on both sides is a conflict (documents.conflicts), skipped unless overwrite: true. Imported text never mentions people, and the import notifies nobody. Links between pages become mentions and links to documents; database links become linked views.',
    inputSchema: obj({
      dataset, base64: { type: 'string', description: 'The .zip, base64-encoded (≤ 20 MB)' }, url: { type: 'string', description: 'Public http(s) URL of the .zip (private addresses are refused)' },
      dryRun: { type: 'boolean', description: 'Only report the plan (run it first)' }, pageType: { type: 'string', description: 'The type of the pages (default notionPage, created when missing)' },
      publish: { type: 'boolean', description: 'Publish what is imported (default: drafts)' },
      overwrite: { type: 'boolean', description: 'Replace documents that changed in Notion and were edited in Separe since the last import (default: they are skipped as conflicts)' },
      columns: { type: 'object', description: 'Per database and column, the kind to use: string, text, number, boolean, date, datetime, url, email, select, multiSelect, person, relation, skip, formula, rollup' },
    }),
    run: async (a, ctx) => {
      let bytes: Uint8Array
      if (a.base64) {
        if (String(a.base64).length > MCP_BASE64_CHARS) throw new SepareError(413, 'too_large', 'base64 archives are limited to 20 MB', { hint: 'Pass a url instead, or use POST /p/<project>/v1/import/<dataset>/notion (separe dataset import)' })
        bytes = new Uint8Array(Buffer.from(String(a.base64), 'base64'))
      } else if (a.url) {
        if (!/^https?:\/\//i.test(String(a.url))) throw new SepareError(400, 'invalid_url', 'url must be an http(s) URL', { hint: 'Pass a public https URL or base64' })
        bytes = (await fetchUrl(String(a.url), MCP_ARCHIVE_BYTES, allowPrivateNetwork())).bytes
      } else throw new SepareError(400, 'bad_request', 'Pass base64 or url with the Notion export (.zip)', { hint: 'In Notion: Settings › Export all workspace content, format Markdown & CSV, include subpages' })
      return callApi(app, access.principal, { method: 'POST', path: `/p/${project.id}/v1/import/${encodeURIComponent(ctx.ds.name)}/notion`, raw: bytes, contentType: 'application/zip',
        query: { dryRun: a.dryRun === true ? 1 : undefined, pageType: a.pageType, publish: a.publish ? 1 : undefined, overwrite: a.overwrite ? 1 : undefined, columns: a.columns ? JSON.stringify(a.columns) : undefined } })
    },
  },
])
