// 0.99 (TES-557): the full text of a feed item. Portable Text goes through the SDK's renderer (sdk/portable-text.js
// toHTML: escaped text, filtered link schemes) with the SDK's article block serializers (gallery, code, table, embed);
// this module only resolves what a feed needs absolute: internal links and mentions (the website URL of the target, or
// plain text when it has no public URL), relative links (on the site's origin) and images (the asset URL).
import { toHTML, escapeHTML, toPlainText } from '../../sdk/portable-text.js'
import { htmlSerializers, withOptions } from '../../sdk/portable-text-blocks.js'
import { isObj, type Obj } from '../lib/json.ts'

export interface ImageInfo { url: string; alt?: string; width?: number; height?: number; type?: string; length?: number }

export interface HtmlContext {
  /** The website URL and title of a referenced document, or null when it has no public URL. */
  link(id: string): { url: string; title: string } | null
  /** An image value (`{ asset: { _ref } }`) as a URL, or null. */
  image(value: unknown, width?: number): ImageInfo | null
  /** The origin relative links resolve on (`https://example.com`). */
  origin: string
  /** The item's own URL (for `#anchor` links). */
  itemUrl: string
}

const baseRef = (v: unknown) => (typeof v === 'string' ? v.replace(/^drafts\./, '') : '')

function absolute(href: string, ctx: HtmlContext): string {
  const s = href.trim()
  if (s.startsWith('//')) return s
  if (s.startsWith('/')) return ctx.origin ? ctx.origin + s : s
  if (s.startsWith('#') || s.startsWith('?')) return ctx.itemUrl.replace(/[#].*$/, '') + s
  return s
}

/** Blocks with links, mentions and relative hrefs resolved, ready for toHTML. */
function prepare(blocks: unknown[], ctx: HtmlContext): unknown[] {
  return blocks.map((b) => {
    if (!isObj(b) || b._type !== 'block' || !Array.isArray(b.children)) return b
    const markDefs = (Array.isArray(b.markDefs) ? b.markDefs : []).map((d: Obj) => {
      if (!isObj(d) || d._type !== 'link') return d
      const ref = baseRef((d.reference as Obj | undefined)?._ref ?? (d as Obj)._ref ?? (d.internal as Obj | undefined)?._ref)
      if (ref || d.kind === 'internal') {
        const target = ref ? ctx.link(ref) : null
        return target ? { ...d, kind: 'internal', href: target.url } : { ...d, kind: 'internal', href: undefined }
      }
      return typeof d.href === 'string' ? { ...d, href: absolute(d.href, ctx) } : d
    })
    const children = (b.children as Obj[]).map((c) => {
      if (!isObj(c) || c._type !== 'mention') return c
      if ('user' in c && c._ref === undefined) return { _type: 'mention', user: null } // a person: "@Member", never a name or an id
      const target = ctx.link(baseRef(c._ref))
      return target ? { ...c, title: target.title, href: target.url } : { _type: 'mention', title: '' }
    })
    return { ...b, markDefs, children }
  })
}

const isImageValue = (v: Obj) => isObj(v.asset) && typeof (v.asset as Obj)._ref === 'string' && String((v.asset as Obj)._ref).startsWith('image-')

/** An image block (`image`, or any named image member such as `inlineImage`) as a figure. */
function imageHtml(v: Obj, ctx: HtmlContext): string {
  const img = ctx.image(v, 1200)
  if (!img) return ''
  const alt = typeof v.alt === 'string' ? v.alt : img.alt ?? ''
  const caption = typeof v.caption === 'string' ? v.caption.trim() : ''
  const size = img.width && img.height ? ` width="${img.width}" height="${img.height}"` : ''
  return `<figure><img src="${escapeHTML(img.url)}" alt="${escapeHTML(alt)}"${size}/>${caption ? `<figcaption>${escapeHTML(caption)}</figcaption>` : ''}</figure>`
}

/** Portable Text (or a plain string) as the sanitized HTML of a feed item. */
export function feedHtml(value: unknown, ctx: HtmlContext): string {
  if (typeof value === 'string') return value.trim() ? value.split(/\n{2,}/).map((p) => `<p>${escapeHTML(p.trim()).replace(/\n/g, '<br/>')}</p>`).join('') : ''
  if (!Array.isArray(value)) return ''
  const blocks = prepare(value, ctx)
  const serializers = withOptions(htmlSerializers, { imageUrl: (img: unknown, w: number) => ctx.image(img, w)?.url ?? '' }) as Record<string, (v: unknown) => string>
  delete serializers.video // a player has no place in a feed reader; the text around it stays
  const types = new Proxy(serializers, {
    // Any other object with an image asset (image, inlineImage, …) renders as a figure; the rest renders nothing.
    // Mentions keep the SDK's own renderer (they were resolved above).
    get: (target, key: string) => target[key] ?? (key === 'mention' ? undefined : (v: unknown) => (isObj(v) && isImageValue(v) ? imageHtml(v, ctx) : '')),
  })
  return toHTML(blocks as never, { components: { types } })
}

/** Plain text of Portable Text or a string (summaries). */
export function plainText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return toPlainText(value)
  return ''
}

/** At most `max` characters, cut at a word, with an ellipsis. */
export function shorten(text: string, max = 300): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const at = cut.lastIndexOf(' ')
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.-]+$/, '')}…`
}
