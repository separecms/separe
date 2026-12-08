// TES-388 (0.40): embed providers, social post snapshots and the "load the original on click" consent helper.
//
// One provider table for the server (src/media/embed.ts resolves URLs with it), the Studio and websites. An `embed`
// value stores a snapshot of the post (author, handle, text excerpt, date, thumbnail, provider, original URL), so a site
// can show a privacy-friendly card without loading any third-party script. `embedOriginal()` says how to load the
// provider's own embed (an iframe or the provider's blockquote and script); `enableEmbedConsent()` does that when the
// visitor clicks the card's button. Original embeds are built from the URL and the stored post id only, never from the
// provider's stored HTML, and only from the fixed hosts below. Dependency-free; runs in browsers, Node and edge runtimes.

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v : '')

/** Every built-in provider: its display name and kind (video, audio or social). */
export const EMBED_PROVIDERS = {
  youtube: { name: 'YouTube', kind: 'video' },
  vimeo: { name: 'Vimeo', kind: 'video' },
  spotify: { name: 'Spotify', kind: 'audio' },
  soundcloud: { name: 'SoundCloud', kind: 'audio' },
  x: { name: 'X', kind: 'social' },
  instagram: { name: 'Instagram', kind: 'social' },
  facebook: { name: 'Facebook', kind: 'social' },
  tiktok: { name: 'TikTok', kind: 'social' },
  threads: { name: 'Threads', kind: 'social' },
  bluesky: { name: 'Bluesky', kind: 'social' },
  linkedin: { name: 'LinkedIn', kind: 'social' },
  pinterest: { name: 'Pinterest', kind: 'social' },
  reddit: { name: 'Reddit', kind: 'social' },
  mastodon: { name: 'Mastodon', kind: 'social' },
}

/** The social networks (the `social` preset of `options.providers`). */
export const SOCIAL_PROVIDERS = Object.keys(EMBED_PROVIDERS).filter((k) => EMBED_PROVIDERS[k].kind === 'social')

/** Names that stand for several providers in `options.providers`: `{ providers: ['social'] }` allows every network. */
export const EMBED_PRESETS = { social: SOCIAL_PROVIDERS }

/** `options.providers` with presets expanded (`['social', 'youtube']` → every network plus YouTube), deduplicated. */
export function expandProviders(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const p of list) {
    if (typeof p !== 'string' || !p) continue
    for (const x of EMBED_PRESETS[p] ?? [p]) if (!out.includes(x)) out.push(x)
  }
  return out
}

const HOSTS = {
  youtube: ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'music.youtube.com'],
  vimeo: ['vimeo.com', 'player.vimeo.com'],
  x: ['twitter.com', 'x.com', 'mobile.twitter.com'],
  spotify: ['open.spotify.com', 'spotify.com'],
  soundcloud: ['soundcloud.com', 'on.soundcloud.com'],
  instagram: ['instagram.com', 'instagr.am'],
  facebook: ['facebook.com', 'fb.com', 'fb.watch', 'web.facebook.com'],
  tiktok: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'],
  threads: ['threads.net', 'threads.com'],
  bluesky: ['bsky.app'],
  linkedin: ['linkedin.com'],
  reddit: ['reddit.com', 'old.reddit.com', 'new.reddit.com', 'redd.it'],
  pinterest: ['pin.it'],
}
const HOST_INDEX = new Map(Object.entries(HOSTS).flatMap(([p, hs]) => hs.map((h) => [h, p])))
/** pinterest.com, pinterest.de, pinterest.co.uk, de.pinterest.com, … */
const PINTEREST = /^(?:[a-z]{2}\.)?pinterest\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/
/** A Mastodon post on any instance: /@user/123, /@user@other.server/123, /users/user/statuses/123. */
const MASTODON_PATH = /^\/(?:@([A-Za-z0-9_]+(?:@[A-Za-z0-9.-]+)?)|users\/([A-Za-z0-9_]+)\/statuses)\/(\d{1,30})\/?$/

function parse(url) {
  try { const u = new URL(str(url)); return u.protocol === 'https:' || u.protocol === 'http:' ? u : null } catch { return null }
}
const bareHost = (u) => u.hostname.toLowerCase().replace(/^(?:www\.|m\.|mobile\.)/, '')

