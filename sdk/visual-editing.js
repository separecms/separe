// TES-009: the visual-editing overlay. Runs on the website in draft mode: finds text with stega (and elements with a
// `data-separe` attribute), outlines them on hover with the field's name, and on click asks the Studio to open that
// field. Inside the Studio's Presentation tool it talks to the parent frame with postMessage; on its own, a click opens
// the Studio in a new tab. Dependency-free; `separe/next/visual-editing` wraps it as a React component.
//
// Messages (docs/guides/visual-editing.md#messages). Both sides check the origin and the source window of every message.
//   site → Studio  { source: 'separe-visual-editing', version: 1, type: 'ready' | 'navigate' | 'documents' | 'focus', … }
//                  (focus carries the document type as `docType`: `type` is the message type)
//   Studio → site  { source: 'separe-studio', version: 1, type: 'refresh' | 'navigate' | 'overlays' | 'ping', … }

import { stegaDecodeAll, decodeDataAttribute } from './stega.js'

export const PROTOCOL_VERSION = 1
export const SITE_SOURCE = 'separe-visual-editing'
export const STUDIO_SOURCE = 'separe-studio'
const START = '⁣'

/** `scheme://host[:port]` of an absolute http(s) URL, else null. */
export function originOf(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
  try { return new URL(url).origin } catch { return null }
}

/**
 * Is this a message we should act on? It must come from an allowed origin, from the expected window (when given), and
 * carry our envelope: `{ source: expectSource, type: string }`.
 */
export function isTrustedMessage(event, { origins, source, expectSource }) {
  if (!event || typeof event.origin !== 'string' || !Array.isArray(origins) || !origins.includes(event.origin)) return false
  if (source !== undefined && source !== null && event.source !== source) return false
  const d = event.data
  return !!d && typeof d === 'object' && d.source === expectSource && typeof d.type === 'string'
}

/** A relative path on the same origin (`/x?y`), never `//host` or `/\host`. */
export function isSafePath(path) {
  return typeof path === 'string' && /^\/(?![/\\])/.test(path) && !/[\u0000-\u001f\u007f\\]/.test(path)
}

/** `https://cms.example.com` or `…/admin` → `…/admin` (the Studio's base URL). */
export function studioBase(studioUrl) {
  const u = String(studioUrl || '').replace(/\/+$/, '')
  return /\/admin$/.test(u) ? u : `${u}/admin`
}

/** The Studio's Presentation tool with this page and field open (used when the page is not inside the Studio). */
export function studioEditUrl(studioUrl, payload, pagePath) {
  const q = new URLSearchParams({ type: payload.type ?? '', id: payload.id, path: payload.path ?? '' })
  if (pagePath) q.set('preview', pagePath)
  return `${studioBase(studioUrl)}/p/${encodeURIComponent(payload.projectId)}/${encodeURIComponent(payload.dataset)}/presentation?${q}`
}

const LANG = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$/
const human = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
/** `body[_key=="a"].children[_key=="b"].text` → `Body › Children › Text`; `title.sk` → `Title (sk)`. */
export function fieldLabel(path) {
  const names = String(path ?? '').replace(/\[[^\]]*\]/g, '').split('.').filter(Boolean)
  if (!names.length) return 'Document'
  let lang = ''
  if (names.length > 1 && LANG.test(names[names.length - 1])) lang = names.pop()
  return names.map(human).join(' › ') + (lang ? ` (${lang})` : '')
}

/** Every annotated element under `root`: `[{ element, payloads }]` (stega in text nodes, `data-separe` attributes). */
export function findAnnotations(root) {
  const found = new Map()
  const add = (el, payloads) => {
    if (!el || !payloads.length) return
    const cur = found.get(el)
    if (cur) cur.push(...payloads)
    else found.set(el, [...payloads])
  }
  const doc = root.ownerDocument || root
  const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue
    if (!text || !text.includes(START)) continue
    const parent = n.parentElement
    if (!parent || parent.closest('script,style,template,title,noscript')) continue
    add(parent, stegaDecodeAll(text))
  }
  for (const el of root.querySelectorAll('[data-separe]')) {
    const p = decodeDataAttribute(el.getAttribute('data-separe'))
    if (p) add(el, [p])
  }
  return [...found].map(([element, payloads]) => ({ element, payloads }))
}

