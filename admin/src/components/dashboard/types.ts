// TES-518, TES-640, TES-725: the Studio side of dashboard widgets. The server defines every widget (id, scope, title,
// category, width, settings, who may see it, its data: src/dashboards/) and sends the ones a person sees; the Studio
// draws each widget with the component registered under the same id (./registry.tsx) or, for a plugin widget, the
// plugin's Studio module (./plugin-widgets.tsx). A dashboard nobody arranged uses one grid (./DashboardGrid.tsx); a
// project dashboard a project admin arranged shows its sections (./Sections.tsx). One card shell (./WidgetCard.tsx)
// serves them all.
import type { ComponentType, ReactNode } from 'react'
import type { OrgOverview } from '@/lib/organizations'
import type { ProjectCtxValue } from '@/lib/project'
import type { DashboardScope } from '@/lib/dashboards'

export type { DashboardScope }

/** What a widget of each scope gets: the data its dashboard already loaded. */
export interface DashboardContexts {
  instance: Record<string, never>
  organization: { overview: OrgOverview }
  project: { project: ProjectCtxValue }
}

/** A built-in widget component: the dashboard's context and the placed widget's settings (defaults included). */
export type WidgetComponent<S extends DashboardScope = DashboardScope> = ComponentType<{ ctx: DashboardContexts[S]; settings: Record<string, unknown> }>

/** One cell of the grid. */
export interface DashboardItem { id: string; key: string; width: number; node: ReactNode }
