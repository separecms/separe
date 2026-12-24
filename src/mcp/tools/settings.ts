// WS-O (TES-200): settings over MCP, schema operations beyond upsert_type/delete_type. 0.17 (TES-305): one settings
// model: get_settings / update_settings over every section, with one merge rule. TES-517: the same two tools reach the
// organization and the instance (`scope`), replacing the separate get/update tool pairs (AI, email, sessions, logging,
// backups, modules, embeds); each section's manual is returned by get_settings { about: true }, not listed in the
// tool description.
import { toolHelpers, ANN, registerToolProvider, type Tool } from '../registry.ts'
import { apiTool, str, bool } from './_api.ts'
import { callApi } from '../dispatch.ts'
import { DEFAULT_ON, moduleEnabled, MODULES, type ModuleName } from '../../modules.ts'
import { SepareError } from '../../lib/errors.ts'
import type { Principal } from '../../auth/permissions.ts'
import { registerScopedTools, scopeOf, scopeProp, organizationIdProp, projectOf, instanceAs, adminAs, organizationAs, organizationIdOf, type Scope, type ScopeEnv, type ScopedTool } from './_scope.ts'

type Obj = Record<string, any>
type Method = 'PATCH' | 'PUT'
/** One call of a section: where it runs and as whom. */
interface Ctx { env: ScopeEnv; scope: Scope; base: string; as: (read?: boolean) => Principal; pid?: string }
/**
 * A settings section. `merge` is the route that changes only the keys sent (PATCH), `replace` the route that sets the
 * whole section (PUT; TES-715: PUT replaces, PATCH changes the keys sent); a section without a merge route merges by
 * reading it and sending the top-level keys merged (lists replace). `get` / `set` replace the routes where a section is
 * more than one route.
 */
interface Section {
  read?: string
  merge?: string
  replace?: string
  module?: ModuleName
  dryRun?: boolean
  /** Writes need confirm: true (settings of the whole server or organization that apply at once). */
  confirm?: boolean
  /** Project sections with instance-only fields run as the instance admin when the credential is one. */
  admin?: boolean
  group: string
  out?: (r: Obj) => unknown
  in?: (v: Obj) => Obj
  get?: (c: Ctx) => Promise<unknown>
  set?: (c: Ctx, value: Obj, mode: 'merge' | 'replace', extra: Obj) => Promise<unknown>
  about: string
}

/** Email credentials travel as top-level value keys (password, apiKey, serverToken, secretAccessKey); the routes take `secrets`. */
function emailBody(v: Obj): Obj {
  const { password, apiKey, serverToken, secretAccessKey, ...rest } = v
  const secrets: Record<string, string> = {}
  if (password !== undefined) secrets['smtp.password'] = password
  if (serverToken !== undefined) secrets['postmark.serverToken'] = serverToken
  if (secretAccessKey !== undefined) secrets['ses.secretAccessKey'] = secretAccessKey
  if (apiKey !== undefined) {
    const kind = String(v.kind ?? '')
    if (!['resend', 'mailgun', 'sendgrid', 'brevo'].includes(kind)) throw new SepareError(400, 'bad_request', 'apiKey needs kind resend, mailgun, sendgrid or brevo', { hint: 'Pass kind together with apiKey' })
    secrets[`${kind}.apiKey`] = apiKey
  }
  return Object.keys(secrets).length ? { ...rest, secrets: { ...(rest.secrets ?? {}), ...secrets } } : rest
}
const TRANSPORT = 'kind smtp ({ smtp: { host, port, security: starttls | tls | none, username }, password }) or an API provider (resend, postmark, ses, mailgun, sendgrid, brevo with apiKey, serverToken or secretAccessKey; postmark { stream }, ses { region, accessKeyId, configurationSet }, mailgun { domain, region }), ' +
  'fromName, fromAddress, replyTo. Keys left out keep their value; credentials are sealed and never returned. ALWAYS send dryRun: true with verify: true in the value first (it connects and logs in without sending), then confirm: true. ' +
  'The check answers verify { status: ok | warn, summary, steps }: report the steps (each { id, title, status: ok | warn | fail | skipped, message, hint }), a warn step\'s message and hint, not the transcript. ' +
  'A failed check is 422 email_transport_invalid with details.steps (the failing step has the message and the next step in hint; later steps are skipped). testTo in the value sends a test email (test.steps the same way)'

/** TES-817 (K3): the definition route of an organization dashboard (c.base is /v1/organizations/<id>). */
const orgDashboard = (c: Ctx) => `${c.base.replace('/v1/organizations/', '/v1/dashboards/organization/')}/definition`
/** TES-725: the definition route of the project dashboard. */
const dashboardDefinition = (c: Ctx) => `/v1/dashboards/project/${encodeURIComponent(c.pid ?? '')}/definition`

/** DEAD-7 (0.121): the manual of the clientDetails section, the same at the project, organization and instance. */
const CLIENT_DETAILS_ABOUT = 'client details (TES-700): what Separe records about the client of form submissions (area forms) and of activity entries, sessions and token use (area security): browser, operating system, device type, country and the IP address, never in full. ' +
      'ip is also the one IP policy of this level: the activity log, the analytics request log, sessions and token use keep addresses the same way. ' +
      'hashed: the logs (activity, request log, sessions) use a hash that changes every day; form submissions and token use keep one keyed hash per project or organization, so repeat senders stand out. ' +
      'Value: { forms: true | false, security: true | false, ip: "truncated" (the last IPv4 octet and the last 80 IPv6 bits dropped, the default) | "hashed" (a keyed hash) | "none" (not kept), retentionDays: 1–3650 (default 90; a project\'s is read only here: set it in section retention, key clientDetails) }; keys left out keep their value, null takes the level above again. ' +
      'The areas are the switches, off by default: the instance turns an area on, an organization or a project turns it off for itself (true where the server keeps it off: 400 invalid_client_details); the instance\'s ip and retentionDays are the most an organization or project may choose (400 invalid_client_details with details.max). dryRun: true returns the settings in effect after the change without saving. ' +
      'Reading returns settings (this level), effective, cap, defaults and geoip { database, trustedProxy } (where a country comes from; neither: no country is recorded)'

/** TES-777: the manual of the ai.personas section, the same at the project, organization and instance. */
const PERSONAS_ABOUT = (level: string) => `the AI assistant's personas (how it answers; never what it may do) of ${level}. Reading: personas (every persona here, on or off: id, name, description, effort, toolsets, starters, source builtin | plugin | instance | organization | project, enabled, switchSource, guidance: a built-in's or plugin's prompt text, null for own ones), default, and stored (this level's list, enabled and default). ` +
  'Value (keys left out keep their value): personas ([{ id, name, description, icon?, effort?: low | medium | high, toolsets? (toolset names: get_project_context { tools: true }), starters? }], this level\'s own, replaces the list; ids are lower-case, not a built-in\'s), ' +
  'enabled ({ "<persona>": true | false | null }: a level turns off what the levels above leave on; an organization only turns off; separe is always on), default (a persona id that is on here, or null). ' +
  'Built-ins: separe (the default), short, detailed, technical. Personas and instructions are Studio only (agent boundaries): reading works, a change answers 403 studio_only with the Studio address. dryRun: true returns preview and changed without saving; 404 persona_not_found, 409 persona_disabled (a default that is off), 400 invalid_persona'

/** TES-893: the pauses of the notifications module, the same at the project, organization and instance. */
const notificationPauses = (base: string, group: string): Section => ({ module: 'notifications', group,
  get: async (c) => (await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: `${c.base}${base}/notification-pauses` })).parts,
  set: (c, value) => callApi(c.env.app, c.as(), { method: 'PUT', path: `${c.base}${base}/notification-pauses`, body: value }),
  about: 'pause one part of the notifications module here and below (administrators): { part: "rules" | "digests" | "chat", paused: true | false, until?: ISO time (at most a year ahead; left out: until resumed) }. ' +
    'What waits stays in the queue and a test still works. Reading returns each part with own (the pause of this level) and effective (the one in force, perhaps of a level above). ' +
    'A pause with reason "upgrade" ends only with a person\'s approval: send it with call_api PUT …/notification-pauses (the same body), which waits for one' })
/** TES-835: the manual of the twoFactor section, the same at the project, organization and instance. */
/** TES-890: the approval rules of a level, with the rules it takes over from the levels above. */
const approvalsOut = (r: Obj) => ({ ...(r.approvals as Obj), ...((r.inherited as unknown[] | undefined)?.length ? { inherited: r.inherited } : {}), ...(r.affected ? { affected: r.affected } : {}) })
const APPROVALS_ABOUT = (level: string) => `approval rules of ${level}, in the shape of the project section "approvals" without remindAfterHours; they hold in every project below, which only adds to them, and for agents' calls that wait outside projects. ` +
  'approvers.roles: "instance:admin", "organization:administrator", built-in project roles, or an organization\'s custom role by id. A person changes them in the Studio (Approvals)'
const TWO_FACTOR_ABOUT = (level: string, roles: string) => `whether people of ${level} must use two-factor authentication. ` +
  `Value: { required, roles: null (everyone) | [${roles}], graceDays: 0-90 (default 7) }; required: false removes it. ` +
  'The strictest policy of the server, organizations and projects wins. After the grace period the person\'s Studio session opens only the setup (403 two_factor_setup_required); until it is on they cannot add agent tokens or apps. ' +
  'ALWAYS dryRun: true first: people and counts { coveredOff, overdue } are who it affects. Reminders: call_api POST …/two-factor/reminders { userIds?, dryRun }'

