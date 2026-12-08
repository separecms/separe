// 0.99 (TES-557): the three feed formats from one model (pure, no imports from the app).
//   RSS 2.0          https://www.rssboard.org/rss-specification (+ atom:link, content:encoded, dc:creator, media:content)
//   Atom 1.0         RFC 4287
//   JSON Feed 1.1    https://www.jsonfeed.org/version/1.1/
// Text is escaped for XML 1.0 and characters XML 1.0 does not allow are removed (no CDATA: HTML is escaped as text).
// Dates: RFC 822 in RSS, RFC 3339 in Atom and JSON Feed.

export interface FeedImage { url: string; type?: string; length?: number; width?: number; height?: number; alt?: string }
export interface FeedPerson { name: string; url?: string }
export interface FeedCategory { label: string; url?: string }
export interface FeedItemModel {
  /** Stable id (guid, Atom id, JSON id): never the URL, so a changed slug is not a new item. */
  id: string
  url: string
  title: string
  /** Plain text. */
  summary?: string
  /** Sanitized HTML of the full text (full-text feeds only). */
  contentHtml?: string
  /** RFC 3339. */
  published: string
  modified: string
  authors: FeedPerson[]
  categories: FeedCategory[]
  image?: FeedImage
}
export interface FeedModel {
  /** Stable feed id (Atom id). */
  id: string
  title: string
  description?: string
  /** The page the feed is about (the site, the archive, the term or the author page). */
  homeUrl: string
  /** The feed's own URL per format (self links). */
  self: { rss: string; atom: string; json: string }
  /** BCP 47 tag of the feed's language. */
  language: string
  /** RFC 3339: the newest item's modified date (or when the feed was built when it has no items). */
  updated: string
  hub?: string | null
  icon?: string
  favicon?: string
  /** Minutes a reader may cache it (RSS ttl). */
  ttl: number
  generator: { name: string; version: string; uri: string }
  items: FeedItemModel[]
}

