// SPDX-License-Identifier: MIT
// Next.js helper for the Menus plugin (App Router). Dependency-free: it calls the plugin's location route with the
// client's project, dataset and token, so it works with any `createClient(...)` from separe.
//
//   import { createMenus } from 'separe/next/menus'
//   const menus = createMenus(client, { site: 'main' })                // or createMenus({ apiHost, projectId, dataset, token })
//   const header = await menus.location('header', { lang })            // { items: [{ label, href, newTab, children }], … }
//   {header.items.map((i) => <a key={i.key} href={i.href ?? undefined}>{i.label}</a>)}
//
// It imports only the SDK's retry helper (sdk/retry.js), so the `separe` package ships it as `separe/next/menus`.
import { withRetries } from '../../sdk/retry.js'

function configOf(source) {
  const c = typeof source?.config === 'function' ? source.config() : source ?? {}
  if (!c.apiHost || !c.projectId) throw new Error('createMenus: pass a separe client or { apiHost, projectId, dataset, token }')
  return { apiHost: String(c.apiHost).replace(/\/+$/, ''), projectId: c.projectId, dataset: c.dataset ?? 'production', token: c.token, fetch: c.fetch, maxRetries: c.maxRetries, retryDelay: c.retryDelay }
}

const qs = (o) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  const s = p.toString()
  return s ? `?${s}` : ''
}

/** Every item of a menu, depth first, with its level (1 for the top). */
export function flattenMenu(items, depth = 1) {
  return (items ?? []).flatMap((i) => [{ ...i, depth }, ...flattenMenu(i.children, depth + 1)])
}

/** Is the item (or one of its sub-items) the page at `pathname`? For `aria-current` and an open dropdown. */
export function isActive(item, pathname) {
  if (!item || !pathname) return false
  const clean = (u) => { try { return new URL(u, 'http://x').pathname.replace(/\/+$/, '') || '/' } catch { return u } }
  // A link to a place on the same page ("#contact") is no page of its own.
  if (item.href && !item.external && !item.href.startsWith('#') && clean(item.href) === clean(pathname)) return true
  return (item.children ?? []).some((c) => isActive(c, pathname))
}

/**
 * The helper: `location(name, { site, lang, draft, next, cache, fallback })` returns the location's menu with URLs
 * resolved for the language and site. A location without a menu returns `items: []`. Errors throw, unless
 * `fallback` is given (then it is returned instead, such as `{ items: [] }`, so a page still renders).
 */
export function createMenus(source, defaults = {}) {
  const cfg = configOf(source)
  // TES-704: a read that fails on the way is tried again (`maxRetries`, default 3; 0 turns it off).
  const doFetch = withRetries(cfg.fetch ?? ((u, i) => globalThis.fetch(u, i)), { maxRetries: cfg.maxRetries, retryDelay: cfg.retryDelay })
  const plugin = `${cfg.apiHost}/plugins/menus/${encodeURIComponent(cfg.projectId)}`
  // The tags the server's revalidation webhook sends when a menu, or a URL it shows, changes.
  const tags = [`separe:${cfg.projectId}`, `separe:${cfg.projectId}:type:menu`, `separe:${cfg.projectId}:routes`]
  const caching = (next, cache) => (next ? { next, ...(cache ? { cache } : {}) } : cache ? { cache, next: { tags } } : { next: { revalidate: 300, tags } })
  async function location(name, o = {}) {
    const site = o.site ?? defaults.site
    const draft = o.draft ?? defaults.draft
    const url = `${plugin}/location/${encodeURIComponent(name)}${qs({ site, lang: o.lang ?? defaults.lang, dataset: cfg.dataset, perspective: draft ? 'drafts' : undefined })}`
    const token = o.token ?? cfg.token
    const fallback = 'fallback' in o ? o.fallback : defaults.fallback
    try {
      const res = await doFetch(url, { headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...caching(o.next ?? defaults.next, o.cache ?? defaults.cache) })
      if (!res.ok) {
        let error = null
        try { error = (await res.json())?.error ?? null } catch { /* not JSON */ }
        const e = new Error(`Separe menus: location "${name}" answered HTTP ${res.status}${error?.message ? `: ${error.message}` : ''}${error?.hint ? ` (${error.hint})` : ''}`)
        e.status = res.status
        e.code = error?.code
        throw e
      }
      return await res.json()
    } catch (e) {
      if (fallback !== undefined) return fallback
      throw e
    }
  }
  return { location, tags }
}
