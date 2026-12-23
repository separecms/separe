// image, file and embed (oEmbed). A gallery is the `gallery` type (article.ts) or, Sanity style, an array of images with
// options.layout "grid".
import { defineFieldType, json, keyNames, setting, type AnyField, type FieldIssue, type MetaIssue, type ValueCtx } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkSettings, checkTargets, settingPath } from '../check.ts'
import type { FieldDef } from '../../types.ts'
import { formatBytes } from '../shared/values.ts'
import { isExternalHref } from '../shared/link.ts'
import { IMAGE_POINT_KEYS, IMAGE_POINTS_OPTION_KEYS, imagePointsOptions, type ImagePointsOptions } from '../shared/points.ts'
import { embedProvider as detectProvider, expandProviders, SOCIAL_PROVIDERS } from '../../../../sdk/embed.js' // TES-388: one provider table for server, Studio and sites

const IMAGE_KEYS = ['asset', 'hotspot', 'crop', '_type', '_key']

function validateAsset(kind: 'image' | 'file', value: unknown, f: AnyField, ctx: ValueCtx): FieldIssue[] {
  if (!isObj(value)) return [ctx.mismatch(`{"_type":"${kind}","asset":{"_ref":"..."}}`, value)]
  if (isObj(value.asset)) ctx.asset(kind, value.asset._ref, f.options?.accept as string | undefined, 'asset', setting<number>(f, 'maxSize'))
  const fields = f.fields ?? []
  const points = kind === 'image' ? imagePointsOptions(f) : null
  const extra = new Set([...IMAGE_KEYS, 'alt', ...(points ? ['points'] : [])].filter((k) => !fields.some((x) => x.name === k)))
  ctx.fields(fields, value, extra)
  // An image's own focal point and crop: the same rules as a gallery's images and the media library's defaults.
  if (kind !== 'image') return []
  return [...focalPointIssues(value, ''), ...(points && value.points !== undefined && value.points !== null ? pointIssues(value.points, points, ctx) : [])]
}

const POINT_HINT = 'A point is { "x": 0-1, "y": 0-1, "ref"?: { "_type": "reference", "_ref": "<document id>" }, "href"?: "https://…", "label"?: "…" }: x and y are fractions of the original image (0,0 top left), with a document or a URL (not both) or at least a label'

/** TES-573: the points of an image value (options.points). Reference checks are the validator's own (missing, type, drafts). */
function pointIssues(points: unknown, o: ImagePointsOptions, ctx: ValueCtx): FieldIssue[] {
  if (!Array.isArray(points)) return [{ code: 'invalid_image_point', level: 'error', at: 'points', received: points, message: 'points must be an array of points', hint: POINT_HINT }]
  const out: FieldIssue[] = []
  if (o.max !== undefined && points.length > o.max) out.push({ code: 'too_many_image_points', level: 'error', at: 'points', received: points.length, message: `This image allows at most ${o.max} point${o.max === 1 ? '' : 's'}; it has ${points.length}`, hint: 'Remove points, or raise options.points.max in the schema' })
  // Without `to`, a point may reference any document type of the project (never the media library's assets).
  const to = o.to.length ? o.to : ctx.schema.documentTypes().filter((t) => !t.name.startsWith('separe.')).map((t) => ({ type: t.name }))
  points.forEach((p, i) => {
    const at = `points[${i}]`
    const bad = (sub: string, message: string, received?: unknown, hint = POINT_HINT) => out.push({ code: 'invalid_image_point', level: 'error', at: sub ? `${at}.${sub}` : at, message, hint, ...(received !== undefined ? { received } : {}) })
    if (!isObj(p)) { bad('', 'A point must be an object { x, y, ref?, href?, label? }', p); return }
    for (const k of ['x', 'y'] as const) {
      const v = p[k]
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) bad(k, `${k} must be a number from 0 to 1 (a fraction of the image's ${k === 'x' ? 'width' : 'height'})`, v)
    }
    if (p.ref !== undefined && p.href !== undefined) bad('', 'A point links to a document (ref) or a URL (href), not both', undefined, 'Keep ref or href')
    if (p.ref !== undefined) ctx.reference({ type: 'reference', to }, p.ref, `${at}.ref`)
    if (p.href !== undefined) {
      if (!o.links) bad('href', 'This field\'s points link to documents only', p.href, `Use "ref": { "_type": "reference", "_ref": "<id of a ${to.map((t) => t.type).join(' or ') || 'document'}>" }`)
      else if (typeof p.href !== 'string' || !isExternalHref(p.href.trim())) bad('href', 'href must be an http(s) URL or a path starting with "/"', p.href)
    }
    const label = p.label
    if (label !== undefined && typeof label !== 'string' && !(isObj(label) && Object.values(label).every((x) => typeof x === 'string'))) bad('label', 'label must be a string or an object of texts by language ({ "en": "…" })', label)
    const hasLabel = typeof label === 'string' ? !!label.trim() : isObj(label) && Object.values(label).some((x) => typeof x === 'string' && x.trim())
    if (p.ref === undefined && p.href === undefined && !hasLabel) bad('', 'A point needs a document (ref), a URL (href) or a label')
    for (const k of Object.keys(p)) if (!IMAGE_POINT_KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: `${at}.${k}`, expected: keyNames(IMAGE_POINT_KEYS) })
  })
  return out
}

