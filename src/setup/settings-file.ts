// TES-535: project settings as code. One reviewable JSON file with a project's setup: its settings (sites, languages,
// modules, media, cache, preview, …), the project options of its plugins, its custom roles and its webhooks. Never a
// secret: secret settings, plugin secrets, webhook secrets and headers are left out, and so are webhook URLs (a deploy
// hook's URL is its key). An agency pulls one client's setup and pushes it to another project.
// TES-531: also the form settings (settings.forms, edited per form), the AI settings (never a key: those live in the
// instance's connections), data retention (the values of Settings › Data retention) and the shared saved views of each
// dataset (personal views stay their owner's). The AI log retention is in `retention`, not in `ai`.
// TES-551: `ai.instructions`, the project's own instructions (levels project, dataset and agent), matched by level,
// dataset or agent and slug; and `ai.agents`, the built-in agents' name and switch (TES-819: digest while its module is on).
// TES-847: `notifications`, the project's notification channels and rules, matched by name; a channel's secrets only as
// environment references (src/notifications/settings-file.ts).
//
//   GET /v1/projects/:pid/settings-file                  the file (admin)
//   PUT /v1/projects/:pid/settings-file?dryRun=true      what a push would change, every problem at once (admin)
//   PUT /v1/projects/:pid/settings-file                  push: validated first, then applied through the usual routes
//
// Push merges, like PATCH /v1/projects/:pid: a key the file leaves out stays as it is, `null` clears one, arrays
// replace. Plugins, roles and webhooks are matched by name (webhooks by name and dataset) and created or updated; push
// never deletes one. The writes go through the same routes as the Studio and the API (in-process, as the caller), so
// their validation, permissions and audit entries apply.
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { parseWriteScope } from '../auth/write-scope.ts' // TES-583
import type { Project, ProjectSettings, Webhook } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { projectRoles, type PortableRole } from '../dataops/core.ts'
import { callApi } from '../mcp/dispatch.ts'
import { pageWrites } from '../plugins/settings-api.ts'
import { pageFields } from '../plugins/settings.ts'
import { anyPartOn } from '../plugins/parts.ts'
import { readSwitchMap } from '../lib/switches.ts'
import { addedEnvRefs, deepMergeSettingsPatch, isInstanceAdminPrincipal, prepareSettingsPatch } from '../content/project-settings.ts'
import { settingsKey, settingsKeys } from '../content/settings-keys.ts' // TES-894
import { normalizeI18n } from '../i18n/permalinks.ts'
import { unassignedDocuments } from '../content/site-assign.ts'
import { planSiteChange } from '../content/site-changes.ts'
import { checkTimeZone } from './project.ts'
import { updateI18n } from '../server/routes/routes.ts'
import { checkEvents, checkHookFields, checkHookQuery, checkHookUrl } from '../server/routes/projects.ts'
import { checkDebounce } from '../webhooks/presets.ts'
import { moduleEnabled, moduleEnabledWith } from '../modules.ts' // TES-531
import { ViewService } from '../views/service.ts'
import { datasetScope } from '../views/store.ts'
import { VIEW_LIMITS } from '../views/types.ts'
import type { NotificationsSection } from '../notifications/settings-file.ts' // TES-847
import { ENV_REF, deepMerge, fail, fileSections, keysOf, mergeChanges, moduleOff, patchOf, pathOf, same, sorted, withoutSecrets, type Mods, type PlanOut, type SettingsChange, type SettingsFileSection, type SettingsPlan, type SettingsProblem } from './settings-file-section.ts' // TES-894

export const SETTINGS_FILE_FORMAT = 'separe-project-settings'
export const SETTINGS_FILE_VERSION = 1

/** Retention values are set on Data retention (PATCH …/retention), not in settings: the file's "retention" section. */
const RETENTION: Record<string, string[]> = { analytics: ['retentionDays'], activity: ['retentionDays'], history: ['retention', 'days', 'keepLast'] }
const topKeys = () => ['format', 'version', 'project', 'settings', 'plugins', 'roles', 'webhooks', ...fileSections().map((s) => s.key)]
const PLUGIN_KEYS = ['enabled', 'parts', 'options']
const ROLE_KEYS = ['name', 'description', 'permissions', 'datasets', 'types', 'writeScope']
const WEBHOOK_KEYS = ['name', 'dataset', 'url', 'host', 'events', 'filter', 'projection', 'includePrivate', 'debounceSeconds', 'enabled']
/** TES-531: the values of Data retention, as PATCH /v1/projects/:pid/retention takes them. */
const RETENTION_FILE_KEYS = ['activity', 'analytics', 'email', 'ai', 'history', 'historyKeepLast'] as const
/** TES-531: what a saved view's entry holds besides its definition (the view service checks the definition). */
const VIEW_PLACE_KEYS = ['dataset', 'id']
/** Saved-view fields that are the server's, not the definition. */
const VIEW_SERVER_KEYS = ['createdBy', 'updatedAt', 'personal', 'default']

export interface WebhookEntry {
  name: string
  dataset: string
  /** Never pulled (a deploy hook's URL is its key): null keeps the target's URL; a URL in the file sets it. */
  url: string | null
  /** The host of the URL, for reading the file; ignored by push. */
  host?: string
  events: string[]
  filter: string | null
  projection: string | null
  includePrivate: boolean
  debounceSeconds: number
  enabled: boolean
}

