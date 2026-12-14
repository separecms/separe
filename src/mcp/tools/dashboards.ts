// TES-518, TES-640: dashboards for agents. get_dashboard and get_widget_data run the HTTP routes of
// src/server/routes/dashboards.ts in-process, so the routes' checks decide: the project dashboard as the credential in
// that project, an organization dashboard as its organization principal, the instance dashboard as the superadmin's
// personal agent token. Both tools only read; a project admin arranges the project dashboard with update_settings
// section "dashboard" (TES-725). TES-817: list_dashboard_templates and apply_dashboard_template start the project
// dashboard from a template built for the project's purpose (src/dashboards/templates.ts). TES-817 (K3): with scope
// "organization" they act on the organization dashboard (its administrators); the organization's saved templates are
// listed with saved: true (saving one: call_api POST /v1/dashboards/<scope>/<id>/templates).
import { ANN, registerToolProvider, type Tool, type ToolHints } from '../registry.ts'
import { callApi, type ApiCall } from '../dispatch.ts'
import type { Principal } from '../../auth/permissions.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs, organizationAs, organizationIdOf, organizationIdProp, type ScopeEnv, type ScopedTool } from './_scope.ts'
import { str, enc } from './_api.ts'
import { INSTANCE_DASHBOARD_ID } from '../../server/routes/dashboards.ts'

const SCOPES = ['project', 'organization', 'instance'] as const
const scopeArg = scopeProp(SCOPES, 'Which dashboard')
const datasetArg = str('Project dashboards: the dataset widget data is read from (default: the project\'s default dataset)')
const ann = (title: string, a: ToolHints) => ({ title, ...a })

/** The dashboard path of a call and the principal to run it as. */
function target(env: ScopeEnv, a: { scope?: unknown; organizationId?: unknown }, scopes: readonly ('project' | 'organization' | 'instance')[] = SCOPES): { path: string; as: Principal } {
  const scope = scopeOf(env, a, scopes)
  if (scope === 'project') { const { project, access } = projectOf(env); return { path: `/v1/dashboards/project/${enc(project.id)}`, as: access.principal } }
  if (scope === 'organization') return { path: `/v1/dashboards/organization/${enc(organizationIdOf(env, a))}`, as: organizationAs(env) }
  return { path: `/v1/dashboards/instance/${INSTANCE_DASHBOARD_ID}`, as: instanceAs(env) }
}
const run = (env: ScopeEnv, a: Record<string, unknown>, call: (path: string) => ApiCall) => { const t = target(env, a); return callApi(env.app, t.as, call(t.path)) }

/** Leave the Studio's module address out of what agents read. */
const forAgents = <T extends { widgets?: unknown[] }>(v: T) => {
  const strip = (w: unknown) => { const { studio: _s, ...rest } = w as Record<string, unknown>; return rest }
  return { ...v, ...(v.widgets ? { widgets: v.widgets.map(strip) } : {}) }
}

