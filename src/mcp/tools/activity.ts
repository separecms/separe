// 0.34 (N1, TES-365): the activity log for agents: list_activity and get_activity_event (its exportUrl streams every matching event). Read-only
// tools over the HTTP API (run in-process as the agent, so activity:read, dataset scope and the private-dataset rule
// apply). Descriptions let an agent answer "who changed this page?", "what did agents do today?" or "why was my call
// denied?" without the docs. 0.121: the same tools read an organization's or the instance's log (scope), which
// replaced list_instance_activity.
import { ANN, toolHelpers } from '../registry.ts'
import { principalKey, type Principal } from '../../auth/permissions.ts'
import { SavedFilters } from '../../views/filters.ts'
import { callApi } from '../dispatch.ts'
import { SepareError } from '../../lib/errors.ts'
import { ACTIVITY_DIMS } from '../../activity/filters.ts'
import { filterParams } from '../../lib/filters.ts' // TES-517 (B17): the grammar shared with the analytics tools
import { enc, int, objectArg, str, strs } from './_api.ts'
import { registerScopedTools, scopeOf, scopeProp, organizationIdProp, projectOf, instanceAs, organizationAs, organizationIdOf, type ScopeEnv, type ScopedTool } from './_scope.ts'

type Obj = Record<string, any>

const DIMS = ACTIVITY_DIMS.filter((d) => d !== 'project' && d !== 'organization')
/** TES-716: the dimensions list_activity can count (GET …/activity/facets); project and organization outside a project. */
const FACET_DIMS = ACTIVITY_DIMS.filter((d) => d !== 'target' && d !== 'q')
const FILTERS = {
  filters: objectArg('Only events matching these dimensions, e.g. { "via": "mcp", "action": "document.*", "outcome": ["denied", "failed"] }. A list (or a comma-separated string) is OR; different dimensions are AND. ' +
    'Dimensions: actor (user, token or credential id; a person also matches what agents did for them: add actorKind "user" for only their own actions, or "agent" for only what agents did for them), actorKind (user = a person, token, agent, system, anonymous, admin_as_user; and by credential or surface: project_token, organization_token, instance_token, automation, plugin), ' +
    'via (the channel: studio, mcp, api, cli, automation, plugin, webhook, chat, system), client (claude-code matches every version), ' +
    'category (the area: content, media, schema, access, settings, plugins, automations, data, security, agents, system), action (document.published, or a prefix: document.*), outcome (success, denied, failed), ' +
    'dataset, targetType (document, documents, asset, token, member, …), target (an id, e.g. a document id), docType, ip (the address as stored, or a prefix such as 192.0.2.*; needs activity:read), q (text in the summary, labels and ids). "(none)" matches events without a value.'),
  exclude: objectArg('Leave out events matching these dimensions (the same names and values as filters), e.g. { "via": "studio" }'),
  range: str('Time range: 15m, 1h, 6h, 24h, 7d, 30d, 90d, 1y, today, yesterday, thisMonth or lastMonth (default: the whole retained log)', { enum: ['15m', '1h', '6h', '24h', '7d', '30d', '90d', '1y', 'today', 'yesterday', 'thisMonth', 'lastMonth'] }),
  from: str('Start of a custom period (ISO 8601 or epoch ms) instead of range'), to: str('End of a custom period (default now)'),
  tz: str('IANA time zone for calendar ranges, e.g. Europe/Bratislava (default UTC)'),
  archive: str('Search an archived month instead of the live log: YYYY-MM (list_activity with archives: true shows which months are archived). Read-only; the file is streamed through the same filters'),
  savedFilter: str('Apply one of your saved filters (its id or name; list_views with kind "activity" lists them). filters, exclude and the period you pass are added on top'),
}
/** Where an activity call runs: the log's base route, as whom, and the key of the caller's saved filters there. */
function logOf(env: ScopeEnv, a: Obj): { base: string; as: Principal; savedScope: string; dims: readonly string[] } {
  const scope = scopeOf(env, a)
  if (scope === 'project') {
    const { project, access } = projectOf(env)
    return { base: `/v1/projects/${project.id}/activity`, as: access.principal, savedScope: `project:${project.id}`, dims: DIMS }
  }
  if (a.document !== undefined) throw new SepareError(400, 'bad_request', 'document needs scope "project"', { hint: 'One document\'s activity is in its project: leave scope out (or pass "project")' })
  if (scope === 'organization') {
    const oid = organizationIdOf(env, a)
    return { base: `/v1/organizations/${enc(oid)}/activity`, as: organizationAs(env), savedScope: `organization:${oid}`, dims: ACTIVITY_DIMS }
  }
  return { base: '/v1/instance/activity', as: instanceAs(env, true), savedScope: 'instance', dims: ACTIVITY_DIMS }
}

