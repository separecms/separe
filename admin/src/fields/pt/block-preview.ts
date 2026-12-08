// 0.28 (W2): pure helpers behind the Portable Text block previews (BlockObject.tsx). Import-free (structural types
// only), so test/pt-blocks.test.ts runs them under plain Node.

export interface Crop { top: number; bottom: number; left: number; right: number }
export interface Hotspot { x: number; y: number; width?: number; height?: number }

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/** Width and height of an image asset id (`image-<sha1>-<w>x<h>-<ext>`), or null. */
export function refDims(ref?: string): { w: number; h: number } | null {
  const m = /-(\d+)x(\d+)-[a-z0-9]+$/.exec(ref ?? '')
  return m ? { w: +m[1], h: +m[2] } : null
}

/** The image server's `rect=left,top,width,height` for a crop (fractions 0–1), or '' when nothing is cut. */
export function cropRect(ref: string | undefined, crop: Partial<Crop> | null | undefined): string {
  const d = refDims(ref)
  if (!d || !crop) return ''
  const left = Math.round(clamp01(num(crop.left)) * d.w)
  const top = Math.round(clamp01(num(crop.top)) * d.h)
  const width = Math.round(d.w - clamp01(num(crop.right)) * d.w - left)
  const height = Math.round(d.h - clamp01(num(crop.bottom)) * d.h - top)
  if (width <= 0 || height <= 0 || (left === 0 && top === 0 && width === d.w && height === d.h)) return ''
  return `rect=${left},${top},${width},${height}`
}

/** CSS `object-position` that keeps a hotspot in view when a tall image is cut to the preview's height. */
export function hotspotPosition(hotspot: Hotspot | null | undefined, crop?: Partial<Crop> | null): string | undefined {
  if (!hotspot || typeof hotspot.x !== 'number' || typeof hotspot.y !== 'number') return undefined
  const l = clamp01(num(crop?.left)), r = clamp01(num(crop?.right)), t = clamp01(num(crop?.top)), b = clamp01(num(crop?.bottom))
  const x = clamp01((hotspot.x - l) / Math.max(0.01, 1 - l - r))
  const y = clamp01((hotspot.y - t) / Math.max(0.01, 1 - t - b))
  return `${Math.round(x * 100)}% ${Math.round(y * 100)}%`
}

