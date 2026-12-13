// TES-009: visual editing in the Studio. The preview API (allowed origins, a document's pages, draft-mode tokens),
// the postMessage protocol shared with `separe/visual-editing` (keep the constants in sync with sdk/visual-editing.js)
// and the draft-mode form post that opens a page in draft mode without putting a secret into any URL.
import { api } from './api'
import { sentenceCase } from './labels' // TES-472

export interface PreviewTarget { site: string; label: string; url: string | null; origin: string }
export interface PreviewConfig { origins: string[]; targets: PreviewTarget[]; token: { available: boolean; ttl: number }; studioUrl: string }
export interface DocPreviewTarget { site: string; label: string; lang: string; path: string | null; pageUrl: string | null; previewUrl: string | null; reason?: string }
export interface DocPreview { id: string; type: string; targets: DocPreviewTarget[] }
export interface PreviewToken { token: string; expiresAt: string; ttl: number; method: 'POST'; field: 'secret' }
/** 0.12.1: POST …/preview/:dataset/check (src/preview/check.ts). */
export type PreviewCheckStatus = 'ok' | 'invalid_secret' | 'not_found' | 'method_not_allowed' | 'site_error' | 'unreachable' | 'blocked' | 'no_preview_url' | 'no_secret'
export interface PreviewCheck { site: string; label: string; url: string | null; status: PreviewCheckStatus; httpStatus?: number; response?: string; /** TES-748 */ notRunning?: boolean; message: string; hint?: string }
export interface PreviewCheckResult { ok: boolean; checks: PreviewCheck[]; docs: string; /** TES-780: the demo project's website command (npx separe demo website …) */ demoWebsite?: { command: string; docs: string } }

export function previewApi(pid: string, ds: string) {
  const base = `/p/${encodeURIComponent(pid)}/v1/preview/${encodeURIComponent(ds)}`
  return {
    config: () => api<PreviewConfig>(`${base}/config`),
    doc: (id: string, opts: { site?: string; lang?: string } = {}) => api<DocPreview>(`${base}/doc/${encodeURIComponent(id)}`, { query: opts }),
    token: () => api<PreviewToken>(`${base}/token`, { method: 'POST', body: {} }),
    check: (opts: { site?: string; path?: string } = {}) => api<PreviewCheckResult>(`${base}/check`, { method: 'POST', body: opts }),
  }
}
export const previewKeys = {
  config: (pid: string, ds: string) => ['preview', pid, ds, 'config'] as const,
  doc: (pid: string, ds: string, id: string, site?: string) => ['preview', pid, ds, 'doc', id, site ?? ''] as const,
}

// ---------------------------------------------------------------- protocol (sdk/visual-editing.js)
export const PROTOCOL_VERSION = 1
export const SITE_SOURCE = 'separe-visual-editing'
export const STUDIO_SOURCE = 'separe-studio'

// site → Studio: ready | navigate { url, path, title, documents? } · documents { documents } · focus { id, type, path, projectId, dataset }
// Studio → site: refresh { reason? } · navigate { path } · overlays { enabled } · ping
export interface PageDoc { id: string; type: string }

/**
 * A message from the preview frame we act on: from an allowed origin, from the frame's own window, with our envelope.
 * Everything else (other frames, extensions, the site's own messages) is ignored.
 */
export function trustedSiteMessage(e: MessageEvent, origins: string[], frame: Window | null | undefined): Record<string, any> | null {
  if (!frame || e.source !== frame || !origins.includes(e.origin)) return null
  const d = e.data
  return d && typeof d === 'object' && d.source === SITE_SOURCE && typeof d.type === 'string' ? d : null
}

/** Post a message to the frame, only to the origin it is known to have. */
export function sendToSite(frame: Window | null | undefined, origin: string | null, type: string, payload: Record<string, unknown> = {}) {
  if (!frame || !origin) return
  frame.postMessage({ source: STUDIO_SOURCE, version: PROTOCOL_VERSION, type, ...payload }, origin)
}

/** A relative path on the site (`/x?y`), never `//host` or `/\host` (lib/urls.ts). */
export { isSafePath } from './urls'

// ---------------------------------------------------------------- URLs and the draft-mode form

/** Fill the draft-mode URL template ({path}, {slug}, {lang}, {site}, {id}, {type}); unknown values become empty. */
export function fillTemplate(tpl: string, v: { path: string; slug?: string; lang?: string; site?: string; id?: string; type?: string }) {
  return tpl.replace('{path}', encodeURIComponent(v.path)).replace('{slug}', encodeURIComponent(v.slug ?? ''))
    .replace('{lang}', encodeURIComponent(v.lang ?? '')).replace('{site}', encodeURIComponent(v.site ?? ''))
    .replace('{id}', encodeURIComponent(v.id ?? '')).replace('{type}', encodeURIComponent(v.type ?? ''))
}

/**
 * Open `action` (the site's draft-mode enable route) in `target` (a frame name or `_blank`) with a POST form:
 * the short-lived token travels in the body as `secret`, so it never shows up in URLs, history, referrers or analytics.
 */
export function postDraftMode(action: string, target: string, fields: { secret: string; perspective?: string }) {
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = action
  form.target = target
  form.rel = 'noopener noreferrer'
  form.style.display = 'none'
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) continue
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = name
    input.value = value
    form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
  form.remove()
}

/** `body[_key=="a"].children[_key=="b"].text` → `body[0].children[1].text` for the editor's field paths. */
export function indexPath(doc: Record<string, any> | null | undefined, path: string): string {
  let cur: any = doc
  let out = ''
  const re = /([^.[\]]+)|\[(\d+)\]|\[_key=="((?:[^"\\]|\\.)*)"\]/g
  for (let m = re.exec(path); m; m = re.exec(path)) {
    if (m[1] !== undefined) { out += out ? `.${m[1]}` : m[1]; cur = cur?.[m[1]] }
    else if (m[2] !== undefined) { out += `[${m[2]}]`; cur = Array.isArray(cur) ? cur[Number(m[2])] : undefined }
    else {
      const key = JSON.parse(`"${m[3]}"`) as string
      const i = Array.isArray(cur) ? cur.findIndex((x: any) => x?._key === key) : -1
      if (i < 0) return out // the item is gone: focus its array
      out += `[${i}]`
      cur = cur[i]
    }
  }
  return out
}

/** `bodyText.sk` → `Body text (sk)`, for the panel's "focused field" line. */
export function fieldLabel(path: string): string {
  const names = String(path ?? '').replace(/\[[^\]]*\]/g, '').split('.').filter(Boolean)
  if (!names.length) return 'Document'
  let lang = ''
  if (names.length > 1 && /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$/.test(names[names.length - 1])) lang = names.pop()!
  return names.map(sentenceCase).join(' › ') + (lang ? ` (${lang})` : '')
}

export const VIEWPORTS = { desktop: { label: 'Desktop', width: null }, tablet: { label: 'Tablet', width: 768 }, mobile: { label: 'Mobile', width: 375 } } as const
export type Viewport = keyof typeof VIEWPORTS
