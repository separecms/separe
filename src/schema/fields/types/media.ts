// image, file and embed (oEmbed). A gallery is the `gallery` type (article.ts) or, Sanity style, an array of images with
// options.layout "grid".
import { defineFieldType, keyNames, setting, type AnyField, type FieldIssue, type ValueCtx } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkSettings } from '../check.ts'
import type { FieldDef } from '../../types.ts'
import { formatBytes } from '../shared/values.ts'
import { embedProvider as detectProvider, expandProviders, SOCIAL_PROVIDERS } from '../../../../sdk/embed.js' // TES-388: one provider table for server, Studio and sites

const IMAGE_KEYS = ['asset', 'hotspot', 'crop', '_type', '_key']

function validateAsset(kind: 'image' | 'file', value: unknown, f: AnyField, ctx: ValueCtx): FieldIssue[] {
  if (!isObj(value)) return [ctx.mismatch(`{"_type":"${kind}","asset":{"_ref":"..."}}`, value)]
  if (isObj(value.asset)) ctx.asset(kind, value.asset._ref, f.options?.accept as string | undefined, 'asset', setting<number>(f, 'maxSize'))
  const fields = f.fields ?? []
  const extra = new Set([...IMAGE_KEYS, 'alt'].filter((k) => !fields.some((x) => x.name === k)))
  ctx.fields(fields, value, extra)
  // An image's own focal point and crop: the same rules as a gallery's images and the media library's defaults.
  return kind === 'image' ? focalPointIssues(value, '') : []
}

function normalizeAsset(kind: 'image' | 'file') {
  return (v: unknown, f: AnyField, ctx: { fields(defs: FieldDef[], obj: Record<string, unknown>): void }) => {
    if (typeof v === 'string') return { _type: kind, asset: { _type: 'reference', _ref: v } }
    if (isObj(v)) {
      v._type ??= kind
      if (typeof v.asset === 'string') v.asset = { _type: 'reference', _ref: v.asset }
      else if (isObj(v.asset)) {
        v.asset._type = 'reference'
        if (typeof v.asset._id === 'string' && !v.asset._ref) v.asset = { _type: 'reference', _ref: v.asset._id }
      }
      if (f.fields) ctx.fields(f.fields, v)
    }
    return v
  }
}

const assetCheck = (f: AnyField, path: string, checkFields: (fields: unknown, path: string) => void) => {
  if (Array.isArray(f.fields)) checkFields(f.fields, `${path}.fields`)
  return checkSettings(f, path, { accept: 'string', hotspot: 'boolean', maxSize: 'number' })
}

const isEmptyAsset = (v: unknown) => isObj(v) && !isObj(v.asset)

const FOCAL_HINT = 'hotspot is { "x", "y", "width", "height" } and crop is { "top", "bottom", "left", "right" }, fractions of the image from 0 to 1; leave both out to use the media library\'s default'

/**
 * TES-685: the focal point (`hotspot`) and `crop` an image value may carry, checked with the rules of the media
 * library's defaults (src/media/fields.ts): x and y from 0 to 1, width and height above 0 up to 1, each crop side from
 * 0 to 1 with something left over. `at` is the image's path inside the field (`images[2]`; empty for the field's own value). Used by the image field
 * and the gallery.
 */
export function focalPointIssues(image: Record<string, unknown>, at: string): FieldIssue[] {
  const out: FieldIssue[] = []
  const bad = (sub: string, received: unknown, message: string) => out.push({ code: 'invalid_hotspot_crop', level: 'error', at: at ? `${at}.${sub}` : sub, received, message, hint: FOCAL_HINT })
  const frac = (o: Record<string, unknown>, k: string, min: number, optional: boolean, name: string) => {
    const v = o[k]
    if (v === undefined && optional) return
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > 1) bad(`${name}.${k}`, v, `${name}.${k} must be a number ${min > 0 ? 'above 0 up to 1' : 'from 0 to 1'}`)
  }
  const { hotspot, crop } = image
  if (hotspot !== undefined && hotspot !== null) {
    if (!isObj(hotspot)) bad('hotspot', hotspot, 'hotspot must be an object { x, y, width, height }')
    else { frac(hotspot, 'x', 0, false, 'hotspot'); frac(hotspot, 'y', 0, false, 'hotspot'); frac(hotspot, 'width', 0.0001, true, 'hotspot'); frac(hotspot, 'height', 0.0001, true, 'hotspot') }
  }
  if (crop !== undefined && crop !== null) {
    if (!isObj(crop)) bad('crop', crop, 'crop must be an object { top, bottom, left, right }')
    else {
      const before = out.length
      for (const k of ['top', 'bottom', 'left', 'right']) frac(crop, k, 0, true, 'crop')
      const n = (k: string) => (typeof crop[k] === 'number' ? crop[k] as number : 0)
      if (out.length === before && (n('top') + n('bottom') >= 1 || n('left') + n('right') >= 1)) bad('crop', crop, 'crop cuts away the whole image: top + bottom and left + right must each be less than 1')
    }
  }
  return out
}