/**
 * The provider id of a URL ("youtube", "instagram", "mastodon", …) or its bare host name for any other page;
 * undefined for anything that is not an http(s) URL. A post path on an unknown host (`/@user/123`) is Mastodon.
 */
export function embedProvider(url) {
  const u = parse(url)
  if (!u) return undefined
  const host = bareHost(u)
  const known = HOST_INDEX.get(host) ?? HOST_INDEX.get(u.hostname.toLowerCase())
  if (known) return known
  if (PINTEREST.test(host)) return 'pinterest'
  if (MASTODON_PATH.test(u.pathname)) return 'mastodon'
  return host
}

/** The display name of a provider id ("instagram" → "Instagram"); other values come back as they are. */
export function embedProviderName(provider) {
  const p = str(provider).trim()
  return EMBED_PROVIDERS[p.toLowerCase()]?.name ?? p
}

/** True for the providers of the `social` preset. */
export const isSocialProvider = (provider) => EMBED_PROVIDERS[str(provider).toLowerCase()]?.kind === 'social'

/**
 * The provider's id of the post in a URL: a tweet id, an Instagram shortcode, a TikTok video id, a Threads or Reddit
 * post code, a LinkedIn URN, a Pinterest pin id, a Mastodon status id. Undefined when the URL does not carry one
 * (Bluesky's id is its at:// URI, which only the resolver knows; it is stored as `postId`).
 */
export function embedPostId(url, provider = embedProvider(url)) {
  const u = parse(url)
  if (!u) return undefined
  const path = u.pathname
  const m = (re) => re.exec(path)?.[1]
  switch (provider) {
    case 'x': return m(/\/status(?:es)?\/(\d+)/)
    case 'instagram': return m(/^\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/)
    case 'tiktok': return m(/\/(?:video|photo)\/(\d+)/)
    case 'threads': return m(/\/(?:post|t)\/([A-Za-z0-9_-]+)/)
    case 'reddit': return m(/\/comments\/([a-z0-9]+)/i)
    case 'pinterest': return m(/\/pin\/(?:[^/]*--)?(\d+)/)
    case 'mastodon': return MASTODON_PATH.exec(path)?.[3]
    case 'linkedin': {
      const urn = /urn:li:(activity|share|ugcPost):(\d+)/.exec(decodeURIComponent(path))
      if (urn) return `urn:li:${urn[1]}:${urn[2]}`
      const slug = /-(activity|share|ugcPost)-(\d{10,})/.exec(path)
      return slug ? `urn:li:${slug[1]}:${slug[2]}` : undefined
    }
    case 'youtube': {
      if (u.hostname.endsWith('youtu.be')) return path.slice(1).split('/')[0] || undefined
      return u.searchParams.get('v') ?? m(/^\/(?:embed|shorts|live|v)\/([A-Za-z0-9_-]+)/)
    }
    case 'vimeo': return m(/\/(?:video\/)?(\d+)/)
    default: return undefined
  }
}

// ---------------------------------------------------------------- the original embed

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** The provider scripts the consent helper may load (fixed URLs; nothing else is ever injected). */
export const EMBED_SCRIPTS = {
  x: 'https://platform.twitter.com/widgets.js',
  instagram: 'https://www.instagram.com/embed.js',
  threads: 'https://www.threads.com/embed.js',
  bluesky: 'https://embed.bsky.app/static/embed.js',
  reddit: 'https://embed.reddit.com/widgets.js',
}

/**
 * How to load the provider's own embed for a value (or a URL): an iframe `{ type: "iframe", src, title, height?, width?,
 * aspectRatio? }` (`width` is a maximum) or the provider's markup and script `{ type: "script", html, script }`. Null when there is none
 * (any other page, a Bluesky post without its at:// URI); show the card and link to the original then.
 * The markup is built from the URL and the post id, never from the stored `html`.
 */
