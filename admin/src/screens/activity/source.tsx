// 0.34 (TES-365): where an Activity page reads from and links to. The project page, the organization page and Server admin ›
// Activity render the same views; this context gives them the API base, the query-key scope and the Studio links.
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import { useSearchParams } from '@/lib/search-params'
import {
  ACTIVITY_DEFAULT_RANGE, ACT_DIMS, ACT_VIEW_PARAMS, activityApi, activityQuery, readActivityFilters,
  type ActDim, type ActivityApi, type ActivityEvent, type ActivityScope,
} from '@/lib/activity'
import type { ApiQuery, DimFilter } from '@/lib/analytics-filters'
import { drillDim } from '@/lib/list-view'

export interface ActivitySource {
  /** Query-key scope: the project id, "org:<id>" or "instance". */
  key: string
  scope: ActivityScope
  api: ActivityApi
  /** Datasets for the dataset filter (project pages). */
  datasets: string[]
  projectName?: (id: string) => string | null
  /** Studio path of a document (null when it cannot be opened from here). */
  docPath: (o: { projectId: string | null; dataset: string | null; type: string | null; id: string }) => string | null
  /** Studio path of an asset, a schema type or the members page. */
  assetPath: (o: { projectId: string | null; dataset: string | null; id: string }) => string | null
  schemaPath: (o: { projectId: string | null; dataset: string | null; type?: string | null }) => string | null
  /** The request in Analytics (by its request id), when Analytics can be opened from here. */
  requestPath: (e: ActivityEvent) => string | null
  /** This page's path (tabs: '' events, 'archive', 'settings'). */
  path: (tab?: string) => string
  /** The page has a Settings tab (organization, instance; a project's for its admins). */
  settingsTab: boolean
  /** The settings are read-only although the person manages the scope (a suspended project). */
  settingsLocked?: boolean
  /** A project's Settings › Data › Backups, where its archive targets are set. */
  backupsPath?: string
  /** TES-517 (B14): where a project's retention is edited (Settings › Data retention). */
  retentionPath?: string
  /** TES-823: the level's Client details page, where the IP policy of the log is set. */
  clientDetailsPath?: string
  /** May change the settings (admins of the scope). */
  canManage: boolean
  /** 0.121 (H): where a person an event names can be looked up (Server admin › Users, a project's Members), when the viewer may. */
  personPath?: (userId: string) => string | null
}