export interface SettingsFile {
  format: typeof SETTINGS_FILE_FORMAT
  version: number
  /** Where it was pulled from: for reading, ignored by push. */
  project?: { id: string; name: string }
  settings: Obj
  plugins: Record<string, { enabled?: boolean; /** TES-892 */ parts?: Record<string, boolean>; options?: Obj }>
  roles: PortableRole[]
  webhooks: WebhookEntry[]
  /** TES-531: the settings of each form, by form type (settings.forms). */
  forms?: Record<string, Obj>
  /** TES-531: the project's AI settings without the log retention; roles by name. Absent while the AI module is off. */
  ai?: Obj
  /** TES-531: the values of Data retention ({ activity, analytics, email, ai, history, historyKeepLast }). */
  retention?: Partial<Record<(typeof RETENTION_FILE_KEYS)[number], number | null>>
  /** TES-531: the shared saved views of each dataset, matched by dataset and id. */
  views?: Obj[]
  /** TES-847: the project's notification channels and rules, by name. Absent while the notifications module is off. */
  notifications?: NotificationsSection
}

// ------------------------------------------------------------------------------------------------- pull

/** The settings of the file: the carried keys, without retention values and without anything secret. */
function exportableSettings(s: ProjectSettings): Obj {
  const out: Obj = {}
  const src = s as unknown as Obj
  for (const { key: k, inFile } of settingsKeys()) if (inFile && src[k] !== undefined && src[k] !== null) out[k] = clone(src[k])
  for (const [k, keys] of Object.entries(RETENTION)) {
    if (!isObj(out[k])) continue
    for (const x of keys) delete (out[k] as Obj)[x]
    if (!Object.keys(out[k] as Obj).length) delete out[k]
  }
  // CDN purge headers may carry credentials whatever their names: only environment references travel. The generic
  // provider's URL may carry a key (like a webhook URL): it is not pulled, and a push without it keeps the project's.
  const purge = isObj(out.cache) ? (out.cache as Obj).purge : undefined
  if (isObj(purge)) delete purge.url
  if (isObj(purge) && isObj(purge.headers)) {
    const refs = Object.fromEntries(Object.entries(purge.headers).filter(([, x]) => typeof x === 'string' && ENV_REF.test(x)))
    if (Object.keys(refs).length) purge.headers = refs; else delete purge.headers
  }
  return withoutSecrets(out)
}

/** A plugin's project settings without its secret options (they live in plugin_secrets and never travel). */
function exportablePlugins(app: App, project: Project): SettingsFile['plugins'] {
  const out: SettingsFile['plugins'] = {}
  const all = isObj(project.settings.plugins) ? project.settings.plugins : {}
  for (const [name, v] of Object.entries(all).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isObj(v)) continue
    const lp = app.plugins.plugins.get(name)
    const secret = new Set([...(lp?.secrets ?? []), ...(lp ? app.plugins.instanceOnly(lp) : [])])
    const entry: SettingsFile['plugins'][string] = {}
    if (typeof v.enabled === 'boolean') entry.enabled = v.enabled
    const parts = readSwitchMap(v.parts)
    if (parts && Object.keys(parts).length) entry.parts = parts
    if (isObj(v.options)) {
      const options = Object.fromEntries(Object.entries(v.options).filter(([k]) => !secret.has(k)))
      if (Object.keys(options).length) entry.options = clone(options)
    }
    if (Object.keys(entry).length) out[name] = entry
  }
  return out
}

function exportableHook(app: App, projectId: string, h: Webhook): WebhookEntry {
  let host: string | undefined
  try { host = new URL(h.url).host } catch { /* stored URLs parse; keep it out otherwise */ }
  const ds = app.admin.datasets(projectId).find((d) => d.id === h.datasetId)
  return { name: h.name, dataset: ds?.name ?? h.datasetId, url: null, ...(host ? { host } : {}), events: [...h.events], filter: h.filter ?? null, projection: h.projection ?? null,
    includePrivate: !!h.includePrivate, debounceSeconds: h.debounceSeconds ?? 0, enabled: h.enabled }
}

/** TES-531: Data retention as this caller sees it (the items of GET …/retention); null when it cannot be read. */
async function retentionItems(app: App, projectId: string, principal: Principal | undefined): Promise<Obj[] | null> {
  if (!principal) return null
  try { return ((await callApi(app, principal, { method: 'GET', path: `/v1/projects/${encodeURIComponent(projectId)}/retention` })) as { items: Obj[] }).items } catch { return null }
}
function retentionValues(items: Obj[]): NonNullable<SettingsFile['retention']> {
  const out: Obj = {}
  for (const it of items) {
    if ((RETENTION_FILE_KEYS as readonly unknown[]).includes(it.id)) out[it.id as string] = it.days ?? null
    if (it.id === 'history' && isObj(it.keepLast)) out.historyKeepLast = it.keepLast.value
  }
  return out as NonNullable<SettingsFile['retention']>
}

/** TES-531: the shared saved views of every dataset (personal views stay their owner's), in tab order. */
function exportableViews(app: App, projectId: string): Obj[] {
  const svc = new ViewService(app)
  const out: Obj[] = []
  for (const ds of [...app.admin.datasets(projectId)].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const v of svc.store.list('documents', datasetScope(ds.id), null)) {
      const view = svc.toView({ ...v, type: v.type ?? '', layout: v.layout } as never) as unknown as Obj
      out.push({ dataset: ds.name, ...Object.fromEntries(Object.entries(view).filter(([k]) => !VIEW_SERVER_KEYS.includes(k))) })
    }
  }
  return out
}
/** A view entry's definition: what PUT /v1/views/documents/:id takes. */
const viewDefinition = (v: Obj): Obj => Object.fromEntries(Object.entries(v).filter(([k]) => !VIEW_PLACE_KEYS.includes(k) && !VIEW_SERVER_KEYS.includes(k)))

