// Instance API for projects: settings, members, tokens, CORS, datasets, schema, webhooks.
import { adminCapableProjectToken, confirmAdminCredential, noticeTokenCreator } from '../../auth/credential-power.ts' // TES-596 (review)
import { projectUrl } from '../../email/notices.ts'
import { assertCallerLive } from '../../auth/credential-recovery.ts' // TES-597 (review M1)
import { instanceTokenReaches } from '../../identity/instance-tokens.ts' // TES-475
import { addedEnvRefs, envReferenceForbidden, isInstanceAdminPrincipal } from '../../content/project-settings.ts' // review of 0.76
import { exportSettingsFile, pushSettingsFile } from '../../setup/settings-file.ts' // TES-535
import { activeFreeze, datasetFrozen, endHeldFreeze, freezeBy, publicFreeze, renewHeldFreeze, setFrozen, startHeldFreeze } from '../../content/freeze.ts' // TES-536, TES-531
import { OAUTH_RATE_LIMIT } from '../../agent/oauth.ts'
import { snapshotsToo } from './deleted-projects.ts'
import { deleteProject, projectTrashSettings, snapshotPlaces } from '../../projects/trash.ts' // TES-925
import { translateModes as translateModesOf } from '../../schema/i18n.ts' // TES-247
import { type Context } from 'hono'
import { analytics } from '../../analytics/index.ts' // WS-N
import type { App } from '../context.ts'
import type { SchemaIndex } from '../../schema/builtins.ts'
import { SepareError, forbidden, notFound, badRequest } from '../../lib/errors.ts'
import { accessScope, assertKnownTypes, assertTypesWithin, can, inDatasetScope, parseTypeScope, TOKEN_TYPES, inOrganizationScope, reachesProject } from '../../auth/permissions.ts'
import type { Project, Webhook } from '../../store/types.ts'
import { announceProjectToken, assertAdminProjectWide, checkProjectToken } from '../../auth/project-tokens.ts' // TES-673
import { AI_RUN_EVENTS, ASSET_EVENTS, OTHER_EVENTS, RELEASE_EVENTS } from '../../store/types.ts'
import { generateTypes } from '../../schema/typegen.ts'
import { addFieldMember } from '../../schema/members.ts' // 2026-11-22: Add to field …
import { generateQueryTypes } from '../../query/typegen.ts' // TES-019
import { schemaJsonSchema } from '../../schema/jsonschema.ts' // TES-148
import { parse as parseGroq, QueryError } from '../../query/index.ts' // TES-021
import { signBody, customHeaders, SECRET_UNREADABLE } from '../../webhooks/worker.ts'
import { applyPreset, checkDebounce } from '../../webhooks/presets.ts' // C4
import { outboundRequest, assertPublicUrl, allowPrivateNetwork } from '../../lib/outbound.ts'
import { type Env, type Http, type Helpers } from './shared.ts'
import { previewComputed } from '../../schema/computed-preview.ts' // TES-482 (N2)
import { readPaging, MAX_PAGE_SIZE, pageInfo, pageArray } from '../../lib/paging.ts' // TES-364
import { DELIVERY_SORTS } from '../../store/sqlite/admin-store.ts'
import { siteIds } from '../../content/i18n.ts'
import { assetFolders } from '../../media/folders.ts' // TES-546
import { prepareSettingsPatch, deepMergeSettingsPatch } from '../../content/project-settings.ts' // WS-S (TES-240), TES-016
import { REMOVED_LANGUAGE_KEYS } from '../../i18n/settings.ts'
import { isPrivateType, privateTypes } from '../../content/visibility.ts'
import { agents } from '../../agent/index.ts' // WS-O
import { normalizePolicy, withCreator, describePolicy, storedPolicy } from '../../mcp/policy.ts' // WS-O
import { originOf } from '../../agent/origin.ts' // WS-G (TES-208)
import { canReadFirewall } from './firewall.ts' // WS-W
import { firewall } from '../../firewall/index.ts' // WS-W
import { checkTimeZone, normalizeNewProject, NEXT_STEPS } from '../../setup/project.ts'
import { onboardingStatus } from '../../setup/onboarding.ts'
import { structureService } from '../../structure/service.ts' // 0.17: schema deploy carries the Structure
import { normalizeStructure } from '../../structure/validate.ts'
import { stableStringify } from '../../lib/json.ts'
import { schemaToCode } from '../../schema/code.ts'
import { Dashboards, projectPlace } from '../../dashboards/service.ts' // TES-725 (0.135): schema deploy carries the dashboard
import { proposeType } from '../../schema/propose.ts' // TES-480
import { integritySummary } from '../../content/integrity.ts' // TES-514
import { moduleStates, moduleEnabled, requireModule } from '../../modules.ts' // 0.17 (WS-C)
import { organizationForNewProject, createProjectIn, organizationRef, organizationsOf } from './organizations.ts' // 0.18 (WS-O1)
import { datasetDetail, datasetContents as contentsOf } from '../../content/dataset-detail.ts'
import { DATASET_NAME } from '../../lib/names.ts'
import { projectApi } from '../../setup/project-hosts.ts' // TES-417
import { guardHistoryRetention, guardRetention } from './retention.ts' // TES-517 (B14), TES-527
import { effectiveAnalytics } from '../../analytics/settings.ts'
import { effectiveActivity } from '../../activity/settings.ts'
import { loggingLimits } from '../../activity/limits.ts'
import { brandSummary, checkBrandPatch, projectBrand } from '../../branding/brand.ts' // TES-830
import { setTokenAgent } from '../../ai/agent-link.ts' // TES-551 (M3)
import { agentOfProject } from '../../ai/agents.ts'
import { clientDetailsOf } from '../../client-details/record.ts' // TES-700

/**
 * TES-677: the project settings with their own route (validation, dry run, audit entry of their own). PATCH
 * /v1/projects/:pid refuses them (400 bad_request) with the route and the MCP call in the hint; a settings file push
 * (src/setup/settings-file.ts) sends its sites and languages to those routes too.
 */
/** TES-830: where the brand of a project changes. */
const BRAND_HINT = 'PATCH /v1/projects/<project> { "settings": { "brand": { "name": "Acme" } } } sets the display name (null clears it); images: PUT /v1/projects/<project>/brand/<logo | logoDark | mark> with the image as the body, DELETE to clear (a person in the Studio: agents get 403 studio_only)'
const OWN_ROUTE: Record<string, string> = {
  // 0.17: the schema owner changes only through its own route (a dry run, a takeover note, admins only).
  schemaOwner: 'PUT /v1/projects/<project>/schema/owner { "owner": "live" | "code", "dryRun": true } (CLI `separe api PUT schema/owner`, MCP set_schema_owner)',
  ai: 'Change AI settings with PATCH /v1/projects/<project>/ai (MCP update_settings section "ai"); enabled, models and the budget need an instance admin',
  forms: 'Change form settings with PATCH /v1/projects/<project>/forms/<type> (MCP update_form)',
  firewall: 'PATCH /v1/projects/<project>/firewall { "mode"?, "presets"?, "rules"?, "autoBan"?, "dryRun": true } (a person in the Studio: the firewall is Studio only for agents)',
  modules: 'PATCH /v1/projects/<project>/modules { "modules": { "<module>": false } } (true turns it on where the server and the organization allow it, null takes the default again; MCP update_settings { section: "modules" })',
  plugins: 'Switch plugins with PATCH /v1/projects/<project>/plugins { "plugins": { "<plugin>": true | false } } (MCP update_settings { section: "plugins" }); change their options with PUT /v1/projects/<project>/plugins/<plugin>/settings/<page> { "values": { … } } (MCP update_plugin_settings)',
  i18n: 'PATCH /v1/projects/<project>/i18n { "i18n": { "languages": [{ "id": "en", "title": "English" }, { "id": "sk", "title": "Slovak" }], "defaultLanguage": "en", "fallbacks": { "sk": ["en"] } }, "dryRun": true } (MCP update_settings { section: "i18n" })',
  clientDetails: 'PATCH /v1/projects/<project>/client-details { "forms"?: false, "security"?: false, "ip"?: "truncated" | "hashed" | "none" } (false turns an area off for the project, null takes the organization\'s or the server\'s value; MCP update_settings { section: "clientDetails" }); the days: PATCH /v1/projects/<project>/retention { "clientDetails": <days> }',
  // TES-684: type locks change only through their own route (admins, an activity entry).
  typeLocks: 'Lock or unlock a document type with PUT /v1/projects/<project>/type-locks/<type> { "locked": true | false, "until"?: "<ISO time>", "note"?: "…", "dryRun": true }; DELETE …/type-locks/<type> returns to the schema\'s options.locked (MCP set_type_locked)',
  // TES-771: approval rules and Needs you reminders (admins, a dry run, an activity entry).
  approvals: 'PUT /v1/projects/<project>/approval-rules { "rules": [{ "id": "two-for-publish", "actions": ["publish", "schema"], "count": 2 }], "remindAfterHours": 24, "dryRun": true } (the whole list; MCP update_settings { section: "approvals" })',
  // TES-561: the preview link settings (TES-888: share is who may make links).
  previewLinks: 'PATCH /v1/projects/<project>/preview-links/settings { "share"?: "nobody" | "editors" | "admins", "defaultExpiryDays"?: 1–365, "maxExpiryDays"?: 1–365, "releases"?: true | false, "retentionDays"?: 1–365, "dryRun": true } (null takes the default again; MCP update_settings { section: "previewLinks" })',
  // TES-725: the project dashboard's definition (admins, a dry run, an activity entry, every widget and its settings checked).
  dashboard: 'PUT /v1/dashboards/project/<project>/definition { "sections": [{ "title"?: "…", "widgets": [{ "widget": "recently-edited", "width": 6 }] }], "dryRun": true } replaces the dashboard; DELETE …/definition returns to the default (MCP update_settings { section: "dashboard" })',
  // TES-777: the assistant's personas (admins, a dry run, an activity entry, every persona checked).
  personas: 'PATCH /v1/projects/<project>/ai/personas { "personas"?: [{ "id": "seo-writer", "name": "SEO writer", "description": "…" }], "enabled"?: { "short": false }, "default"?: "seo-writer", "dryRun": true } (MCP update_settings { section: "ai.personas" })',
  // TES-835: the project's two-factor policy (admins, a dry run listing who is affected, an activity entry).
  twoFactor: 'PATCH /v1/projects/<project>/two-factor { "required": true, "roles": ["admin", "editor"], "graceDays": 7, "dryRun": true } (MCP update_settings { section: "twoFactor" })',
  sites: 'PUT /v1/projects/<project>/sites { "sites": [{ "id": "main", "name": "Main site", "url": "https://example.com" }], "dryRun": true } (the whole list; "force": true removes a site that is in use; MCP update_settings { section: "sites" })',
}

