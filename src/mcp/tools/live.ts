// TES-008: wait_for_changes, the agent path to the live content API. MCP calls are request/response, so instead of a
// stream the tool long-polls the same hub and returns the same events as GET /data/live/:dataset.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { live, eventFor, liveAccess, liveCapKey, type LiveEvent, type LiveView } from '../../live/index.ts'
import { SepareError } from '../../lib/errors.ts'
import { recheckAccess } from '../credential.ts'
import type { Ctx } from '../../content/service.ts'
import type { App } from '../../server/context.ts'

const MAX_WAIT = 55
/**
 * 0.20 (WS-V, R-08): a waiting call re-checks its credential's access at least this often (and whenever it wakes), so
 * a revocation or a transfer ends the poll with an error instead of returning data. Tests lower it.
 */
export const WAIT_LIMITS = { recheckMs: 10_000 }

/** The call's access now (WS-V): 401 unauthorized when the credential is gone, 403 project_not_allowed when it can no longer act in the project. */
function stillAllowed(app: App, ctx: Ctx, perspective: string): Ctx {
  const r = recheckAccess(app, ctx.access, ctx.project.id)
  if ('lost' in r) {
    if (r.lost === 'revoked') throw new SepareError(401, 'unauthorized', 'The credential of this call was revoked or has expired while it waited', { hint: 'Connect again with a valid token; nothing after the last returned cursor was delivered' })
    throw new SepareError(403, 'project_not_allowed', `This credential can no longer act in project ${ctx.project.id} (it moved to another organization, or the access was removed)`, { hint: 'Call list_projects for the projects you can use' })
  }
  const project = app.admin.project(ctx.project.id) ?? ctx.project
  const next: Ctx = { project, ds: ctx.ds, access: r.access }
  if (r.access.datasets && !r.access.datasets.includes(ctx.ds.name)) throw new SepareError(403, 'forbidden', `This credential can no longer read dataset "${ctx.ds.name}"`, { details: { required: `dataset:${ctx.ds.name}` } })
  liveAccess(next, perspective) // the perspective may need more than is left (drafts need content:read)
  return next
}

registerToolProvider(({ app }): Tool[] => [{
  name: 'wait_for_changes', toolset: 'content', title: 'Wait for content changes', perm: 'content:read', group: 'content.read',
  annotations: { title: 'Wait for content changes', ...ANN.read },
  description: 'Wait until documents in the dataset change, then return what changed (long poll; nothing is modified). ' +
    'Returns { events, cursor, timedOut, restart? }. Each event: { id, tags, documentIds, perspective, at, transactionId, author, fields?, scope? } (fields: the top-level fields each document had changed); ' +
    'documentIds are the changed ids (drafts keep their "drafts." prefix), scope "dataset" means many documents changed at once (refetch what you need). ' +
    'Pass the returned cursor as `since` on the next call to get every change in between, even ones made while you were not waiting; ' +
    'without `since` the tool waits for the next change from now. `restart` means the cursor is too old or the server restarted: re-read the documents you care about. ' +
    `Waits at most timeoutSeconds (default 25, max ${MAX_WAIT}). Default perspective "drafts" (draft edits included); "published" reports only published changes. ` +
    'Use it to react to edits by people or other agents, e.g. re-check a document after a reviewer touched it.',
  inputSchema: toolHelpers.obj({
    since: { type: 'string', description: 'Cursor (event id) from a previous call; events after it are returned at once' },
    timeoutSeconds: { type: 'number', description: `Seconds to wait for a change (1-${MAX_WAIT}, default 25)` },
    perspective: { type: 'string', enum: ['drafts', 'published', 'raw'], description: 'drafts (default) includes draft edits; published only published changes' },
    types: { type: 'array', items: { type: 'string' }, description: 'Only report changes to these document types' },
    ids: { type: 'array', items: { type: 'string' }, description: 'Only report changes to these document ids (with or without the drafts. prefix)' },
    dataset: toolHelpers.dataset,
  }),
  run: async (a, ctx) => {
    const perspective = liveAccess(ctx, a.perspective ?? 'drafts')
    const hub = live(app)
    const view: LiveView = { ctx, perspective }
    const timeout = Math.min(MAX_WAIT, Math.max(1, Number(a.timeoutSeconds ?? 25) || 25)) * 1000
    const deadline = Date.now() + timeout
    const types: string[] | null = Array.isArray(a.types) && a.types.length ? a.types.map(String) : null
    const ids: Set<string> | null = Array.isArray(a.ids) && a.ids.length ? new Set(a.ids.map((x: unknown) => String(x).replace(/^drafts\./, ''))) : null
    const wanted = (e: LiveEvent) => {
      if (e.scope === 'dataset') return true
      if (types && !types.some((t) => e.tags.includes(`separe:${ctx.project.id}:type:${t}`))) return false
      if (ids && !e.documentIds.some((d) => ids.has(d.replace(/^drafts\./, '')))) return false
      return true
    }
    let cursor: string = typeof a.since === 'string' && a.since ? a.since : hub.head(ctx.ds.id)
    // TES-284 (audit R-17): a waiting call holds a live connection slot of its credential, like an SSE stream, so an
    // agent cannot park unbounded numbers of 55-second polls. Taken only when the call actually has to wait.
    let slot: { release: () => void } | null = null
    try {
      for (;;) {
        const r = hub.since(ctx.ds.id, cursor)
        if (r.kind === 'restart') return { events: [], cursor: hub.head(ctx.ds.id), timedOut: false, restart: r.reason }
        if (r.kind === 'replay') {
          cursor = r.records[r.records.length - 1].id
          const events = r.records.map((rec) => eventFor(app, view, rec)).filter((e): e is LiveEvent => !!e && wanted(e))
          if (events.length) return { events, cursor, timedOut: false }
        }
        const left = deadline - Date.now()
        if (left <= 0) return { events: [], cursor, timedOut: true }
        slot ??= hub.admit(liveCapKey(ctx.access.principal))
        if (!slot) {
          throw new SepareError(429, 'too_many_connections', 'Too many open live connections and wait_for_changes calls for this credential', {
            details: { limit: hub.options.maxPerClient, cursor },
            hint: 'Wait for your other wait_for_changes calls to return (they end after timeoutSeconds) and run one wait loop per dataset, passing the returned cursor as `since`; close live streams you no longer read',
          })
        }
        await hub.wait({ datasetId: ctx.ds.id, projectId: ctx.project.id, dataset: ctx.ds.name }, Math.min(left, WAIT_LIMITS.recheckMs))
        // WS-V (R-08): the access may have changed while waiting (revoked, expired, transferred, narrowed); events
        // are filtered with the access the credential has now.
        view.ctx = stillAllowed(app, view.ctx, perspective)
      }
    } finally { slot?.release() }
  },
}])