/** studioAssetUrl (lib/schema.ts) without the import: an absolute asset URL as its path on the CMS origin. */
function studioPath(url: string): string {
  if (url.startsWith('/')) return url
  try { const u = new URL(url); return /^\/(images|files|thumbs)\//.test(u.pathname) ? `${u.pathname}${u.search}${u.hash}` : url } catch { return url }
}

/** An image URL for the preview: transform parameters (and the crop) are added unless the URL is signed or an SVG. */
export function previewImageUrl(url: string, ref: string | undefined, crop: Partial<Crop> | null | undefined, width = 1200): string {
  if (!url || /\.svg$/i.test(url.split(/[?#]/)[0])) return url
  const rect = cropRect(ref, crop)
  // Signed URLs (private datasets, TES-452 private files) take the parameters after their signature. TES-543: on the CMS origin.
  const local = studioPath(url)
  return `${local}${local.includes('?') ? '&' : '?'}${rect ? `${rect}&` : ''}w=${width}&auto=format&fit=max`
}

const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/

/**
 * The value at a `preview.select` path of an object type (`heading`, `image`, `author.name`). Select values are GROQ
 * expressions; the editor previews only plain field paths and leaves anything else (functions, dereferences) out.
 */
export function selectPath(value: unknown, expr: unknown): unknown {
  if (typeof expr !== 'string' || !PATH.test(expr.trim())) return undefined
  let cur: unknown = value
  for (const k of expr.trim().split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined
    cur = (cur as Record<string, unknown>)[k]
  }
  return cur
}

export type Tone = 'info' | 'warning' | 'success' | 'danger' | 'neutral'
const TONE_ALIASES: Record<string, Tone> = {
  info: 'info', note: 'info', tip: 'info', primary: 'info', notice: 'info',
  warning: 'warning', warn: 'warning', caution: 'warning', caveat: 'warning',
  success: 'success', positive: 'success', ok: 'success', check: 'success',
  danger: 'danger', error: 'danger', critical: 'danger', negative: 'danger', important: 'danger',
}

/**
 * The tone of a callout-like object: the value of a `tone` (or `variant`, `type`, `kind`) field
 * that holds a known tone word. Null for objects that are not callouts.
 */
export function toneOf(value: Record<string, unknown> | null | undefined, fieldNames: string[]): Tone | null {
  for (const k of ['tone', 'variant', 'type', 'kind']) {
    if (!fieldNames.includes(k)) continue
    const v = value?.[k]
    if (typeof v === 'string' && TONE_ALIASES[v.toLowerCase()]) return TONE_ALIASES[v.toLowerCase()]
    if (k === 'tone') return 'neutral' // a declared tone field without a recognised value is still a callout
  }
  return null
}

/** A code-like object (`code` string field, Sanity's code input shape): the snippet, its language and filename. */
export function codeOf(value: Record<string, unknown> | null | undefined, fieldNames: string[]): { code: string; language?: string; filename?: string } | null {
  if (!fieldNames.includes('code') && typeof value?.code !== 'string') return null
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined)
  return { code: typeof value?.code === 'string' ? value.code : '', language: str(value?.language), filename: str(value?.filename) }
}

/** The first lines of a snippet, and how many were left out. */
export function snippet(code: string, maxLines = 12): { text: string; more: number } {
  const lines = code.replace(/\s+$/, '').split('\n')
  return { text: lines.slice(0, maxLines).join('\n'), more: Math.max(0, lines.length - maxLines) }
}

// ---------------------------------------------------------------- TES-351: article blocks

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A gallery value's images (those with an asset), its display and the total count. */
export function galleryOf(value: unknown): { images: Rec[]; display: 'grid' | 'carousel'; count: number } {
  const list = isRec(value) && Array.isArray(value.images) ? value.images.filter(isRec) : []
  return { images: list.filter((i) => isRec(i.asset) && typeof i.asset._ref === 'string'), display: isRec(value) && value.display === 'carousel' ? 'carousel' : 'grid', count: list.length }
}

/** A table value as rows of strings, padded to the widest row. */
export function tableOf(value: unknown): { rows: string[][]; width: number; headerRow: boolean; caption: string } {
  const raw = isRec(value) && Array.isArray(value.rows) ? value.rows : []
  const rows = raw.map((r) => (isRec(r) && Array.isArray(r.cells) ? r.cells.map((c) => (typeof c === 'string' ? c : c == null ? '' : String(c))) : []))
  const width = Math.max(0, ...rows.map((r) => r.length))
  return { rows: rows.map((r) => [...r, ...Array(width - r.length).fill('')]), width, headerRow: isRec(value) && value.headerRow === true, caption: isRec(value) && typeof value.caption === 'string' ? value.caption : '' }
}

/**
 * Text copied from a spreadsheet (tab-separated; Excel, Numbers and Google Sheets quote cells that hold tabs, quotes
 * or line breaks) as rows of cells. Null for text without a tab, which is pasted into one cell.
 */
export function parseTSV(text: string): string[][] | null {
  const s = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  if (!s.includes('\t')) return null
  const rows: string[][] = []
  let row: string[] = [], cell = '', i = 0, quoted = false
  while (i < s.length) {
    const ch = s[i]
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i += 2; continue }
      if (ch === '"') { quoted = false; i++; continue }
      cell += ch; i++; continue
    }
    if (ch === '"' && cell === '') { quoted = true; i++; continue }
    if (ch === '\t') { row.push(cell); cell = ''; i++; continue }
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; continue }
    cell += ch; i++
  }
  row.push(cell)
  rows.push(row)
  return rows
}

/** Provider names as people write them. */
// TES-388: keep in sync with EMBED_PROVIDERS in sdk/embed.js (this file stays import-free; test/social-embeds.test.ts compares them).
export const PROVIDER_NAMES: Record<string, string> = { youtube: 'YouTube', vimeo: 'Vimeo', x: 'X', spotify: 'Spotify', soundcloud: 'SoundCloud', instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', threads: 'Threads', bluesky: 'Bluesky', linkedin: 'LinkedIn', pinterest: 'Pinterest', reddit: 'Reddit', mastodon: 'Mastodon' }
/** An embed's provider label: the stored provider, else the URL's host name. */
export function providerLabel(provider: unknown, url: unknown): string {
  if (typeof provider === 'string' && provider.trim()) return PROVIDER_NAMES[provider.toLowerCase()] ?? provider
  try { return new URL(String(url)).hostname.replace(/^www\./, '') } catch { return '' }
}

/** A lone http(s) URL (what a paste turns into an embed); null for anything else. */
export function loneUrl(text: string): string | null {
  const t = text.trim()
  if (!t || /\s/.test(t)) return null
  try { const u = new URL(t); return u.protocol === 'http:' || u.protocol === 'https:' ? t : null } catch { return null }
}

// ---------------------------------------------------------------- TES-391: code highlighting and video blocks

// Schema screen: highlightedLines moved to lib/code-lines.ts (the shell's CodeBlock uses it too).
export { highlightedLines } from '../../lib/code-lines.ts'

const VIDEO_SOURCE_NAMES: Record<string, string> = { youtube: 'YouTube', vimeo: 'Vimeo', mux: 'Mux', hls: 'HLS stream', url: 'Video link', upload: 'Upload' }

/** Seconds as m:ss (h:mm:ss from an hour); '' for anything else. */
export function clockTime(s: unknown): string {
  if (typeof s !== 'number' || !Number.isFinite(s) || s < 0) return ''
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/**
 * What a video block preview shows: its source (`upload`, an external provider, or null without one), a title (the
 * alt text, the embed's title, else the source), the poster's asset id or the provider's https thumbnail, the
 * duration as m:ss and the number of caption tracks.
 */
export function videoOf(value: unknown): { source: string | null; sourceName: string; title: string; posterRef?: string; thumbnailUrl?: string; duration: string; tracks: number } {
  const v = isRec(value) ? value : {}
  const ref = (x: unknown) => (isRec(x) && typeof x._ref === 'string' && x._ref ? x._ref : undefined)
  const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
  const provider = text(v.provider)
  const source = ref(v.asset) ? 'upload' : text(v.url) ? (VIDEO_SOURCE_NAMES[provider] && provider !== 'upload' ? provider : 'url') : null
  const sourceName = source ? VIDEO_SOURCE_NAMES[source] : ''
  const embed = isRec(v.embed) ? v.embed : {}
  const thumb = text(embed.thumbnailUrl)
  const posterRef = isRec(v.poster) ? ref(v.poster.asset) : undefined
  return {
    source, sourceName, title: text(v.alt) || text(embed.title) || sourceName || 'Video',
    ...(posterRef ? { posterRef } : {}), ...(/^https:\/\//.test(thumb) ? { thumbnailUrl: thumb } : {}),
    duration: clockTime(v.duration), tracks: Array.isArray(v.tracks) ? v.tracks.filter(isRec).length : 0,
  }
}