/** A URL for the activity log: without its query, which may carry a key. */
const urlSafe = (u: unknown) => { try { const x = new URL(String(u)); return x.origin + x.pathname } catch { return undefined } }

export function registerProjects(http: Http, app: App, h: Helpers) {
  const { userOf, access, need, body, bool } = h
  // ---------------------------------------------------------------- projects
  http.get('/v1/projects', (c) => {
    const p = c.get('principal')
    const orgOf = <T extends Project>(x: T) => ({ ...x, organization: organizationRef(app, x.organizationId), brand: brandSummary(app, { scope: 'project', project: x }) }) // 0.18 (WS-O1); TES-830: the effective brand
    if (p.kind === 'token') return c.json({ projects: [orgOf(withoutFirewall(redactForToken(app.project(p.token.projectId))))] })
    // WS-G (TES-209): archived projects are hidden unless ?archived=include (all) or ?archived=only.
    const archived = archivedFilter(c.req.query('archived'))
    // 0.18 (WS-O1): ?organizationId= narrows the list to one organization.
    const orgFilter = c.req.query('organizationId') || null
    if (p.kind === 'organization') {
      // An organization token sees every project of its organization (admin or developer in each).
      const list = app.identity.orgs.projectIds(p.token.organizationId).map((pid) => app.project(pid)).filter((x) => !orgFilter || x.organizationId === orgFilter)
        .map((x) => orgOf(withoutFirewall(p.token.role === 'administrator' ? x : redactForToken(x)))).map((x) => ({ ...x, role: p.token.role === 'administrator' ? 'admin' as const : 'developer' as const }))
      return c.json({ projects: list.filter((x) => archived === 'include' || (archived === 'only') === !!x.archivedAt), archivedCount: list.filter((x) => x.archivedAt).length })
    }
    // TES-475: a `read` instance token sees the projects in its reach (as a read token of each); an `ops` token none.
    if (p.kind === 'instance') {
      const list = p.token.scope === 'read' ? app.admin.listProjects().filter((x) => instanceTokenReaches(p.token, x.organizationId) && (!orgFilter || x.organizationId === orgFilter))
        .map((x) => orgOf(withoutFirewall(redactForToken(app.project(x.id))))).map((x) => ({ ...x, role: null })) : []
      return c.json({ projects: list.filter((x) => archived === 'include' || (archived === 'only') === !!x.archivedAt), archivedCount: list.filter((x) => x.archivedAt).length })
    }
    const u = userOf(c)
    // 0.18 (WS-O1): the user's projects, plus every project of the organizations they administer (admin there).
    const reaches = (oid: string) => p.kind !== 'user' || inOrganizationScope(p, oid) // TES-446
    const mine = new Map(app.admin.projectsForUser(u.id).map((x) => [x.id, x]))
    const administered = new Set(organizationsOf(app, p).filter((o) => o.role === 'administrator' && !u.isInstanceAdmin).flatMap((o) => app.identity.orgs.projectIds(o.organization.id)))
    for (const pid of administered) if (!mine.has(pid)) { const x = app.admin.project(pid); if (x) mine.set(pid, { ...x, role: 'admin' }) }
    const all = (u.isInstanceAdmin ? app.admin.listProjects().map((x) => ({ ...x, role: 'owner' as const })) : [...mine.values()].map((x) => (x.role === 'owner' || x.role === 'admin' || administered.has(x.id) ? { ...x, role: x.role === 'owner' ? x.role : 'admin' as const } : redactForToken(withoutFirewall(x)))))
      .filter((x) => reaches(x.organizationId) && reachesProject(p, x) /* TES-493, TES-714 */ && (!orgFilter || x.organizationId === orgFilter)).map(orgOf)
    const shown = all.filter((x) => archived === 'include' || (archived === 'only') === !!x.archivedAt)
    // 0.12 WS-B: ?include=status adds what each project needs next and (for its admins) its health, for the Projects home.
    const withStatus = c.req.query('include')?.split(',').includes('status')
    const out = !withStatus ? shown : shown.map((x) => {
      try {
        const ax = access(c, x.id)
        const st = onboardingStatus(app, x.id, u.id, ax)
        // The project lists show how many people are members (project admins only, like health).
        const members = can(ax, 'admin') ? app.admin.members(x.id).length : undefined
        return { ...x, status: { done: st.done, total: st.total, next: st.next, ...(st.health ? { health: st.health } : {}), ...(members !== undefined ? { members } : {}) } }
      } catch { return x }
    })
    return c.json({ projects: out, archivedCount: all.filter((x) => x.archivedAt).length })
  })
  // WS-G (TES-209): archive / unarchive. Archived projects are read-only (writes get 409 project_archived) and hidden
  // from project lists by default; reads and the delivery API keep working. dryRun reports what would change.
  // HTTP-2 (0.121): one switch, one route: { archived: true (the default) | false }; the /unarchive twin is gone.
  const lifecycle = async (c: Context<Env>) => {
    const a = access(c, c.req.param('pid')!); need(a, 'admin')
    const b = await body(c)
    if (b.archived !== undefined && typeof b.archived !== 'boolean') throw new SepareError(400, 'bad_request', 'archived must be true or false', { hint: 'Send { "archived": false } to unarchive, { "archived": true } (or nothing) to archive' })
    const archive = b.archived !== false
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    const project = app.project(a.projectId)
    const already = archive === !!project.archivedAt
    const effects = archive
      ? ['Content, schema, settings, datasets, media, webhooks and redirects become read-only: writes get 409 project_archived.',
        'Queries, the delivery API, assets and exports keep working.', 'The project is hidden from project lists (show it with archived=include).',
        'Tokens, members and agent credentials stay; revoking them still works.']
      : ['The project becomes writable again and shows up in project lists.']
    if (dryRun || already) {
      return c.json({ dryRun, changed: false, project: { id: project.id, name: project.name, archivedAt: project.archivedAt ?? null, archivedBy: project.archivedBy ?? null },
        ...(already ? { note: archive ? 'The project is archived already' : 'The project is not archived' } : { effects }),
        datasets: app.admin.datasets(project.id).map((d) => d.name), tokens: app.admin.tokens(project.id).length, webhooks: app.admin.hooks(project.id).length })
    }
    app.admin.setArchived(project.id, archive, archive ? originOf(app, a.principal) : null)
    app.activity.record({ action: archive ? 'project.archived' : 'project.unarchived', projectId: project.id, actor: a, target: { type: 'project', id: project.id }, details: { name: project.name } })
    const after = app.project(project.id)
    return c.json({ dryRun: false, changed: true, project: { id: after.id, name: after.name, archivedAt: after.archivedAt ?? null, archivedBy: after.archivedBy ?? null }, effects })
  }
  http.post('/v1/projects/:pid/archive', { dryRun: true, whileReadOnly: true }, lifecycle)
  http.post('/v1/projects', async (c) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Authentication required')
    // A new project is a name and its first dataset (src/setup/project.ts); the rest is set with the usual routes.
    // 0.18 (WS-O1): it goes into `organizationId` (or the caller's only organization), where the caller must be an
    // administrator or developer; the projects quota applies.
    const b = await body(c)
    if (b && typeof b === 'object' && !Array.isArray(b)) normalizeNewProject(Object.fromEntries(Object.entries(b).filter(([k]) => k !== 'organizationId'))) // input errors first
    const caller = organizationForNewProject(app, p, b?.organizationId)
    const project = createProjectIn(app, caller, b, p)
    return c.json({ project: { ...project, organization: organizationRef(app, project.organizationId) }, hint: `Next: ${NEXT_STEPS.join('; ')}` }, 201)
  })
  http.get('/v1/projects/:pid', (c) => {
    const a = access(c, c.req.param('pid'))
    need(a, 'content:read')
    const project = app.project(a.projectId)
    // WS-B: custom roles may be limited to datasets and document types; the Studio uses `scope` to filter its UI.
    const datasets = app.admin.datasets(project.id).filter((d) => inDatasetScope(a, d.name))
    const shown = !can(a, 'admin') ? redactForToken(project) : project // TES-009: editors get draft-mode tokens instead of the secret
    const fwOn = moduleEnabled(app, 'firewall', project.id)
    return c.json({ project: fwOn && canReadFirewall(a) ? withFirewall(shown, firewall(app).projectSettings(project.id)) : withoutFirewall(shown), role: a.role, customRole: a.customRole, permissions: [...a.perms], datasets,
      organization: organizationRef(app, project.organizationId), organizationRole: a.organizationRole ?? null, // 0.18 (WS-O1)
      brand: projectBrand(app, project), // TES-830: its own brand and the effective one (the organization's fills the gaps)
      scope: accessScope(a), // the same object as MCP get_project_context
      modules: moduleStates(app, project.id), // 0.17
      // QQ: the server's upload limits (SEPARE_MAX_IMAGE_MB, SEPARE_MAX_FILE_MB); settings.media.maxImageMb/maxFileMb cap below them.
      mediaLimits: { maxImageMb: Math.round(app.config.maxImageBytes / 1048576), maxFileMb: Math.round(app.config.maxFileBytes / 1048576) },
      api: projectApi(app, project.id) }) // TES-417: the project API's addresses (site address, project host); 0.17: optional modules (src/modules.ts); the Studio hides tools of modules that are off
  })
  http.patch('/v1/projects/:pid', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid'))
    need(a, 'admin')
    const b = await body(c)
    if (b.settings !== undefined && b.settings !== null && (typeof b.settings !== 'object' || Array.isArray(b.settings))) throw badRequest('settings must be an object', undefined, '{ "settings": { "exposeSchema": true } }')
    const settingKeys = b.settings ? Object.keys(b.settings) : undefined // for the activity event
    // TES-677: one write path per section. A section with its own route is refused here, before anything is checked
    // or written, with the route and the MCP call to use instead.
    if (b.settings) for (const [k, hint] of Object.entries(OWN_ROUTE)) if (k in b.settings) throw new SepareError(400, 'bad_request', `settings.${k} cannot be changed here`, { details: { section: k }, hint })
    // TES-517 (B14): log retention is set on PATCH …/retention (the value in effect may be repeated).
    if (b.settings?.analytics && typeof b.settings.analytics === 'object') guardRetention(c, a.projectId, 'analytics', 'settings.analytics.retentionDays', b.settings.analytics.retentionDays, effectiveAnalytics(app.project(a.projectId).settings.analytics, loggingLimits(app.admin.db)).retentionDays)
    if (b.settings?.activity && typeof b.settings.activity === 'object') guardRetention(c, a.projectId, 'activity', 'settings.activity.retentionDays', b.settings.activity.retentionDays, effectiveActivity(app.project(a.projectId).settings.activity, loggingLimits(app.admin.db)).retentionDays)
    if (b.settings && 'history' in b.settings) guardHistoryRetention(c, a.projectId, b.settings.history, app.project(a.projectId).settings.history) // TES-527: revision history too
    if (b.settings && 'delivery' in b.settings) throw new SepareError(400, 'invalid_cache_settings', 'Unknown setting delivery', { hint: 'HTTP caching of public responses is settings.cache, e.g. { "cache": { "maxAge": 60, "sMaxAge": 300, "staleWhileRevalidate": 600 } }' })
    for (const k of REMOVED_LANGUAGE_KEYS) if (b.settings && k in b.settings) {
      throw new SepareError(422, 'invalid_settings', `settings.${k} is not a setting: languages are in settings.i18n`, {
        details: [{ path: k, message: 'Languages, the default language and fallback chains are settings.i18n (languages, defaultLanguage, fallbacks)' }],
        hint: OWN_ROUTE.i18n,
      })
    }
    // Review of 0.79: every key is checked first and nothing is written until all passed, so a refused patch
    // (400 invalid_cache_settings, …) changes nothing. `dryRun` (body or query string) returns the settings it would save.
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    // TES-016: settings deep-merge into the current ones (null clears a key at any depth; arrays replace).
    const prev = app.project(a.projectId).settings
    // TES-830: only the brand's name changes here; its images are files on their own route.
    if (b.settings && 'brand' in b.settings) b.settings.brand = checkBrandPatch(prev.brand, b.settings.brand, BRAND_HINT)
    if (b.settings && b.settings.timeZone) checkTimeZone(b.settings.timeZone) // WS-O: validate the IANA time zone
    // The default dataset must exist (PATCH …/datasets/<name> { default: true } is the dedicated route).
    if (b.settings && 'defaultDataset' in b.settings && b.settings.defaultDataset !== null && (typeof b.settings.defaultDataset !== 'string' || !app.admin.dataset(a.projectId, b.settings.defaultDataset))) {
      throw new SepareError(400, 'bad_request', `settings.defaultDataset: no dataset named ${JSON.stringify(b.settings.defaultDataset)}`, { details: { datasets: app.admin.datasets(a.projectId).map((d) => d.name) }, hint: 'Name an existing dataset, or use PATCH /v1/projects/<project>/datasets/<name> { "default": true }' })
    }
    // WS-S (TES-240): cache (WS-M), analytics (WS-N), media (S-39, S-40) and the rest; shared with import and restore.
    const prepared = prepareSettingsPatch(prev, b.settings ? deepMergeSettingsPatch(prev, b.settings) : undefined)
    // (after validation, so an invalid value says so first) Review of 0.76: env: references send a server variable to URLs the project chooses; only instance admins add them.
    const addedRefs = addedEnvRefs(prev, { ...prev, ...prepared.patch })
    if (addedRefs.length && !isInstanceAdminPrincipal(a.principal as never)) throw envReferenceForbidden(addedRefs)
    if (dryRun) {
      const settings: Record<string, unknown> = { ...prev }
      for (const [k, v] of Object.entries(prepared.patch ?? {})) { if (v === null || v === undefined) delete settings[k]; else settings[k] = v }
      const project = app.project(a.projectId)
      return c.json({ dryRun: true, project: { ...project, name: typeof b.name === 'string' ? b.name : project.name, settings } })
    }
    // Every check passed: write.
    app.admin.updateProject(a.projectId, { name: b.name, settings: prepared.patch })
    // QQ: the alt text policy changes which documents have validation issues, like a language change does.
    const altChanged = (prev.media?.altText ?? 'warn') !== (app.project(a.projectId).settings.media?.altText ?? 'warn')
    if (altChanged) setImmediate(() => app.content.revalidateProject(a.projectId))
    if (b.settings && 'analytics' in b.settings) analytics(app).invalidate(a.projectId) // WS-N
    app.activity.record({ action: 'project.updated', projectId: a.projectId, actor: a.principal, target: { type: 'project', id: a.projectId }, details: { name: b.name, settings: settingKeys } })
    return c.json({ project: app.project(a.projectId) })
  })
  // TES-535: project settings as code (src/setup/settings-file.ts): the file, and a push with a dry run. Admins only:
  // the file names the project's roles and webhooks; secrets never travel.
  http.get('/v1/projects/:pid/settings-file', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    c.header('Cache-Control', 'private, no-store')
    return c.json(await exportSettingsFile(app, a.projectId, a.principal))
  })
  http.put('/v1/projects/:pid/settings-file', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const dryRun = bool(c.req.query('dryRun'))
    const r = await pushSettingsFile(app, a.principal, a.projectId, await body(c), { dryRun })
    if (!dryRun && r.changed) {
      app.activity.record({ action: 'project.settings_file_pushed', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId },
        details: { changes: r.changes.length, sections: [...new Set(r.changes.map((x) => x.section))], applied: r.applied } })
    }
    return c.json(r)
  })
  // TES-925: into the trash (src/projects/trash.ts), or for good when the server keeps none. ?dryRun=true says which, and
  // what the project leaves behind, for the dialog that asks.
  http.delete('/v1/projects/:pid', { dryRun: true, whileReadOnly: true }, async (c) => {
    const a = access(c, c.req.param('pid'))
    // The project's owners and admins, administrators of its organization and instance admins
    // (they all hold `admin`; custom roles never do). A person in the Studio or with their session, never an agent or token.
    if (!a.perms.has('admin') && a.organizationRole !== 'administrator') throw forbidden('admin')
    if (a.principal.kind !== 'user' || a.principal.agent) throw new SepareError(403, 'human_required', 'Deleting a project needs a person signed in to the Studio; agents and tokens cannot do this', { hint: 'Ask a project admin to delete it in Settings › General, or archive it instead (POST /v1/projects/<id>/archive)' })
    const project = app.project(a.projectId)
    // Who may bring it back (and see it in the list of deleted projects): the Studio offers Undo to them only.
    const canRestore = a.principal.user.isInstanceAdmin || app.identity.orgs.role(project.organizationId, a.principal.user.id) === 'administrator'
    if (bool(c.req.query('dryRun'))) {
      const { days } = projectTrashSettings(app)
      return c.json({ dryRun: true, id: project.id, name: project.name, organizationId: project.organizationId, trashed: days > 0, days, canRestore: canRestore && days > 0, snapshots: snapshotPlaces(app, project.id, canRestore) })
    }
    if (c.req.query('confirm') !== a.projectId) throw badRequest('Pass ?confirm=<projectId> to delete a project')
    const r = await deleteProject(app, a.projectId, { userId: a.principal.user.id, actor: a.principal, snapshots: snapshotsToo(c), organizationAdmin: canRestore })
    return c.json({ ok: true, ...r, organizationId: project.organizationId, canRestore: canRestore && r.trashed })
  })

  // members, invitations and roles: see ./identity.ts (WS-B)

  // tokens
  // 0.17: one token list: governance (rate limits, type scopes), the OAuth grant behind a token and its policy summary.
  http.get('/v1/projects/:pid/tokens', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const svc = agents(app)
    const grants = new Map(svc.oauth.grants(a.projectId).map((g) => [g.tokenId, g]))
    const list = app.admin.tokens(a.projectId).filter((t) => !t.agentId)
    // TES-700: the client of each token's last use, while client details keeps it (the address left out for agents).
    const used = clientDetailsOf(app, 'token', list.map((t) => `api:${t.id}`), { withIp: !c.get('internal') })
    return c.json({
      defaults: { tokenRateLimit: null, oauthRateLimit: OAUTH_RATE_LIMIT, actionsPerMinute: svc.actionLimit },
      // TES-551 (M2): AI agents' credentials are listed with their agents (Settings › AI › Agents), not here.
      ...tokenPage(c.req.query(), list.map((t) => {
        const g = grants.get(t.id)
        return { ...t, effectiveRateLimit: svc.tokenLimit(t) || null, policySummary: describePolicy(storedPolicy(t.agentPolicy ?? null)), oauth: g ? { grantId: g.id, client: g.client.name, user: g.user.email } : null,
          lastUsedClient: used.get(`api:${t.id}`) ?? null }
      })),
    })
  })
  http.post('/v1/projects/:pid/tokens', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    // TES-673: the role or permission list and the datasets, checked as the CLI checks them (src/auth/project-tokens.ts).
    const checked = checkProjectToken(app, a.projectId, b)
    const { role, perms } = checked
    // 0.37 (TES-372): admins grant ai:use without holding it (it only works while the project may use the server's models).
    for (const p of perms) if (!can(a, p) && !(p === 'ai:use' && can(a, 'admin'))) throw forbidden(p)
    let datasets = checked.datasets
    // WS-O: no escalation through new tokens: a creator limited to some datasets or types can only mint tokens within them.
    if (a.datasets) {
      if (datasets?.some((d) => !a.datasets!.includes(d))) throw new SepareError(403, 'forbidden', `You are limited to datasets: ${a.datasets.join(', ')}`, { details: { required: 'dataset scope' } })
      datasets ??= a.datasets
    }
    assertAdminProjectWide(perms, datasets)
    const createdBy = a.principal.kind === 'user' ? a.principal.user.id : a.principal.kind === 'token' ? a.principal.token.userId ?? null : null
    // C15: one type scope (default: every type, no private content; WS-S, TES-217 R-01: a private type only when named
    // in types.read, admin tokens read it anyway). WS-I: write-only tokens name the private types they may create in
    // types.write. WS-O: never wider than the creator's own scope.
    const types = parseTypeScope(b.types, TOKEN_TYPES)
    if (perms.includes('content:create')) types.write = checkCreateTypes(app, a.projectId, types.write)
    const typeNames = app.schemas.get(a.projectId).documentTypes().map((t) => t.name)
    assertKnownTypes(types, typeNames)
    assertTypesWithin(types, a, typeNames, privateTypes(app.schemas.get(a.projectId)))
    // WS-O: an agent policy for the new token; tokens created by an agent stay inside the agent's own policy.
    const creatorPolicy = a.principal.kind === 'token' ? a.principal.token.agentPolicy ?? null : null
    // WS-G (TES-208): the token remembers who created it; 0.17: it waits for approval at least where its creator does.
    const origin = originOf(app, a.principal)
    const policy = b.policy !== undefined || creatorPolicy ? withCreator(normalizePolicy(b.policy ?? null), creatorPolicy) : null
    const label = String(b.label || 'API token').slice(0, 200)
    // TES-551 (M3): a new token can act as a custom agent from the start (checked before it is created).
    if (b.agentId !== undefined && b.agentId !== null && (typeof b.agentId !== 'string' || !b.agentId)) throw badRequest('agentId must be a custom agent\'s id or slug')
    if (b.agentId && (a.agent?.agentId || (a.principal.kind === 'token' && (a.principal.token.agentId || a.principal.token.actsAsAgentId)))) throw new SepareError(403, 'self_modification', 'A credential that acts as an AI agent cannot link tokens to agents', { hint: 'Ask a person to create the token under Settings › API › Connections' })
    if (b.agentId) { requireModule(app, 'agents', a.projectId); const ag = agentOfProject(app, a.projectId, String(b.agentId)); if (!ag || ag.kind !== 'custom') throw new SepareError(404, 'ai_agent_not_found', `No custom agent ${JSON.stringify(b.agentId)} in this project`, { hint: `GET /v1/projects/${a.projectId}/ai/agents lists them` }) }
    // TES-596 (review): an admin token administers the project until it is revoked: a person confirms it, the owners and admins hear about it.
    const capable = adminCapableProjectToken(perms)
    if (capable) await confirmAdminCredential(c, app, h, b, 'An API token with admin')
    assertCallerLive(c, app) // TES-597 (review M1): no await from here to the insert
    const { token, secret } = app.admin.createToken({ projectId: a.projectId, label, permissions: perms, ...(role ? { role } : {}), datasets, createdBy, types, origin })
    if (b.agentId) setTokenAgent(app, a.projectId, token.id, String(b.agentId))
    if (policy) agents(app).credentials.setTokenPolicy(a.projectId, token.id, policy)
    if (b.rateLimit !== undefined && b.rateLimit !== null) {
      if (!Number.isInteger(b.rateLimit) || b.rateLimit < 1 || b.rateLimit > 100_000) throw badRequest('rateLimit must be an integer between 1 and 100000 (requests per minute) or null')
      agents(app).store.setTokenGovernance(a.projectId, token.id, { rateLimit: b.rateLimit })
    }
    const saved = app.admin.tokens(a.projectId).find((t) => t.id === token.id) ?? token
    // TES-597 (review M2): the person whose session made it hears about it (once), the owners and admins of an admin token too.
    const pname = app.project(a.projectId).name
    const told = noticeTokenCreator(c, app, `A project token "${saved.label}" was created in ${pname}`, `The API token "${saved.label}" (${saved.prefix}…) was created in ${pname} from your session${capable ? '. It has admin' : ''}.`,
      projectUrl(app, a.projectId, app.admin.datasets(a.projectId)[0]?.name ?? 'production', 'settings/api/tokens'))
    void announceProjectToken(app, { projectId: a.projectId, token: saved, actor: a.principal, by: a.principal.kind === 'user' ? a.principal.user : null, told })
    return c.json({ token: saved, secret, mcp: app.mcpSnippet(secret) }, 201)
  })
  http.delete('/v1/projects/:pid/tokens/:id', { whileReadOnly: true }, (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const t = app.admin.tokens(a.projectId).find((x) => x.id === c.req.param('id'))
    // TES-743 (F7): an id that is not one of this project's tokens is not found (and nothing is recorded).
    if (!t) throw notFound('Token', `GET /v1/projects/${a.projectId}/tokens lists the project's tokens with their ids`)
    // TES-551 (M2): an AI agent's credential goes with its agent (DELETE …/ai/agents/<agent>).
    if (t.agentId) throw new SepareError(409, 'agent_credential', 'This token is the credential of an AI agent', { details: { agentId: t.agentId }, hint: 'Delete or change the agent instead (DELETE /v1/projects/<project>/ai/agents/<agent>)' })
    app.admin.deleteToken(a.projectId, t.id)
    app.activity.record({ action: 'token.deleted', projectId: a.projectId, actor: a.principal, target: { type: 'token', id: t.id }, details: { label: t.label, prefix: t.prefix } })
    return c.json({ ok: true })
  })

  // CORS
  http.get('/v1/projects/:pid/cors', (c) => { const a = access(c, c.req.param('pid')); need(a, 'admin'); return c.json({ origins: app.admin.cors(a.projectId) }) })
  http.post('/v1/projects/:pid/cors', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    if (b.origin !== '*' && !/^https?:\/\/[^/]+$/.test(String(b.origin ?? '').replace(/\/$/, ''))) throw badRequest('origin must look like https://example.com or *')
    app.admin.addCors(a.projectId, b.origin, !!b.allowCredentials)
    app.activity.record({ action: 'cors.added', projectId: a.projectId, actor: a.principal, target: { type: 'cors', id: b.origin }, details: { origin: b.origin, allowCredentials: !!b.allowCredentials } })
    return c.json({ origins: app.admin.cors(a.projectId) }, 201)
  })
  http.delete('/v1/projects/:pid/cors/:id', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const r = app.admin.cors(a.projectId).find((x) => x.id === c.req.param('id'))
    // TES-743 (F7): as for tokens, an unknown id is not found and records nothing.
    if (!r) throw notFound('CORS origin', `GET /v1/projects/${a.projectId}/cors lists the project's origins with their ids`)
    app.admin.deleteCors(a.projectId, r.id)
    app.activity.record({ action: 'cors.removed', projectId: a.projectId, actor: a.principal, target: { type: 'cors', id: r.id }, details: { origin: r.origin } })
    return c.json({ ok: true })
  })

  // datasets
  http.get('/v1/projects/:pid/datasets', (c) => { const a = access(c, c.req.param('pid')); need(a, 'content:read'); return c.json({ datasets: app.admin.datasets(a.projectId).filter((d) => inDatasetScope(a, d.name)).map((d) => apiDataset(d, can(a, 'admin'))) }) }) // 0.12: dataset-scoped credentials see only their datasets; TES-536: frozen (in effect)
  // Dataset detail: counts from the store's indexes, endpoints, access and the operations the caller may run.
  // content:read on the dataset (a scoped credential gets 403 for other datasets, whether they exist or not).
  http.get('/v1/projects/:pid/datasets/:name', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read', c.req.param('name'))
    const ds = app.dataset(app.project(a.projectId), c.req.param('name'))
    c.header('Cache-Control', 'private, no-store')
    return c.json(datasetDetail(app, a, ds))
  })
  // Change a dataset: { visibility?: "public" | "private", default?: true, frozen?: boolean, note?: string }. `default: true`
  // makes it the project's default dataset (the previous default stays as it is); `frozen` (TES-536) makes it read-only
  // or writable again (also when an operation froze it and stopped); dryRun reports the change without saving it.
  http.patch('/v1/projects/:pid/datasets/:name', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const project = app.project(a.projectId)
    const ds = app.dataset(project, c.req.param('name'))
    const raw = await body(c)
    const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const extra = Object.keys(b).filter((k) => !['visibility', 'default', 'frozen', 'note', 'dryRun'].includes(k))
    if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field(s): ${extra.join(', ')}`, { details: { fields: extra }, hint: 'Send { "visibility": "public" | "private" }, { "default": true } and/or { "frozen": true | false, "note"?: "why" }' })
    if (b.frozen !== undefined && typeof b.frozen !== 'boolean') throw new SepareError(400, 'bad_request', 'frozen must be true or false', { hint: 'true makes the dataset read-only for everyone; false makes it writable again' })
    if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 200 || b.frozen !== true)) throw new SepareError(400, 'bad_request', 'note is a text of at most 200 characters, sent with frozen: true', { hint: 'For example { "frozen": true, "note": "Content freeze for the launch" }' })
    if (b.visibility !== undefined && b.visibility !== 'public' && b.visibility !== 'private') throw new SepareError(400, 'bad_request', 'visibility must be "public" or "private"', { hint: 'Private datasets need a token for every read; public ones serve published documents of public types to anyone' })
    if (b.default !== undefined && b.default !== true) throw new SepareError(400, 'bad_request', 'default can only be true', { hint: 'To change the default, set default: true on the dataset that should become the default' })
    if (b.visibility === undefined && b.default === undefined && b.frozen === undefined) throw new SepareError(400, 'bad_request', 'Nothing to change', { hint: 'Send { "visibility": "public" | "private" }, { "default": true } and/or { "frozen": true | false }' })
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    if (b.frozen !== undefined) need(a, 'admin', ds.name) // TES-536: admin on this dataset
    const changes: { field: string; from: unknown; to: unknown }[] = []
    if (b.visibility !== undefined && b.visibility !== ds.visibility) changes.push({ field: 'visibility', from: ds.visibility, to: b.visibility })
    if (b.default === true && project.settings.defaultDataset !== ds.name) changes.push({ field: 'default', from: project.settings.defaultDataset, to: ds.name })
    // TES-536: frozen: the change is what is in effect (an operation's expired freeze counts as not frozen). Unfreezing
    // also clears a freeze an operation left behind; freezing again replaces the note.
    const was = activeFreeze(ds)
    if (b.frozen === false && ds.frozen) changes.push({ field: 'frozen', from: was, to: null })
    if (b.frozen === true && (!was || was.reason !== 'manual' || (was.note ?? '') !== (b.note ?? ''))) changes.push({ field: 'frozen', from: was, to: { reason: 'manual', ...(b.note ? { note: b.note } : {}) } })
    if (!dryRun) {
      for (const ch of changes) {
        if (ch.field === 'visibility') app.admin.updateDataset(ds.id, b.visibility)
        else if (ch.field === 'frozen') setFrozen(app.admin, project.id, ds.name, b.frozen ? { by: freezeBy(a), note: b.note } : null)
        else app.admin.updateProject(project.id, { settings: { defaultDataset: ds.name } })
      }
      if (changes.length) app.activity.record({ action: 'dataset.updated', projectId: project.id, dataset: ds.name, actor: a, target: { type: 'dataset', id: ds.name }, details: { changes } })
    }
    return c.json({ dryRun, changed: changes.length > 0, changes, dataset: { ...apiDataset(app.admin.dataset(project.id, ds.name)!, true), default: (dryRun ? project : app.project(project.id)).settings.defaultDataset === ds.name } })
  })
  // TES-531: an operation's freeze held by a client across requests (separe-server migration run --url; src/content/freeze.ts).
  // Start it, send the writes with X-Separe-Freeze: <operation id>, renew it at least every 10 minutes, end it.
  http.post('/v1/projects/:pid/datasets/:name/operation-freeze', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const ds = app.dataset(app.project(a.projectId), c.req.param('name'))
    need(a, 'admin', ds.name)
    const raw = await body(c)
    const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const extra = Object.keys(b).filter((k) => k !== 'label')
    if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field(s): ${extra.join(', ')}`, { details: { fields: extra }, hint: 'Send { "label": "migration \\"Rename tags\\"" }' })
    if (b.label !== undefined && (typeof b.label !== 'string' || !b.label.trim() || b.label.length > 200)) throw new SepareError(400, 'bad_request', 'label is a text of 1 to 200 characters', { hint: 'Name what runs, for example "migration \\"Rename tags\\""' })
    const f = startHeldFreeze(app.admin, a.projectId, ds.name, { reason: 'migration', label: typeof b.label === 'string' ? b.label.trim() : 'migration', by: freezeBy(a) })
    app.activity.record({ action: 'dataset.updated', projectId: a.projectId, dataset: ds.name, actor: a, target: { type: 'dataset', id: ds.name }, details: { changes: [{ field: 'frozen', from: null, to: { reason: f.reason, operation: f.operation!.label } }] } })
    return c.json({ operation: f.operation, freeze: f, dataset: apiDataset(app.admin.dataset(a.projectId, ds.name)!, true) }, 201)
  })
  http.put('/v1/projects/:pid/datasets/:name/operation-freeze/:id', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const ds = app.dataset(app.project(a.projectId), c.req.param('name'))
    need(a, 'admin', ds.name)
    const f = renewHeldFreeze(app.admin, a.projectId, ds.name, c.req.param('id'), freezeBy(a))
    return c.json({ operation: f.operation, freeze: f })
  })
  http.delete('/v1/projects/:pid/datasets/:name/operation-freeze/:id', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const ds = app.dataset(app.project(a.projectId), c.req.param('name'))
    need(a, 'admin', ds.name)
    const ended = endHeldFreeze(app.admin, a.projectId, ds.name, c.req.param('id'), freezeBy(a))
    if (ended) app.activity.record({ action: 'dataset.updated', projectId: a.projectId, dataset: ds.name, actor: a, target: { type: 'dataset', id: ds.name }, details: { changes: [{ field: 'frozen', from: { reason: 'migration' }, to: null }] } })
    return c.json({ ended, dataset: apiDataset(app.admin.dataset(a.projectId, ds.name)!, true) })
  })
  // TES-715 (HTTP-1): POST creates a dataset, PATCH …/datasets/:name changes one: { name, visibility?: "public" (default) | "private", dryRun? }.
  http.post('/v1/projects/:pid/datasets', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const raw = await body(c)
    const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    const extra = Object.keys(b).filter((k) => !['name', 'visibility', 'dryRun'].includes(k))
    if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field(s): ${extra.join(', ')}`, { details: { fields: extra }, hint: 'Send { "name": "staging", "visibility"?: "public" | "private" }; change a dataset with PATCH …/datasets/<name>' })
    const name = typeof b.name === 'string' ? b.name : ''
    if (!DATASET_NAME.test(name)) throw new SepareError(400, 'invalid_dataset', `name must be a new dataset name${name ? ` ("${name.slice(0, 80)}" is not one)` : ''}`, { hint: 'Lowercase letters, digits, "-" and "_", starting with a letter or digit, e.g. staging' })
    if (b.visibility !== undefined && b.visibility !== 'public' && b.visibility !== 'private') throw new SepareError(400, 'bad_request', 'visibility must be "public" or "private"', { hint: 'Private datasets need a token for every read; public ones serve published documents of public types to anyone' })
    if (app.admin.dataset(a.projectId, name)) throw new SepareError(409, 'dataset_exists', `Dataset "${name}" already exists`, { hint: `Change it with PATCH /v1/projects/<project>/datasets/${name} (MCP update_dataset { dataset: "${name}" })` })
    const visibility: 'public' | 'private' = b.visibility === 'private' ? 'private' : 'public'
    if (b.dryRun === true || bool(c.req.query('dryRun'))) return c.json({ dryRun: true, dataset: { name, visibility } })
    app.admin.createDataset(a.projectId, name, visibility)
    app.activity.record({ action: 'dataset.created', projectId: a.projectId, dataset: name, actor: a.principal, target: { type: 'dataset', id: name }, details: { visibility } })
    return c.json({ dataset: app.admin.dataset(a.projectId, name) }, 201)
  })
  // TES-368: `dryRun=true` reports what the delete would remove (documents, assets, revisions) without deleting.
  http.delete('/v1/projects/:pid/datasets/:name', { dryRun: true }, (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const project = app.project(a.projectId)
    const ds = app.dataset(project, c.req.param('name'))
    if (ds.name === project.settings.defaultDataset) throw new SepareError(400, 'bad_request', `Cannot delete the default dataset "${ds.name}"`, { hint: 'Make another dataset the default first: PATCH /v1/projects/<project>/datasets/<other> { "default": true } (MCP: get_dataset lists the operation)' })
    const frozen = activeFreeze(ds) // TES-536: a frozen dataset is not deleted either (dry runs say so too)
    if (frozen) throw datasetFrozen(project.id, ds.name, frozen)
    if (bool(c.req.query('dryRun'))) return c.json({ dryRun: true, dataset: ds.name, wouldDelete: contentsOf(app, ds) })
    if (c.req.query('confirm') !== ds.name) throw new SepareError(400, 'bad_request', 'Pass ?confirm=<dataset name> to delete a dataset', { hint: `Check what would be removed with ?dryRun=true, then repeat the call with ?confirm=${ds.name}` })
    const removed = contentsOf(app, ds)
    app.store.dropDataset(ds)
    app.redirects.dropDataset(project.id, ds.id) // WS-K 0.5
    app.admin.deleteDataset(ds.id)
    app.activity.record({ action: 'dataset.deleted', projectId: project.id, dataset: ds.name, actor: a.principal, target: { type: 'dataset', id: ds.name }, details: { deleted: removed } })
    return c.json({ ok: true, dataset: ds.name, deleted: removed })
  })
  // TES-368: the name is checked like POST …/datasets; `dryRun` reports the new dataset and what it would hold.
  http.post('/v1/projects/:pid/datasets/:name/copy', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const project = app.project(a.projectId)
    const from = app.dataset(project, c.req.param('name'))
    const name = typeof b.to === 'string' ? b.to : ''
    if (!DATASET_NAME.test(name)) throw new SepareError(400, 'invalid_dataset', `"to" must be a new dataset name${name ? ` ("${name.slice(0, 80)}" is not one)` : ''}`, { hint: 'Lowercase letters, digits, "-" and "_", starting with a letter or digit, e.g. staging' })
    if (app.admin.dataset(project.id, name)) throw new SepareError(409, 'conflict', `Dataset "${name}" already exists`, { hint: 'Pick a new name, or promote into the existing dataset instead (POST …/datasets/<name>/promote, MCP promote_dataset)' })
    if (b.visibility !== undefined && b.visibility !== 'public' && b.visibility !== 'private') throw new SepareError(400, 'bad_request', 'visibility must be "public" or "private"', { hint: `Leave it out to keep the source's visibility (${from.visibility})` })
    const visibility = b.visibility ?? from.visibility
    // TES-556 (security review B2): restricted documents stay restricted to the same people in the copy.
    if (b.dryRun === true || bool(c.req.query('dryRun'))) return c.json({ dryRun: true, from: from.name, dataset: { name, visibility }, wouldCopy: { ...contentsOf(app, from), restricted: app.sharing.carry(from, null, null, { dryRun: true }) } })
    const to = app.admin.createDataset(project.id, name, visibility)
    app.sharing.carry(from, to, null) // before the documents: never a moment they are open
    app.store.copyDataset(from, to)
    assetFolders(app).copyDataset(from.id, to.id) // TES-546: the copied assets stay in their folders
    app.activity.record({ action: 'dataset.copied', projectId: project.id, dataset: from.name, actor: a.principal, target: { type: 'dataset', id: name }, details: { from: from.name, to: name } })
    return c.json({ dataset: to }, 201)
  })

  // schema
  http.get('/v1/projects/:pid/schema', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const s = app.schemas.get(a.projectId)
    // `resolved` (WS-H): the expanded schema the Studio desk/editor render (taxonomies as document types with term fields).
    // `translateModes` (TES-247): what translation does with each top-level field of document-i18n types.
    const translateModes = Object.fromEntries(s.documentTypes().filter((t) => t.i18n === 'document').map((t) => [t.name, translateModesOf(t, s)]))
    // TES-343: `structureProblems` lists the Structure items that point at document types this schema does not have (Content skips them).
    return c.json({ version: s.version, owner: app.schemas.owner(a.projectId), schema: s.def, resolved: s.expanded, translateModes,
      structureProblems: app.schemas.staleStructure(a.projectId) })
  })
  // 0.17: one schema owner per project (new projects "live", the first deploy from code makes it "code"; src/schema/owner.ts). Reading it needs content:read; changing it is an admin takeover.
  http.get('/v1/projects/:pid/schema/owner', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json({ owner: app.schemas.owner(a.projectId) })
  })
  http.put('/v1/projects/:pid/schema/owner', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    if (b.owner !== 'code' && b.owner !== 'live') throw badRequest('owner must be "code" or "live"', { example: { owner: 'live', dryRun: true } })
    const r = app.schemas.setOwner(a.projectId, b.owner, { dryRun: bool(c.req.query('dryRun')) || b.dryRun === true })
    if (!r.dryRun) app.activity.record({ action: 'schema.owner_changed', projectId: a.projectId, actor: a.principal, target: { type: 'schema', id: 'owner' }, details: { owner: b.owner } })
    return c.json(r)
  })
  // 0.17: the stored schema as separe.config.ts code (defineType / defineForm); ?type=<name> for one type.
  http.get('/v1/projects/:pid/schema/code', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const s = app.schemas.get(a.projectId)
    const user = s.def.types.filter((t) => !t.plugin)
    const name = c.req.query('type')
    const types = name ? user.filter((t) => t.name === name) : user
    if (name && !types.length) throw notFound(`Type ${name}`)
    return c.text(schemaToCode({ types }, s.version), 200, { 'content-type': 'text/plain; charset=utf-8' })
  })
  // 0.17: `separe schema deploy`: the schema (and optionally the Structure) from code. schema:write is enough for both.
  http.post('/v1/projects/:pid/schema/deploy', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    const def = b.schema ?? (b.types ? { types: b.types } : null)
    if (!def) throw badRequest('Body must be { schema: { types: [...] }, structure?, dashboard?, dryRun?, force?, takeover? }')
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    const takeover = bool(c.req.query('takeover')) || b.takeover === true
    const r = app.schemas.save(a.projectId, def, { author: a.author, dryRun, force: bool(c.req.query('force')) || b.force === true, via: 'code', takeover })
    // TES-725 (0.135): the project dashboard from code (`dashboard` in separe.config.ts), after the schema: its widgets
    // may read the types just deployed. Problems are reported in `dashboard`, as the Structure's are.
    const dashboard = b.dashboard === undefined ? undefined : new Dashboards(app).deploy(projectPlace(app, a), b.dashboard, { dryRun, takeover })
    if (b.structure === undefined) return c.json(dashboard ? { ...r, dashboard } : r)
    // TES-343: this deploy replaces the Structure, so the stored one's stale items are not worth a warning (the new one is checked below).
    r.warnings = r.warnings.filter((w) => w.code !== 'structure_references_unknown_type')
    const pendingSchema = r.changes.length > 0 && !r.saved
    // 2026-12-02: a dry run's default Structure is the one of the schema it deploys (it counted the stored schema's).
    return c.json({ ...r, structure: deployStructure(app, a.projectId, b.structure, { author: a.author, dryRun, takeover, pendingSchema, schema: pendingSchema ? app.schemas.preview(a.projectId, def) : undefined }), ...(dashboard ? { dashboard } : {}) })
  })
  http.put('/v1/projects/:pid/schema', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    const def = b.schema ?? (b.types ? { types: b.types } : null)
    if (!def) throw badRequest('Body must be { schema: { types: [...] } } or { types: [...] }')
    return c.json(app.schemas.save(a.projectId, def, { author: a.author, dryRun: bool(c.req.query('dryRun')) || b.dryRun, force: bool(c.req.query('force')) || b.force }))
  })
  // TES-876: create or replace several types in one save (the rest of the schema is kept): references among them resolve
  // in any order, and one invalid type rejects the whole call. MCP upsert_type { types }.
  http.patch('/v1/projects/:pid/schema', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    if (!Array.isArray(b.types)) throw badRequest('Body must be { types: [...], dryRun?, force?, ifVersion? }', undefined, '{ "types": [{ "name": "author", "type": "document", "fields": [{ "name": "name", "type": "string" }] }], "dryRun": true }')
    const ifv = b.ifVersion ?? c.req.query('ifVersion')
    if (ifv !== undefined && ifv !== null && !/^\d+$/.test(String(ifv))) throw badRequest('ifVersion must be a schema version (a whole number)', undefined, '{ "types": [...], "ifVersion": 12 }')
    return c.json(app.schemas.upsertTypes(a.projectId, b.types, { author: a.author, dryRun: bool(c.req.query('dryRun')) || b.dryRun === true, force: bool(c.req.query('force')) || b.force === true,
      ...(ifv !== undefined && ifv !== null ? { ifVersion: Number(ifv) } : {}) }))
  })
  // TES-514: data integrity of the whole project, counts only (per dataset, type and kind): the Schema screen's badges
  // and its Data check overview. It counts every stored document, also of types a scoped role cannot read, so it
  // needs schema:write; the documents themselves are listed by GET /p/:pid/v1/data/integrity/:dataset (content:read).
  http.get('/v1/projects/:pid/schema/integrity', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    c.header('Cache-Control', 'private, no-store')
    return c.json({ schemaVersion: app.schemas.get(a.projectId).version, datasets: integritySummary(app.content, app.project(a.projectId)) })
  })
  http.get('/v1/projects/:pid/schema/types/:name', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const t = app.schemas.get(a.projectId).get(c.req.param('name'))
    if (!t) throw notFound(`Type ${c.req.param('name')}`)
    return c.json({ type: t })
  })
  http.put('/v1/projects/:pid/schema/types/:name', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    const def = b.definition ?? b
    if (!def || typeof def !== 'object' || Array.isArray(def)) throw badRequest('Send the type definition as a JSON object', undefined, '{ "type": "document", "fields": [{ "name": "title", "type": "string" }] }')
    def.name = c.req.param('name')
    // TES-480: ?ifVersion=<schema version the type was read at> refuses the write when the type changed since (409 schema_type_changed).
    const ifv = c.req.query('ifVersion')
    if (ifv !== undefined && !/^\d+$/.test(ifv)) throw badRequest('ifVersion must be a schema version (a whole number)', undefined, 'PUT …/schema/types/post?ifVersion=12')
    return c.json(app.schemas.upsertType(a.projectId, def, { author: a.author, dryRun: bool(c.req.query('dryRun')), force: bool(c.req.query('force')), ...(ifv !== undefined ? { ifVersion: Number(ifv) } : {}) }))
  })
  // TES-482 (N2): the preview of a rollup or formula before the type is saved: the check, the compiled expression and
  // its value on one document, read as the caller (src/schema/computed-preview.ts). Nothing is written.
  http.post('/v1/projects/:pid/schema/types/:name/computed-preview', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    const saved = app.schemas.get(a.projectId).def.types.find((t) => t.name === c.req.param('name'))
    const definition = b.definition === undefined || b.definition === null ? saved : { ...b.definition, name: c.req.param('name') }
    if (!definition) throw notFound(`Type ${c.req.param('name')}`)
    c.header('Cache-Control', 'private, no-store')
    return c.json(previewComputed(app, a, { definition, field: b.field, dataset: b.dataset, id: b.id }))
  })
  // 2026-11-22: "Add to field …": one block or section type (a plugin's schemaTypes, or the project's own object type)
  // appended to one array field's `of`. A schema change like any other: dry run, the schema owner, ifVersion.
  http.post('/v1/projects/:pid/schema/types/:name/members', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    // TES-480, as PUT …/schema/types/:name: the schema version the type was read at (body or query).
    const ifv = b.ifVersion ?? c.req.query('ifVersion')
    if (ifv !== undefined && ifv !== null && !/^\d+$/.test(String(ifv))) throw badRequest('ifVersion must be a schema version (a whole number)', undefined, '{ "field": "sections", "member": "pricingTable", "ifVersion": 12 }')
    c.header('Cache-Control', 'private, no-store')
    return c.json(addFieldMember(app, a.projectId, { type: c.req.param('name'), field: b.field, member: b.member },
      { author: a.author, dryRun, ...(ifv !== undefined && ifv !== null ? { ifVersion: Number(ifv) } : {}) }))
  })
  http.delete('/v1/projects/:pid/schema/types/:name', { dryRun: true }, (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    return c.json(app.schemas.deleteType(a.projectId, c.req.param('name'), { author: a.author, dryRun: bool(c.req.query('dryRun')), force: bool(c.req.query('force')) }))
  })
  // TES-480: an AI proposal for a new type, or more fields for an existing one ({ prompt, type? }). Nothing is written:
  // the answer is a definition to review and save with PUT …/schema/types/:name. Under the AI governance (module,
  // project switch, roles, budget, the AI log).
  http.post('/v1/projects/:pid/schema/propose', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'schema:write')
    const b = await body(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await proposeType(app, a, { prompt: b.prompt, type: b.type }))
  })
  http.get('/v1/projects/:pid/schema/versions', (c) => { const a = access(c, c.req.param('pid')); need(a, 'content:read'); return c.json({ versions: app.admin.schemaVersions(a.projectId) }) })
  // TES-148: one saved version with its full definition (the list above carries only the change lists).
  http.get('/v1/projects/:pid/schema/versions/:v', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const v = Number(c.req.param('v'))
    if (!Number.isInteger(v) || v < 0) throw badRequest('The version must be a whole number, e.g. /schema/versions/3')
    const meta = app.admin.schemaVersions(a.projectId, v)[0]
    const schema = app.admin.schemaVersion(a.projectId, v)
    if (!meta || !schema) throw new SepareError(404, 'not_found', `Schema version ${v} not found`, { hint: 'GET /v1/projects/:pid/schema/versions lists the saved versions' })
    return c.json({ ...meta, schema })
  })
  // TES-148: JSON Schema 2020-12 of the stored documents (?type=<name> for one type).
  http.get('/v1/projects/:pid/schema/json-schema', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const project = app.project(a.projectId)
    return c.json(schemaJsonSchema(app.schemas.get(a.projectId), { locales: project.settings.i18n.languages.map((l) => l.id), type: c.req.query('type') || undefined, title: project.name }), 200,
      { 'content-type': 'application/schema+json; charset=utf-8' })
  })
  http.get('/v1/projects/:pid/schema/typescript', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const project = app.project(a.projectId)
    return c.text(generateTypes(app.schemas.get(a.projectId).def, project.settings.i18n.languages.map((l) => l.id), { sites: siteIds(project.settings) }), 200, { 'content-type': 'text/plain; charset=utf-8' })
  })
  // TES-019: schema types plus result types of the given queries (`separe typegen --queries`; agents: call_api).
  http.post('/v1/projects/:pid/schema/typescript/queries', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const b = await body(c)
    const list = b.queries
    const example = { queries: [{ name: 'POSTS_QUERY', query: '*[_type == "post"]{title, "slug": slug.current}' }] }
    if (!Array.isArray(list) || !list.length || list.length > 500) throw badRequest('queries must be an array of 1 to 500 { name?, query } objects', example)
    for (const q of list) {
      if (!q || typeof q !== 'object' || typeof q.query !== 'string' || !q.query.trim() || q.query.length > 10_000) throw badRequest('each query needs a "query" string of at most 10 KB', example)
      if (q.name !== undefined && (typeof q.name !== 'string' || !/^[A-Za-z_$][\w$]{0,99}$/.test(q.name))) throw badRequest(`query name ${JSON.stringify(q.name)} must be a JavaScript identifier`, example)
      if (q.source !== undefined && (typeof q.source !== 'string' || q.source.length > 300)) throw badRequest('source must be a short string (file:line)', example)
    }
    if (b.file !== undefined && typeof b.file !== 'boolean') throw badRequest('file must be true or false', { queries: example.queries, file: true })
    const project = app.project(a.projectId)
    const r = generateQueryTypes(app.schemas.get(a.projectId).def, project.settings.i18n.languages.map((l) => l.id),
      list.map((q: { name?: string; query: string; source?: string }) => ({ name: q.name, query: q.query, source: q.source })), { sites: siteIds(project.settings) })
    // 0.121: the query types alone by default (the whole file was about 14,000 tokens for one query); file: true adds the
    // TypeScript file with the schema types and the SepareQueries map (`separe typegen --queries`).
    return c.json(b.file === true ? r : { queries: r.queries })
  })

  // webhooks
  // WS-S (TES-242): the signing secret is sealed at rest and returned once (on create and rotate); lists show `secretHint`.
  // TES-450: custom headers are sealed too and write-only: responses list their names; PATCH merges (null removes one).
  http.get('/v1/projects/:pid/hooks', (c) => { const a = access(c, c.req.param('pid')); need(a, 'admin'); return c.json({ hooks: app.admin.hooks(a.projectId).map(hookOut) }) })
  http.post('/v1/projects/:pid/hooks', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = applyPreset(await body(c)) // C4: deploy hook presets (Vercel, Netlify, Cloudflare Pages, GitHub dispatch)
    const project = app.project(a.projectId)
    const ds = app.dataset(project, b.dataset)
    await checkHookUrl(app, b.url)
    checkHookQuery(b.filter, 'filter'); checkHookQuery(b.projection, 'projection') // TES-021
    checkHookFields(b)
    if (b.secret !== undefined && b.secret !== null && b.secret !== '') checkHookSecret(b.secret)
    const hook = app.admin.createHook({ projectId: project.id, datasetId: ds.id, name: b.name?.trim() || 'Webhook', url: b.url,
      events: checkEvents(b.events) ?? ['published', 'unpublished', 'deleted'], filter: b.filter || null, projection: b.projection || null, headers: b.headers ?? {}, secret: b.secret || undefined,
      includePrivate: b.includePrivate === true, debounceSeconds: checkDebounce(b.debounceSeconds) ?? 0 })
    // The name is the label; the URL without its query (it may carry a key); includePrivate when it is set.
    app.activity.record({ action: 'webhook.created', projectId: project.id, dataset: ds.name, actor: a.principal, target: { type: 'webhook', id: hook.id, label: hook.name },
      details: { name: hook.name, url: urlSafe(b.url), events: hook.events, ...(hook.includePrivate ? { includePrivate: true } : {}), ...(hook.debounceSeconds ? { debounceSeconds: hook.debounceSeconds } : {}) } })
    return c.json({ hook: hookOut(hook), secret: hook.secret }, 201) // the secret once, next to the webhook (as POST …/hooks/:id/secret)
  })
  http.patch('/v1/projects/:pid/hooks/:id', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    if (b.secret !== undefined) throw new SepareError(400, 'bad_request', 'The secret cannot be changed with PATCH', { hint: 'POST /v1/projects/:pid/hooks/:id/secret rotates it (optionally to a value you pass) and returns it once' })
    if (b.dataset !== undefined || b.datasetId !== undefined) throw new SepareError(400, 'bad_request', 'A webhook watches the dataset it was created for', { hint: 'Create a new webhook for the other dataset and delete this one' })
    if (b.preset !== undefined) throw new SepareError(400, 'bad_request', 'A preset only applies when a webhook is created', { hint: 'Change url, headers or projection directly, or create a new webhook with the preset' })
    if (!app.admin.hook(a.projectId, c.req.param('id'))) throw webhookNotFound()
    if (b.events !== undefined && !checkEvents(b.events)) throw badRequest('events must name at least one event', { events: HOOK_EVENTS })
    if (b.url !== undefined) await checkHookUrl(app, b.url)
    checkHookQuery(b.filter, 'filter'); checkHookQuery(b.projection, 'projection') // TES-021
    checkHookFields(b, true)
    // Only the editable fields; an empty filter or projection clears it.
    const patch: Parameters<typeof app.admin.updateHook>[2] = {}
    if (b.name !== undefined) patch.name = b.name.trim() || 'Webhook'
    if (b.url !== undefined) patch.url = b.url
    if (b.events !== undefined) patch.events = checkEvents(b.events)
    if (b.filter !== undefined) patch.filter = b.filter || null
    if (b.projection !== undefined) patch.projection = b.projection || null
    if (b.headers === null) patch.headers = {}
    else if (b.headers !== undefined) { // TES-450: merge (values are write-only, so a client cannot send the whole set back)
      const next: Record<string, string> = { ...app.admin.hook(a.projectId, c.req.param('id'))!.headers }
      for (const [k, v] of Object.entries(b.headers as Record<string, string | null>)) {
        for (const old of Object.keys(next)) if (old.toLowerCase() === k.toLowerCase()) delete next[old]
        if (v !== null) next[k] = v
      }
      if (Object.keys(next).length > 20) throw badRequest('A webhook may set at most 20 headers', { headers: { 'X-Old': null } })
      patch.headers = next
    }
    if (b.enabled !== undefined) patch.enabled = b.enabled
    if (b.includePrivate !== undefined) patch.includePrivate = b.includePrivate
    if (b.debounceSeconds !== undefined) patch.debounceSeconds = checkDebounce(b.debounceSeconds)
    app.admin.updateHook(a.projectId, c.req.param('id'), patch)
    const updated = app.admin.hook(a.projectId, c.req.param('id'))!
    app.activity.record({ action: 'webhook.updated', projectId: a.projectId, actor: a.principal, target: { type: 'webhook', id: updated.id, label: updated.name },
      details: { fields: Object.keys(b), url: b.url ? urlSafe(b.url) : undefined, enabled: b.enabled, includePrivate: b.includePrivate, debounceSeconds: b.debounceSeconds } })
    return c.json({ hook: hookOut(updated) })
  })
  http.post('/v1/projects/:pid/hooks/:id/secret', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    if (b.secret !== undefined) checkHookSecret(b.secret)
    const secret = app.admin.setHookSecret(a.projectId, c.req.param('id'), b.secret)
    if (!secret) throw webhookNotFound()
    const rotated = hookOut(app.admin.hook(a.projectId, c.req.param('id'))!)
    app.activity.record({ action: 'webhook.secret_rotated', projectId: a.projectId, actor: a.principal, target: { type: 'webhook', id: rotated.id, label: rotated.name }, details: { name: rotated.name, secretHint: rotated.secretHint } })
    return c.json({ hook: rotated, secret })
  })
  http.delete('/v1/projects/:pid/hooks/:id', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const gone = app.admin.hook(a.projectId, c.req.param('id'))
    if (!gone) throw webhookNotFound()
    app.admin.deleteHook(a.projectId, c.req.param('id'))
    app.activity.record({ action: 'webhook.deleted', projectId: a.projectId, actor: a.principal, target: { type: 'webhook', id: gone.id, label: gone.name }, details: { name: gone.name } })
    return c.json({ ok: true })
  })
  // C4: the deliveries of every webhook of the project, newest first (the dashboard's Webhook deliveries widget).
  http.get('/v1/projects/:pid/hooks/deliveries', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const p = readPaging(c.req.query(), { sorts: DELIVERY_SORTS, defaultSort: 'time' })
    const of = { projectId: a.projectId }
    return c.json({ deliveries: app.admin.deliveries(of, p.pageSize, p), ...pageInfo(p, app.admin.deliveryCount(of)) })
  })
  http.get('/v1/projects/:pid/hooks/:id/deliveries', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    if (!app.admin.hook(a.projectId, c.req.param('id'))) throw webhookNotFound()
    // TES-364: page / pageSize / sort (time, status, attempts, document) / order (default: the last 50).
    const p = readPaging(c.req.query(), { sorts: DELIVERY_SORTS, defaultSort: 'time' })
    return c.json({ deliveries: app.admin.deliveries(c.req.param('id'), p.pageSize, p), ...pageInfo(p, app.admin.deliveryCount(c.req.param('id'))) })
  })
  http.post('/v1/projects/:pid/hooks/:id/test', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const hook = app.admin.hook(a.projectId, c.req.param('id'))
    if (!hook) throw webhookNotFound()
    const tested = (r: { status: number; error?: string }) => { app.activity.record({ action: 'webhook.tested', projectId: a.projectId, actor: a.principal, target: { type: 'webhook', id: hook.id, label: hook.name }, details: { status: r.status, ...(r.error ? { error: r.error } : {}) } }); return c.json(r) }
    if (!hook.secret) return tested({ status: 0, error: SECRET_UNREADABLE }) // TES-242
    const payload = JSON.stringify({ _id: 'test', _type: 'separe.test', _operation: 'test' })
    const res = await outboundRequest(hook.url, { method: 'POST', body: payload, timeoutMs: 10_000, maxBytes: 64 * 1024, allowPrivate: allowPrivateNetwork(app.config.publicUrl), // TES-212
      headers: { ...customHeaders(hook), 'content-type': 'application/json', 'separe-operation': 'test', 'separe-project-id': hook.projectId,
        'separe-dataset': app.admin.datasets(hook.projectId).find((d) => d.id === hook.datasetId)?.name ?? '', // TES-147
        'separe-webhook-id': hook.id, 'separe-signature': signBody(hook.secret, payload) } })
      .then((r): { status: number; error?: string } => ({ status: r.status })).catch((e) => ({ status: 0, error: (e as Error).message }))
    return tested(res)
  })
  http.post('/v1/projects/:pid/hooks/deliveries/:id/retry', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    if (!app.admin.retryDelivery(a.projectId, c.req.param('id'))) throw new SepareError(404, 'not_found', 'Delivery not found', { hint: 'GET /v1/projects/<project>/hooks/deliveries lists the deliveries (ids dlv_…); old ones are removed after the retention' })
    app.activity.record({ action: 'webhook.delivery_retried', projectId: a.projectId, actor: a.principal, target: { type: 'webhook_delivery', id: c.req.param('id') } })
    return c.json({ ok: true })
  })

}

