// TES-518, TES-640, TES-725: dashboards in the Studio. The server decides which widgets a person sees
// (GET /v1/dashboards/instance/server, /v1/dashboards/organization/<id>, /v1/dashboards/project/<id>) and the Studio
// draws each widget with the component of the same id (components/dashboard/registry.tsx) or the plugin's Studio
// module. A project admin arranges the project dashboard: a stored definition of sections with placed widgets
// (GET/PUT/DELETE …/definition), from the widgets of …/catalog.
import { createContext, useContext } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api'

export type DashboardScope = 'instance' | 'organization' | 'project'
export type WidgetCategory = 'technical' | 'marketing' | 'editorial'

/** The grid has 12 columns on a desktop; a widget takes 3 to 12. */
export const GRID_COLUMNS = 12
export const MIN_WIDTH = 3
/** The widths the Studio offers, with their names. */
export const WIDTHS: { width: number; label: string; short: string }[] = [
  { width: 3, label: 'A quarter', short: '¼' }, { width: 4, label: 'A third', short: '⅓' }, { width: 6, label: 'Half', short: '½' },
  { width: 8, label: 'Two thirds', short: '⅔' }, { width: 9, label: 'Three quarters', short: '¾' }, { width: 12, label: 'Full width', short: 'Full' },
]
/** A width in words: the named one, else its columns. */
export const widthLabel = (width: number) => WIDTHS.find((w) => w.width === width)?.label ?? `${width} of ${GRID_COLUMNS} columns`

/** A widget as the catalogue describes it. */
export interface CatalogWidget {
  id: string
  title: string
  description: string
  category: WidgetCategory
  plugin: string | null
  /** The width it takes when it is added. */
  width: number
  /** May be placed more than once. */
  repeatable: boolean
  inDefault: boolean
  /** The JSON schema of its settings; null when it takes none. */
  settingsSchema: Record<string, unknown> | null
  data: boolean
  studio: { entry: string; version: string } | null
  /** The catalogue only: the built-in roles that see it here (project or organization roles; null on the instance). */
  roles?: string[] | null
}

/** A placed widget as the dashboard returns it. */
export interface DashboardWidget extends CatalogWidget {
  /** Its key in the definition (the widget id on a default dashboard). */
  key: string
  section: string
  /** Its own heading, when a project admin gave it one. */
  itemTitle: string | null
  /** The values the card uses: the schema's defaults with the placed widget's settings on top. */
  settings: Record<string, unknown>
}

export interface DashboardSectionView { key: string; title: string | null; widgets: DashboardWidget[] }
export interface DashboardInfo {
  scope: DashboardScope
  id: string | null
  /** A project admin arranged it (a stored definition). */
  custom: boolean
  /** TES-725 (0.135): code (deployed from separe.config.ts; read-only here) or live (arranged in the Studio). */
  owner: 'code' | 'live'
  /** This person may arrange it (a project admin, while the owner is live). */
  editable: boolean
  updatedAt: string | null
  updatedBy: string | null
}
/** TES-817 (K2): a tab of a dashboard with several; `roles` only for admins (empty: everyone). */
export interface DashboardTabInfo { key: string; title: string | null; roles?: string[] }
export interface DashboardView {
  dashboard: DashboardInfo
  /** The tabs this person may open (one, `main`, for a dashboard without tabs) and the one shown. */
  tabs: DashboardTabInfo[]
  tab: string
  sections: DashboardSectionView[]
  widgets: DashboardWidget[]
}

/** The stored definition (PUT …/definition). */
export interface DefinitionItem { key: string; widget: string; width: number; title?: string; settings?: Record<string, unknown> }
export interface DefinitionSection { key: string; title?: string; widgets: DefinitionItem[] }
export interface DashboardDefinition { sections: DefinitionSection[] }
/** TES-817 (K2): one of several dashboards, for the roles it names (built-in names or custom role ids; none: everyone). */
export interface DefinitionTab { key: string; title?: string; roles?: string[]; sections: DefinitionSection[] }
/** What a project stores: one dashboard or several as tabs. */
export type DashboardLayout = DashboardDefinition | { tabs: DefinitionTab[] }
export const MAIN_TAB = 'main'
export const tabsOf = (l: DashboardLayout): DefinitionTab[] => ('tabs' in l ? l.tabs : [{ key: MAIN_TAB, sections: l.sections }])
/** TES-817: the key a plain dashboard's tab takes when it becomes the first of several (keys are unique; see src/dashboards/definition.ts). */
export function ownTabKey(tab: DefinitionTab, others: Iterable<string> = []): string {
  const used = new Set([...others, ...tab.sections.flatMap((s) => [s.key, ...s.widgets.map((w) => w.key)])])
  if (!used.has(tab.key)) return tab.key
  let key = 'overview'
  for (let i = 2; used.has(key); i++) key = `overview-${i}`
  return key
}

