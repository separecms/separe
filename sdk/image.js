// Image URL builder for Separe's image CDN (§11.5). API and crop/hotspot math follow @sanity/image-url,
// so URLs are deterministic and the server stays stateless.

const ASSET_ID = /^image-([A-Za-z0-9]+)-(\d+)x(\d+)-([a-z0-9]+)$/
const FILE_NAME = /([A-Za-z0-9]+)-(\d+)x(\d+)\.([a-z0-9]+)(?:[?#].*)?$/
// TES-319: every fit and format of @sanity/image-url (avif is a Separe addition).
const FITS = ['clip', 'crop', 'fill', 'fillmax', 'max', 'min', 'scale']
const FORMATS = ['jpg', 'pjpg', 'png', 'webp', 'avif']
const ORIENTATIONS = [0, 90, 180, 270]
// TES-020: @sanity/image-url's crop modes (the server's `crop=` values).
const CROPS = ['top', 'bottom', 'left', 'right', 'center', 'focalpoint', 'entropy']
const DEFAULT_CROP = { top: 0, bottom: 0, left: 0, right: 0 }
const DEFAULT_HOTSPOT = { x: 0.5, y: 0.5, width: 1, height: 1 }

const asset = (sha1, w, h, ext) => ({ sha1, width: +w, height: +h, ext })

/**
 * TES-707: the width ladder. Responsive helpers (`separeImageLoader`, `srcset()`) ask for these widths only, never
 * wider than the image, so every page asks for the same few sizes and the server can make them before the first
 * visitor (docs/guides/images-and-media/delivery.md#the-width-ladder). They are next/image's default `imageSizes` and
 * `deviceSizes`, so a default Next.js config already matches. The server imports this list (src/media/warm.ts).
 */
export const IMAGE_WIDTHS = Object.freeze([16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840])
/** The smallest ladder width the srcset of `srcset()` starts at: smaller ones are icons, cheap to make on request. */
const SRCSET_MIN = 256

/**
 * TES-707: the ladder width for a wanted width: the smallest ladder width at least as wide (a width above the ladder
 * stays as it is), never wider than `max` (the image's own width, when known).
 */
export function ladderWidth(width, max) {
  const n = Math.max(1, Math.round(Number(width) || 1))
  const w = IMAGE_WIDTHS.find((x) => x >= n) ?? n
  return max > 0 ? Math.min(w, Math.round(max)) : w
}

/** The width of the pixels a URL starts from: `rect`'s width, else the width in the file name; 0 when unknown. */
function sourceWidthOfUrl(url) {
  const r = url.searchParams.get('rect')?.split(',').map(Number)
  if (r && r.length === 4 && r[2] > 0) return r[2]
  const a = parseAssetRef(url.pathname)
  return a ? a.width : 0
}

/** Parse `image-<sha1>-<w>x<h>-<ext>` (or a CDN filename/URL) into its parts; null when not an image id. */
function parseAssetRef(ref) {
  if (typeof ref !== 'string') return null
  const m = ASSET_ID.exec(ref)
  if (m) return asset(m[1], m[2], m[3], m[4])
  const f = FILE_NAME.exec(ref)
  return f ? asset(f[1], f[2], f[3], f[4]) : null
}

/**
 * TES-022: `exp=…&sig=…` of a signed asset URL (assets of private datasets), kept when the builder adds parameters:
 * the signature covers the asset, not the transform. '' when the URL is not signed.
 */
function signatureOf(url) {
  if (typeof url !== 'string') return ''
  const q = url.split('#')[0].split('?')[1]
  if (!q) return ''
  const p = q.split('&')
  const exp = p.find((x) => x.startsWith('exp=')), sig = p.find((x) => x.startsWith('sig='))
  return exp && sig ? `${exp}&${sig}` : ''
}
const bare = (url) => (typeof url === 'string' ? url.split(/[?#]/)[0] : undefined)

/** Normalize any supported source into { asset, crop, hotspot, url?, signature }. */
function parseSource(source) {
  const parsed = parseSourceParts(source)
  if (!parsed) return parsed
  return { ...parsed, url: bare(parsed.url), signature: signatureOf(parsed.url) }
}
function parseSourceParts(source) {
  if (!source) return null
  if (typeof source === 'string') {
    const a = parseAssetRef(source)
    // A full CDN URL doubles as the base URL.
    return a && { asset: a, crop: DEFAULT_CROP, hotspot: DEFAULT_HOTSPOT, url: source.startsWith('image-') ? undefined : source }
  }
  if (typeof source !== 'object') return null
  if (source.asset) {
    const ref = source.asset._ref || source.asset._id || source.asset.url
    const a = parseAssetRef(ref)
    // TES-230: a field that sets neither hotspot nor crop uses the asset's defaults (present when the asset is
    // dereferenced, e.g. `image{..., asset->}`).
    const own = isObj(source.crop) || isObj(source.hotspot)
    const from = own ? source : source.asset
    return a && {
      asset: a,
      crop: { ...DEFAULT_CROP, ...(isObj(from.crop) ? from.crop : undefined) },
      hotspot: { ...DEFAULT_HOTSPOT, ...(isObj(from.hotspot) ? from.hotspot : undefined) },
      url: typeof source.asset.url === 'string' ? source.asset.url : undefined,
    }
  }
  const a = parseAssetRef(source._ref || source._id || source.url)
  // An asset document carries its own default crop/hotspot (TES-230).
  return a && {
    asset: a,
    crop: { ...DEFAULT_CROP, ...(isObj(source.crop) ? source.crop : undefined) },
    hotspot: { ...DEFAULT_HOTSPOT, ...(isObj(source.hotspot) ? source.hotspot : undefined) },
    url: typeof source.url === 'string' ? source.url : undefined,
  }
}
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** Crop and hotspot in source-pixel coordinates, exactly as @sanity/image-url computes them. */
function pixelRects({ asset: a, crop: c, hotspot: hs }) {
  const left = Math.round(c.left * a.width)
  const top = Math.round(c.top * a.height)
  const crop = {
    left, top,
    width: Math.round(a.width - c.right * a.width - left),
    height: Math.round(a.height - c.bottom * a.height - top),
  }
  const rx = (hs.width * a.width) / 2, ry = (hs.height * a.height) / 2
  const cx = hs.x * a.width, cy = hs.y * a.height
  return { crop, hotspot: { left: cx - rx, top: cy - ry, right: cx + rx, bottom: cy + ry } }
}

/**
 * The source rectangle to request. Without both width and height it is the crop area. With both, the
 * window takes the target aspect ratio, is centered on the hotspot and is clamped to the crop area
 * (@sanity/image-url's `fit()`; like Sanity this applies whenever both dimensions are set).
 */
export function computeRect(parsed, width, height) {
  const { crop, hotspot } = pixelRects(parsed)
  if (!(width && height)) return crop
  const desired = width / height
  if (crop.width / crop.height > desired) {
    // Crop is wider than wanted: trim the sides.
    const h = Math.round(crop.height)
    const w = Math.round(h * desired)
    const top = Math.max(0, Math.round(crop.top))
    const centerX = Math.round((hotspot.right - hotspot.left) / 2 + hotspot.left)
    let left = Math.max(0, Math.round(centerX - w / 2))
    if (left < crop.left) left = crop.left
    else if (left + w > crop.left + crop.width) left = crop.left + crop.width - w
    return { left, top, width: w, height: h }
  }
  // Crop is taller than wanted: trim top and bottom.
  const w = crop.width
  const h = Math.round(w / desired)
  const left = Math.max(0, Math.round(crop.left))
  const centerY = Math.round((hotspot.bottom - hotspot.top) / 2 + hotspot.top)
  let top = Math.max(0, Math.round(centerY - h / 2))
  if (top < crop.top) top = crop.top
  else if (top + h > crop.top + crop.height) top = crop.top + crop.height - h
  return { left, top, width: w, height: h }
}

const round4 = (n) => Math.round(n * 10000) / 10000

/**
 * TES-020: the crop area as `rect` and the hotspot centre as a focal point inside it (fractions of the crop area,
 * clamped to 0–1); `focal` is null when it is the centre, so an image without hotspot gets Sanity's plain URL.
 */
export function hotspotFocal(parsed) {
  const { crop, hotspot } = pixelRects(parsed)
  const x = round4(Math.min(1, Math.max(0, ((hotspot.left + hotspot.right) / 2 - crop.left) / crop.width)))
  const y = round4(Math.min(1, Math.max(0, ((hotspot.top + hotspot.bottom) / 2 - crop.top) / crop.height)))
  return { rect: crop, focal: x === 0.5 && y === 0.5 ? null : { x, y } }
}

function resolveConfig(clientOrConfig) {
  if (!clientOrConfig) return {}
  return typeof clientOrConfig.config === 'function' ? clientOrConfig.config() : clientOrConfig
}

/** `/images/<projectId>/<dataset>/` of a Separe asset URL, or null. */
function locationOf(url) {
  const m = typeof url === 'string' ? /\/images\/([^/?#]+)\/([^/?#]+)\/[^/?#]+(?:[?#].*)?$/.exec(url) : null
  return m ? { projectId: m[1], dataset: m[2] } : null
}

/**
 * The image URL on `base`. Like @sanity/image-url, `base` is a host (`https://cdn.example.com`) and the builder adds
 * `/images/<projectId>/<dataset>/<file>` (project and dataset from the config, else from the asset's url).
 */
function joinBase(base, file, c, assetUrl) {
  const b = String(base).replace(/\/+$/, '')
  const loc = c.projectId && c.dataset ? { projectId: c.projectId, dataset: c.dataset } : locationOf(assetUrl)
  if (!loc) throw new Error('Image URL builder with a baseUrl needs { projectId, dataset } (or a dereferenced asset with its url)')
  return `${b}/images/${loc.projectId}/${loc.dataset}/${file}`
}

class ImageUrlBuilder {
  constructor(config, source, options = {}) {
    this._config = config
    this._source = source
    this._options = options
  }
  _with(next) { return new ImageUrlBuilder(this._config, this._source, { ...this._options, ...next }) }

  width(width) { return this._with({ width }) }
  height(height) { return this._with({ height }) }
  size(width, height) { return this._with({ width, height }) }
  fit(fit) {
    if (!FITS.includes(fit)) throw new Error(`Invalid fit mode "${fit}"`)
    return this._with({ fit })
  }
  format(format) {
    if (!FORMATS.includes(format)) throw new Error(`Invalid format "${format}"`)
    return this._with({ format })
  }
  quality(quality) { return this._with({ quality }) }
  dpr(dpr) { return this._with({ dpr }) }
  blur(blur) { return this._with({ blur }) }
  // TES-319: the rest of @sanity/image-url's builder.
  minWidth(minWidth) { return this._with({ minWidth }) }
  maxWidth(maxWidth) { return this._with({ maxWidth }) }
  minHeight(minHeight) { return this._with({ minHeight }) }
  maxHeight(maxHeight) { return this._with({ maxHeight }) }
  /** Background colour (hex RGB, ARGB, RRGGBB or AARRGGBB) for fill, fillmax and pad, and for transparent pixels. */
  bg(bg) { return this._with({ bg: String(bg).replace(/^#/, '') }) }
  flipHorizontal() { return this._with({ flipHorizontal: true }) }
  flipVertical() { return this._with({ flipVertical: true }) }
  sharpen(sharpen) { return this._with({ sharpen }) }
  /** Saturation, -100 (greyscale, Sanity's one supported value) to 100. */
  saturation(saturation) { return this._with({ saturation }) }
  invert(invert) { return this._with({ invert }) }
  pad(pad) { return this._with({ pad }) }
  /** Rotate by 0, 90, 180 or 270 degrees (clockwise). */
  orientation(orientation) {
    if (!ORIENTATIONS.includes(orientation)) throw new Error(`Invalid orientation "${orientation}"`)
    return this._with({ orientation })
  }
  auto(mode) {
    if (mode !== 'format') throw new Error(`Invalid auto mode "${mode}"`)
    return this._with({ auto: mode })
  }
  /**
   * How `fit('crop')` cuts the overflow (@sanity/image-url's `crop()`): `center`, `focalpoint`, `entropy`, or an edge
   * (`top`, `bottom`, `left`, `right`; `'top,left'` for a corner). Like @sanity/image-url, a crop mode replaces the
   * hotspot rectangle. `focalpoint` without `focalPoint()` is a Separe addition: the image's hotspot centre (its own or
   * the dereferenced asset's default) becomes `fp-x`/`fp-y`, inside its crop.
   */
  crop(mode) {
    const parts = String(mode).split(',')
    if (!parts.every((m) => CROPS.includes(m))) throw new Error(`Invalid crop mode "${mode}"`)
    return this._with({ crop: mode })
  }
  /** Focal point for `crop=focalpoint`, as fractions 0–1 of the image (@sanity/image-url's `focalPoint()`); replaces the hotspot rectangle. */
  focalPoint(x, y) {
    if (!(typeof x === 'number' && typeof y === 'number' && x >= 0 && x <= 1 && y >= 0 && y <= 1)) throw new Error('focalPoint(x, y) takes numbers from 0 to 1')
    return this._with({ focalPoint: { x, y } })
  }
  /**
   * TES-543: a named preset of the project (settings.media.presets), sent as `preset=<name>`. The preset is the whole
   * transform: the image's crop and hotspot are not added (a "presets only" project refuses `rect` from public
   * requests). Other methods still add their parameter, which overrides the preset where the server allows it.
   */
  preset(name) {
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(name)) throw new Error(`Invalid preset name "${name}"`)
    return this._with({ preset: name })
  }
  /** Explicit source rectangle in pixels; disables crop/hotspot handling. */
  rect(left, top, width, height) { return this._with({ rect: { left, top, width, height } }) }
  /** Ignore the source's crop and hotspot. */
  ignoreImageParams() { return this._with({ ignoreImageParams: true }) }

  /**
   * TES-707: a `srcset` value of ladder widths (IMAGE_WIDTHS from 256 px, or `widths`), none wider than the image:
   * `"<url> 256w, <url> 384w, …"`. A height set with `height()` or `size()` is scaled with each width.
   */
  srcset(options = {}) {
    const parsed = parseSource(this._source)
    if (!parsed) throw new Error(`Unable to resolve image URL from source (${JSON.stringify(this._source)})`)
    const o = this._options
    const own = !o.preset && !o.ignoreImageParams
    const area = o.rect ? o.rect.width : own ? pixelRects(parsed).crop.width : parsed.asset.width
    const ratio = o.width && o.height ? o.height / o.width : 0
    const wanted = Array.isArray(options.widths) && options.widths.length ? options.widths : IMAGE_WIDTHS.filter((w) => w >= SRCSET_MIN)
    const widths = [...new Set(wanted.map((w) => capWidth(w, area)))].sort((a, b) => a - b)
    return widths.map((w) => `${this._with({ width: w, ...(ratio ? { height: Math.max(1, Math.round(w * ratio)) } : {}) }).url()} ${w}w`).join(', ')
  }

  url() {
    const parsed = parseSource(this._source)
    if (!parsed) throw new Error(`Unable to resolve image URL from source (${JSON.stringify(this._source)})`)
    const { asset: a } = parsed
    const o = this._options
    const file = `${a.sha1}-${a.width}x${a.height}.${a.ext}`
    const c = this._config
    // H (0.15): where the image is served from, first match wins:
    //   1. `baseUrl` (like @sanity/image-url's): the media host, e.g. https://cdn.example.com
    //   2. the client's `mediaUrl` (createClient({ mediaUrl })), the same as the server's SEPARE_MEDIA_URL
    //   3. the asset document's absolute `url` (dereferenced `asset->`), which the server builds on its media host
    //   4. `apiHost` (the CMS origin serves the same paths; with `useProjectHostname`, the project host does, TES-417)
    let base
    const absolute = parsed.url && /^https?:\/\//i.test(parsed.url) ? parsed.url : undefined
    if (c.baseUrl) base = joinBase(c.baseUrl, file, c, parsed.url)
    else if (c.mediaUrl) base = joinBase(c.mediaUrl, file, c, parsed.url)
    else if (absolute) base = absolute
    else if (c.apiHost && c.projectId && c.dataset) base = `${apiOrigin(c)}/images/${c.projectId}/${c.dataset}/${file}`
    else throw new Error('Image URL builder needs { baseUrl, projectId, dataset }, { apiHost, projectId, dataset } or a dereferenced asset with its url')

    // Like @sanity/image-url, an explicit rect, focal point or crop mode replaces the crop/hotspot rectangle.
    // TES-543: a preset carries no crop/hotspot rectangle of the image (only an explicit rect()).
    const own = !o.preset && !o.ignoreImageParams
    let rect = o.rect || (!own || o.focalPoint || o.crop ? null : computeRect(parsed, o.width, o.height))
    let focal = o.focalPoint
    // TES-020 (Separe addition): crop('focalpoint') without focalPoint() keeps the image's crop and centres on its hotspot.
    if (o.crop === 'focalpoint' && !focal && !o.rect && own) ({ rect, focal } = hotspotFocal(parsed))
    const params = []
    if (o.preset) params.push(`preset=${o.preset}`)
    if (rect && (rect.left !== 0 || rect.top !== 0 || rect.width !== a.width || rect.height !== a.height)) {
      params.push(`rect=${rect.left},${rect.top},${rect.width},${rect.height}`)
    }
    if (focal) params.push(`fp-x=${focal.x}`, `fp-y=${focal.y}`)
    const add = (k, v) => { if (v !== undefined && v !== null && v !== '') params.push(`${k}=${encodeURIComponent(v)}`) }
    add('w', o.width && Math.round(o.width))
    add('h', o.height && Math.round(o.height))
    add('fm', o.format)
    add('blur', o.blur)
    add('q', o.quality)
    add('fit', o.fit)
    add('crop', o.crop)
    add('auto', o.auto)
    if (o.dpr && o.dpr !== 1) add('dpr', o.dpr)
    // TES-319 (@sanity/image-url's parameter names).
    add('min-w', o.minWidth && Math.round(o.minWidth))
    add('max-w', o.maxWidth && Math.round(o.maxWidth))
    add('min-h', o.minHeight && Math.round(o.minHeight))
    add('max-h', o.maxHeight && Math.round(o.maxHeight))
    add('bg', o.bg)
    const flip = (o.flipHorizontal ? 'h' : '') + (o.flipVertical ? 'v' : '')
    add('flip', flip)
    add('sharp', o.sharpen)
    add('sat', o.saturation)
    if (o.invert) add('invert', 'true')
    add('pad', o.pad)
    if (o.orientation) add('or', o.orientation)
    // TES-022: a signed URL (asset of a private dataset) keeps its signature last.
    if (parsed.signature) params.push(parsed.signature)
    return params.length ? `${base}?${params.join('&')}` : base
  }
  toString() { return this.url() }
}

/** A whole width, never wider than `max` (the image) when it is known. */
function capWidth(w, max) {
  const n = Math.max(1, Math.round(Number(w) || 1))
  return max > 0 ? Math.min(n, Math.round(max)) : n
}

/** TES-417: the origin that serves `/images/…` for a client config: `apiHost`, or with `useProjectHostname` the project host. */
function apiOrigin(c) {
  const h = String(c.apiHost).replace(/\/+$/, '')
  if (!c.useProjectHostname) return h
  const u = new URL(h)
  return `${u.protocol}//${c.projectId}.${u.host}`
}

/** `createImageUrlBuilder(client).image(source).width(800).url()`. Accepts a client or `{ apiHost?, projectId, dataset, baseUrl? }` (`baseUrl`: the media host, like @sanity/image-url). */
export function createImageUrlBuilder(clientOrConfig) {
  const config = resolveConfig(clientOrConfig)
  return { image: (source) => new ImageUrlBuilder(config, source) }
}

/**
 * next/image loader for Separe CDN URLs: sets `w` (scaling `h` to keep the aspect ratio) and `q`, and like
 * next-sanity's loader `auto=format` (AVIF or WebP for the browser) and `fit=max` (never larger than the image),
 * unless the URL already chose a format (`fm`, `auto`) or a fit. A preset URL (`?preset=card`) only gets `w`.
 * TES-707: `w` is a width of the ladder (IMAGE_WIDTHS, next/image's default widths), never wider than the image, so
 * every page asks for the sizes the server made ahead. Relative paths (the site's own static files) are returned unchanged.
 */
export function separeImageLoader({ src, width, quality }) {
  if (src.startsWith('/') && !src.startsWith('//')) return src
  const url = new URL(src.startsWith('//') ? `https:${src}` : src)
  const p = url.searchParams
  // TES-543: a preset URL only gets `w` (the server scales the preset's height and rounds the width up to an allowed
  // one); the preset chooses format, fit and quality, and a "presets only" project refuses anything else.
  if (p.has('preset')) {
    p.set('w', String(ladderWidth(width)))
    return url.toString().replace(/%2C/gi, ',')
  }
  const target = ladderWidth(width, sourceWidthOfUrl(url))
  const w = Number(p.get('w')), h = Number(p.get('h'))
  if (w > 0 && h > 0) p.set('h', String(Math.max(1, Math.round((h / w) * target))))
  p.set('w', String(target))
  if (quality) p.set('q', String(quality))
  if (!p.has('fm') && !p.has('auto')) p.set('auto', 'format')
  if (!p.has('fit')) p.set('fit', 'max')
  // URLSearchParams encodes commas; keep `rect=x,y,w,h` readable.
  return url.toString().replace(/%2C/gi, ',')
}

const pct = (n) => `${Math.round(n * 10000) / 100}%`

/** CSS `object-position` from an image field's hotspot, or its dereferenced asset's default ("50% 50%" when none). */
export function hotspotToObjectPosition(image) {
  // TES-230: without its own hotspot/crop, a field uses the (dereferenced) asset's default hotspot.
  const own = image && (isObj(image.hotspot) || isObj(image.crop))
  const hs = image && (own ? image.hotspot : isObj(image.asset) ? image.asset.hotspot : image.hotspot)
  if (!hs || typeof hs.x !== 'number' || typeof hs.y !== 'number') return '50% 50%'
  return `${pct(hs.x)} ${pct(hs.y)}`
}

/** Original dimensions parsed from the asset id; null if the source is not a Separe image. */
export function getImageDimensions(source) {
  const parsed = parseSource(source)
  if (!parsed) return null
  const { width, height } = parsed.asset
  return { width, height, aspectRatio: width / height }
}

const labelText = (l, lang) => {
  if (typeof l === 'string') return l
  if (!isObj(l)) return ''
  if (lang && typeof l[lang] === 'string' && l[lang]) return l[lang]
  const first = Object.values(l).find((v) => typeof v === 'string' && v)
  return typeof first === 'string' ? first : ''
}

/**
 * TES-573: the points of an image field (`options.points`) placed on the picture a page shows. A point's `x` and `y`
 * are fractions of the original image; this maps them into the area the image builder requests: the crop area, or with
 * `width` and `height` the window centred on the hotspot (the same rectangle as `image(source).width(w).height(h)`).
 * Each point gets `left` and `top` (fractions of the shown picture), `style` (`{ left: "42%", top: "31%" }` for an
 * absolutely placed marker), `visible` (false when crop or hotspot cut it away), `label` in `lang` and `href`: the
 * point's own, else what the query put on it (`"href": coalesce(href, separe::url(ref, $lang))`, or a dereferenced
 * `ref->{url}`), else `resolveHref(point)`.
 */
export function imagePoints(image, opts = {}) {
  const points = isObj(image) && Array.isArray(image.points) ? image.points.filter(isObj) : []
  const parsed = points.length ? parseSource(image) : null
  if (!parsed) return []
  const a = parsed.asset
  const rect = computeRect(parsed, opts.width, opts.height)
  const out = []
  for (const p of points) {
    if (typeof p.x !== 'number' || typeof p.y !== 'number') continue
    const left = round4((p.x * a.width - rect.left) / rect.width)
    const top = round4((p.y * a.height - rect.top) / rect.height)
    const ref = isObj(p.ref) ? p.ref : null
    const own = typeof p.href === 'string' && p.href ? p.href : ref && typeof ref.href === 'string' ? ref.href : ref && typeof ref.url === 'string' ? ref.url : null
    const href = own ?? (typeof opts.resolveHref === 'function' ? opts.resolveHref(p) ?? null : null)
    out.push({ ...p, left, top, style: { left: pct(left), top: pct(top) }, visible: left >= 0 && left <= 1 && top >= 0 && top <= 1, label: labelText(p.label, opts.lang), href })
  }
  return out
}
