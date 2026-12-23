// 0.17 (WS-B): the call_api escape hatch (Sanity's run_sanity_cli pattern). One MCP tool reaches every HTTP route of
// the project, in-process and as the agent's own principal (./dispatch.ts), so permissions, dataset and type scopes,
// validation, side effects and audit entries are exactly those of the HTTP API (TES-309: parity by construction).
// The agent policy judges each call by the policy group of its route (a table keyed by path), so allow/deny lists,
// read-only mode, approvals and limits apply to call_api like to the named tools.
// TES-711: the Studio assistant and custom agents get a limited call_api (ToolContext.apiLimit): it reads every route
// and writes only in the policy groups of the write tools of their toolsets (TES-713), judged from GROUPS like every
// other call (limitError); the
// runtime's floor gets the call's own facts (callApiEffects: egress, destroys) and its output taints a run unless the
// route is known to return the team's own data (TRUSTED_OUTPUT).
import type { App } from '../server/context.ts'
import type { ToolContext, Tool, ApiLimit, GlobalTool } from './registry.ts'
import { ANN, toolHelpers, registerGlobalToolProvider } from './registry.ts'
import { noteUntrusted } from '../lib/read-tracker.ts'
import { callApi, routeFor, routeTable, type ApiCall } from './dispatch.ts'
import { SepareError } from '../lib/errors.ts'
import { changesPublished } from './policy.ts'
import { can, type Principal } from '../auth/permissions.ts'
import { PUBLISHING_BULK } from '../content/bulk.ts' // TES-533
import { searchDocs } from '../server/routes/docs.ts' // TOOL-3: the docs section of a route
import { mediaChangeOf, opensGroups } from '../media/opens.ts' // TES-982

const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
type Method = (typeof METHODS)[number]