/** The settings file of a project (GET …/settings-file). `principal` reads Data retention as that caller. */
export async function exportSettingsFile(app: App, projectId: string, principal?: Principal): Promise<SettingsFile> {
  const project = app.project(projectId)
  const more: Obj = {}
  for (const s of fileSections()) {
    const v = await s.export(app, projectId, principal)
    if (v !== null) more[s.key] = sorted(v)
  }
  return {
    format: SETTINGS_FILE_FORMAT, version: SETTINGS_FILE_VERSION,
    project: { id: project.id, name: project.name }, // no time stamp: pulling twice gives the same file (a clean git diff)
    settings: sorted(exportableSettings(project.settings)),
    plugins: sorted(exportablePlugins(app, project)),
    roles: projectRoles(app, projectId).sort((a, b) => a.name.localeCompare(b.name)),
    webhooks: app.admin.hooks(projectId).map((h) => exportableHook(app, projectId, h)).sort((a, b) => a.dataset.localeCompare(b.dataset) || a.name.localeCompare(b.name)),
    ...more,
  }
}

// ------------------------------------------------------------------------------------------------- plan

/**
 * Check a settings file against a project: the file's shape (unknown keys are refused), what a push would change and
 * whether each change would be accepted. Nothing is written.
 */
export async function planSettingsFile(app: App, projectId: string, file: unknown, principal?: Principal): Promise<SettingsPlan> {
  const problems: SettingsProblem[] = []
  const warnings: string[] = []
  const changes: SettingsChange[] = []
  const steps: SettingsPlan['steps'] = []
  const base = `/v1/projects/${encodeURIComponent(projectId)}`
  if (!isObj(file)) throw new SepareError(400, 'invalid_settings_file', 'The settings file must be a JSON object', { hint: 'Pull one first: separe pull settings (GET /v1/projects/<project>/settings-file)' })
  keysOf(file, topKeys(), '', problems, `Top-level keys: ${topKeys().join(', ')}`)
  if (file.format !== SETTINGS_FILE_FORMAT) problems.push({ path: 'format', code: 'invalid', message: `format must be "${SETTINGS_FILE_FORMAT}"`, hint: 'Pull a settings file: separe pull settings' })
  if (file.version !== SETTINGS_FILE_VERSION) problems.push({ path: 'version', code: 'invalid', message: `version must be ${SETTINGS_FILE_VERSION}`, hint: 'This server reads version 1 settings files' })
  for (const k of ['settings', 'plugins', ...fileSections().filter((s) => s.is === 'object').map((s) => s.key)]) if (file[k] !== undefined && !isObj(file[k])) problems.push({ path: k, code: 'invalid', message: `${k} must be an object` })
  for (const k of ['roles', 'webhooks', ...fileSections().filter((s) => s.is === 'array').map((s) => s.key)]) if (file[k] !== undefined && !Array.isArray(file[k])) problems.push({ path: k, code: 'invalid', message: `${k} must be an array` })
  if (problems.length) return { changes, problems, warnings, steps }
  const project = app.project(projectId)

  // ---- settings
  const want = clone((file.settings ?? {}) as Obj)
  // Ids of another project mean nothing here: alert webhooks that are not this project's are dropped, with a warning.
  const alerts = isObj(want.analytics) ? (want.analytics as Obj).alerts : undefined
  if (isObj(alerts) && Array.isArray(alerts.webhooks)) {
    const ours = new Set(app.admin.hooks(projectId).map((x) => x.id))
    const gone = alerts.webhooks.filter((x) => !ours.has(x as string))
    if (gone.length) {
      alerts.webhooks = alerts.webhooks.filter((x) => ours.has(x as string))
      warnings.push(`settings.analytics.alerts.webhooks: dropped ${gone.length} id(s) that are not webhooks of this project (${gone.join(', ')}); add this project's webhook ids after the push`)
    }
  }
  for (const k of Object.keys(want)) {
    const known = settingsKey(k)
    if (known?.notInFile) problems.push({ path: `settings.${k}`, code: 'unknown_key', message: `settings.${k} is not part of a settings file`, hint: known.notInFile })
    else if (!known?.inFile) problems.push({ path: `settings.${k}`, code: 'unknown_key', message: `Unknown setting "${k}"`, hint: `Settings in the file: ${settingsKeys().filter((x) => x.inFile).map((x) => x.key).join(', ')}` })
  }
  for (const [k, keys] of Object.entries(RETENTION)) {
    for (const x of keys) if (isObj(want[k]) && x in (want[k] as Obj)) problems.push({ path: `settings.${k}.${x}`, code: 'unknown_key', message: `settings.${k}.${x} is a retention value`, hint: `Set it on Data retention: PATCH /v1/projects/<project>/retention (MCP update_settings { section: "retention" })` })
  }
  // Secrets never travel: a secret-looking key in the file is refused rather than stored.
  const clean = withoutSecrets(want)
  const purgeHeaders = isObj(want.cache) && isObj((want.cache as Obj).purge) ? ((want.cache as Obj).purge as Obj).headers : undefined
  const plainHeader = isObj(purgeHeaders) && Object.values(purgeHeaders).some((x) => x !== null && !(typeof x === 'string' && ENV_REF.test(x)))
  if (!same(clean, want) || plainHeader) problems.push({ path: 'settings', code: 'secret_in_file', message: 'The file holds a secret setting (a key such as secret, token, apiKey or password, or a CDN purge header that is not an env: reference)', hint: 'Remove it from the file, or use an environment reference such as "env:CF_PURGE_TOKEN"; set secrets in the Studio or with PATCH /v1/projects/<project>. Secrets never go into a settings file' })
  if (!problems.length) {
    const leaf: { parts: string[]; from: unknown; to: unknown }[] = []
    mergeChanges(exportableSettings(project.settings), want, [], leaf)
    for (const c of leaf) changes.push({ section: 'settings', path: `settings.${pathOf(c.parts)}`, action: c.to === null ? 'clear' : 'set', from: c.from, to: c.to })
    if (leaf.length) {
      const patch = patchOf(leaf)
      // The same checks as PATCH /v1/projects/:pid (which runs them again on push).
      try {
        if (typeof patch.timeZone === 'string') checkTimeZone(patch.timeZone)
        const { i18n: nextI18n, ...merged } = deepMergeSettingsPatch(project.settings, patch) ?? {}
        // Only instance admins add env: references (the same rule as PATCH /v1/projects/:pid).
        const refs = addedEnvRefs(project.settings, { ...project.settings, ...merged })
        if (refs.length && !(principal && isInstanceAdminPrincipal(principal as never))) {
          for (const path of refs) problems.push({ path, code: 'env_reference_forbidden', message: 'Only an instance admin may set environment references', hint: 'Ask an instance admin to push the file, or remove the env: value from it' })
        }
        const prepared = prepareSettingsPatch(nextI18n ? { ...project.settings, i18n: normalizeI18n({ i18n: nextI18n }) } : project.settings, merged as never)
        // TES-677: languages and sites have their own routes (PATCH /v1/projects/:pid refuses them). The languages get
        // every check of a save (languages in use, URL conflicts) here, so a refused change is a problem of the plan.
        if (nextI18n) updateI18n(app, project, { i18n: nextI18n, check: true })
        // TES-528: a push removes sites as PUT …/sites does: refused while documents list the site, and the site's own
        // singletons go to the Trash. A push has no force: removing a used site is PUT …/sites with force.
        if ('sites' in patch) {
          try {
            const sites = planSiteChange(app, principal ? app.identity.access(principal, projectId) : null, projectId, { sites: prepared.patch?.sites })
            if (sites.trashed.length) warnings.push(`settings.sites: removing ${sites.removed.map((x) => `"${x}"`).join(', ')} moves the per-site singletons ${sites.trashed.map((d) => `${d.dataset}/${d.id}`).join(', ')} to the Trash; adding the site again restores them`)
            // TES-960: a push gives no documents to a website (that is `assign` of PUT …/sites).
            const lost = unassignedDocuments(app, projectId, { sites: prepared.patch?.sites })
            if (lost) warnings.push(`settings.sites: ${lost.documents} document(s) are on none of these websites (${lost.types.map((t) => t.type).join(', ')}). Give them to one with PUT /v1/projects/<project>/sites { "sites": [ … ], "assign": { "sites": ["${prepared.patch?.sites?.[0]?.id}"] } } (MCP update_settings section "sites") instead of the push, or afterwards`)
          } catch (e) {
            if ((e as SepareError).code !== 'site_in_use') throw e
            problems.push({ path: 'settings.sites', code: 'site_in_use', message: (e as SepareError).message, hint: 'Move the documents to another site first (their _sites), or remove the site with PUT /v1/projects/<project>/sites { "sites": [ … ], "force": true } (MCP update_settings section "sites" with force), then push again' })
          }
        }
        // The modules first (the sections below may need one on), then the other settings, the languages and the sites
        // (their languages must exist first). TES-677: modules, languages and sites have their own routes.
        const { i18n: _i18n, sites: _sites, modules, ...rest } = patch
        if ('modules' in patch) {
          const changes = isObj(modules) ? modules : Object.fromEntries(Object.keys((project.settings.modules ?? {}) as Obj).map((k) => [k, null]))
          steps.push({ label: 'settings.modules', method: 'PATCH', path: `${base}/modules`, body: { modules: changes } })
        }
        if (Object.keys(rest).length) steps.push({ label: 'settings', method: 'PATCH', path: base, body: { settings: rest } })
        // PATCH …/i18n merges top-level keys: a key the file clears is sent as null.
        const cleared = Object.keys(project.settings.i18n ?? {}).filter((k) => nextI18n && !(k in nextI18n)).map((k) => [k, null])
        if (nextI18n) steps.push({ label: 'settings.i18n', method: 'PATCH', path: `${base}/i18n`, body: { i18n: { ...Object.fromEntries(cleared), ...nextI18n } } })
        if ('sites' in patch) steps.push({ label: 'settings.sites', method: 'PUT', path: `${base}/sites`, body: { sites: prepared.patch?.sites ?? [] } })
      } catch (e) { fail(problems, 'settings', e) }
    }
  }

  // ---- plugins (project options; secrets and instance-only options are not in the file)
  const current = exportablePlugins(app, project)
  for (const [name, v] of Object.entries((file.plugins ?? {}) as Obj)) {
    const at = `plugins.${name}`
    if (!isObj(v)) { problems.push({ path: at, code: 'invalid', message: `${at} must be an object { enabled?, parts?, options? }` }); continue }
    keysOf(v, PLUGIN_KEYS, at, problems, 'A plugin entry has enabled, parts and options')
    const lp = app.plugins.plugins.get(name)
    if (!lp) { problems.push({ path: at, code: 'not_found', message: `Plugin "${name}" is not installed on this server`, hint: 'Install it (Server admin › Modules & plugins), or remove it from the file' }); continue }
    if (v.enabled !== undefined && typeof v.enabled !== 'boolean') { problems.push({ path: `${at}.enabled`, code: 'invalid', message: 'enabled must be true or false' }); continue }
    const partNames = lp.parts.map((p) => p.name)
    const fileParts = isObj(v.parts) ? v.parts : {}
    if (v.parts !== undefined && (!isObj(v.parts) || Object.entries(fileParts).some(([k, x]) => !partNames.includes(k) || typeof x !== 'boolean'))) { problems.push({ path: `${at}.parts`, code: 'invalid', message: partNames.length ? `parts must be { "<part>": true | false } (${partNames.join(', ')})` : `Plugin "${name}" has no parts` }); continue }
    if (v.options !== undefined && !isObj(v.options)) { problems.push({ path: `${at}.options`, code: 'invalid', message: 'options must be an object' }); continue }
    const hidden = new Set([...lp.secrets, ...app.plugins.instanceOnly(lp)])
    const bad = Object.keys((v.options ?? {}) as Obj).filter((k) => hidden.has(k))
    if (bad.length) { problems.push({ path: `${at}.options`, code: 'secret_in_file', message: `${bad.join(', ')} ${bad.length > 1 ? 'are secret or server-wide options' : 'is a secret or server-wide option'}`, hint: 'Remove it from the file: secrets are set in Settings › Plugin settings, server-wide options in Server admin › Modules & plugins' }); continue }
    const cur = current[name] ?? {}
    // Image options that name an asset this project does not have (another project's) are dropped, with a warning.
    const fileOptions = v.options === undefined ? undefined : withoutForeignAssets(app, projectId, clone(v.options as Obj), `${at}.options`, warnings)
    const leaf: { parts: string[]; from: unknown; to: unknown }[] = []
    if (v.enabled !== undefined && v.enabled !== cur.enabled) leaf.push({ parts: ['enabled'], from: cur.enabled, to: v.enabled })
    const switches: Record<string, boolean> = {}
    for (const [k, x] of Object.entries(fileParts)) if (x !== cur.parts?.[k]) { leaf.push({ parts: ['parts', k], from: cur.parts?.[k], to: x }); switches[`${name}.${k}`] = x as boolean }
    if (fileOptions !== undefined) mergeChanges(cur.options ?? {}, fileOptions, ['options'], leaf)
    if (!leaf.length) continue
    for (const c of leaf) changes.push({ section: 'plugins', path: `${at}.${pathOf(c.parts)}`, action: c.to === null ? 'clear' : 'set', from: c.from, to: c.to })
    // TES-677: the switch goes to the project's plugin switches, the options to the plugin's settings pages (each page's
    // keys of the merged set; secrets stay as they are).
    const options = fileOptions !== undefined ? deepMerge(cur.options ?? {}, fileOptions) : undefined
    if (v.enabled !== undefined && v.enabled !== cur.enabled) switches[name] = v.enabled as boolean
    const switched = Object.keys(switches).length > 0
    try {
      if (switched) app.plugins.switchProject(projectId, switches, { dryRun: true })
      if (options) app.plugins.configure(projectId, name, { options }, { dryRun: true })
    } catch (e) { fail(problems, at, e) }
    if (switched) steps.push({ label: `${at}.enabled`, method: 'PATCH', path: `${base}/plugins`, body: { plugins: switches } })
    // 0.121 (DUP-9): the options go through the plugin's settings pages, the one write path, a page at a time.
    // TES-892: the settings of a part that stays off have no page: they are left out, with a warning when the file changes them.
    const partOn = (part: string) => switches[`${name}.${part}`] ?? app.plugins.isEnabled(project, `${name}.${part}`)
    if (options) for (const p of lp.settings) {
      if (p.scope !== 'project' || anyPartOn(p.part, partOn)) continue
      const lost = pageFields(p).filter((k) => leaf.some((c) => c.parts[0] === 'options' && c.parts[1] === k))
      if (lost.length) warnings.push(`${at}.options: ${lost.join(', ')} not changed, because "${name}.${[p.part].flat()[0]}" is off in this project; turn it on and push again`)
    }
    if (options) for (const w of pageWrites(lp, options, partOn)) steps.push({ label: `${at}.options.${w.page}`, method: 'PUT', path: `${base}/plugins/${encodeURIComponent(name)}/settings/${encodeURIComponent(w.page)}`, body: { values: w.values } })
  }

  // ---- roles (by name; created or updated, never deleted)
  const roles = (file.roles ?? []) as unknown[]
  const seenRoles = new Set<string>()
  const curRoles = new Map(projectRoles(app, projectId).map((r) => [r.name, r]))
  roles.forEach((r, i) => {
    const at = `roles[${i}]`
    if (!isObj(r) || typeof r.name !== 'string' || !r.name.trim()) { problems.push({ path: at, code: 'invalid', message: 'A role needs a name' }); return }
    keysOf(r, ROLE_KEYS, at, problems, `A role has ${ROLE_KEYS.join(', ')}`)
    if (seenRoles.has(r.name)) { problems.push({ path: at, code: 'invalid', message: `The role "${r.name}" is in the file twice` }); return }
    seenRoles.add(r.name)
    const cur = curRoles.get(r.name)
    const existing = cur ? app.identity.store.roleByName(projectId, r.name) : undefined
    try { app.identity.validateRole(projectId, r as never, existing) } catch (e) { fail(problems, at, e); return }
    const label = `roles[${JSON.stringify(r.name)}]`
    if (!cur) {
      changes.push({ section: 'roles', path: label, action: 'create', to: r })
      steps.push({ label, method: 'POST', path: `${base}/roles`, body: r })
      return
    }
    const fields = ROLE_KEYS.filter((k) => k !== 'name' && k in r && !same((cur as unknown as Obj)[k], k === 'writeScope' ? parseWriteScope(r[k]) : r[k])) // TES-583: a key of the limit left out of the file is null
    if (!fields.length) return
    for (const k of fields) changes.push({ section: 'roles', path: `${label}.${k}`, action: 'update', from: (cur as unknown as Obj)[k], to: r[k] })
    steps.push({ label, method: 'PATCH', path: `${base}/roles/${encodeURIComponent(existing!.id)}`, body: Object.fromEntries(fields.map((k) => [k, r[k]])) })
  })

  // ---- webhooks (by name and dataset; created or updated, never deleted; secrets and headers never travel)
  const hooks = app.admin.hooks(projectId)
  const dsName = new Map(app.admin.datasets(projectId).map((d) => [d.id, d.name]))
  const seenHooks = new Set<string>()
  const entries = (file.webhooks ?? []) as unknown[]
  for (const [i, w] of entries.entries()) {
    const at = `webhooks[${i}]`
    if (!isObj(w) || typeof w.name !== 'string' || !w.name.trim() || typeof w.dataset !== 'string') { problems.push({ path: at, code: 'invalid', message: 'A webhook needs a name and a dataset' }); continue }
    keysOf(w, WEBHOOK_KEYS, at, problems, `A webhook has ${WEBHOOK_KEYS.join(', ')} (secrets and headers are never in the file)`)
    const key = `${w.dataset}\u0000${w.name}`
    if (seenHooks.has(key)) { problems.push({ path: at, code: 'invalid', message: `The webhook "${w.name}" of ${w.dataset} is in the file twice` }); continue }
    seenHooks.add(key)
    if (!app.admin.dataset(projectId, w.dataset)) { problems.push({ path: `${at}.dataset`, code: 'not_found', message: `Dataset "${w.dataset}" not found`, hint: 'Create the dataset first, or change the webhook\'s dataset in the file' }); continue }
    const label = `webhooks[${JSON.stringify(w.name)} in ${w.dataset}]`
    const matches = hooks.filter((h) => h.name === w.name && dsName.get(h.datasetId) === w.dataset)
    if (matches.length > 1) { problems.push({ path: at, code: 'conflict', message: `${matches.length} webhooks of ${w.dataset} are named "${w.name}"`, hint: 'Rename them so each name is unique in its dataset, then push again' }); continue }
    try {
      checkHookFields(w)
      if (w.events !== undefined && !checkEvents(w.events)) throw new SepareError(400, 'bad_request', 'events must name at least one event')
      checkHookQuery(w.filter, 'filter'); checkHookQuery(w.projection, 'projection')
      if (w.debounceSeconds !== undefined) checkDebounce(w.debounceSeconds)
      if (w.url !== undefined && w.url !== null) await checkHookUrl(app, w.url)
    } catch (e) { fail(problems, at, e); continue }
    const fields = ['url', 'events', 'filter', 'projection', 'includePrivate', 'debounceSeconds', 'enabled'] as const
    if (!matches.length) {
      if (typeof w.url !== 'string') { problems.push({ path: `${at}.url`, code: 'invalid', message: `The webhook "${w.name}" is new here and needs a url`, hint: 'Webhook URLs are not pulled (a deploy hook\'s URL is its key): write the URL into the file, or create the webhook in the Studio' }); continue }
      const body = { name: w.name, dataset: w.dataset, ...Object.fromEntries(fields.filter((k) => w[k] !== undefined).map((k) => [k, w[k]])) }
      changes.push({ section: 'webhooks', path: label, action: 'create', to: { ...body, url: '(from the file)' } })
      steps.push({ label, method: 'POST', path: `${base}/hooks`, body })
      continue
    }
    const cur = exportableHook(app, projectId, matches[0]) as unknown as Obj
    const changed = fields.filter((k) => k in w && !(k === 'url' && (w.url === null)) && (k === 'url' ? w.url !== matches[0].url : !same(cur[k], w[k])))
    if (!changed.length) continue
    for (const k of changed) changes.push({ section: 'webhooks', path: `${label}.${k}`, action: 'update', ...(k === 'url' ? { from: '(not shown)', to: '(from the file)' } : { from: cur[k], to: w[k] }) })
    steps.push({ label, method: 'PATCH', path: `${base}/hooks/${encodeURIComponent(matches[0].id)}`, body: Object.fromEntries(changed.map((k) => [k, w[k]])) })
  }
  if (!entries.length && hooks.length) warnings.push(`The file has no webhooks; the project's ${hooks.length} webhook(s) stay as they are`)

  // ---- TES-531: forms, AI, data retention and saved views
  const newRoles = new Set(roles.filter((r) => isObj(r) && typeof r.name === 'string' && !curRoles.has(r.name)).map((r) => (r as Obj).name as string))
  // The sections are planned against the modules the file leaves on: its settings step (the first step) switches them
  // before a section's own step runs.
  const fileModules = isObj(want.modules) ? want.modules : undefined
  const mods: Mods = {
    now: (m) => moduleEnabled(app, m, projectId),
    after: (m) => (fileModules ? moduleEnabledWith(app, m, projectId, { ...(isObj(project.settings.modules) ? project.settings.modules : {}), ...fileModules }) : moduleEnabled(app, m, projectId)),
  }
  for (const s of fileSections()) await s.plan({ app, projectId, value: file[s.key], base, principal, newRoles, mods, out: { changes, problems, steps } })
  return { changes, problems, warnings, steps }
}