/** TES-573: meta-validation of options.points (true, or { to, links, max, weak }). */
function checkPoints(f: AnyField, path: string, documentTypes: Set<string>): MetaIssue[] {
  const raw = setting(f, 'points')
  if (raw === undefined || raw === true || raw === false) return []
  const at = settingPath(f, 'points', path)
  if (!isObj(raw)) return [{ path: at, code: 'invalid_image_points_option', message: 'points must be true or an object { to?, links?, max?, weak? }', hint: 'Write "points": true (any document or URL) or "points": { "to": [{ "type": "product" }], "max": 8 }' }]
  const out: MetaIssue[] = []
  for (const k of Object.keys(raw)) if (!IMAGE_POINTS_OPTION_KEYS.has(k)) out.push({ path: `${at}.${k}`, message: `Unknown points setting "${k}" (to, links, max, weak)` })
  if (raw.to !== undefined) out.push(...checkTargets(raw.to, `${at}.to`, documentTypes))
  for (const k of ['links', 'weak']) if (raw[k] !== undefined && typeof raw[k] !== 'boolean') out.push({ path: `${at}.${k}`, message: `${k} must be true or false` })
  if (raw.max !== undefined && (typeof raw.max !== 'number' || !Number.isInteger(raw.max) || raw.max < 1)) out.push({ path: `${at}.max`, message: 'max must be a whole number of at least 1' })
  if (raw.links === false && raw.to === undefined) out.push({ path: `${at}.links`, message: 'With links: false, points need "to": the document types they link to' })
  if ((f.fields ?? []).some((x) => x.name === 'points')) out.push({ path: `${path}.fields`, message: 'An image field with points cannot have a sub-field named "points"' })
  return out
}

