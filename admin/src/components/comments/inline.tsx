// feat/comment-attachments: where comments show in the editor (docs/guides/comments.md#where-comments-show-in-the-editor).
//   - CommentMarker: a small speech bubble with the count of open threads on a block, an object block, an array item
//     (a page-builder section): focusable, "2 comments"; a click opens the panel at the thread; hovering or focusing it
//     marks the thread in the panel.
//   - useCommentHighlights: the quoted words of open threads on a Portable Text field, highlighted with the CSS Custom
//     Highlight API: computed from the thread anchors and the editor's DOM after it changes (debounced), never by
//     re-rendering the editor, so typing stays fast. A click on highlighted words opens the thread; the thread hovered
//     in the panel is highlighted stronger. Browsers without the API still show the block marker.
// Resolved threads show nothing inline.
import { useEffect, useId, useRef, useSyncExternalStore, type RefObject } from 'react'
import { MessageSquare } from 'lucide-react'
import { getActiveThread, setActiveThread, subscribeActiveThread, useDocumentComments, type Thread } from '@/lib/comments'
import { cn } from '@/lib/utils'

const useActive = () => useSyncExternalStore(subscribeActiveThread, getActiveThread)

export function CommentMarker({ threads, className, inline }: { threads: Thread[]; className?: string; inline?: boolean }) {
  const c = useDocumentComments()
  const active = useActive()
  if (!c || !threads.length) return null
  const n = threads.length
  const on = threads.some((t) => t.id === active)
  const label = `${n} comment${n === 1 ? '' : 's'}`
  return (
    <button type="button" contentEditable={false} aria-label={label} title={`${label}: open`} data-testid="comment-marker" data-count={n} data-active={on || undefined}
      onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); c.open(threads[0].id) }}
      onMouseEnter={() => setActiveThread(threads[0].id)} onMouseLeave={() => setActiveThread(null)} onFocus={() => setActiveThread(threads[0].id)} onBlur={() => setActiveThread(null)}
      className={cn('z-[2] inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-full border px-1.5 align-middle text-[11px] leading-none font-medium tabular-nums shadow-xs transition-colors select-none',
        'focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none',
        on ? 'border-amber-500 bg-amber-400 text-amber-950 dark:bg-amber-500' : 'border-amber-500/40 bg-amber-100 text-amber-900 hover:bg-amber-200 dark:border-amber-400/40 dark:bg-amber-400/15 dark:text-amber-200 dark:hover:bg-amber-400/25',
        inline && 'mx-1 -translate-y-px', className)}>
      <MessageSquare className="size-3" aria-hidden />{n}
    </button>
  )
}

/** The open threads anchored to one block (or array item) of `field`. */
export function useBlockThreads(field: string | undefined, key: string | undefined): Thread[] {
  const c = useDocumentComments()
  return c?.forBlock && field && key ? c.forBlock(field, key) : []
}

// ------------------------------------------------------------------------------------------------ text highlights

type Hit = { range: Range; thread: string }
const registry = new Map<string, Hit[]>()
const supported = () => typeof CSS !== 'undefined' && 'highlights' in CSS && typeof (globalThis as { Highlight?: unknown }).Highlight === 'function'

function paint() {
  if (!supported()) return
  const H = (globalThis as unknown as { Highlight: new (...r: Range[]) => unknown }).Highlight
  const all = [...registry.values()].flat()
  const active = getActiveThread()
  const reg = (CSS as unknown as { highlights: Map<string, unknown> }).highlights
  reg.set('separe-comment', new H(...all.filter((h) => h.thread !== active).map((h) => h.range)))
  reg.set('separe-comment-active', new H(...all.filter((h) => h.thread === active).map((h) => h.range)))
}
subscribeActiveThread(paint)

/** The DOM range of `text` in a block (whitespace collapsed like the anchor), skipping non-editable parts (markers). */
export function findText(block: Element, text: string): Range | null {
  const want = text.replace(/…$/, '').replace(/\s+/g, ' ').trim()
  if (!want) return null
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => ((n.parentElement?.closest('[contenteditable="false"]') && n.parentElement.closest('[contenteditable="false"]') !== block.closest('[contenteditable="false"]')) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  let flat = ''
  const map: [Text, number][] = []
  let lastSpace = true
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const s = n.data
    for (let i = 0; i < s.length; i++) {
      const ch = s[i] === '﻿' ? '' : /\s/.test(s[i]) ? ' ' : s[i]
      if (!ch || (ch === ' ' && lastSpace)) continue
      flat += ch
      map.push([n, i])
      lastSpace = ch === ' '
    }
  }
  const at = flat.indexOf(want)
  if (at < 0) return null
  const [sn, so] = map[at]
  const [en, eo] = map[at + want.length - 1]
  const r = document.createRange()
  r.setStart(sn, so)
  r.setEnd(en, eo + 1)
  return r
}

function threadAt(x: number, y: number, hits: Hit[]): string | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null }
  const pos = doc.caretPositionFromPoint?.(x, y)
  const node = pos?.offsetNode ?? doc.caretRangeFromPoint?.(x, y)?.startContainer
  const offset = pos?.offset ?? doc.caretRangeFromPoint?.(x, y)?.startOffset ?? 0
  if (!node) return null
  for (const h of hits) { try { if (h.range.isPointInRange(node, offset)) return h.thread } catch { /* another document */ } }
  return null
}

/**
 * Highlight the quoted words of the open threads on the Portable Text field `field` inside `root`. Re-computed when the
 * threads change, and after the editor's DOM changed (debounced): the editor itself never re-renders for it.
 */
export function useCommentHighlights(root: RefObject<HTMLElement | null>, field: string) {
  const c = useDocumentComments()
  const id = useId()
  const threads = c?.textThreads?.(field) ?? []
  const sig = threads.map((t) => `${t.id}:${t.anchor?.block}:${t.anchor?.text}`).join('|')
  const latest = useRef(threads)
  latest.current = threads
  useEffect(() => {
    const el = root.current
    if (!el || !supported()) return
    if (!sig) { registry.delete(id); paint(); return }
    let timer: ReturnType<typeof setTimeout> | undefined
    const compute = () => {
      const hits: Hit[] = []
      for (const t of latest.current) {
        const block = el.querySelector(`[data-block-key="${CSS.escape(t.anchor!.block!)}"]`)
        const r = block && findText(block, t.anchor!.text!)
        if (r) hits.push({ range: r, thread: t.id })
      }
      registry.set(id, hits)
      paint()
    }
    compute()
    const mo = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(compute, 200) })
    mo.observe(el, { subtree: true, childList: true, characterData: true })
    const hits = () => registry.get(id) ?? []
    const onClick = (e: MouseEvent) => {
      if (window.getSelection()?.toString()) return // selecting words is not opening a thread
      const t = threadAt(e.clientX, e.clientY, hits())
      if (t) c?.open(t)
    }
    let raf = 0
    const onMove = (e: MouseEvent) => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const t = threadAt(e.clientX, e.clientY, hits())
        if (t) { setActiveThread(t); el.style.cursor = 'pointer' } else if (el.style.cursor) { el.style.cursor = ''; if (hits().some((h) => h.thread === getActiveThread())) setActiveThread(null) }
      })
    }
    el.addEventListener('click', onClick)
    el.addEventListener('mousemove', onMove)
    return () => { clearTimeout(timer); cancelAnimationFrame(raf); mo.disconnect(); el.removeEventListener('click', onClick); el.removeEventListener('mousemove', onMove); registry.delete(id); paint() }
  }, [sig, root, id]) // eslint-disable-line react-hooks/exhaustive-deps
}