registerScopedTools((env): ScopedTool[] => [
  {
    name: 'get_dashboard', toolset: 'analytics', title: 'Get a dashboard', group: 'dashboards', annotations: ann('Get a dashboard', ANN.read),
    description: 'A dashboard (scope project, organization or instance) as this connection sees it: dashboard { custom (a project admin arranged it), editable }, sections [{ key, title, widgets }] and the same widgets in order as widgets, each with id, key, title, itemTitle (its own heading), description, category (technical, marketing, editorial), width (3–12 grid columns), ' +
      'plugin (null for built-in ones), data (whether get_widget_data returns more than its settings), settingsSchema (the parameters get_widget_data takes; null when none) and settings (the values the dashboard uses). ' +
      'tabs [{ key, title }] (each for some roles) and tab (the one shown). You see the widgets your permissions, modules and plugins allow. Read a widget\'s content with get_widget_data { widget: <id>, settings: <its settings> }. Project admins arrange the project dashboard with update_settings { section: "dashboard" }.',
    inputSchema: { type: 'object', properties: { scope: scopeArg, organizationId: organizationIdProp, tab: str('A tab key (tabs lists them)') }, additionalProperties: false },
    run: async (a) => forAgents(await run(env, a, (path) => ({ method: 'GET', path, query: a.tab ? { tab: String(a.tab) } : undefined }))),
  },
  {
    name: 'get_widget_data', toolset: 'analytics', untrustedOutput: true, title: 'Read a dashboard widget', group: 'dashboards', annotations: ann('Read a dashboard widget', ANN.read),
    description: 'What one dashboard widget shows, as data: the same the Studio card draws (recently edited documents, API traffic, activity, usage, …), read with your permissions. ' +
      'It uses the widget\'s default settings; settings changes them for this read (a report for another period: {"period":"30d"}, following its settingsSchema in get_dashboard). A widget without data of its own returns its configuration. ' +
      'Errors: 404 unknown_dashboard_widget, 403 dashboard_widget_hidden (you may not see it here), 400 invalid_widget_settings.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['widget'],
      properties: { scope: scopeArg, organizationId: organizationIdProp, widget: str('Widget id (get_dashboard)'), settings: { type: 'object', description: 'Settings for this read, on top of the widget\'s defaults' }, dataset: datasetArg },
    },
    // 0.121: the widget's definition is get_dashboard's; this answer names the widget and carries its data.
    run: async (a) => {
      const r = await run(env, a, (path) => ({ method: 'GET', path: `${path}/widgets/${enc(String(a.widget))}/data`, query: { dataset: a.dataset as string | undefined, settings: a.settings ? JSON.stringify(a.settings) : undefined } })) as { widget: { id: string; title: string } }
      return { ...r, widget: { id: r.widget.id, title: r.widget.title } }
    },
  },
])

// TES-817: starting dashboards by purpose. Project tools: they run the project routes as this credential, so only
// project admins list and apply templates (403 for anyone else).
registerToolProvider((tc): Tool[] => {
  const env: ScopeEnv = { app: tc.app, credential: tc.credential, project: tc.project, access: tc.access }
  const at = (a: Record<string, unknown>) => target(env, a, ['project', 'organization'])
  const call = (a: Record<string, unknown>, req: (base: string) => ApiCall) => { const t = at(a); return callApi(tc.app, t.as, req(`${t.path}/templates`)) }
  const template = { type: 'string', description: 'A template id (list_dashboard_templates)' }
  const scope = scopeProp(['project', 'organization'], 'Which dashboard')
  return [
    {
      name: 'list_dashboard_templates', toolset: 'analytics', perm: 'admin', title: 'List dashboard templates', group: 'dashboards', annotations: ann('List dashboard templates', ANN.read),
      description: 'Admins: the project\'s purposes { primary, purposes [{ id, score, signals }] } and each template built for it: { id, title, recommended, saved, applicable, definition { sections }, skipped [{ widget, reason }] }. ' +
        'Apply with apply_dashboard_template.',
      inputSchema: { type: 'object', properties: { scope }, additionalProperties: false },
      run: (a) => call(a, (path) => ({ method: 'GET', path })),
    },
    {
      name: 'apply_dashboard_template', toolset: 'analytics', perm: 'admin', title: 'Apply a dashboard template', group: 'settings', annotations: ann('Apply a dashboard template', ANN.destructive),
      description: 'Dry-run first and show the changes. Mode replace (default) makes the template the dashboard; append adds its sections below (no widget twice). Answers { definition, changes, skipped }. ' +
        'Errors: 404 unknown_dashboard_template, 400 template_not_applicable, 409 dashboard_managed_in_code (then call_api GET /v1/dashboards/project/<project>/templates/<template>/code).',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['template'],
        properties: { template, scope, mode: { type: 'string', enum: ['replace', 'append'] }, tab: str('Its tab (default the first; a new key adds one)'), dryRun: { type: 'boolean' } },
      },
      run: (a) => call(a, (path) => ({ method: 'POST', path: `${path}/${enc(String(a.template))}/apply`, body: { ...(a.mode ? { mode: a.mode } : {}), ...(a.tab ? { tab: a.tab } : {}), ...(a.dryRun ? { dryRun: true } : {}) } })),
    },
  ]
})