// XML 1.0 Char: #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF]; lone surrogates are not allowed either.
// Removed: C0 controls other than tab, LF and CR, U+FFFE, U+FFFF and unpaired surrogates.
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
export const stripInvalidXml = (s: string) => s.replace(INVALID_XML, '')
export const xmlText = (s: string) => stripInvalidXml(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
export const xmlAttr = (s: string) => xmlText(s).replace(/"/g, '&quot;').replace(/'/g, '&apos;')

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const p2 = (n: number) => String(n).padStart(2, '0')
/** RFC 822 (with a four-digit year, as RSS 2.0 recommends) in GMT: `Wed, 02 Oct 2002 13:00:00 GMT`. */
export function rfc822(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${DAYS[d.getUTCDay()]}, ${p2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} GMT`
}
/** RFC 3339 in UTC, seconds precision: `2026-11-27T09:00:00Z`. */
export function rfc3339(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n'
const el = (name: string, value: string | undefined, attrs = '') => (value ? `<${name}${attrs}>${xmlText(value)}</${name}>` : '')

export function renderRss(f: FeedModel): string {
  const media = f.items.some((i) => i.image)
  const out: string[] = [HEAD, `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"${media ? ' xmlns:media="http://search.yahoo.com/mrss/"' : ''}>\n<channel>\n`]
  out.push(`  ${el('title', f.title)}\n  ${el('link', f.homeUrl)}\n  <description>${xmlText(f.description || f.title)}</description>\n`)
  out.push(`  <atom:link href="${xmlAttr(f.self.rss)}" rel="self" type="application/rss+xml"/>\n`)
  if (f.hub) out.push(`  <atom:link href="${xmlAttr(f.hub)}" rel="hub"/>\n`)
  out.push(`  ${el('language', f.language)}\n  ${el('lastBuildDate', rfc822(f.updated))}\n  <ttl>${f.ttl}</ttl>\n  ${el('generator', `${f.generator.name} ${f.generator.version}`)}\n  ${el('docs', 'https://www.rssboard.org/rss-specification')}\n`)
  if (f.icon) out.push(`  <image><url>${xmlText(f.icon)}</url><title>${xmlText(f.title)}</title><link>${xmlText(f.homeUrl)}</link></image>\n`)
  for (const i of f.items) {
    out.push('  <item>\n')
    out.push(`    ${el('title', i.title)}\n    ${el('link', i.url)}\n    <guid isPermaLink="false">${xmlText(i.id)}</guid>\n    ${el('pubDate', rfc822(i.published))}\n`)
    if (i.summary) out.push(`    ${el('description', i.summary)}\n`)
    if (i.contentHtml) out.push(`    ${el('content:encoded', i.contentHtml)}\n`)
    for (const a of i.authors) out.push(`    ${el('dc:creator', a.name)}\n`)
    for (const c of i.categories) out.push(`    <category${c.url ? ` domain="${xmlAttr(c.url)}"` : ''}>${xmlText(c.label)}</category>\n`)
    if (i.image) {
      const m = i.image
      out.push(`    <media:content url="${xmlAttr(m.url)}" medium="image"${m.type ? ` type="${xmlAttr(m.type)}"` : ''}${m.length ? ` fileSize="${m.length}"` : ''}${m.width ? ` width="${m.width}"` : ''}${m.height ? ` height="${m.height}"` : ''}${m.alt ? `><media:description type="plain">${xmlText(m.alt)}</media:description></media:content>` : '/>'}\n`)
    }
    out.push('  </item>\n')
  }
  out.push('</channel>\n</rss>\n')
  return out.join('').replace(/^ +\n/gm, '')
}

export function renderAtom(f: FeedModel): string {
  const out: string[] = [HEAD, `<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${xmlAttr(f.language)}">\n`]
  out.push(`  <id>${xmlText(f.id)}</id>\n  <title type="text">${xmlText(f.title)}</title>\n`)
  if (f.description) out.push(`  <subtitle type="text">${xmlText(f.description)}</subtitle>\n`)
  out.push(`  <updated>${rfc3339(f.updated)}</updated>\n`)
  out.push(`  <link rel="self" type="application/atom+xml" href="${xmlAttr(f.self.atom)}"/>\n  <link rel="alternate" type="text/html" href="${xmlAttr(f.homeUrl)}"/>\n`)
  if (f.hub) out.push(`  <link rel="hub" href="${xmlAttr(f.hub)}"/>\n`)
  out.push(`  <generator uri="${xmlAttr(f.generator.uri)}" version="${xmlAttr(f.generator.version)}">${xmlText(f.generator.name)}</generator>\n`)
  if (f.icon) out.push(`  <icon>${xmlText(f.icon)}</icon>\n`)
  // RFC 4287 §4.1.1: a feed without an author needs one on every entry, so the feed has one (its title): entries
  // without authors inherit it.
  out.push(`  <author><name>${xmlText(f.title)}</name><uri>${xmlText(f.homeUrl)}</uri></author>\n`)
  for (const i of f.items) {
    out.push('  <entry>\n')
    out.push(`    <id>${xmlText(i.id)}</id>\n    <title type="text">${xmlText(i.title)}</title>\n    <link rel="alternate" type="text/html" href="${xmlAttr(i.url)}"/>\n`)
    out.push(`    <published>${rfc3339(i.published)}</published>\n    <updated>${rfc3339(i.modified)}</updated>\n`)
    for (const a of i.authors) out.push(`    <author><name>${xmlText(a.name)}</name>${a.url ? `<uri>${xmlText(a.url)}</uri>` : ''}</author>\n`)
    for (const c of i.categories) out.push(`    <category term="${xmlAttr(c.label)}"${c.url ? ` scheme="${xmlAttr(c.url)}"` : ''}/>\n`)
    if (i.summary) out.push(`    <summary type="html">${xmlText(escapeHtml(i.summary))}</summary>\n`)
    if (i.contentHtml) out.push(`    <content type="html">${xmlText(i.contentHtml)}</content>\n`)
    if (i.image) out.push(`    <link rel="enclosure" href="${xmlAttr(i.image.url)}"${i.image.type ? ` type="${xmlAttr(i.image.type)}"` : ''}${i.image.length ? ` length="${i.image.length}"` : ''}/>\n`)
    out.push('  </entry>\n')
  }
  out.push('</feed>\n')
  return out.join('')
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function renderJson(f: FeedModel): string {
  const clean = (s: string | undefined) => (s ? stripInvalidXml(s) : undefined)
  const body = {
    version: 'https://jsonfeed.org/version/1.1',
    title: clean(f.title),
    home_page_url: f.homeUrl,
    feed_url: f.self.json,
    ...(f.description ? { description: clean(f.description) } : {}),
    ...(f.icon ? { icon: f.icon } : {}),
    ...(f.favicon ? { favicon: f.favicon } : {}),
    language: f.language,
    ...(f.hub ? { hubs: [{ type: 'WebSub', url: f.hub }] } : {}),
    items: f.items.map((i) => ({
      id: i.id,
      url: i.url,
      title: clean(i.title),
      ...(i.summary ? { summary: clean(i.summary) } : {}),
      // JSON Feed 1.1: an item needs content_html or content_text; a summary feed carries the summary as text.
      ...(i.contentHtml ? { content_html: clean(i.contentHtml) } : { content_text: clean(i.summary ?? i.title) }),
      ...(i.image ? { image: i.image.url } : {}),
      date_published: rfc3339(i.published),
      date_modified: rfc3339(i.modified),
      ...(i.authors.length ? { authors: i.authors.map((a) => ({ name: clean(a.name), ...(a.url ? { url: a.url } : {}) })) } : {}),
      ...(i.categories.length ? { tags: i.categories.map((c) => clean(c.label)) } : {}),
    })),
  }
  return JSON.stringify(body, null, 2) + '\n'
}

export const renderFeed = (format: 'rss' | 'atom' | 'json', f: FeedModel): string => (format === 'rss' ? renderRss(f) : format === 'atom' ? renderAtom(f) : renderJson(f))
