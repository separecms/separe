import { useEffect, useRef, useState, useSyncExternalStore, type Ref, type RefCallback, type RefObject } from 'react'
import { SHORTCUTS, isSingleKey, isTypingTarget, matchesCombo, parseCombo, type ShortcutId } from './shortcuts'

export function useMediaQuery(q: string) {
  return useSyncExternalStore(
    (cb) => { const m = matchMedia(q); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb) },
    () => matchMedia(q).matches,
  )
}

export const storage = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('separe.' + k); return v === null ? d : JSON.parse(v) } catch { return d } },
  set(k: string, v: unknown) { try { localStorage.setItem('separe.' + k, JSON.stringify(v)) } catch { /* private mode */ } },
}
export function useStoredState<T>(key: string, initial: T) {
  const [v, setV] = useState<T>(() => storage.get(key, initial))
  useEffect(() => storage.set(key, v), [key, v])
  return [v, setV] as const
}

/**
 * Where single keys (J, X, /, `?`, G then C) stay quiet (TES-786): while typing (inputs, selects, the Portable Text
 * editor and other contenteditable), inside the editor's form, and under an open dialog, menu or list box.
 */
export function singleKeyBlocked(e: KeyboardEvent): boolean {
  const t = e.target
  if (isTypingTarget(t) || isTypingTarget(document.activeElement)) return true
  if (t instanceof Element && t.closest('[data-editor-form]')) return true
  return !!document.querySelector('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')
}

/** The last two keys pressed (no modifiers), for sequences such as G then C. */
const SEQUENCE_MS = 1500
const keys: { prev: { key: string; at: number } | null; last: { key: string; at: number } | null; on: boolean } = { prev: null, last: null, on: false }
function trackKeys() {
  if (keys.on || typeof window === 'undefined') return
  keys.on = true
  window.addEventListener('keydown', (e) => {
    keys.prev = keys.last
    keys.last = e.metaKey || e.ctrlKey || e.altKey || e.repeat || singleKeyBlocked(e) ? null : { key: e.key.toLowerCase(), at: Date.now() }
  }, true)
}

/**
 * TES-786: a keyboard shortcut of the registry (lib/shortcuts.ts). The registry holds its keys; single keys and
 * sequences never fire where `singleKeyBlocked` says; a shortcut another handler already took (defaultPrevented) is
 * left alone.
 */
export function useShortcut(id: ShortcutId, handler: (e: KeyboardEvent) => void, enabled = true) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!enabled) return
    trackKeys()
    const combos = SHORTCUTS[id].keys.map(parseCombo)
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      for (const c of combos) {
        if (!matchesCombo(e, c)) continue
        if (c.sequence && !(keys.prev?.key === c.sequence && Date.now() - keys.prev.at < SEQUENCE_MS)) continue
        if (isSingleKey(c) && singleKeyBlocked(e)) continue
        if (c.sequence) keys.last = null // G C C is not two jumps
        ref.current(e)
        return
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [id, enabled])
}

export function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

/** Re-render periodically (for "x seconds ago" labels); `0` never does. */
export function useNow(ms = 10_000) {
  const [, set] = useState(0)
  useEffect(() => { if (!ms) return; const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t) }, [ms])
}

/**
 * 0.16 WS-J: a scroll cue for strips that scroll sideways (page tabs, tables). While content is hidden past an edge, that
 * edge fades out (a CSS mask), and the element gets `data-scroll-start` / `data-scroll-end`. Returns the ref to attach.
 */
export function useScrollFade<T extends HTMLElement>(enabled = true, /** TES-820: told when an edge starts or stops hiding content. */ onEdges?: (start: boolean, end: boolean) => void) {
  const ref = useRef<T>(null)
  const edges = useRef(onEdges)
  edges.current = onEdges
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    const update = () => {
      const max = el.scrollWidth - el.clientWidth
      const start = max > 1 && el.scrollLeft > 1
      const end = max > 1 && max - el.scrollLeft > 1
      el.toggleAttribute('data-scroll-start', start)
      el.toggleAttribute('data-scroll-end', end)
      const w = '2rem'
      el.style.maskImage = start || end ? `linear-gradient(to right, ${start ? `transparent, #000 ${w}` : '#000'}, ${end ? `#000 calc(100% - ${w}), transparent` : '#000'})` : ''
      edges.current?.(start, end)
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    const mo = new MutationObserver(update)
    mo.observe(el, { childList: true, subtree: true, characterData: true })
    return () => { el.removeEventListener('scroll', update); ro.disconnect(); mo.disconnect(); el.style.maskImage = '' }
  }, [enabled])
  return ref
}

/** Merges refs (callback or object) into one callback ref. */
export function mergeRefs<T>(...refs: (Ref<T> | undefined)[]): RefCallback<T> {
  return (node) => { for (const r of refs) { if (typeof r === 'function') r(node); else if (r) (r as RefObject<T | null>).current = node } }
}
