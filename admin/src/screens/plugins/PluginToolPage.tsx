// A top-nav tool page contributed by a Studio plugin: /p/:pid/:ds/plugins/:plugin/:tool
// TES-517 (C1): a tool with `parent` is a tab of that tool's page (one sidebar entry "SEO" with the
// tabs Audit, Search insights, AI visibility and Share images, each from its own plugin). Every tab keeps its own URL,
// so links into a tab and the browser's back button work; the tab bar shows while the page has more than one tab, under
// the heading of the tab's PageHeader like every page's tabs (TES-917); a tool without that header has it at the top.
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link, useParams } from 'react-router'
import { Puzzle } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/app/common'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { usePluginTools, usePluginsContext } from '@/components/plugins/PluginsProvider'
import { toolPath } from '@/components/plugins/Slots'
import type { Tool } from '@/components/plugins/types'
import { toolKey, toolTabs } from '@/lib/nav-sections'
import { useScrollFade } from '@/lib/hooks'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { PageTabsSlot, pageColumn } from '@/components/app/layout' // TES-880

type PluginTool = Tool & { plugin: string }

export function PluginToolPage() {
  const { plugin = '', tool = '' } = useParams()
  const tools = usePluginTools()
  const { loading, errors } = usePluginsContext()
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [top, setTop] = useState<HTMLElement | null>(null)
  const t = tools.find((x) => x.plugin === plugin && x.name === tool)
  if (!t) {
    if (loading) return <div className={cn('space-y-4 py-6 sm:py-8', pageColumn())}><Skeleton className="h-6 w-48" /><Skeleton className="h-40 w-full" /></div>
    return (
      <EmptyState className="h-full" icon={Puzzle} title="Tool not available">
        {errors[plugin] ? `The plugin “${plugin}” failed to load: ${errors[plugin]}` : `“${tool}” is not provided by an enabled plugin in this project.`}
      </EmptyState>
    )
  }
  const tabs = toolTabs(t, tools)
  const many = tabs.length > 1, at = slot ?? top
  const C = t.component
  return (
    <div className="h-full overflow-y-auto">
      <div ref={setTop} className={cn('pt-6 empty:hidden', pageColumn())} />
      <PageTabsSlot.Provider value={many ? setSlot : null}>
        <PluginBoundary key={toolKey(t)} plugin={t.plugin} where={`the “${t.title}” tool`}><C plugin={t.plugin} /></PluginBoundary>
      </PageTabsSlot.Provider>
      {many && at && createPortal(<ToolTabs tabs={tabs} current={t} />, at)}
    </div>
  )
}

/** The tabs of a tool page: the parent tool first (its `tabTitle`), then its children. Links, scrolling sideways on phones. */
function ToolTabs({ tabs, current }: { tabs: PluginTool[]; current: PluginTool }) {
  const { to } = useProject()
  const root = tabs[0]
  // On phones the tabs scroll sideways: keep the open tab in view; the edge with more tabs fades (useScrollFade).
  const ref = useScrollFade<HTMLElement>()
  useEffect(() => { ref.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [current, ref])
  return (
    <div className="border-b">
      {/* No page title here: the sidebar names the page and each tab's own heading names the tab (TES-525). */}
      <nav ref={ref} aria-label={root.title} className="-mb-px min-w-0 overflow-x-auto [scrollbar-width:none]">
        <ul className="flex w-max items-stretch gap-1" data-testid="tool-tabs" data-tool={toolKey(root)}>
          {tabs.map((x, i) => {
            const on = x === current
            const label = i === 0 ? x.tabTitle ?? x.title : x.title
            return (
              <li key={toolKey(x)} className="flex">
                <Link to={to(...toolPath(x.plugin, x.name))} aria-current={on ? 'page' : undefined} data-testid={`tool-tab-${x.plugin}-${x.name}`}
                  className={cn('inline-flex h-11 items-center border-b-2 px-2.5 text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset',
                    on ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}>
                  {label}
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>
    </div>
  )
}
