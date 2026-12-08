// 0.30 (TES-327): media library extension points for Studio plugins: buttons in the Media toolbar and in the
// selection bar (`mediaActions`), tabs on the asset detail (`assetPanels`) and tabs in the asset picker of image, file
// and gallery fields (`assetSources`, Sanity's asset sources).
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { TabsContent, TabsTrigger } from '@/components/ui/tabs'
import { useInvalidateMedia } from '@/components/media/api'
import { PluginBoundary } from './PluginBoundary'
import { pluginIcon, usePluginAssetPanels, usePluginMediaActions } from './PluginsProvider'
import type { MediaAction, MediaActionContext, MediaAssetKind, StudioAsset } from './types'

type Action = MediaAction & { plugin: string; pluginTitle: string }

/** Media actions of one placement as buttons. Selection actions get the selected assets of their `kinds`. */
export function PluginMediaActions({ placement, assets }: { placement: MediaAction['placement']; assets?: StudioAsset[] }) {
  const actions = usePluginMediaActions(placement)
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [running, setRunning] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ action: Action; ctx: MediaActionContext } | null>(null)
  if (!actions.length) return null
  const reload = async () => { await invalidate() }
  const entries = actions.map((a) => {
    const matching = placement === 'selection' ? (assets ?? []).filter((x) => !a.kinds?.length || (!!x.kind && a.kinds.includes(x.kind))) : []
    return { a, ctx: { projectId: p.pid, dataset: p.ds, assets: matching, reload } satisfies MediaActionContext }
  }).filter((e) => placement !== 'selection' || e.ctx.assets.length > 0)
  const start = async (a: Action, ctx: MediaActionContext) => {
    if (a.dialog) { setDialog({ action: a, ctx }); return }
    setRunning(`${a.plugin}.${a.name}`)
    try { await a.run?.(ctx) } catch (e) {
      const d = describeError(e)
      toast.error(`${a.title} failed`, { description: `${d.title}${d.description ? ` — ${d.description}` : ''} (plugin ${a.plugin})` })
    } finally { setRunning(null) }
  }
  const D = dialog?.action.dialog
  return (
    <>
      {entries.map(({ a, ctx }) => {
        const key = `${a.plugin}.${a.name}`
        const Icon = pluginIcon(a.icon)
        let off = running !== null
        try { off ||= !!a.disabled?.(ctx) } catch { off = true }
        const label = placement === 'selection' && ctx.assets.length !== assets?.length ? `${a.title} (${ctx.assets.length})` : a.title
        return (
          <Button key={key} type="button" size={placement === 'selection' ? 'sm' : 'default'} variant={placement === 'selection' ? 'ghost' : 'outline'} disabled={off}
            aria-label={placement === 'selection' ? label : undefined} onClick={() => void start(a, ctx)} data-testid={`media-action-${key}`}>
            {running === key ? <Loader2 className="animate-spin" /> : <Icon />}
            <span className={cn(placement === 'selection' && 'hidden sm:inline')}>{label}</span>
          </Button>
        )
      })}
      {dialog && D && (
        <PluginBoundary plugin={dialog.action.plugin} where={`the “${dialog.action.title}” dialog`} compact>
          <D {...dialog.ctx} onClose={() => setDialog(null)} />
        </PluginBoundary>
      )}
    </>
  )
}

const panelValue = (x: { plugin: string; name: string }) => `plugin:${x.plugin}.${x.name}`

/** Asset detail tabs: the triggers (inside the detail's TabsList) and their contents (inside its Tabs). */
export function usePluginAssetTabs(asset: StudioAsset, kind: MediaAssetKind | undefined, readOnly: boolean, onReplaced?: (newId: string) => void) {
  const panels = usePluginAssetPanels(kind)
  const invalidate = useInvalidateMedia()
  const reload = async () => { await invalidate() }
  return {
    triggers: panels.map((x) => {
      const Icon = pluginIcon(x.icon)
      return <TabsTrigger key={panelValue(x)} value={panelValue(x)} className="gap-1" data-testid={`asset-panel-tab-${x.plugin}.${x.name}`}><Icon className="hidden sm:block" />{x.title}</TabsTrigger>
    }),
    contents: panels.map((x) => {
      const C = x.component
      return (
        <TabsContent key={panelValue(x)} value={panelValue(x)} data-testid={`asset-panel-${x.plugin}.${x.name}`}>
          <PluginBoundary plugin={x.plugin} where={`the “${x.title}” asset panel`}><C asset={asset} readOnly={readOnly} reload={reload} replaced={(id: string) => { void reload(); onReplaced?.(id) }} /></PluginBoundary>
        </TabsContent>
      )
    }),
  }
}
