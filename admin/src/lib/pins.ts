// TES-779: the person's pins of the calm sidebar (kind `pin` of /v1/views, src/views/pins.ts): the list, pin, unpin
// and move, and the pin action of what is open (the editor's document menu, a view's ⋯, a Structure item's ⋯, and ⌘K
// through the action registry, lib/actions.ts). The paths and the role defaults are in lib/calm-nav.ts.
import { PinOff } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { savedViewsApi } from './saved-views'
import { toastError } from './toast'
import type { ProjectCtxValue } from './project'
import { PIN_LIMIT, type Pin } from './calm-nav'
import type { ScreenAction } from './actions'
import { useCalm } from '@/components/app/theme'

export const pinsKey = (pid: string) => ['pins', pid] as const
const pinsApi = (pid: string) => savedViewsApi<Pin>('pin', { scope: `project:${pid}` })

/** The person's pins in this project, in their order (only fetched in the calm look). */
export function usePins(pid: string, enabled: boolean) {
  return useQuery({ queryKey: pinsKey(pid), queryFn: () => pinsApi(pid).list(), enabled, staleTime: 30_000 })
}

/** Pin, unpin and move; each refreshes the list and says what happened. */
export function usePinActions(p: Pick<ProjectCtxValue, 'pid' | 'ds'>) {
  const qc = useQueryClient()
  const done = () => qc.invalidateQueries({ queryKey: pinsKey(p.pid) })
  const pin = useMutation({
    mutationFn: (v: { target: string; label?: string }) => pinsApi(p.pid).save({ target: v.target, label: v.label, dataset: v.target.startsWith('doc:') ? p.ds : undefined }),
    onSuccess: (r) => { done(); toast.success(r.created ? `Pinned “${r.view.label}”` : `“${r.view.label}” is pinned already`) },
    onError: (e) => toastError(e),
  })
  const unpin = useMutation({
    mutationFn: (v: { id: string; label: string }) => pinsApi(p.pid).remove(v.id),
    onSuccess: (_r, v) => { done(); toast.success(`Unpinned “${v.label}”`) },
    onError: (e) => toastError(e),
  })
  const move = useMutation({
    mutationFn: (v: { id: string; position: number }) => pinsApi(p.pid).put(v.id, { position: v.position }),
    onSuccess: done,
    onError: (e) => toastError(e),
  })
  return { pin, unpin, move }
}

/** Is a target pinned? Its pin, for unpinning. */
export const pinOf = (pins: Pin[] | undefined, target: string) => pins?.find((x) => x.target === target)
export const pinsFull = (pins: Pin[] | undefined) => (pins?.length ?? 0) >= PIN_LIMIT

/**
 * The pin action of what is open (lib/actions.ts `document.pin`, `view.pin`, `place.pin`) for the screen's menu and ⌘K:
 * "Pin …", or "Unpin …" when it is pinned. Only in the calm look (its sidebar shows the pins); null otherwise and while
 * the target is not known. With 7 pins it is disabled with the reason.
 */
export function usePinAction(p: Pick<ProjectCtxValue, 'pid' | 'ds'>, id: 'document.pin' | 'view.pin' | 'place.pin', target: string | null, label: string): ScreenAction | null {
  const calm = useCalm()
  const pins = usePins(p.pid, calm && !!target).data
  const { pin, unpin } = usePinActions(p)
  if (!calm || !target) return null
  const pinned = pinOf(pins, target)
  if (pinned) return { id, label: id === 'document.pin' ? 'Unpin from the sidebar' : id === 'view.pin' ? 'Unpin this view' : 'Unpin this place', icon: PinOff, testId: 'pin-toggle', run: () => unpin.mutate({ id: pinned.id, label: pinned.label }) }
  return { id, testId: 'pin-toggle', disabled: pinsFull(pins) ? `${PIN_LIMIT} pins at most: unpin one first` : undefined, run: () => pin.mutate({ target, label: label || undefined }) }
}
