// TES-788: Peek, the read-only card of a document opened with Space (or a row's hover button, PeekButton) in document
// lists, Tasks, a release and the calendar. It floats beside the list and leaves the focus in the list: Space closes
// it, Esc too, J and K move along the list and the card follows the focused row (desktop first). Its actions (Open, Publish) come from the action registry (lib/actions.ts) and go to the ⌘K palette
// too. One host per project (ProjectLayout); a list only marks its rows (lib/peek.ts).
// TES-787: the host also preloads on intent: a pointer resting on, or the focus reaching, a peekable row (or an
// element with `data-prefetch`) reads the document, a type's views or a release into the cache after a short delay,
// with the same query keys the screens use. Never for a type the person may not read.
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Eye, X } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { needsReview } from '@/lib/reviews'
import { qk, useDocInfo } from '@/lib/queries'
import { baseId } from '@/lib/schema'
import { useShortcut } from '@/lib/hooks'
import { closePeek, openPeek, peekStore, peekTargetOf, togglePeek, type PeekTarget } from '@/lib/peek'
import { prefetchKey, prefetchOf, spaceAction, type PrefetchSpec } from '@/lib/instant-core'
import { useScreenActions, type ScreenAction } from '@/lib/actions'
import { bulkApi, reasonLabel } from '@/lib/bulk'
import { releaseKeys, releasesApi } from '@/lib/releases'
import { invalidateDesk } from '@/components/structure/api'
import { viewsApi, viewsKey } from '@/screens/pages/api'
import { errorReason } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DocumentPeekCard } from './DocumentPeek'
import { ActionButtons } from './ActionItems'
import { usePrivateFilesCheck } from '@/components/media/visibility' // TES-982

/** A list marks its rows with these (one import for a list: the attributes and the button). */
export { peekAttrs } from '@/lib/peek'

/** How long a pointer or the focus rests on a row before its data is preloaded. */
const INTENT_MS = 120

/** Elements Space peeks from: the row itself, its link, or a control that stands for the row (`data-peek-key`). */
function keyTarget(el: Element | null): PeekTarget | null {
  // Content's lists and tables name their rows (for the preload) but have no Peek: the editor opens beside them.
  if (!el || !el.closest('[data-peek-id]') || el.closest('[data-peek-off]')) return null
  return el.matches('[data-peek-id], a[href], [data-peek-key], [data-desk-item]') ? peekTargetOf(el) : null
}

/** The row of a peeked document: the one with the focus in it, else the first on the screen. */
function rowOf(id: string): HTMLElement | null {
  const active = document.activeElement?.closest<HTMLElement>('[data-peek-id]')
  if (active?.getAttribute('data-peek-id') === id) return active
  return document.querySelector<HTMLElement>(`[data-peek-id="${CSS.escape(id)}"]`)
}
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
function focusRow(row: HTMLElement | null) {
  if (!row) return
  const el = row.matches(FOCUSABLE) ? row : row.querySelector<HTMLElement>(`[data-peek-key], [data-desk-item], ${FOCUSABLE}`)
  el?.focus({ preventScroll: false })
  el?.scrollIntoView({ block: 'nearest' })
}
/** Space on a button clicks it when the key comes up: after a peek, that click must not happen. */
function swallowSpaceUp() {
  const up = (e: KeyboardEvent) => { if (e.key === ' ') { e.preventDefault(); e.stopPropagation() } }
  window.addEventListener('keyup', up, { capture: true, once: true })
}