// ---------------------------------------------------------------- WS-I helpers
/** WS-S (TES-242): API view of a webhook: never the secret, only whether it is set and its last four characters. */
/** TES-364: sort keys of the token list. */
const TOKEN_SORTS = ['label', 'role', 'created', 'lastUsed'] as const
/** The token list as a page (`{ tokens, page, pageSize, total, … }`; by default every token, up to the maximum page size). */
export function tokenPage<T extends { label: string; role?: string | null; createdAt: string; lastUsedAt: string | null }>(q: Record<string, string>, tokens: T[]) {
  const p = readPaging(q, { sorts: TOKEN_SORTS, defaultSort: 'created', defaultPageSize: MAX_PAGE_SIZE })
  const { rows, ...info } = pageArray(tokens, p, { label: (t) => t.label, role: (t) => t.role ?? 'custom', created: (t) => t.createdAt, lastUsed: (t) => t.lastUsedAt })
  return { tokens: rows, ...info }
}

const webhookNotFound = () => new SepareError(404, 'not_found', 'Webhook not found', { hint: 'GET /v1/projects/<project>/hooks lists the webhooks (ids whk_…)' })

function hookOut(h: Webhook) {
  const { secret, headers, headersUnreadable, ...rest } = h
  // TES-450: header values are write-only: only their names are shown.
  return { ...rest, headers: Object.keys(headers ?? {}), ...(headersUnreadable ? { headersError: HEADERS_UNREADABLE } : {}),
    secretSet: !!secret, secretHint: h.secretHint ?? null, ...(secret ? {} : { secretError: SECRET_UNREADABLE }) }
}
const HEADERS_UNREADABLE = 'The custom headers cannot be decrypted (was SEPARE_SECRET_KEY changed?); deliveries go without them. Set them again with PATCH { "headers": { … } }'
const HOOK_EVENTS: string[] = ['published', 'unpublished', 'deleted', 'submitted', ...RELEASE_EVENTS, ...OTHER_EVENTS, ...ASSET_EVENTS, ...AI_RUN_EVENTS] // TES-010: release lifecycle events; TES-528: schedule.failed, profile.updated; TES-544: asset events
/** TES-021: a webhook filter or projection must parse (it may use before(), after() and delta::*). */
export function checkHookQuery(q: unknown, what: 'filter' | 'projection') {
  if (q === undefined || q === null || q === '') return
  if (typeof q !== 'string') throw badRequest(`${what} must be a GROQ-lite string`)
  try { parseGroq(q) } catch (e) {
    if (!(e instanceof QueryError)) throw e
    throw new SepareError(400, 'query_parse_error', `Webhook ${what}: ${e.message}`, { details: { [what]: q, pos: e.pos },
      hint: what === 'filter' ? 'Example filter: _type == "post" && delta::changedAny((title, slug))' : 'Example projection: {_id, _type, "slug": slug.current, "operation": delta::operation()}' })
  }
}