/** TES-830: the brand section: the display name only (images: the Studio). TES-856: changing it is Studio only. */
const BRAND_ABOUT = (level: string) => `the brand of ${level}: { name } (a short display name, at most 24 characters; null clears it). ` +
  'Reading returns name, logo, logoDark and mark ({ url, png, icon32?, icon180? } or null) and effective: the brand after the fallback (a project without its own name, logos or mark shows its organization\'s), with from { name, logo, mark }: project | organization | null. ' +
  'Changing the brand (name and images) is Studio only (agent boundaries: 403 studio_only with the Studio address). Where it shows: the switchers and project lists, the project sidebar and dashboard, the invitation page, the favicon while a project is open, emails sent for a project, and share cards (the project\'s own logo). The sign-in page keeps the server\'s brand'
function brandValue(v: Obj): Obj {
  const extra = Object.keys(v).filter((k) => k !== 'name')
  if (extra.length) throw new SepareError(400, 'bad_request', `The brand section changes only name: ${extra.join(', ')} ${extra.length > 1 ? 'are' : 'is'} not set here`, { details: { allowed: ['name'] }, hint: 'Brand images and the project name are set by a person in the Studio (Settings › General): agents read them with get_settings { section: "brand" }' })
  return { brand: { name: v.name ?? null } }
}
const PROJECT: Record<string, Section> = {
  project: { read: '', merge: '', dryRun: true, group: 'settings', out: (r) => ({ name: r.project?.name, settings: r.project?.settings }),
    about: 'name and settings (preview {url, secret, origins}, exposeSchema, defaultDataset, content {pinned: ["post"]} (document types at the top of the Studio\'s Content for everyone, in that order; the Structure stays as it is), media, cache, history {groupWindowMinutes; retention, days and keepLast are read only here: set them in section retention}); value: { name?, settings? }, settings deep-merge (null clears a key, arrays replace). dryRun checks everything and returns the settings it would save without saving; a refused change saves nothing. ' +
      'Sections with their own route are refused here (400 with the call in hint): sites (section "sites"), languages (settings.i18n: section "i18n", which previews URL changes), modules (section "modules"), plugins (section "plugins"; options: update_plugin_settings), firewall (Studio only), ai (section "ai"), forms (update_form) and the schema owner (set_schema_owner). ' +
      'media: { metadata: "strip" (default) | "keepCredit" | "keep", creditFromMetadata (default true), maxImageMb, maxFileMb (capped by the server), altText: "optional" | "warn" (default) | "required" (blocks publishing images without alt), inlinePdf, ' +
      'delivery: { optimize (default true), maxDimension (2560), quality (80) } (plain image URLs serve AVIF/WebP), upload: { resize (default true), maxDimension (4096) } (large uploads stored downscaled) }' },
  sites: { read: '/sites', replace: '/sites', dryRun: true, group: 'settings', out: (r) => ({ sites: r.sites ?? [], ...(r.urlImpact ? { urlImpact: r.urlImpact } : {}), ...(r.trashed ? { trashed: r.trashed } : {}), ...(r.restored ? { restored: r.restored } : {}),
    ...(r.assigned !== undefined ? { assigned: r.assigned } : {}), ...(r.unassigned ? { unassigned: r.unassigned } : {}), ...(r.elsewhere ? { elsewhere: r.elsewhere } : {}) }),
    about: 'websites served from the project, the one place sites change: { sites: [{id, name, url, previewUrl?, i18n?: {languages?: [ids], defaultLanguage?, routing?: {strategy, trailingSlash, domains, …}, frontPage?}}] } (the list replaces the old one; i18n.languages: the subset of the project languages this site serves; routing and frontPage override the project\'s for this site). ' +
      'A change to a site\'s url or i18n reports urlImpact {changed, removed, added, conflicts} (dryRun first; changed URLs answer 308 after the save); 409 path_conflict and removing a used site (409 site_in_use) need force: ' +
      'a removed site\'s per-site singletons then go to the Trash (trashed; a dryRun lists them) and come back when the site is added again (restored). ' +
      'ADDING A SECOND WEBSITE to a project without sites: send both in one call, today\'s website first ({ id: "main", … its address }), with assign: { sites: ["main"], types?: { "<type>": ["main", "blog"] } }. assign gives every document on no website (drafts and published, every dataset) to those sites before the list is saved; without it documents of siteScoped types leave every website. ' +
      'dryRun: true first: unassigned { documents, types, datasets } counts them, elsewhere counts documents that name only other sites. Other types appear on every website. If it stops half way the site list is unchanged: send the same call again. No webhooks are sent' },
  // TOOL-4 (0.121): the origins a website calls the API from (it was call_api only; Sanity has its CORS tools).
  cors: { dryRun: true, group: 'admin.integrations', get: async (c) => corsView(await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: `${c.base}/cors` })), set: setCors,
    about: 'the browser origins allowed to call the API (CORS): { origins: [{ origin: "https://www.example.com" | "*", allowCredentials?: boolean }] }. ' +
      'mode "merge" (default) adds the origins sent and updates their allowCredentials; mode "replace" makes the list exactly the one sent (others are removed). dryRun: true reports add and remove without saving' },
  i18n: { read: '/i18n', merge: '/i18n', dryRun: true, group: 'settings',
    about: 'languages and URLs, the keys to change: { languages: [{id, tag, title, prefix?, enabled}], defaultLanguage, fallbacks?: {sk: ["cs"]}, routing: {strategy: prefix | prefix-except-default | none | query, trailingSlash, domains?}, ' +
      'permalinks: {<type>: {pattern: "/blog/{slug}" | "/{path}" (parentField) | "/news/{yyyy}/{mm}/{slug}" | "/{category}/{slug}" (the primary item of an array with options.primary; categoryField picks the array), localized?: {sk: "/clanky/{slug}"}}}, frontPage?, pathnames? } (a site\'s own languages, routing and front page: section "sites"); ' +
      'keys left out stay; each key you send replaces the stored one (send routing, permalinks and fallbacks whole; languages is the whole list). ALWAYS dryRun first: it returns urlImpact {changed, removed, added, conflicts}; changed URLs answer with 308 redirects; path_conflict and locale_in_use (removing a language that has content) need force' },
  redirects: { read: '/redirect-settings', merge: '/redirect-settings', group: 'settings', out: (r) => r.settings,
    about: 'automatic redirects when a URL changes: { auto, autoStatus: 301 | 308 }' },
  history: { merge: '', group: 'settings', in: (v) => ({ settings: { history: v } }), get: async (c) => (await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: `${c.base}/retention` })).history, // TES-715 (HTTP-6)
    about: 'revision history: { retention, days, keepLast, groupWindowMinutes } and the last clean-up. Only groupWindowMinutes (minutes; 0 = no grouping) changes here: retention, days and keepLast are read only (set them in section retention: { history: days | null, historyKeepLast }; another value here is 400 with a hint)' },
  // TES-517 (B14): every log's retention in one list and the one place that changes it; the values are stored in their own sections.
  retention: { read: '/retention', merge: '/retention', dryRun: true, admin: true, group: 'settings',
    about: 'how long the project keeps each log, in one list. Reading returns items: [{ id, title, days, kept, after, editable, min, max, note, setting }] for the activity log, the analytics request log, the email log, the AI log and conversations (instance admins set it), client details (while an area records them) and ended preview links, ' +
      'revision history and the Trash, webhook deliveries, automation runs and form submissions. value: { activity?, analytics?, email?, ai?, clientDetails?, previewLinks?: days, history?: days | null, historyKeepLast?: 1–100000 } changes only the logs named (history: null keeps every revision; historyKeepLast: the newest revisions per document that always stay, however old; the history item shows it as keepLast); each value is saved where it was (the activity, analytics, email, ai, clientDetails, previewLinks and history sections) with that section\'s limits. This is the only way to change a log\'s retention: the activity, analytics, email, ai and history sections and the project section show the values but refuse another one (400 with a hint here). ' +
      '422 invalid_retention names the allowed range; 409 retention_unavailable for a log whose module is off. Fixed and per-item values (webhook deliveries, automation runs, forms) are listed with where they are set' },
  // TES-771: approval rules (who must approve what, how many people) and the Needs you reminders.
  approvals: { read: '/approval-rules', replace: '/approval-rules', dryRun: true, group: 'settings', out: approvalsOut,
    about: 'approval rules of the project\'s tasks (enforced on every approval: the Studio, HTTP and decide_task): { rules: [{ id (lower case, dashes), title?, kinds? (draft_review, tool_call, automation_step, ai_call, ai_proposal, ai_instruction), actions? (publish, schema, content, call, instruction, automation), ' +
      'types? (document types), datasets?, risk? (low, medium, high), approvers? { roles?: [role names or custom role names/ids], users?: [user ids or emails] }, count? (1–5 different people, default 1) }], remindAfterHours? (0 = no reminders, default 24) }. ' +
      'Accepting an agent\'s draft change is content, publishing it is publish; each has its own approvals. A rule covers a task when every list it sets matches; covered tasks need count approvals (the highest count of the rules that cover it) from people every rule with approvers names. Agents and tokens never count as approvers. ' +
      'Example: two approvers for schema changes and publishing: { rules: [{ id: "two-for-publish", actions: ["publish", "schema"], count: 2 }] }. hold: true also makes agents\' calls the rule covers wait for a person (else a call waits when the agent\'s own policy or the server\'s fixed list says so). The rules of the organization and the server hold too (section approvals of those scopes): a project only adds. ' +
      'review: true: what the rule covers is published only after its approval, whoever publishes (409 review_required); takedown: true (with review) also holds unpublishing and deleting a published document; exception: false forbids administrators to publish without it. enforcement: "recommended" (the server or an organization) lets the levels below stand in for it (replaces) or switch it off (off); inherited shows each rule with its state. ' +
      'rules is always the whole list; mode merge (the default) keeps remindAfterHours when you send only rules. dryRun: true checks it and returns affected: the open tasks each rule would cover now. 400 invalid_approval_rules names the field' },
  // TES-385: the map style of map (geopoint) fields in the Studio; stored in the project settings.
  map: { read: '', merge: '', group: 'settings', in: (v) => ({ settings: { map: v } }), out: (r) => r.project?.settings?.map ?? {},
    about: 'map style of map fields in the Studio: { style (a MapLibre style JSON URL, https; "{key}" in it is replaced with apiKey), attribution (extra credit line), apiKey (sent to browsers: restrict it to the Studio origin at the provider), ' +
      'origins (more https origins the style loads tiles, glyphs or sprites from) }; null clears a key; without style the Studio uses OpenFreeMap (no key)' },
  // TES-725: the project dashboard's definition (src/dashboards/definition.ts), on its own route.
  dashboard: { dryRun: true, group: 'settings',
    get: (c) => callApi(c.env.app, c.as(true), { method: 'GET', path: dashboardDefinition(c) }),
    set: (c, value, _mode, extra) => value.owner !== undefined
      ? callApi(c.env.app, c.as(), { method: 'PUT', path: dashboardDefinition(c).replace(/\/definition$/, '/owner'), body: { owner: value.owner, ...extra } })
      : value.sections === null
        ? callApi(c.env.app, c.as(), { method: 'DELETE', path: dashboardDefinition(c), query: extra.dryRun ? { dryRun: '1' } : undefined })
        : callApi(c.env.app, c.as(), { method: 'PUT', path: dashboardDefinition(c), body: { ...value, ...extra } }),
    about: 'the project dashboard (project admins): { sections: [{ key?, title?, widgets: [{ key?, widget, width: 3–12 grid columns (6 half, 12 the whole row), title?, settings? }] }] } replaces the whole dashboard; { tabs: [{ key?, title, roles?: [role names or custom role ids], sections }] } makes several, each for its roles (admins see all); { sections: null } returns to the default dashboard (every widget the viewer may see, in the built-in order). ' +
      'Reading returns dashboard { custom, owner, updatedAt, updatedBy } and definition (the default when custom is false). The widgets and their settingsSchema: call_api GET /v1/dashboards/project/<project>/catalog. ' +
      'owner "code": the dashboard is deployed from the site\'s separe.config.ts (defineDashboard, `separe schema deploy`) and every change here answers 409 dashboard_managed_in_code: change it in code (call_api GET /v1/dashboards/project/<project>/definition/code returns the separe.dashboard.ts module). { owner: "live" | "code" } alone hands it to live editing or back to code (dryRun first; the definition stays). ' +
      'Generic widgets: view { view: "<saved view id>" } (the view in its layout), query { view, display: number | list | table | chart, limit?, by? } (a saved view\'s documents; no free queries), text { text: Markdown }, quick-links { links: [{ label, url }] }; they can be placed more than once, the others once. ' +
      'Every viewer still sees only the widgets their permissions allow. dryRun checks it; 400 invalid_dashboard, unknown_dashboard_widget, invalid_widget_settings (details.path)' },
  // 0.17 (WS-C): a project admin turns a module off for the project (never on beyond the instance and the organization).
  // TES-677: PATCH …/modules, the body of the instance and organization routes.
  modules: { group: 'settings',
    get: async (c) => { const r = await callApi(c.env.app, c.as(true), { method: 'GET', path: c.base }); return { modules: r.modules, stored: r.project?.settings?.modules ?? {} } },
    set: (c, value) => callApi(c.env.app, c.as(), { method: 'PATCH', path: `${c.base}/modules`, body: { modules: value } }),
    about: `the modules of this project: { "<module>": false } turns one off (${MODULES.join(', ')}); true turns it on where the server and the organization allow it, null takes the default again. A project never turns on a module the instance or its organization keeps off. ` +
      'Reading lists every module with enabled and the level that decided (source: default, instance, organization, project), and stored (what the project chose)' },
  // TES-677: plugins switch the same way at every level: { "<plugin>": true | false } (null: the default again).
  plugins: { dryRun: true, group: 'plugins.config',
    get: async (c) => pluginSwitches(await callApi(c.env.app, c.as(true), { method: 'GET', path: `${c.base}/plugins` })),
    set: async (c, value, mode, extra) => pluginSwitches(await callApi(c.env.app, c.as(), { method: 'PATCH', path: `${c.base}/plugins`, body: { plugins: await switchMap(c, value, mode, `${c.base}/plugins`), ...extra } })),
    about: 'the plugins of this project, on or off: { "<plugin>": true | false }, a part of one as "<plugin>.<part>" (null takes the default again: on, or off for a plugin whose manifest says defaultEnabled: false); mode "replace" stores exactly the given map. ' +
      'A project turns on only what the instance and its organization leave on. Turning off a plugin whose types the schema uses answers 409 plugin_types_in_use (force: true turns it off anyway; dryRun checks first). ' +
      'Reading lists every installed plugin with enabled and the level that decided (source: default, instance, organization, project; module when the AI module it needs is off) and stored (what the project chose). ' +
      'Options are not here: get_plugin_settings and update_plugin_settings. list_plugin_catalog says what each plugin does' },
  translation: { read: '/translation/settings', merge: '/translation/settings', module: 'translation', dryRun: true, group: 'settings', about: 'translation jobs: { defaultProvider: "llm" (the server\'s AI; its model is the "translation" purpose of the instance ai section) | "agent" (an agent over MCP) | null (automatic: llm when the project can use AI, else agent) }' },
  analytics: { read: '/analytics/settings', merge: '/analytics/settings', module: 'analytics', group: 'analytics',
    about: 'analytics: { enabled, sampleRate (0–1, share of requests in the raw request log), retentionDays (read only here: set it in section retention), logParams, logReads (false: only writes in the request log), logAgents (false: no MCP and agent requests in the request log), slowQueryMs, alerts }; values above the instance limits answer 400 logging_limit_exceeded' },
  // TES-485: what the activity log records and keeps.
  activity: { read: '/activity/settings', merge: '/activity/settings', group: 'settings', out: (r) => r.settings ?? r,
    about: 'activity log: { retentionDays (default 90; read only here: set it in section retention), archiveEnabled (default true), archiveMonths (0 = forever, default 60), categories (the categories recorded; null = all; security and access always), agentReads (record agents\' MCP read calls as mcp.read events, default false) }; values above the instance limits answer 400 logging_limit_exceeded' },
  email: { read: '/email', merge: '/email', dryRun: true, group: 'email.manage',
    about: 'email delivery: provider ("inherit" = the organization\'s or the server\'s transport), from address, credentials (write-only secrets), log (storeBodies, bodyDays, maskRecipients; log.retentionDays is set in section retention). ' +
      'TES-692: verify: true in the value checks the project\'s own transport the change leads to (SMTP: connect, TLS, login; an API provider: one read-only call; never sends) and a failed check saves nothing; with dryRun: true it only checks. ' +
      'The answer\'s verify { status: ok | warn, summary, steps } lists steps { id, title, status: ok | warn | fail | skipped, message, hint }: report them (a warn step\'s message and hint), not the transcript; a failed check is 422 email_transport_invalid with details.steps (the failing step\'s message and hint say what to change). ' +
      'send_test_email answers steps the same way' },
  // 0.37 (TES-372): AI governance of the project.
  ai: { read: '/ai', merge: '/ai', module: 'ai', dryRun: true, admin: true, group: 'ai',
    about: 'AI governance: settings { enabled (allowed to use the server\'s models; the ai module is the on/off of AI itself), connection (auto = the project\'s models, else the organization\'s, else the server\'s; organization; instance), models ([{ provider: <connection id>, model, vision?, priceInput?, priceOutput? }] in order, up to 10, or null = the server\'s chain), budget ({ limitUsd, period: day | week | month } or null; 0 = unlimited), roles (role names and custom role ids that may use AI), ' +
      'knowledge { sources: [{ dataset, types? }] }, logRetentionDays (read only here: set it in section retention) }, effective (what is in effect for you, with the connections for admins) and usage (the budget\'s current period). effective.source: whose connection is in effect (project, organization, instance); on the organization\'s, enabled and budget do not apply. ' +
      'The value is the settings keys; keys left out keep their value, knowledge merges one level. Project admins change connection, roles, knowledge and privateMedia; enabled, models and budget need an instance admin (403 otherwise). ' +
      'ALWAYS dryRun first (400 invalid_ai_settings with details.field and a hint; returns preview and changed); check a new model set with test_ai before saving it' },
  'ai.personas': { read: '/ai/personas', merge: '/ai/personas', module: 'ai', dryRun: true, group: 'ai', about: PERSONAS_ABOUT('this project') },
  notificationPauses: notificationPauses('', 'admin.integrations'),
  // TES-388: the Meta app token for Instagram and Facebook embeds (write-only).
  embeds: { read: '/embed/settings', merge: '/embed/settings', dryRun: true, group: 'settings',
    about: 'social embeds: { metaToken } sets or removes (null) the Meta app token Instagram and Facebook embeds use ("<app id>|<client token>" of a Meta app with oEmbed Read, or an access token); stored encrypted and never returned. ' +
      'Reading shows which token is used (meta.project, meta.instance, meta.effective: project, env, instance or none) with its last four characters' },
  // TES-430: an instance admin turns the backups of one project off.
  backups: { group: 'instance',
    get: async (c) => {
      const o = await callApi(c.env.app, instanceAs(c.env, true), { method: 'GET', path: '/v1/instance/backups/overview' })
      const all = ((o.groups ?? []) as Obj[]).flatMap((x) => (x.projects ?? []) as Obj[])
      return all.find((p) => p.id === c.pid) ?? { id: c.pid, enabled: true }
    },
    set: (c, value) => callApi(c.env.app, instanceAs(c.env), { method: 'PUT', path: `/v1/instance/backups/projects/${encodeURIComponent(c.pid!)}`, body: { enabled: value.enabled, ...(value.reason !== undefined ? { reason: value.reason } : {}) } }),
    about: 'the project\'s backups switch (instance admins only): { enabled, reason? }. While off, manual and scheduled snapshots are refused (403 project_backups_disabled) and schedules skip their slots; safety snapshots and the server backups still include the project. ' +
      'Reading shows its targets, schedules, snapshots and status. Snapshots and schedules themselves: create_snapshot, list_snapshots, call_api' },
  // TES-700: client details.
  clientDetails: { read: '/client-details', merge: '/client-details', dryRun: true, group: 'settings', about: CLIENT_DETAILS_ABOUT },
  // TES-561: Settings › Preview links.
  previewLinks: { read: '/preview-links/settings', merge: '/preview-links/settings', dryRun: true, group: 'settings',
    about: 'preview links (TES-561): links that show a draft or a release to someone without an account, on a read-only page of this server. ' +
      'Value: { share: "nobody" | "editors" | "admins" (default "editors": everyone with preview:share; "admins": project admins only; "nobody": no new links, and existing links do not open; widening it waits for a person\'s approval), defaultExpiryDays: 1–365 (default 7; how long a new link is valid when its creator names no expiry), maxExpiryDays: 1–365 (default 30; the longest a link may be valid, counted from when it is made or changed; links that exist keep their expiry), ' +
      'releases: true | false (default true; false: only single documents are shared, and links of releases stop opening), retentionDays (default 30; days an expired or revoked link stays in the lists before it is deleted; read only here: set it in section retention, key previewLinks) }; ' +
      'keys left out keep their value, null takes the default again; defaultExpiryDays cannot exceed maxExpiryDays (400 invalid_preview_link_settings). dryRun: true returns the settings after the change without saving. ' +
      'Reading returns settings (stored), effective, defaults, ranges, limits, canCopy (whether this server can show a link again) and canShare (whether you may make links now). The links themselves: create_preview_link, list_preview_links, update_preview_link, revoke_preview_links' },
  // 0.99 (TES-557): Settings › Feeds (the feeds module).
  feeds: { read: '/feeds', merge: '/feeds', module: 'feeds', dryRun: true, group: 'settings',
    about: 'RSS, Atom and JSON feeds of the website: { types: { <type>: { enabled, limit (1–100, default 20), fullContent (the full text as HTML), title, description } }, formats: [rss, atom, json], limit, fullContent, title, description (the site-wide feed), siteFeed (default true), terms (a feed per taxonomy term), authors (a feed per author), ' +
      'hub (a WebSub hub URL; null turns WebSub off), servedFrom: "website" (default: self links on the website, which proxies or rewrites to Separe) | "separe", sites: [{ site, enabled, servedFrom, title, description, types }] (per-site overrides; the list replaces) }; null clears a key. ' +
      'Opt-in: a type has a feed only when switched on here or by options.feed in the schema. Precedence: the site entry, then these settings, then options.feed, then the defaults; options.feed: false (409 feed_locked) and private types (409 feed_private_type) never get one, nor types without a permalink (409 feed_no_urls). ' +
      'Reading returns types (each with enabled, source, unavailable and reason), sites (each with its feed URLs per format: url is the self link, website and separe both forms) and websub (hub, sent, failed, lastError). The feeds themselves: GET /p/<project>/v1/feeds/<dataset> (call_api). ' +
      'Custom feeds (one type exported as XML, JSON or CSV): custom: { "<name>": { type, fields: [{ name (element, key or column; "a/b" nests, "@x" is an XML attribute), path (a field path: title, price.amount, gallery[], author->name, _id, _url, _published) | value (fixed text), html? }], formats?: [xml, json, csv], title?, description?, limit? (1–10,000, default 1,000), enabled?, xml?: { root, item, namespaces, attributes }, csv?: { delimiter, listSeparator, bom } } }; ' +
      'a feed of the schema (options.customFeeds) takes only enabled, title, description, limit, formats here; sites[].custom: { "<name>": { enabled, title, description, limit } }. An unknown path is 400 invalid_feed_settings (the hint lists the type\'s paths). ' +
      'dryRun returns customPreview: the first 5 items of each custom feed you send, as JSON items and as each format\'s body. Reading returns customFeeds: { feeds (each with its URLs per site and language: /feeds/<name>.<ext>), types (each with the paths it offers) }' },
  twoFactor: { read: '/two-factor', merge: '/two-factor', dryRun: true, group: 'settings', about: TWO_FACTOR_ABOUT('the project', '"owner", "admin", "developer", "editor", "contributor", "viewer", or a custom role id or name') }, // TES-835
  brand: { dryRun: true, group: 'settings', about: BRAND_ABOUT('the project'), // TES-830
    get: async (c) => (await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: c.base })).brand,
    set: async (c, value, _mode, extra) => {
      const r = await callApi<Obj>(c.env.app, c.as(), { method: 'PATCH', path: c.base, body: { settings: brandValue(value), ...extra } })
      if (extra.dryRun) return { dryRun: true, brand: { name: r.project?.settings?.brand?.name ?? null } }
      return (await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: c.base })).brand
    } },
}