/** Data retention: the values that differ (PATCH …/retention, checked with its dry run). */
async function planRetention(app: App, projectId: string, file: unknown, base: string, principal: Principal | undefined, mods: Mods, out: PlanOut) {
  if (file === undefined || !isObj(file)) return
  const before = out.problems.length
  keysOf(file, RETENTION_FILE_KEYS as unknown as string[], 'retention', out.problems, `Retention keys: ${RETENTION_FILE_KEYS.join(', ')} (days; "history": null keeps every revision)`)
  if (out.problems.length > before || !principal) return
  const items = await retentionItems(app, projectId, principal)
  const current = retentionValues(items ?? []) as Obj
  const body: Obj = {}
  /** Keys of a log whose module the file turns on: Data retention lists them only after the settings step. */
  const later: string[] = []
  for (const k of RETENTION_FILE_KEYS) {
    if (!(k in file) || same(current[k], file[k])) continue
    const m = RETENTION_MODULE[k]
    if (m && !mods.after(m)) { out.problems.push({ path: `retention.${k}`, ...moduleOff(m, `retention.${k}`, mods) }); continue }
    if (!(k in current)) {
      const range = m && !mods.now(m) ? RETENTION_RANGE[k] : undefined
      if (!range) { out.problems.push({ path: `retention.${k}`, code: 'retention_unavailable', message: `The ${k === 'historyKeepLast' ? 'history' : k} log is not kept in this project`, hint: 'The project does not use it (GET /v1/projects/<project>/retention lists what can be set); remove it from the file' }); continue }
      const v = file[k]
      if (typeof v !== 'number' || !Number.isInteger(v) || v < range[0] || v > range[1]) { out.problems.push({ path: `retention.${k}`, code: 'invalid_retention', message: `retention.${k}: keep between ${range[0]} and ${range[1]} days`, hint: `A whole number of days from ${range[0]} to ${range[1]}` }); continue }
      if (k === 'ai' && !(principal && isInstanceAdminPrincipal(principal as never))) { out.problems.push({ path: 'retention.ai', code: 'forbidden', message: 'Only an instance admin may change how long the AI log is kept', hint: 'Ask an instance admin to push the file, or remove retention.ai from it' }); continue }
      later.push(k)
    }
    out.changes.push({ section: 'retention', path: `retention.${k}`, action: file[k] === null ? 'clear' : 'set', from: current[k], to: file[k] })
    body[k] = file[k]
  }
  if (!Object.keys(body).length) return
  const now = Object.fromEntries(Object.entries(body).filter(([k]) => !later.includes(k)))
  if (Object.keys(now).length) {
    try { await callApi(app, principal, { method: 'PATCH', path: `${base}/retention`, body: { ...now, dryRun: true } }) } catch (e) { fail(out.problems, 'retention', e); return }
  }
  out.steps.push({ label: 'retention', method: 'PATCH', path: `${base}/retention`, body })
}
/** The module a retention key's log belongs to, and the days a log whose module is off yet may keep (as PATCH …/retention checks them). */
const RETENTION_MODULE: Partial<Record<string, 'ai' | 'analytics'>> = { ai: 'ai', analytics: 'analytics' }
const RETENTION_RANGE: Partial<Record<string, [number, number]>> = { ai: [7, 3650], analytics: [1, 90] }

