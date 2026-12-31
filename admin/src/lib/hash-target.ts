// TES-885: a page opened at one of its settings (…/settings/media#m-alt, /instance/site#address-search). The screens are
// lazy and load their data first, so the element appears late and moves while the page settles: wait for it, scroll to
// it, and scroll again once unless the person has started to use the page. Its row or section is marked for a moment and
// takes the keyboard focus. What is folded away under "Advanced" opens by itself (useHashInside).
import { useEffect, useState, type RefObject } from 'react'
import { useLocation } from 'react-router'

function find(hash: string): HTMLElement | null {
  if (hash.length < 2) return null
  let id = hash.slice(1)
  try { id = decodeURIComponent(id) } catch { /* a stray % in a typed address: as it is */ }
  // A plugin's setting whose control has no id of its own (a list of types) is its row.
  return document.getElementById(id) ?? (id.startsWith('setting-') ? document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(id.slice(8))}"]`) : null)
}
/** What a target stands for: a control or a heading is an anchor of its row or section. */
const frameOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-setting]') ?? el.closest<HTMLElement>('section') ?? el

/** Scrolls the page's own scroller only: scrollIntoView() also moves the app's frame, which hides the top bar. */
export function scrollToFrame(frame: HTMLElement) {
  let box = frame.parentElement
  while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement
  const top = frame.getBoundingClientRect().top
  // With a little of what is above it in sight. Server admin scrolls the document, under a sticky top bar.
  if (box) box.scrollBy({ top: top - box.getBoundingClientRect().top - 32 })
  else window.scrollBy({ top: top - 80 })
}

/** The shells of Settings and Server admin call it once; every page in them can then be opened at an element's id. */
export function useHashTarget() {
  const { hash, key } = useLocation()
  useEffect(() => {
    if (hash.length < 2) return
    let settled: number | undefined
    let faded: number | undefined
    let tries = 0
    let marked: HTMLElement | null = null
    const events = ['wheel', 'keydown', 'pointerdown'] as const
    const stop = () => { window.clearInterval(poll); window.clearTimeout(settled); events.forEach((e) => window.removeEventListener(e, stop)) }
    const poll = window.setInterval(() => {
      const el = find(hash)
      if (!el || el.closest('[hidden]')) { if (++tries > 80) stop(); return }
      window.clearInterval(poll)
      marked = frameOf(el)
      scrollToFrame(marked)
      marked.dataset.found = ''
      // A control takes the focus itself; a section or a heading is made focusable for this.
      if (!el.matches('input, select, textarea, button, a[href]')) el.tabIndex = -1
      el.focus({ preventScroll: true })
      settled = window.setTimeout(() => {
        if (marked?.isConnected) scrollToFrame(marked)
        // The palette and a menu give the focus back when they close, which can be after this page showed.
        if (el.isConnected && document.activeElement === document.body) el.focus({ preventScroll: true })
        stop()
      }, 900)
      faded = window.setTimeout(() => { if (marked) delete marked.dataset.found }, 2400)
    }, 60)
    events.forEach((e) => window.addEventListener(e, stop, { passive: true }))
    return () => { stop(); window.clearTimeout(faded); if (marked) delete marked.dataset.found }
  }, [hash, key])
}

/** Is the element the address names inside `ref`? A fold opens then. */
export function useHashInside(ref: RefObject<HTMLElement | null>): boolean {
  const { hash, key } = useLocation()
  const [inside, setInside] = useState(false)
  useEffect(() => { const el = find(hash); setInside(!!el && !!ref.current?.contains(el)) }, [hash, key, ref])
  return inside
}
