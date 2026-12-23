// TES-746: the values the "Connect your website" dialog saves and prints (components/websites/ConnectWebsiteDialog).
// Pure functions, so test/connect-website.test.ts checks them without a browser.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The draft preview URL for a website origin: its draft-mode route, with the page to open in `redirect`. `{path}` is
 * the document's URL path, from the URL patterns of Settings › Languages & URLs (`/<slug>` while the project has none).
 */
export const draftPreviewUrl = (origin: string): string => `${origin}/api/draft-mode/enable?redirect={path}`

const ORIGIN = /^https?:\/\/[^/?#\s]+/i
/** The origin a stored address or preview URL template starts with (a template may hold `{site}`), or null. */
export const originOf = (url: string | null | undefined): string | null => ORIGIN.exec(url ?? '')?.[0].toLowerCase() ?? null
/** A development server on the person's own computer. */
export const isLocalOrigin = (origin: string): boolean => { try { const h = new URL(origin).hostname; return LOOPBACK.has(h) || h.endsWith('.localhost') } catch { return false } }

/** What a person typed as the address of a website, as an origin: `www.example.com` works without a scheme. Null: no address. */
export function websiteOrigin(text: string): string | null {
  const t = text.trim()
  if (!t || /\s/.test(t)) return null
  const typed = /^https?:\/\//i.test(t)
  if (!typed && /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t)) return null // another scheme
  try {
    const u = new URL(typed ? t : `https://${t}`)
    if (typed) return u.origin
    if (LOOPBACK.has(u.hostname) || u.hostname.endsWith('.localhost')) return `http://${u.host}`
    return u.hostname.includes('.') ? u.origin : null
  } catch { return null }
}

/** The preview URL at another address: what the person set up stays (a path, parameters), only the address changes. */
export const movedPreviewUrl = (stored: string | null | undefined, origin: string): string =>
  (originOf(stored) ? stored!.trim().replace(ORIGIN, origin) : draftPreviewUrl(origin))

/**
 * `settings.preview` for the project's one website. TES-980: a project has one preview secret for all its websites, so
 * a stored one is kept (a new one would stop the draft previews of a website that already uses it); `make` runs only
 * without one.
 */
export const connectedPreview = (origin: string, stored: { url?: string; secret?: string } | null | undefined, make: () => string): { url: string; secret: string } =>
  ({ url: movedPreviewUrl(stored?.url, origin), secret: stored?.secret || make() })

export interface WebsiteEntry { id: string; name: string; url: string; previewUrl?: string }
/**
 * TES-960: what connecting `origin` means for the project as it is:
 *  - first: it has no website yet; same: its one website has this address;
 *  - choose: its one website is at `current`, so this is its new address or another website;
 *  - known: one of its websites has this address; more: another website next to those it has.
 */
export type ConnectCase = { kind: 'first' } | { kind: 'same' } | { kind: 'choose'; current: string } | { kind: 'known'; site: WebsiteEntry } | { kind: 'more' }
export function connectCase(origin: string, s: { sites?: WebsiteEntry[] | null; preview?: { url?: string } | null }): ConnectCase {
  if (s.sites?.length) {
    const site = s.sites.find((x) => originOf(x.url) === origin || originOf(x.previewUrl) === origin)
    return site ? { kind: 'known', site } : { kind: 'more' }
  }
  const current = originOf(s.preview?.url)
  return !current ? { kind: 'first' } : current === origin ? { kind: 'same' } : { kind: 'choose', current }
}

export const SITE_ID_RE = /^[a-z0-9](?:[a-z0-9]|-(?!-)){0,31}$/
/** A name and an id for a website from its address: `https://blog.example.com` → Blog, blog. */
export function suggestWebsite(origin: string, taken: readonly string[]): { id: string; name: string } {
  let label = ''
  try { const u = new URL(origin); if (!isLocalOrigin(origin) && !/^[\d.]+$|^\[/.test(u.hostname)) label = u.hostname.replace(/^www\./, '').split('.')[0] } catch { /* no name */ }
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28)
  let id = base || `site-${taken.length + 1}`
  for (let n = 2; taken.includes(id); n++) id = `${base || 'site'}-${n}`
  return { id, name: base ? base.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : '' }
}

/** What is wrong with each website of the list, by field ({}: nothing). */
export function websiteProblems(list: readonly WebsiteEntry[]): { id?: string; name?: string; url?: string }[] {
  return list.map((s, i) => {
    const out: { id?: string; name?: string; url?: string } = {}
    if (!s.name.trim()) out.name = 'Enter a name.'
    if (!SITE_ID_RE.test(s.id)) out.id = 'Lowercase letters, digits and single dashes.'
    else if (list.findIndex((x) => x.id === s.id) !== i) out.id = 'Another website has this ID.'
    const origin = websiteOrigin(s.url)
    if (!origin) out.url = 'Enter an address like https://www.example.com.'
    else if (list.findIndex((x) => websiteOrigin(x.url) === origin) !== i) out.url = 'Another website has this address.'
    return out
  })
}

/**
 * SEPARE_URL for the website's env file. The browser's address, except when it is the server's public URL under
 * another loopback name (127.0.0.1 for localhost, same scheme and port): then the public URL. It is the address the
 * server issues in links and sign-ins, and a site on localhost that talks to the Studio on localhost stays same-site,
 * so the draft cookies reach a site framed by Presentation.
 */
export function separeUrlFor(browserOrigin: string, publicUrl: string | null | undefined): string {
  try {
    const b = new URL(browserOrigin)
    const p = new URL(publicUrl ?? '')
    if (b.origin !== p.origin && b.protocol === p.protocol && b.port === p.port && LOOPBACK.has(b.hostname) && LOOPBACK.has(p.hostname)) return p.origin
  } catch { /* no public URL: the browser's address */ }
  return browserOrigin
}

/** The URL patterns of the project's document types ({ post: '/blog/{slug}' }), for the dialog's line about {path}. */
export function urlPatterns(permalinks: Record<string, unknown> | null | undefined): [string, string][] {
  return Object.entries(permalinks ?? {}).flatMap(([type, p]) => {
    const pattern = typeof p === 'string' ? p : p && typeof p === 'object' && typeof (p as { pattern?: unknown }).pattern === 'string' ? (p as { pattern: string }).pattern : null
    return pattern ? [[type, pattern] as [string, string]] : []
  })
}