/** Filter arguments to query parameters (filters.x is x, exclude.x is not.x), on top of a saved filter's. */
function filterQuery(a: Obj, dims: readonly string[], saved: Record<string, string> = {}): Record<string, string | undefined> {
  const q: Record<string, string | undefined> = { ...saved }
  for (const k of ['range', 'from', 'to', 'tz', 'archive']) if (a[k] !== undefined) q[k] = a[k]
  if (a.from || a.to) delete q.range
  return { ...q, ...filterParams(a, dims) }
}

/** TES-485: the caller's saved filter of this log (404 with a hint when there is none by that id or name). */
function savedQuery(env: ScopeEnv, log: { as: Principal; savedScope: string }, idOrName: unknown): Record<string, string> {
  if (idOrName === undefined || idOrName === null || idOrName === '') return {}
  const key = principalKey(log.as)
  const f = key ? new SavedFilters(env.app).find(key, 'activity', log.savedScope, String(idOrName)) : null
  if (!f) throw new SepareError(404, 'not_found', `No saved activity filter "${String(idOrName).slice(0, 80)}"`, { hint: 'list_views with kind "activity" lists yours; upsert_view saves one' })
  return f.query
}

/** TES-716: counts per value of each asked dimension, with the same filters (the route checks the reader as the list does). */
async function facetsOf(env: ScopeEnv, log: ReturnType<typeof logOf>, a: Obj): Promise<Record<string, unknown>> {
  const other = ['document', 'archive', 'after', 'group'].filter((k) => a[k] !== undefined)
  if (other.length) throw new SepareError(400, 'bad_request', `facets cannot be combined with ${other.join(', ')}`, { details: { unexpected: other }, hint: 'Count the live log of a project, an organization or the instance; list events (without facets) for one document, an archived month, tailing or grouping' })
  const dims = (Array.isArray(a.facets) ? a.facets : [a.facets]).map(String)
  if (!dims.length) throw new SepareError(400, 'bad_request', 'facets needs at least one dimension', { hint: `One or more of ${FACET_DIMS.join(', ')}` })
  const query = filterQuery(a, log.dims, savedQuery(env, log, a.savedFilter))
  const facets: Record<string, unknown> = {}
  let last: Record<string, unknown> = {}
  for (const dim of [...new Set(dims)]) {
    last = await callApi<Record<string, unknown>>(env.app, log.as, { method: 'GET', path: `${log.base}/facets`, query: { ...query, dim, limit: a.facetLimit ?? 20 } })
    facets[dim] = (last.facets as Record<string, unknown> | undefined)?.[dim] ?? []
  }
  return { facets, total: last.total, filters: last.filters, period: last.period }
}

const scope = scopeProp(['project', 'organization', 'instance'], 'Which log: the project\'s, an organization\'s (its projects and its own events; administrators) or the whole server\'s (instance admins)')
const readPolicy = (a: Obj) => ({ group: a.scope === 'instance' ? 'instance' : a.scope === 'organization' ? 'organizations' : 'admin.audit', readOnly: true })