/** Policy group of a project route, by the path after `/v1/projects/:pid` or `/p/:pid/:ver` (first match wins). */
const GROUPS: [RegExp, string | ((m: Method) => string)][] = [
  [/^\/transfer$/, 'organizations'], // 0.18 (WS-O1)
  [/^\/tokens\b/, 'admin.tokens'],
  [/^\/(members|invitations|roles)\b/, 'admin.members'],
  [/^\/(cors|hooks|notification-(channels|rules|deliveries|pauses)|chat-connections)\b/, 'admin.integrations'], // TES-833: chat app connections
  [/^\/activity\b/, 'admin.audit'], // 0.34: the activity log
  [/^\/datasets\/[^/]+\/promote\b|^\/copy-to-server\b/, 'ops.copy'],
  // TES-522: the database header of a type is content (content:write on the type, as its views); the rows
  // and the CSV of a view are reads (query_view, export_csv).
  [/^\/datasets\/[^/]+\/types\/[^/]+\/header$/, (m) => (m === 'GET' ? 'content.read' : 'content.write')],
  [/^\/datasets\/[^/]+\/views\/[^/]+\/(rows|export)$/, 'content.read'],
  // TES-482 (N1): templates are content (list_templates reads, create_template and create_document { template } write drafts).
  [/^\/datasets\/[^/]+\/(templates\b|types\/[^/]+\/default-template$)/, (m) => (m === 'GET' ? 'content.read' : 'content.write')],
  [/^\/datasets\b/, (m) => (m === 'GET' ? 'content.read' : 'admin.datasets')], // the list and a dataset's detail are reads
  [/^\/firewall\b/, 'admin.firewall'],
  [/^\/ai\/agents\b/, (m) => (m === 'GET' ? 'content.read' : 'admin.agents')], // TES-551: the project's AI agents (TES-856: their changes are Studio only)
  [/^\/ai\/actions\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')], // TES-551: saved AI actions (like their MCP tools)
  [/^\/ai\b/, 'ai'], // 0.37 (TES-372): AI settings, usage and the AI log
  [/^\/agent\/action\b/, 'content.write'], // AI actions write drafts
  [/^\/(snapshots|backup|history\/prune)\b/, 'ops.backups'],
  [/^\/import\//, 'content.write'], // TES-622: the archive import (and a Notion export) into a dataset; see parseCall
  [/^\/analytics\b/, 'analytics'],
  // 0.121: the routes of an automation tool are in that tool's group, so a policy holds both ways alike: enabling,
  // deleting, hook keys, secrets and alert acknowledgements are "manage"; runs, retries and cancels are "run".
  [/^\/automations\/[^/]+\/(hook-key|hook-secret)$|^\/automation-(alerts|secrets)\/./, (m) => (m === 'GET' ? 'automations.read' : 'automations.manage')],
  [/^\/automations\/(?!validate$|dry-run$|schema\.json$|step-types$|trigger-types$)[^/]+$/, (m) => (m === 'GET' ? 'automations.read' : m === 'PUT' ? 'automations.write' : 'automations.manage')], // PATCH: the on/off switch
  [/^\/automations\/validate$/, 'automations.read'],
  [/^\/automations\/[^/]+\/run$|^\/automation-runs\/[^/]+\/(retry|cancel)$/, 'automations.run'],
  [/^\/automations?\b/, (m) => (m === 'GET' ? 'automations.read' : 'automations.write')],
  [/^\/email\b/, (m) => (m === 'GET' ? 'email.read' : 'email.manage')],
  [/^\/schema\/owner\b/, (m) => (m === 'GET' ? 'content.read' : 'admin.schema')],
  [/^\/type-locks\b/, (m) => (m === 'GET' ? 'content.read' : 'admin.schema')], // TES-684: set_type_locked
  // 0.121: submissions (triage, notes, erasure) and test submissions are the forms group, as their tools; the form
  // definitions (/v1/projects/:pid/forms…) are schema.
  [/^\/forms\/[^/]+\/[^/]+\/(submissions|test)\b/, (m) => (m === 'GET' ? 'content.read' : 'forms')],
  [/^\/(schema|migrate|forms)\b/, (m) => (m === 'GET' ? 'content.read' : 'schema')],
  [/^\/structure\b/, 'structure'],
  [/^\/(taxonomies|terms)\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')],
  [/^\/tree\/[^/]+\/[^/]+\/delete\b/, 'content.publish'], // deleting a page deletes its published version
  [/^\/tree\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')], // moves: see parseCall
  [/^\/plugins\b/, 'plugins.config'],
  [/^\/(tasks|approvals|reviews|agent\/reviews)\b/, (m) => (m === 'GET' ? 'content.read' : 'reviews')],
  [/^\/files\b/, 'media.files'], // TES-587: Other files (files:manage), reads and writes
  [/^\/assets\b|^\/media\b/, (m) => (m === 'GET' ? 'content.read' : 'media')],
  [/^\/(schedules|releases)\b/, (m) => (m === 'GET' ? 'content.read' : 'content.publish')],
  [/^\/(redirects|i18n\/dictionary)\b/, (m) => (m === 'GET' ? 'content.read' : 'content.publish')],
  [/^\/data\/(query|doc|info|issues|history|validate|translations|live)\b/, 'content.read'],
  [/^\/data\/(mutate|actions)\b/, 'content.write'], // publishing transactions: see parseCall
  [/^\/data\/bulk\b/, 'content.write'], // TES-533: publish, unpublish and trash are publishing, dry runs read: see parseCall
  // TES-450 (R3): the routes behind upsert_documents, clean_up_document_data and reschedule_calendar_entry (publishing: see parseCall).
  [/^\/data\/(upsert|csv)\b/, 'content.write'],
  [/^\/data\/integrity\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')],
  [/^\/calendar\/(?!feeds\b)/, (m) => (m === 'GET' ? 'content.read' : 'content.write')],
  [/^\/discussions\/categories\b/, (m) => (m === 'GET' ? 'content.read' : 'admin.discussions')], // TES-585: managing categories is moderation
  // TES-585 (review): a PATCH of a discussion can pin, lock or move it, and a post DELETE can remove another person's
  // post: both are judged as moderation by path and method (update_discussion splits by its arguments instead).
  [/^\/discussions\/posts\/[^/]+$/, (m) => (m === 'DELETE' ? 'admin.discussions' : m === 'GET' ? 'content.read' : 'content.write')],
  [/^\/discussions\/(?!posts\/|categories\b|attachments\b)[^/]+$/, (m) => (m === 'PATCH' ? 'admin.discussions' : m === 'GET' ? 'content.read' : 'content.write')],
  [/^\/discussions\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')], // TES-585: the discussion tools' routes
  [/^\/comments\/[^/]+\/counts$/, 'content.read'], // TES-538: POST takes long id lists, and only reads
  [/^\/comments\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')], // TES-521: the comment tools' routes
  [/^\/profiles\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')], // update_profile
  [/^\/oauth\b/, (m) => (m === 'GET' ? 'content.read' : 'admin.tokens')], // revoking an agent's OAuth grant
  [/^\/access\b/, (m) => (m === 'GET' ? 'content.read' : 'content.publish')], // TES-556: who may open a restricted document
  [/^\/trash\b/, (m) => (m === 'GET' ? 'content.read' : 'content.publish')], // a restore publishes what was published; a purge is final
  [/^\/items\/import\b/, 'content.write'], // as=published: see parseCall
  [/^(\/(sites|i18n|redirect-settings|routes\/rebuild|translation\/settings|onboarding|archive|unarchive))?$/, (m) => (m === 'GET' ? 'content.read' : 'settings')],
  [/^\/translation\b/, (m) => (m === 'GET' ? 'content.read' : 'content.write')],
  // TES-712: refreshing stale embeds writes drafts, and published documents for callers that may publish (see parseCall).
  [/^\/embeds\/refresh$/, 'content.write'],
]
/** Writes that replace or remove data (they had confirm: true as named tools): call_api asks for confirm: true too. */
const DESTRUCTIVE_POSTS = /^\/(transfer|hooks\/[^/]+\/secret|automations\/[^/]+\/hook-(key|secret)|email\/(test|messages\/[^/]+\/resend)|snapshots\/[^/]+\/restore|copy-to-server|tree\/[^/]+\/[^/]+\/delete|datasets\/[^/]+\/(promote|copy)|migrate\/rename-field|history\/prune|media\/rewrite-urls|forms\/[^/]+\/[^/]+\/submissions\/delete|redirects\/[^/]+\/delete|archive)$/
/**
 * TES-712: instance POSTs that send, replace or remove something (they had confirm: true as named tools, or a person
 * would want to be asked): test and resent emails, installing and uninstalling a plugin, database maintenance, signing
 * a person out, restoring a server backup. Every instance DELETE, PUT and PATCH needs confirm too.
 */
const INSTANCE_DESTRUCTIVE_POSTS = /^\/(email\/(test|messages\/[^/]+\/resend)|plugins\/[^/]+\/(install|uninstall)|database\/maintenance|users\/[^/]+\/sessions\/revoke|backups\/(archives\/[^/]+\/restore|restore\/confirm))$/
/** TES-712: instance POSTs that only read or check (a body with the question, nothing saved). */
const INSTANCE_READ_POSTS = /^\/(email\/domain-check|ai\/models|site-address\/check|firewall\/(test|lists\/check)|backups\/settings\/preview|plugins\/[^/]+\/test)$/
/** Does this call need confirm: true? */
export function needsConfirm(p: ParsedCall): boolean {
  if (p.account) return p.method === 'DELETE' // TES-645: one's own email switches
  if (p.instance) return p.method === 'DELETE' || p.method === 'PUT' || p.method === 'PATCH' || (p.method === 'POST' && INSTANCE_DESTRUCTIVE_POSTS.test(p.rest)) // 0.19, TES-712
  // 0.22 (TES-333): an organization's email transport (where its projects' mail and invitations go) needs confirm too.
  if (p.organizationId !== undefined && p.method === 'PATCH' && p.rest === '/email') return true
  // TES-712: the organization's own settings (personal agent access, the default role).
  if (p.organizationId !== undefined && p.method === 'PATCH' && p.rest === '') return true
  if (p.method === 'POST' && /^\/import\/[^/]+$/.test(p.rest) && p.query) { // TES-622: as import_archive: an overwrite, the schema, the settings
    const q = p.query
    if (q.conflict === 'overwrite' || ['1', 'true', 1, true].includes(q.schema as never) || ['1', 'true', 1, true].includes(q.settings as never)) return true
  }
  if (p.method === 'PUT' && p.rest === '/schema') return true // 0.121: the whole schema (the replace_schema tool had confirm)
  return p.method === 'DELETE' || (p.method === 'POST' && !p.organizationId && DESTRUCTIVE_POSTS.test(p.rest))
}
/**
 * 0.19 (WS-Q), TES-712: the instance routes call_api reaches with an instance admin's agent credential (a personal
 * agent token or connection with the instance scope and admin): every route under /v1/instance, run as the principal
 * the instance tools use, so each route's own checks (instance admin, people only, step-up) decide.
 */
const INSTANCE_PATHS = /^\/v1\/instance(\/.*)?$/
/** TES-712: the policy group of an instance route: "instance", its firewall "instance.firewall"; plugin writes also count as "plugins.config". */
function instanceFacts(rest: string, method: Method): { group: string; also?: string[] } {
  if (/^\/firewall\b/.test(rest)) return { group: 'instance.firewall' }
  if (/^\/(plugins|plugin-settings)\b/.test(rest) && method !== 'GET') return { group: 'instance', also: ['plugins.config'] }
  return { group: 'instance' }
}
/** TES-645: the routes of the person the connection acts for: their email notifications (Account › Notifications). */
const ACCOUNT_PATHS = /^\/v1\/auth\/notifications$/
/** Read-only calls besides GET (queries and validation take a POST body). */
const READ_POSTS = /^\/files\/zip$|^\/data\/(query|validate)\b|^\/automations\/validate$|^\/forms\/from-html$|^\/email\/domain-check$|^\/datasets\/[^/]+\/views\/[^/]+\/(rows|export)$|^\/data\/integrity\/[^/]+\/check$|^\/schema\/typescript\/queries\b|^\/schema\/types\/[^/]+\/computed-preview$|^\/firewall\/test\b/

/**
 * 0.18 (WS-O1): `organizationId` is set for organization routes (/v1/organizations/<id>/…), which call_api reaches for
 * the organization of the current project; `projectId` is then empty.
 */
interface ParsedCall {
  method: Method; path: string; projectId: string; rest: string; group: string; readOnly: boolean; organizationId?: string; /** 0.19: an instance route (INSTANCE_PATHS) */ instance?: boolean; /** TES-528: further groups the call counts as */ also?: string[]
  /** TES-645: a route of the person the connection acts for (ACCOUNT_PATHS) */ account?: boolean
  /** TES-622: the query of the call (the import's options decide its confirmation) */ query?: Record<string, unknown>
}

/** TES-528: routes whose writes change live content like the named tools that count as publishing. */
const ASSET_METADATA = /^\/assets\/[^/]+\/[^/]+$/ // PATCH: update_assets with one id
const ASSET_REPOINT = /^\/assets\/[^/]+\/[^/]+\/(replace|restore|edit|optimize)$/ // POST: replace_asset (a new file, a version, an edit); optimize (the Studio)
const MOVES_PUBLISHED = /^\/(taxonomies\/[^/]+\/[^/]+\/(import|move)|tree\/[^/]+\/[^/]+\/(move|sync-structure))$/ // upsert_terms, move_page, sync_page_structure

/** Validate a call_api request: an absolute path inside one project; returns the policy facts. */
export function parseCall(a: { method?: unknown; path?: unknown; body?: unknown; query?: unknown }, o: { canPublish?: (dataset: string) => boolean } = {}): ParsedCall {
  const method = String(a.method ?? 'GET').toUpperCase() as Method
  if (!METHODS.includes(method)) throw new SepareError(400, 'bad_request', `method must be one of ${METHODS.join(', ')}`)
  const raw = String(a.path ?? '')
  if (!raw.startsWith('/') || /[?#\\]|%2[ef]|%5c|\/\.\.?(\/|$)|\/\//i.test(raw)) {
    throw new SepareError(400, 'invalid_path', `Invalid path "${raw.slice(0, 200)}"`, { hint: 'An absolute route path without query string, e.g. /v1/projects/<project>/members or /p/<project>/v1/data/query/production; pass query parameters in "query"' })
  }
  // TES-645: the person's own email notifications (they have no tools of their own).
  if (ACCOUNT_PATHS.test(raw)) return { method, path: raw, projectId: '', rest: '/auth/notifications', group: 'settings', readOnly: method === 'GET', account: true }
  const im = INSTANCE_PATHS.exec(raw)
  if (im) {
    const rest = im[1] ?? ''
    const f = instanceFacts(rest, method)
    const readOnly = method === 'GET' || (method === 'POST' && INSTANCE_READ_POSTS.test(rest))
    return { method, path: raw, projectId: '', instance: true, rest, group: f.group, readOnly, ...(f.also && !readOnly ? { also: f.also } : {}) }
  }
  // TOOL-2 (0.121): the routes of the project that live outside its namespace: saved views (scope project:<id>), the
  // project's dashboards and its plugins' routes (/plugins/<name>/<project>/…). The run checks the project as for others.
  const vm = /^\/v1\/views\/([^/]+)(\/[^/]+)?$/.exec(raw)
  if (vm) {
    const sc = String((a.query as Record<string, unknown> | undefined)?.scope ?? (a.body as Record<string, unknown> | undefined)?.scope ?? '')
    const pm = /^project:(.+)$/.exec(sc)
    if (!pm) throw new SepareError(403, 'path_not_allowed', 'call_api reaches the saved views of this project: pass scope "project:<project>" in query', { hint: 'Organization and instance views are the Studio\'s; e.g. call_api { path: "/v1/views/activity", query: { scope: "project:<project>" } }' })
    const kind = vm[1]
    const group = kind === 'activity' ? 'admin.audit' : kind === 'analytics' ? 'analytics' : method === 'GET' ? 'content.read' : 'content.write'
    return { method, path: raw, projectId: pm[1], rest: `/views/${kind}${vm[2] ?? ''}`, group, readOnly: method === 'GET' }
  }
  const dm = /^\/v1\/dashboards\/project\/([^/]+)(\/.*)?$/.exec(raw)
  // TES-725: reading a dashboard is "dashboards"; arranging the project's (PUT/DELETE …/definition) is a settings write.
  if (dm) return { method, path: raw, projectId: decodeURIComponent(dm[1]), rest: `/dashboards${dm[2] ?? ''}`, group: method === 'GET' ? 'dashboards' : 'settings', readOnly: method === 'GET' }
  const pl = /^\/plugins\/([^/]+)\/([^/]+)(\/.*)?$/.exec(raw)
  if (pl) return { method, path: raw, projectId: decodeURIComponent(pl[2]), rest: `/plugin/${pl[1]}${pl[3] ?? ''}`, group: 'plugins.tools', readOnly: method === 'GET', ...(method === 'GET' ? {} : { also: ['content.write'] }) }
  const om = /^\/v1\/organizations\/([^/]+)(\/.*)?$/.exec(raw)
  if (om) {
    // 0.18 (WS-O1): organization routes: reads are "organizations" reads; members, tokens, modules and settings are writes.
    // TES-715 (HTTP-3): the sender domain check reads DNS, like the project's and the server's.
    return { method, path: raw, projectId: '', organizationId: decodeURIComponent(om[1]), rest: om[2] ?? '', group: 'organizations', readOnly: method === 'GET' || (method === 'POST' && om[2] === '/email/domain-check') }
  }
  const m = /^\/v1\/projects\/([^/]+)(\/.*)?$/.exec(raw) ?? /^\/p\/([^/]+)\/v[^/]+(\/.*)?$/.exec(raw)
  if (!m) throw new SepareError(403, 'path_not_allowed', 'call_api reaches the routes of one project: /v1/projects/<project>/… (management), /p/<project>/<version>/… (content), its saved views, dashboards and plugin routes, of its organization: /v1/organizations/<organization>/…, and with an instance admin\'s credential /v1/instance/…', { hint: 'describe_api lists the routes this credential reaches; other projects are reached with the "project" argument' })
  const rest = m[2] ?? ''
  const entry = GROUPS.find(([re]) => re.test(rest))
  let group = entry ? (typeof entry[1] === 'function' ? entry[1](method) : entry[1]) : (method === 'GET' ? 'content.read' : 'settings')
  // Publishing through the low-level routes is judged by its payload, like the mutate and run_document_actions tools.
  const tx = /^\/data\/(mutate|actions)\b/.exec(rest)
  if (tx && a.body !== undefined) { // without a body (the route catalog) the route is listed as a draft write
    const b = a.body && typeof a.body === 'object' && !Array.isArray(a.body) ? a.body as Record<string, unknown> : {}
    if (changesPublished(tx[1] === 'mutate' ? { mutations: b.mutations } : { actions: b.actions })) group = 'content.publish'
  }
  if (/^\/items\/import\b/.test(rest) && (a.query as { as?: unknown } | undefined)?.as === 'published') group = 'content.publish'
  // TES-622: like import_archive: the schema, the settings, or publishing (as published or archive; a Notion publish).
  let importAlso: string[] | undefined
  if (method === 'POST' && /^\/import\/[^/]+(\/notion)?$/.test(rest)) {
    const q = (a.query ?? {}) as Record<string, unknown>
    const on = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true'
    const groups = [on(q.schema) ? 'schema' : '', on(q.settings) ? 'settings' : '', q.as === 'published' || q.as === 'archive' || on(q.publish) ? 'content.publish' : 'content.write'].filter(Boolean)
    group = groups[0]
    if (groups.length > 1) importAlso = groups.slice(1)
  }
  // TES-533: bulk publish, unpublish and trash change the live website, like the publish and delete_document tools.
  const bulk = method === 'POST' && /^\/data\/bulk\//.test(rest)
  const bulkBody = bulk && a.body && typeof a.body === 'object' && !Array.isArray(a.body) ? a.body as Record<string, unknown> : {}
  if (bulk && a.body !== undefined && (typeof bulkBody.action !== 'string' || PUBLISHING_BULK.has(bulkBody.action))) group = 'content.publish'
  // TES-450 (R3): like upsert_documents (publish: true), clean_up_document_data (published versions, for callers that may
  // publish) and reschedule_calendar_entry (schedules and releases), whose policies judge the same payloads.
  const payload = a.body && typeof a.body === 'object' && !Array.isArray(a.body) ? a.body as Record<string, unknown> : {}
  if (method === 'POST' && /^\/data\/(upsert|csv)\//.test(rest) && payload.publish === true) group = 'content.publish'
  if (method === 'POST' && /^\/data\/integrity\/[^/]+\/clean$/.test(rest) && payload.versions !== 'drafts' && o.canPublish?.(safeDecode(rest.split('/')[3] ?? ''))) group = 'content.publish'
  // 0.121 (HTTP-2), TES-936: like review_translation, the decision that makes translations live.
  if (method === 'POST' && rest === '/translation/review' && payload.decision === 'publish' && payload.dryRun !== true) group = 'content.publish'
  // TES-931: the decision that makes a reviewed draft live (a dry run says what it would do).
  if (method === 'POST' && rest === '/tasks/decide' && payload.decision === 'publish' && payload.dryRun !== true) group = 'content.publish'
  if (method === 'POST' && /^\/calendar\/[^/]+\/reschedule$/.test(rest) && (typeof payload.entry !== 'string' || /^(schedule|release):/.test(payload.entry))) group = 'content.publish'
  // TES-453, TES-712: an embed refresh patches published documents in place for callers that may publish.
  if (method === 'POST' && rest === '/embeds/refresh' && o.canPublish?.(typeof payload.dataset === 'string' && payload.dataset ? payload.dataset : '')) group = 'content.publish'
  // Deleting the project is an organization change ("Ask before admin changes"), not a setting.
  if (method === 'DELETE' && rest === '' && /^\/v1\/projects\//.test(raw)) group = 'organizations'
  // TES-528: like update_assets, a metadata edit is live at once; like move_page, upsert_terms and
  // sync_page_structure, moves and term imports change published documents when the caller may publish.
  let also: string[] | undefined = importAlso
  if (method === 'PATCH' && ASSET_METADATA.test(rest)) also = ['content.publish']
  // Like replace_asset: scope "all" (the default) rewrites published documents.
  if (method === 'POST' && ASSET_REPOINT.test(rest)) {
    const sc = /\/replace$/.test(rest) ? (a.query as { scope?: unknown } | undefined)?.scope : payload.scope
    const q = (a.query ?? {}) as { dryRun?: unknown }
    const dry = payload.dryRun === true || q.dryRun === true || q.dryRun === '1' || q.dryRun === 'true' // a dry run changes nothing
    if (!dry && (/\/optimize$/.test(rest) || sc !== 'drafts')) also = ['content.publish']
  }
  if (method === 'POST' && MOVES_PUBLISHED.test(rest)) {
    const ds = safeDecode(rest.split('/')[2] ?? '')
    const b = a.body && typeof a.body === 'object' && !Array.isArray(a.body) ? a.body as Record<string, unknown> : {}
    if ((!/\/import$/.test(rest) || b.publish !== false) && o.canPublish?.(ds)) group = 'content.publish'
  }
  const readOnly = method === 'GET' || (method === 'POST' && READ_POSTS.test(rest)) || (bulk && bulkBody.dryRun === true) // a bulk dry run writes nothing
  return { method, path: raw, projectId: decodeURIComponent(m[1]), rest, group, readOnly, ...(also ? { also } : {}), ...(a.query && typeof a.query === 'object' ? { query: a.query as Record<string, unknown> } : {}) }
}

/** TES-711: the policy groups one call writes in (none for a read): its group and the groups it also counts as. */
const writeGroups = (p: { group: string; readOnly: boolean; also?: string[] }): string[] => (p.readOnly ? [] : [p.group, ...(p.also ?? [])])
/** Is a group in the limit's groups (an entry names it or a parent of it: "automations" covers "automations.manage")? */
const inGroups = (groups: ReadonlySet<string>, g: string) => groups.has(g) || [...groups].some((e) => g.startsWith(`${e}.`))

/**
 * TES-711: the error for a call outside an agent's limit, or null when the limit allows it (every read; a write whose
 * groups are all in the limit). The one check of the limited call_api and of describe_api's list for agents.
 */
export function limitError(limit: ApiLimit | undefined, p: { method: string; path: string; group: string; readOnly: boolean; also?: string[] }): SepareError | null {
  if (!limit) return null
  const groups = limit.groups()
  const outside = writeGroups(p).find((g) => !inGroups(groups, g))
  if (!outside) return null
  const route = `${p.method} ${p.path}`
  const toolset = limit.toolsetFor?.(outside) // TES-713: the toolset whose tools write in that group
  const hint = limit.surface === 'assistant'
    ? (toolset ? `Load the toolset first, then call it again: load_tools { names: ["${toolset}"] } (it loads when the person may use its tools; otherwise tell them to make the change in the Studio). Reads need no toolset.`
      : 'No toolset this person may load writes there: tell them to make the change in the Studio. Reads need no toolset.')
    : `A project admin adds ${toolset ? `the toolset "${toolset}"` : 'a toolset with tools of that group'} to this agent in the Studio: Settings › AI › Agents. Reads need no toolset.`
  return new SepareError(403, 'route_not_in_toolsets', `${route} writes in the policy group "${outside}", and no tool of the toolsets of this ${limit.surface === 'assistant' ? 'conversation' : 'agent'} writes there`, {
    details: { route, group: outside, groups: [...groups].sort(), ...(toolset ? { toolset } : {}) }, hint })
}

/**
 * TES-711, TES-713: the groups an agent's call_api may write in: the policy groups (and the groups they also count as)
 * of the write tools its toolsets give it. Read tools, proposal tools and the API tools themselves add none. A toolset
 * name is never a policy group.
 */
export function apiGroups(tools: Pick<Tool, 'name' | 'group' | 'also' | 'annotations' | 'proposes'>[]): Set<string> {
  const out = new Set<string>()
  for (const t of tools) {
    if (t.annotations?.readOnlyHint === true || t.proposes || t.name === 'call_api' || t.name === 'describe_api' || t.group === 'context') continue
    out.add(t.group)
    for (const g of t.also ?? []) out.add(g)
  }
  return out
}

/**
 * TES-711: writes known to stay inside Separe: content, schema, structure, media edits, the glossary, schedules and
 * releases, comments without a fetched attachment, notes, deleting automations and acknowledging their alerts, … Every
 * other write through an agent's call_api counts as egress (fail-closed: webhooks, CORS, email, automations that run
 * or are saved or switched on, invitations, translation jobs, uploads and imports by URL, plugin routes, backups,
 * copies, project settings): in a tainted run it waits for a person (the trifecta rule, src/ai/runtime/taint.ts).
 */
const INTERNAL_WRITES = new RegExp('^/(' + [
  'schema\\b', 'migrate/rename-field$', 'forms(/[^/]+)?$', 'forms/[^/]+/[^/]+/submissions\\b', 'structure\\b', 'type-locks\\b',
  'datasets/[^/]+/(types/[^/]+/(header|default-template)|templates\\b)', 'data/(mutate|actions|bulk|upsert|csv|integrity|presence)\\b',
  'taxonomies\\b', 'terms\\b', 'tree\\b', 'translation/(glossary|review|settings)\\b', 'translation/jobs/[^/]+/cancel$',
  'assets/(?!images/|files/|import/)[^/]+/[^/]+(/(edit|optimize|restore))?$', 'assets/(?!images/|files/|import/)[^/]+/folders/[^/]+$', 'media/rewrite-urls$',
  'redirects\\b', 'redirect-settings$', 'i18n\\b', 'sites$', 'schedules\\b', 'releases\\b', 'trash\\b', 'calendar/[^/]+/(plan|reschedule)$',
  'tasks/decide$', 'comments\\b(?!/[^/]+/attachments)', 'discussions\\b(?!/attachments)', 'notes\\b', 'profiles\\b', 'views/', 'search/', 'routes/', 'export$', 'archive$', 'unarchive$',
  'ai/actions\\b', 'agent/action\\b', 'automations/(validate|dry-run)$', 'automation-alerts/[^/]+/acknowledge$', 'automation-runs/[^/]+/cancel$',
].join('|') + ')')
/** TES-711: reads that reach outside Separe (a DNS lookup, a signed address of a private file). Plugin routes too. */
const OUTBOUND_READS = /^\/(email\/domain-check|assets\/private-url\/|ai\/models$|site-address\/check$|plugins\/[^/]+\/test$)/ // TES-712: the instance's provider list, address check and plugin checks reach out
/**
 * TES-711: routes whose answers hold only the team's own configuration and content (documents of private types are
 * caught by the read tracker on every route). Any other call_api answer taints an agent's run like an untrustedOutput
 * tool (comments, discussions, notes, profiles, submissions, the activity log, analytics, email, tasks, files, AI runs
 * and logs, automation runs, webhook deliveries, firewall events, fetched URLs, plugin routes): fail-closed.
 */
const TRUSTED_OUTPUT = new RegExp('^(?:$|/(?:' + [
  'schema\\b', 'migrate\\b', 'structure\\b', 'type-locks\\b', 'datasets\\b', 'data/(?!presence)', 'taxonomies\\b', 'terms\\b', 'tree\\b', 'translation\\b',
  'assets/(?!private-url/)', 'media\\b', 'redirects\\b', 'redirect-settings$', 'i18n\\b(?!/dictionary/missing)', 'sites$', 'routes\\b', 'schedules\\b', 'releases\\b',
  'trash\\b', 'calendar/', 'search\\b', 'feeds\\b', 'cache\\b', 'automations\\b(?!/[^/]+/runs)', 'automation-alerts/[^/]+/acknowledge$', 'automation-runs/[^/]+/cancel$',
  'cors\\b', 'hooks$', 'tokens\\b', 'members\\b', 'roles\\b', 'invitations\\b', 'oauth\\b', 'settings-file$', 'client-details$', 'retention$', 'preview-links\\b',
  'backup\\b', 'snapshots(?!/[^/]+/download)\\b', 'onboarding$', 'llms\\.txt$', 'agent/(status|tools)$', 'embed/settings$', 'plugins(/[^/]+(/settings\\b.*)?)?$', 'plugin-settings$',
  'email$', 'firewall$', 'export$', 'archive$', 'unarchive$', 'views/(?!activity|analytics)', 'ai$', 'ai/(actions|agents|usage)\\b', 'agent/action\\b', 'forms(/[^/]+)?$',
].join('|') + '))')

const bodyOf = (a: { body?: unknown }) => (a.body && typeof a.body === 'object' && !Array.isArray(a.body) ? a.body as Record<string, unknown> : {})
/** A comment or discussion write with an attachment by URL fetches that URL (as add_comment: src/ai/runtime/classify.ts). */
const fetchesAttachment = (rest: string, a: { body?: unknown }) => /^\/(comments|discussions)\b/.test(rest) && Array.isArray(bodyOf(a).attachments) &&
  (bodyOf(a).attachments as unknown[]).some((x) => !!x && typeof x === 'object' && 'url' in (x as object))

/**
 * TES-711: what one call_api call of an AI agent does beyond its policy group, for the agent runtime's floor
 * (src/ai/runtime/classify.ts callEffects): `egress` when it can send data out of Separe or fetch an address,
 * `destroys` when it replaces or removes data (the calls that need confirm: true). An invalid call has neither: it
 * fails in the tool.
 */
export function callApiEffects(a: { method?: unknown; path?: unknown; body?: unknown; query?: unknown }): { egress: boolean; destroys: boolean } {
  let p: ParsedCall
  try { p = parseCall(a) } catch { return { egress: false, destroys: false } }
  const plugin = /^\/plugin\//.test(p.rest)
  const outside = p.account || p.instance || p.organizationId !== undefined
  // A DELETE of a project's own record removes data; it sends nothing out (it destroys: the floor holds it anyway).
  const egress = plugin || (p.readOnly ? OUTBOUND_READS.test(p.rest) : outside || (p.method !== 'DELETE' && !INTERNAL_WRITES.test(p.rest)) || fetchesAttachment(p.rest, a))
  return { egress, destroys: needsConfirm(p) }
}
/** TES-711: does this call's answer hold only the team's own data (it does not taint an agent's run)? */
function trustedOutput(p: { rest: string; account?: boolean; instance?: boolean; organizationId?: string }): boolean {
  return !p.account && !p.instance && p.organizationId === undefined && TRUSTED_OUTPUT.test(p.rest)
}

/** Fields agents never get back from call_api (the named tools hid them before 0.17). */
function redact(rest: string, out: any): unknown {
  if (!out || typeof out !== 'object') return out
  // Invite links are bearer secrets: agents get "emailSent", a person can copy the link in the Studio. TES-712: the
  // instance's invitations and users too (an invited account), and the organization's members.
  if (/^\/(invitations|members|users)\b/.test(rest)) {
    const strip = (x: any): any => {
      if (Array.isArray(x)) return x.map(strip)
      if (!x || typeof x !== 'object') return x
      const { inviteUrl, ...r } = x
      const inner = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, strip(v)]))
      return inviteUrl ? { ...inner, note: 'Invite links are not shown to agents; a project admin can copy the link in the Studio (Settings › Members).' } : inner
    }
    return strip(out)
  }
  // Webhook secrets and header values are write-only.
  // A webhook object never carries its secret; the create and rotate answers carry it once next to it ({ hook, secret }),
  // for the agent to hand to the receiver.
  if (/^\/hooks\b/.test(rest)) {
    const hook = (h: any) => h && typeof h === 'object' && 'url' in h ? { ...h, ...('secret' in h ? { secret: h.secret ? '[set]' : null } : {}), ...(h.headers && !Array.isArray(h.headers) ? { headers: Object.fromEntries(Object.keys(h.headers).map((k) => [k, '[redacted]'])) } : {}) } : h // TES-450: the API lists header names only
    return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Array.isArray(v) ? v.map(hook) : hook(v)]))
  }
  return out
}

/**
 * TOOL-3 (0.121): the request shape of routes agents reach only with call_api (the tools 0.121 removed, and a website's
 * setup), for describe_api { route }. Keys are `METHOD path` as registered; the docs page covers every other route.
 */
export const ROUTE_SHAPES: Record<string, { about?: string; body?: string; query?: string; example?: unknown }> = {
  // TES-712: the routes of the tools that only forwarded to them (what each tool's description said).
  'POST /v1/instance/database/maintenance': { about: 'One light maintenance action (SQLite: optimize, analyze, quick-check, integrity-check, incremental-vacuum; Postgres: analyze, vacuum, integrity-check). Heavy actions are for people (403 step_up_people_only). get_instance_status { part: "maintenance" } lists the actions and a running one. One action at a time (409 maintenance_busy).', body: '{ action, database?: "main" | "analytics", wait?: seconds 0-60 (default 30; a longer run answers status running), confirm: true (a real run), dryRun? (the estimate, what it locks, problems) }', example: { action: 'optimize', confirm: true } },
  'POST /v1/instance/file-moves/retry': { about: 'Try the waiting file moves again now (get_instance_status { part: "file_moves" } lists them); without ids every waiting move. Answers { retried, done, remaining } within about 20 seconds; safe to repeat. It does not fix the cause (storage credentials, permissions).', body: '{ ids?: [move ids], dryRun?: true (wouldRetry, nothing tried) }' },
  'POST /v1/instance/plugins/:name/install': { about: 'Install a bundled plugin (list_plugin_catalog: origin "bundled", install.installable) at once, without a restart. A dry run previews its permissions, network hosts and LLM use: tell the person before installing. Projects then turn it on (update_settings section "plugins").', body: '{ dryRun?: boolean }' },
  'POST /v1/instance/plugins/:name/uninstall': { about: 'Uninstall a plugin installed in Server admin (its routes, tools, hooks, types and skills go in every project; its settings are kept). Built-in and separe.config plugins answer 409 (turn them off instead). 409 plugin_types_in_use while schemas use its types.', body: '{ force?: boolean (uninstall even when schemas use its types), dryRun?: boolean }' },
  'POST /v1/instance/plugins/:name/test': { about: 'Run the read-only check a plugin offers (manifest "test") in a project where it is on. 409 plugin_not_enabled when no project has it on; 404 plugin_test_unavailable when it offers none.', body: '{ project?: "<project id>" (default: the first project where it is on) }' },
  'GET /v1/instance/users': { about: 'Users of the instance: email, name, status, 2FA, project count and organizations.', query: 'q (email or name), status (invited | active | disabled), admins=1, projectId and organizationId (comma-separated ids: members of any), page, pageSize, sort (name | email | status | projects | organizations | lastLogin | created), order; twoFactor (on | off; a person a two-factor policy requires to set it up has twoFactorRequired { state, deadline })' },
  'GET /v1/instance/users/:id': { about: 'One user: status, instance admin, two-factor, password set, active sessions, project and organization memberships with roles, and agentAccess (personal agent tokens and connected apps). Sign-ins and sessions are Studio only.' },
  'PATCH /v1/instance/users/:id': { about: 'Rename a user or disable/enable the account (disabling signs them out and stops their tokens while it lasts). names sets the name in parts; name becomes the chosen display combination (422 invalid_name: details.field, details.allowed; name alone while parts are stored is refused, send names: null with it). Email, password and instance admin changes are for people (403 human_required); re-enabling a disabled instance admin too (403 step_up_people_only). Roles are changed by a person in the Studio.', body: '{ name?, names?: { firstName?, middleName?, lastName?, nickname?: string | null, display?: "firstLast" | "lastFirst" | "firstMiddleLast" | "lastFirstMiddle" | "first" | "last" | "nickname" } | null, status?: "active" | "disabled" }', example: { names: { firstName: 'Ada', lastName: 'Lovelace', display: 'firstLast' } } },
  // TES-715 (FAM-9): the instance level's roles and invitations, as at the project and organization levels.
  'GET /v1/instance/roles': { about: 'The two roles an account has on the instance (instance admin and user) with how many accounts hold each. Project and organization roles: GET /v1/projects/<id>/roles, GET /v1/organizations/<id>/roles.' },
  'GET /v1/instance/invitations': { about: 'Instance invitations (accounts without a project or organization), newest first, without their links.', query: 'status (pending | accepted | revoked | expired)' },
  'DELETE /v1/instance/invitations/:id': { about: 'Revoke a pending instance invitation (its link stops working). 409 invitation_closed when it was accepted, revoked or expired.' },
  'GET /v1/projects/:pid/members': { about: 'The members: id, email, name and names (the parts, when set), role, roleId, roleName, roleSource, twoFactor, joinedAt; with the profiles module on profilePublic (the profile is public on the websites). Same as list_members.', query: 'role (built-in, project or organization role), profile (public | private; profiles module on), page, pageSize, sort (name | email | role | joined | profile), order' },
  'GET /v1/projects/:pid/members/:uid': { about: 'One member: the account (names: the name in parts or null), role, status, two-factor, joined, last sign-in, the role in the project\'s organization, and profilePublic with the profiles module on. :uid may be me.' },
  'GET /v1/projects/:pid/members/export': { about: 'The members as a file (CSV or JSON) with the name parts and the profile fields the caller may see. Personal data: hand it only to the person who asked.', query: 'format (csv | json), ids (comma separated), role, profile (public | private)' },
  'POST /v1/instance/invitations': { about: 'Invite people to the instance without a project (a person adds them to a project in the Studio). emails (up to 100) invites several; dryRun: true first: each address gets a status (invite, member: it has an account, invited, invalid, disabled, rate_limited with retryAfter). Instance admin invitations are for people (step-up). The invite link is never shown to agents.', body: '{ email } or { emails: [addresses], dryRun?: true }' },
  'PATCH /v1/instance/users': { about: 'One change for several accounts: status active or disabled (disabling signs them out), or role instance-admin or user. All or nothing; dryRun: true first: each account gets an action (change, unchanged) with from and to, and the problems that would block it (404 not_found, your own account, the last active instance admin). Instance admin rights are changed by people (403 human_required).', body: '{ userIds: ["usr_…"] (at most 500), status?: "active" | "disabled", role?: "instance-admin" | "user", dryRun?: true }' },
  // TES-835: two-factor authentication required by policy (the policy itself: get_settings / update_settings section twoFactor).
  'GET /v1/auth/two-factor': { about: 'What the two-factor policies ask of the person you act for: { required, enabled, state (not_required | on | grace | overdue), deadline, daysLeft, sources [{ level, id, name, roles, graceDays, deadline }], snoozedUntil, prompt }.' },
  'GET /v1/projects/:pid/two-factor': { about: 'The project\'s two-factor policy, counts { people, twoFactorOn, twoFactorOff, covered, coveredOff, overdue } and the people without 2FA. Change it with update_settings { section: "twoFactor" } (dryRun first); remind people with call_api POST …/two-factor/reminders { userIds?, dryRun: true first }. /v1/organizations/<id>/two-factor and /v1/instance/two-factor are the same at those levels.' },
  'DELETE /v1/instance/users/:id/sessions/:sid': { about: 'Sign a user out of one session (a session id from Server admin › Users); their other sessions stay signed in.' },
  'PUT /v1/instance/site-address': { about: 'Move the server to a new address. ALWAYS dryRun: true first and tell the person what it affects (everyone signs in again, OAuth agents reconnect, the MCP URL changes, CORS, webhooks, stored media URLs) and what the checks say (DNS, a token round-trip on port 80: cause and hint). The real call checks again, gets the certificate (up to 90 s), switches, and the old address redirects for graceDays. Errors: 422 site_address_unreachable, 502 site_address_certificate_failed, 409 site_address_locked.', body: '{ url: domain | origin | IP address, dryRun?, graceDays?: 0-365 (default 30), skipChecks? (a proxy that cannot pass /.well-known/separe-check/), skipCertificate? (TLS ends at your proxy) }', example: { url: 'cms.example.com', dryRun: true } },
  'POST /v1/instance/site-address/check-outside': { about: 'Only when the person asks: the reachability probe on the internet fetches a check token from http://<host>/.well-known/separe-check/ over IPv4 and IPv6 (it learns the host name). Finds cloud firewalls, stray AAAA records, another server. results: one row per family with ok, status, error and hint. Errors: 409 reach_probe_off, 422 reach_probe_local, 429 reach_probe_rate_limited, 502 reach_probe_unavailable.', body: '{ url?: the address to check (default: the current site address) }' },
  'PUT /v1/instance/site-address/reach-probe': { about: 'Choose the probe of Check from outside. Tell the person which probe it is first. 422 invalid_reach_probe.', body: '{ url: "default" | "" or "off" (Check from outside off) | an https probe URL }' },
  'PUT /v1/instance/site-address/serve-probe': { about: 'Whether this server answers POST /v1/reach-probe, the Check from outside of other Separe servers (off by default; a public endpoint, so an agent\'s change waits for a person\'s approval). The site address view says it as serveProbe { enabled }.', body: '{ enabled: true | false }' },
  'PUT /v1/instance/site-address/base-domain': { about: 'Project hosts: every project\'s API also answers at https://<projectId>.<domain>/v1/… It needs a wildcard DNS record *.<domain> to this server. ALWAYS dryRun: true first (check, warnings). null turns project hosts off (websites using them stop working). 422 invalid_base_domain.', body: '{ baseDomain: "api.example.com" | null, dryRun? }', example: { baseDomain: 'api.example.com', dryRun: true } },
  'POST /v1/projects/:pid/transfer': { about: 'Move the project (content, members, project tokens) to another organization. Needs administrator in this organization and administrator or developer in the target (403 transfer_not_allowed). dryRun: true first (who joins the target, which credentials lose access); the target\'s quotas apply.', body: '{ organizationId: "<target organization>", dryRun? }' },
  // TES-925: the trash of projects (read only for agents).
  'GET /v1/organizations/:oid/deleted-projects': { about: 'The organization\'s deleted projects (administrators), which a person can still restore in the Studio: deletedAt, deletedBy, restoreUntil, daysLeft, state (restorable | deleting), files and snapshots they still take. list_projects { deleted: true } is the short form.' },
  'GET /v1/organizations/:oid/project-snapshots': { about: 'The projects of the organization (administrators) with snapshots a new project can be made from: state live, deleted or gone (deleted for good), and the targets that hold them.' },
  'GET /v1/organizations/:oid/project-snapshots/:source': { about: 'The snapshots of one of them, the newest first; unreadable names targets that did not answer.' },
  'POST /v1/organizations/:oid/project-snapshots/:source/:id/new-project': { about: 'A new project in the organization from a snapshot. Agents can only preview it (dryRun: true): brings, off, notBrought, warnings; a person makes it in Organization settings › Backups. Errors: 422 invalid_snapshot, 409 quota_exceeded.', body: '{ dryRun: true, name?, target? }', example: { dryRun: true } },
  'GET /v1/organizations/:oid/backups/kept': { about: 'The snapshots that projects deleted for good left (administrators): per project and target their size, age, goesAt (null: until a person deletes them) and state (ok | gone | failing | missing). get_organization { backups: true } has them without the single snapshots. Only a person deletes them.' },
  'GET /v1/instance/deleted-projects': { about: 'The deleted projects of every organization, and settings.days: how long a deleted project can be restored (0: a delete is for good at once).' },
  'DELETE /v1/projects/:pid': { about: 'Agents cannot delete a project (403); a person does in Settings › General. dryRun=true tells what a delete would do: trashed, days it can be restored, its snapshots.', query: 'dryRun=true' },
  'GET /v1/organizations/:oid/agent-connections': { about: 'Every personal agent connection that reaches the organization\'s projects (administrators): personal tokens, OAuth apps (oauth, project_grant), each with its person, client, projects, permission cap, status, created, last used. personalAgentAccess says whether the organization allows them.' },
  'DELETE /v1/organizations/:oid/agent-connections/:id': { about: 'Revoke one agent connection in the organization (a connection that spans organizations loses only this one; a one-project grant is disconnected).' },
  'PATCH /v1/organizations/:oid': { about: 'The organization\'s name and settings. settings.personalAgentAccess: false stops every personal agent connection there at once (403 personal_agent_access_disabled); turning it back on is for people (403 human_required).', body: '{ name?, settings?: { personalAgentAccess?: boolean, defaultRole?, … } }', example: { settings: { personalAgentAccess: false } } },
  'POST /v1/projects/:pid/analytics/alerts/test': { about: 'Send a test notification to the alert channels (emails and webhooks of settings.analytics.alerts). Answers per address whether the mailer accepted it and per webhook whether it was queued; nothing is recorded as an alert.', body: '{}' },
  'DELETE /v1/projects/:pid/analytics': { about: 'Erase all analytics data of the project now (request log, rollups, statistics, query texts, agent usage, firewall counters, alert history); settings and alert rules stay. Cannot be undone: query dryRun=1 counts the rows first.', query: 'dryRun=1 (count only), or confirm=<project id> (the erase)' },
  'GET /v1/projects/:pid/email/suppressions': { about: 'Addresses the project never sends to (hard bounces, spam complaints, manual entries). Without admin the addresses are masked and q matches the domain only.', query: 'q (part of an address)' },
  'POST /v1/projects/:pid/email/domain-check': { about: 'DNS check of the sender domain: SPF, DKIM and DMARC, each pass, warn or fail with a summary and the record to add.', body: '{ domain?: (default: the From domain), selector?: DKIM selector }' },
  'POST /v1/projects/:pid/email/messages/:id/resend': { about: 'Send a logged email again to its original recipients (a new log entry); only when its body was stored (dev inbox or log.storeBodies).' },
  'POST /v1/projects/:pid/discussions/:id/follow': { about: 'Follow a discussion (a notification and, by the person\'s switches, an email for every reply) or unfollow it. People only (403 comments_people_only for a project token). Answers { following, followers }.', body: '{ following?: boolean (default true) }' },
  'POST /p/:pid/:ver/notes/:dataset/:id/follow': { about: 'Follow a note (changes, comments and reminders reach you) or unfollow it; userIds adds or removes other people who may read it (needs edit access). Answers { note }.', body: '{ following?: boolean (default true), userIds?: [user ids] }' },
  'GET /p/:pid/:ver/notes/:dataset/notebooks': { about: 'The notebooks of the notes: { notebooks: [{ id, title, description, icon, notes, can }] } (list_notes returns them too).' },
  'POST /p/:pid/:ver/notes/:dataset/notebooks': { about: 'Create a notebook (a unique title); put notes in it with write_note or update_note { notebook }. Rename it with PATCH …/notebooks/<id>.', body: '{ title, description?, icon?: one emoji, dryRun? }', example: { title: 'Clients', icon: '💼' } },
  'GET /v1/projects/:pid/plugins/:name/jobs': { about: 'The background jobs a plugin scheduled in the project, newest first: name, key, status, running, recurring, attempts, runs, next and last run, lastError and runAs.', query: 'status (pending | done | failed | cancelled), job (handler name), page, pageSize (default 20, max 100)' },
  'DELETE /v1/projects/:pid/plugins/:name/jobs/:id': { about: 'Cancel one pending background job of a plugin (a recurring job stops for good; a run in progress finishes but its outcome is dropped). 409 conflict when it is not pending.' },
  'POST /v1/projects/:pid/embeds/refresh': { about: 'Re-resolve embed previews fetched more than olderThanDays ago (or never) and save them where they live: drafts, and published documents for callers that may publish (otherwise skipped). At most limit URLs per call; remaining says how many are left.', body: '{ dataset?, ids?: [document ids], olderThanDays?: (default 30; 0 = all), limit?: 1-200 (default 25), dryRun? }' },
  'POST /p/:pid/:ver/assets/:dataset/warm': { about: 'Make the image sizes websites ask for (AVIF and WebP widths, each field\'s crop) before the first visitor does. The server makes them by itself after uploads, publishes, imports, restores and promotions; call it before a launch. Made in the background; a dry run counts them (toMake).', body: '{ documentId? | assetIds?: [image ids, up to 1000] | all?: true (every published document), dryRun? }', example: { all: true, dryRun: true } },
  // TES-725: the project dashboard's definition.
  'PUT /v1/dashboards/:scope/:id/definition': {
    about: 'Replace the project dashboard (project admins): sections of placed widgets. Every viewer still sees only the widgets their permissions allow. GET …/catalog lists the widgets with their settingsSchema; GET …/definition returns the current one (or the default) to start from. ' +
      '400 invalid_dashboard (shape, a width outside 3–12, a widget twice), unknown_dashboard_widget, invalid_widget_settings (details.path). DELETE …/definition returns to the default dashboard.',
    body: '{ sections: [{ key?, title?, widgets: [{ key?, widget: "<id from the catalog>", width: 3–12 grid columns (6 half, 12 the row), title?, settings?: {…} }] }], dryRun? }',
    example: { sections: [{ title: 'Editorial', widgets: [{ widget: 'recently-edited', width: 6 }, { widget: 'query', width: 6, title: 'Drafts', settings: { view: 'all-posts', display: 'number' } }] }] },
  },
  'PATCH /v1/dashboards/:scope/:id/definition': {
    about: 'Change named parts of the project dashboard (project admins) without resending it: widgets by key (width, title, settings; null removes a title or settings, null for the widget removes it), or sections (replaces them all). GET …/definition lists the keys. Checked and recorded as PUT.',
    body: '{ widgets?: { "<key>": { width?: 3–12, title?: string | null, settings?: {…} | null } | null }, sections?: [...], dryRun? }',
    example: { widgets: { posts: { width: 6, title: 'All posts' }, note: null }, dryRun: true },
  },
  'GET /v1/projects/:pid/settings-file': { about: 'The project\'s setup as one reviewable settings file (format "separe-project-settings"): settings, plugin options, custom roles, webhooks, forms, AI settings, retention and shared views; never a secret. Apply it to a project with import_project_settings.' },
  'POST /v1/projects/:pid/cors': { body: '{ origin: "https://example.com" | "*", allowCredentials?: boolean }', example: { origin: 'https://www.example.com', allowCredentials: true } },
  'POST /v1/projects/:pid/hooks': { body: '{ name, url, dataset?, events?: ["published" | "unpublished" | "deleted" | "submitted" | release, asset and AI run events] (default published, unpublished, deleted), filter?: GROQ-lite, projection?: GROQ-lite, headers?: { name: value }, secret? }', example: { name: 'Revalidate', url: 'https://www.example.com/api/revalidate', events: ['published', 'unpublished'], filter: '_type in ["post", "page"]' } },
  'PATCH /v1/projects/:pid/hooks/:id': { body: 'the fields of POST …/hooks to change (name, url, events, filter, projection, headers, enabled); the dataset stays' },
  'PATCH /v1/projects/:pid/schema': { about: 'Create or replace several types in one save (MCP upsert_type { types }); types not listed are kept. Checked together, so references among them resolve in any order; one invalid type saves nothing.', body: '{ types: [type definitions], dryRun?, force?, ifVersion? }', query: 'dryRun, force, ifVersion' },
  'PUT /v1/projects/:pid/schema': { body: '{ types: [type definitions] } (the whole schema; get_schema { format: "guide" } explains a definition)', query: 'dryRun, force' },
  'POST /v1/projects/:pid/schema/propose': { body: '{ prompt: "what the type is for", type?: "<name to refine>" }', example: { prompt: 'An event with a date, a venue and a ticket link' } },
  'POST /v1/projects/:pid/schema/types/:name/computed-preview': { body: '{ definition?: a type definition with the computed field (default: the saved type), id?: a document id, dataset? }' },
  'POST /v1/projects/:pid/schema/typescript/queries': { body: '{ queries: [{ name?: "POSTS_QUERY", query: "<GROQ-lite>" }] } (up to 500)', example: { queries: [{ name: 'POSTS_QUERY', query: '*[_type == "post"]{title}' }] } },
  'POST /v1/projects/:pid/translation/glossary': { body: '{ term, sourceLocale?, translations?: { <locale>: text }, doNotTranslate?: boolean, caseSensitive?: boolean, note?, dryRun? }' },
  'PATCH /v1/projects/:pid/datasets/:dataset/types/:type/header': { body: '{ cover?: "<image asset id>" | null, description?: text | null } (null removes a part; content:write on the type)', query: 'dryRun' },
  'POST /p/:pid/:ver/assets/:dataset/bulk': { body: '{ ids: [asset ids, at most 500], action: "update" (with addTags, removeTags, creditLine, license, source and/or folder) | "delete" (force?), dryRun? }' },
}

/**
 * TES-712 (TES-719): routes that answer with a live stream (server-sent events) or the Studio assistant's chat stream.
 * call_api returns one answer and would wait for a stream that never ends, so it refuses them at once
 * (stream_not_supported, with how to read the same data), and describe_api marks them callable: false. Keys are
 * `METHOD path` as registered; test/mcp-call-api-reach.test.ts checks that every stream handler is listed.
 */
export const STREAM_ROUTES: Record<string, string> = {
  'GET /p/:pid/:ver/data/live/:dataset': 'wait_for_changes waits for the next change and returns it; query (or call_api POST /p/<project>/v1/data/query/<dataset>) reads the documents now',
  'GET /v1/projects/:pid/activity/live': 'list_activity reads the newest events (from: the time of your last read for what is new); call_api GET /v1/projects/<project>/activity is the same list',
  'GET /v1/organizations/:oid/activity/live': 'list_activity { scope: "organization" } reads the newest events; call_api GET /v1/organizations/<organization>/activity is the same list',
  'GET /v1/instance/activity/live': 'list_activity { scope: "instance" } reads the newest events; call_api GET /v1/instance/activity is the same list',
  'GET /v1/projects/:pid/analytics/live': 'get_analytics_overview reads the recent traffic; call_api GET /v1/projects/<project>/analytics/requests lists the newest requests',
  'GET /v1/instance/analytics/live': 'call_api GET /v1/instance/analytics/overview reads the recent traffic, GET /v1/instance/analytics/requests the newest requests',
  'GET /v1/projects/:pid/inbox/events': 'list_inbox { counts: true } reads the Inbox counts now (counts.needs is the number the Studio shows), list_inbox a tab; read them again when you need to know what changed',
  'GET /v1/projects/:pid/ai/runs/:id/events': 'list_ai_runs { id } reads the run with its steps; read it again until its status is final',
  'POST /p/:pid/:ver/ai/assistant/:dataset': 'Ask the assistant with ask_assistant (one JSON answer), or call the tools you need directly',
}

export interface RouteInfo {
  method: string; path: string; group: string; readOnly: boolean; dryRun: boolean; /** TES-711: further groups its writes count as */ also?: string[]
  /** TES-712: query parameters every call needs (a saved view's scope "project:<project>") */ query?: Record<string, string>
  /** TES-712: a live stream call_api cannot read (STREAM_ROUTES) */ stream?: true; callable?: false
}
/** TES-712: what a credential's catalog holds beyond the project's and its organization's routes. */
interface CatalogOptions { /** the /v1/instance routes (a credential with an instance admin's principal) */ instance?: boolean }
/**
 * The HTTP routes call_api reaches for one project (management, content, its organization, its saved views,
 * dashboards and plugin routes; the instance routes with `instance`) with their policy group and dry-run support.
 * TES-711: with an agent's limit, only the routes it can call (limitError).
 */
export function apiCatalog(app: App, projectId: string, limit?: ApiLimit, o: CatalogOptions = {}): RouteInfo[] {
  const all = fullCatalog(app, projectId, o)
  return limit ? all.filter((r) => !limitError(limit, r)) : all
}
function fullCatalog(app: App, projectId: string, o: CatalogOptions): RouteInfo[] {
  const seen = new Set<string>()
  const out: RouteInfo[] = []
  const organizationId = app.admin.project(projectId)?.organizationId ?? '' // 0.18 (WS-O1): the project's organization routes too
  const add = (method: string, key: string, concrete: string, dryRun: boolean, query?: Record<string, string>) => {
    if (seen.has(`${method} ${concrete}`)) return
    seen.add(`${method} ${concrete}`)
    let p: ParsedCall
    try { p = parseCall({ method, path: concrete.replace(/:[a-zA-Z]+/g, 'x'), ...(query ? { query } : {}) }) } catch { return }
    out.push({ method, path: concrete, group: p.group, readOnly: p.readOnly, dryRun, ...(p.also ? { also: p.also } : {}), ...(query ? { query } : {}),
      ...(STREAM_ROUTES[key] ? { stream: true as const, callable: false as const } : {}) })
  }
  for (const r of routeTable(app)) {
    if (!(METHODS as readonly string[]).includes(r.method)) continue
    const path = r.path.replace(/\/$/, '')
    const key = `${r.method} ${path}`
    if (/^\/v1\/projects\/:pid(\/|$)|^\/p\/:pid\/:ver\/|^\/v1\/organizations\/:oid(\/|$)/.test(path)) add(r.method, key, path.replace(':pid', projectId).replace(':ver', 'v1').replace(':oid', organizationId), r.dryRun)
    // TES-712: the project's saved views (scope "project:<project>") and dashboards, and with an instance admin's credential the instance.
    else if (/^\/v1\/views\/:kind(\/|$)/.test(path)) add(r.method, key, path, r.dryRun, { scope: `project:${projectId}` })
    else if (/^\/v1\/dashboards\/:scope\/:id(\/|$)/.test(path)) add(r.method, key, path.replace(':scope', 'project').replace(':id', projectId), r.dryRun)
    else if (o.instance && /^\/v1\/instance(\/|$)/.test(path)) add(r.method, key, path, r.dryRun)
  }
  // TES-712: the routes of the plugins that are on in the project (/plugins/<plugin>/<project>/…).
  const project = app.admin.project(projectId)
  if (project) {
    for (const lp of app.plugins.enabledFor(app.project(projectId))) {
      for (const r of app.plugins.routeApp(lp.name)?.routes ?? []) {
        if (!(METHODS as readonly string[]).includes(r.method)) continue
        const path = r.path.replace(/\/$/, '')
        if (!path.startsWith(`/plugins/${lp.name}/:pid`)) continue
        add(r.method, `${r.method} ${path}`, path.replace(':pid', projectId), false)
      }
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
}

/** TES-712: the refusal of a call to a live stream, or null (STREAM_ROUTES). */
function streamError(app: App, p: ParsedCall): SepareError | null {
  const key = routeFor(app, p.method, p.path)?.key
  const alt = key ? STREAM_ROUTES[key] : undefined
  if (!alt) return null
  return new SepareError(400, 'stream_not_supported', `${p.method} ${p.path} is a live stream (server-sent events); call_api returns one answer and cannot read it`, { details: { route: key }, hint: alt })
}

const DESCRIPTION = 'Call any HTTP API route of this project as yourself: the same permissions, scopes, validation and audit as a direct request. Use it for everything without a dedicated tool. ' +
  'describe_api finds the routes (filter) and describes one (route: its body, dryRun, confirm and docs). ' +
  'path is absolute: /v1/projects/<project>/… (management), /p/<project>/v1/… (content), /v1/organizations/<organization>/… (the project\'s organization), the project\'s saved views (/v1/views/<kind>, query scope "project:<project>"), dashboards (/v1/dashboards/project/<project>/…) and plugin routes (/plugins/<plugin>/<project>/…); ' +
  'an instance admin\'s agent credential also /v1/instance/…, and a person\'s connection /v1/auth/notifications. query holds query parameters, body the JSON body. ' +
  'dryRun: true checks a write without saving where the route supports it. DELETE and destructive writes need confirm: true. Live streams are not callable. Returns the response body; errors keep the API\'s code and hint.'

/** TES-711: what the limited call_api adds to its description for the assistant and custom agents. */
const LIMITED = ' As an AI agent you read every route it reaches, and you write only in the policy groups of the write tools of your toolsets: describe_api lists exactly the routes you can call; another write answers 403 route_not_in_toolsets with the toolset that allows it.'

/**
 * TES-712: the principal one call runs as, or the refusal. Project routes: the caller's own access. Organization
 * routes of the project's organization and project transfers: the credential's organization principal (its user, or
 * the organization token); project tokens cannot reach them. Instance routes: the instance principal of an instance
 * admin's agent credential (the principal the instance tools use), never anyone else's. Account routes: the person.
 */
function principalFor(tc: ToolContext, p: ParsedCall): Principal {
  if (p.account) return personOf(tc, p.readOnly) // TES-645
  if (p.instance) {
    // 0.19 (WS-Q), TES-712: an instance admin's agent credential only (instance scope, admin, not limited to some projects).
    const ip = tc.credential?.instancePrincipal() ?? null
    if (!ip) throw new SepareError(403, 'path_not_allowed', 'Instance routes need an instance-wide personal agent token or connection of an instance admin, with admin permission and no limit to some projects', { details: { required: 'instance:admin' }, hint: 'Organization and project tokens reach the routes of their organization and projects only; an instance admin creates an instance-wide connection under Account › Connections' })
    return ip
  }
  if (p.rest === '/transfer' && p.organizationId === undefined && p.projectId !== tc.project.id) throw new SepareError(403, 'project_not_allowed', `This call runs in project ${tc.project.id}; the path names ${p.projectId}`, { hint: 'Pass "project" to act in another project you can access, and use its id in the path' })
  if (p.organizationId !== undefined || p.rest === '/transfer') {
    if (p.organizationId !== undefined && p.organizationId !== tc.project.organizationId) throw new SepareError(403, 'path_not_allowed', `This call runs in organization ${tc.project.organizationId} (the project's); the path names ${p.organizationId}`, { hint: 'Pass "project" to act in a project of that organization, or use list_organizations and the organization tools' })
    const op = tc.credential?.organizationPrincipal() ?? tc.credential?.instancePrincipal() ?? null
    if (!op) throw new SepareError(403, 'path_not_allowed', 'Organization routes need an organization token or a personal agent token', { hint: 'Project tokens reach the routes of their project only' })
    return op
  }
  if (p.projectId !== tc.project.id) throw new SepareError(403, 'project_not_allowed', `This call runs in project ${tc.project.id}; the path names ${p.projectId}`, { hint: 'Pass "project" to act in another project you can access, and use its id in the path' })
  return tc.access.principal
}

/**
 * The call_api tool for one project. TES-711: with `tc.apiLimit` (the Studio assistant, custom agents) it is limited
 * (limitError) and judged per call by the runtime (callApiEffects): its static egress mark would hold every read.
 */
export function callApiTool(tc: ToolContext): Tool {
  const limit = tc.apiLimit
  const canPublish = (ds: string) => can(tc.access, 'content:publish', ds || tc.project.settings.defaultDataset)
  /** TES-712: refused before a confirmation, an approval or the run: outside the agent's toolsets, a live stream, a level the credential cannot act at. */
  const refuse = (a: Record<string, unknown>): ParsedCall => {
    const p = parseCall(a, { canPublish })
    const e = limitError(limit, p) ?? streamError(tc.app, p)
    if (e) throw e
    principalFor(tc, p)
    return p
  }
  return {
    // TES-712: judged per call for every caller (a static egress mark held every read behind a "writes" approval policy,
    // now that call_api is the way to read users, suppressions, plugin jobs, …): a read that reaches outside counts as a write.
    name: 'call_api', toolset: 'content', title: 'Call an HTTP API route', group: 'api', perm: 'content:read',
    annotations: { ...ANN.write, destructiveHint: true, openWorldHint: false },
    description: limit ? DESCRIPTION + LIMITED : DESCRIPTION,
    inputSchema: toolHelpers.obj({
      method: { type: 'string', enum: [...METHODS], description: 'HTTP method (default GET)' },
      path: { type: 'string', description: `Absolute route path, e.g. /v1/projects/${tc.project.id}/members` },
      query: { type: 'object', description: 'Query parameters', additionalProperties: { type: ['string', 'number', 'boolean'] } },
      body: { description: 'JSON request body' },
      dryRun: { type: 'boolean', description: 'Check the write without saving (routes that support it; see describe_api)' },
      confirm: { type: 'boolean', description: 'Must be true for DELETE and destructive writes (run them with dryRun first where supported)' },
    }, ['path']),
    policyFor: (a) => {
      const p = parseCall(a, { canPublish })
      // TES-982: a call that makes private files public counts as publishing and asks on its own, like the media tools.
      const media = p.readOnly || p.projectId !== tc.project.id ? null : mediaChangeOf(p.method, p.rest, a.query, a.body)
      const opened = media ? opensGroups(tc.app, () => ({ project: tc.project, ds: tc.app.dataset(tc.project, media.dataset), access: tc.access }), media.change) : []
      return { group: p.group, readOnly: p.readOnly && (!!limit || !callApiEffects(a).egress), also: opened.length ? [...new Set([...(p.also ?? []), ...opened])] : p.also, destructive: needsConfirm(p) }
    },
    confirmFor: (a) => { try { return needsConfirm(parseCall(a)) } catch { return false } },
    check: (a: Record<string, unknown>) => { refuse(a) },
    // TES-712: a held call that acts at the instance or in the organization waits there (decided by the people of that
    // level, as the instance and organization tools did), not in the project's Tasks.
    heldOutside: (a) => {
      let p: ParsedCall
      try { p = parseCall(a) } catch { return null }
      if (p.instance) return { scope: 'instance' }
      if (p.organizationId !== undefined || p.rest === '/transfer') return { scope: 'organization', organizationId: tc.project.organizationId }
      return null
    },
    run: async (a) => {
      // TES-711, TES-712: the same refusals as check (a direct run of the tool, an approved call that runs now).
      const p = refuse(a)
      // TES-711: in an AI agent's call (a read tracker), an answer that is not the team's own data taints the run.
      if (!trustedOutput(p)) noteUntrusted(`untrusted output of ${p.method} ${p.path.replace(tc.project.id, '<project>')}`)
      const principal = principalFor(tc, p)
      return dispatch(tc.app, principal, p, a, () => apiCatalog(tc.app, tc.project.id, limit, { instance: !!tc.credential?.instancePrincipal() }))
    },
  }
}
/** One call_api call, once its principal is known: the dry run (declared routes only), the call, the redaction, and a 404 that names close routes. */
async function dispatch(app: App, principal: Principal, p: ParsedCall, a: Record<string, any>, catalog: () => RouteInfo[]): Promise<unknown> {
  const call: ApiCall = { method: p.method, path: p.path, query: { ...(a.query ?? {}) } }
  if (a.body !== undefined && p.method !== 'GET') call.body = a.body
  if (a.dryRun === true) {
    if (p.readOnly) return { dryRun: true, note: 'A read; nothing to check without running it.' }
    if (p.account || !routeFor(app, p.method, p.path)?.dryRun) throw new SepareError(400, 'dry_run_unsupported', `${p.method} ${p.path} has no dry run`, { hint: 'Run it without dryRun (DELETE needs confirm: true), or use a route that supports dryRun (describe_api marks them)' })
    call.query!.dryRun = 'true'
    if (call.body && typeof call.body === 'object' && !Array.isArray(call.body)) call.body = { ...(call.body as object), dryRun: true }
  }
  try {
    return redact(p.rest, await callApi(app, principal, call))
  } catch (e) {
    // A path no route has (a guessed name: /webhooks for /hooks): say which routes are close and where the list is.
    if (!(e instanceof SepareError) || e.status !== 404 || e.code !== 'not_found' || e.hint || !e.message.startsWith('No route for ')) throw e
    const near = nearRoutes(catalog(), p.method, p.path)
    throw new SepareError(404, 'not_found', e.message, { details: near.length ? { similar: near } : undefined,
      hint: `${near.length ? `Did you mean ${near.slice(0, 3).join(' or ')}? ` : ''}describe_api { filter: "<word>" } lists the routes (method, path, dryRun)` })
  }
}

/** TES-712: the instance and organization routes of a credential that reaches them, as a list for nearRoutes without a project. */
function outsideCatalog(app: App, instance: boolean): RouteInfo[] {
  const out: RouteInfo[] = []
  for (const r of routeTable(app)) {
    const path = r.path.replace(/\/$/, '')
    if (!(METHODS as readonly string[]).includes(r.method) || !(instance && /^\/v1\/instance(\/|$)/.test(path)) && !/^\/v1\/organizations\/:oid(\/|$)/.test(path)) continue
    try {
      const p = parseCall({ method: r.method, path: path.replace(/:[a-zA-Z]+/g, 'x') })
      out.push({ method: r.method, path, group: p.group, readOnly: p.readOnly, dryRun: r.dryRun })
    } catch { /* not reachable */ }
  }
  return out
}

/**
 * TES-712: call_api without a project, for a credential that acts at the instance (an instance admin's agent
 * credential) or in an organization (an organization token, a person's credential): the instance and organization
 * routes, with the same principal, checks, confirm and dry-run rules as the project tool. It is the scoped variant
 * (GlobalTool.scoped): listed when the credential reaches no project (a new server before its first project), and run
 * for a call that names no project and whose path is outside projects.
 */
registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  if (!cred.instancePrincipal() && !cred.organizationPrincipal() && !catalog) return []
  const parse = (a: Record<string, unknown>): ParsedCall => {
    const p = parseCall(a)
    if (!p.instance && p.organizationId === undefined) {
      throw new SepareError(400, 'project_required', `${p.method} ${p.path} is a route of a project: pass "project"`, { hint: 'Without "project" call_api reaches /v1/instance/… (instance admins) and /v1/organizations/<organization>/…; list_projects lists the projects' })
    }
    const s = streamError(app, p)
    if (s) throw s
    return p
  }
  const principal = (p: ParsedCall): Principal => {
    if (p.instance) {
      const ip = cred.instancePrincipal()
      if (!ip) throw new SepareError(403, 'path_not_allowed', 'Instance routes need an instance-wide personal agent token or connection of an instance admin, with admin permission and no limit to some projects', { details: { required: 'instance:admin' }, hint: 'Organization and project tokens reach the routes of their organization and projects only' })
      return ip
    }
    const op = cred.organizationPrincipal() ?? cred.instancePrincipal()
    if (!op) throw new SepareError(403, 'path_not_allowed', 'Organization routes need an organization token or a personal agent token', { hint: 'Project tokens reach the routes of their project only' })
    return op
  }
  return [{
    // Judged per call, like the project tool: a read that reaches outside Separe counts as a write.
    name: 'call_api', toolset: 'content', scoped: true, title: 'Call an HTTP API route', group: 'api', perm: 'content:read',
    annotations: { ...ANN.write, destructiveHint: true, openWorldHint: false },
    description: 'Call an HTTP API route outside projects as yourself: /v1/instance/… (users, plugins, site address, database, backups, …; an instance admin\'s agent credential) and /v1/organizations/<organization>/… (list_organizations lists them). ' +
      'The same permissions, validation and audit as a direct request. query holds query parameters, body the JSON body. dryRun: true checks a write without saving where the route supports it; DELETE and destructive writes need confirm: true. ' +
      'Pass "project" for the routes of a project (and describe_api there lists every route with its body and docs); without a project, read_docs { path: "reference/http-api/operations.md" } and reference/http-api/organizations.md document these routes.',
    inputSchema: toolHelpers.obj({
      method: { type: 'string', enum: [...METHODS], description: 'HTTP method (default GET)' },
      path: { type: 'string', description: 'Absolute route path, e.g. /v1/instance/users or /v1/organizations/<organization>/members' },
      query: { type: 'object', description: 'Query parameters', additionalProperties: { type: ['string', 'number', 'boolean'] } },
      body: { description: 'JSON request body' },
      dryRun: { type: 'boolean', description: 'Check the write without saving (routes that support it)' },
      confirm: { type: 'boolean', description: 'Must be true for DELETE and destructive writes (run them with dryRun first where supported)' },
    }, ['path']),
    policyFor: (a) => { const p = parseCall(a); return { group: p.group, readOnly: p.readOnly && !callApiEffects(a).egress, also: p.also, destructive: needsConfirm(p) } },
    confirmFor: (a) => { try { return needsConfirm(parseCall(a)) } catch { return false } },
    check: (a: Record<string, unknown>) => { principal(parse(a)) },
    heldOutside: (a) => {
      let p: ParsedCall
      try { p = parseCall(a) } catch { return null }
      return p.instance ? { scope: 'instance' } : p.organizationId ? { scope: 'organization', organizationId: p.organizationId } : null
    },
    run: (a) => {
      const p = parse(a)
      if (!trustedOutput(p)) noteUntrusted(`untrusted output of ${p.method} ${p.path}`)
      return dispatch(app, principal(p), p, a, () => outsideCatalog(app, !!cred.instancePrincipal()))
    },
  }]
})

/**
 * TES-530, TES-645: the person a connection acts for (a personal agent token or account connection, a one-project OAuth
 * grant, an in-process call), as the principal of their account routes. Project, organization and instance tokens act
 * for nobody, and a read-only credential must not silence its person's alerts (it may read them).
 */
function personOf(tc: ToolContext, readOnly: boolean): Principal {
  const cred = tc.credential
  const forPerson = !!cred && (cred.kind === 'personal' || cred.kind === 'local' || (cred.kind === 'token' && !!cred.client))
  const user = forPerson && cred?.user ? tc.app.admin.userById(cred.user.id) : null
  if (!cred || !user || user.status !== 'active') {
    throw new SepareError(403, 'forbidden', 'This credential acts for no person, so it has no account routes', { hint: 'Use a personal agent token or an OAuth connection of the person (Account › Connections), or open Account › Notifications in the Studio' })
  }
  const writes = cred.kind === 'local' || !!cred.instancePrincipal() || cred.projects().some((pr) => [...(cred.access(pr.id)?.perms ?? [])].some((perm) => !perm.endsWith(':read')))
  if (!readOnly && !writes) {
    throw new SepareError(403, 'forbidden', 'A read-only credential cannot change notification settings', { details: { required: 'a write permission' }, hint: 'A read-only credential cannot change notification settings; use Account › Notifications or a credential with write access' })
  }
  return { kind: 'user', user }
}

/** Routes whose path shares a word with a path that matched none ("webhooks" finds /hooks), same method first. */
export function nearRoutes(catalog: RouteInfo[], method: string, path: string): string[] {
  // The id after /projects/, /organizations/, /p/ or /project/ is not a word: the catalog's paths carry the same id, so
  // an id without a digit matched every route.
  const parts = path.split('/')
  const ids = new Set(parts.filter((_, i) => /^(projects|organizations|p|project)$/.test(parts[i - 1] ?? '')).map((w) => w.toLowerCase()))
  const words = parts.filter((w) => w.length >= 4 && !/^(v1|projects|organizations)$/.test(w) && !/\d/.test(w) && !ids.has(w.toLowerCase())).map((w) => w.toLowerCase())
  if (!words.length) return []
  const hit = (r: RouteInfo) => r.path.split('/').some((seg) => seg.length >= 4 && !seg.startsWith(':') && !/^(projects|organizations)$/.test(seg) && !ids.has(seg.toLowerCase()) && words.some((w) => w.includes(seg.toLowerCase()) || seg.toLowerCase().includes(w)))
  const found = catalog.filter(hit).sort((x, y) => Number(y.method === method) - Number(x.method === method) || x.path.length - y.path.length)
  return [...new Set(found.map((r) => `${r.method} ${r.path}`))].slice(0, 5)
}

/**
 * TOOL-3 (0.121): one route for describe_api { route }: its policy facts, whether it takes a dry run or needs confirm,
 * the request shape where ROUTE_SHAPES knows it, and the docs section that documents it (the HTTP API reference).
 */
export function describeRoute(app: App, projectId: string, catalog: RouteInfo[], spec: string, limit?: ApiLimit): unknown {
  const m = /^\s*(GET|POST|PUT|PATCH|DELETE)\s+(\S+)\s*$/i.exec(spec)
  if (!m) throw new SepareError(400, 'invalid_arguments', 'route must be "<METHOD> <path>", e.g. "POST /v1/projects/<project>/cors"', { hint: 'describe_api { filter } lists the routes with their method and path' })
  const method = m[1].toUpperCase()
  const organizationId = app.admin.project(projectId)?.organizationId ?? ''
  const path = m[2].replace(/\/$/, '').replace(/^\/v1\/projects\/:pid/, `/v1/projects/${projectId}`).replace(/^\/p\/:pid\/:ver/, `/p/${projectId}/v1`).replace(/^\/v1\/organizations\/:oid/, `/v1/organizations/${organizationId}`)
    .replace(/^\/v1\/dashboards\/:scope\/:id/, `/v1/dashboards/project/${projectId}`).replace(/^(\/plugins\/[^/]+)\/:pid/, `$1/${projectId}`) // TES-712
  // TES-712: the exact route first, then the most literal pattern (/activity/live before /activity/:id).
  const literal = (p: string) => p.split('/').filter((x) => !x.startsWith(':')).length
  const r = catalog.find((x) => x.method === method && x.path === path) ?? catalog.filter((x) => x.method === method && matches(x.path, path)).sort((x, y) => literal(y.path) - literal(x.path))[0]
  if (!r) {
    const near = nearRoutes(catalog, method, path)
    throw new SepareError(404, 'not_found', `No route ${method} ${m[2]}`, { details: near.length ? { similar: near } : undefined, hint: `${near.length ? `Did you mean ${near.slice(0, 3).join(' or ')}? ` : ''}describe_api { filter: "<word>" } lists the routes` })
  }
  const outside = limitError(limit, r) // TES-711: a route the agent cannot call says which toolset allows it
  if (outside) throw outside
  // TES-712: the registered pattern (core routes), or the plugin route's own pattern.
  const key = routeFor(app, method, r.path)?.key ?? `${method} ${r.path.replace(`/${projectId}`, '/:pid')}`
  const shape = ROUTE_SHAPES[key]
  let confirm = false
  try { confirm = needsConfirm(parseCall({ method, path: r.path.replace(/:[a-zA-Z]+/g, 'x'), ...(r.query ? { query: r.query } : {}) })) } catch { /* outside call_api */ }
  const words = r.path.split('/').filter((s) => s && !s.startsWith(':') && !/^(v1|p|projects|organizations|instance)$/.test(s) && s !== projectId && s !== organizationId).join(' ')
  // TES-712: a plugin route is documented in the plugin's README (list_plugin_catalog { name } has its routes).
  const plugin = /^\/plugins\/([^/]+)\//.exec(r.path)?.[1]
  const docs = plugin ? null : searchDocs(`${method} ${words}`, 10).find((d) => d.path.startsWith('reference/http-api/')) ?? null
  const docsArg = plugin ? `list_plugin_catalog { name: "${plugin}" } (its routes and README)` : `read_docs { path: "${docs?.path ?? 'reference/http-api.md'}"${docs?.anchor ? `, anchor: "${docs.anchor}"` : ''} }`
  const query = r.query ? `, query: ${JSON.stringify(r.query)}` : ''
  return { method, path: r.path, group: r.group, readOnly: r.readOnly, dryRun: r.dryRun, confirm, ...(r.query ? { requiredQuery: r.query } : {}), ...(shape ?? {}),
    ...(r.stream ? { stream: true, callable: false } : {}),
    docs: plugin ? { plugin } : docs ? { path: docs.path, anchor: docs.anchor || null, heading: docs.heading || null } : { path: 'reference/http-api.md', anchor: null },
    // TES-712: a live stream is documented but not callable: the hint says what to read instead.
    hint: r.stream ? `A live stream: call_api cannot read it (stream_not_supported). ${STREAM_ROUTES[key] ?? ''} ${docsArg} documents it.`
      : `${docsArg} documents it; call it with call_api { method: "${method}", path${query}, body${r.dryRun ? ', dryRun: true first' : ''}${confirm ? ', confirm: true' : ''} }` }
}

/** Does a catalog path (`:param` segments match any value) match a concrete path? */
function matches(pattern: string, path: string): boolean {
  const a = pattern.split('/'), b = path.split('/')
  return a.length === b.length && a.every((seg, i) => seg.startsWith(':') || seg === b[i])
}