export function embedOriginal(value) {
  const v = typeof value === 'string' ? { url: value } : isObj(value) ? value : {}
  const u = parse(v.url)
  if (!u || u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const url = u.toString()
  const detected = embedProvider(url)
  const provider = EMBED_PROVIDERS[str(v.provider).toLowerCase()] ? str(v.provider).toLowerCase() : detected
  const id = str(v.postId) || embedPostId(url, provider)
  const name = embedProviderName(provider)
  const title = str(v.title) || `${name} post`
  const iframe = (src, extra = {}) => ({ type: 'iframe', provider, src, title, ...extra })
  const script = (html) => ({ type: 'script', provider, html, script: EMBED_SCRIPTS[provider] })
  const enc = encodeURIComponent
  switch (provider) {
    case 'youtube': return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? iframe(`https://www.youtube-nocookie.com/embed/${id}`, { aspectRatio: '16 / 9' }) : null
    case 'vimeo': return id ? iframe(`https://player.vimeo.com/video/${id}?dnt=1`, { aspectRatio: '16 / 9' }) : null
    case 'spotify': {
      const m = /^\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/.exec(u.pathname)
      return m ? iframe(`https://open.spotify.com/embed/${m[1]}/${m[2]}`, { height: m[1] === 'track' || m[1] === 'episode' ? 152 : 352 }) : null
    }
    case 'soundcloud': return iframe(`https://w.soundcloud.com/player/?url=${enc(url)}`, { height: 166 })
    case 'facebook': {
      const video = /\/(?:videos|watch|reel)\b/.test(u.pathname) || u.hostname.endsWith('fb.watch')
      return iframe(`https://www.facebook.com/plugins/${video ? 'video' : 'post'}.php?href=${enc(url)}&show_text=true&width=500`, video ? { aspectRatio: '16 / 9' } : { height: 600 })
    }
    case 'linkedin': return id ? iframe(`https://www.linkedin.com/embed/feed/update/${id}`, { height: 600 }) : null
    case 'pinterest': return id ? iframe(`https://assets.pinterest.com/ext/embed.html?id=${id}`, { height: 600 }) : null
    case 'mastodon': return MASTODON_PATH.test(u.pathname) && u.protocol === 'https:' ? iframe(`${u.origin}${u.pathname.replace(/\/$/, '')}/embed`, { height: 420 }) : null
    case 'x': return id ? script(`<blockquote class="twitter-tweet" data-dnt="true"><a href="https://twitter.com/i/status/${esc(id)}">${esc(url)}</a></blockquote>`) : null
    case 'instagram': return id ? script(`<blockquote class="instagram-media" data-instgrm-captioned data-instgrm-permalink="${esc(url)}" data-instgrm-version="14"><a href="${esc(url)}">${esc(url)}</a></blockquote>`) : null
    // TES-392: TikTok's own oEmbed answers with this player (its embed.js now redirects to another CDN host).
    case 'tiktok': return /^\d{5,25}$/.test(id) ? iframe(`https://www.tiktok.com/player/v1/${id}?music_info=1&description=1`, { height: 578, width: 325 }) : null
    case 'threads': return script(`<blockquote class="text-post-media" data-text-post-permalink="${esc(url)}" data-text-post-version="0"><a href="${esc(url)}">${esc(url)}</a></blockquote>`)
    case 'bluesky': return /^at:\/\/did:[a-z]+:[A-Za-z0-9._:%-]+\/app\.bsky\.feed\.post\/[A-Za-z0-9]+$/.test(id) ? script(`<blockquote class="bluesky-embed" data-bluesky-uri="${esc(id)}"><p></p><a href="${esc(url)}">${esc(url)}</a></blockquote>`) : null
    case 'reddit': return script(`<blockquote class="reddit-embed-bq" data-embed-height="500"><a href="${esc(url)}">${esc(url)}</a></blockquote>`)
    default: return null
  }
}

// ---------------------------------------------------------------- the card

/** Allow http(s) URLs only. */
function safeUrl(u) {
  const p = parse(u)
  return p ? p.toString() : ''
}

/**
 * The fields a card shows, cleaned: `{ url, provider, providerName, kind, title, text, authorName, authorHandle,
 * authorUrl, publishedAt, thumbnailUrl, thumbnailWidth, thumbnailHeight, original }`. Strings are plain text (escape
 * them when you write HTML); URLs are http(s) or ''; the thumbnail size is in pixels or null. Null when the value has no URL.
 */
export function embedCard(value) {
  if (!isObj(value)) return null
  const url = safeUrl(value.url)
  if (!url) return null
  const provider = str(value.provider) || embedProvider(url) || ''
  const key = provider.toLowerCase()
  return {
    url, provider, providerName: embedProviderName(provider) || provider, kind: EMBED_PROVIDERS[key]?.kind ?? 'link',
    title: str(value.title).trim(), text: str(value.text).trim(), authorName: str(value.authorName).trim(), authorHandle: str(value.authorHandle).trim(),
    authorUrl: safeUrl(value.authorUrl), publishedAt: str(value.publishedAt), thumbnailUrl: safeUrl(value.thumbnailUrl),
    thumbnailWidth: px(value.thumbnailWidth), thumbnailHeight: px(value.thumbnailHeight),
    original: embedOriginal(value),
  }
}

/** The GROQ projection of an embed without the provider's `html`: `social{${EMBED_FIELDS}}`. */
export const EMBED_FIELDS = 'url, provider, title, text, authorName, authorHandle, authorUrl, publishedAt, thumbnailUrl, thumbnailWidth, thumbnailHeight, postId, width, height, fetchedAt'

/** A positive pixel size, or null. */
function px(v) { return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null }

/**
 * The thumbnail to show, or '': nothing unless asked (`true`: the provider's URL; a function: your proxy's URL for it,
 * absolute http(s) or a root-relative path). The function is only called when there is a thumbnail.
 */
export function embedThumbnailSrc(card, option) {
  if (!card?.thumbnailUrl || !option) return ''
  if (option === true) return card.thumbnailUrl
  if (typeof option !== 'function') return ''
  const out = str(option(card.thumbnailUrl))
  return /^\/(?![/\\])/.test(out) ? out : safeUrl(out)
}

const DEFAULT_LABELS = {
  load: (name) => `Show the ${name} post`,
  notice: (name) => `Loading it connects to ${name}, which may set cookies and see your IP address.`,
  open: (name) => `Open on ${name}`,
}

function formatDate(iso, locale) {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  try { return new Date(t).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) } catch { return new Date(t).toISOString().slice(0, 10) }
}

