// TES-837: the sections of a media file's details, one registry for the core and for plugins. A section has an id, a
// title, an icon, a placement (`tab`: a tab under the preview; `side`: a card in the side column, with the metadata),
// an order, the asset kinds it applies to and the permission it needs; plugins' `assetPanels` join with the same
// fields (placement `tab` and order 100 unless they say otherwise). The page and the quick look draw the same list:
// the page as tabs under the preview and cards beside it, the quick look as one tab of the side cards plus the tabs.
import { lazy, Suspense, type ComponentType, type ReactNode } from 'react'
import { Link as RouterLink } from 'react-router'
import { Accessibility, ChartColumn, Copy, Crop, Eye, FileText, FileUp, Gauge, History, Info, Link2, Scale, Tag, Trash2, Waypoints } from 'lucide-react'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { pluginIcon, usePluginAssetPanels } from '@/components/plugins/PluginsProvider'
import { useInvalidateMedia, type AssetDetail, type AssetKind, type LibraryAsset } from './api'
import { AltTextFields, AssetFacts, FocalPointFields, IdentityFields, RightsFields, useAssetMetadata } from './AssetMetadata'
import type { AssetPanel, AssetPanelProps } from '@separecms/studio'
import { AssetUrlsTab } from './AssetUrlsTab'
import { AssetOptimization, hasOptimization } from './AssetOptimization'
import { SimilarAssets } from './SimilarAssets'
import { AssetVersions } from './AssetVersions'
import { FileVisibility } from './visibility'
import { UsageList } from './dialogs'
import { TimeAgo } from '@/components/app/TimeAgo'

// It draws a chart. Every image field, picker and editor reaches this list, so the chart library loads with the tab.
const AssetTraffic = lazy(() => import('./AssetTraffic').then((m) => ({ default: m.AssetTraffic })))

export type AssetSectionPlacement = 'tab' | 'side'

/** What a section draws from: the file, where it is shown and what the person may do there. */
export interface AssetSectionContext {
  detail: AssetDetail
  asset: LibraryAsset
  kind: AssetKind
  variant: 'page' | 'dialog'
  /** The person may change the file here (assets:write, not a picker). */
  canWrite: boolean
  replace(): void
  remove(): void
  /** Open another section (a tab, or the side cards). */
  show(id: string): void
  /** The file was replaced (a new id) or deleted. */
  gone(newId?: string): void
  /** A link inside the section leaves the quick look (it closes). */
  navigate?(): void
}

export interface AssetSection {
  id: string
  title: string
  icon?: ComponentType<{ className?: string }>
  placement: AssetSectionPlacement
  order: number
  kinds?: AssetKind[]
  permission?: string
  /** Shown for this file at all (data the file must have). Default: yes. */
  when?(ctx: AssetSectionContext): boolean
  /** A count or a short status after the title. */
  badge?(ctx: AssetSectionContext): ReactNode
  /** Side cards: start folded (the rest start open). */
  folded?(ctx: AssetSectionContext): boolean
  render(ctx: AssetSectionContext): ReactNode
  /** The plugin that added it. */
  plugin?: string
  testId?: string
}

const HISTORY_LABEL: Record<string, string> = { upload: 'Uploaded', edit: 'Details edited', delete: 'Deleted', restore: 'Restored' }
const versionsOf = (c: AssetSectionContext) => c.detail.versions?.length ?? 0

/** The core sections. Orders leave room between them for plugins. */
export const CORE_ASSET_SECTIONS: AssetSection[] = [
  // TES-982: who may open the file; it changes at once, with its own confirmation.
  { id: 'visibility', title: 'Visibility', icon: Eye, placement: 'side', order: 5, render: (c) => <FileVisibility detail={c.detail} canWrite={c.canWrite} onNavigate={c.navigate} /> },
  // ---- side: what a person edits (one form, one Save)
  { id: 'alt-text', title: 'Alt text', icon: Accessibility, placement: 'side', order: 10, kinds: ['image', 'vector'], render: () => <AltTextFields /> },
  { id: 'details', title: 'Title, description and tags', icon: Tag, placement: 'side', order: 20, render: () => <IdentityFields /> },
  { id: 'rights', title: 'Credit and licence', icon: Scale, placement: 'side', order: 30, render: () => <RightsFields />,
    folded: (c) => !(c.asset.creditLine || c.asset.license || c.asset.source?.name || c.asset.source?.url) },
  { id: 'focal-point', title: 'Focal point and crop', icon: Crop, placement: 'side', order: 40, kinds: ['image'], when: (c) => c.asset.extension !== 'svg', render: () => <FocalPointFields /> },
  { id: 'optimization', title: 'Optimization', icon: Gauge, placement: 'side', order: 50, kinds: ['image'], when: (c) => hasOptimization(c.detail),
    render: (c) => <AssetOptimization detail={c.detail} onReplaced={(id) => c.gone(id)} /> },
  // ---- tabs: what a person looks up
  { id: 'file', title: 'File', icon: Info, placement: 'tab', order: 10, render: (c) => <AssetFacts detail={c.detail} /> },
  { id: 'usage', title: 'Usage', icon: Waypoints, placement: 'tab', order: 20, badge: (c) => c.detail.usage.count || null, render: (c) => <UsageSection c={c} /> },
  // TES-983: only in the answer for people who read analytics, while the module is on.
  { id: 'traffic', title: 'Traffic', icon: ChartColumn, placement: 'tab', order: 25, when: (c) => !!c.detail.traffic,
    render: (c) => <Suspense fallback={<Skeleton className="h-80 w-full" />}><AssetTraffic traffic={c.detail.traffic!} createdAt={c.asset._createdAt} /></Suspense> },
  { id: 'urls', title: 'URLs and sizes', icon: Link2, placement: 'tab', order: 30, render: (c) => <AssetUrlsTab detail={c.detail} /> },
  { id: 'versions', title: 'Versions', icon: FileUp, placement: 'tab', order: 40, when: (c) => versionsOf(c) > 1, badge: versionsOf, testId: 'asset-versions-tab',
    render: (c) => <AssetVersions detail={c.detail} canWrite={c.canWrite} onRestored={(id) => c.gone(id)} onNavigate={c.navigate} /> },
  { id: 'history', title: 'History', icon: History, placement: 'tab', order: 50, when: (c) => !!c.detail.history, render: (c) => <HistorySection c={c} /> },
  { id: 'similar', title: 'Similar', icon: Copy, placement: 'tab', order: 60, kinds: ['image'], when: (c) => !!c.detail.similar, badge: (c) => c.detail.similar?.length || null,
    render: (c) => <SimilarAssets id={c.asset._id} similar={c.detail.similar!} onNavigate={c.navigate} /> },
]

