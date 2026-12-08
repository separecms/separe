// TES-723: images in pasted HTML (a page copied in a browser, a document from a word processor) become image blocks where
// they stood in the text. The editor's HTML converter drops <img> elements, so before it runs each one is swapped for a
// marker word; the blocks the converter returns are split at the markers and an empty image block takes each marker's
// place. The images are then added one after another, without blocking the paste:
//   - data: URLs (a screenshot pasted into a document) are uploaded by the browser;
//   - http(s) URLs are imported by the server (POST /assets/import, through the server's guard against private
//     addresses), so the browser never fetches another site;
//   - anything else (file:, blob:, cid:) cannot be read and is reported.
// While an image is being added, and when it could not be, its block says so in place (PastedImageNotice); the block
// stays an empty image block, so a failure can be fixed with Choose image or removed.
import { useSyncExternalStore } from 'react'

type Obj = Record<string, any>

export interface PastedImage { src: string; alt?: string }
export type PasteState = { state: 'adding'; src: string } | { state: 'failed'; src: string; reason: string }

/** The most images one paste adds (a long page copied whole would otherwise start hundreds of imports). */
export const PASTE_IMAGE_LIMIT = 30

// ------------------------------------------------------------------------------------------------ status per block

const states = new Map<string, PasteState>()
const listeners = new Set<() => void>()
const emit = () => { for (const l of listeners) l() }
export function setPasteState(key: string, s: PasteState | null) {
  if (s) states.set(key, s)
  else states.delete(key)
  emit()
}
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
/** The state of a pasted image's block: adding, failed, or null (not pasted, or added). */
export function usePasteState(key: string | undefined): PasteState | null {
  return useSyncExternalStore(subscribe, () => (key ? states.get(key) ?? null : null))
}

// ------------------------------------------------------------------------------------------------ HTML → markers

const MARK = 'separepastedimage'
const MARK_RE = new RegExp(`${MARK}(\\d+)x`, 'g')

/**
 * The HTML with each <img src> replaced by a marker word, and the images in order. Null when it has no images (the
 * paste goes on as it is). Images past PASTE_IMAGE_LIMIT are dropped from the HTML and counted in `skipped`.
 */
export function markImages(html: string): { html: string; images: PastedImage[]; skipped: number } | null {
  if (!/<img\b/i.test(html)) return null
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const imgs = [...doc.querySelectorAll('img')]
  const images: PastedImage[] = []
  let skipped = 0
  for (const img of imgs) {
    const src = (img.getAttribute('src') ?? '').trim()
    // Tracking pixels and spacers (1×1) are not content.
    const tiny = ['width', 'height'].some((a) => /^[01]$/.test(img.getAttribute(a) ?? ''))
    if (!src || tiny) { img.remove(); continue }
    if (images.length >= PASTE_IMAGE_LIMIT) { skipped++; img.remove(); continue }
    const alt = (img.getAttribute('alt') ?? '').trim()
    img.replaceWith(doc.createTextNode(` ${MARK}${images.length}x `))
    images.push({ src, ...(alt ? { alt: alt.slice(0, 500) } : {}) })
  }
  if (!images.length && !skipped) return null
  return { html: doc.body.innerHTML, images, skipped }
}

const hasMarker = (b: Obj) => Array.isArray(b?.children) && b.children.some((c: Obj) => typeof c?.text === 'string' && c.text.includes(MARK))
/** Whether the converted blocks hold markers. */
export const hasMarkers = (blocks: Obj[]) => blocks.some(hasMarker)

/**
 * The converted blocks with each marker as an image block of `imageType` (its key and the image it stands for in
 * `placed`). A text block with a marker is split around it; parts left with only white space are dropped.
 */
export function splitAtMarkers(blocks: Obj[], images: PastedImage[], imageType: string, newKey: () => string): { blocks: Obj[]; placed: { key: string; image: PastedImage }[] } {
  const out: Obj[] = []
  const placed: { key: string; image: PastedImage }[] = []
  for (const b of blocks) {
    if (!hasMarker(b)) { out.push(b); continue }
    let part: Obj[] = []
    const flush = () => {
      const text = part.map((c) => (typeof c.text === 'string' ? c.text : '')).join('')
      if (text.trim() || part.some((c) => c._type !== 'span')) {
        // The first and last spans lose the spaces the marker brought.
        const children = part.map((c, i) => (c._type === 'span' && typeof c.text === 'string'
          ? { ...c, _key: i === 0 ? c._key : newKey(), text: i === 0 && i === part.length - 1 ? c.text.trim() : i === 0 ? c.text.trimStart() : i === part.length - 1 ? c.text.trimEnd() : c.text } : c))
        out.push({ ...b, _key: out.some((x) => x._key === b._key) ? newKey() : b._key, children })
      }
      part = []
    }
    for (const c of b.children as Obj[]) {
      if (c?._type !== 'span' || typeof c.text !== 'string' || !c.text.includes(MARK)) { part.push(c); continue }
      let last = 0
      for (const m of c.text.matchAll(MARK_RE)) {
        const before = c.text.slice(last, m.index)
        if (before) part.push({ ...c, _key: newKey(), text: before })
        flush()
        const image = images[Number(m[1])]
        if (image) {
          const key = newKey()
          out.push({ _type: imageType, _key: key, ...(image.alt ? { alt: image.alt } : {}) })
          placed.push({ key, image })
        }
        last = (m.index ?? 0) + m[0].length
      }
      const after = c.text.slice(last)
      if (after) part.push({ ...c, _key: newKey(), text: after })
    }
    flush()
  }
  return { blocks: out, placed }
}

// ------------------------------------------------------------------------------------------------ sources

/** A data: URL as a file to upload; null when it is not an image or not base64/URL-encoded data. */
export function dataUrlFile(src: string, index: number): File | null {
  const m = /^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/is.exec(src)
  if (!m) return null
  try {
    const bytes = m[2] ? Uint8Array.from(atob(m[3]), (ch) => ch.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(m[3]))
    const ext = m[1].split('/')[1].replace('svg+xml', 'svg').replace('jpeg', 'jpg')
    return new File([bytes], `pasted-image-${index + 1}.${ext}`, { type: m[1] })
  } catch { return null }
}

/** How a pasted image is added: uploaded from the clipboard, imported by the server, or not at all (with the reason). */
export function sourceOf(src: string): { kind: 'data' } | { kind: 'url'; url: string } | { kind: 'none'; reason: string } {
  if (/^data:/i.test(src)) return { kind: 'data' }
  if (/^https?:\/\//i.test(src)) return { kind: 'url', url: src }
  if (src.startsWith('//')) return { kind: 'url', url: `https:${src}` }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(src)?.[1]?.toLowerCase()
  return { kind: 'none', reason: scheme === 'file' || scheme === 'blob' || scheme === 'cid'
    ? 'The image is a file on the computer it was copied from, so it was not in the clipboard. Save it and upload it.'
    : 'The image has no address Separe can read. Save it and upload it.' }
}