const STYLE = `
:host { all: initial; }
.box { position: fixed; pointer-events: none; border: 2px solid #2563eb; border-radius: 4px; box-shadow: 0 0 0 9999px rgb(0 0 0 / 0); transition: all 60ms ease-out; display: none; z-index: 1; }
.label { position: absolute; left: -2px; bottom: 100%; margin-bottom: 4px; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  background: #2563eb; color: #fff; font: 600 11px/1.6 ui-sans-serif, system-ui, sans-serif; padding: 1px 6px; border-radius: 4px; }
.label.below { bottom: auto; top: 100%; margin: 4px 0 0; }
@media (prefers-reduced-motion: reduce) { .box { transition: none; } }
`

/**
 * Turn on the overlay. Options:
 *  - studioUrl: the CMS (`https://cms.example.com`); defaults to the studioUrl in the stega payloads.
 *  - refresh: what the Studio's refresh does: a function, `'reload'` (default) or `false`.
 *  - navigate(path): how the Studio's "go to path" navigates (default `location.assign`).
 *  - overlays: start with outlines on (default true). Hold Alt (Option) to click through.
 * Returns a function that turns it off again.
 */
export function enableVisualEditing(options = {}) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => {}
  const framed = window.parent !== window
  let annotations = new Map()
  let enabled = options.overlays !== false
  let current = null
  let learnedStudio = null
  const studioUrl = () => options.studioUrl || learnedStudio
  const studioOrigin = () => originOf(studioUrl())

  const host = document.createElement('separe-visual-editing')
  host.style.cssText = `position: fixed; inset: 0; pointer-events: none; z-index: ${options.zIndex ?? 2147483000};`
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `<style>${STYLE}</style><div class="box" part="outline"><div class="label" part="label"></div></div>`
  const box = shadow.querySelector('.box')
  const label = shadow.querySelector('.label')
  document.documentElement.appendChild(host)

  const send = (type, payload = {}) => {
    const origin = studioOrigin()
    if (!framed || !origin) return
    window.parent.postMessage({ source: SITE_SOURCE, version: PROTOCOL_VERSION, type, ...payload }, origin)
  }
  const location_ = () => ({ url: window.location.href, path: window.location.pathname + window.location.search, title: document.title })
  const documents = () => {
    const seen = new Map()
    for (const ps of annotations.values()) for (const p of ps) if (!seen.has(p.id)) seen.set(p.id, { id: p.id, type: p.type })
    return [...seen.values()]
  }

  const draw = () => {
    if (!current || !enabled || !current.isConnected) { box.style.display = 'none'; return }
    const r = current.getBoundingClientRect()
    const p = annotations.get(current)?.[0]
    box.style.display = 'block'
    box.style.left = `${r.left - 3}px`; box.style.top = `${r.top - 3}px`
    box.style.width = `${r.width + 2}px`; box.style.height = `${r.height + 2}px`
    label.textContent = p ? `${fieldLabel(p.path)} · ${p.type}` : ''
    label.classList.toggle('below', r.top < 24)
  }
  const annotatedOf = (target) => {
    for (let el = target instanceof Element ? target : target?.parentElement; el; el = el.parentElement) if (annotations.has(el)) return el
    return null
  }

  let scanQueued = false
  let lastDocs = ''
  const scan = () => {
    scanQueued = false
    annotations = new Map(findAnnotations(document.body).map((a) => [a.element, a.payloads]))
    // WS-Y (Y-16): without options.studioUrl the Studio is learned from the stega on the page. Text that does not come
    // from Separe (comments, embeds) could carry a forged block pointing elsewhere, so learn only when every block
    // names the same Studio origin; pass `studioUrl` to rely on configuration instead.
    const seen = new Set()
    let first = null
    for (const ps of annotations.values()) for (const p of ps) if (p.studioUrl) { const o = originOf(p.studioUrl); seen.add(o); first ??= p.studioUrl }
    learnedStudio = seen.size === 1 && !seen.has(null) ? first : null
    const docs = documents()
    const key = JSON.stringify(docs)
    if (key !== lastDocs) { lastDocs = key; send('documents', { documents: docs }) }
    draw()
  }
  const queueScan = () => { if (!scanQueued) { scanQueued = true; requestAnimationFrame(scan) } }

  const focusField = (el) => {
    const p = annotations.get(el)?.[0]
    if (!p) return
    if (framed && studioOrigin()) send('focus', { id: p.id, docType: p.type, path: p.path, projectId: p.projectId, dataset: p.dataset })
    else if (studioUrl()) window.open(studioEditUrl(studioUrl(), p, window.location.pathname + window.location.search), '_blank', 'noopener')
  }

  const onOver = (e) => { const el = enabled && !e.altKey ? annotatedOf(e.target) : null; if (el !== current) { current = el; draw() } }
  const onClick = (e) => {
    if (!enabled || e.altKey || e.button !== 0) return
    const el = annotatedOf(e.target)
    if (!el) return
    e.preventDefault(); e.stopPropagation()
    focusField(el)
  }
  const onFocusIn = (e) => { const el = enabled ? annotatedOf(e.target) : null; if (el) { current = el; draw() } }
  const onKey = (e) => {
    if (e.key === 'Escape') { current = null; draw() }
    else if (e.key === 'Enter' && e.altKey && enabled) { const el = annotatedOf(document.activeElement); if (el) { e.preventDefault(); focusField(el) } }
  }
  const onMessage = (e) => {
    const origin = studioOrigin()
    if (!origin || !isTrustedMessage(e, { origins: [origin], source: window.parent, expectSource: STUDIO_SOURCE })) return
    const m = e.data
    if (m.type === 'ping') { send('ready', { ...location_(), documents: documents() }) }
    else if (m.type === 'overlays') { enabled = m.enabled !== false; if (!enabled) current = null; draw() }
    else if (m.type === 'navigate' && isSafePath(m.path)) { (options.navigate || ((p) => window.location.assign(p)))(m.path) }
    else if (m.type === 'refresh') {
      const r = options.refresh ?? 'reload'
      if (typeof r === 'function') r(m)
      else if (r === 'reload') window.location.reload()
    }
  }
  const notifyNavigation = () => { send('navigate', location_()); queueScan() }

  // Navigation inside the frame (client-side routers use the History API).
  const origPush = history.pushState
  const origReplace = history.replaceState
  history.pushState = function (...args) { const r = origPush.apply(this, args); notifyNavigation(); return r }
  history.replaceState = function (...args) { const r = origReplace.apply(this, args); notifyNavigation(); return r }

  const observer = new MutationObserver(queueScan)
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-separe'] })
  document.addEventListener('pointerover', onOver, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('focusin', onFocusIn, true)
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('message', onMessage)
  window.addEventListener('popstate', notifyNavigation)
  window.addEventListener('scroll', draw, true)
  window.addEventListener('resize', draw)
  scan()
  send('ready', { ...location_(), documents: documents() })

  return function disable() {
    observer.disconnect()
    document.removeEventListener('pointerover', onOver, true)
    document.removeEventListener('click', onClick, true)
    document.removeEventListener('focusin', onFocusIn, true)
    document.removeEventListener('keydown', onKey, true)
    window.removeEventListener('message', onMessage)
    window.removeEventListener('popstate', notifyNavigation)
    window.removeEventListener('scroll', draw, true)
    window.removeEventListener('resize', draw)
    if (history.pushState !== origPush) history.pushState = origPush
    if (history.replaceState !== origReplace) history.replaceState = origReplace
    host.remove()
  }
}