/** The secret a caller chooses: 16 to 256 characters. */
function checkHookSecret(secret: unknown) {
  if (typeof secret !== 'string' || secret.length < 16 || secret.length > 256) throw new SepareError(400, 'bad_request', 'secret must be a string of 16 to 256 characters', { hint: 'Omit secret to generate a random one' })
}
/**
 * The plain fields of a webhook (create and PATCH): a short name, booleans, and headers as an object of string values
 * (TES-450: PATCH merges them; null removes a header, `headers: null` removes all).
 */
export function checkHookFields(b: Record<string, unknown>, patch = false) {
  if (b.name !== undefined && (typeof b.name !== 'string' || b.name.length > 200)) throw badRequest('name must be a string of at most 200 characters')
  for (const k of ['enabled', 'includePrivate'] as const) if (b[k] !== undefined && typeof b[k] !== 'boolean') throw badRequest(`${k} must be true or false`)
  const h = b.headers
  if (h === undefined || h === null) return
  const example = { headers: { Authorization: 'Bearer …' } }
  if (typeof h !== 'object' || Array.isArray(h)) throw badRequest('headers must be an object of header names and string values', example)
  const entries = Object.entries(h)
  if (entries.length > 20) throw badRequest('A webhook may set at most 20 headers', example)
  for (const [k, v] of entries) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(k)) throw badRequest(`"${k.slice(0, 100)}" is not a valid header name`, example)
    if (patch && v === null) continue
    if (typeof v !== 'string' || v.length > 4000 || /[\r\n\0]/.test(v)) throw badRequest(`Header ${k} must be a single-line string of at most 4000 characters${patch ? ' (null removes it)' : ''}`, example)
  }
}
export function checkEvents(events: unknown): Webhook['events'] | undefined {
  if (events === undefined || (Array.isArray(events) && events.length === 0)) return undefined
  if (!Array.isArray(events) || events.some((e) => !HOOK_EVENTS.includes(e))) throw badRequest(`events must be a subset of ${HOOK_EVENTS.join(', ')}`)
  return events as Webhook['events']
}
/** TES-212: webhook URLs are http(s) and, unless allowed, must not point at private addresses. */
export async function checkHookUrl(app: App, url: unknown) {
  if (typeof url !== 'string' || !/^https?:\/\/[^\s]+$/.test(url)) throw badRequest('url must be an absolute http(s) URL')
  let u: URL
  try { u = new URL(url) } catch { throw badRequest('url must be an absolute http(s) URL') }
  if (u.username || u.password) throw badRequest('Put credentials into webhook headers, not into the URL')
  if (!allowPrivateNetwork(app.config.publicUrl)) await assertPublicUrl(u)
}
/** WS-W: firewall settings (stored separately) are shown to principals that may read them (firewall:write or analytics:read). */
function withFirewall(p: Project, firewall: Project['settings']['firewall']): Project {
  return { ...p, settings: { ...p.settings, firewall } }
}
function withoutFirewall<T extends Project>(p: T): T {
  if (!p.settings.firewall) return p
  const { firewall: _f, ...settings } = p.settings
  return { ...p, settings: settings as Project['settings'] }
}
/** TES-218 + TES-009: only admins see the draft-mode preview secret; everyone else gets short-lived tokens (POST …/preview/:dataset/token). */
function redactForToken<T extends Project>(p: T): T {
  if (!p.settings.preview?.secret) return p
  return { ...p, settings: { ...p.settings, preview: { ...p.settings.preview, secret: undefined } } }
}
/** WS-G (TES-209): ?archived= on project lists. */
function archivedFilter(v: string | undefined): 'exclude' | 'include' | 'only' {
  if (v === undefined || v === '' || v === 'exclude' || v === 'false') return 'exclude'
  if (v === 'include' || v === 'true' || v === 'all') return 'include'
  if (v === 'only') return 'only'
  throw badRequest('archived must be exclude (default), include or only')
}
function checkCreateTypes(app: App, projectId: string, types: unknown): string[] {
  const schema = app.schemas.get(projectId)
  const priv = schema.documentTypes().filter(isPrivateType).map((t) => t.name) // TES-455: not types with per-document visibility
  if (!Array.isArray(types) || !types.length || types.some((t) => typeof t !== 'string')) {
    throw badRequest('content:create needs types.write: the private document types this token may create', { private: priv })
  }
  for (const t of types) if (!priv.includes(t)) throw badRequest(`"${t}" is not a private document type; write-only tokens can only create private types`, { private: priv })
  return [...new Set(types as string[])]
}

