// TES-518, TES-640: dashboards for agents. get_dashboard and get_widget_data run the HTTP routes of
// src/server/routes/dashboards.ts in-process, so the routes' checks decide: the project dashboard as the credential in
// that project, an organization dashboard as its organization principal, the instance dashboard as the superadmin's
// personal agent token. Both tools only read; a project admin arranges the project dashboard with update_settings
// section "dashboard" (TES-725). TES-817: list_dashboard_templates and apply_dashboard_template start the project
// dashboard from a template built for the project's purpose (src/dashboards/templates.ts).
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
function target(env: ScopeEnv, a: { scope?: unknown; organizationId?: unknown }): { path: string; as: Principal } {
  const scope = scopeOf(env, a, SCOPES)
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
      'You see the widgets your permissions, modules and plugins allow. Read a widget\'s content with get_widget_data { widget: <id>, settings: <its settings> }. Project admins arrange the project dashboard with update_settings { section: "dashboard" }.',
    inputSchema: { type: 'object', properties: { scope: scopeArg, organizationId: organizationIdProp }, additionalProperties: false },
    run: async (a) => forAgents(await run(env, a, (path) => ({ method: 'GET', path }))),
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
  const base = `/v1/dashboards/project/${enc(tc.project.id)}/templates`
  const call = (req: ApiCall) => callApi(tc.app, tc.access.principal, req)
  const template = { type: 'string', description: 'Template id: website, workspace, knowledge, leads or default (list_dashboard_templates)' }
  return [
    {
      name: 'list_dashboard_templates', toolset: 'analytics', perm: 'admin', title: 'List dashboard templates', group: 'dashboards', annotations: ann('List dashboard templates', ANN.read),
      description: 'The starting dashboards of this project (project admins): purposes { primary (website, workspace, knowledge, leads or general), purposes [{ id, score, signals }] } computed from the project\'s facts, ' +
        'and each template built for this project: { id, title, description, recommended (the primary purpose\'s; includes names the purposes stacked below it), applicable, widgets, definition { sections }, skipped [{ widget, title, reason }] (what it leaves out: a module or plugin that is off, no shared saved view) }. ' +
        'A project nobody arranged already shows its recommended template. Apply one with apply_dashboard_template.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: () => call({ method: 'GET', path: base }),
    },
    {
      name: 'apply_dashboard_template', toolset: 'analytics', perm: 'admin', title: 'Apply a dashboard template', group: 'settings', annotations: ann('Apply a dashboard template', ANN.destructive),
      description: 'Run with dryRun: true first and show the changes before you apply. Makes a template the project dashboard (mode "replace", the default: everything placed before goes) or adds its sections below the current ones (mode "append": the widgets already placed are not added again). ' +
        'Answers { dashboard, definition, template, mode, changes [{ kind: section_added | widget_added | widget_removed | …, key, widget }], skipped [{ widget, reason }] }. Project admins only. ' +
        'Errors: 404 unknown_dashboard_template, 400 template_not_applicable (it places nothing here), 409 dashboard_managed_in_code (the dashboard is deployed from separe.config.ts: get the template as code with call_api GET /v1/dashboards/project/<project>/templates/<template>/code).',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['template'],
        properties: { template, mode: { type: 'string', enum: ['replace', 'append'], description: 'replace (default) or append' }, dryRun: { type: 'boolean', description: 'Check and return the changes; save nothing' } },
      },
      run: (a) => call({ method: 'POST', path: `${base}/${enc(String(a.template))}/apply`, body: { ...(a.mode ? { mode: a.mode } : {}), ...(a.dryRun ? { dryRun: true } : {}) } }),
    },
  ]
})