/**
 * A privacy-friendly card as HTML: the snapshot (author, text, date, thumbnail when `thumbnail: true`) and a link to
 * the original. With `consent: true` (the default when the provider has an original embed) it adds a button that
 * `enableEmbedConsent()` turns into the original embed on click. Nothing third-party loads before that click, except
 * the thumbnail when you enable it (`thumbnail: (url) => yourProxy(url)` serves it from your own host instead).
 * Options: `consent`, `thumbnail`, `locale`, `labels: { load, notice, open }` (functions of the provider name).
 */
export function embedCardHTML(value, options = {}) {
  const c = embedCard(value)
  if (!c) return ''
  const labels = { ...DEFAULT_LABELS, ...(isObj(options.labels) ? options.labels : {}) }
  const name = c.providerName || 'the provider'
  const thumbSrc = embedThumbnailSrc(c, options.thumbnail)
  const size = c.thumbnailWidth && c.thumbnailHeight ? ` width="${c.thumbnailWidth}" height="${c.thumbnailHeight}"` : ''
  const date = c.publishedAt ? formatDate(c.publishedAt, options.locale) : ''
  const consent = options.consent !== false && !!c.original
  const head = c.authorName || c.authorHandle
    ? `<header class="separe-embed-author">${c.authorName ? `<strong>${esc(c.authorName)}</strong>` : ''}${c.authorHandle ? ` <span>@${esc(c.authorHandle.replace(/^@/, ''))}</span>` : ''}</header>`
    : ''
  const body = c.text || c.title ? `<p>${esc(c.text || c.title)}</p>` : ''
  const foot = `<footer><a href="${esc(c.url)}" rel="noopener noreferrer" target="_blank">${esc(labels.open(name))}</a>${date ? ` <time datetime="${esc(c.publishedAt)}">${esc(date)}</time>` : ''}</footer>`
  const btn = consent
    ? `<button type="button" class="separe-embed-load" data-separe-embed-load>${esc(labels.load(name))}</button><small class="separe-embed-notice">${esc(labels.notice(name))}</small>`
    : ''
  const data = ` data-separe-embed data-provider="${esc(c.provider)}" data-url="${esc(c.url)}"${str(value.postId) ? ` data-post-id="${esc(value.postId)}"` : ''}`
  return `<figure class="separe-embed"${data}>${thumbSrc ? `<img src="${esc(thumbSrc)}"${size} alt="" loading="lazy" referrerpolicy="no-referrer"/>` : ''}<blockquote cite="${esc(c.url)}">${head}${body}${foot}</blockquote>${btn}</figure>`
}

