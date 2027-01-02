// The links of a document (pure): what the link check reads, and how a link is understood. The server resolves them
// (server/links.js); the analysis matches its findings with the links the editor shows.

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
/** Objects whose `url` is a link of the page (an image or an embed has a `url` too). */
const LINKISH = /link|button|cta|nav/i
const words = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : '')

/**
 * Every link a visitor can follow: links and mentions in rich text, and `href` (or the `url` of a link, button or call to
 * action) in any other field. `[{ href, ref, text, path }]`: `ref` is the document a link points to, with `href` empty.
 * Hidden sections, system keys and the SEO field are left out.
 */
export function linksIn(doc, { seoField = 'seo' } = {}) {
  const out = []
  const walk = (v, path, key) => {
    if (Array.isArray(v)) { v.forEach((x, i) => { if (x?._hidden !== true) walk(x, `${path}[${i}]`, key) }); return }
    if (!isObj(v)) return
    if (v._type === 'block' && Array.isArray(v.children)) {
      const texts = new Map()
      for (const c of v.children) {
        if (c?._type === 'mention' && typeof c._ref === 'string') out.push({ href: '', ref: c._ref, text: '', path })
        for (const m of c?.marks ?? []) texts.set(m, (texts.get(m) ?? '') + (c.text ?? ''))
      }
      for (const d of v.markDefs ?? []) {
        if (!texts.has(d?._key)) continue
        const ref = d.reference?._ref ?? d._ref ?? d.internal?._ref
        const href = typeof d.href === 'string' ? d.href.trim() : ''
        if (ref || href) out.push({ href: ref ? '' : href, ref: ref ?? null, text: words(texts.get(d._key)), path })
      }
      return
    }
    const linkish = LINKISH.test(typeof v._type === 'string' ? v._type : '') || LINKISH.test(key)
    const href = typeof v.href === 'string' ? v.href.trim() : linkish && typeof v.url === 'string' ? v.url.trim() : ''
    if (href) out.push({ href, ref: null, text: words(v.text ?? v.label ?? v.title), path })
    for (const [k, x] of Object.entries(v)) if (!k.startsWith('_') && !(path === '' && k === seoField)) walk(x, path ? `${path}.${k}` : k, k)
  }
  walk(doc ?? {}, '', '')
  return out.map((l) => (l.ref ? { ...l, ref: l.ref.replace(/^drafts\./, '') } : l))
}

/**
 * What a link is: `{ kind: 'page', host, path }` on one of the project's websites (`hosts`; '' is the page's own),
 * `{ kind: 'file', … }` for a path that ends in a file name there, `{ kind: 'web', url }` elsewhere, or null for
 * everything that is not followed (an anchor, `mailto:`, `tel:`, a text that is no address).
 */
export function readLink(href, hosts) {
  const at = (host, path) => ({ kind: /\/[^/?]+\.(?!html?(\?|$))[a-z0-9]{2,5}(\?|$)/i.test(path) ? 'file' : 'page', host, path: path || '/' })
  if (href.startsWith('/') && !href.startsWith('//')) return at('', href.replace(/#.*$/, ''))
  if (!/^(https?:)?\/\//i.test(href)) return null
  let u
  try { u = new URL(href.startsWith('//') ? `https:${href}` : href) } catch { return null }
  if (!u.hostname || u.username || u.password) return null
  const host = u.host.toLowerCase()
  if (hosts.has(host)) return at(host, `${u.pathname}${u.search}`)
  u.hash = ''
  return { kind: 'web', url: u.toString() }
}

/** The problems a link can have, worst first: the words of every list and of the analysis. */
export const LINK_PROBLEMS = {
  missing_page: { severity: 'error', label: 'No such page' },
  unpublished: { severity: 'error', label: 'Not published' },
  broken: { severity: 'error', label: 'Broken' },
  unreachable: { severity: 'warning', label: 'No answer' },
  redirected: { severity: 'info', label: 'Redirects' },
  moved: { severity: 'info', label: 'Moved' },
}

/** The issues of `found` (the server's, per link) that the links of `doc` still have: `{ dead, redirected }`. */
export function issuesIn(doc, found, opts) {
  const byLink = new Map((found ?? []).map((f) => [f.ref ? `ref:${f.ref}` : f.href, f]))
  const hits = byLink.size ? linksIn(doc, opts).map((l) => ({ ...byLink.get(l.ref ? `ref:${l.ref}` : l.href), at: l })).filter((x) => x.code) : []
  return { dead: hits.filter((x) => LINK_PROBLEMS[x.code].severity !== 'info'), redirected: hits.filter((x) => LINK_PROBLEMS[x.code].severity === 'info') }
}
