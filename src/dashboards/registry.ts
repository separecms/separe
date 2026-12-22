// TES-894: the widgets the optional modules add to the dashboards. A module registers its widgets when it is installed;
// the core's own are in ./builtin.ts. `before` puts one in front of a core widget (its place on the default dashboard);
// without it the widget closes the list. Each widget's `visible` asks whether its module is on for the viewer.
import { BUILTIN_WIDGETS } from './builtin.ts'
import type { DashboardScope, DashboardWidgetDef } from './types.ts'

const lists: Record<DashboardScope, DashboardWidgetDef[]> = { instance: [...BUILTIN_WIDGETS.instance], organization: [...BUILTIN_WIDGETS.organization], project: [...BUILTIN_WIDGETS.project] }

/** Add widgets (once per id and scope; they are process-wide, each call names its App). */
export function registerWidgets(widgets: readonly DashboardWidgetDef[]): void {
  for (const w of widgets) {
    const list = lists[w.scope]
    if (list.some((x) => x.id === w.id)) continue
    const at = w.before === undefined ? -1 : list.findIndex((x) => x.id === w.before)
    if (at < 0) list.push(w)
    else list.splice(at, 0, w)
  }
}

/** The core's and the modules' widgets of a scope, in the order the dashboard shows them (plugins' follow). */
export const widgetsOf = (scope: DashboardScope): readonly DashboardWidgetDef[] => lists[scope]
