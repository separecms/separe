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
export interface DashboardView {
  dashboard: DashboardInfo
  sections: DashboardSectionView[]
  widgets: DashboardWidget[]
}

/** The stored definition (PUT …/definition). */
export interface DefinitionItem { key: string; widget: string; width: number; title?: string; settings?: Record<string, unknown> }
export interface DefinitionSection { key: string; title?: string; widgets: DefinitionItem[] }
export interface DashboardDefinition { sections: DefinitionSection[] }

/** A link of a Quick links widget. */
export interface QuickLink { label: string; url: string }
/** The links of a widget that sets none (src/dashboards/settings.ts). */
export const DEFAULT_QUICK_LINKS: QuickLink[] = [{ label: 'Content', url: 'content' }, { label: 'Media', url: 'media' }]
export const MAX_QUICK_LINKS = 12
/** A screen of this project, a Studio path or an http(s) address (the server checks it again). */
export const QUICK_LINK_URL = /^(https?:\/\/[^\s]+|\/?[A-Za-z0-9][A-Za-z0-9._~%/?#&=+,;@!*()'-]*)$/

export const dashboardPath = (scope: DashboardScope, id?: string | null) => `/v1/dashboards/${scope}/${scope === 'instance' ? 'server' : encodeURIComponent(id ?? '')}`
export const dashboardKey = (scope: DashboardScope, id?: string | null) => ['dashboard', scope, id ?? null] as const

export const dashboardApi = {
  get: (scope: DashboardScope, id?: string | null) => api<DashboardView>(dashboardPath(scope, id)),
  data: <T = unknown>(scope: DashboardScope, id: string | null | undefined, widget: string, q: { dataset?: string; settings?: Record<string, unknown> } = {}) =>
    api<{ widget: CatalogWidget; settings: Record<string, unknown>; data: T }>(`${dashboardPath(scope, id)}/widgets/${encodeURIComponent(widget)}/data`, {
      query: { ...(q.dataset ? { dataset: q.dataset } : {}), ...(q.settings && Object.keys(q.settings).length ? { settings: JSON.stringify(q.settings) } : {}) },
    }),
  catalog: (id: string, dataset?: string) => api<{ widgets: CatalogWidget[] }>(`${dashboardPath('project', id)}/catalog`, { query: dataset ? { dataset } : {} }),
  definition: (id: string) => api<{ dashboard: DashboardInfo; definition: DashboardDefinition }>(`${dashboardPath('project', id)}/definition`),
  save: (id: string, def: DashboardDefinition, dataset?: string) =>
    api<{ dashboard: DashboardInfo; definition: DashboardDefinition }>(`${dashboardPath('project', id)}/definition`, { method: 'PUT', body: def, query: dataset ? { dataset } : {} }),
  reset: (id: string) => api<{ reset: boolean }>(`${dashboardPath('project', id)}/definition`, { method: 'DELETE' }),
  /** TES-725 (0.135): hand the dashboard to code or to live editing (project admins; a dry run first). */
  setOwner: (id: string, owner: 'code' | 'live', dryRun = false) =>
    api<{ from: 'code' | 'live'; owner: 'code' | 'live'; changed: boolean; saved: boolean; note: string }>(`${dashboardPath('project', id)}/owner`, { method: 'PUT', body: { owner, dryRun } }),
}

/**
 * TES-725: the placed widget a card belongs to (its key, its own heading and settings). Cards read it so two widgets of
 * one kind (two Query widgets) load their own data and show their own heading.
 */
export interface WidgetItem { key: string; widget: string; title: string | null; settings: Record<string, unknown> }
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

export function useDashboard(scope: DashboardScope, id?: string | null, enabled = true) {
  return useQuery({ queryKey: dashboardKey(scope, id), queryFn: () => dashboardApi.get(scope, id), enabled: enabled && (scope === 'instance' || !!id), staleTime: 30_000 })
}

/** The period labels of the built-in `period` setting. */
export const PERIOD_LABEL: Record<string, string> = { '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' }
