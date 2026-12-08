// 0.98: sitemap files (pure). The route resolver builds the entries (src/i18n/resolver.ts sitemapRows), plugins
// adjust them, and this module splits them into files and writes the XML:
//   sitemapFiles()      page boundaries: at most `pageSize` URLs and 50 MB (sitemaps.org) per file, with each file's lastmod
//   sitemapEntryXml()   one <url> element;  sitemapUrlsetXml() / sitemapIndexXml()  whole files
//   withArchiveLastmod() archives get the newest lastmod of the documents of their type and language
//   onOrigin()          the entries of one host (domain-per-language sitemaps)
//   pageUrlOf()         where page n of an index is served: the website (`<site>/sitemap.xml?page=n`, or a `base`) or Separe
import type { SitemapEntry, SitemapRow } from './resolver.ts'

export const SITEMAP_LIMIT = 10_000
/** The sitemaps.org limit of URLs per file (a plugin may raise the page size up to this). */
const SITEMAP_MAX_PAGE = 50_000
/** The sitemaps.org limit of a file's uncompressed size: 50 MB (52,428,800 bytes). */
export const SITEMAP_MAX_BYTES = 52_428_800
/** URLs per sitemap file: the plugins' page size within 1 … 50,000 (the protocol's limit). */
export const sitemapPageSize = (n?: number): number => Math.min(Math.max(1, Math.floor(n ?? SITEMAP_LIMIT)), SITEMAP_MAX_PAGE)

/**
 * Where a public file of a site is served: by the website (default; it renders it with the SDK or
 * rewrites the path to Separe), or by Separe itself (sitemaps.org cross-submit). The sitemap and feeds share it.
 */
export type ServedFrom = 'website' | 'separe'
export const servedFromOf = (v: unknown): ServedFrom => (v === 'separe' ? 'separe' : 'website')
/** The public URL of such a file: the website's when the website serves it and has a URL, else Separe's route. */
export const servedUrl = (from: ServedFrom, urls: { website?: string | null; separe: string }): string => (from === 'website' && urls.website ? urls.website : urls.separe)

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'
const urlsetOpen = (images: boolean) => `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"${images ? ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"' : ''}>\n`
const URLSET_CLOSE = '</urlset>\n'
/** Bytes of a file around its entries (the largest head: with the image namespace). */
const FRAME_BYTES = Buffer.byteLength(HEAD + urlsetOpen(true) + URLSET_CLOSE)

/** One `<url>` element with its `hreflang` alternates and up to 1,000 `<image:image>` entries. */
export function sitemapEntryXml(e: SitemapEntry): string {
  const alts = Object.entries(e.alternates?.languages ?? {}).map(([tag, href]) => `    <xhtml:link rel="alternate" hreflang="${xml(tag)}" href="${xml(href)}"/>\n`).join('')
  const images = (e.images ?? []).slice(0, 1000).map((src) => `    <image:image><image:loc>${xml(src)}</image:loc></image:image>\n`).join('')
  return `  <url>\n    <loc>${xml(e.url)}</loc>\n${e.lastModified ? `    <lastmod>${xml(e.lastModified)}</lastmod>\n` : ''}` +
    `${e.changeFrequency ? `    <changefreq>${xml(e.changeFrequency)}</changefreq>\n` : ''}${e.priority !== undefined ? `    <priority>${e.priority}</priority>\n` : ''}${alts}${images}  </url>\n`
}

export const sitemapEntryBytes = (e: SitemapEntry): number => Buffer.byteLength(sitemapEntryXml(e))

/** A `<urlset>` file of these entries. */
export function sitemapUrlsetXml(entries: SitemapEntry[]): string {
  return HEAD + urlsetOpen(entries.some((e) => e.images?.length)) + entries.map(sitemapEntryXml).join('') + URLSET_CLOSE
}

/** A `<sitemapindex>` of these files, each with its `lastmod` when known. */
export function sitemapIndexXml(files: { url: string; lastModified?: string }[]): string {
  return HEAD + '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    files.map((f) => `  <sitemap><loc>${xml(f.url)}</loc>${f.lastModified ? `<lastmod>${xml(f.lastModified)}</lastmod>` : ''}</sitemap>\n`).join('') + '</sitemapindex>\n'
}

/** One file of a sitemap: entries `start` to `end` (exclusive), the newest lastmod among them and the XML size. */
export interface SitemapFile { page: number; start: number; end: number; lastModified?: string; bytes: number }

const newer = (a: string | undefined, b: string | undefined) => {
  if (!b) return a
  if (!a) return b
  const ta = Date.parse(a), tb = Date.parse(b)
  return Number.isNaN(tb) || (!Number.isNaN(ta) && ta >= tb) ? a : b
}

/**
 * Page boundaries: a new file starts at `pageSize` URLs or before a URL that would take the file over `maxBytes`
 * (sitemaps.org: 50,000 URLs and 50 MB uncompressed). `sizes[i]` is the XML size of entry i (sitemapEntryBytes).
 * Always at least one file: an empty sitemap is one empty `<urlset>`.
 */
