// The Trash's actions, shared by the list and the item page: Restore (as it was, or as a draft), bulk restore and
// Delete permanently (after the Studio's confirmation dialog). Toasts say what happened and offer the next step.
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { restoreWarning, trashApi, trashKey, type TrashItem, type TrashResult } from '@/lib/trash'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'

type Ref = Pick<TrashItem, 'id' | 'title' | 'type' | 'kind'>

export const ASSET_LABEL: Record<string, string> = { 'separe.imageAsset': 'Image', 'separe.fileAsset': 'File' }

export function useTrashActions(o: { onRestored?: (id: string) => void; onPurged?: (ids: string[]) => void } = {}) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const tapi = useMemo(() => trashApi(p.pid, p.ds), [p.pid, p.ds])
  const [busy, setBusy] = useState<string | null>(null)
  const isAdmin = p.can('admin')
  const canRestore = (it: Pick<TrashItem, 'kind' | 'type'>) => (it.kind === 'asset' ? p.can('assets:write') : p.can('content:write') && p.canWriteType(it.type))
  const refresh = () => qc.invalidateQueries({ queryKey: trashKey(p.pid, p.ds) })
  const hrefOf = (it: { kind: string; type: string; id: string }) => (it.kind === 'asset' ? p.to('media', it.id) : p.to('content', it.type, it.id))
  const errorToast = (e: unknown) => { toastError(e) }

  const failed = (r: TrashResult, it?: Ref) => {
    const e = r.error!
    const draftable = e.code === 'restore_conflict' && it && it.kind === 'document'
    toast.error(e.message, { description: e.hint, duration: 10_000, ...(draftable ? { action: { label: 'Restore as draft', onClick: () => void restore(it, 'draft') } } : {}) })
  }
  const restore = async (it: Ref, as?: 'auto' | 'draft') => {
    setBusy(`restore:${it.id}`)
    try {
      const r = await tapi.restore(it.id, as)
      // TES-389: a tree page takes back the child pages its deletion moved up.
      const back = r.children?.movedBack.length ?? 0
      const kids = back ? ` · ${back} child page${back === 1 ? '' : 's'} moved back` : ''
      // TES-620: a draft restore that left the published version behind says so, and where to find it.
      const left = restoreWarning(r)
      toast[left ? 'warning' : 'success'](r.restoredAs === 'draft' ? 'Restored as a draft' : it.kind === 'asset' ? 'File restored' : 'Restored and published', {
        description: `${it.title || it.id}${kids}${left ? `. ${left}` : ''}`, action: { label: 'Open', onClick: () => navigate(hrefOf(it)) }, ...(left ? { duration: 12_000 } : {}),
      })
      o.onRestored?.(it.id)
      refresh()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'restore_conflict') failed({ id: it.id, ok: false, error: { status: e.status, code: e.code, message: e.message, hint: e.hint } }, it)
      else errorToast(e)
    } finally { setBusy(null) }
  }
  /** Restores several items; answers the ids that failed (null when the request itself failed). */
  const restoreMany = async (items: Ref[]): Promise<string[] | null> => {
    if (!items.length) return []
    setBusy('bulk')
    try {
      const r = await tapi.restoreMany(items.map((x) => x.id))
      if (r.restored) toast.success(`${r.restored} item${r.restored === 1 ? '' : 's'} restored`)
      for (const x of r.results.filter((x) => !x.ok).slice(0, 3)) failed(x, items.find((s) => s.id === x.id))
      refresh()
      return r.results.filter((x) => !x.ok).map((x) => x.id)
    } catch (e) { errorToast(e); return null } finally { setBusy(null) }
  }
  /** Deletes permanently after the confirmation dialog; answers whether it ran. */
  const purge = async (list: Pick<TrashItem, 'id' | 'title'>[]): Promise<boolean> => {
    if (!list.length) return false
    const one = list.length === 1
    const ok = await confirmDialog({
      title: one ? `Delete “${list[0].title || list[0].id}” permanently?` : `Delete ${list.length} items permanently?`,
      description: <>{one ? 'It' : 'They'} and {one ? 'its' : 'their'} whole revision history are deleted. Media files nobody else uses are deleted too. <strong>This cannot be undone.</strong></>,
      confirmLabel: 'Delete permanently', destructive: true,
    })
    if (!ok) return false
    setBusy('purge')
    try {
      if (one) await tapi.purge(list[0].id)
      else {
        const r = await tapi.purgeMany(list.map((x) => x.id))
        for (const x of r.results.filter((x) => !x.ok).slice(0, 3)) failed(x)
      }
      toast.success(one ? 'Deleted permanently' : `${list.length} items deleted permanently`)
      o.onPurged?.(list.map((x) => x.id))
      refresh()
      return true
    } catch (e) { errorToast(e); return false } finally { setBusy(null) }
  }
  return { busy, isAdmin, canRestore, restore, restoreMany, purge, hrefOf }
}
