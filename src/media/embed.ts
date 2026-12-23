// WS-L: oEmbed resolution for `embed` fields (POST /v1/projects/:pid/embed/resolve). Known providers are asked through
// their fixed oEmbed endpoints; any other page is fetched through the SSRF guard (fetchUrl) and read for oEmbed discovery
// links and OpenGraph tags. Results are cached in memory; every fetch has a timeout and a size cap.
// The SSRF guard is WS-S's outboundRequest (src/lib/outbound.ts), shared with imports and webhooks.
//
// TES-388 (0.40): social posts. X, Instagram, Facebook, TikTok, Threads, Bluesky, Reddit and Pinterest are asked
// through their fixed oEmbed endpoints; LinkedIn (no oEmbed) is read for OpenGraph tags; Mastodon posts on any
// instance through the instance's public status API (SSRF-guarded like any page), falling back to its oEmbed endpoint.
// Each social value carries a snapshot read from the answer and the provider's markup: `text` (an excerpt),
// `authorName`, `authorHandle`, `authorUrl`, `publishedAt`, `thumbnailUrl` and `postId`, so cards need no third-party
// script. Meta (Instagram, Facebook) answers without a token since June 2026, at lower rate limits; a project or
// instance app token (src/media/embed-settings.ts) is sent when one is set, and a refusal without one says how to add it.
//
// TES-392 (0.41): checked against the live services (public brand posts, November 2026). What they answer today:
// Meta's oEmbed (Instagram, Facebook, Threads) has no author, caption or thumbnail any more, so those snapshots hold the
// post id and what the URL tells; TikTok's oEmbed is an iframe with the video id only; LinkedIn's post pages carry the
// post as JSON-LD. A post the provider says does not exist or cannot be embedded is `embed_not_embeddable`. A network that
// refuses the server (HTTP 401/403/429/999, 5xx, a timeout) gives a link card with what the URL tells (`partial: true`,
// not cached), never a request dressed up as a browser.
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { asciiLower, elements, isJsSpace, isWord, replaceDelimited, startTags } from '../lib/scan.ts'
import { assertPublicUrl, outboundRequest } from '../lib/outbound.ts' // WS-S: the SSRF guard (connect-time, every redirect)
import { allowedEmbedProviders, embedProvider } from '../schema/fields/types/media.ts'
import { embedPostId, embedProviderName, isSocialProvider } from '../../sdk/embed.js'
import { VERSION } from '../version.ts'

export interface EmbedValue {
  _type: 'embed'
  url: string
  provider: string
  title?: string
  authorName?: string
  /** TES-388: the social snapshot. */
  authorHandle?: string
  authorUrl?: string
  text?: string
  publishedAt?: string
  postId?: string
  thumbnailUrl?: string
  /** 0.43 (TES-394): the thumbnail's size in pixels as the provider gives it (oEmbed thumbnail_width/height, og:image:width/height). */
  thumbnailWidth?: number
  thumbnailHeight?: number
  html?: string
  width?: number
  height?: number
  /** When the snapshot was fetched; absent on a link card the provider refused (TES-392), so a refresh retries it. */
  fetchedAt?: string
}

interface FetchRequest { maxBytes: number; timeoutMs: number; headers: Record<string, string> }
/** The transport (tests replace it). The default goes through outboundRequest: private addresses are refused on every hop. */
type EmbedFetcher = (url: string, req: FetchRequest) => Promise<{ bytes: Uint8Array; contentType?: string }>

/** A non-2xx answer: its status and the start of its body (Meta explains refusals in JSON). Transports may throw it. */
export class UpstreamError extends Error {
  status: number
  body: string
  constructor(status: number, body = '') {
    super(`HTTP ${status}`)
    this.status = status
    this.body = body
  }
}

async function guardedGet(url: string, req: FetchRequest) {
  const res = await outboundRequest(url, { ...req, maxRedirects: 3 })
  if (res.status < 200 || res.status >= 300) throw new UpstreamError(res.status, new TextDecoder().decode(new Uint8Array(res.body).subarray(0, 2000)))
  return { bytes: new Uint8Array(res.body), contentType: res.headers['content-type'] }
}

