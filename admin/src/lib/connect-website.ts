// TES-746: the values the "Connect your website" dialog saves and prints (components/onboarding/ConnectWebsiteDialog).
// Pure functions, so test/connect-website.test.ts checks them without a browser.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The draft preview URL for a website origin: its draft-mode route, with the page to open in `redirect`. `{path}` is
 * the document's URL path, from the URL patterns of Settings › Languages & URLs (`/<slug>` while the project has none).
 */
export const draftPreviewUrl = (origin: string): string => `${origin}/api/draft-mode/enable?redirect={path}`

/**
 * `settings.preview` for a website origin. TES-980: a project has one preview secret for all its websites, so a stored
 * one is kept (a new one would stop the draft previews of a website that already uses it); `make` runs only without one.
 */
export const connectedPreview = (origin: string, stored: string | null | undefined, make: () => string): { url: string; secret: string } =>
  ({ url: draftPreviewUrl(origin), secret: stored || make() })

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
