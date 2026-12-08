// WS-A: MCP tools contributed by plugins enabled in the token's project (see src/plugins/runtime.ts).
// 2026-11-17: the plugin settings screens (src/plugins/settings-api.ts) for agents. TES-637: one read and one write path
// for plugin options, by scope: the project's pages (Settings › Plugin settings) and the instance pages (Server admin ›
// Plugin settings: the manifest's instanceOnlyOptions: keys, providers, server limits). TES-677: on and off is
// update_settings section "plugins" at every scope (src/mcp/tools/settings.ts).
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { str, bool, enc } from './_api.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs, type ScopeEnv, type ScopedTool } from './_scope.ts'
import type { Principal } from '../../auth/permissions.ts'

// WS-O: plugin tools form their own policy group; 0.17, TES-713: each plugin's tools are the toolset named after it (?toolsets=core,seo).
registerToolProvider((tc) => tc.app.plugins.tools(tc.project, tc.access, () => tc.digest).map((t) => ({ ...t, group: 'plugins.tools', toolset: t.plugin })))

const SCOPES = ['project', 'instance'] as const
/** Where a settings call goes: the project's routes as the caller, or the instance routes as the instance admin. */
function target(env: ScopeEnv, a: { scope?: unknown }): { base: string; list: string; as: Principal } {
  if (scopeOf(env, a, SCOPES) === 'instance') return { base: '/v1/instance', list: '/v1/instance/plugin-settings', as: instanceAs(env) }
  const { project, access } = projectOf(env)
  return { base: `/v1/projects/${project.id}`, list: `/v1/projects/${project.id}/plugin-settings`, as: access.principal }
}

/** 0.121: the Studio's display fields (icons as data URLs, component names) are left out of what agents read. */
const STUDIO_ONLY = ['icon', 'iconUrl', 'component', 'preview', 'empty']
const lean = (o: unknown) => {
  if (!o || typeof o !== 'object') return o
  const out = { ...(o as Record<string, unknown>) }
  for (const k of STUDIO_ONLY) delete out[k]
  return out
}
type PageRow = Record<string, unknown>
/** 0.121 (SIZE-8): a field as a line of the page: name, type, title, the allowed values and the names of nested fields. */
const compactField = (f: Record<string, any>): Record<string, unknown> => ({
  name: f.name, type: f.type, ...(f.title ? { title: f.title } : {}), ...(f.perSite ? { perSite: true } : {}),
  ...(Array.isArray(f.options?.list) ? { values: f.options.list.map((o: any) => (o && typeof o === 'object' ? o.value : o)) } : {}),
  ...(Array.isArray(f.fields) ? { fields: f.fields.map((x: any) => x.name) } : {}),
  ...(Array.isArray(f.of) ? { of: f.of.map((x: any) => x.name ?? x.type) } : {}),
})
const forAgents = (r: unknown, detail = true) => {
  const v = r as { plugins?: { pages?: PageRow[] }[]; plugin?: unknown; page?: unknown; pages?: PageRow[]; schema?: Record<string, any>[] }
  if (Array.isArray(v?.plugins)) return { ...v, plugins: v.plugins.map((p) => ({ ...(lean(p) as object), pages: (p.pages ?? []).map(lean) })) }
  return { ...v, ...(v?.plugin ? { plugin: lean(v.plugin) } : {}), ...(v?.page ? { page: lean(v.page) } : {}), ...(Array.isArray(v?.pages) ? { pages: v.pages.map(lean) } : {}),
    ...(!detail && Array.isArray(v?.schema) ? { schema: v.schema.map(compactField) } : {}) }
}