/** oEmbed endpoints of the built-in providers (fixed hosts: the user URL is only a query parameter). */
const OEMBED_ENDPOINTS: Record<string, string> = {
  youtube: 'https://www.youtube.com/oembed?format=json&url=',
  vimeo: 'https://vimeo.com/api/oembed.json?url=',
  x: 'https://publish.x.com/oembed?omit_script=false&url=', // TES-392: publish.twitter.com answers 301 to this host
  spotify: 'https://open.spotify.com/oembed?url=',
  soundcloud: 'https://soundcloud.com/oembed?format=json&url=',
  // TES-388: social networks that answer without a token.
  tiktok: 'https://www.tiktok.com/oembed?url=',
  threads: 'https://graph.threads.com/v1.0/oembed?url=',
  bluesky: 'https://embed.bsky.app/oembed?format=json&url=',
  reddit: 'https://www.reddit.com/oembed?url=',
  pinterest: 'https://www.pinterest.com/oembed.json?url=',
}

/** Meta's Graph API (Instagram and Facebook oEmbed). TES-392: v27.0 is current (November 2026); v25.0 to v27.0 answer alike. */
export const META_GRAPH = 'https://graph.facebook.com/v27.0'
const META_PROVIDERS = new Set(['instagram', 'facebook'])
/** Providers whose oEmbed answer may be missing: their page's OpenGraph tags are read instead. */
const PAGE_FALLBACK = new Set(['pinterest'])
/** TES-392: social networks that get a link card when they refuse the server (Meta has the token path, Mastodon its own chain). */
const LINK_CARD = new Set(['x', 'tiktok', 'threads', 'bluesky', 'linkedin', 'pinterest', 'reddit'])
/** Meta Graph error codes that mean "no such post, or it may not be embedded" (24) or a URL Meta cannot read (100). */
const META_NOT_EMBEDDABLE = new Set([24, 100])

const TIMEOUT_MS = 5_000
const JSON_MAX = 256 * 1024
const HTML_MAX = 2 * 1024 * 1024
const HTML_FIELD_MAX = 20_000
const TEXT_MAX = 500
const CACHE_TTL_MS = 24 * 3600_000
const CACHE_MAX = 500
const UA = `Separe/${VERSION} (+headless CMS; oEmbed preview)`

const str = (v: unknown, max = 500) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined)
/** 0.43 (TES-394): a thumbnail URL with its size; the size only with a URL, and only positive whole pixels. */
function thumbnail(url: string | undefined, w: unknown, h: unknown): Pick<EmbedValue, 'thumbnailUrl' | 'thumbnailWidth' | 'thumbnailHeight'> {
  if (!url) return {}
  const px = (v: unknown) => { const n = num(v); return n !== undefined && n > 0 && n <= 100_000 ? Math.round(n) : undefined }
  return { thumbnailUrl: url, thumbnailWidth: px(w), thumbnailHeight: px(h) }
}
const httpUrl = (v: unknown, base?: string) => {
  if (typeof v !== 'string' || !v) return undefined
  try { const u = new URL(v, base); return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : undefined } catch { return undefined }
}

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|#39|nbsp|mdash|ndash|hellip);/gi, (_, e: string) => {
    const k = e.toLowerCase()
    if (k === 'amp') return '&'
    if (k === 'lt') return '<'
    if (k === 'gt') return '>'
    if (k === 'quot') return '"'
    if (k === 'apos' || k === '#39') return "'"
    if (k === 'nbsp') return ' '
    if (k === 'mdash') return '—'
    if (k === 'ndash') return '–'
    if (k === 'hellip') return '…'
    const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10)
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''
  })
}

// 0.94.1 (TES-600): the page is read with linear scans (src/lib/scan.ts), never with regexes such as /<meta\b([^>]*)>/gi
// that rescan to the end of the page from every unclosed tag (a 600 KB page of "<meta " took 45 s).

/** Attributes of every `<meta>` / `<link>` tag in the document (scanned: enough for metadata). */
function tags(html: string, name: 'meta' | 'link', lower = asciiLower(html)): Record<string, string>[] {
  const out: Record<string, string>[] = []
  for (const t of startTags(html, name, lower)) out.push(tagAttrs(t.attrs))
  return out
}

/** Attributes as /([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g reads them, in one pass. */
function tagAttrs(src: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const n = src.length
  const code = (i: number) => src.charCodeAt(i)
  const isName = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 58 || c === 45
  let i = 0
  while (i < n) {
    if (!isName(code(i))) { i++; continue }
    let j = i
    while (isName(code(j))) j++
    let k = j
    while (isJsSpace(code(k))) k++
    let value: string | undefined, end = j
    if (code(k) === 61) {
      k++
      while (isJsSpace(code(k))) k++
      const c = src[k]
      const close = c === '"' || c === "'" ? src.indexOf(c, k + 1) : -1
      if (close >= 0) { value = src.slice(k + 1, close); end = close + 1 }
      else if (k < n && c !== '>' && !isJsSpace(code(k))) {
        let r = k
        while (r < n && src[r] !== '>' && !isJsSpace(code(r))) r++
        value = src.slice(k, r); end = r
      }
    }
    // A name without a value is no match: the scan goes on after it (a shorter name cannot match either).
    if (value !== undefined) attrs[src.slice(i, j).toLowerCase()] = decodeEntities(value)
    i = end
  }
  return attrs
}