// ---------------------------------------------------------------- loading the original (browsers)

const CONSENT_KEY = 'separe-embed-consent:'
/** Reprocess functions of provider scripts that are already loaded (otherwise the script is inserted again). */
const RESCAN = {
  x: (el) => globalThis.twttr?.widgets?.load?.(el),
  instagram: () => globalThis.instgrm?.Embeds?.process?.(),
  bluesky: () => globalThis.bluesky?.scan?.(),
}
const loaded = new Set()

function store() { try { return globalThis.localStorage ?? null } catch { return null } }
/** Was consent for this provider remembered (`remember: true`)? */
export function hasEmbedConsent(provider) { try { return store()?.getItem(CONSENT_KEY + provider) === '1' } catch { return false } }
/** Remember consent for a provider (the consent helpers call this with `remember: true`). */
export function rememberEmbedConsent(provider) { try { store()?.setItem(CONSENT_KEY + provider, '1') } catch { /* private mode */ } }
/** Forget remembered consent: for one provider, or for all of them. Link it from your privacy settings. */
export function forgetEmbedConsent(provider) {
  const s = store()
  if (!s) return
  try {
    if (provider) { s.removeItem(CONSENT_KEY + provider); return }
    for (let i = s.length - 1; i >= 0; i--) { const k = s.key(i); if (k?.startsWith(CONSENT_KEY)) s.removeItem(k) }
  } catch { /* private mode */ }
}

/**
 * Puts the original embed into `container` (replacing its content): an iframe, or the provider's markup plus its
 * script (loaded once per page; later embeds are rescanned). Returns false when the value has no original embed.
 */
export function mountEmbedOriginal(container, value) {
  const o = embedOriginal(value)
  const doc = container?.ownerDocument
  if (!o || !doc) return false
  container.textContent = ''
  if (o.type === 'iframe') {
    const f = doc.createElement('iframe')
    f.src = o.src
    f.title = o.title
    f.loading = 'lazy'
    f.referrerPolicy = 'strict-origin-when-cross-origin'
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen; clipboard-write'
    f.setAttribute('allowfullscreen', '')
    f.style.cssText = `width:100%;border:0;${o.width ? `max-width:${o.width}px;` : ''}${o.aspectRatio ? `aspect-ratio:${o.aspectRatio};` : `height:${o.height ?? 480}px;`}`
    container.appendChild(f)
    return true
  }
  const wrap = doc.createElement('div')
  wrap.innerHTML = o.html // built by embedOriginal from escaped URL parts only
  container.appendChild(wrap)
  const rescan = RESCAN[o.provider]
  if (loaded.has(o.script) && rescan) { rescan(wrap); return true }
  const s = doc.createElement('script')
  s.src = o.script
  s.async = true
  s.charset = 'utf-8'
  container.appendChild(s)
  loaded.add(o.script)
  return true
}

/**
 * Turns every card from `embedCardHTML()` under `root` into a two-click embed: the button loads the original. With
 * `remember: true` the choice is kept per provider (localStorage) and remembered providers load at once.
 * Returns a function that removes the listener.
 */
export function enableEmbedConsent(options = {}) {
  const root = options.root ?? globalThis.document
  if (!root?.addEventListener) return () => {}
  const valueOf = (fig) => ({ url: fig.getAttribute('data-url'), provider: fig.getAttribute('data-provider'), postId: fig.getAttribute('data-post-id') ?? undefined })
  const load = (fig) => {
    const v = valueOf(fig)
    if (mountEmbedOriginal(fig, v)) {
      fig.setAttribute('data-loaded', '')
      if (options.remember && v.provider) rememberEmbedConsent(v.provider)
    }
  }
  if (options.remember) for (const fig of root.querySelectorAll?.('[data-separe-embed]') ?? []) if (hasEmbedConsent(fig.getAttribute('data-provider'))) load(fig)
  const onClick = (e) => {
    const btn = e.target?.closest?.('[data-separe-embed-load]')
    const fig = btn?.closest?.('[data-separe-embed]')
    if (fig && root.contains?.(fig) !== false) { e.preventDefault(); load(fig) }
  }
  root.addEventListener('click', onClick)
  return () => root.removeEventListener('click', onClick)
}
