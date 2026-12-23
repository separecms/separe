// Settings › Modules & plugins › Configure (settings/plugin-settings/<plugin>/<page>): a plugin's settings in this
// project, apart from what the plugin is (settings/plugins/<plugin>). Only plugins that are on in the project have them. The plugin's tools (SEO, AI visibility…) are a
// click away in the header, except the tool the page itself is edited in: its card links there (TES-837: one way there).
import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router'
import type { UseQueryResult } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import type { SettingsPlugin } from '@/lib/plugin-settings'
import { Button } from '@/components/ui/button'
import { ReadOnlyNotice } from '@/screens/settings/shared'
import { PluginSettingsScreen } from '@/components/plugins/SettingsScreen'
import { pluginIcon, usePluginTools } from '@/components/plugins/PluginsProvider'
import { toolPath } from '@/components/plugins/Slots'

export function ProjectPluginSettings({ name, page, list }: { name: string; page?: string; list: UseQueryResult<{ plugins: SettingsPlugin[] }> }) {
  const p = useProject()
  const plugin = list.data?.plugins.find((x) => x.name === name)
  const current = plugin?.pages.find((x) => x.id === page) ?? (page ? undefined : plugin?.pages[0])
  const editedIn = current?.tool?.split('#')[0]
  // TES-892: a page of one part (SEO › Share images) offers that part's tools, not the plugin's others.
  const tools = usePluginTools().filter((t) => t.plugin === name && t.name !== editedIn && (!current?.part || !t.part || [current.part].flat().includes(t.part)))
  return (
    <div className="space-y-6">
      <PluginSettingsScreen scope="project" name={name} page={page} plugin={plugin} listLoading={list.isLoading} listError={list.error} onRetry={() => list.refetch()} pid={p.pid}
        context={{ pid: p.pid, ds: p.ds, papi: p.papi, to: p.to }}
        pageHref={(pg) => p.to('settings', 'plugin-settings', name, pg)} aboutHref={p.to('settings', 'plugins', name)} listHref={`${p.to('settings', 'plugins')}?tab=plugins`}
        manageHref={p.to('settings', 'plugins', name)} manageLabel="Open in Settings › Modules & plugins"
        notice={<ReadOnlyNotice />}
        actions={plugin && tools.length ? tools.map((t) => {
          const Icon = pluginIcon(t.icon)
          return <Button key={t.name} asChild variant="outline" size="sm"><Link to={p.to(...toolPath(t.plugin, t.name))} data-testid="settings-open-tool"><Icon />{t.title}<ArrowRight /></Link></Button>
        }) : undefined} />
    </div>
  )
}