export function PeekHost() {
  const p = useProject()
  const t = peekStore.use()
  const { pathname } = useLocation()
  usePrefetchOnIntent()

  // Another screen, project or dataset: the card closes.
  const first = useRef(true)
  useEffect(() => { if (first.current) { first.current = false; return } closePeek() }, [pathname, p.pid, p.ds])

  // Space: peek at the focused row, again to close. Never while typing, in the editor's form or under a dialog.
  useShortcut('list.peek', (e) => {
    const focused = keyTarget(document.activeElement)
    const idle = !document.activeElement || document.activeElement === document.body || document.activeElement.id === 'main'
    const a = spaceAction(peekStore.get(), focused && p.canReadType(focused.type) ? focused : null, idle)
    if (a.kind === 'none') return
    e.preventDefault()
    swallowSpaceUp()
    if (a.kind === 'open') openPeek(a.target)
    else closePeek()
  })
  // Esc closes the card; a dialog or menu over it closes first.
  useShortcut('peek.close', (e) => {
    if (document.querySelector('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')) return
    e.preventDefault()
    closePeek()
  }, !!t)
  // J / K move along the list while the card is open; the card follows (the document list leaves them to this).
  const step = (d: 1 | -1) => (e: KeyboardEvent) => {
    const cur = peekStore.get()
    const row = cur ? rowOf(cur.id) : null
    if (!row) return
    const list = row.closest('[data-peek-list]') ?? row.parentElement ?? document.body
    const rows = [...list.querySelectorAll<HTMLElement>('[data-peek-id]')].filter((r) => r.getClientRects().length > 0)
    const next = rows[rows.indexOf(row) + d]
    e.preventDefault()
    if (!next) return
    focusRow(next)
    const target = peekTargetOf(next)
    if (target && p.canReadType(target.type)) openPeek(target)
  }
  useShortcut('list.next', step(1), !!t)
  useShortcut('list.prev', step(-1), !!t)
  // The card follows the focus along the list (Tab, arrow keys, a click on another row).
  useEffect(() => {
    if (!t) return
    const on = (e: FocusEvent) => {
      // Only while a card is open: closing moves the focus back to the row before this listener is removed (the
      // effect cleans up after the next render), and that focus must not open the card again.
      const cur = peekStore.get()
      if (!cur) return
      const f = keyTarget(e.target as Element)
      if (f && f.id !== cur.id && p.canReadType(f.type)) openPeek(f)
    }
    document.addEventListener('focusin', on)
    return () => document.removeEventListener('focusin', on)
  }, [!!t]) // eslint-disable-line react-hooks/exhaustive-deps

  const shown = t && p.canReadType(t.type) ? t : null
  const close = () => { const id = peekStore.get()?.id; closePeek(); if (id) focusRow(rowOf(id)) }
  if (!shown) return null
  return (
    <aside role="complementary" aria-label="Peek" data-testid="peek-panel"
      className="fixed top-16 right-3 z-40 flex max-h-[calc(100dvh-5rem)] w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-xl animate-in fade-in-0 slide-in-from-right-2">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b pr-1.5 pl-4 text-xs text-muted-foreground">
        <Eye className="size-3.5" aria-hidden /><span className="font-medium text-foreground">Peek</span>
        <span className="ml-auto hidden items-center gap-1 lg:flex" aria-hidden><Kbd>Space</Kbd>or<Kbd>Esc</Kbd>closes,<Kbd>J</Kbd><Kbd>K</Kbd>move</span>
        <Tooltip><TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="ml-auto lg:ml-0" aria-label="Close the peek" onClick={close} data-testid="peek-close"><X /></Button>
        </TooltipTrigger><TooltipContent>Close (Space, Esc)</TooltipContent></Tooltip>
      </div>
      <div className="min-h-0 overflow-y-auto"><PeekCard t={shown} /></div>
    </aside>
  )
}

