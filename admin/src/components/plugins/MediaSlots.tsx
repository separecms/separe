// 0.30 (TES-327): media library extension points for Studio plugins: buttons in the Media toolbar and items in
// the ⋯ menu of the selection bar (`mediaActions`). The asset detail's sections (`assetPanels`) and AI actions (`assetAiActions`) join the
// detail's registries (components/media/sections.tsx, ai.tsx); the picker's tabs (`assetSources`) are AssetPickerDialog's.
import { useState, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api'
import { useProject } from '@/lib/project'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useInvalidateMedia } from '@/components/media/api'
import { PluginBoundary } from './PluginBoundary'
import { pluginIcon, usePluginMediaActions } from './PluginsProvider'
import type { MediaAction, MediaActionContext, StudioAsset } from '@separecms/studio'

type Action = MediaAction & { plugin: string; pluginTitle: string }

/** The media actions of one placement, ready to run, and the dialog of the one that is open. */
function useMediaActionEntries(placement: MediaAction['placement'], assets?: StudioAsset[]) {
  const actions = usePluginMediaActions(placement)
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [running, setRunning] = useState<string | null>(null)
  const [dialog, setDialog] = useState<{ action: Action; ctx: MediaActionContext } | null>(null)
  const reload = async () => { await invalidate() }
  const start = async (a: Action, ctx: MediaActionContext) => {
    if (a.dialog) { setDialog({ action: a, ctx }); return }
    setRunning(`${a.plugin}.${a.name}`)
    try { await a.run?.(ctx) } catch (e) {
      const d = describeError(e)
      toast.error(`${a.title} failed`, { description: `${d.title}${d.description ? ` — ${d.description}` : ''} (plugin ${a.plugin})` })
    } finally { setRunning(null) }
  }
  const entries = actions.flatMap((a) => {
    const matching = placement === 'selection' ? (assets ?? []).filter((x) => !a.kinds?.length || (!!x.kind && a.kinds.includes(x.kind))) : []
    if (placement === 'selection' && !matching.length) return []
    const ctx = { projectId: p.pid, dataset: p.ds, assets: matching, reload } satisfies MediaActionContext
    const key = `${a.plugin}.${a.name}`
    let off = running !== null
    try { off ||= !!a.disabled?.(ctx) } catch { off = true }
    return [{ key, Icon: pluginIcon(a.icon), off, running: running === key, label: placement === 'selection' && matching.length !== assets?.length ? `${a.title} (${matching.length})` : a.title, run: () => void start(a, ctx) }]
  })
  const D = dialog?.action.dialog
  return {
    entries, running: running !== null,
    dialog: dialog && D ? (
      <PluginBoundary plugin={dialog.action.plugin} where={`the “${dialog.action.title}” dialog`} compact>
        <D {...dialog.ctx} onClose={() => setDialog(null)} />
      </PluginBoundary>
    ) : null,
  }
}

/** The plugin actions next to Upload in Media. */
export function PluginMediaToolbar() {
  const { entries, dialog } = useMediaActionEntries('toolbar')
  return (
    <>
      {entries.map(({ key, Icon, label, off, running, run }) => (
        <Button key={key} type="button" variant="outline" disabled={off} onClick={run} data-testid={`media-action-${key}`}>
          {running ? <Loader2 className="animate-spin" /> : <Icon />}{label}
        </Button>
      ))}
      {dialog}
    </>
  )
}

/**
 * The plugin actions for the selected files of their `kinds`, as items of the selection bar's ⋯ menu (null: there are
 * none). The menu closes when one is chosen, so `dialog` is drawn outside it.
 */
export function usePluginSelectionActions(assets: StudioAsset[]): { items: ReactNode; dialog: ReactNode; running: boolean } {
  const { entries, dialog, running } = useMediaActionEntries('selection', assets)
  const items = entries.length ? entries.map(({ key, Icon, label, off, run }) => <DropdownMenuItem key={key} disabled={off} onSelect={run} data-testid={`media-action-${key}`}><Icon />{label}</DropdownMenuItem>) : null
  return { items, dialog, running }
}