/** 0.17: the Structure part of a schema deploy. Invalid structures are reported, not thrown (the schema may already be saved). */
function deployStructure(app: App, projectId: string, input: unknown, o: { author: string; dryRun: boolean; takeover: boolean; pendingSchema: boolean; schema?: SchemaIndex }) {
  const svc = structureService(app)
  const opts = { author: o.author, dryRun: o.dryRun, via: 'code' as const, takeover: o.takeover, schema: o.schema }
  try {
    const before = stableStringify(svc.state(projectId).custom)
    const r = input === null ? svc.reset(projectId, opts) : svc.save(projectId, input, opts)
    return { saved: r.saved, dryRun: r.dryRun, version: r.version, source: r.source, items: r.structure.items.length, warnings: r.warnings,
      changed: r.saved || before !== stableStringify(input === null ? null : normalizeStructure(input)) }
  } catch (e) {
    if (!(e instanceof SepareError) || e.code !== 'invalid_structure') throw e
    return { saved: false, dryRun: o.dryRun, error: e.message, issues: e.details, pendingSchema: o.pendingSchema, changed: true }
  }
}

/** TES-536: a dataset as the API shows it: `frozen` is the freeze in effect (an operation's expired one is null). */
/** TES-536: who froze it (`by`) only for admins. */
const apiDataset = <T extends { frozen: unknown }>(d: T, admin: boolean) => { const f = activeFreeze(d as never); return { ...d, frozen: admin ? f : publicFreeze(f) } }