function pluginSettingsTools(env: ScopeEnv): ScopedTool[] {
  return [
    {
      name: 'get_plugin_settings', toolset: 'admin', title: 'Plugin settings', group: 'plugins.config', perm: 'content:read', annotations: { title: 'Plugin settings', ...ANN.read },
      description: 'The settings pages of plugins. scope "project" (default): the pages of the plugins that are on in this project (Settings › Plugin settings in the Studio). ' +
        'scope "instance" (instance admins): the instance pages of the plugins that are on for the server (Server admin › Plugin settings): the options only the server sets (the manifest\'s instanceOnlyOptions: keys, providers, server limits). ' +
        'Without plugin: each plugin with its pages (id, title, description). With plugin (and section: a page id, default the first page): that page\'s fields (schema: one line per field; detail: true for the full field definitions), the values in effect (secrets are never returned: secrets.<name> says whether one is set and where), ' +
        'overridden (keys this level sets), inherited (what a key falls back to when this level resets it: the server\'s separe.config entry, else the default; inheritedFrom says which) and, on instance pages, locked (keys the server\'s separe.config sets). ' +
        'A project page with "tool" is edited in that plugin tool of the Studio (people use the tool; you read and change it here like any page). plugin.about says what the plugin does and where its results show; each field\'s options carry hints people see (unit, recommended, details, effect, list or suggestions). ' +
        'Change a page with update_plugin_settings. 409 plugin_not_active while the plugin is off there; 404 plugin_settings_page_not_found lists the pages of the scope.',
      inputSchema: toolHelpers.obj({ scope: scopeProp(SCOPES, 'Whose settings'), plugin: str('Plugin name (omit to list the plugins with settings pages)'), section: str('The settings page: its id (default: the plugin\'s first page of the scope)'),
        detail: bool('The full schema of the page\'s fields (descriptions, hints, nested fields); default: one line per field') }),
      run: async (a) => {
        const t = target(env, a)
        if (!a.plugin) return forAgents(await callApi(env.app, t.as, { method: 'GET', path: t.list }))
        let page = a.section as string | undefined
        if (!page) {
          const list = await callApi(env.app, t.as, { method: 'GET', path: t.list }) as { plugins: { name: string; pages: { id: string }[] }[] }
          page = list.plugins.find((p) => p.name === a.plugin)?.pages[0]?.id ?? 'general'
        }
        return forAgents(await callApi(env.app, t.as, { method: 'GET', path: `${t.base}/plugins/${enc(a.plugin)}/settings/${enc(page)}` }), a.detail === true)
      },
    },
    {
      name: 'update_plugin_settings', toolset: 'admin', egress: true, title: 'Change plugin settings', group: 'plugins.config', perm: 'admin', confirm: true, sensitiveArgs: ['values'],
      annotations: { title: 'Change plugin settings', ...ANN.update },
      description: 'Change one settings page of a plugin: scope "project" (default; project admins) or "instance" (instance admins: the options only the server sets, such as providers, API keys and server limits). The one write path for plugin options. ' +
        'Patch semantics: only the keys you send change, and only keys on that page (get_plugin_settings { scope, plugin, section } lists them); a value sets it at this level, null removes it so the inherited value applies again (the server\'s separe.config entry, else the default). ' +
        'Secret options: a string sets this level\'s own secret, null removes it, a left-out key keeps it; secrets are sealed with SEPARE_SECRET_KEY, never returned and kept out of the activity log. ' +
        'Project pages: perSite options travel in "sites": [{ "site": "<site id>", "<option>": value }] (an empty value uses the project-wide one). Instance pages: keys the server\'s separe.config sets cannot change (422 plugin_option_set_by_config). ' +
        'The plugin must be on there (409 plugin_not_active; turn it on with update_settings { scope, section: "plugins", value: { "<plugin>": true } }). Validation errors answer 422 invalid_options with details per key. ALWAYS call with dryRun: true first, then confirm: true.',
      inputSchema: toolHelpers.obj({
        scope: scopeProp(SCOPES, 'Whose settings'), plugin: str('Plugin name'), section: str('The settings page: its id (get_plugin_settings lists them)'),
        values: { type: 'object', description: 'Keys of the page to change, e.g. { "wordsPerMinute": 230, "fields": null }' },
        dryRun: bool('Validate without saving'),
      }, ['plugin', 'section', 'values']),
      run: async (a) => {
        const t = target(env, a)
        return forAgents(await callApi(env.app, t.as, { method: 'PUT', path: `${t.base}/plugins/${enc(a.plugin)}/settings/${enc(a.section)}`, body: { values: a.values, dryRun: a.dryRun === true } }))
      },
    },
  ]
}

registerScopedTools((env) => pluginSettingsTools(env))

registerToolProvider((tc): Tool[] => {
  return [
    // TES-534: plugins' background jobs (ctx.jobs) for project admins.
  ]
})
