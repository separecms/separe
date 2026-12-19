// TES-518, TES-640, TES-725: dashboards. The instance dashboard (the superadmin's) and each organization dashboard are
// fixed and role-aware: a viewer sees every widget of the scope their permissions, modules and plugins allow, the
// built-in ones in their order (./builtin.ts) and then the plugins' ones. A project dashboard is the same until a
// project admin arranges it: then it is the project's stored definition (./definition.ts), sections of placed widgets
// with their widths and settings, and each viewer still sees only the widgets their access allows (`visible` stays on
// the server). Only project admins change it; there are no personal layouts.
// TES-817 (K3): an organization dashboard is arranged the same way by the organization's administrators (stored in the
// organization settings; never from code), and an organization saves dashboards as templates for its projects and its
// own dashboard (./saved-templates.ts). The instance dashboard stays fixed.
//
// Routes: src/server/routes/dashboards.ts. MCP: get_dashboard, get_widget_data (src/mcp/tools/dashboards.ts) and
// update_settings section "dashboard". Docs: docs/guides/dashboards.md.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import { ROLE_PERMISSIONS, can, expand } from '../auth/permissions.ts'
import type { Dataset, Permission, Project } from '../store/types.ts'
import { callerProjectIds, orgCaller, type OrgCaller } from '../organizations/access.ts'
import { ORGANIZATION_ROLES } from '../organizations/store.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj, stableStringify } from '../lib/json.ts'
import { checkJsonSchema } from '../automations/jsonschema.ts'
import { callApi, type ApiCall } from '../mcp/dispatch.ts'
import { moduleEnabled, type ModuleName } from '../modules.ts'
import { pluginEnabled } from '../plugins/enablement.ts'
import { BUILTIN_WIDGETS } from './builtin.ts'
import type { DashboardScope, DashboardWidgetDef, WidgetAccess, WidgetContext } from './types.ts'
import {
  DASHBOARD_LIMITS, ITEM_KEY, MAIN_TAB, checkDefinitionShape, ownTabKey, dashboardOwner, invalidDashboard, layoutOf, storedDefinition, tabsOf,
  type DashboardDefinition, type DashboardItem, type DashboardLayout, type DashboardOwner, type DashboardSection, type DashboardTab, type StoredDashboard,
} from './definition.ts'
import { BUILTIN_ROLES } from '../identity/service.ts'
import { dashboardToCode } from './code.ts'
import { hasLegacyQuickLinks } from './settings.ts'
import { projectPurposes } from './purposes.ts'
import { PROJECT_TEMPLATES, appendSections, buildRecommended, buildTemplate, templateById, type TemplateFacts } from './templates.ts'
import { SavedViewStore, datasetScope } from '../views/store.ts'
import { assertRoom, checkTemplateText, notSavedHere, savedTemplateId, savedTemplatesOf, unknownSaved, SAVED_TEMPLATE_LIMIT, type SavedDashboardTemplate } from './saved-templates.ts'
import { readKnowledgeSettings } from '../knowledge/bases.ts'

/** The dashboard a request is about and who asks (resolved by the route with its access helpers). */
export interface DashboardPlace {
  scope: DashboardScope
  /** The organization or project id; null for the instance. */
  id: string | null
  principal: Principal
  /** The person looking (a user id); null for tokens that act for nobody. */
  person: string | null
  superadmin: boolean
  project?: Project
  projectAccess?: Access
  dataset?: Dataset
  organization?: OrgCaller
}

/** A widget as the catalogue returns it: the definition's facts. */
export interface WidgetOut {
  id: string; title: string; description: string; category: string; plugin: string | null
  /** The width it takes when it is added, in grid columns (3 to 12). */
  width: number
  /** May be placed more than once. */
  repeatable: boolean
  /** On the default dashboard. */
  inDefault: boolean
  /** The JSON schema of the parameters get_widget_data takes (settings); null when it takes none. */
  settingsSchema: Record<string, unknown> | null
  /** Has a data provider (get_widget_data returns more than its settings). */
  data: boolean
  studio: { entry: string; version: string } | null
}

const describeDef = (d: DashboardWidgetDef): WidgetOut => ({
  id: d.id, title: d.title, description: d.description, category: d.category, plugin: d.plugin ?? null, width: d.width,
  repeatable: !!d.repeatable, inDefault: d.inDefault !== false,
  settingsSchema: d.settings ?? null, data: typeof d.data === 'function', studio: d.studio ?? null,
})
/** A placed widget as the dashboard returns it: the widget's facts, where it sits, and the settings its card uses. */
const placed = (d: DashboardWidgetDef, item: DashboardItem, section: string, ctx: WidgetContext) => ({
  ...describeDef(d), key: item.key, section, width: widthOf(d, item, ctx), itemTitle: item.title ?? null, settings: effectiveSettings(d, item.settings),
})
/** TES-817: the placed width, at least what the widget needs with its settings (a board view: 8 columns). */
function widthOf(d: DashboardWidgetDef, item: DashboardItem, ctx: WidgetContext): number {
  if (!d.minWidth) return item.width
  try { return Math.min(12, Math.max(item.width, d.minWidth(ctx, effectiveSettings(d, item.settings)))) } catch { return item.width }
}

/** The id of the one section of a dashboard nobody arranged. */
const DEFAULT_SECTION = 'main'

/** The schema's `default` values, with `given` on top. */
export function effectiveSettings(d: DashboardWidgetDef, given?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const props = isObj(d.settings?.properties) ? d.settings!.properties as Record<string, Record<string, unknown>> : {}
  for (const [k, s] of Object.entries(props)) if (isObj(s) && 'default' in s) out[k] = s.default
  return { ...out, ...(given ?? {}) }
}

const settingsError = (path: string, widget: string, message: string, issues: unknown[]) => new SepareError(400, 'invalid_widget_settings', `${path}: the settings of "${widget}" do not fit: ${message}`, {
  details: { path, widget, issues }, hint: 'GET /v1/dashboards/project/<project>/catalog shows each widget\'s settingsSchema',
})
const unknownWidget = (id: string, scope: DashboardScope) => new SepareError(404, 'unknown_dashboard_widget', `There is no ${scope} dashboard widget "${String(id).slice(0, 80)}"`, {
  details: { widget: String(id).slice(0, 80), scope }, hint: 'get_dashboard (GET /v1/dashboards/<scope>/<id>) lists the widgets you see here',
})
const hiddenWidget = (id: string) => new SepareError(403, 'dashboard_widget_hidden', `The widget "${id}" is not available to you here`, {
  details: { widget: id }, hint: 'It needs a permission you do not have, or its module or plugin is off here. get_dashboard lists the widgets you see',
})

/**
 * Review of TES-518: a widget only reads. Its data runs on a GET (a link, an image, a page the viewer opens), the
 * session cookie goes with it and the in-process call has no CSRF check, so any other method would let a widget (a
 * plugin's) write as the viewer. Every widget call is GET, for built-in and plugin widgets alike.
 */
function readOnlyCall<T>(app: App, principal: Principal, req: ApiCall): Promise<T> {
  const method = String(req?.method ?? 'GET').toUpperCase()
  if (method !== 'GET') {
    return Promise.reject(new SepareError(403, 'widget_call_read_only', `A dashboard widget may only read: ${method} ${String(req?.path ?? '').slice(0, 120)} was refused`, {
      details: { method, path: String(req?.path ?? '').slice(0, 200) }, hint: 'Widget data providers call GET routes only (ctx.dashboard.call). Writes belong in a route or MCP tool of the plugin, run by the person',
    }))
  }
  return callApi<T>(app, principal, { ...req, method: 'GET', body: undefined, raw: undefined })
}

export class Dashboards {
  app: App
  constructor(app: App) { this.app = app }

  /** Every widget the server knows for a scope: the built-in ones, then each plugin's. */
  known(scope: DashboardScope): DashboardWidgetDef[] {
    return [...BUILTIN_WIDGETS[scope], ...this.app.plugins.widgetDefs(scope)]
  }