function UsageSection({ c }: { c: AssetSectionContext }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{c.detail.usage.count ? `Used by ${c.detail.usage.count} document${c.detail.usage.count === 1 ? '' : 's'}.` : 'Not used by any document.'}</p>
        {c.canWrite && (
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={c.replace}><FileUp />Replace file</Button>
            <Button size="sm" variant="ghost" className="text-destructive" onClick={c.remove}><Trash2 />Delete</Button>
          </div>
        )}
      </div>
      <UsageList docs={c.detail.usage.documents} onNavigate={c.navigate} />
    </div>
  )
}

function HistorySection({ c }: { c: AssetSectionContext }) {
  const p = useProject()
  return (
    <div className="space-y-3">
      {c.detail.replacedBy && <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><FileText className="size-4" />An earlier version. <RouterLink className="text-primary hover:underline" to={p.to('media', c.detail.replacedBy)} onClick={c.navigate}>Open the current file</RouterLink></p>}
      <ol className="space-y-3 border-l pl-4" data-testid="asset-history">
        {c.detail.history!.map((h) => (
          <li key={h.rev}>
            <p className="text-sm font-medium">{HISTORY_LABEL[h.kind] ?? 'Edited'}</p>
            <p className="text-xs text-muted-foreground"><TimeAgo date={h.createdAt} />{h.author ? ` · ${h.author.name}` : ''}{h.agent?.label ? ` · via ${h.agent.label}` : ''}</p>
          </li>
        ))}
      </ol>
    </div>
  )
}

/**
 * A plugin's section. TES-837: a side section where the person may write gets `setPending` and `saving`, so its changes
 * join the page's one Save (AssetMetadata's provider holds them).
 */
function PluginSection({ panel, side, ...props }: { panel: AssetPanel & { plugin: string }; side: boolean } & Omit<AssetPanelProps, 'setPending' | 'saving'>) {
  const m = useAssetMetadata()
  const C = panel.component
  const joins = side && !props.readOnly && !!m && !m.readOnly
  const setPending = m?.pendingFor(`plugin:${panel.plugin}.${panel.name}`, panel.title)
  return joins ? <C {...props} setPending={setPending} saving={m.saving} /> : <C {...props} />
}

/** A section ready to draw: its key (`<id>` or `plugin:<plugin>.<name>`), its badge and its content. */
export interface ResolvedSection { key: string; title: string; icon?: ComponentType<{ className?: string }>; badge: ReactNode; folded: boolean; plugin?: string; testId: string; tabTestId: string; content: ReactNode }

/**
 * The sections of one file, core and plugin, sorted by order (then title) within each placement, without those that do
 * not apply (kind, permission, `when`).
 */
export function useAssetSections(c: AssetSectionContext): { side: ResolvedSection[]; tabs: ResolvedSection[] } {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const panels = usePluginAssetPanels(c.kind)
  const reload = async () => { await invalidate() }
  const studioAsset = { ...c.asset, kind: c.kind }
  const plugins: AssetSection[] = panels.map((x) => ({
    id: `plugin:${x.plugin}.${x.name}`, title: x.title, icon: pluginIcon(x.icon), placement: x.placement === 'side' ? 'side' : 'tab', order: typeof x.order === 'number' ? x.order : 100,
    kinds: x.kinds, permission: x.permission, plugin: x.plugin, testId: `asset-panel-${x.plugin}.${x.name}`,
    render: () => (
      <PluginBoundary plugin={x.plugin} where={`the “${x.title}” section`}>
        <PluginSection panel={x} side={x.placement === 'side'} asset={studioAsset} readOnly={!c.canWrite} reload={reload} replaced={(id: string) => { void reload(); c.gone(id) }} />
      </PluginBoundary>
    ),
  }))
  const all = [...CORE_ASSET_SECTIONS, ...plugins].filter((s) => {
    if (s.kinds?.length && !s.kinds.includes(c.kind)) return false
    if (s.permission && !p.can(s.permission)) return false
    try { return s.when ? s.when(c) : true } catch { return false }
  }).sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))
  const resolve = (s: AssetSection): ResolvedSection => ({
    key: s.id, title: s.title, icon: s.icon, plugin: s.plugin, badge: s.badge?.(c) ?? null, folded: !!s.folded?.(c),
    testId: s.plugin ? s.testId! : `asset-section-${s.id}`, tabTestId: s.plugin ? `asset-panel-tab-${s.id.slice(7)}` : (s.testId ?? `asset-tab-${s.id}`),
    content: s.render(c),
  })
  return { side: all.filter((s) => s.placement === 'side').map(resolve), tabs: all.filter((s) => s.placement === 'tab').map(resolve) }
}
