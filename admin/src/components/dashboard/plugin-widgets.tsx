// TES-518: a plugin's dashboard widget in the Studio. The server defines it (`dashboardWidgets` on definePlugin) and
// sends where its Studio module is; this loads the module (once, shared with the project's PluginsProvider), finds the
// `studio.dashboardWidgets` entry of the same name, loads the widget's data from its server provider and draws the
// component inside the shared card. A plugin without a Studio component for it still shows its card with a note.
import { useEffect, useState } from 'react'
import { Puzzle, type LucideIcon } from 'lucide-react'
import { useWidgetData, type DashboardScope, type DashboardWidget as Widget } from '@/lib/dashboards'
import { useOptionalProject } from '@/lib/project'
import { WidgetCard } from './WidgetCard'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { loadStudioModule, pluginIcon } from '@/components/plugins/PluginsProvider'
import type { DashboardWidget } from '@/components/plugins/types'

type Found = { status: 'loading' } | { status: 'ready'; widget: DashboardWidget | null } | { status: 'error'; error: unknown }

function useStudioWidget(w: Widget, scope: DashboardScope): Found {
  const [found, setFound] = useState<Found>({ status: 'loading' })
  const name = w.id.slice((w.plugin ?? '').length + 1)
  useEffect(() => {
    if (!w.studio || !w.plugin) { setFound({ status: 'ready', widget: null }); return }
    let cancelled = false
    loadStudioModule(w.plugin, w.studio.version, w.studio.entry)
      .then((def) => { if (!cancelled) setFound({ status: 'ready', widget: (def.dashboardWidgets ?? []).find((x) => x.name === name && (!x.scope || x.scope === scope)) ?? null }) })
      .catch((error) => { if (!cancelled) setFound({ status: 'error', error }) })
    return () => { cancelled = true }
  }, [w.plugin, w.studio?.entry, w.studio?.version, name, scope]) // eslint-disable-line react-hooks/exhaustive-deps
  return found
}

export function PluginWidget({ w, scope, scopeId }: { w: Widget; scope: DashboardScope; scopeId: string | null }) {
  const p = useOptionalProject()
  const found = useStudioWidget(w, scope)
  // TES-725: with the placed widget's settings (useWidgetData reads them).
  const q = useWidgetData<unknown>(scope, scopeId, w.id, { dataset: scope === 'project' ? p?.ds : undefined, enabled: w.data })
  const id = `plugin-widget-${w.id.replace(/[^a-z0-9-]/gi, '-')}`
  const def = found.status === 'ready' ? found.widget : undefined
  const C = def?.component
  // The widget's own icon and the link to its tool sit in the title row, like the built-in cards' "Open".
  const link = def?.link?.tool && p && scope === 'project' && w.plugin ? { to: p.to('plugins', w.plugin, def.link.tool), label: def.link.label || 'Open' } : undefined
  return (
    <WidgetCard id={id} title={w.title} icon={(def?.icon ? pluginIcon(def.icon) : Puzzle) as LucideIcon} link={link} hint={w.plugin ? <span className="sr-only">From the plugin {w.plugin}</span> : undefined}
      loading={found.status === 'loading' || (w.data && q.isLoading)} error={found.status === 'error' ? found.error : q.error} onRetry={() => q.refetch()}
      empty={found.status === 'ready' && !C ? 'This plugin has no Studio view for the widget. Agents read its data with get_widget_data.' : undefined}>
      {C && (
        <PluginBoundary plugin={w.plugin!} where={`the “${w.title}” widget`}>
          <C plugin={w.plugin!} id={w.id} scope={scope} scopeId={scopeId} settings={w.settings} data={q.data} refresh={() => { void q.refetch() }} />
        </PluginBoundary>
      )}
    </WidgetCard>
  )
}
