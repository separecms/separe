// TES-779: the person's pins of the sidebar (kind `pin` of /v1/views, src/views/pins.ts): the list, pin, unpin
// and move, and the pin action of what is open (the editor's document menu, a view's ⋯, a Structure item's ⋯, and ⌘K
// through the action registry, lib/actions.ts). The paths and the role defaults are in lib/nav-rules.ts.
import { PinOff } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { savedViewsApi } from './saved-views'
import { qk } from './queries'
import { toastError } from './toast'
import type { ProjectCtxValue } from './project'
import { PIN_LIMIT, type Pin } from './nav-rules'
import type { ScreenAction } from './actions'

export const pinsKey = (pid: string) => ['pins', pid] as const
const pinsApi = (pid: string) => savedViewsApi<Pin>('pin', { scope: `project:${pid}` })

/** The person's pins in this project, in their order. */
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
 * "Pin …", or "Unpin …" when it is pinned; null while the target is not known. With 7 pins it is disabled with the reason.
 */
export function usePinAction(p: Pick<ProjectCtxValue, 'pid' | 'ds'>, id: 'document.pin' | 'view.pin' | 'place.pin', target: string | null, label: string): ScreenAction | null {
  const pins = usePins(p.pid, !!target).data
  const { pin, unpin } = usePinActions(p)
  if (!target) return null
  const pinned = pinOf(pins, target)
  if (pinned) return { id, label: id === 'document.pin' ? 'Unpin from the sidebar' : id === 'view.pin' ? 'Unpin this view' : 'Unpin this place', icon: PinOff, testId: 'pin-toggle', run: () => unpin.mutate({ id: pinned.id, label: pinned.label }) }
  return { id, testId: 'pin-toggle', disabled: pinsFull(pins) ? `${PIN_LIMIT} pins at most: unpin one first` : undefined, run: () => pin.mutate({ target, label: label || undefined }) }
}

/** The server's cap (src/structure/pins.ts). */
const TOP_LIMIT = 10
/**
 * TES-883: pin a document type to the top of Content for everyone in the project (`settings.content.pinned`), for its
 * admins; null for anyone else. A person's own pins, in the sidebar, are usePinAction above.
 */
export function usePinTopAction(p: ProjectCtxValue, type: string | undefined): ScreenAction | null {
  const qc = useQueryClient()
  const pinned = p.project.settings.content?.pinned ?? []
  const title = p.schema.types.find((t) => t.name === type)?.title ?? type
  const on = !!type && pinned.includes(type)
  const save = useMutation({
    mutationFn: () => p.papi.patchProject({ settings: { content: { pinned: on ? pinned.filter((t) => t !== type) : [...pinned, type!] } } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: qk.project(p.pid) })
      await qc.invalidateQueries({ queryKey: ['structure', p.pid] })
      toast.success(on ? `“${title}” is not pinned to the top of Content any more` : `“${title}” is at the top of Content for everyone`)
    },
    onError: (e) => toastError(e),
  })
  if (!type || !p.can('admin')) return null
  if (on) return { id: 'type.pinTop', label: 'Unpin from the top for everyone', icon: PinOff, testId: 'pin-top-toggle', run: () => save.mutate() }
  return { id: 'type.pinTop', testId: 'pin-top-toggle', disabled: pinned.length >= TOP_LIMIT ? `${TOP_LIMIT} types at most: unpin one first` : undefined, run: () => save.mutate() }
}