/** TES-573: write-time shape of points: `_type`, references from plain ids, coordinates rounded to four decimals. */
function normalizePoints(v: Record<string, unknown>, o: ImagePointsOptions) {
  if (!Array.isArray(v.points)) return
  for (const p of v.points) {
    if (!isObj(p)) continue
    p._type = 'imagePoint'
    if (typeof p.ref === 'string') p.ref = p.ref.trim() ? { _type: 'reference', _ref: p.ref.trim() } : undefined
    if (isObj(p.ref)) {
      if (typeof p.ref._ref !== 'string' && typeof p.ref._id === 'string') { p.ref._ref = p.ref._id; delete p.ref._id }
      p.ref._type = 'reference'
      if (typeof p.ref._ref === 'string') p.ref._ref = p.ref._ref.replace(/^drafts\./, '')
      if (o.weak) p.ref._weak = true
    }
    if (p.ref === undefined) delete p.ref
    if (typeof p.href === 'string') { p.href = p.href.trim(); if (!p.href) delete p.href }
    if (typeof p.label === 'string' && !p.label.trim()) delete p.label
    for (const k of ['x', 'y']) if (typeof p[k] === 'number' && Number.isFinite(p[k]) && (p[k] as number) >= 0 && (p[k] as number) <= 1) p[k] = Math.round((p[k] as number) * 10000) / 10000
  }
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
      const points = kind === 'image' ? imagePointsOptions(f) : null
      if (points) normalizePoints(v, points)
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

const pointTargets = (o: ImagePointsOptions) => o.to.map((t) => t.type)

/** TES-573: how to write the points of this field, for agents. */
export function imagePointsHint(o: ImagePointsOptions): string {
  const to = pointTargets(o)
  const target = `"ref":{"_type":"reference","_ref":"<id of a ${to.join(' or ') || 'document'}>"}${o.links ? ' or "href":"https://…"' : ''}`
  return `"points"?:[{"x":0.42,"y":0.61,${target},"label"?:"…"}] (x and y: fractions 0-1 of the original image, 0,0 top left; one target per point${o.max ? `; at most ${o.max}` : ''}; a plain id string is accepted for ref)`
}

export const imageType = defineFieldType({
  name: 'image', title: 'Image', category: 'content',
  description: 'An image asset reference with optional hotspot, crop, alt and extra fields. options.points adds points on the image (x, y as fractions of the original image), each linked to a document (ref) or a URL (href), with an optional label.',
  checkDef: (f, ctx) => [...assetCheck(f, ctx.path, ctx.checkFields), ...checkPoints(f, ctx.path, ctx.documentTypes)],
  isEmpty: isEmptyAsset,
  validate: (v, f, ctx) => validateAsset('image', v, f, ctx),
  normalize: normalizeAsset('image'),
  tsType: (f, ctx) => {
    const points = imagePointsOptions(f)
    const own = points ? `{ points?: SepareImagePoint<${pointTargets(points).map((t) => json(t)).join(' | ') || 'string'}>[] }` : ''
    const parts = ['SepareImage', ...(f.fields?.length ? [ctx.objectLiteral(f.fields)] : []), ...(own ? [own] : [])]
    return parts.join(' & ')
  },
  agentHint: (f) => {
    const points = imagePointsOptions(f)
    return `{"_type":"image","asset":{"_type":"reference","_ref":"image-…"},"alt"?:"…"${points ? `,${imagePointsHint(points)}` : ''}}; call upload_asset first and use its "imageValue"; an asset id string is accepted`
  },
  describe: (f, ctx) => describeAsset('image', f, ctx),
  translatable: () => false,
  groq: 'Points: image.points[]{..., "href": coalesce(href, separe::url(ref, $lang)), ref->{_type, title}}; x and y are fractions of the original image (separe/image imagePoints maps them through crop and hotspot).',
  optionsSchema: { type: 'object', properties: {
    hotspot: { type: 'boolean', title: 'Focal point and crop' }, accept: { type: 'string', default: 'image/*', title: 'Accepted file types' }, maxSize: { type: 'integer', minimum: 1, title: 'Maximum file size (bytes)' },
    points: { title: 'Points on the image (true, or { to, links, max, weak })', anyOf: [{ type: 'boolean' }, { type: 'object', properties: {
      to: { type: 'array', items: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] }, title: 'Document types a point may link to (default: any)' },
      links: { type: 'boolean', default: true, title: 'Points may link to a URL' }, max: { type: 'integer', minimum: 1, title: 'Most points per image' }, weak: { type: 'boolean', title: 'Weak references' } } }] },
  } },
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
  optionsSchema: { type: 'object', properties: { accept: { type: 'string', title: 'Accepted file types (e.g. application/pdf)' }, maxSize: { type: 'integer', minimum: 1, title: 'Maximum file size (bytes)' } } },
})

function describeAsset(kind: string, f: AnyField, _ctx: unknown): string {
  const req = (x: FieldDef) => { const v = x.validation; return (v == null ? [] : Array.isArray(v) ? v : [v]).some((r) => !('expr' in r) && !('plugin' in r) && (r as { required?: unknown }).required === true) }
  const extra = (f.fields ?? []).map((x) => x.name + (req(x) ? '*' : ''))
  const max = setting<number>(f, 'maxSize') // TES-233: agents see the limit in the digest
  const points = kind === 'image' ? imagePointsOptions(f) : null
  const base = (extra.length ? `${kind}{${extra.join(',')}}` : kind) + (points ? `+points→${pointTargets(points).join('|') || 'any'}${points.links ? '|url' : ''}${points.max ? `≤${points.max}` : ''}` : '')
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