  /** The viewer as `visible` sees them. */
  access(place: DashboardPlace): WidgetAccess {
    const app = this.app
    const { scope } = place
    const pa = place.projectAccess
    let orgReads: { activity: boolean; content: boolean } | null = null
    const orgReach = () => {
      if (orgReads) return orgReads
      orgReads = { activity: false, content: false }
      const caller = place.organization!
      const admin = caller.role === 'administrator' && !caller.projects // TES-714: a limited administrator reads its projects
      const ids = callerProjectIds(app, caller)
      if (admin) orgReads = { activity: true, content: ids.length > 0 }
      else {
        for (const pid of ids) {
          const a = app.identity.access(place.principal, pid)
          if (can(a, 'activity:read')) orgReads.activity = true
          if (can(a, 'content:read')) orgReads.content = true
        }
      }
      return orgReads
    }
    return {
      scope, principal: place.principal, person: place.person, superadmin: place.superadmin,
      role: scope === 'project' ? pa?.role ?? null : scope === 'organization' ? place.organization?.role ?? null : null,
      can: (perm) => {
        if (scope === 'project') return !!pa && can(pa, perm as Permission)
        if (scope === 'organization') {
          if (perm === 'admin') return place.organization?.role === 'administrator' && !place.organization.projects // TES-714
          if (perm === 'activity:read') return orgReach().activity
          if (perm === 'content:read') return orgReach().content
          return false
        }
        return perm === 'admin' && place.superadmin
      },
      moduleOn: (name) => moduleEnabled(app, name as ModuleName, place.project?.id, scope === 'organization' ? place.id : undefined),
      pluginOn: (name) => scope === 'project' ? !!place.project && app.plugins.isEnabled(place.project, name)
        : scope === 'organization' ? pluginEnabled(app, name, { organizationId: place.id }) : app.plugins.instanceEnabled(name),
    }
  }

