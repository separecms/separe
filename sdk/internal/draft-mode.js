// Internal (not a package entry point): the draft-mode request handling shared by `separe/preview` (any framework
// with Web Request/Response) and `separe/next` (Next's draftMode()). One implementation, so both answer the same
// way: the same input parsing, perspective rules, redirect check, 401 body and cookie flags (TES-315 S3).

/** Perspective values a preview may ask for: published, drafts, raw, release perspectives and stacks of them. */
export const PREVIEW_PERSPECTIVE_RE = /^[A-Za-z0-9_.:-]{1,100}(?:,[A-Za-z0-9_.:-]{1,100}){0,9}$/
export const PREVIEW_PERSPECTIVE_COOKIE = 'separe-preview-perspective'

/**
 * Only same-site relative paths ("/x"), never "//host", "/\\host" or paths that browsers turn into them by dropping
 * tabs and newlines. Anything else gives `fallback`.
 */
export function safeRedirect(path, fallback = '/') {
  if (typeof path !== 'string' || !/^\/(?![/\\])/.test(path) || /[\u0000-\u001f\u007f\\]/.test(path)) return fallback
  try {
    const base = 'https://same-origin.invalid'
    return new URL(path, base).origin === base ? path : fallback
  } catch { return fallback }
}

/**
 * A preview perspective as the client sends it: `drafts`, `published`, `raw`, `release:<id>` or a stack such as
 * `<id>,drafts`. A bare release id becomes `release:<id>`; anything else gives `drafts`.
 */
export function normalizePreviewPerspective(value) {
  const p = typeof value === 'string' ? value.trim() : ''
  if (!p || !PREVIEW_PERSPECTIVE_RE.test(p)) return 'drafts'
  if (p === 'drafts' || p === 'published' || p === 'raw' || p.includes(',') || p.startsWith('release:')) return p
  return `release:${p}`
}

/** `secret`, `redirect` and `perspective` from a POST body (form or JSON); the query string fills the gaps. */
export async function draftModeInput(request) {
  const url = new URL(request.url)
  const out = { secret: url.searchParams.get('secret'), redirect: url.searchParams.get('redirect'), perspective: url.searchParams.get('perspective') }
  if (request.method !== 'POST') return out
  try {
    const body = (request.headers.get('content-type') || '').includes('application/json')
      ? await request.json()
      : Object.fromEntries(await request.formData())
    for (const k of ['secret', 'redirect', 'perspective']) if (typeof body?.[k] === 'string') out[k] = body[k]
  } catch { /* an unreadable body fails the secret check */ }
  return out
}

/** Over https the Studio frames the site cross-site, which needs SameSite=None; Secure. */
export const cookieFlags = (request) =>
  new URL(request.url).protocol === 'https:' ? 'Path=/; HttpOnly; Secure; SameSite=None' : 'Path=/; HttpOnly; SameSite=Lax'

/** A redirect that sets `cookies`: 303 after a POST (the browser follows with a GET), else 307. */
export function redirectWithCookies(request, location, cookies) {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  for (const c of cookies) headers.append('Set-Cookie', c)
  return new Response(null, { status: request.method === 'POST' ? 303 : 307, headers })
}

/** The answer to a wrong or missing secret. */
export const invalidSecret = () => Response.json(
  { error: { code: 'invalid_secret', message: 'Invalid preview secret or token', hint: 'Open the page from the Studio (Preview or Presentation), or pass the project\'s preview secret (Settings › Websites › Draft preview).' } },
  { status: 401, headers: { 'Cache-Control': 'no-store' } },
)
