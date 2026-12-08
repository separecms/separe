// TES-361: how the Studio names its own requests for Analytics (source `studio`). Every request from api() sends
//   X-Separe-Client: separe-studio/<version>
//   X-Separe-Tag:    <tag>
// Tag naming: `studio.<area>[.<part>…]`, lower case, dot-separated, Sanity's characters ([A-Za-z0-9._-], at most 75).
//   - The default is the screen the request comes from, read from the URL (screenTag()): studio.desk, studio.media,
//     studio.settings.webhooks, studio.admin.users, studio.org.members, … Plugin routes are studio.plugin.<name>.
//   - Notable call sites pass an explicit tag that names what the request does (`api(path, { tag })`,
//     `papi.query(ds, q, params, perspective, tag)`): studio.desk.list, studio.desk.list.published-check,
//     studio.editor.document, studio.editor.references, studio.media.library, studio.seo.score,
//     studio.query.playground, …
// Never put ids, slugs or user input in a tag: the server keeps the top 200 tags per project and hour.

declare const __SEPARE_STUDIO_VERSION__: string

/** `separe-studio/<version>` (the version comes from admin/package.json at build time). */
export const STUDIO_CLIENT = `separe-studio/${typeof __SEPARE_STUDIO_VERSION__ === 'string' ? __SEPARE_STUDIO_VERSION__ : 'dev'}`

const MAX = 75
const SEGMENT = /^[a-z0-9-]{1,40}$/

/** Project areas whose URL name differs from the tag name. */
const AREA: Record<string, string> = { content: 'desk' }
/** Areas whose next URL segment is a fixed section name worth keeping (never an id). */
const WITH_SECTION = new Set(['settings', 'translations'])

const clean = (parts: (string | undefined)[]) => {
  const tag = ['studio', ...parts.filter((p): p is string => !!p && SEGMENT.test(p))].join('.')
  return tag.length <= MAX ? tag : tag.slice(0, MAX).replace(/\.+$/, '')
}

/**
 * The default tag of a Studio URL path (with or without the `/admin` base): the screen, never an id.
 * `/admin/p/abc/production/content/post;123` → `studio.desk`; `/admin/instance/users/u1` → `studio.admin.users`.
 */
export function screenTag(pathname: string): string {
  const segs = pathname.replace(/^\/admin(?=\/|$)/, '').split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s).toLowerCase() } catch { return '' } })
  const [first, ...rest] = segs
  if (!first) return 'studio'
  if (first === 'p') {
    // /p/:pid/:ds/<area>/<section?>/…
    const area = rest[2]
    if (!area) return 'studio.project'
    const name = AREA[area] ?? area
    return clean([name, WITH_SECTION.has(area) ? rest[3] : undefined])
  }
  if (first === 'instance') return clean(['admin', rest[0]]) // the tab; never the user or plugin after it
  if (first === 'organizations') return clean(['org', rest[1] === 'settings' ? rest[2] ?? 'general' : undefined])
  if (first === 'new') return 'studio.projects.new'
  if (['login', 'setup', 'accept', 'forgot', 'reset', 'confirm-email', 'oauth'].includes(first)) return 'studio.auth'
  return clean([first])
}

/** The tag of a request: explicit, else `studio.plugin.<name>` for plugin routes, else the current screen's. */
export function requestTagFor(path: string, explicit?: string): string {
  if (explicit) return explicit
  const plugin = /^\/plugins\/([^/?]+)/.exec(path)?.[1]
  if (plugin) return clean(['plugin', plugin.toLowerCase()])
  return screenTag(typeof location !== 'undefined' ? location.pathname : '/')
}