/** The text of the first <title>, as /<title[^>]*>([^<]*)<\/title>/i finds it. */
function pageTitle(html: string, lower: string): string | undefined {
  for (let at = lower.indexOf('<title'); at >= 0;) {
    const gt = lower.indexOf('>', at + 6)
    if (gt < 0) return undefined
    const lt = lower.indexOf('<', gt + 1)
    if (lt < 0) return undefined
    if (lower.startsWith('</title>', lt)) return html.slice(gt + 1, lt)
    at = lower.indexOf('<title', lt) // a start before `lt` ends at the same `>` and `<`, and fails the same way
  }
  return undefined
}

// ---------------------------------------------------------------- TES-388: social snapshot

/** The text of an HTML fragment: tags removed (line breaks kept), entities decoded, whitespace collapsed. */
function plain(html: string): string {
  return decodeEntities(replaceDelimited(paragraphBreaks(html.replace(/<br\s*\/?>/gi, '\n')), '', '<', '>', true))
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}
/** `html.replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')` in one pass. */
function paragraphBreaks(html: string): string {
  const lower = asciiLower(html)
  let out = '', last = 0
  for (let at = lower.indexOf('</p>'); at >= 0;) {
    let k = at + 4
    while (isJsSpace(lower.charCodeAt(k))) k++
    if (!lower.startsWith('<p', k)) { at = lower.indexOf('</p>', at + 1); continue }
    const gt = lower.indexOf('>', k + 2)
    if (gt < 0) break // no `>` after this one, so none after any later one
    out += html.slice(last, at) + '\n\n'
    last = gt + 1
    at = lower.indexOf('</p>', last)
  }
  return last ? out + html.slice(last) : html
}
const excerpt = (s: string | undefined) => (!s ? undefined : s.length > TEXT_MAX ? `${s.slice(0, TEXT_MAX - 1).trimEnd()}…` : s)

/** A date as people write it ("November 14, 2026", "Nov 14, 2026 at 10:00 AM") or ISO; undefined when unreadable. */
export function isoDate(s: string | undefined): string | undefined {
  if (!s || s.length > 80) return undefined
  const t = s.replace(/\s+at\s+/i, ' ').trim()
  if (!/\b\d{4}\b/.test(t)) return undefined
  const utc = Date.parse(`${t} UTC`)
  const ms = /^\d{4}-\d{2}-\d{2}/.test(t) ? Date.parse(t) : Number.isFinite(utc) ? utc : Date.parse(t)
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined
}

/** The last path segment of a profile URL as a handle ("https://twitter.com/separe" → "separe", "/@jan" → "jan"). */
function handleFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const seg = new URL(url).pathname.split('/').filter(Boolean)
    const last = seg[seg[0] === 'profile' ? 1 : seg.length - 1]
    return last && !/^\d+$/.test(last) ? decodeURIComponent(last).replace(/^@/, '') : undefined
  } catch { return undefined }
}

/** The author's handle in a post URL: TikTok and Threads `/@user/…`, Instagram `/user/p/…`. */
function handleInUrl(url: string, provider: string): string | undefined {
  let path: string
  try { path = new URL(url).pathname } catch { return undefined }
  if (provider === 'tiktok' || provider === 'threads') return /^\/@([A-Za-z0-9_.]+)/.exec(path)?.[1]
  if (provider === 'instagram') {
    const user = /^\/([A-Za-z0-9_.]+)\/(?:p|reel|reels|tv)\//.exec(path)?.[1]
    return user && !['p', 'reel', 'reels', 'tv', 'explore', 'stories'].includes(user) ? user : undefined
  }
  return undefined
}

/**
 * The post in a page's JSON-LD (LinkedIn: `SocialMediaPosting`, `DiscussionForumPosting`, `VideoObject`; articles):
 * author, date, body and image. Undefined when the page has none.
 */
