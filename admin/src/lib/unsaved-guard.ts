// 2026-11-17: keep unsaved changes from being lost by accident. While `dirty`, closing or reloading the tab asks
// (the browser's own prompt), and leaving the page inside the Studio asks first in the Studio's confirm dialog. The
// Studio uses a BrowserRouter (no data router, so no useBlocker), so the guard stands in front of the router itself:
//  - links are caught in the capture phase before React Router sees them;
//  - navigation from code (the command palette, a redirect after an action) passes guardNavigator, which App puts
//    in front of the router's navigator; it asks when the path changes during a click or key press (a query-string change is the page's state, and a
//    navigation after the form's own request, such as save and move on, is the form's);
//  - Back and Forward are caught at popstate, by a listener added before the router's: the browser has moved already, so the
//    guard steps back to the page (the entry's index gives the distance), asks, and repeats the
//    step when the person leaves.
import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { confirmDialog } from '@/components/app/confirm'

const BASE = '/admin'

const DEFAULT_TITLE = 'Leave without saving?'
const DEFAULT_MESSAGE = 'Your changes on this page are not saved yet. Leave without saving?'
// One guard for the page, however many dirty forms it holds: the message of the newest one is asked.
const dirtyForms = new Set<{ message: string; within: boolean; title: string; under?: string }>()
/** TES-1012: every dirty form keeps its changes at this path (tabs of one page with addresses of their own). */
const keptAt = (path: string) => dirtyForms.size > 0 && [...dirtyForms].every((f) => !!f.under && (path === f.under || path.startsWith(`${f.under}/`)))
let asking = false
/** Set while a navigation the person confirmed (or the guard's own step back) passes through. */
let passing = false

const ask = (): Promise<boolean> => {
  if (asking) return Promise.resolve(false)
  asking = true
  const { title, message } = [...dirtyForms].at(-1) ?? { title: DEFAULT_TITLE, message: DEFAULT_MESSAGE }
  return confirmDialog({ title, description: message, confirmLabel: 'Leave', destructive: true }).then((ok) => { asking = false; return ok })
}
const pass = (go: () => void) => { passing = true; try { go() } finally { setTimeout(() => { passing = false }, 0) } }

/**
 * The index of the current history entry: the browser's own (the Navigation API, right across reloads), else the
 * router's `idx` in history.state (it starts again at 0 after a reload, so a step over a reload is not measured there).
 */
const idxNow = (): number | null => {
  const nav = (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation
  return nav?.currentEntry?.index ?? (window.history.state as { idx?: number } | null)?.idx ?? null
}
/** The index of the page the person is on, to measure a Back or Forward step, and its path. */
let here: number | null = null
let herePath = typeof window === 'undefined' ? '' : window.location.pathname

/** The part of the router's navigator the guard stands in front of (react-router's Navigator). */
interface Nav { createHref(to: never): string; push(to: never, state?: unknown, opts?: unknown): void; replace(to: never, state?: unknown, opts?: unknown): void; go(delta: number): void }

/**
 * True while a click or a key press is being handled (and its microtasks): a navigation from code in that moment is
 * the person leaving (the command palette, a section switch). A navigation that comes later, after a request the
 * form itself made (saved and moved on, deleted and back to the list), is the form's own and passes.
 */
let gesture = false
if (typeof window !== 'undefined') {
  const mark = () => { gesture = true; setTimeout(() => { gesture = false }, 0) }
  for (const type of ['click', 'keydown', 'pointerup']) window.addEventListener(type, mark, true)
}

/**
 * The router's navigator with the guard in front (App wraps the NavigationContext with it): every navigation from
 * code (useNavigate, <Navigate>, <Link>) passes here. While a form is dirty, a navigation to another path asks first.
 */
export function guardNavigator<T extends Nav>(nav: T): T {
  const leaves = (to: never) => { const path = new URL(nav.createHref(to), location.href).pathname; return path !== location.pathname && !keptAt(path) }
  const guarded = (go: () => void, leaving: boolean) => {
    if (passing || !dirtyForms.size || !leaving || !gesture) { go(); here = idxNow(); return }
    void ask().then((ok) => { if (ok) pass(() => { go(); here = idxNow() }) })
  }
  return {
    ...nav,
    createHref: (to: never) => nav.createHref(to),
    push: (to: never, state?: unknown, opts?: unknown) => guarded(() => nav.push(to, state, opts), leaves(to)),
    replace: (to: never, state?: unknown, opts?: unknown) => guarded(() => nav.replace(to, state, opts), leaves(to)),
    go: (delta: number) => guarded(() => nav.go(delta), true),
  }
}

// Back and Forward. Registered when this module loads (App imports it), so before the router's own popstate listener:
// listeners of window run in the order they were added, and the router adds its own when it mounts.
if (typeof window !== 'undefined') {
  const h = window.history
  here = idxNow()
  let back = 0 // popstate events of the guard's own step back still to swallow
  window.addEventListener('popstate', (e: PopStateEvent) => {
    const idx = idxNow()
    if (back > 0) { back--; herePath = window.location.pathname; e.stopImmediatePropagation(); return }
    // A step between the views of one page (its query string) keeps the work of a form that says so.
    const within = (window.location.pathname === herePath && [...dirtyForms].every((f) => f.within)) || keptAt(window.location.pathname)
    herePath = window.location.pathname
    if (passing || !dirtyForms.size || within) { here = idx; return }
    const delta = here !== null && idx !== null ? here - idx : 0
    if (!delta) { here = idx; return } // a step that cannot be measured: nothing to step back to
    e.stopImmediatePropagation() // the router never sees the move
    back = 1
    h.go(delta)
    void ask().then((ok) => { if (ok) pass(() => h.go(-delta)) })
  })
}

/**
 * While `dirty`, leaving asks first. `within`: the form keeps its changes while only the query string of the page changes
 * (a page with views at one path, whose state lives above them), so such a step does not ask. `under`: the page's own
 * address, for a page whose tabs have addresses below it: a step between them does not ask either.
 */
export function useUnsavedChangesGuard(dirty: boolean, message = DEFAULT_MESSAGE, { within = false, title = DEFAULT_TITLE, under }: { within?: boolean; under?: string; /** Of the question, when the work at risk is not a form. */ title?: string } = {}) {
  const navigate = useNavigate()
  const entry = useRef<{ message: string; within: boolean; title: string; under?: string }>({ message, within, title })
  entry.current.message = message
  entry.current.title = title
  entry.current.under = under && `${BASE}${under}`
  useEffect(() => {
    if (!dirty) return
    const mine = entry.current
    dirtyForms.add(mine)
    herePath = window.location.pathname
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return
      const url = new URL(a.href, location.href)
      if (url.origin !== location.origin || !url.pathname.startsWith(BASE)) return
      if (url.pathname === location.pathname && (url.search === location.search || within)) return // an anchor or another view of this page
      if (keptAt(url.pathname)) return
      e.preventDefault()
      e.stopPropagation()
      void ask().then((ok) => { if (ok) pass(() => navigate(url.pathname.slice(BASE.length) + url.search + url.hash)) })
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload); document.removeEventListener('click', onClick, true)
      dirtyForms.delete(mine)
    }
  }, [dirty, within, navigate])
}

/** The guard as an element, for a form whose `dirty` is known only after its loading and error returns. */
export function UnsavedChangesGuard({ dirty, message }: { dirty: boolean; message?: string }) {
  useUnsavedChangesGuard(dirty, message)
  return null
}