/** The card with its actions: Open, and Publish for whoever may publish the type. */
function PeekCard({ t }: { t: PeekTarget }) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const id = baseId(t.id)
  const info = useDocInfo(p.papi, p.pid, p.ds, id)
  const [busy, setBusy] = useState<string | null>(null)
  const href = t.href ?? p.to('content', t.type, id)
  const mayPublish = p.can('content:publish') && p.canWriteType(t.type)
  const errors = info.data?.validation.errors.length ?? 0
  const title = t.title ?? id
  const privateFilesOk = usePrivateFilesCheck()
  const publish = async () => {
    setBusy('document.publish')
    try {
      if (!(await privateFilesOk(info.data?.validation.warnings ?? []))) return // TES-982: as in the editor
      const r = await bulkApi(p.pid, p.ds).run({ ids: [id], action: 'publish' })
      const one = r.results[0]
      if (!one || one.status !== 'ok') {
        toast.error('Could not publish', { description: [reasonLabel(one?.code), one?.message, one?.hint].filter(Boolean).join(' — ') || undefined })
        return
      }
      toast.success('Published', { description: title })
    } catch (e) {
      toast.error('Could not publish', { description: errorReason(e) })
    } finally {
      setBusy(null)
      void qc.invalidateQueries({ queryKey: qk.info(p.pid, p.ds, id) })
      void qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds] })
      void qc.invalidateQueries({ queryKey: qk.overview(p.pid, p.ds) })
      void qc.invalidateQueries({ queryKey: releaseKeys.all(p.pid, p.ds) })
      invalidateDesk(qc, p.pid, p.ds)
    }
  }
  const actions: ScreenAction[] = [
    { id: 'document.open', testId: 'peek-open', run: () => { closePeek(); navigate(href) } },
    ...(mayPublish ? [{
      id: 'document.publish', testId: 'peek-publish', run: () => void publish(),
      disabled: p.typeLocked(t.type) ? 'This type is locked: its documents cannot be published.'
        : !info.data ? true
        : !info.data.draft ? 'Nothing to publish: the document is published as it is.'
        : needsReview(info.data) ? (info.data.review!.state === 'open' ? 'It waits for a review before it is published.' : 'It is published after a review: open the document and request it.') // TES-584
        : errors ? `Fix ${errors} validation error${errors === 1 ? '' : 's'} first: open the document.` : false,
    } satisfies ScreenAction] : []),
  ]
  // The palette offers the same actions while the card is open.
  useScreenActions('peek', { kind: 'document', key: id, title, actions })
  return <DocumentPeekCard id={id} type={t.type} title={t.title} testId="document-peek" fields actions={<ActionButtons actions={actions} busy={busy} />} />
}

/**
 * The small button of a peekable row (hover or focus shows it; on a touch screen it always shows). Rows that reveal it
 * on hover carry the `group/peek` class.
 */
export function PeekButton({ target, className, reveal = 'always' }: { target: PeekTarget; className?: string; reveal?: 'always' | 'hover' }) {
  const p = useProject()
  const open = peekStore.use()?.id === target.id
  if (!p.canReadType(target.type)) return null
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Peek" aria-pressed={open} data-peek-key="" data-testid="peek-button"
        className={cn('relative z-10 shrink-0 text-muted-foreground', reveal === 'hover' && !open && 'opacity-0 group-hover/peek:opacity-100 group-focus-within/peek:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100', open && 'text-foreground', className)}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); togglePeek(target) }}>
        <Eye />
      </Button>
    </TooltipTrigger><TooltipContent>Peek (Space)</TooltipContent></Tooltip>
  )
}

/** Preload on intent (see the header). */
function usePrefetchOnIntent() {
  const p = useProject()
  const qc = useQueryClient()
  const latest = useRef(p)
  latest.current = p
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let pending = ''
    const fire = (s: PrefetchSpec) => {
      const c = latest.current
      if (s.kind === 'doc') {
        if (!c.canReadType(s.type)) return
        const id = baseId(s.id)
        void qc.prefetchQuery({ queryKey: qk.info(c.pid, c.ds, id), queryFn: () => c.papi.info(c.ds, id), retry: false })
      } else if (s.kind === 'type') {
        if (!c.canReadType(s.type)) return
        void qc.prefetchQuery({ queryKey: viewsKey(c.pid, c.ds, s.type), queryFn: () => viewsApi(c).listWithHeader(s.type), staleTime: 30_000, retry: false })
      } else {
        void qc.prefetchQuery({ queryKey: releaseKeys.one(c.pid, c.ds, s.id), queryFn: () => releasesApi(c.pid, c.ds).get(s.id), retry: false })
      }
    }
    const intent = (e: Event) => {
      const s = prefetchOf(e.target)
      const k = s ? prefetchKey(s) : ''
      if (k === pending) return
      clearTimeout(timer)
      pending = k
      if (s) timer = setTimeout(() => fire(s), INTENT_MS)
    }
    document.addEventListener('pointerover', intent, { passive: true })
    document.addEventListener('focusin', intent)
    return () => { clearTimeout(timer); document.removeEventListener('pointerover', intent); document.removeEventListener('focusin', intent) }
  }, [qc])
}