const ORGANIZATION: Record<string, Section> = {
  notificationPauses: notificationPauses('', 'organizations'),
  // 0.22 (TES-333): the transport of every project on provider "inherit" and of the organization's invitations.
  email: { read: '/email', merge: '/email', dryRun: true, confirm: true, group: 'organizations', in: emailBody,
    about: `the organization's email transport (administrators only), used by its projects on provider "inherit" and its invitations: ${TRANSPORT}. ` +
      'SMTP hosts must be public (422 email_host_blocked). 409 organization_email_locked while the server turns organization transports off (instance section email, organizations: false); back to the server\'s transport: call_api DELETE /v1/organizations/<id>/email' },
  activity: { read: '/activity/settings', merge: '/activity/settings', group: 'organizations', out: (r) => r.settings ?? r,
    about: 'the organization\'s activity log: { retentionDays, archiveEnabled, archiveMonths, categories } (within the instance limits)' },
  // TES-517 (B12): the same value shape as the instance sections "modules" and "plugins": { "<name>": true | false }.
  modules: { group: 'organizations',
    get: async (c) => { const r = await callApi(c.env.app, c.as(true), { method: 'GET', path: c.base }); return { modules: r.modules, stored: r.organization?.settings?.modules ?? {} } },
    set: (c, value) => callApi(c.env.app, c.as(), { method: 'PATCH', path: `${c.base}/modules`, body: { modules: value } }),
    about: `modules the organization turns off for its projects: { "<module>": false } (${MODULES.join(', ')}); true or null inherits the server's setting again. An organization cannot turn on a module the server keeps off. Reading lists every module with the level that decided (source: default, instance, organization)` },
  // TES-864: reading only; the keys and connections are a person's (agent boundaries, 'ai-providers').
  ai: { read: '/ai', merge: '/ai', module: 'ai', dryRun: true, confirm: true, group: 'organizations',
    about: 'the organization\'s AI connections (administrators): settings shaped like the instance section "ai", which keys are set (never the values), the chain in effect, problem and projects [{ id, name, connection, source }]. Its projects without models of their own use it before the server\'s; the organization pays. Set in the Studio only (Organization settings › AI); test_ai { scope: "organization" } checks it' },
  'ai.personas': { read: '/ai/personas', merge: '/ai/personas', module: 'ai', dryRun: true, confirm: true, group: 'organizations', about: PERSONAS_ABOUT('the organization (its projects inherit them)') },
  // TES-700: client details, for the organization's projects.
  clientDetails: { read: '/client-details', merge: '/client-details', dryRun: true, group: 'organizations', about: CLIENT_DETAILS_ABOUT },
  // TES-677: the same value shape as the instance and project sections "plugins".
  plugins: { group: 'organizations',
    get: async (c) => { const r = await callApi(c.env.app, c.as(true), { method: 'GET', path: c.base }); return { stored: r.organization?.settings?.plugins ?? {} } },
    set: (c, value) => callApi(c.env.app, c.as(), { method: 'PATCH', path: `${c.base}/plugins`, body: { plugins: value } }),
    about: 'plugins the organization turns off for its projects: { "<plugin>": false }; true or null inherits the server\'s setting again (list_plugin_catalog lists the installed plugins). The answer lists every plugin with the level that decided' },
  approvals: { read: '/approval-rules', replace: '/approval-rules', dryRun: true, confirm: true, group: 'organizations', out: approvalsOut, about: APPROVALS_ABOUT('the organization') }, // TES-890
  twoFactor: { read: '/two-factor', merge: '/two-factor', dryRun: true, confirm: true, group: 'organizations', about: TWO_FACTOR_ABOUT('the organization (administrators only)', '"administrator", "developer", "member"') }, // TES-835
  // TES-582: read only for agents: a person sets it up in the Studio.
  sso: { read: '/sso', group: 'organizations', about: 'single sign-on of the organization with its own identity provider (administrators), read only: ' +
    'configured, enabled, required, live (issuer, client id; the secret only as set), domains (each with verified and the TXT record), test (the last test sign-in), steps and next (what is done and what comes next), requireMissing (why it cannot be required yet), warnings, people. ' +
    'Setting it up, testing, turning it on or off and requiring it is a person\'s, in the Studio (Organization settings › Single sign-on). Locked out: separe-server organizations sso off <organization> on the server' },
  brand: { group: 'organizations', about: `${BRAND_ABOUT('the organization (administrators change it)')}; its projects fall back to it`, // TES-830
    get: async (c) => (await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: c.base })).organization?.brand,
    set: async (c, value) => (await callApi<Obj>(c.env.app, c.as(), { method: 'PATCH', path: c.base, body: { settings: brandValue(value) } })).organization?.brand },
  // TES-817 (K3): the organization dashboard's definition, on the dashboard route (its administrators).
  dashboard: { dryRun: true, group: 'organizations',
    get: (c) => callApi(c.env.app, c.as(true), { method: 'GET', path: orgDashboard(c) }),
    set: (c, value, _mode, extra) => value.sections === null
      ? callApi(c.env.app, c.as(), { method: 'DELETE', path: orgDashboard(c), query: extra.dryRun ? { dryRun: '1' } : undefined })
      : callApi(c.env.app, c.as(), { method: 'PUT', path: orgDashboard(c), body: { ...value, ...extra } }),
    about: 'the organization dashboard (administrators), shaped like the project section "dashboard"; tab roles: developer, member; { sections: null } resets. Widgets: call_api GET /v1/dashboards/organization/<id>/catalog' },
}