/** TES-817: a project's purposes (computed from its facts, never stored). */
export type DashboardPurpose = 'website' | 'workspace' | 'knowledge' | 'leads'
export interface ProjectPurposes { primary: DashboardPurpose | 'general'; purposes: { id: DashboardPurpose; score: number; signals: string[] }[] }
/** A widget a template leaves out, and why. */
export interface SkippedWidget { widget: string; title: string; reason: string }
export interface DashboardTemplate {
  id: string; title: string; description: string; purposes: string[]
  /** The primary purpose's template; `includes` names the purposes stacked below it. */
  recommended: boolean; includes?: string[]
  /** It places at least one widget here. */
  applicable: boolean; widgets: number
  definition: DashboardDefinition; skipped: SkippedWidget[]
  /** TES-817 (K3): the organization saved it. */
  saved?: boolean; savedAt?: string; savedBy?: string | null
}
export interface TemplateGallery {
  dashboard: DashboardInfo; purposes: ProjectPurposes; templates: DashboardTemplate[]
  /** TES-817 (K3): this person may save and delete the organization's templates; how many it keeps. */
  saveable: boolean; limit: number
}
export interface SavedTemplate { id: string; title: string; description?: string; scope: 'project' | 'organization'; sections: DefinitionSection[]; savedAt: string; savedBy: string | null }
export interface DashboardChange { kind: string; key: string; section?: string; widget?: string; fields?: string[]; from?: string }
export interface TemplateApplied { dryRun?: true; dashboard: DashboardInfo; definition: DashboardLayout; template: string; mode: 'replace' | 'append'; tab: string; changes: DashboardChange[]; skipped: SkippedWidget[] }