/** Shared saved views, by dataset and id: created or replaced, never deleted (PUT /v1/views/documents/:id). Filter values travel as they are. */
function planViews(app: App, projectId: string, file: unknown, principal: Principal | undefined, out: PlanOut) {
  if (file === undefined || !Array.isArray(file)) return
  const svc = new ViewService(app)
  const project = app.project(projectId)
  const current = new Map(exportableViews(app, projectId).map((v) => [`${v.dataset}\u0000${v.id}`, v]))
  const access = principal ? app.identity.access(principal, projectId) : null
  const seen = new Set<string>()
  /** Shared views per dataset and type once the push is done: the stored ones plus the new ones (push deletes none). */
  const added = new Map<string, { dataset: string; type: string; at: string; n: number }>()
  file.forEach((v, i) => {
    const at = `views[${i}]`
    if (!isObj(v) || typeof v.id !== 'string' || !v.id || typeof v.dataset !== 'string') { out.problems.push({ path: at, code: 'invalid', message: 'A view needs an id and a dataset', hint: 'Pull a settings file to see the shape: { "dataset", "id", "type", "name", "kind", … }' }); return }
    const key = `${v.dataset}\u0000${v.id}`
    if (seen.has(key)) { out.problems.push({ path: at, code: 'invalid', message: `The view "${v.id}" of ${v.dataset} is in the file twice` }); return }
    seen.add(key)
    if (!app.admin.dataset(projectId, v.dataset)) { out.problems.push({ path: `${at}.dataset`, code: 'not_found', message: `Dataset "${v.dataset}" not found`, hint: 'Create the dataset first, or change the view\'s dataset in the file' }); return }
    if (v.personal === true) { out.problems.push({ path: `${at}.personal`, code: 'invalid', message: 'Personal views are not part of a settings file', hint: 'Remove the view, or save it as a shared view (leave personal out)' }); return }
    const def = viewDefinition(v)
    const existing = current.get(key)
    const was = existing ? viewDefinition(existing) : null
    if (was && same(was, { ...was, ...def })) return
    // A personal view with this id (the pusher's or someone else's) is never turned into a shared one.
    const ds = app.admin.dataset(projectId, v.dataset)!
    if (!existing && svc.store.get('documents', datasetScope(ds.id), v.id)?.owner) {
      out.problems.push({ path: `${at}.id`, code: 'conflict', message: `A personal view of ${v.dataset} has the id "${v.id}"`, hint: 'Give the shared view another id in the file, or delete the personal view first (DELETE /v1/views/documents/<id>, as its owner)' })
      return
    }
    if (!existing && typeof def.type === 'string') {
      const k = `${v.dataset}\u0000${def.type}`
      if (!added.has(k)) added.set(k, { dataset: v.dataset, type: def.type, at, n: svc.store.count('documents', datasetScope(ds.id), null, def.type) })
      added.get(k)!.n++
    }
    if (access) {
      try { svc.put({ project, ds: app.dataset(project, v.dataset), access }, v.id, { ...def, personal: false } as never, { dryRun: true }) } catch (e) { fail(out.problems, at, e); return }
    }
    const label = `views[${JSON.stringify(v.id)} in ${v.dataset}]`
    if (!was) out.changes.push({ section: 'views', path: label, action: 'create', to: def })
    else for (const k of Object.keys(def)) if (!same(was[k], def[k])) out.changes.push({ section: 'views', path: `${label}.${k}`, action: 'update', from: was[k], to: def[k] })
    out.steps.push({ label, method: 'PUT', path: `/v1/views/documents/${encodeURIComponent(v.id)}`, query: { scope: `project:${projectId}`, dataset: v.dataset }, body: { ...def, personal: false } })
  })
  // The limit holds for the whole push: each view's own check only counts what is stored now.
  for (const a of added.values()) {
    if (a.n <= VIEW_LIMITS.views) continue
    out.problems.push({ path: 'views', code: 'view_invalid', message: `${a.type} in ${a.dataset} would have ${a.n} shared views; at most ${VIEW_LIMITS.views} per type`,
      hint: `A type keeps at most ${VIEW_LIMITS.views} shared views: remove ${a.n - VIEW_LIMITS.views} new view(s) of ${a.type} from the file, or delete views it no longer uses first` })
  }
}