export function readJsonLdPost(html: string): { author?: string; authorUrl?: string; publishedAt?: string; text?: string; image?: string } | undefined {
  const TYPES = /^(?:SocialMediaPosting|DiscussionForumPosting|VideoObject|Article|NewsArticle|BlogPosting)$/
  for (const json of ldJsonScripts(html)) {
    let d: unknown
    try { d = JSON.parse(json) } catch { continue }
    const list = Array.isArray(d) ? d : isObj(d) && Array.isArray(d['@graph']) ? d['@graph'] : [d]
    const post = list.find((x): x is Record<string, unknown> => isObj(x) && TYPES.test(String(x['@type'])))
    if (!post) continue
    const who = [post.author, post.creator].map((a) => (Array.isArray(a) ? a[0] : a)).find(isObj)
    const img = Array.isArray(post.image) ? post.image[0] : post.image
    return {
      author: str(who?.name, 200), authorUrl: httpUrl(who?.url),
      publishedAt: isoDate(str(post.datePublished) ?? str(post.uploadDate)),
      text: str(post.articleBody, 5000) ?? str(post.description, 5000) ?? str(post.text, 5000),
      image: httpUrl(isObj(img) ? img.url : img) ?? httpUrl(post.thumbnailUrl),
    }
  }
  return undefined
}