/** Instance modules: { "<module>": true | false } changes those modules; mode "replace" stores exactly the given map. */
async function setInstanceModules(c: Ctx, value: Obj, mode: 'merge' | 'replace') {
  return callApi(c.env.app, c.as(), { method: 'PATCH', path: '/v1/instance/modules', body: { modules: await switchMap(c, value, mode, '/v1/instance/modules') } })
}
/** TES-677: the switches of a plugins answer (instance or project): each plugin with its state, and what the level stored. */
const pluginSwitches = (r: Obj) => ({ plugins: ((r.plugins ?? []) as Obj[]).map((x) => ({ name: x.name, title: x.title, enabled: x.enabled, source: x.source })), stored: r.stored ?? {}, ...(r.dryRun ? { dryRun: true } : {}), ...(r.changed ? { changed: r.changed } : {}) })
/** A switch map to send: mode "replace" stores exactly `value` (every stored name it leaves out goes back to the default). */
async function switchMap(c: Ctx, value: Obj, mode: 'merge' | 'replace', read: string): Promise<Obj> {
  if (mode !== 'replace') return value
  const cur = await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: read })
  return { ...Object.fromEntries(Object.keys((cur.stored ?? {}) as Obj).map((k) => [k, null])), ...value }
}
const loggingView = async (c: Ctx) => ({ activity: (await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: '/v1/instance/activity/settings' })).settings, ...(await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: '/v1/instance/logging' })) })