/** Remove values that reference an asset this project does not have ({ asset: { _ref } } anywhere), with a warning. */
function withoutForeignAssets(app: App, projectId: string, v: Obj, path: string, warnings: string[]): Obj {
  const datasets = app.admin.datasets(projectId)
  const has = (id: string) => datasets.some((d) => app.store.load(d).has(id))
  const walk = (x: unknown, at: string): unknown => {
    if (Array.isArray(x)) return x.map((y, i) => walk(y, `${at}[${i}]`)).filter((y) => y !== undefined)
    if (!isObj(x)) return x
    const ref = isObj(x.asset) && typeof x.asset._ref === 'string' ? x.asset._ref : null
    if (ref && !has(ref)) { warnings.push(`${at}: dropped the asset ${ref}, which this project does not have; choose one in its plugin settings after the push`); return undefined }
    return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y, `${at}.${k}`)]).filter(([, y]) => y !== undefined))
  }
  return walk(v, path) as Obj
}

// ------------------------------------------------------------------------------------------------- push

export interface PushResult { dryRun: boolean; project: { id: string; name: string }; changed: boolean; changes: SettingsChange[]; applied: string[]; warnings: string[] }

/**
 * Plan, and unless `dryRun`, apply: every problem is reported at once (422 invalid_settings_file) before anything is
 * written; then the steps run through the usual routes as `principal`. A step that fails stops the push; the error
 * names the steps that were saved.
 */
