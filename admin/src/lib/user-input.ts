// TES-429: when the person last used this tab (keys, pointer, wheel, touch, focus). The session monitor
// (lib/session.tsx) keeps the session alive while they work, and api() marks requests sent while they are away as
// passive (X-Separe-Passive: 1), so polling and refetches of an unattended tab never count as activity on the server.

let last = Date.now()
const listeners = new Set<() => void>()
let installed = false

/** How long without input before requests count as passive. */
export const PASSIVE_AFTER_MS = 60_000

export function markActivity() {
  last = Date.now()
  listeners.forEach((fn) => fn())
}
export const lastActivity = () => last
/** True when nobody has used this tab for `ms` (default PASSIVE_AFTER_MS). */
export const isIdle = (ms = PASSIVE_AFTER_MS) => Date.now() - last > ms
/** Called (throttled to once a second) on every input. */
export function onActivity(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }

/** Install the input listeners once (main.tsx). */
export function installActivityTracking() {
  if (installed || typeof window === 'undefined') return
  installed = true
  let tick = 0
  const seen = () => { const now = Date.now(); if (now - tick > 1000) { tick = now; markActivity() } else last = now }
  const opts: AddEventListenerOptions = { capture: true, passive: true }
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, seen, opts)
  window.addEventListener('focus', seen) // the window itself (not capture: focus moving between fields is not input)
  // Moving the pointer counts too, but only every few seconds (it fires constantly).
  let moved = 0
  window.addEventListener('pointermove', () => { const now = Date.now(); if (now - moved > 5000) { moved = now; seen() } }, opts)
}
