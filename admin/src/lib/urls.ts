// URLs that come from content, schemas, plugins or other parties (an OAuth client's website, an embed's address) and end
// up in a link of the Studio. One place decides what may become an `href`, so a stored `javascript:` or `data:` value is
// never a link, whatever the framework would do with it.

/** Schemes a link in the Studio may use. */
const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:'])
const SCHEME = /^([a-z][a-z0-9+.-]*):/i
/** Browsers drop tabs and line breaks inside a URL and ignore leading control characters and spaces: so do we, before looking. */
const strip = (s: string) => s.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, '')

/** An absolute http(s) URL. */
export function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false
  try { const u = new URL(v.trim()); return u.protocol === 'https:' || u.protocol === 'http:' } catch { return false }
}

/**
 * The value as an `href`, or undefined when it is not a link the Studio may render: http(s), mailto and tel URLs, and
 * relative ones (`/path`, `#anchor`, `page`). Everything with another scheme (`javascript:`, `data:`, `vbscript:`,
 * `file:`, …) is refused. `<a href={undefined}>` renders as text without a link.
 */
export function safeHref(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = strip(v)
  if (!s) return undefined
  const m = SCHEME.exec(s)
  if (m && !LINK_SCHEMES.has(m[1].toLowerCase() + ':')) return undefined
  return s
}

/** A path inside an app (`/x?y#z`): never another origin (`//host`, `/\host`), never control characters. */
export const isSafePath = (p: unknown): p is string => typeof p === 'string' && /^\/(?![/\\])/.test(p) && !/[\u0000-\u001f\u007f\\]/.test(p)

/**
 * The address of a plugin's Studio module as the server lists it: `/admin/plugins/<name>/<file>` on this origin. The
 * Studio imports nothing else as plugin code, so an answer naming another origin (or a path outside the plugin
 * routes) loads nothing.
 */
export const isPluginModulePath = (entry: unknown): entry is string =>
  isSafePath(entry) && /^\/admin\/plugins\/[^/?#]+\/[^?#]+$/.test(entry) && !entry.split('/').includes('..')