const Ctx = createContext<ActivitySource | null>(null)
export const ActivitySourceProvider = ({ value, children }: { value: ActivitySource; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>
export function useActivitySource(): ActivitySource {
  const v = useContext(Ctx)
  if (!v) throw new Error('useActivitySource outside an activity page')
  return v
}
export const useOptionalActivitySource = () => useContext(Ctx)

/** Base API path for a scope. */
export const activityBase = (scope: ActivityScope, id?: string) => (scope === 'project' ? `/v1/projects/${id}/activity` : scope === 'organization' ? `/v1/organizations/${id}/activity` : '/v1/instance/activity')

/** Links into a project from a page that spans projects (they open in the event's dataset). */
export function crossProjectLinks(fallbackDs?: string) {
  const ds = (p: string | null, d: string | null) => (p ? d ?? fallbackDs ?? null : null)
  const enc = encodeURIComponent
  return {
    docPath: (o: { projectId: string | null; dataset: string | null; type: string | null; id: string }) => {
      const d = ds(o.projectId, o.dataset)
      return o.projectId && d && o.type && !o.type.startsWith('separe.') ? `/p/${enc(o.projectId)}/${enc(d)}/content/${enc(o.type)}/${enc(o.id.replace(/^drafts\./, ''))}` : null
    },
    assetPath: (o: { projectId: string | null; dataset: string | null; id: string }) => { const d = ds(o.projectId, o.dataset); return o.projectId && d ? `/p/${enc(o.projectId)}/${enc(d)}/media/${enc(o.id)}` : null },
    schemaPath: (o: { projectId: string | null; dataset: string | null; type?: string | null }) => { const d = ds(o.projectId, o.dataset); return o.projectId && d ? `/p/${enc(o.projectId)}/${enc(d)}/schema${o.type ? `/${enc(o.type)}` : ''}` : null },
  }
}

/** Ten minutes either side of an event: the request log period that holds its request. */
export function requestWindow(e: ActivityEvent): { from: string; to: string } {
  const t = Date.parse(e.ts), a = Date.parse(e.firstTs ?? e.ts)
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
  return { from: iso(Math.min(a, t) - 10 * 60_000), to: iso(t + 10 * 60_000) }
}

/**
 * The activity filters, from and to the URL (?range=30d&via=mcp&not.outcome=success…), so a view can be shared and
 * reloaded. Changing a filter returns the list to page 1.
 */
export function useActivityFilters() {
  const [params, setParams] = useSearchParams()
  const src = useOptionalActivitySource()
  const scope = src?.scope ?? 'project'
  const f = useMemo(() => readActivityFilters(params), [params])
  const query = useMemo<ApiQuery>(() => activityQuery(f, scope), [f, scope])
  const set = useCallback((patch: Record<string, string | undefined | null>) => setParams((p) => {
    const n = new URLSearchParams(p)
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k) }
    if (n.get('range') === ACTIVITY_DEFAULT_RANGE) n.delete('range')
    if (Object.keys(patch).some((k) => !ACT_VIEW_PARAMS.has(k))) n.delete('page')
    return n
  }, { replace: true }), [setParams])
  const setDim = useCallback((dim: ActDim, v: DimFilter | null) => set({ [dim]: v?.in.length ? v.in.join(',') : null, [`not.${dim}`]: v?.not.length ? v.not.join(',') : null }), [set])
  /** Click-to-filter: narrow to one value (or exclude it with Alt). */
  const drill = useCallback((dim: ActDim, value: string, exclude = false) => setDim(dim, drillDim(f.dims[dim], value, exclude)), [f, setDim])
  const clearAll = useCallback(() => set({ ...Object.fromEntries(ACT_DIMS.flatMap((d) => [[d.id, null], [`not.${d.id}`, null]])), q: null }), [set])
  return { f, query, params, set, setDim, drill, clearAll }
}
export type ActivityFiltersApi = ReturnType<typeof useActivityFilters>

/** The project source (used by the project page and the dashboard card). */
export function useProjectActivitySource(o: {
  pid: string; ds: string; datasets: string[]; to: (...segs: string[]) => string; canManage: boolean; analytics: boolean; suspended?: boolean
}): ActivitySource {
  const { pid, ds, to, canManage, analytics, suspended } = o
  return useMemo<ActivitySource>(() => {
    const cross = crossProjectLinks(ds)
    const proj = <T extends { projectId: string | null }>(x: T): T => ({ ...x, projectId: x.projectId ?? pid })
    return {
      key: pid, scope: 'project', api: activityApi(activityBase('project', pid)), datasets: o.datasets,
      docPath: (x) => cross.docPath(proj(x)), assetPath: (x) => cross.assetPath(proj(x)), schemaPath: (x) => cross.schemaPath(proj(x)),
      requestPath: (e) => (analytics && e.requestId ? `${to('analytics', 'requests')}?${new URLSearchParams({ requestId: e.requestId, ...requestWindow(e), studio: 'show' })}` : null),
      path: (tab) => to('activity', ...(tab ? [tab] : [])),
      // TES-517 (A3): the settings are a tab of the page, as on the organization (they were Settings › Activity).
      settingsTab: canManage, settingsLocked: !!suspended, backupsPath: to('settings', 'data', 'backups'), retentionPath: to('settings', 'retention'), clientDetailsPath: to('settings', 'client-details'), canManage,
      personPath: canManage ? () => to('settings', 'members') : undefined,
    }
  }, [pid, ds, o.datasets.join(','), to, canManage, analytics, suspended]) // eslint-disable-line react-hooks/exhaustive-deps
}
