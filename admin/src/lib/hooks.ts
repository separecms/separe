import { useEffect, useRef, useState, useSyncExternalStore, type Ref, type RefCallback, type RefObject } from 'react'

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

/** Global keyboard shortcut. combo like 'mod+s', 'mod+enter', 'mod+k'. */
export function useHotkey(combo: string, handler: (e: KeyboardEvent) => void, enabled = true) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!enabled) return
    const parts = combo.toLowerCase().split('+')
    const key = parts.pop()!
    const needMod = parts.includes('mod')
    const needShift = parts.includes('shift')
    const needAlt = parts.includes('alt') // 0.44: with Alt (⌥ on a Mac turns ⌥I into "ˆ"), letters match by their key code
    const on = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase()
      const letter = needAlt && /^[a-z]$/.test(key) ? e.code === `Key${key.toUpperCase()}` : false
      if (!letter && k !== key && !(key === 'enter' && k === 'enter')) return
      if (needAlt && (!e.altKey || e.getModifierState?.('AltGraph'))) return // AltGr (Ctrl+Alt on Windows) types characters
      if (needMod !== (e.metaKey || e.ctrlKey)) return
      if (needShift !== e.shiftKey) return
      ref.current(e)
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [combo, enabled])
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
export function useScrollFade<T extends HTMLElement>(enabled = true) {
  const ref = useRef<T>(null)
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
