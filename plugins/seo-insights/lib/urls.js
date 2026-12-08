// URL handling: one normal form for Search Console page URLs and the route index, and property matching.

/** `https://Example.com:443/Blog/Post/#top` → `https://example.com/Blog/Post`. Paths keep their case; the root keeps `/`. */
export function normalizeUrl(raw) {
  let u
  try { u = new URL(String(raw)) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  let path = u.pathname.replace(/\/{2,}/g, '/')
  if (path.length > 1) path = path.replace(/\/+$/, '')
  try { path = encodeURI(decodeURI(path)) } catch { /* keep as sent */ }
  return `${u.protocol}//${u.host.toLowerCase()}${path || '/'}${u.search}`
}

export const originOf = (url) => { try { const u = new URL(url); return `${u.protocol}//${u.host.toLowerCase()}` } catch { return null } }
export const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, '') } catch { return null } }

/** Does a Search Console property (`sc-domain:example.com` or `https://www.example.com/`) cover this URL? */
export function covers(property, url) {
  if (typeof property !== 'string' || !url) return false
  if (property.startsWith('sc-domain:')) {
    const domain = property.slice('sc-domain:'.length).toLowerCase()
    let host
    try { host = new URL(url).hostname.toLowerCase() } catch { return false }
    return host === domain || host.endsWith(`.${domain}`)
  }
  const n = normalizeUrl(url)
  const p = normalizeUrl(property)
  if (!n || !p) return false
  return p.endsWith('/') ? n.startsWith(p) || `${n}/` === p : n === p || n.startsWith(`${p}/`)
}

/**
 * The properties to read for a site: for each of its origins, the best property that covers it (a domain property
 * first, else the longest URL prefix), without repeats, so no page is counted twice.
 */
export function matchProperties(origins, properties) {
  const usable = properties.filter((p) => p.permissionLevel !== 'siteUnverifiedUser').map((p) => p.siteUrl)
  const picked = []
  for (const origin of origins) {
    const candidates = usable.filter((p) => covers(p, `${origin}/`))
    const domain = (p) => (p.startsWith('sc-domain:') ? 1 : 0)
    candidates.sort((a, b) => domain(b) - domain(a) || b.length - a.length) // a domain property first, then the most specific
    const best = candidates[0]
    if (best && !picked.includes(best)) picked.push(best)
  }
  // A domain property covers its URL-prefix properties: keep only the domain one.
  return picked.filter((p) => p.startsWith('sc-domain:') || !picked.some((d) => d !== p && d.startsWith('sc-domain:') && covers(d, p)))
}

/** A valid property string (the setting), or null. */
export function validProperty(value) {
  const v = String(value ?? '').trim()
  if (/^sc-domain:[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)) return v.toLowerCase()
  const n = /^https?:\/\//i.test(v) ? normalizeUrl(v) : null
  return n ? (n.endsWith('/') ? n : `${n}/`) : null
}
