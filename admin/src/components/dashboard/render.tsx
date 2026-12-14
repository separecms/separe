// TES-518, TES-725: the node that draws one placed widget of a dashboard: a built-in component from the registry, or a
// plugin's widget, inside the context of its placed widget (its key, heading and settings).
import type { ReactNode } from 'react'
import { WidgetItemContext, type DashboardScope, type DashboardWidget } from '@/lib/dashboards'
import { widgetComponents } from './registry'
import { PluginWidget } from './plugin-widgets'
import type { DashboardContexts, WidgetComponent } from './types'

/** null: a widget this Studio does not draw yet. */
export function widgetNode<S extends DashboardScope>(scope: S, scopeId: string | null, ctx: DashboardContexts[S], w: DashboardWidget, arranged = false): ReactNode | null {
  const C = (widgetComponents[scope] as Record<string, WidgetComponent<S>>)[w.id]
  if (!w.plugin && !C) return null
  return (
    <WidgetItemContext.Provider value={{ key: w.key ?? w.id, widget: w.id, title: w.itemTitle ?? null, settings: w.settings ?? {}, arranged }}>
      {w.plugin ? <PluginWidget w={w} scope={scope} scopeId={scopeId} /> : <C ctx={ctx} settings={w.settings} />}
    </WidgetItemContext.Provider>
  )
}