registerScopedTools((env): ScopedTool[] => [
  {
    name: 'list_activity', toolset: 'admin', untrustedOutput: true, title: 'Activity log', group: 'admin.audit', perm: 'content:read', annotations: { title: 'Activity log', ...ANN.read }, policyFor: readPolicy,
    description: 'Who did what, where and how: the activity log, newest first; scope "organization" or "instance" reads that log (filters then also take project and organization; project "(none)" = events outside projects). Each event has the actor (kind, id, label), action (document.published, document.edited, asset.uploaded, schema.saved, token.created, mcp.tool, request.denied, …), ' +
      'category, via (the surface: studio, mcp, api, cli, automation, plugin, webhook, chat, system), client, outcome (success, denied, failed), the target with its label at the time, for content the document type, revision and changed field paths (never values), ' +
      'a one-sentence summary and redacted details. Draft edits by one actor on one document are coalesced into one "document.edited" event (count = saves, firstTs = first save) while they keep coming; ' +
      'publishing and every other action is its own event; a transaction or an MCP call over several documents is one event with details.documents. MCP write calls are events with details.tool and details.credential; reads are not events (they are in analytics). ' +
      'Needs activity:read (project admins have it) — except with `document`, which returns one document\'s activity to anyone who can read that document. Paged: page and pageSize (default 20; total and pages in the answer), sort time (default), action, actor, category or count; ' +
      'tail new events with after = the `cursor` of a previous answer. With facets (e.g. ["actor"]) it counts the matching events per value instead of listing them: facets.actor is who acted and the people agents acted for (kind user; onBehalf = the events agents made for them), each usable as filters.actor. exportUrl streams every matching event (GET with this credential; format=ndjson, or csv or json; recorded as activity.exported). With archives: true it lists the archived months instead (events older than the retention, default 90 days, move to monthly archive files).',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      scope, organizationId: organizationIdProp, ...FILTERS, document: str('Only the activity of this document id (scope project; needs read access to the document, not activity:read)'), dataset: str('With document: its dataset (default: the project default dataset)'),
      archives: { type: 'boolean', description: 'List the archived months (month, events, bytes, checksum) instead of events' },
      after: str('Return only events newer than this cursor (from a previous answer), oldest first'),
      facets: strs('Count the matching events per value of these dimensions instead of listing them (top values, most first), e.g. ["actor"] for who acted, people agents acted for included', { enum: FACET_DIMS }),
      facetLimit: int('With facets: values per dimension (default 20, max 100)', { minimum: 1, maximum: 100 }),
      group: str('request: one row per request (an agent\'s call and the publish it made), the others in `folded`', { enum: ['request'] }),
      page: int('Page, from 1', { minimum: 1 }), pageSize: int('Events per page (default 20, max 500)', { minimum: 1, maximum: 500 }),
      sort: str('time (default), action, actor, category or count', { enum: ['time', 'action', 'actor', 'category', 'count'] }), order: str('desc (default) or asc', { enum: ['desc', 'asc'] }),
    } },
    run: async (a) => {
      const log = logOf(env, a)
      if (a.archives) return callApi(env.app, log.as, { method: 'GET', path: `${log.base}/archives` })
      if (a.facets !== undefined) return facetsOf(env, log, a)
      const query = { ...filterQuery(a, log.dims, savedQuery(env, log, a.savedFilter)), after: a.after, group: a.group, page: a.page, pageSize: a.pageSize ?? 20, sort: a.sort, order: a.order }
      const path = a.document ? `${log.base}/documents/${enc(String(a.document))}` : log.base
      const r = await callApi<Record<string, unknown>>(env.app, log.as, { method: 'GET', path, query: { ...query, ...(a.document ? { dataset: a.dataset } : {}) } })
      if (a.document) return r
      // DUP-7 (0.121): every matching event, beyond one page: the export route with the same filters (export_activity is gone).
      const q = filterQuery(a, log.dims, savedQuery(env, log, a.savedFilter))
      const params = new URLSearchParams(Object.entries({ ...q, format: 'ndjson' }).filter(([, v]) => v !== undefined && v !== '') as [string, string][])
      return { ...r, exportUrl: `${new URL(env.app.config.publicUrl).origin}${log.base}/export?${params}` }
    },
  },
  {
    name: 'get_activity_event', toolset: 'admin', untrustedOutput: true, title: 'Activity event', group: 'admin.audit', perm: 'activity:read', annotations: { title: 'Activity event', ...ANN.read }, policyFor: readPolicy,
    description: 'One activity event in full by its id (from list_activity, the same scope): who, when, from where (client, request id, IP per the privacy setting), what changed (field paths), the document list of bulk events, ' +
      'and links: the document, the revision (GET …/data/history/<dataset>/documents/<id>?revision=<rev> returns that version) and the request in analytics (while the request log keeps it).',
    inputSchema: toolHelpers.obj({ scope, organizationId: organizationIdProp, id: str('The event id (aud_…)') }, ['id']),
    run: (a) => { const log = logOf(env, a); return callApi(env.app, log.as, { method: 'GET', path: `${log.base}/${enc(String(a.id))}` }) },
  },
])