export async function pushSettingsFile(app: App, principal: Principal, projectId: string, file: unknown, o: { dryRun?: boolean } = {}): Promise<PushResult> {
  const plan = await planSettingsFile(app, projectId, file, principal)
  if (plan.problems.length) {
    throw new SepareError(422, 'invalid_settings_file', `The settings file has ${plan.problems.length} problem(s): ${plan.problems[0].path}: ${plan.problems[0].message}`, {
      details: { problems: plan.problems }, hint: plan.problems[0].hint ?? 'Fix the file, then check it again: separe deploy --only settings --dry-run. Nothing was changed',
    })
  }
  const project = app.project(projectId)
  const out: PushResult = { dryRun: !!o.dryRun, project: { id: project.id, name: project.name }, changed: plan.changes.length > 0, changes: plan.changes, applied: [], warnings: plan.warnings }
  if (o.dryRun) return out
  for (const s of plan.steps) {
    try {
      await callApi(app, principal, { method: s.method, path: s.path, body: s.resolve ? s.resolve(s.body) : s.body, query: s.query })
    } catch (e) {
      const x = e as SepareError
      throw new SepareError(x.status ?? 500, x.code ?? 'internal_error', `Push stopped at ${s.label}: ${x.message}`, {
        details: { applied: out.applied, failed: s.label, error: x.details }, hint: `${out.applied.length ? `Saved before it stopped: ${out.applied.join(', ')}. ` : 'Nothing was saved. '}${x.hint ?? 'Fix the file and push again'}`,
      })
    }
    out.applied.push(s.label)
  }
  return out
}

/** The core's own sections: Data retention and the shared saved views. */
export const RETENTION_FILE_SECTION: SettingsFileSection = {
  key: 'retention', is: 'object',
  async export(app, projectId, principal) { const items = await retentionItems(app, projectId, principal); return items && retentionValues(items) },
  plan: ({ app, projectId, value, base, principal, mods, out }) => planRetention(app, projectId, value, base, principal, mods, out),
}
export const VIEWS_FILE_SECTION: SettingsFileSection = {
  key: 'views', is: 'array',
  export: exportableViews,
  plan: ({ app, projectId, value, principal, out }) => planViews(app, projectId, value, principal, out),
}
