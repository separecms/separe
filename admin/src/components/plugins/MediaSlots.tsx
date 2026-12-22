// 0.30 (TES-327): media library extension points for Studio plugins: buttons in the Media toolbar and in the
// selection bar (`mediaActions`). The asset detail's sections (`assetPanels`) and AI actions (`assetAiActions`) join the
// detail's registries (components/media/sections.tsx, ai.tsx); the picker's tabs (`assetSources`) are AssetPickerDialog's.
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useInvalidateMedia } from '@/components/media/api'
import { PluginBoundary } from './PluginBoundary'
import { pluginIcon, usePluginMediaActions } from './PluginsProvider'
import type { MediaAction, MediaActionContext, StudioAsset } from '@separecms/studio'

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