/** TOOL-4: the cors section's value: the origins and their credentials flag (the route's ids stay internal). */
const corsView = (r: Obj) => ({ origins: (r.origins ?? []).map((o: Obj) => ({ origin: o.origin, allowCredentials: !!o.allowCredentials })) })
async function setCors(c: Ctx, value: Obj, mode: 'merge' | 'replace', extra: Obj) {
  const list = value?.origins
  if (!Array.isArray(list) || list.some((o: unknown) => !isObj(o) || typeof (o as Obj).origin !== 'string')) throw new SepareError(400, 'invalid_settings', 'cors needs { origins: [{ origin, allowCredentials? }] }', { hint: 'For example { "origins": [{ "origin": "https://www.example.com" }] }' })
  const want = new Map(list.map((o: Obj) => [String(o.origin).replace(/\/$/, ''), !!o.allowCredentials]))
  const cur = ((await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: `${c.base}/cors` })).origins ?? []) as Obj[]
  const remove = cur.filter((o) => (mode === 'replace' && !want.has(o.origin)) || (want.has(o.origin) && want.get(o.origin) !== !!o.allowCredentials))
  const add = [...want].filter(([origin, cred]) => !cur.some((o) => o.origin === origin && !!o.allowCredentials === cred)).map(([origin, allowCredentials]) => ({ origin, allowCredentials }))
  if (extra.dryRun) return { dryRun: true, add, remove: remove.map((o) => ({ origin: o.origin, allowCredentials: !!o.allowCredentials })) }
  for (const o of remove) await callApi(c.env.app, c.as(), { method: 'DELETE', path: `${c.base}/cors/${encodeURIComponent(o.id)}` })
  for (const o of add) await callApi(c.env.app, c.as(), { method: 'POST', path: `${c.base}/cors`, body: o })
  return corsView(await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: `${c.base}/cors` }))
}

/** TES-627: the instance "ai" section with the OTLP trace export (its own route) under traceExport. */
const instanceAiView = async (c: Ctx) => ({ ...(await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: '/v1/instance/ai' })), traceExport: await callApi<Obj>(c.env.app, c.as(true), { method: 'GET', path: '/v1/instance/ai/telemetry' }) })
async function setInstanceAi(c: Ctx, value: Obj, mode: 'merge' | 'replace', extra: Obj) {
  if (mode === 'replace') throw new SepareError(400, 'replace_unsupported', 'The ai section is changed by merging', { hint: 'Use mode "merge" and send every key you want to set (null clears one)' })
  const { traceExport, ...llm } = value
  if (traceExport !== undefined && !isObj(traceExport)) throw new SepareError(400, 'bad_request', 'traceExport must be an object', { hint: 'Send { traceExport: { enabled, endpoint, serviceName, headers } } or { traceExport: { test: true } }' })
  const out: Obj = {}
  if (Object.keys(llm).length || traceExport === undefined) Object.assign(out, await callApi<Obj>(c.env.app, c.as(), { method: 'PATCH', path: '/v1/instance/ai', body: { ...llm, ...extra } }))
  if (traceExport) {
    const { test, ...trace } = traceExport
    if (test === true) out.traceExportTest = await callApi(c.env.app, c.as(), { method: 'POST', path: '/v1/instance/ai/telemetry/test', body: {} })
    if (Object.keys(trace).length) out.traceExport = await callApi(c.env.app, c.as(), { method: 'PUT', path: '/v1/instance/ai/telemetry', body: { ...trace, ...extra } })
  }
  return out
}