/** A link of a Quick links widget. */
export interface QuickLink { label: string; url: string }
/** The links of a widget that sets none (src/dashboards/settings.ts). */
export const DEFAULT_QUICK_LINKS: QuickLink[] = [{ label: 'Content', url: 'content' }, { label: 'Media', url: 'media' }]
export const MAX_QUICK_LINKS = 12
/** A screen of this project, a Studio path or an http(s) address (the server checks it again). */
export const QUICK_LINK_URL = /^(https?:\/\/[^\s]+|\/?[A-Za-z0-9][A-Za-z0-9._~%/?#&=+,;@!*()'-]*)$/

/** TES-817 (K3): a dashboard that is arranged: a project's (with the dataset its widgets read) or an organization's. */
export interface DashboardTarget { scope: 'project' | 'organization'; id: string; dataset?: string }
const dsQuery = (t: DashboardTarget) => (t.dataset ? { dataset: t.dataset } : {})
/** The query keys of a target's editor data. */
export const targetKey = (t: DashboardTarget) => [t.scope, t.id, t.dataset ?? null] as const

export const dashboardPath = (scope: DashboardScope, id?: string | null) => `/v1/dashboards/${scope}/${scope === 'instance' ? 'server' : encodeURIComponent(id ?? '')}`
export const dashboardKey = (scope: DashboardScope, id?: string | null) => ['dashboard', scope, id ?? null] as const

export const dashboardApi = {
  get: (scope: DashboardScope, id?: string | null, tab?: string) => api<DashboardView>(dashboardPath(scope, id), { query: tab ? { tab } : {} }),
  data: <T = unknown>(scope: DashboardScope, id: string | null | undefined, widget: string, q: { dataset?: string; settings?: Record<string, unknown> } = {}) =>
    api<{ widget: CatalogWidget; settings: Record<string, unknown>; data: T }>(`${dashboardPath(scope, id)}/widgets/${encodeURIComponent(widget)}/data`, {
      query: { ...(q.dataset ? { dataset: q.dataset } : {}), ...(q.settings && Object.keys(q.settings).length ? { settings: JSON.stringify(q.settings) } : {}) },
    }),
  catalog: (t: DashboardTarget) => api<{ widgets: CatalogWidget[] }>(`${dashboardPath(t.scope, t.id)}/catalog`, { query: dsQuery(t) }),
  /** saveable (K3): the person may save it as a template of the organization. */
  definition: (t: DashboardTarget) => api<{ dashboard: DashboardInfo; definition: DashboardLayout; saveable?: boolean }>(`${dashboardPath(t.scope, t.id)}/definition`),
  save: (t: DashboardTarget, def: DashboardLayout) =>
    api<{ dashboard: DashboardInfo; definition: DashboardLayout }>(`${dashboardPath(t.scope, t.id)}/definition`, { method: 'PUT', body: def, query: dsQuery(t) }),
  reset: (t: DashboardTarget) => api<{ reset: boolean }>(`${dashboardPath(t.scope, t.id)}/definition`, { method: 'DELETE' }),
  /** TES-817: the project's purposes and each starting template built for it, the organization's saved ones too (admins). */
  templates: (t: DashboardTarget) => api<TemplateGallery>(`${dashboardPath(t.scope, t.id)}/templates`, { query: dsQuery(t) }),
  /** TES-817: apply a template (replace or append; a dry run returns the changes and saves nothing). */
  applyTemplate: (t: DashboardTarget, template: string, o: { mode: 'replace' | 'append'; dryRun?: boolean; tab?: string }) =>
    api<TemplateApplied>(`${dashboardPath(t.scope, t.id)}/templates/${encodeURIComponent(template)}/apply`, { method: 'POST', body: o, query: dsQuery(t) }),
  /** TES-817 (K3): save the dashboard (or a tab) as a template of the organization (its administrators). */
  saveTemplate: (t: DashboardTarget, o: { title: string; description?: string; tab?: string; dryRun?: boolean }) =>
    api<{ template: SavedTemplate; replaced: boolean; dryRun?: true }>(`${dashboardPath(t.scope, t.id)}/templates`, { method: 'POST', body: o, query: dsQuery(t) }),
  /** TES-817 (K3): delete a template the organization saved. */
  deleteTemplate: (t: DashboardTarget, template: string) => api<{ deleted: string }>(`${dashboardPath(t.scope, t.id)}/templates/${encodeURIComponent(template)}`, { method: 'DELETE' }),
  /** TES-817: a template as defineDashboard code (a dashboard managed in code: Copy as code). */
  templateCode: (id: string, template: string, dataset?: string) => api<string>(`${dashboardPath('project', id)}/templates/${encodeURIComponent(template)}/code`, { text: true, query: dataset ? { dataset } : {} }),
  /** TES-725 (0.135): hand the dashboard to code or to live editing (project admins; a dry run first). */
  setOwner: (id: string, owner: 'code' | 'live', dryRun = false) =>
    api<{ from: 'code' | 'live'; owner: 'code' | 'live'; changed: boolean; saved: boolean; note: string }>(`${dashboardPath('project', id)}/owner`, { method: 'PUT', body: { owner, dryRun } }),
}

/**
 * TES-725: the placed widget a card belongs to (its key, its own heading and settings). Cards read it so two widgets of
 * one kind (two Query widgets) load their own data and show their own heading.
 */
export interface WidgetItem {
  key: string; widget: string; title: string | null; settings: Record<string, unknown>
  /** TES-817: the dashboard was arranged by an admin (or in code): a widget with nothing to show says so instead of hiding. */
  arranged?: boolean
}
/** TES-817: on an arranged dashboard a placed widget keeps its cell (an all-clear line, a skeleton while it loads). */
export const useArranged = () => !!useContext(WidgetItemContext)?.arranged
export const WidgetItemContext = createContext<WidgetItem | null>(null)
export const useWidgetItem = () => useContext(WidgetItemContext)

/**
 * The data of a widget from its server data provider (GET …/widgets/:widget/data), the same an agent reads with
 * get_widget_data: with the placed widget's settings (TES-725), else the widget's defaults.
 */
export function useWidgetData<T>(scope: DashboardScope, scopeId: string | null, widget: string, opts: {
  dataset?: string; refetchInterval?: number
  /** Heavier providers (the server's health, backups): how long a result stays fresh; they never refetch on focus. */
  staleTime?: number
  /** Settings of this read; left out: the placed widget's. */
  settings?: Record<string, unknown>
  enabled?: boolean
} = {}) {
  const item = useWidgetItem()
  const settings = opts.settings ?? (item?.widget === widget ? item.settings : undefined)
  return useQuery({
    queryKey: ['dashboard-widget-data', scope, scopeId, widget, opts.dataset ?? null, settings ? JSON.stringify(settings) : null],
    queryFn: async () => (await dashboardApi.data<T>(scope, scopeId, widget, { dataset: opts.dataset, settings })).data,
    staleTime: opts.staleTime ?? 30_000, retry: false, refetchInterval: opts.refetchInterval, enabled: opts.enabled ?? true,
    ...(opts.staleTime ? { refetchOnWindowFocus: false } : {}),
  })
}

export function useDashboard(scope: DashboardScope, id?: string | null, enabled = true, tab?: string) {
  return useQuery({
    queryKey: [...dashboardKey(scope, id), tab ?? null], queryFn: () => dashboardApi.get(scope, id, tab), enabled: enabled && (scope === 'instance' || !!id), staleTime: 30_000,
    // TES-817 (K2): switching tabs keeps the tab shown until the next one is there (only within one dashboard).
    placeholderData: (prev, q) => (q?.queryKey[1] === scope && q.queryKey[2] === (id ?? null) ? prev : undefined),
  })
}

/** The period labels of the built-in `period` setting. */
export const PERIOD_LABEL: Record<string, string> = { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' }
