// WS-A (TES-251): where the analytics tabs read from. The project page and the instance page (instance admins) render
// the same tabs; this context gives them the API base, the query-key scope and the links that differ.
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { analyticsApi, type AnalyticsApi } from '@/lib/analytics'
import { playgroundPath } from '@/lib/playground'

export interface AnalyticsSource {
  /** Query-key scope: the project id, or "instance". */
  key: string
  api: AnalyticsApi
  /** True on the instance page: rows span projects, there is no settings tab. */
  instance: boolean
  /** Datasets for the dataset filter (project pages). */
  datasets: string[]
  /** 0.32: the firewall's settings (a project's Settings › Firewall, or Server admin › Firewall). */
  firewallPath?: string
  /** Project names for rows that span projects (instance page). */
  projectName?: (id: string) => string | null
  /** Studio path that opens a query in the playground of a project and dataset; null when it cannot be opened. */
  playground: (o: { project?: string; dataset: string; query: string; params?: unknown }) => string | null
  /** TES-358: Studio path of a tab, or of one item of a tab (a query's detail page), without the search string. 0.32: project pages are …/analytics/<tab>. */
  path: (tab: string, item?: string) => string
}

const Ctx = createContext<AnalyticsSource | null>(null)

export function AnalyticsSourceProvider({ value, children }: { value: AnalyticsSource; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** The source when inside an analytics page, else null (shared helpers used outside it). */
export const useOptionalAnalyticsSource = () => useContext(Ctx)

export function useAnalyticsSource(): AnalyticsSource {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAnalyticsSource outside an analytics page')
  return v
}

/** The source for one project's analytics. */
export function useProjectSource(pid: string, datasets: string[], to: (...segs: string[]) => string): AnalyticsSource {
  return useMemo(() => ({
    key: pid, api: analyticsApi(`/v1/projects/${pid}/analytics`), instance: false, datasets, firewallPath: to('settings', 'firewall'),
    playground: (o) => playgroundPath(pid, o.dataset, o),
    path: (tab, item) => to('analytics', tab, ...(item ? [encodeURIComponent(item)] : [])),
  }), [pid, datasets.join(','), to]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** The source for the instance-wide analytics (instance admins). */
export function useInstanceSource(names: Map<string, string>): AnalyticsSource {
  return useMemo(() => ({
    key: 'instance', api: analyticsApi('/v1/instance/analytics'), instance: true, datasets: [], firewallPath: '/instance/firewall',
    projectName: (id) => (id ? names.get(id) ?? null : '(instance)'),
    playground: (o) => (o.project ? playgroundPath(o.project, o.dataset, o) : null),
    path: (tab, item) => `/instance/analytics/${tab}${item ? '/' + encodeURIComponent(item) : ''}`,
  }), [names])
}