const INSTANCE: Record<string, Section> = {
  notificationPauses: notificationPauses('/v1/instance', 'instance'),
  'ai.personas': { read: '/v1/instance/ai/personas', merge: '/v1/instance/ai/personas', module: 'ai', dryRun: true, confirm: true, group: 'instance', about: PERSONAS_ABOUT('the server (every project and the assistant outside projects)') },
  ai: { module: 'ai', dryRun: true, confirm: true, group: 'instance', get: instanceAiView, set: setInstanceAi,
    about: 'the server\'s LLM (agent actions, AI automation steps, AI translation, plugins). Reading: source (stored; default = none), settings.providers, settings.models (the default chain: main first, then fallbacks), settings.purposes (a chain per purpose; a purpose left out uses the default chain), which keys are set (never the values), the chain in effect and effective.purposes (what each purpose uses). ' +
      'Value: providers ([{ id, kind: anthropic | openai | openrouter | ollama | ollama-cloud | openai-compatible, baseUrl? (required for openai-compatible), effort? (Anthropic), headers?: [names] }], replaces the list; [] turns AI off), models ([{ provider: <id>, model, vision?: true | false | null, priceInput?, priceOutput? }], main first, replaces the list) and secrets ({ <provider id>: { apiKey, headers: { <name>: <value> } } }; null removes one), ' +
      'e.g. { providers: [{ id: "anthropic", kind: "anthropic" }], models: [{ provider: "anthropic", model: "claude-sonnet-5-5" }], secrets: { anthropic: { apiKey: "<key>" } } }. ' +
      'A model per purpose: purposes ({ assistant?: [models], translation?: [models] }, the same entries as models, each naming an existing provider id; a list replaces that purpose\'s chain, null clears it; 422 invalid_llm_settings for an unknown purpose or provider). assistant is the Studio AI assistant, translation is translation jobs with the llm provider; agent actions, automation AI steps and plugins use the default chain. ' +
      'A project with its own models (the project "ai" section) uses those for everything; an organization\'s connection comes before the server\'s. ' +
      'ALWAYS send dryRun: true with verify: true in the value first (one tiny call per model, purpose chains too; 422 llm_test_failed with each result in details), then confirm: true; it applies at once. list_ai_models finds model ids. ' +
      'traceExport: the optional export of the AI log as OpenTelemetry traces (OTLP/HTTP JSON, GenAI conventions; off by default; no prompts or answers are sent). Reading shows traceExport.settings { enabled, endpoint, serviceName, headers (names only) } and traceExport.state (the last export: when, ok, HTTP status, error, exported and dropped counts). ' +
      'Value: traceExport: { enabled, endpoint (the collector\'s OTLP/HTTP traces URL, e.g. https://otel.example.com/v1/traces; private addresses only when the server allows them), serviceName (default separe), headers: { "<name>": "<value>" | null } (e.g. Authorization; write-only) }; turning it on starts at that moment, new AI calls go out every 15 seconds, one span each, without content. ' +
      'traceExport: { test: true } sends one test span and reports the answer (traceExportTest). A value with only traceExport leaves the LLM settings alone' },
  email: { read: '/v1/instance/email', merge: '/v1/instance/email', dryRun: true, confirm: true, group: 'instance', in: emailBody,
    about: `how the server sends account emails (invitations, password resets) and the mail of every project on "Server default": ${TRANSPORT}; also kind capture (dev inbox) or log. ` +
      'organizations: false makes every organization use this transport (their own ones are kept but not used; 409 organization_email_locked for changes), true allows them again. ' +
      'Reading: source (stored, default), the settings, organizations, which credentials are set, the transport in effect and the last 24 hours by status' },
  sessions: { read: '/v1/instance/sessions', merge: '/v1/instance/sessions', dryRun: true, confirm: true, group: 'instance',
    about: 'how long Studio sign-ins last: { idleMinutes (5–43200, default 720: a session without "Remember me" ends after this long without activity), rememberDays (1–365, default 30, sliding), maxDays (1–365, default 90: every session ends this long after sign-in) }; null returns a value to its default; ' +
      'neither timeout may exceed maxDays (422 invalid_session_settings). New limits apply to existing sessions at once (shortening can sign people out). Tokens and agent credentials never expire with inactivity. ' +
      'stepUpMinutes (0 or 5–480, default 60): how long "Don\'t ask again" in the Studio\'s "Confirm it\'s you" dialog keeps a person\'s session confirmed after they enter their password or a two-factor code (only that session; changes of passwords, two-factor authentication, email addresses, sign-in methods, instance admin rights, instance-wide credentials and the backup secret key always ask). 0 turns the choice off and ends every running one; a lower value shortens them. ' +
      'Raising it in the Studio asks the person to confirm; an agent may change it (agents never confirm, so it changes nothing for them)' },
  // TES-537: Server admin › Sign-in methods. People only use a link; agents only read and change which methods are on.
  signin: { read: '/v1/instance/sign-in-methods', merge: '/v1/instance/sign-in-methods', dryRun: true, confirm: true, group: 'instance', in: (v) => ({ methods: v.methods ?? v }),
    about: 'how people sign in to the Studio: { methods: { password: true | false, magic_link: true | false } } (or the methods object alone). password is email and password (off: stored passwords are kept but unusable, password resets are refused); magic_link is a sign-in link by email (off by default, for the whole server). ' +
      'Reading lists each method with enabled, configured, usable and problem (for example no email transport), the email status, and passwordOff.checks: what turning password sign-in off needs (the magic link on, a transport that delivers, a delivered test email after the last change to the email settings, and a verified address of the instance admin the credential acts for). ' +
      'A change that would lock people out is refused with 409 sign_in_lockout and the failed checks in details; dryRun: true runs the same checks without saving. The way back is always the CLI on the server: separe-server instance on password. Agents never ask for or use a sign-in link' },
  logging: { group: 'instance', confirm: true, get: loggingView,
    set: async (c, value) => {
      if (value.activity === undefined && value.limits === undefined) throw new SepareError(400, 'bad_request', 'value needs activity, limits or both', { hint: 'get_settings { scope: "instance", section: "logging" } shows the current values' })
      if (value.limits !== undefined) await callApi(c.env.app, c.as(), { method: 'PUT', path: '/v1/instance/logging', body: value.limits })
      if (value.activity !== undefined) await callApi(c.env.app, c.as(), { method: 'PATCH', path: '/v1/instance/activity/settings', body: value.activity })
      return loggingView(c)
    },
    about: 'what the server records: { activity: { retentionDays, archiveEnabled, archiveMonths, categories } (the instance\'s own activity log; merged, null clears a key), ' +
      'limits: { activity: { maxRetentionDays, requiredCategories, agentReads, exports }, analytics: { maxRetentionDays, maxLogGb, logParams } } (the ceiling for every project and organization; the whole object, null resets every limit) }. ' +
      'Lowering a limit applies at once: stored project settings above it are read as the limit. IP addresses are not set here: they follow section clientDetails' },
  // DUP-1 (0.121): the settings only; the status (runs, targets, space, warnings) is get_server_backups.
  backups: { read: '/v1/instance/backups', merge: '/v1/instance/backups/settings', group: 'instance', out: (r) => r?.settings ?? r,
    about: 'server backups: { frequency: off | hourly | every6h | every12h | daily | weekly, time ("HH:MM" UTC), weekday (0 = Sunday), retention: { keepLast, keepDaily, keepWeekly, keepMonthly } (preview_server_backup_retention shows what the next prune deletes), media, s3Media: auto | manifest | copy (auto, the default: a full copy of the files when the S3 endpoint is on this server or its private network, a list of the objects otherwise), ' +
      'compression and projectCompression: auto | zstd | gzip | none, encrypt (needs a passphrase, which only a person sets), includeSecretKey, notify, diskWarnPercent, localEnabled }; only the keys sent change (400 invalid_backup_settings with a hint). ' +
      'Reading returns these settings; the backup status (runs, targets, free space, warnings) is get_server_backups. One project\'s switch: scope "project", section "backups"' },
  modules: { read: '/v1/instance/modules', group: 'instance', set: setInstanceModules,
    about: `which modules are on for the whole server (${MODULES.join(', ')}; a name with a dot is a part that is off with its module; plugins: section "plugins"): { "<module>": true | false } changes those modules, null puts one back to its default (${DEFAULT_ON.join(', ')} on, the others off); mode "replace" stores exactly the given map. The magic link is switched in section "signin" only (400 here). ` +
      'Reading lists every module with what it adds, what keeps working while it is off (whenOff: tell the person before turning one off) and the level that decided (source); stored is what the server saved' },
  // TES-677: Server admin › Modules & plugins › Plugins.
  plugins: { group: 'plugins.config',
    get: async (c) => pluginSwitches(await callApi(c.env.app, c.as(true), { method: 'GET', path: '/v1/instance/plugins' })),
    set: async (c, value, mode) => pluginSwitches(await callApi(c.env.app, c.as(), { method: 'PATCH', path: '/v1/instance/plugins', body: { plugins: await switchMap(c, value, mode, '/v1/instance/plugins') } })),
    about: 'which installed plugins (and parts, "<plugin>.<part>") are on for the whole server: { "<plugin>": true | false }; plugins left out keep their state, null puts one back to its default (on); mode "replace" stores exactly the given map. ' +
      'While a plugin is off for the server it has no routes, MCP tools, hooks, schema types or Studio module in any project. list_plugin_catalog shows what is installed and the permissions and hosts each plugin uses: tell the person before turning on a plugin that calls out. ' +
      'Reading lists every installed plugin with enabled and source, and stored (what the server saved). Installing: call_api POST /v1/instance/plugins/<name>/install; options: update_plugin_settings { scope: "instance" }' },
  // TES-700: Server admin › Client details (the module's own settings; its switch is section "modules").
  clientDetails: { read: '/v1/instance/client-details', merge: '/v1/instance/client-details', dryRun: true, confirm: true, group: 'instance', about: CLIENT_DETAILS_ABOUT },
  // TES-655: Server admin › Site address › Address search.
  geocode: { read: '/v1/instance/geocode', merge: '/v1/instance/geocode', dryRun: true, group: 'instance',
    about: 'the address search of map fields (GET /v1/geocode, geocode_address): { enabled: true | false (false answers 503 geocode_disabled), url: a Nominatim-compatible search URL, or null for the public OpenStreetMap Nominatim }. ' +
      'A private address (a self-hosted Nominatim on the local network) works only where the operator allows private networks. Reading returns settings, effective (the URL in use) and default' },
  embeds: { read: '/v1/instance/embed/settings', merge: '/v1/instance/embed/settings', dryRun: true, group: 'instance',
    about: 'the default Meta app token for Instagram and Facebook embeds of every project: { metaToken } (null removes it)' },
  // TES-767: the security log behind Server admin › Live traffic.
  security: { read: '/v1/instance/security/settings', merge: '/v1/instance/security/settings', dryRun: true, group: 'instance', out: (r) => r.settings,
    about: 'the security log (Studio only, reads too): { retentionDays: 1-90 (default 7; events keep full client addresses, deleted hourly after that), reverseDns: true | false (default true: look up host names of client addresses, cached an hour), traffic: true | false (default true: with the firewall module on, record firewall decisions, probes, refused requests and bans), alerts: true | false (default true: tell administrators about many failed sign-ins), alertMinutes: 5-60 (default 10), alertServerFailures: 5-10000 (default 30), alertAccountFailures: 3-1000 (default 15) }; null puts a value back to its default' },
  // TES-765: Server admin › Site address › Search engines.
  searchEngines: { read: '/v1/instance/search-engines', merge: '/v1/instance/search-engines', dryRun: true, group: 'instance',
    about: 'search engines and this server: the administration (Studio, APIs, MCP, OAuth, sign-in) is always noindex and disallowed in robots.txt; public images, thumbs and share cards are indexable, public files noindex, all crawlable for link previews. ' +
      '{ hideMedia: false (default) | true (images, thumbs and share cards get noindex too) }. Reading returns settings, paths (what each kind answers) and robotsTxt' },
  approvals: { read: '/v1/instance/approval-rules', replace: '/v1/instance/approval-rules', dryRun: true, confirm: true, group: 'instance', out: approvalsOut, about: APPROVALS_ABOUT('the server') }, // TES-890
  sso: { read: '/v1/instance/sso', group: 'instance', about: 'the single sign-on connections of every organization, read only: organization, issuer, domains, enabled, required, reach ("organization": what people open after signing in with it ends at that organization; "server": everything they may open), warnings. A person changes the reach in Server admin › Sign-in methods' }, // TES-582
  twoFactor: { read: '/v1/instance/two-factor', merge: '/v1/instance/two-factor', dryRun: true, confirm: true, group: 'instance', about: TWO_FACTOR_ABOUT('the whole server', '"admin" (instance admins)') }, // TES-835
}

