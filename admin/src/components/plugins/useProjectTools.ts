// TES-882: the tools this person may open in the project, built-in ones and those of its plugins, in the order of the
// sidebar and in its sections. The sidebar and ⌘K read it.
import { useMemo } from 'react'
import { useProject } from '@/lib/project'
import { groupNav, topTools, type NavGroup } from '@/lib/nav-sections'
import { allowedTools, DASHBOARD, pluginTool, TOOLS, type ProjectTool } from '@/lib/tools'
import { pluginIcon, usePluginTools } from './PluginsProvider'

/** The tools by section, Dashboard left out (it sits above the sections). A tool that is a tab of another one is in that tool's `tabs`. */
export function useProjectTools(): NavGroup<ProjectTool>[] {
  const p = useProject()
  const plugins = usePluginTools()
  return useMemo(() => groupNav(allowedTools(p).filter((t) => t !== DASHBOARD),
    topTools(plugins).map((t) => pluginTool(t, plugins, pluginIcon) as ProjectTool & { plugin: string; name: string })), [p, plugins])
}

/** The counts beside the tools that have one (`badge`), by tool id. */
export function useToolCounts(): ReadonlyMap<string, number> {
  const p = useProject()
  // The list is fixed, so the hooks run in the same order on every render.
  return new Map(TOOLS.filter((t) => t.badge).map((t) => [t.id, t.badge!.useCount(p)]))
}