export const imageType = defineFieldType({
  name: 'image', title: 'Image', category: 'content',
  description: 'An image asset reference with optional hotspot, crop, alt and extra fields.',
  checkDef: (f, ctx) => assetCheck(f, ctx.path, ctx.checkFields),
  isEmpty: isEmptyAsset,
  validate: (v, f, ctx) => validateAsset('image', v, f, ctx),
  normalize: normalizeAsset('image'),
  tsType: (f, ctx) => (f.fields?.length ? `SepareImage & ${ctx.objectLiteral(f.fields)}` : 'SepareImage'),
  agentHint: () => '{"_type":"image","asset":{"_type":"reference","_ref":"image-…"},"alt"?:"…"}; call upload_asset first and use its "imageValue"; an asset id string is accepted',
  describe: (f, ctx) => describeAsset('image', f, ctx),
  translatable: () => false,
  optionsSchema: { type: 'object', properties: { hotspot: { type: 'boolean', title: 'Hotspot and crop' }, accept: { type: 'string', default: 'image/*', title: 'Accepted MIME types' }, maxSize: { type: 'integer', minimum: 1, title: 'Maximum file size (bytes)' } } },
})

export const fileType = defineFieldType({
  name: 'file', title: 'File', category: 'content',
  description: 'A file asset reference with optional extra fields.',
  checkDef: (f, ctx) => assetCheck(f, ctx.path, ctx.checkFields),
  isEmpty: isEmptyAsset,
  validate: (v, f, ctx) => validateAsset('file', v, f, ctx),
  normalize: normalizeAsset('file'),
  tsType: (f, ctx) => (f.fields?.length ? `SepareFile & ${ctx.objectLiteral(f.fields)}` : 'SepareFile'),
  agentHint: () => '{"_type":"file","asset":{"_type":"reference","_ref":"file-…"}}; upload first (upload_asset); an asset id string is accepted',
  describe: (f, ctx) => describeAsset('file', f, ctx),
  translatable: () => false,
  optionsSchema: { type: 'object', properties: { accept: { type: 'string', title: 'Accepted MIME types (e.g. application/pdf)' }, maxSize: { type: 'integer', minimum: 1, title: 'Maximum file size (bytes)' } } },
})

function describeAsset(kind: string, f: AnyField, _ctx: unknown): string {
  const req = (x: FieldDef) => { const v = x.validation; return (v == null ? [] : Array.isArray(v) ? v : [v]).some((r) => !('expr' in r) && !('plugin' in r) && (r as { required?: unknown }).required === true) }
  const extra = (f.fields ?? []).map((x) => x.name + (req(x) ? '*' : ''))
  const max = setting<number>(f, 'maxSize') // TES-233: agents see the limit in the digest
  const base = extra.length ? `${kind}{${extra.join(',')}}` : kind
  return typeof max === 'number' ? `${base} ≤${formatBytes(max)}` : base
}

// TES-388: the social snapshot (text, publishedAt, authorHandle, authorUrl, postId) next to the oEmbed preview.
const EMBED_KEYS = new Set(['_type', '_key', 'url', 'provider', 'title', 'thumbnailUrl', 'thumbnailWidth', 'thumbnailHeight', 'html', 'width', 'height', 'fetchedAt', 'authorName', 'authorHandle', 'authorUrl', 'text', 'publishedAt', 'postId'])
const EMBED_STRINGS = ['provider', 'title', 'thumbnailUrl', 'html', 'fetchedAt', 'authorName', 'authorHandle', 'authorUrl', 'text', 'publishedAt', 'postId']