const SCOPES: Record<Scope, Record<string, Section>> = { project: PROJECT, organization: ORGANIZATION, instance: INSTANCE }
/** TES-894: every section, for the startup check of their tiers (src/server/http.ts). */
export const settingsSections = (): { scope: string; section: string }[] => Object.entries(SCOPES).flatMap(([scope, list]) => Object.keys(list).map((section) => ({ scope, section })))
/** get_settings without a section: a section up to this many characters of JSON comes whole, a larger one as its keys. */
const SUMMARY_SECTION_CHARS = 2_000
const ALL_NAMES = [...new Set(Object.values(SCOPES).flatMap((s) => Object.keys(s)))]
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
/** CON-7 (0.121): the sections of each scope, from SCOPES (a hand-written list drifted); module sections are marked. */
export const SECTION_LIST = (Object.entries(SCOPES) as [Scope, Record<string, Section>][]).map(([scope, all]) => {
  const names = Object.keys(all)
  const plain = names.filter((n) => !all[n].module), optional = names.filter((n) => all[n].module)
  return `scope "${scope}"${scope === 'project' ? ' (default)' : scope === 'instance' ? ' (instance admins)' : ''}: ${plain.join(', ')}${optional.length ? `; with their module on: ${optional.join(', ')}` : ''}.`
}).join(' ')
/** The policy group of a call (the scope and section decide; unknown ones fail in the tool itself). */
const groupOf = (a: Obj, fallback: string) => SCOPES[(a.scope as Scope) ?? 'project']?.[String(a.section)]?.group ?? (a.scope === 'instance' ? 'instance' : a.scope === 'organization' ? 'organizations' : fallback)

/** The sections of a scope that exist now (sections of optional modules only while the module is on). */
function sectionsOf(env: ScopeEnv, scope: Scope): string[] {
  const all = SCOPES[scope]
  return Object.keys(all).filter((n) => { const m = all[n].module; return !m || moduleEnabled(env.app, m, scope === 'project' ? env.project?.id : undefined) })
}
function section(env: ScopeEnv, scope: Scope, name: unknown): Section {
  const n = String(name ?? '')
  if (!sectionsOf(env, scope).includes(n)) {
    const elsewhere = (Object.keys(SCOPES) as Scope[]).filter((s) => s !== scope && sectionsOf(env, s).includes(n))
    throw new SepareError(400, 'unknown_section', `Unknown settings section "${n}" in scope "${scope}"`, { details: { scope, sections: sectionsOf(env, scope) },
      hint: `Sections of scope ${scope}: ${sectionsOf(env, scope).join(', ')}${elsewhere.length ? `; "${n}" exists in scope ${elsewhere.join(' and ')}` : ''}${n === 'firewall' ? '; the firewall is Studio only (agent boundaries)' : ''}` })
  }
  return SCOPES[scope][n]
}
function ctxOf(env: ScopeEnv, scope: Scope, a: Obj, s?: Section): Ctx {
  if (scope === 'project') {
    const { project, access } = projectOf(env)
    return { env, scope, base: `/v1/projects/${project.id}`, pid: project.id, as: () => (s?.admin ? adminAs(env) : access.principal) }
  }
  if (scope === 'organization') return { env, scope, base: `/v1/organizations/${encodeURIComponent(organizationIdOf(env, a))}`, as: () => organizationAs(env) }
  return { env, scope, base: '', as: (read) => instanceAs(env, read) }
}
async function readSection(c: Ctx, s: Section): Promise<unknown> {
  if (s.get) return s.get(c)
  const r = await callApi(c.env.app, c.as(true), { method: 'GET', path: c.base + s.read! })
  return s.out ? s.out(r) : r
}

function getSettingsTool(env: ScopeEnv): ScopedTool {
  return {
    name: 'get_settings', toolset: 'content', title: 'Get settings', group: 'content.read', perm: 'content:read', annotations: ANN.read,
    description: `Settings by section. ${SECTION_LIST} ` +
      'No section: all you may read (larger ones as keys only). about: true returns the manual: read it before writing. No secrets.',
    inputSchema: toolHelpers.obj({ scope: scopeProp(['project', 'organization', 'instance'], 'Whose settings'), section: { type: 'string', enum: ALL_NAMES }, about: bool('The manual instead'), organizationId: organizationIdProp }),
    policyFor: (a) => (a.scope === 'instance' || a.scope === 'organization' ? { group: groupOf(a, 'content.read'), readOnly: true } : undefined),
    run: async (a) => {
      const scope = scopeOf(env, a)
      if (a.about) {
        const names = a.section ? (section(env, scope, a.section), [String(a.section)]) : sectionsOf(env, scope)
        return { scope, rule: 'update_settings { scope, section, value }: mode "merge" (default) changes only the keys you send (nested objects merge, null clears a key, lists replace); mode "replace" sets the whole section where the section has one.',
          sections: Object.fromEntries(names.map((n) => { const s = SCOPES[scope][n]; return [n, { about: s.about, ...(s.dryRun ? { dryRun: true } : {}), ...(s.confirm ? { confirm: true } : {}), ...(s.merge === undefined && s.replace === undefined && !s.set ? { readOnly: true } : {}) }] })) }
      }
      if (a.section) { const s = section(env, scope, a.section); return readSection(ctxOf(env, scope, a, s), s) }
      // 0.121: every section in one answer was about 30,000 tokens on the demo (feeds alone 19,000): small sections come
      // whole, larger ones as their keys and size, read with { section }.
      const out: Obj = {}
      const larger: string[] = []
      for (const n of sectionsOf(env, scope)) {
        const s = SCOPES[scope][n]
        try {
          const v = await readSection(ctxOf(env, scope, a, s), s)
          const chars = JSON.stringify(v ?? null).length
          if (chars <= SUMMARY_SECTION_CHARS) out[n] = v
          else { out[n] = { omitted: true, chars, keys: isObj(v) ? Object.keys(v) : undefined }; larger.push(n) }
        } catch (e) { out[n] = { error: (e as SepareError).code ?? 'error' } }
      }
      return larger.length ? { ...out, hint: `Larger sections are left out: get_settings { section: "${larger[0]}" }${larger.length > 1 ? ` (also ${larger.slice(1).join(', ')})` : ''} returns one in full` } : out
    },
  }
}