/** The JSON-LD scripts of a page, as /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi finds them. */
function* ldJsonScripts(html: string): Generator<string> {
  const lower = asciiLower(html)
  let i = 0
  for (;;) {
    let at = lower.indexOf('<script', i)
    while (at >= 0 && isWord(lower.charCodeAt(at + 7))) at = lower.indexOf('<script', at + 1)
    if (at < 0) return
    const gt = lower.indexOf('>', at + 7)
    if (gt < 0) return
    // A later start before `gt` reads a part of this tag: it has the type only if this one has it.
    if (!/type=["']application\/ld\+json["']/.test(lower.slice(at + 7, gt))) { i = gt + 1; continue }
    const end = lower.indexOf('</script>', gt + 1)
    if (end < 0) return
    yield html.slice(gt + 1, end)
    i = end + 9
  }
}

interface Markup { text?: string; publishedAt?: string; handle?: string; author?: string; postId?: string }

/**
 * The snapshot in a provider's embed markup: the post text (the blockquote's first paragraph), the date (the last link
 * that reads as a date), the "(@handle)" after the author, and ids the original embed needs (Bluesky's at:// URI,
 * TikTok's video id). Regex based on purpose: the markup is only read, never rendered.
 */
export function readMarkup(html: string): Markup {
  const out: Markup = {}
  const first = (text: string, name: string) => { const e = elements(text, name).next(); return e.done ? undefined : e.value.inner }
  const quote = first(html, 'blockquote') ?? html
  const p = first(quote, 'p')
  const text = p ? plain(p).replace(/\[(?:image|video|contains quote post or other embedded content)[^\]]*\]\s*$/i, '').trim() : ''
  if (text && !/^(?:A post shared by|View this post on)/i.test(text)) out.text = text
  const anchors = [...elements(quote, 'a')].map((m) => plain(m.inner))
  for (let i = anchors.length - 1; i >= 0 && !out.publishedAt; i--) out.publishedAt = isoDate(anchors[i])
  const all = plain(quote)
  const shared = /(?:shared by|Posted by)\s+([^(\n]+?)\s*\(@([A-Za-z0-9_.]+)\)/i.exec(all)
  if (shared) { out.author = shared[1].trim(); out.handle = shared[2] }
  out.handle ??= /\(@([A-Za-z0-9_.-]+(?:@[A-Za-z0-9.-]+)?)\)/.exec(all)?.[1]
  // Facebook: "Posted by Facebook on Friday, December 5, 2014" (the date is a link or plain text).
  const posted = /Posted by\s+([^\n]+?)\s+on\s+(?:[A-Z][a-z]+day,\s+)?([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(all)
  if (posted) { out.author ??= posted[1].trim(); out.publishedAt ??= isoDate(posted[2]) }
  out.postId = /data-bluesky-uri=["'](at:\/\/[^"']+)["']/i.exec(html)?.[1] ?? /data-video-id=["'](\d+)["']/i.exec(html)?.[1]
  return out
}

/** Fills the social snapshot of a resolved value (social providers only; video and audio values stay as they were). */
function withSnapshot(v: EmbedValue, o: Record<string, unknown> = {}): EmbedValue {
  if (!isSocialProvider(v.provider)) return v
  const m = v.html ? readMarkup(v.html) : {}
  v.authorUrl ??= httpUrl(o.author_url)
  // Bluesky's author_name is "Bluesky (@bsky.app)": the handle is stored on its own.
  const named = v.authorName ? /^(.+?)\s*\(@([^)\s]+)\)$/.exec(v.authorName) : null
  if (named) v.authorName = named[1]
  v.authorName ??= m.author
  const tiktokHandle = typeof o.author_unique_id === 'string' && o.author_unique_id ? o.author_unique_id : undefined
  v.authorHandle ??= tiktokHandle ?? m.handle ?? named?.[2] ?? (['x', 'tiktok', 'threads'].includes(v.provider) ? handleFromUrl(v.authorUrl) : undefined)
  // TES-392: Meta's and TikTok's answers carry no author any more; the post URL often names it (/@user/…, /user/p/…).
  v.authorHandle ??= handleInUrl(v.url, v.provider)
  if (v.provider === 'reddit') v.authorUrl ??= httpUrl(/href="(https:\/\/www\.reddit\.com\/user\/[^"/]+\/?)"/.exec(v.html ?? '')?.[1])
  // TikTok's and Pinterest's oEmbed title is the caption; the other titles are titles.
  const caption = v.provider === 'tiktok' || v.provider === 'pinterest' ? v.title : undefined
  v.text ??= excerpt(m.text ?? caption)
  v.publishedAt ??= m.publishedAt
  const productId = v.provider === 'tiktok' && typeof o.embed_product_id === 'string' && /^\d{5,25}$/.test(o.embed_product_id) ? o.embed_product_id : undefined
  v.postId ??= m.postId ?? productId ?? embedPostId(v.url, v.provider) // TikTok short links (vm.tiktok.com) carry no id
  if (!v.title || v.title === caption) v.title = v.authorName ? `${v.authorName} on ${embedProviderName(v.provider)}` : (v.title ?? `${embedProviderName(v.provider)} post`)
  return v
}

function fromOembed(json: unknown, url: string, provider: string): EmbedValue {
  const o = (typeof json === 'object' && json !== null ? json : {}) as Record<string, unknown>
  return withSnapshot({
    _type: 'embed', url, provider,
    title: str(o.title), authorName: str(o.author_name), ...thumbnail(httpUrl(o.thumbnail_url), o.thumbnail_width, o.thumbnail_height),
    html: typeof o.html === 'string' ? o.html.slice(0, HTML_FIELD_MAX) : undefined,
    width: num(o.width), height: num(o.height), fetchedAt: new Date().toISOString(),
  }, o)
}

const compact = (v: EmbedValue): EmbedValue => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as unknown as EmbedValue
const tokenHint = 'Add a Meta app token ("<app id>|<client token>") in Settings › Media › Embeds and maps, with PATCH /v1/projects/<project>/embed/settings or the MCP tool update_settings (section "embeds"); an instance admin can set one for every project in Server admin › Site address'
const keepLinkHint = 'The value can still be saved as { "url": "…" } without a preview'

/** A failed request to a provider: the HTTP status (none for a timeout or a network error) and the start of the body. */
interface Failure { status?: number; body: string; message: string }
function failureOf(e: unknown): Failure {
  if (e instanceof UpstreamError) return { status: e.status, body: e.body, message: e.message }
  const message = e instanceof Error ? e.message : String(e)
  const status = Number(/HTTP (\d{3})/.exec(message)?.[1] ?? 0) || undefined
  return { status, body: '', message }
}
/** Meta's error object (`{ "error": { "code": 24, "message": "…" } }`); its user-facing texts are localised, so only `message` is used. */
function metaError(body: string): { code?: number; message?: string } | undefined {
  try {
    const e = (JSON.parse(body) as { error?: { code?: unknown; message?: unknown } }).error
    return e ? { code: typeof e.code === 'number' ? e.code : undefined, message: typeof e.message === 'string' ? e.message.slice(0, 200) : undefined } : undefined
  } catch { return undefined }
}
/** The provider says the post does not exist or may not be embedded: HTTP 404, Meta's code 24/100, Pinterest's "not found". */
function notEmbeddable(f: Failure): boolean {
  if (f.status === 404 || f.status === 410) return true
  const meta = metaError(f.body)
  if (meta?.code !== undefined && META_NOT_EMBEDDABLE.has(meta.code)) return true
  return f.status === 400 && /not found/i.test(f.body)
}
/** The provider refused the server or was unreachable (bots blocked, rate limited, down): a link card is the honest answer. */
const refused = (f: Failure) => f.status === undefined || [401, 403, 429, 999].includes(f.status) || f.status >= 500

/** A request failure as the error the API answers. */
function toError(e: unknown, provider: string): SepareError {
  if (e instanceof SepareError) return e
  const f = failureOf(e)
  const name = embedProviderName(provider) || provider
  const known = isSocialProvider(provider) || provider in OEMBED_ENDPOINTS
  if (known && notEmbeddable(f)) {
    return new SepareError(422, 'embed_not_embeddable', `${name} says this ${isSocialProvider(provider) ? 'post' : 'item'} does not exist or cannot be embedded`, {
      details: { provider, status: f.status }, hint: `Open the link in a private browser window: the post must be public and its author must allow embedding. ${keepLinkHint}`,
    })
  }
  const why = metaError(f.body)?.message
  return new SepareError(502, 'embed_failed', `Could not resolve the embed: ${f.message}${why ? ` (${why})` : ''}`, { details: { provider, ...(f.status ? { status: f.status } : {}) }, hint: `Check that the URL is public and points at a page or media item; ${keepLinkHint.toLowerCase()}` })
}

export interface ResolveOptions {
  /** Allowed providers (the field's options.providers; presets such as "social" are expanded). */
  providers?: string[]
  /** Ask the provider again instead of using the cache (refresh). */
  fresh?: boolean
  /** TES-388: Meta app token for Instagram and Facebook (src/media/embed-settings.ts); tokenless when absent. */
  metaToken?: string | null
}

export interface ResolveResult {
  embed: EmbedValue
  cached: boolean
  /** TES-392: the network refused the server; `embed` is a link card with what the URL tells (not cached, no fetchedAt). */
  partial?: true
  warning?: { code: 'embed_provider_refused'; message: string; hint: string }
}

export class EmbedResolver {
  #cache = new Map<string, { at: number; value: EmbedValue }>()
  fetcher: EmbedFetcher
  now: () => number = () => Date.now()

  constructor(fetcher: EmbedFetcher = guardedGet) {
    this.fetcher = fetcher
  }

  /** Resolves a media URL to an embed value. `providers` restricts the providers (as on the field's options). */
  async resolve(input: unknown, opts: ResolveOptions = {}): Promise<ResolveResult> {
    if (typeof input !== 'string' || !input.trim() || input.length > 2048) throw new SepareError(400, 'invalid_url', 'Send { "url": "https://…" } (at most 2048 characters)')
    let u: URL
    try { u = new URL(input.trim()) } catch { throw new SepareError(400, 'invalid_url', `Invalid URL ${input}`) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SepareError(400, 'invalid_url', 'Only http(s) URLs can be embedded')
    if (u.username || u.password) throw new SepareError(400, 'invalid_url', 'URLs with credentials cannot be embedded')
    const url = u.toString()
    const provider = embedProvider(url) ?? u.hostname
    const allowed = allowedEmbedProviders(opts.providers)
    if (allowed.length && !allowed.includes(provider)) {
      throw new SepareError(422, 'embed_provider_not_allowed', `${provider} embeds are not allowed here`, { hint: `Allowed providers: ${allowed.join(', ')}` })
    }
    const hit = this.#cache.get(url)
    if (hit && !opts.fresh && this.now() - hit.at < CACHE_TTL_MS) return { embed: hit.value, cached: true } // WS-G (TES-179): refresh asks fresh
    let value: EmbedValue
    try {
      value = compact(await this.#resolve(u, url, provider, opts))
    } catch (e) {
      // SEPARE_ALLOW_PRIVATE_NETWORK does not cover embeds: a hint that names it would send the reader the wrong way.
      if (e instanceof SepareError && e.code === 'private_address') e.hint = 'Embeds resolve public pages only; link to a public address'
      const f = e instanceof SepareError ? null : failureOf(e)
      if (!f || !LINK_CARD.has(provider) || !refused(f)) throw toError(e, provider)
      // TES-392: no browser disguise; a link card with the post id, which still loads the original embed on websites.
      const name = embedProviderName(provider)
      const embed = compact(withSnapshot({ _type: 'embed', url, provider } as EmbedValue))
      return {
        embed, cached: false, partial: true,
        warning: { code: 'embed_provider_refused', message: `${name} refused the request (${f.status ? `HTTP ${f.status}` : f.message}); saved what the link tells`, hint: 'Websites still show the card and load the original post on click. Refresh the embed later (POST /v1/projects/<project>/embeds/refresh) to fetch the snapshot' },
      }
    }
    this.#cache.set(url, { at: this.now(), value })
    if (this.#cache.size > CACHE_MAX) this.#cache.delete(this.#cache.keys().next().value!)
    return { embed: value, cached: false }
  }

  async #resolve(u: URL, url: string, provider: string, opts: ResolveOptions): Promise<EmbedValue> {
    if (META_PROVIDERS.has(provider)) return this.#meta(u, url, provider, opts.metaToken ?? null)
    if (provider === 'mastodon') { await assertPublicUrl(u); return this.#mastodon(u, url) }
    if (provider === 'linkedin') return this.#linkedin(url)
    const endpoint = OEMBED_ENDPOINTS[provider]
    // The SSRF guard runs on every URL a user controls, even when only a fixed oEmbed host is contacted.
    if (!endpoint) { await assertPublicUrl(u); return this.#page(url, provider) }
    if (!PAGE_FALLBACK.has(provider)) return this.#oembed(endpoint + encodeURIComponent(url), url, provider)
    try { return await this.#oembed(endpoint + encodeURIComponent(url), url, provider) } catch (e) {
      if (e instanceof SepareError || notEmbeddable(failureOf(e))) throw e
      return withSnapshot(await this.#page(url, provider)) // a provider host; the transport guards every hop
    }
  }

  /** GET through the transport. Non-2xx answers, timeouts and network errors are thrown as they are (see toError). */
  async #get(url: string, max: number, accept: string, headers: Record<string, string> = {}) {
    return this.fetcher(url, { maxBytes: max, timeoutMs: TIMEOUT_MS, headers: { 'user-agent': UA, accept, ...headers } })
  }

  async #json(endpoint: string, provider: string, headers?: Record<string, string>): Promise<unknown> {
    const { bytes } = await this.#get(endpoint, JSON_MAX, 'application/json', headers)
    try { return JSON.parse(new TextDecoder().decode(bytes)) } catch { throw new SepareError(502, 'embed_failed', `${embedProviderName(provider) || provider} returned an invalid oEmbed response`) }
  }

  async #oembed(endpoint: string, url: string, provider: string): Promise<EmbedValue> {
    return fromOembed(await this.#json(endpoint, provider), url, provider)
  }

  /**
   * Instagram and Facebook: Meta's oEmbed. The token goes in the Authorization header (never in a URL that could be
   * logged). Without a token Meta may refuse (rate limits); that refusal names the setting to fill. A post that does not
   * exist or may not be embedded is `embed_not_embeddable` with or without a token.
   */
  async #meta(u: URL, url: string, provider: string, token: string | null): Promise<EmbedValue> {
    const endpoint = (provider === 'instagram' ? `${META_GRAPH}/instagram_oembed?omitscript=true&url=`
      : `${META_GRAPH}/${/\/(?:videos|watch|reel)\b/.test(u.pathname) || u.hostname.endsWith('fb.watch') ? 'oembed_video' : 'oembed_post'}?omitscript=true&url=`) + encodeURIComponent(url)
    const name = embedProviderName(provider)
    try {
      return fromOembed(await this.#json(endpoint, provider, token ? { authorization: `Bearer ${token}` } : {}), url, provider)
    } catch (e) {
      if (e instanceof SepareError) throw e
      const f = failureOf(e)
      if (f.status && f.status >= 400 && f.status < 500 && !notEmbeddable(f)) {
        const why = metaError(f.body)?.message
        if (!token) throw new SepareError(422, 'embed_token_required', `${name} refused the request without an app token (HTTP ${f.status}${why ? `: ${why}` : ''})`, { details: { provider }, hint: tokenHint })
        throw new SepareError(502, 'embed_failed', `${name} refused the request with the configured app token (HTTP ${f.status}${why ? `: ${why}` : ''})`, { details: { provider }, hint: 'Check the Meta app token in Settings › Media › Embeds and maps: it is "<app id>|<client token>" of an app with oEmbed Read, or a valid access token' })
      }
      throw e
    }
  }

  /** Mastodon (any instance): the public status API, then the instance's oEmbed endpoint. */
  async #mastodon(u: URL, url: string): Promise<EmbedValue> {
    const id = embedPostId(url, 'mastodon')!
    try {
      const s = await this.#json(`${u.origin}/api/v1/statuses/${id}`, 'mastodon') as Record<string, unknown>
      const acc = (typeof s.account === 'object' && s.account !== null ? s.account : {}) as Record<string, unknown>
      const media = Array.isArray(s.media_attachments) ? s.media_attachments as Record<string, unknown>[] : []
      const card = (typeof s.card === 'object' && s.card !== null ? s.card : {}) as Record<string, unknown>
      const acct = str(acc.acct)
      const content = typeof s.content === 'string' ? plain(s.content) : ''
      const spoiler = str(s.spoiler_text)
      return withSnapshot({
        _type: 'embed', url, provider: 'mastodon',
        authorName: str(acc.display_name) ?? str(acc.username), authorHandle: acct ? (acct.includes('@') ? acct : `${acct}@${u.hostname}`) : undefined,
        authorUrl: httpUrl(acc.url), text: excerpt(spoiler ? `${spoiler}\n\n${content}`.trim() : content || undefined),
        publishedAt: isoDate(str(s.created_at)), postId: str(s.id) ?? id,
        ...mastodonThumbnail(media, card),
        fetchedAt: new Date().toISOString(),
      })
    } catch (e) {
      if (e instanceof SepareError && (e.code === 'invalid_url' || e.code === 'private_address')) throw e
      return this.#oembed(`${u.origin}/api/oembed?url=${encodeURIComponent(url)}`, url, 'mastodon')
    }
  }

  /**
   * LinkedIn has no oEmbed. TES-392: the public post page carries the post as JSON-LD (author, date, body, image); its
   * og:title is "<headline> | LinkedIn" (older pages: "<author> on LinkedIn: <text>"). A refusal (HTTP 999) is a link card.
   */
  async #linkedin(url: string): Promise<EmbedValue> {
    // (the og:image size does not describe the JSON-LD image: a different image drops it)
    const html = await this.#html(url)
    const v = this.#fromPage(url, 'linkedin', html ?? '')
    const ld = html ? readJsonLdPost(html) : undefined
    const og = v.title ? /^(.+?) on LinkedIn\b[:\s]*(.*)$/s.exec(v.title) : null
    if (ld) {
      v.authorName = ld.author; v.authorUrl = ld.authorUrl; v.publishedAt = ld.publishedAt ?? v.publishedAt
      v.text = excerpt(ld.text) ?? v.text
      if (ld.image && ld.image !== v.thumbnailUrl) Object.assign(v, { thumbnailUrl: ld.image, thumbnailWidth: undefined, thumbnailHeight: undefined })
      v.title = undefined // "<headline> | LinkedIn | 12 comments": the card title becomes "<author> on LinkedIn"
    } else if (og) { v.authorName = og[1].trim(); if (og[2]) v.text ??= excerpt(og[2].trim()) }
    return withSnapshot(v)
  }

  /** A page's HTML, or undefined when it is not HTML. */
  async #html(url: string): Promise<string | undefined> {
    const { bytes, contentType } = await this.#get(url, HTML_MAX, 'text/html,application/xhtml+xml')
    return contentType && !/html|xml/i.test(contentType) ? undefined : new TextDecoder().decode(bytes)
  }

  /** Any page: oEmbed discovery first, then OpenGraph / <title>. */
  async #page(url: string, provider: string): Promise<EmbedValue> {
    const html = await this.#html(url)
    if (html === undefined) return { _type: 'embed', url, provider, fetchedAt: new Date().toISOString() }
    const discovery = tags(html, 'link').find((l) => /alternate/i.test(l.rel ?? '') && /json\+oembed/i.test(l.type ?? ''))
    const oembedUrl = httpUrl(discovery?.href, url)
    if (oembedUrl) {
      try { return await this.#oembed(oembedUrl, url, provider) } catch { /* fall back to OpenGraph */ }
    }
    return this.#fromPage(url, provider, html)
  }

  /** OpenGraph / <title> of a page (social pages also give text and date). */
  #fromPage(url: string, provider: string, html: string): EmbedValue {
    const lower = asciiLower(html)
    const meta = tags(html, 'meta', lower)
    const get = (...keys: string[]) => { for (const k of keys) { const m = meta.find((x) => (x.property ?? x.name)?.toLowerCase() === k); if (m?.content) return m.content } return undefined }
    const title = get('og:title', 'twitter:title') ?? decodeEntities(pageTitle(html, lower) ?? '')
    const social = isSocialProvider(provider)
    return {
      _type: 'embed', url, provider,
      title: str(title), ...thumbnail(httpUrl(get('og:image', 'og:image:url', 'twitter:image'), url), get('og:image:width'), get('og:image:height')),
      ...(social ? { text: excerpt(str(get('og:description', 'twitter:description'), 2000)), publishedAt: isoDate(get('article:published_time')) } : {}),
      fetchedAt: new Date().toISOString(),
    }
  }

  clear() { this.#cache.clear() }
}

/** 0.43 (TES-394): a Mastodon post's thumbnail: the first image's preview (with its `meta.small` size), else the link card's image. */
function mastodonThumbnail(media: Record<string, unknown>[], card: Record<string, unknown>) {
  const m = media.find((x) => x.type === 'image' || x.type === 'gifv' || x.type === 'video')
  const small = isObj(m?.meta) && isObj((m.meta as Record<string, unknown>).small) ? (m.meta as Record<string, Record<string, unknown>>).small : {}
  const fromMedia = thumbnail(httpUrl(m?.preview_url), small.width, small.height)
  return fromMedia.thumbnailUrl ? fromMedia : thumbnail(httpUrl(card.image), card.width, card.height)
}