/**
 * Provider id of an embed URL ("youtube", "vimeo", "x", "spotify", "soundcloud", and since 0.40 "instagram", "facebook",
 * "tiktok", "threads", "bluesky", "linkedin", "pinterest", "reddit", "mastodon") or the bare host name.
 * The table lives in sdk/embed.js (separe/embed); this name stays for existing callers.
 */
export function embedProvider(url: string): string | undefined {
  return detectProvider(url)
}

/** `options.providers` with presets expanded: `["social"]` allows every social network. */
export const allowedEmbedProviders = (list: string[] | undefined): string[] => expandProviders(list)

export const embedType = defineFieldType({
  name: 'embed', title: 'Embed (oEmbed)', category: 'content',
  description: 'A media or social post URL (YouTube, Vimeo, Spotify, SoundCloud; X, Instagram, Facebook, TikTok, Threads, Bluesky, LinkedIn, Pinterest, Reddit, Mastodon; any page with OpenGraph) with the resolved snapshot: { _type: "embed", url, provider?, title?, text?, authorName?, authorHandle?, authorUrl?, publishedAt?, thumbnailUrl?, thumbnailWidth?, thumbnailHeight?, postId?, html?, width?, height?, fetchedAt? }. Resolve with POST /v1/projects/:pid/embed/resolve.',
  checkDef: (f, ctx) => checkSettings(f, ctx.path, { providers: 'string[]' }),
  isEmpty: (v) => isObj(v) && (v.url === undefined || v.url === ''),
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"embed","url":"https://…"}', value)]
    const url = value.url
    let ok = false
    if (typeof url === 'string') { try { ok = ['http:', 'https:'].includes(new URL(url).protocol) } catch { /* invalid */ } }
    if (!ok) return [{ code: 'invalid_embed', level: 'error', at: 'url', received: url, stop: true, message: 'url must be an http(s) URL' }]
    const out: FieldIssue[] = []
    const allowed = allowedEmbedProviders(setting<string[]>(f, 'providers'))
    const provider = embedProvider(url as string)
    if (allowed?.length && !allowed.includes(String(value.provider ?? provider)) && !allowed.includes(String(provider))) {
      out.push({ code: 'embed_provider_not_allowed', level: 'error', at: 'url', received: provider, message: `${provider} embeds are not allowed here`, hint: `Allowed providers: ${allowed.join(', ')}` })
    }
    for (const k of EMBED_STRINGS) if (value[k] !== undefined && typeof value[k] !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: k, message: `${k} must be a string` })
    for (const k of ['width', 'height', 'thumbnailWidth', 'thumbnailHeight']) if (value[k] !== undefined && typeof value[k] !== 'number') out.push({ code: 'type_mismatch', level: 'error', at: k, message: `${k} must be a number` })
    for (const k of Object.keys(value)) if (!EMBED_KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: k, expected: keyNames(EMBED_KEYS) })
    return out.length ? out : []
  },
  normalize(v) {
    if (typeof v === 'string') {
      const url = v.trim()
      if (!url) return undefined
      const provider = embedProvider(url)
      return { _type: 'embed', url, ...(provider ? { provider } : {}) }
    }
    if (isObj(v)) {
      v._type = 'embed'
      if (v.url === undefined && typeof v.href === 'string') { v.url = v.href; delete v.href }
      if (typeof v.url === 'string') { const url = v.url.trim(); v.url = url; if (v.provider === undefined) { const p = embedProvider(url); if (p) v.provider = p } }
    }
    return v
  },
  fromForm: (s) => (s === '' ? undefined : { _type: 'embed', url: s }),
  tsType: () => 'SepareEmbed',
  agentHint: (f) => `{"_type":"embed","url":"https://www.youtube.com/watch?v=…"}; a plain URL string is accepted${setting<string[]>(f, 'providers')?.length ? ` (providers: ${setting<string[]>(f, 'providers')!.join(', ')})` : ''}. Call resolve_embed first and write its "embed" (title, text, author, date, thumbnail)`,
  describe: () => 'embed',
  translatable: () => false,
  groq: 'Render a card from the snapshot (title, text, authorName, authorHandle, publishedAt, thumbnailUrl) and load the original on click (separe/embed); html is untrusted provider markup: sanitize or sandbox it.',
  optionsSchema: { type: 'object', properties: { providers: { type: 'array', items: { type: 'string' }, title: `Allowed providers (youtube, vimeo, spotify, soundcloud, ${SOCIAL_PROVIDERS.join(', ')}, a host name, or the preset "social")` } } },
})