function updateSettingsTool(env: ScopeEnv): ScopedTool {
  return {
    name: 'update_settings', toolset: 'admin', title: 'Change settings', group: 'settings', perm: 'admin', annotations: ANN.update,
    covers: ['POST /v1/projects/:pid/cors', 'DELETE /v1/projects/:pid/cors/:id', 'PUT /v1/instance/logging', 'PATCH /v1/instance/activity/settings', 'DELETE /v1/dashboards/:scope/:id/definition', 'PUT /v1/dashboards/:scope/:id/owner'],
    description: 'Change one settings section (those of get_settings) of the project (default), its organization or the instance. Read get_settings { scope, section, about: true } first (the section\'s keys and rules). ' +
      'One rule everywhere: mode "merge" (default) changes only the keys you send (nested objects merge, null clears a key, lists replace); mode "replace" sets the whole section. ' +
      'Organization and instance transports (ai, email, sessions, signin, twoFactor, logging) need confirm: true. ' +
      'Modules and plugins switch the same way at every scope: section "modules" or "plugins" with { "<name>": true | false }; each waits for a person\'s approval. Brand, AI keys, email transport, personas and sign-in: Studio only.',
    inputSchema: toolHelpers.obj({ scope: scopeProp(['project', 'organization', 'instance'], 'Whose settings'), section: { type: 'string', enum: ALL_NAMES }, value: { type: 'object', description: 'The settings to set (get_settings { section, about: true } describes them)' },
      mode: { type: 'string', enum: ['merge', 'replace'] }, dryRun: bool('Preview without saving (sections that support it)'), force: bool('Remove languages or sites that are still used, accept URL conflicts, turn off a plugin whose types are used'),
      organizationId: organizationIdProp, confirm: toolHelpers.confirm }, ['section', 'value']),
    // Secrets inside the value are kept out of the activity log and approval summaries.
    sensitiveArgs: ['value.apiKey', 'value.password', 'value.serverToken', 'value.secretAccessKey', 'value.secrets', 'value.metaToken', 'value.assistant', 'value.traceExport'],
    // The policy judges each call by the group of its section (firewall, email, analytics, the instance and organizations have their own).
    policyFor: (a) => ({ group: groupOf(a, 'settings'), readOnly: false }),
    confirmFor: (a) => { try { return !!SCOPES[scopeOf(env, a)][String(a.section)]?.confirm } catch { return false } },
    run: async (a) => {
      const scope = scopeOf(env, a)
      const s = section(env, scope, a.section)
      if (!isObj(a.value)) throw new SepareError(400, 'bad_request', 'value must be an object')
      const mode: 'merge' | 'replace' = a.mode === 'replace' ? 'replace' : 'merge'
      if (a.dryRun && !s.dryRun) throw new SepareError(400, 'dry_run_unsupported', `The ${a.section} section has no dry run`, { hint: 'Read it with get_settings, then send the change without dryRun' })
      const extra = { ...(a.dryRun ? { dryRun: true } : {}), ...(a.force ? { force: true } : {}) }
      const c = ctxOf(env, scope, a, s)
      if (s.set) return s.set(c, a.value, mode, extra)
      if (s.merge === undefined && s.replace === undefined) throw new SepareError(400, 'read_only_section', `The ${a.section} section is read-only here`, { hint: s.about })
      const value = s.in ? s.in(a.value) : a.value
      let call: { method: Method; path: string; body: Obj }
      if (mode === 'replace') {
        if (s.replace === undefined) throw new SepareError(400, 'replace_unsupported', `The ${a.section} section is changed by merging`, { hint: 'Use mode "merge" and send every key you want to set (null clears one)' })
        call = { method: 'PUT', path: c.base + s.replace, body: { ...a.value, ...extra } }
      } else if (s.merge !== undefined) {
        call = { method: 'PATCH', path: c.base + s.merge, body: { ...value, ...extra } }
      } else {
        const cur = (await readSection(c, s)) as Obj
        call = { method: 'PUT', path: c.base + s.replace!, body: { ...cur, ...a.value, ...extra } }
      }
      const r = await callApi(c.env.app, c.as(), call)
      return a.dryRun ? r : (s.out ? s.out(r) : r)
    },
  }
}

/** TES-835: email the people without two-factor authentication of a project, an organization or the server. */
registerScopedTools((env) => [getSettingsTool(env), updateSettingsTool(env)])

registerToolProvider((tc): Tool[] => {
  const p = (path: string) => `/v1/projects/${tc.project.id}${path}`
  return [
    // ---------------------------------------------------------------- schema
    // 2026-11-22: plugin blocks and sections reach the editor once a field lists them; the schema stays the project's.
    // A live schema change like upsert_type: destructiveHint, so the autonomy floor holds it for a person at every level.
    apiTool(tc, { name: 'add_field_member', toolset: 'schema', title: 'Add a block or section type to a field', group: 'schema', perm: 'schema:write', ann: 'destructive',
      description: 'Let an array field accept one more object type: a plugin\'s block or section (get_schema marks plugin types "[plugin <name>; in <type.field>, …]") or one of the project\'s own object types. ' +
        'A rich-text field (with a "block" member) then offers it in its insert menu; a page builder offers it in the section picker with the type\'s preview image, variants and presets. ' +
        'Appends { "type": member } to the field\'s "of" and saves the type like upsert_type. Adding a type the field already lists changes nothing (already: true). ' +
        'Run with dryRun: true first and show the user the change. While the schema is managed in code (owner "code"), the dry run returns the line to add in separe.config.ts (code) and the write answers 409 schema_managed_in_code. ' +
        'Errors: 404 not_found (type, field or member type; the hint lists the array fields that fit), 400 field_not_array, 409 plugin_type (a plugin\'s own type cannot be edited), 409 member_name_conflict (an inline member of the field already uses that name), 409 schema_type_changed (with ifVersion).',
      props: { type: str('The type that owns the field, e.g. "page"'), field: str('The array field, e.g. "sections" or "body"; a field inside an object is a dot path, e.g. "hero.links"'),
        member: str('The object type to add, e.g. "pricingTable"'), dryRun: bool('Only report the change'),
        ifVersion: { type: 'integer', description: 'The schema version you read the type at (get_schema). When someone changed the type since, the call answers 409 schema_type_changed instead of overwriting their change' } }, required: ['type', 'field', 'member'],
      call: (a) => ({ method: 'POST', path: p(`/schema/types/${encodeURIComponent(String(a.type))}/members`), body: { field: a.field, member: a.member, dryRun: a.dryRun, ...(a.ifVersion !== undefined && a.ifVersion !== null ? { ifVersion: a.ifVersion } : {}) } }) }),
    apiTool(tc, { name: 'set_schema_owner', toolset: 'schema', title: 'Set schema owner', group: 'admin.schema', perm: 'admin', ann: 'update', confirm: true,
      description: 'Who owns the schema and the Structure: "code" (the default: the site\'s separe.config.ts, deployed with `separe schema deploy`; live writes are refused) or "live" ' +
        '(the Studio, upsert_type, delete_type and update_structure edit it; for projects without a repository). Only take over to "live" when the user explicitly asks and there is no repo schema: ' +
        'a later deploy from code needs --takeover and replaces the live schema. Run with dryRun: true first and show the user the note.',
      props: { owner: str('"code" or "live"', { enum: ['code', 'live'] }), dryRun: bool('Only report what would change') }, required: ['owner'],
      call: (a) => ({ method: 'PUT', path: p('/schema/owner'), body: { owner: a.owner, dryRun: a.dryRun } }) }),
    apiTool(tc, { name: 'rename_field', toolset: 'schema', title: 'Rename a field', group: 'schema', perm: 'admin', ann: 'destructive', confirm: true,
      description: 'Rename a field of a type in the schema and in every document (a snapshot is taken first). dryRun reports how many documents change. `source` is a field name or a path into groups and lists: "seo.title" (a field of a group), "steps[].title" (a field of each list item), "sections[hero].title" (a list with several item types). ' +
        '`type` may be a reusable group (an object type): the values move in every document type that uses or includes it (the result lists them in `sites`). What points at the field by name follows it (preview, orderings, a slug\'s source, conditions, the featured image, publishing dates). A new name that is already in use is refused (409 conflict): a rename never merges two fields. ' +
        'While the schema is managed in code, rename the field in code and pass schema: false to move only the values.',
      props: { type: str('Type name (a document type, or a reusable group)'), source: str('Current field name or path, e.g. "subtitle", "seo.title", "steps[].title"'), target: str('New field name'), datasets: { type: 'array', items: { type: 'string' } }, schema: bool('Also change the schema (default true)'), dryRun: bool('Only report') }, required: ['type', 'source', 'target'],
      call: ({ source, target, ...a }) => ({ method: 'POST', path: p('/migrate/rename-field'), body: { ...a, from: source, to: target } }) }),
    // TES-535: project settings as code.
    apiTool(tc, { name: 'import_project_settings', toolset: 'admin', title: 'Apply a settings file', group: 'settings', perm: 'admin', ann: 'update',
      description: 'Apply a settings file (from call_api GET /v1/projects/<project>/settings-file, possibly of another project) to this project. Always call with dryRun: true first: it answers changes [{ section, path, action, from, to }] and refuses the whole file '
        + 'with 422 invalid_settings_file listing every problem (unknown keys, secrets, unknown plugins or datasets, invalid values) before anything is written. Then show the changes to the user and call again with confirm: true. '
        + 'It merges: keys the file leaves out stay, null clears one; plugins, roles and webhooks are matched by name, forms by type and views by dataset and id, and created or updated, never deleted. A webhook new to this project needs a url in the file (URLs are never exported). A form must exist here already (its fields are schema). Admins only.',
      props: { file: { type: 'object', description: 'The settings file: { format: "separe-project-settings", version: 1, settings, plugins, roles, webhooks, forms?, ai?, retention?, views? }' }, dryRun: bool('Only report what would change') }, required: ['file'],
      confirm: true, // CON-4 (0.121): dryRun is opt-in everywhere; applying needs confirm: true
      call: (a) => ({ method: 'PUT', path: p('/settings-file'), body: a.file, query: { dryRun: a.dryRun === true ? 'true' : undefined } }) }),
  ]
})