  /** The context widgets run with (visible, data). */
  context(place: DashboardPlace): WidgetContext {
    const memo = new Map<string, unknown>()
    return {
      app: this.app, scope: place.scope, id: place.id, access: this.access(place),
      project: place.project ?? null, projectAccess: place.projectAccess ?? null, dataset: place.dataset ?? null, organization: place.organization ?? null,
      call: (req) => readOnlyCall(this.app, place.principal, req),
      memo: <T>(key: string, fn: () => T): T => { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key) as T },
    }
  }

  #visible(def: DashboardWidgetDef, ctx: WidgetContext): boolean {
    if (!def.visible) return true
    try { return !!def.visible(ctx.access, ctx) } catch { return false }
  }

  /** The widgets this viewer sees here, in order. */
  widgets(place: DashboardPlace, ctx = this.context(place)): DashboardWidgetDef[] {
    return this.known(place.scope).filter((d) => this.#visible(d, ctx))
  }

  /**
   * The definition a place shows: the project's stored one, else the default (every widget of the scope that is on the
   * default dashboard, in order, at its width; a project that saved Quick links before TES-725 keeps the widget, TES-801).
   */
  definition(place: DashboardPlace, ctx?: WidgetContext): { tabs: DashboardTab[]; custom: boolean; updatedAt: string | null; updatedBy: string | null } {
    const settings = this.#settings(place)
    const stored = settings ? storedDefinition(settings) : null
    if (stored) return { ...stored, custom: true }
    return { custom: false, updatedAt: null, updatedBy: null, tabs: [{ key: MAIN_TAB, sections: this.#unarranged(place, ctx) }] }
  }

  /** TES-817 (K3): the settings a place's dashboard is stored in: the project's or the organization's (the instance's is fixed). */
  #settings(place: DashboardPlace): { dashboard?: StoredDashboard | null } | null {
    if (place.scope === 'project') return place.project?.settings ?? null
    if (place.scope === 'organization' && place.id) return this.app.identity.orgs.get(place.id)?.settings ?? null
    return null
  }

  /** TES-817 (K3): store a place's dashboard (null: back to the default) and record it. */
  #store(place: DashboardPlace, next: StoredDashboard | null, action: 'dashboard.updated' | 'dashboard.reset', details: Record<string, unknown>) {
    if (place.scope === 'project') {
      const project = place.project!
      this.app.admin.updateProject(project.id, { settings: { dashboard: next } as never })
      this.app.activity.record({ action, projectId: project.id, actor: place.projectAccess!, target: { type: 'dashboard', id: project.id, label: project.name }, details })
      return
    }
    const org = this.app.identity.orgs.get(place.id!)!
    const { dashboard: _was, ...rest } = org.settings
    this.app.identity.orgs.update(org.id, { settings: (next ? { ...rest, dashboard: next } : rest) as typeof org.settings })
    this.app.activity.record({ action, organizationId: org.id, actor: place.principal, target: { type: 'dashboard', id: org.id, label: org.name }, details: { ...details, scope: 'organization' } })
  }

  /** Who saves: the project credential's author, or the person (null for an organization token). */
  #author(place: DashboardPlace): string | null {
    return place.projectAccess?.author ?? place.person
  }

  /**
   * TES-817 (K2): the tabs this viewer sees. A tab without roles is everyone's; one with roles shows to those roles
   * (a built-in role name or the viewer's custom role id). Admins see every tab, so they can arrange them.
   */
  #tabsFor(tabs: DashboardTab[], ctx: WidgetContext, place: DashboardPlace): DashboardTab[] {
    if (ctx.access.can('admin')) return tabs
    const mine = new Set([ctx.access.role, place.projectAccess?.customRole?.id].filter((r): r is string => !!r))
    return tabs.filter((t) => !t.roles?.length || t.roles.some((r) => mine.has(r)))
  }

  /**
   * TES-817 (K2): the role names and custom role ids a tab's `roles` may name in this project; K3: an organization
   * dashboard's tabs name organization roles.
   */
  #roleRefs(place: DashboardPlace): Set<string> {
    if (place.scope === 'organization') return new Set<string>(ORGANIZATION_ROLES)
    const project = place.project!
    const store = this.app.identity.store
    const org = this.app.identity.orgs.ofProject(project.id)
    return new Set<string>([...BUILTIN_ROLES, ...store.roles(project.id).map((r) => r.id), ...(org ? store.orgRoles(org).map((r) => r.id) : [])])
  }

  /**
   * TES-817: the dashboard of a place nobody arranged. A project shows the template of its primary purpose (the others
   * stacked below), built now from its facts, so it follows the project as it grows; a project of no purpose, and the
   * organization and instance dashboards, show the default list.
   */
  #unarranged(place: DashboardPlace, ctx?: WidgetContext): DashboardDefinition['sections'] {
    if (place.scope !== 'project' || !place.project || !place.projectAccess) return this.#defaultSections(place.scope, place.project)
    const facts = this.facts(place, ctx ?? this.context(place))
    if (facts.purposes.primary === 'general') return this.#defaultSections(place.scope, place.project)
    const built = buildRecommended(facts)
    return built.definition.sections.length ? built.definition.sections : this.#defaultSections(place.scope, place.project)
  }

  /**
   * TES-817: what templates read about a project, as the viewer sees it: its purposes, which widgets can be placed here
   * with which settings (known, visible to this viewer, the settings fit), the shared saved views, the slug, form and
   * knowledge source types, and the default list.
   */
  facts(place: DashboardPlace, ctx: WidgetContext = this.context(place)): TemplateFacts {
    const project = place.project!
    const ds = place.dataset ?? this.app.dataset(project)
    const known = new Map(this.known('project').map((d) => [d.id, d]))
    const schema = this.app.schemas.get(project.id)
    const c = { project, ds, access: place.projectAccess! }
    const readable = (t: string) => { try { return this.app.content.canReadType(c, t) } catch { return false } }
    let views: TemplateFacts['views'] = []
    try {
      views = new SavedViewStore(this.app.admin.db).list<{ groupBy?: string | null; chart?: { by?: string } }>('documents', datasetScope(ds.id), null)
        .filter((v) => !!v.type && readable(v.type)).map((v) => ({ id: v.id, name: v.name, type: v.type!, kind: v.layout ?? 'table', groupBy: v.config?.groupBy ?? v.config?.chart?.by ?? null }))
    } catch { views = [] }
    const sources = readKnowledgeSettings((project.settings as { knowledge?: unknown }).knowledge).bases.flatMap((b) => b.sources.flatMap((x) => [...(x.filter ?? '').matchAll(/_type\s*(?:==\s*"([^"]+)"|in\s*\[([^\]]*)\])/g)]
      .flatMap((m) => m[1] ? [m[1]] : (m[2] ?? '').split(',').map((v) => v.trim().replace(/^"|"$/g, '')))))
    const types = schema.documentTypes()
    return {
      purposes: projectPurposes(this.app, project, ds),
      problem: (widget, settings) => {
        const d = known.get(widget)
        if (!d) return `there is no widget "${widget}" here`
        if (!this.#visible(d, ctx)) return `${d.title} is not available here (a module, plugin or permission it needs is off)`
        const given = settings ?? {}
        const issues = d.settings ? checkJsonSchema(d.settings, given) : Object.keys(given).length ? [{ path: '', message: 'takes no settings' }] : []
        if (issues.length) return `its settings do not fit: ${issues[0].path} ${issues[0].message}`.trim()
        try { return d.check ? d.check(ctx, effectiveSettings(d, given)) : null } catch (e) { return e instanceof SepareError ? e.message : 'its settings cannot be checked' }
      },
      repeatable: (widget) => !!known.get(widget)?.repeatable,
      title: (widget) => known.get(widget)?.title ?? widget,
      views,
      slugTypes: types.filter((t) => (t.fields ?? []).some((f) => f.type === 'slug') && readable(t.name)).map((t) => t.name),
      formTypes: types.filter((t) => (t as { form?: { enabled?: boolean } }).form?.enabled && readable(t.name)).map((t) => t.name),
      knowledgeSourceTypes: [...new Set(sources)].filter((t) => types.some((x) => x.name === t) && readable(t)),
      defaultWidgets: this.#defaultSections('project', project)[0].widgets.map((w) => ({ widget: w.widget, width: w.width })),
    }
  }

  /**
   * TES-817: the templates of a project dashboard, each built for this project (GET …/templates; project admins): the
   * project's purposes, then every template with its definition, what it leaves out and whether it is the suggested
   * one (the primary purpose's; it also holds the sections of the other applying purposes).
   */
  templates(place: DashboardPlace) {
    configurable(place)
    const ctx = this.context(place)
    const count = (d: DashboardDefinition) => d.sections.reduce((n, s) => n + s.widgets.length, 0)
    // TES-817 (K3): the organization's saved templates of this kind of dashboard, built for this place.
    const orgId = this.#orgOf(place)
    const saved = savedTemplatesOf(orgId ? this.app.identity.orgs.get(orgId)?.settings : null).filter((t) => t.scope === place.scope).map((t) => {
      const built = this.#fit(place, ctx, t.sections)
      return {
        id: t.id, title: t.title, description: t.description ?? '', purposes: [], recommended: false, saved: true, savedAt: t.savedAt, savedBy: t.savedBy,
        applicable: count(built.definition) > 0, widgets: count(built.definition), definition: built.definition, skipped: built.skipped,
      }
    })
    const own = { saveable: this.#canSaveTemplates(place), limit: SAVED_TEMPLATE_LIMIT }
    if (place.scope === 'organization') {
      const definition = { sections: this.#defaultSections('organization') }
      return {
        dashboard: this.#about(place, this.definition(place, ctx), ctx), purposes: { primary: 'general', purposes: [] }, ...own,
        templates: [{ id: 'default', title: 'Default', description: 'The built-in organization dashboard: every widget your role allows, in the built-in order.', purposes: [], recommended: false, applicable: true, widgets: count(definition), definition, skipped: [] }, ...saved],
      }
    }
    const facts = this.facts(place, ctx)
    const recommended = buildRecommended(facts)
    return {
      dashboard: this.#about(place, this.definition(place, ctx), ctx),
      purposes: facts.purposes, ...own,
      templates: [...PROJECT_TEMPLATES.map((t) => {
        const built = t.id === recommended.template ? recommended : buildTemplate(t, facts)
        const widgets = count(built.definition)
        return {
          id: t.id, title: t.title, description: t.description, purposes: t.purposes, recommended: t.id === recommended.template,
          ...(t.id === recommended.template && recommended.includes.length ? { includes: recommended.includes } : {}),
          applicable: widgets > 0, widgets, definition: built.definition, skipped: built.skipped,
        }
      }), ...saved],
    }
  }

  /** TES-817 (K3): the organization of a place: its own, or the project's (null for a project in no organization). */
  #orgOf(place: DashboardPlace): string | null {
    if (place.scope === 'organization') return place.id
    if (place.scope === 'project' && place.project) return this.app.identity.orgs.ofProject(place.project.id)
    return null
  }

  /** TES-817 (K3): the caller administers the whole organization of the place (it saves and deletes its templates). */
  #canSaveTemplates(place: DashboardPlace): boolean {
    const orgId = this.#orgOf(place)
    if (!orgId) return false
    try { orgCaller(this.app, place.principal, orgId, 'administrator', { write: true }); return true } catch { return false }
  }

  /**
   * TES-817 (K3): sections saved elsewhere, built for this place: each widget known here, visible to this viewer, with
   * settings that fit; the others are skipped with the reason, and a section left without widgets goes.
   */
  #fit(place: DashboardPlace, ctx: WidgetContext, sections: DashboardSection[]): { definition: DashboardDefinition; skipped: { widget: string; title: string; reason: string }[] } {
    const known = new Map(this.known(place.scope).map((d) => [d.id, d]))
    const skipped: { widget: string; title: string; reason: string }[] = []
    const problem = (item: DashboardItem): string | null => {
      const d = known.get(item.widget)
      if (!d) return 'it is not available here (its plugin is not installed)'
      if (!this.#visible(d, ctx)) return 'a module, plugin or permission it needs is off here'
      const given = item.settings ?? {}
      const issues = d.settings ? checkJsonSchema(d.settings, given) : Object.keys(given).length ? [{ path: '', message: 'takes no settings' }] : []
      if (issues.length) return `its settings do not fit here: ${issues[0].path} ${issues[0].message}`.trim()
      try { return d.check ? d.check(ctx, effectiveSettings(d, given)) : null } catch (e) { return e instanceof SepareError ? e.message : 'its settings cannot be checked here' }
    }
    const out = sections.map((s) => ({
      ...s, widgets: s.widgets.filter((w) => {
        const why = problem(w)
        if (why) skipped.push({ widget: w.widget, title: w.title ?? known.get(w.widget)?.title ?? w.widget, reason: why })
        return !why
      }),
    })).filter((s) => s.widgets.length)
    return { definition: { sections: out }, skipped }
  }

  /** A template built for this project (the suggested one with its stacked sections); 404 unknown_dashboard_template. */
  #built(place: DashboardPlace, id: unknown, ctx: WidgetContext): { template: { id: string; title: string }; built: { definition: DashboardDefinition; skipped: { widget: string; title: string; reason: string }[] } } {
    // TES-817 (K3): the organization's saved templates of this kind of dashboard, and the organization's default.
    const orgId = this.#orgOf(place)
    const saved = typeof id === 'string' ? savedTemplatesOf(orgId ? this.app.identity.orgs.get(orgId)?.settings : null).find((t) => t.id === id && t.scope === place.scope) : undefined
    if (saved) return { template: saved, built: this.#fit(place, ctx, saved.sections) }
    if (place.scope === 'organization') {
      if (id === 'default') return { template: { id: 'default', title: 'Default' }, built: { definition: { sections: this.#defaultSections('organization') }, skipped: [] } }
      throw new SepareError(404, 'unknown_dashboard_template', `There is no organization dashboard template "${String(id).slice(0, 60)}"`, {
        details: { template: String(id).slice(0, 60) }, hint: 'The organization dashboard has the default and the templates the organization saved: GET /v1/dashboards/organization/<organization>/templates',
      })
    }
    const t = typeof id === 'string' ? templateById(id) : undefined
    if (!t) {
      throw new SepareError(404, 'unknown_dashboard_template', `There is no dashboard template "${String(id).slice(0, 60)}"`, {
        details: { template: String(id).slice(0, 60), templates: PROJECT_TEMPLATES.map((x) => x.id) }, hint: `Templates: ${PROJECT_TEMPLATES.map((x) => x.id).join(', ')}. GET /v1/dashboards/project/<project>/templates (MCP list_dashboard_templates) builds each one for the project`,
      })
    }
    const facts = this.facts(place, ctx)
    const recommended = buildRecommended(facts)
    return { template: t, built: recommended.template === t.id ? recommended : buildTemplate(t, facts) }
  }

  /**
   * TES-817: apply a template (POST …/templates/:template/apply; project admins). "replace" (the default) makes it the
   * dashboard; "append" adds its sections below the current ones, without the widgets already placed. The answer is
   * the save's, plus `changes` against the dashboard in effect and the widgets the template left out (`skipped`).
   * dryRun saves nothing. 409 dashboard_managed_in_code on a dashboard deployed from code (its hint names …/code);
   * 400 template_not_applicable when the template places nothing here.
   */
  applyTemplate(place: DashboardPlace, id: unknown, o: { mode?: unknown; dryRun?: boolean; tab?: unknown } = {}) {
    configurable(place)
    const mode = o.mode ?? 'replace'
    if (mode !== 'replace' && mode !== 'append') throw badRequest('mode must be "replace" or "append"', { mode }, 'replace makes the template the dashboard; append adds its sections below the current ones')
    if (o.tab !== undefined && o.tab !== null && (typeof o.tab !== 'string' || !ITEM_KEY.test(o.tab))) throw badRequest('tab must be a tab key (1–40 letters, digits or dashes)', { tab: o.tab }, 'GET …/definition lists the tabs; a new key adds a tab')
    const ctx = this.context(place)
    const { template, built } = this.#built(place, id, ctx)
    if (ownerOf(place) === 'code') {
      throw new SepareError(409, 'dashboard_managed_in_code', `The dashboard of project "${place.id}" is managed in code`, {
        details: { owner: 'code', template: template.id },
        hint: `Copy the template as code (GET /v1/dashboards/project/${place.id}/templates/${template.id}/code), put it in the site's separe.config.ts as \`dashboard\` and run \`separe schema deploy\`. Or hand the dashboard to live editing first: PUT /v1/dashboards/project/${place.id}/owner { "owner": "live" }.`,
      })
    }
    if (!built.definition.sections.length) {
      throw new SepareError(400, 'template_not_applicable', `The template "${template.id}" places no widget in this project`, {
        details: { template: template.id, skipped: built.skipped },
        hint: 'Each widget it would place needs something this project lacks (see skipped: a module, a plugin, a shared saved view). Turn one on, or pick another template (GET …/templates lists what each would place).',
      })
    }
    // TES-817 (K2): the tab it goes to: the one named (a new key adds a tab with the template's title), else the first.
    const tabs = tabsOf(this.readDefinition(place).definition)
    const tabKey = typeof o.tab === 'string' ? o.tab : tabs[0].key
    const index = tabs.findIndex((t) => t.key === tabKey)
    const target: DashboardTab = index >= 0 ? tabs[index] : { key: tabKey, title: template.title, sections: [] }
    const others = new Set(tabs.filter((t) => t.key !== tabKey).flatMap((t) => [t.key, ...t.sections.flatMap((x) => [x.key, ...x.widgets.map((w) => w.key)])]))
    const current: DashboardDefinition = { sections: target.sections }
    const placedHere = mode === 'append' ? appendSections(current, built.definition, (w) => !!this.known(place.scope).find((d) => d.id === w)?.repeatable) : built.definition
    const next = { sections: rekey(placedHere.sections, others) }
    if (index < 0 && tabs.length >= DASHBOARD_LIMITS.tabs) throw invalidDashboard('tab', `a dashboard holds at most ${DASHBOARD_LIMITS.tabs} tabs`, 'Apply the template to a tab that exists (GET …/definition lists them)')
    if (mode === 'append' && index >= 0 && next.sections.length === current.sections.length) {
      throw new SepareError(400, 'template_not_applicable', `Every widget of the template "${template.id}" is on the dashboard already`, {
        details: { template: template.id, skipped: built.skipped }, hint: 'Use mode "replace" to start over from the template, or pick another one',
      })
    }
    if (next.sections.length > DASHBOARD_LIMITS.sections || next.sections.reduce((n, s) => n + s.widgets.length, 0) > DASHBOARD_LIMITS.widgets) {
      throw invalidDashboard('sections', `appending "${template.id}" would go over ${DASHBOARD_LIMITS.sections} sections or ${DASHBOARD_LIMITS.widgets} widgets`, 'Use mode "replace", or remove sections first')
    }
    const after: DashboardTab[] = index >= 0 ? tabs.map((t, i) => (i === index ? { ...t, sections: next.sections } : t)) : [...tabs.map((t, i) => (i === 0 && !t.title && tabs.length === 1 ? { ...t, key: ownTabKey(t, [tabKey, ...next.sections.flatMap((x) => [x.key, ...x.widgets.map((w) => w.key)])]), title: 'Overview' } : t)), { ...target, sections: next.sections }]
    const changes = diffDefinitions(this.definition(place, ctx).tabs, after)
    const saved = this.saveDefinition(place, layoutOf(after), { dryRun: o.dryRun })
    return { ...saved, template: template.id, mode, tab: tabKey, changes, skipped: built.skipped }
  }

  /** TES-817: a template built for this project as `defineDashboard` code (GET …/templates/:template/code). */
  templateCode(place: DashboardPlace, id: unknown): string {
    projectOnly(place)
    const { template, built } = this.#built(place, id, this.context(place))
    return dashboardToCode(built.definition, { custom: true, owner: 'code', from: `the "${template.title}" template` })
  }

  /**
   * The default dashboard of a scope: one section of the widgets on it by default, in order, at their widths. TES-801:
   * Quick links is not on it, except for a project that saved its links before TES-725 (they stay where they were).
   */
  #defaultSections(scope: DashboardScope, project?: Project): DashboardDefinition['sections'] {
    const legacyLinks = scope === 'project' && !!project && hasLegacyQuickLinks(project.settings)
    return [{ key: DEFAULT_SECTION, widgets: this.known(scope).filter((d) => d.inDefault !== false || (legacyLinks && d.id === 'quick-links')).map((d) => ({ key: d.id, widget: d.id, width: d.width })) }]
  }

  /**
   * What the dashboard says about itself: whether it was arranged, who owns it (TES-725 0.135: "code" when it is
   * deployed from separe.config.ts) and whether this viewer may arrange it here (a project admin, while it is "live").
   */
  #about(place: DashboardPlace, def: { custom: boolean; updatedAt: string | null; updatedBy: string | null }, ctx: WidgetContext) {
    const owner = ownerOf(place)
    const arrangeable = place.scope === 'organization' || (place.scope === 'project' && owner === 'live') // K3: an organization's is never from code
    return { scope: place.scope, id: place.id, custom: def.custom, owner, editable: arrangeable && ctx.access.can('admin'), updatedAt: def.updatedAt, updatedBy: def.updatedBy }
  }

  /**
   * The dashboard as GET /v1/dashboards/:scope/:id answers: its sections with the placed widgets this viewer sees (a
   * section keeps its place when none of its widgets shows), and the same widgets as one list in order.
   */
  view(place: DashboardPlace, tab?: string) {
    const ctx = this.context(place)
    const def = this.definition(place, ctx)
    const known = new Map(this.known(place.scope).map((d) => [d.id, d]))
    // TES-817 (K2): the tabs this viewer may open, and the one asked for (else the first). A viewer no tab is for sees
    // the dashboard of a project nobody arranged.
    let tabs = this.#tabsFor(def.tabs, ctx, place)
    if (!tabs.length) tabs = [{ key: MAIN_TAB, sections: this.#unarranged(place, ctx) }]
    const shown = tabs.find((t) => t.key === tab) ?? tabs[0]
    const admin = ctx.access.can('admin')
    const sections = shown.sections.map((s) => ({
      key: s.key, title: s.title ?? null,
      widgets: s.widgets.flatMap((item) => {
        const d = known.get(item.widget)
        return d && this.#visible(d, ctx) ? [placed(d, item, s.key, ctx)] : [] // a widget this viewer may not see, or of a plugin that is gone
      }),
    }))
    return {
      dashboard: this.#about(place, def, ctx),
      tabs: tabs.map((t) => ({ key: t.key, title: t.title ?? null, ...(admin ? { roles: t.roles ?? [] } : {}) })), tab: shown.key,
      sections, widgets: sections.flatMap((s) => s.widgets),
    }
  }

  /**
   * The widgets a dashboard can hold here, for this viewer (the edit mode's catalogue): the visible ones, in order.
   * Each one says which built-in roles see it here (`roles`: the project's roles, the organization's; null on the
   * instance dashboard), so the person arranging it knows who it is for; custom roles follow their permissions.
   */
  catalog(place: DashboardPlace) {
    const ctx = this.context(place)
    return { dashboard: { scope: place.scope, id: place.id }, widgets: this.widgets(place, ctx).map((d) => ({ ...describeDef(d), roles: this.#roles(d, ctx) })) }
  }

  /** The built-in roles of the scope a widget is visible to, asked with each role's permissions (modules and plugins as here). */
  #roles(def: DashboardWidgetDef, ctx: WidgetContext): string[] | null {
    if (ctx.scope === 'instance') return null
    const roles: readonly string[] = ctx.scope === 'project' ? BUILTIN_ROLES : ORGANIZATION_ROLES
    return roles.filter((role) => {
      const perms = ctx.scope === 'project' ? expand(ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS]) : null
      // An organization's administrators reach every project; its other members read the projects they belong to.
      const orgCan = (perm: string) => role === 'administrator' || perm === 'content:read'
      const access: WidgetAccess = { ...ctx.access, role, superadmin: false, person: ctx.access.person ?? 'someone', can: (perm) => (perms ? perms.has(perm as Permission) : orgCan(perm)) }
      return this.#visible(def, { ...ctx, access })
    })
  }

  /** The stored definition, or the default one an admin starts from (GET …/definition; project admins). */
  readDefinition(place: DashboardPlace) {
    configurable(place)
    const ctx = this.context(place)
    const def = this.definition(place, ctx)
    // The default holds the widgets this admin sees; a stored one holds what was saved.
    const known = new Map(this.known(place.scope).map((d) => [d.id, d]))
    const tabs = def.custom ? def.tabs : def.tabs.map((t) => ({ ...t, sections: t.sections.map((s) => ({ ...s, widgets: s.widgets.filter((i) => { const d = known.get(i.widget); return !!d && this.#visible(d, ctx) }) })) }))
    return { dashboard: this.#about(place, def, ctx), definition: layoutOf(tabs), saveable: this.#canSaveTemplates(place) } // K3: may save it as a template
  }

  /**
   * Check a definition against the catalogue as the admin saving it: the shape (./definition.ts), each widget known in
   * the scope, placed once unless it is repeatable, its settings fit its JSON schema and its own check (a View widget's
   * saved view exists here and is shared).
   */
  checkDefinition(place: DashboardPlace, input: unknown): DashboardLayout {
    const def = checkDefinitionShape(input)
    const ctx = this.context(place)
    const known = new Map(this.known(place.scope).map((d) => [d.id, d]))
    const tabbed = 'tabs' in def
    configurable(place)
    const refs = tabbed && def.tabs.some((t) => t.roles?.length) ? this.#roleRefs(place) : null
    tabsOf(def).forEach((tab, ti) => {
      const base = tabbed ? `tabs[${ti}].` : ''
      tab.roles?.forEach((r, k) => {
        if (refs && !refs.has(r)) {
          throw invalidDashboard(`${base}roles[${k}]`, `there is no role "${r}" in this ${place.scope}`, place.scope === 'organization'
            ? `Roles of an organization dashboard: ${ORGANIZATION_ROLES.join(', ')}`
            : `Roles: ${BUILTIN_ROLES.join(', ')} or a custom role's id (GET /v1/projects/<project>/roles)`)
        }
      })
      this.#checkSections(place.scope, tab.sections, base, known, ctx)
    })
    return layoutOf(tabsOf(def)) // one plain tab is stored as { sections }
  }

  /** The widgets of one dashboard or tab: known, placed once unless repeatable, settings that fit. */
  #checkSections(scope: DashboardScope, sections: DashboardSection[], base: string, known: Map<string, DashboardWidgetDef>, ctx: WidgetContext) {
    const once = new Set<string>()
    sections.forEach((s, i) => s.widgets.forEach((item, j) => {
      const at = `${base}sections[${i}].widgets[${j}]`
      const d = known.get(item.widget)
      if (!d) {
        throw new SepareError(400, 'unknown_dashboard_widget', `${at}.widget: there is no ${scope} dashboard widget "${item.widget}"`, {
          details: { path: `${at}.widget`, widget: item.widget }, hint: `GET /v1/dashboards/${scope}/<id>/catalog lists the widgets (a plugin's widget needs its plugin installed)`,
        })
      }
      if (!d.repeatable) {
        if (once.has(d.id)) throw invalidDashboard(`${at}.widget`, `"${d.id}" is on the dashboard twice; only the View, Query, Text and Quick links widgets can be placed more than once`, 'Remove the second one')
        once.add(d.id)
      }
      const given = item.settings ?? {}
      if (Object.keys(given).length && !d.settings) throw settingsError(`${at}.settings`, d.id, `"${d.id}" takes no settings`, [])
      const issues = d.settings ? checkJsonSchema(d.settings, given) : []
      if (issues.length) throw settingsError(`${at}.settings`, d.id, issues.slice(0, 3).map((x) => `${x.path} ${x.message}`).join('; '), issues.slice(0, 10))
      const problem = d.check ? d.check(ctx, effectiveSettings(d, given)) : null
      if (problem) throw settingsError(`${at}.settings`, d.id, problem, [])
      item.width = widthOf(d, item, ctx)
    }))
  }

  /**
   * The data of one widget, as its Studio card shows it: the schema's defaults, `settings` on top (a report for another
   * period, other types). A widget without a data provider returns its configuration.
   */
  async data(place: DashboardPlace, widgetId: string, override?: unknown) {
    const ctx = this.context(place)
    const def = this.known(place.scope).find((d) => d.id === widgetId)
    if (!def) throw unknownWidget(widgetId, place.scope)
    if (!this.#visible(def, ctx)) throw hiddenWidget(widgetId)
    let given: Record<string, unknown> = {}
    if (override !== undefined && override !== null) {
      if (!isObj(override)) throw badRequest('settings must be an object', undefined, 'Pass settings as a JSON object, e.g. {"period":"7d"}')
      if (Object.keys(override).length && !def.settings) throw badRequest(`The widget "${widgetId}" takes no settings`, { widget: widgetId }, 'Leave settings out for this widget')
      const issues = def.settings ? checkJsonSchema(def.settings, override) : []
      if (issues.length) {
        throw new SepareError(400, 'invalid_widget_settings', `The settings of "${widgetId}" do not fit its schema: ${issues.slice(0, 3).map((x) => `${x.path} ${x.message}`).join('; ')}`, {
          details: { widget: widgetId, issues: issues.slice(0, 10) }, hint: 'get_dashboard shows each widget\'s settingsSchema',
        })
      }
      given = override
    }
    const settings = effectiveSettings(def, given)
    // TES-725: a widget that needs settings (a View widget's saved view) reads nothing without them.
    const missing = (Array.isArray(def.settings?.required) ? def.settings.required as string[] : []).filter((k) => settings[k] === undefined)
    if (missing.length) {
      throw new SepareError(400, 'invalid_widget_settings', `The widget "${widgetId}" needs settings: ${missing.join(', ')}`, {
        details: { widget: widgetId, missing }, hint: 'Pass the settings of a placed widget (get_dashboard lists them), e.g. settings: {"view":"all-posts"}',
      })
    }
    if (def.check && Object.keys(given).length) {
      const problem = def.check(ctx, settings)
      if (problem) throw new SepareError(400, 'invalid_widget_settings', `The settings of "${widgetId}" do not fit: ${problem}`, { details: { widget: widgetId }, hint: 'get_dashboard shows each widget\'s settingsSchema and the settings of the placed widgets' })
    }
    const data = def.data ? await def.data(ctx, settings) : { configuration: settings }
    return { widget: describeDef(def), settings, ...(place.dataset ? { dataset: place.dataset.name } : {}), data }
  }

  /**
   * TES-725: replace a project's dashboard with a checked definition (PUT …/definition). dryRun checks it and returns
   * what would be stored. Records dashboard.updated.
   */
  saveDefinition(place: DashboardPlace, input: unknown, o: { dryRun?: boolean } = {}) {
    configurable(place)
    assertLive(place)
    const def = this.checkDefinition(place, input)
    const stored: StoredDashboard = { ...def, updatedAt: new Date().toISOString(), updatedBy: this.#author(place) }
    const counts = countsOf(tabsOf(def))
    if (o.dryRun) return { dryRun: true, dashboard: { scope: place.scope, id: place.id, custom: true, owner: 'live' as const, editable: true, updatedAt: stored.updatedAt, updatedBy: stored.updatedBy }, definition: def }
    const created = !storedDefinition(this.#settings(place) ?? {})
    this.#store(place, stored, 'dashboard.updated', { ...counts, created })
    return { dashboard: { scope: place.scope, id: place.id, custom: true, owner: 'live' as const, editable: true, updatedAt: stored.updatedAt, updatedBy: stored.updatedBy }, definition: def, created }
  }

  /**
   * TES-725: change named parts of a project's dashboard (PATCH …/definition), on top of the stored definition or the
   * default: `sections` replaces every section; `widgets` changes placed widgets by key (`width`, `title`, `settings`;
   * `null` for a title or settings removes it, `null` for a widget removes the widget). The result is checked and saved
   * as PUT does.
   */
  patchDefinition(place: DashboardPlace, input: unknown, o: { dryRun?: boolean } = {}) {
    configurable(place)
    assertLive(place)
    if (!isObj(input)) throw badRequest('The body is { "tab"?, "sections"?: [...], "widgets"?: { "<key>": { width?, title?, settings? } | null } }', undefined, 'GET …/definition shows the keys')
    const extra = Object.keys(input).filter((k) => k !== 'sections' && k !== 'widgets' && k !== 'tab')
    if (extra.length) throw invalidDashboard(extra[0], `unknown key "${extra[0]}"; PATCH takes sections, widgets and tab`, 'PUT replaces the whole definition; PATCH changes sections or widgets by key')
    if (input.sections === undefined && input.widgets === undefined) throw invalidDashboard('', 'nothing to change: give sections or widgets', 'e.g. { "widgets": { "posts": { "width": 6 } } }')
    const tabs = structuredClone(tabsOf(this.readDefinition(place).definition)) as unknown as (Record<string, unknown> & { key: string; sections: Record<string, unknown>[] })[]
    // TES-817 (K2): `sections` replaces the sections of one tab: the one `tab` names, or the only one.
    let at = 0
    if (input.tab !== undefined) {
      at = tabs.findIndex((t) => t.key === input.tab)
      if (at < 0) throw invalidDashboard('tab', `there is no tab "${String(input.tab).slice(0, 40)}"`, `Tabs: ${tabs.map((t) => t.key).join(', ')} (GET …/definition)`)
    } else if (input.sections !== undefined && tabs.length > 1) throw invalidDashboard('tab', 'this dashboard has tabs: name the one whose sections you replace', `e.g. { "tab": "${tabs[0].key}", "sections": [...] }`)
    if (input.sections !== undefined) tabs[at].sections = input.sections as Record<string, unknown>[]
    const all = tabs.flatMap((t) => (Array.isArray(t.sections) ? t.sections : []))
    if (input.widgets !== undefined) {
      if (!isObj(input.widgets)) throw invalidDashboard('widgets', 'widgets must be an object of changes by widget key', 'e.g. { "widgets": { "posts": { "width": 6 }, "note": null } }')
      if (!Array.isArray(tabs[at].sections)) throw invalidDashboard('sections', 'sections must be an array')
      const sections = all
      for (const [key, change] of Object.entries(input.widgets)) {
        const at = `widgets.${key}`
        const section = sections.find((s) => Array.isArray(s.widgets) && (s.widgets as Record<string, unknown>[]).some((w) => w.key === key))
        if (!section) throw invalidDashboard(at, `there is no placed widget with the key "${key.slice(0, 40)}"`, 'GET …/definition lists the keys; to add a widget, send sections (or PUT the whole definition)')
        const list = section.widgets as Record<string, unknown>[]
        if (change === null) { section.widgets = list.filter((w) => w.key !== key); continue }
        if (!isObj(change)) throw invalidDashboard(at, 'a change is an object { width?, title?, settings? } or null to remove the widget')
        const bad = Object.keys(change).find((k) => !['width', 'title', 'settings'].includes(k))
        if (bad) throw invalidDashboard(`${at}.${bad}`, `unknown key "${bad}"; a widget changes its width, title or settings`)
        const w = list.find((x) => x.key === key)!
        for (const k of ['width', 'title', 'settings'] as const) {
          if (!(k in change)) continue
          if (change[k] === null && k !== 'width') delete w[k]
          else w[k] = change[k]
        }
      }
    }
    return this.saveDefinition(place, tabs.length === 1 && !tabs[0].title && !(tabs[0].roles as unknown[] | undefined)?.length ? { sections: tabs[0].sections } : { tabs }, o)
  }

  /** TES-725: back to the default dashboard (DELETE …/definition). Records dashboard.reset when there was a definition. */
  resetDefinition(place: DashboardPlace, o: { dryRun?: boolean } = {}) {
    configurable(place)
    assertLive(place)
    const had = !!this.#settings(place)?.dashboard
    const dashboard = { scope: place.scope, id: place.id, custom: false, owner: 'live' as const, editable: true, updatedAt: null, updatedBy: null }
    if (o.dryRun || !had) return { ...(o.dryRun ? { dryRun: true } : {}), reset: had, dashboard }
    this.#store(place, null, 'dashboard.reset', {})
    return { reset: true, dashboard }
  }

  /**
   * TES-817 (K3): save the dashboard in effect (or one of its tabs) as a template of the organization (POST …/templates;
   * the route checked that the caller administers the whole organization). The same title replaces a template; at
   * most SAVED_TEMPLATE_LIMIT. dryRun returns the template without saving. Records dashboard.template_saved.
   */
  saveTemplate(place: DashboardPlace, input: unknown, o: { dryRun?: boolean } = {}) {
    configurable(place)
    const orgId = this.#orgOf(place)
    if (!orgId) throw new SepareError(400, 'bad_request', 'This project belongs to no organization, so it has no saved templates', { hint: 'Move the project into an organization first' })
    if (!isObj(input)) throw badRequest('The body is { "title", "description"?, "tab"?, "dryRun"? }', undefined, 'e.g. { "title": "Client site", "dryRun": true }')
    const text = checkTemplateText(input)
    const tabs = tabsOf(this.readDefinition(place).definition)
    const tab = input.tab === undefined || input.tab === null ? tabs[0] : tabs.find((t) => t.key === input.tab)
    if (!tab) throw invalidDashboard('tab', `there is no tab "${String(input.tab).slice(0, 40)}"`, `Tabs: ${tabs.map((t) => t.key).join(', ')} (GET …/definition)`)
    if (!tab.sections.some((s) => s.widgets.length)) throw new SepareError(400, 'invalid_dashboard_template', 'This dashboard has no widgets to save', { details: { path: 'tab' }, hint: 'Place widgets first, or name a tab that has some' })
    const org = this.app.identity.orgs.get(orgId)!
    const list = savedTemplatesOf(org.settings)
    const builtIn = place.scope === 'project' ? PROJECT_TEMPLATES.map((t) => t.id) : ['default']
    const id = savedTemplateId(text.title, builtIn)
    const scope = place.scope as SavedDashboardTemplate['scope']
    assertRoom(list, id, scope)
    const template: SavedDashboardTemplate = { id, ...text, scope, sections: structuredClone(tab.sections), savedAt: new Date().toISOString(), savedBy: this.#author(place) }
    const same = (t: SavedDashboardTemplate) => t.id === id && t.scope === scope
    const replaced = list.some(same)
    if (o.dryRun) return { dryRun: true, template, replaced }
    this.app.identity.orgs.update(org.id, { settings: { ...org.settings, dashboardTemplates: [...list.filter((t) => !same(t)), template] } })
    this.app.activity.record({ action: 'dashboard.template_saved', organizationId: org.id, actor: place.projectAccess ?? place.principal, target: { type: 'dashboard_template', id, label: text.title }, details: { scope: place.scope, replaced, widgets: countsOf([tab]).widgets } })
    return { template, replaced }
  }

  /** TES-817 (K3): delete a saved template of the organization (DELETE …/templates/:template). Records dashboard.template_deleted. */
  deleteTemplate(place: DashboardPlace, id: string, o: { dryRun?: boolean } = {}) {
    configurable(place)
    const orgId = this.#orgOf(place)
    const org = orgId ? this.app.identity.orgs.get(orgId) : null
    const list = savedTemplatesOf(org?.settings)
    const t = list.find((x) => x.id === id && x.scope === place.scope)
    if (!t) {
      if (PROJECT_TEMPLATES.some((x) => x.id === id) || id === 'default') throw notSavedHere(id)
      throw unknownSaved(id, list.filter((x) => x.scope === place.scope).map((x) => x.id))
    }
    if (o.dryRun) return { dryRun: true, deleted: t.id }
    this.app.identity.orgs.update(org!.id, { settings: { ...org!.settings, dashboardTemplates: list.filter((x) => x !== t) } })
    this.app.activity.record({ action: 'dashboard.template_deleted', organizationId: org!.id, actor: place.projectAccess ?? place.principal, target: { type: 'dashboard_template', id, label: t.title }, details: { scope: t.scope } })
    return { deleted: t.id }
  }

  /**
   * TES-725 (0.135): the `dashboard` part of `separe schema deploy` (POST /v1/projects/<id>/schema/deploy { dashboard }):
   * the definition from separe.config.ts (`defineDashboard`), or null for the default dashboard, checked with the
   * same checks as a save in the Studio and stored with `owner: "code"`. A dashboard a project admin arranged in the
   * Studio (owner "live" with a stored definition) is replaced only with `takeover`, so nothing arranged live is lost
   * silently; one nobody arranged is taken over by the first deploy. The answer lists the changes against the
   * dashboard in effect (the dry run's diff). Problems come back in the answer (`error`, `code`, `path`, `hint`), not
   * thrown: the schema part of the deploy may be saved already.
   */
  deploy(place: DashboardPlace, input: unknown, o: { dryRun?: boolean; takeover?: boolean } = {}): DashboardDeployOutcome {
    const project = projectOnly(place)
    const from = ownerOf(place)
    const stored = storedDefinition(project.settings)
    const firstDeploy = from === 'live' && !stored
    const base = { dryRun: !!o.dryRun, from, firstDeploy }
    try {
      if (from === 'live' && stored && !o.takeover) throw managedLive(project.id)
      const def = input === null ? null : this.checkDefinition(place, input)
      const after: DashboardLayout = def ?? { sections: this.#unarranged(place) }
      const changes = diffDefinitions(this.definition(place).tabs, tabsOf(after))
      const changed = from !== 'code' || stableStringify(stored ? layoutOf(stored.tabs) : null) !== stableStringify(def)
      const counts = countsOf(tabsOf(after))
      const out = { ...base, saved: false, changed, owner: 'code' as const, source: def ? 'custom' as const : 'default' as const, ...counts, changes, definition: after }
      if (o.dryRun || !changed) return out
      const updatedAt = new Date().toISOString()
      const updatedBy = place.projectAccess!.author
      const next: StoredDashboard = def ? { ...def, owner: 'code', updatedAt, updatedBy } : { owner: 'code', updatedAt, updatedBy }
      this.app.admin.updateProject(project.id, { settings: { dashboard: next } })
      this.app.activity.record({ action: 'dashboard.updated', projectId: project.id, actor: place.projectAccess!, target: { type: 'dashboard', id: project.id, label: project.name }, details: { ...counts, created: !stored, via: 'code' } })
      return { ...out, saved: true }
    } catch (e) {
      if (!(e instanceof SepareError)) throw e
      const details = isObj(e.details) ? e.details : {}
      return {
        ...base, saved: false, changed: true, owner: from, error: e.message, code: e.code, ...(typeof details.path === 'string' ? { path: details.path } : {}),
        ...(e.hint ? { hint: e.hint } : {}), ...(Array.isArray(details.issues) ? { issues: details.issues } : {}),
      }
    }
  }

  /**
   * TES-725 (0.135): hand the project dashboard to code or to live editing (PUT …/owner; project admins). The stored
   * definition stays as it is: "live" lets admins arrange it in the Studio, over HTTP and MCP (a later deploy from code
   * needs --takeover), "code" makes the next `separe schema deploy` with a `dashboard` its source. Records
   * dashboard.owner_changed.
   */
  setOwner(place: DashboardPlace, owner: unknown, o: { dryRun?: boolean } = {}) {
    const project = projectOnly(place)
    if (owner !== 'code' && owner !== 'live') throw badRequest('owner must be "code" or "live"', { example: { owner: 'live', dryRun: true } }, 'PUT …/owner { "owner": "live", "dryRun": true }')
    const from = ownerOf(place)
    const changed = from !== owner
    const note = owner === 'live'
      ? 'Project admins may now arrange the dashboard in the Studio, over HTTP and MCP. A later `separe schema deploy` with a `dashboard` in separe.config.ts needs --takeover and replaces it; run `separe schema pull --format dashboard` first to keep the changes.'
      : 'Live changes to the dashboard now answer 409 dashboard_managed_in_code; the next `separe schema deploy` with a `dashboard` in separe.config.ts defines it.'
    if (changed && !o.dryRun) {
      const { owner: _was, ...rest } = project.settings.dashboard ?? {}
      const next: StoredDashboard = owner === 'code' ? { ...rest, owner: 'code' } : rest
      this.app.admin.updateProject(project.id, { settings: { dashboard: (Object.keys(next).length ? next : null) as never } })
      this.app.activity.record({ action: 'dashboard.owner_changed', projectId: project.id, actor: place.projectAccess!, target: { type: 'dashboard', id: project.id, label: project.name }, details: { owner } })
    }
    return { from, owner: owner as DashboardOwner, changed, dryRun: !!o.dryRun, saved: changed && !o.dryRun, note }
  }

  /** TES-725 (0.135): the dashboard in effect as `defineDashboard` code (GET …/definition/code, separe schema pull --format dashboard). */
  code(place: DashboardPlace): string {
    projectOnly(place)
    const def = this.definition(place)
    return dashboardToCode(layoutOf(def.tabs), { custom: def.custom, owner: ownerOf(place) })
  }
}

/** One difference between the dashboard in effect and a deployed one (the dry run's plan). */
export interface DashboardChange {
  kind: 'tab_added' | 'tab_removed' | 'tab_changed' | 'tab_moved' | 'section_added' | 'section_removed' | 'section_changed' | 'section_moved' | 'widget_added' | 'widget_removed' | 'widget_changed' | 'widget_moved'
  key: string
  /** The section a widget is in (after the change; before it for a removed one). */
  section?: string
  widget?: string
  /** What changed: title, roles (a tab), title (a section), widget, width, title, settings (a widget). */
  fields?: string[]
  /** A widget moved to another section: the one it was in. */
  from?: string
}

/** The answer of a dashboard deploy (dry run or not). */
export interface DashboardDeployOutcome {
  dryRun: boolean
  saved: boolean
  /** The deploy changes something (the definition or the owner). */
  changed: boolean
  /** The owner before and after. */
  from: DashboardOwner
  owner: DashboardOwner
  /** Owner "live" and nothing arranged: this deploy takes the dashboard over without --takeover. */
  firstDeploy: boolean
  source?: 'custom' | 'default'
  sections?: number
  widgets?: number
  changes?: DashboardChange[]
  definition?: DashboardLayout
  /** Not deployed: why, the error code (invalid_dashboard, dashboard_managed_live, …), its path and hint. */
  error?: string
  code?: string
  path?: string
  hint?: string
  issues?: unknown[]
}

type Sections = DashboardDefinition['sections']

/** The number of sections and widgets of a dashboard, over its tabs (the activity entry's details). */
const countsOf = (tabs: DashboardTab[]) => ({
  ...(tabs.length > 1 ? { tabs: tabs.length } : {}),
  sections: tabs.reduce((n, t) => n + t.sections.length, 0), widgets: tabs.reduce((n, t) => n + t.sections.reduce((m, s) => m + s.widgets.length, 0), 0),
})

/**
 * TES-817 (K2): new keys for template sections and widgets that another tab uses already (keys are unique across the
 * definition): `-2`, `-3`, … as appendSections does.
 */
function rekey(sections: Sections, used: Set<string>): Sections {
  const taken = new Set(used)
  const free = (k: string) => { if (!taken.has(k)) { taken.add(k); return k } let n = 2; while (taken.has(`${k}-${n}`)) n++; taken.add(`${k}-${n}`); return `${k}-${n}` }
  return sections.map((s) => ({ ...s, key: free(s.key), widgets: s.widgets.map((w) => ({ ...w, key: free(w.key) })) }))
}

/**
 * The changes from one dashboard to another, by key (tabs, sections and widgets keep their keys across deploys). A
 * dashboard without tabs is one tab (`main`); its tab is not reported as added or removed when the other has one tab.
 */
export function diffDefinitions(beforeTabs: DashboardTab[], afterTabs: DashboardTab[]): DashboardChange[] {
  const out: DashboardChange[] = []
  if (beforeTabs.length > 1 || afterTabs.length > 1) {
    const was = new Map(beforeTabs.map((t) => [t.key, t]))
    const afterKeys = new Set(afterTabs.map((t) => t.key))
    const order = lcs(beforeTabs.map((t) => t.key).filter((k) => afterKeys.has(k)), afterTabs.map((t) => t.key).filter((k) => was.has(k)))
    for (const t of afterTabs) {
      const old = was.get(t.key)
      if (!old) { out.push({ kind: 'tab_added', key: t.key }); continue }
      const fields = [...((old.title ?? null) !== (t.title ?? null) ? ['title'] : []), ...(stableStringify(old.roles ?? []) !== stableStringify(t.roles ?? []) ? ['roles'] : [])]
      if (fields.length) out.push({ kind: 'tab_changed', key: t.key, fields })
      if (!order.has(t.key)) out.push({ kind: 'tab_moved', key: t.key })
    }
    for (const t of beforeTabs) if (!afterKeys.has(t.key)) out.push({ kind: 'tab_removed', key: t.key })
  }
  return [...out, ...diffSections(beforeTabs.flatMap((t) => t.sections), afterTabs.flatMap((t) => t.sections))]
}

/** The changes from one list of sections to another, by key. */
function diffSections(before: Sections, after: Sections): DashboardChange[] {
  const out: DashboardChange[] = []
  const at = (sections: Sections) => new Map(sections.flatMap((s) => s.widgets.map((w) => [w.key, { item: w, section: s.key }] as const)))
  const was = at(before)
  const now = at(after)
  const beforeSections = new Map(before.map((s) => [s.key, s]))
  const afterKeys = new Set(after.map((s) => s.key))
  const sectionOrder = lcs(before.map((s) => s.key).filter((k) => afterKeys.has(k)), after.map((s) => s.key).filter((k) => beforeSections.has(k)))
  for (const s of after) {
    const old = beforeSections.get(s.key)
    if (!old) { out.push({ kind: 'section_added', key: s.key }); continue }
    if ((old.title ?? null) !== (s.title ?? null)) out.push({ kind: 'section_changed', key: s.key, fields: ['title'] })
    if (!sectionOrder.has(s.key)) out.push({ kind: 'section_moved', key: s.key })
  }
  for (const s of before) if (!afterKeys.has(s.key)) out.push({ kind: 'section_removed', key: s.key })
  for (const s of after) {
    const stayed = s.widgets.filter((w) => was.get(w.key)?.section === s.key).map((w) => w.key)
    const order = lcs(beforeSections.get(s.key)?.widgets.map((w) => w.key).filter((k) => stayed.includes(k)) ?? [], stayed)
    for (const w of s.widgets) {
      const old = was.get(w.key)
      if (!old) { out.push({ kind: 'widget_added', key: w.key, section: s.key, widget: w.widget }); continue }
      const fields = (['widget', 'width', 'title', 'settings'] as const).filter((f) => stableStringify(old.item[f] ?? null) !== stableStringify(w[f] ?? null))
      if (fields.length) out.push({ kind: 'widget_changed', key: w.key, section: s.key, widget: w.widget, fields: [...fields] })
      if (old.section !== s.key) out.push({ kind: 'widget_moved', key: w.key, section: s.key, widget: w.widget, from: old.section })
      else if (!order.has(w.key)) out.push({ kind: 'widget_moved', key: w.key, section: s.key, widget: w.widget })
    }
  }
  for (const [key, { item, section }] of was) if (!now.has(key)) out.push({ kind: 'widget_removed', key, section, widget: item.widget })
  return out
}

/** The keys of a longest common subsequence of two key lists: the ones that kept their order (the others moved). */
function lcs(a: string[], b: string[]): Set<string> {
  const t = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1])
  const keep = new Set<string>()
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { keep.add(a[i]); i++; j++ } else if (t[i + 1][j] >= t[i][j + 1]) i++
    else j++
  }
  return keep
}

/** The owner of a place's dashboard: a project's stored one; the fixed organization and instance ones are "live". */
function ownerOf(place: DashboardPlace): DashboardOwner {
  return place.scope === 'project' && place.project ? dashboardOwner(place.project.settings) : 'live'
}

const MANAGED_IN_CODE_HINT = 'Change `dashboard` in the site\'s separe.config.ts and run `separe schema deploy` (preview: `separe schema diff`). ' +
  'To arrange it in the Studio instead, an admin hands it to live editing: PUT /v1/dashboards/project/<project>/owner { "owner": "live", "dryRun": true }, ' +
  'Edit in the Studio on the dashboard, or MCP update_settings { section: "dashboard", value: { owner: "live" } }.'

/** TES-725 (0.135): 409 for a live write while the code owns the dashboard. */
function assertLive(place: DashboardPlace) {
  if (ownerOf(place) !== 'code') return
  throw new SepareError(409, 'dashboard_managed_in_code', `The dashboard of project "${place.id}" is managed in code`, { details: { owner: 'code' }, hint: MANAGED_IN_CODE_HINT })
}

/** TES-725 (0.135): 409 for a deploy from code over a dashboard a project admin arranged in the Studio. */
function managedLive(projectId: string): SepareError {
  return new SepareError(409, 'dashboard_managed_live', `The dashboard of project "${projectId}" was arranged in the Studio (owner "live"); a deploy would replace it`, {
    details: { owner: 'live' },
    hint: 'Bring it into code first (`separe schema pull --format dashboard --out separe.dashboard.ts`), check `separe schema diff`, then deploy with --takeover (takeover: true), which makes the code its owner.',
  })
}

/** The place of a project's dashboard for a project credential (the deploy route, the CLI on this machine). */
export function projectPlace(app: App, access: Access): DashboardPlace {
  const project = app.project(access.projectId)
  return { scope: 'project', id: project.id, principal: access.principal, person: null, superadmin: false, project, projectAccess: access, dataset: app.dataset(project) }
}

/**
 * A dashboard that is arranged (the routes checked who may): a project's (its admins) or, TES-817 (K3), an
 * organization's (its administrators). The instance dashboard is fixed.
 */
function configurable(place: DashboardPlace) {
  if (place.scope === 'organization' && place.id && place.organization) return
  projectOnly(place)
}

/** The project of a dashboard: code, its owner and the deploy are a project dashboard's only. */
function projectOnly(place: DashboardPlace): Project {
  if (place.scope !== 'project' || !place.project || !place.projectAccess) {
    throw new SepareError(404, 'not_found', place.scope === 'instance' ? 'The instance dashboard has no definition: it is fixed' : `The ${place.scope} dashboard has no code or owner: only a project dashboard is defined in code`, {
      hint: place.scope === 'instance' ? 'Project dashboards (/v1/dashboards/project/<project>/definition) and organization dashboards (/v1/dashboards/organization/<organization>/definition) are arranged' : 'Organization dashboards are arranged in the Studio and over /v1/dashboards/organization/<organization>/definition',
    })
  }
  return place.project
}