export function sitemapFiles(entries: SitemapEntry[], opts: { pageSize?: number; maxBytes?: number; sizes?: ArrayLike<number> } = {}): SitemapFile[] {
  const size = sitemapPageSize(opts.pageSize)
  const budget = (opts.maxBytes ?? SITEMAP_MAX_BYTES) - FRAME_BYTES
  const files: SitemapFile[] = []
  let cur: SitemapFile = { page: 1, start: 0, end: 0, bytes: FRAME_BYTES }
  for (let i = 0; i < entries.length; i++) {
    const b = opts.sizes ? opts.sizes[i] : sitemapEntryBytes(entries[i])
    const n = cur.end - cur.start
    if (n > 0 && (n >= size || cur.bytes - FRAME_BYTES + b > budget)) {
      files.push(cur)
      cur = { page: cur.page + 1, start: i, end: i, bytes: FRAME_BYTES }
    }
    cur.end = i + 1
    cur.bytes += b
    cur.lastModified = newer(cur.lastModified, entries[i].lastModified)
  }
  files.push(cur)
  for (const f of files) if (!f.lastModified) delete f.lastModified
  return files
}

/**
 * Archives (rows without a document, with a type) get `lastmod`: the newest `lastModified` of the listed documents of
 * their type and language. Run it after the plugin hooks, so only documents that stay in the sitemap count. A row
 * that has a lastmod already keeps it; language roots and app routes (no type) get none.
 */
export function withArchiveLastmod(rows: SitemapRow[]): SitemapRow[] {
  const newest = new Map<string, string>()
  for (const r of rows) {
    if (!r.id || !r.lastModified) continue
    const k = `${r.type}\u0000${r.lang}`
    const n = newer(newest.get(k), r.lastModified)
    if (n) newest.set(k, n)
  }
  return rows.map((r) => {
    if (r.id || !r.type || r.lastModified) return r
    const lm = newest.get(`${r.type}\u0000${r.lang}`)
    return lm ? { ...r, lastModified: lm } : r
  })
}

/** Indexes of the entries on one origin (`https://de.example.com`): a sitemap lists only URLs of its own host. */
export function onOrigin(entries: SitemapEntry[], origin: string): number[] {
  const o = origin.replace(/\/+$/, '').toLowerCase()
  const out: number[] = []
  for (let i = 0; i < entries.length; i++) {
    const u = entries[i].url
    const head = u.slice(0, o.length).toLowerCase()
    if (head === o && (u.length === o.length || u[o.length] === '/' || u[o.length] === '?')) out.push(i)
  }
  return out
}

/** A `?base=` the caller passes: a path on the site (`/sitemap`, `/sitemaps/{page}.xml`) or an absolute URL on it. */
export type SitemapBase = { path: string } | { url: string }

/**
 * Check `?base=`. Returns the base, or a message for a `400`. Absolute URLs must be http(s) on one of `origins` (the
 * site's own), without credentials, query or fragment; `{page}` may appear once.
 */
export function parseSitemapBase(raw: string, origins: string[]): SitemapBase | string {
  if (raw.length > 300) return 'base is at most 300 characters'
  if ((raw.match(/\{page\}/g) ?? []).length > 1 || /[{}]/.test(raw.replace('{page}', ''))) return 'base may contain {page} once and no other braces'
  if (raw.startsWith('/')) {
    if (raw.startsWith('//') || !/^\/[A-Za-z0-9\-._~/%{}]*$/.test(raw) || /(^|\/)\.\.?(\/|$)/.test(raw)) return 'base must be a plain path such as /sitemap (letters, digits, - . _ ~ / %; no //, .. or query)'
    return { path: raw.replace(/\/+$/, '') || '/' }
  }
  let u: URL
  try { u = new URL(raw.replace('{page}', '0')) } catch { return 'base must be a path starting with / or an absolute URL on the site' }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'base must be an http(s) URL'
  if (u.username || u.password || u.search || u.hash || raw.includes('?') || raw.includes('#')) return 'base takes no credentials, query or fragment'
  const ok = origins.map((o) => o.toLowerCase())
  if (!ok.includes(u.origin.toLowerCase())) return ok.length ? `base must be on the site (${ok.join(', ')})` : 'base must be a path: the site has no URL (Settings › Websites)'
  return { url: raw.replace(/\/+$/, '') }
}

/**
 * The URL of page `n` of a sitemap index. Separe serves it: `separe` with `?page=n`. The website serves it: on
 * `origin` at `/sitemap.xml?page=n`, or at the `base`: `{page}` is replaced, otherwise Next's generateSitemaps shape
 * `<base>/<n>.xml`. Without an origin (the site has no URL), Separe's URL.
 */
export function pageUrlOf(n: number, o: { servedFrom: ServedFrom; origin: string; base?: SitemapBase; separe: string }): string {
  const withPage = (u: string) => `${u}${u.includes('?') ? '&' : '?'}page=${n}`
  const shaped = (b: string) => (b.includes('{page}') ? b.replace('{page}', String(n)) : `${b === '/' ? '' : b}/${n}.xml`)
  const website = !o.base ? (o.origin ? withPage(`${o.origin}/sitemap.xml`) : null)
    : 'url' in o.base ? shaped(o.base.url) : o.origin ? o.origin + shaped(o.base.path) : null
  return servedUrl(o.servedFrom, { website, separe: withPage(o.separe) })
}
