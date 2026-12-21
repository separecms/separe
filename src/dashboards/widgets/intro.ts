// The Intro widget: a full-width banner at the top of a project or organization dashboard that says what the place is
// and where to start. An eyebrow, a title, a body in Markdown (the Text widget's safe subset: never raw HTML), an image
// of the project's media library, and up to two buttons (the first primary, the second secondary).
//
// Security: the image is an asset id, resolved by the data provider through the viewer's own view of the dataset, so a
// viewer who cannot read the asset gets no image (the card hides it), and a private asset (a form upload, a file of a
// private document) is never shown. In a private dataset the address is signed for the viewer, as get_asset signs it.
// The organization dashboard has no media library: its intro has no image. A button's link is a Studio path or an
// https:// address; anything else (javascript:, data:, //host, http://) is refused when the dashboard is saved.
import type { DashboardWidgetDef, WidgetContext } from '../types.ts'
import { pctx } from './shared.ts'
import { signedAssetUrl } from '../../media/private.ts'
import { isObj } from '../../lib/json.ts'

/** A button's link: a Studio path (`content/post`, `/organizations`) or an https:// address. No other scheme, no `//host`. */
export const INTRO_LINK = /^(https:\/\/[^\s/][^\s]*|\/?[A-Za-z0-9][A-Za-z0-9._~%/?#&=+,;@!*()'-]*)$/
export const INTRO_LIMITS = { eyebrow: 60, title: 120, body: 2000, ctas: 2, label: 40, url: 500 } as const
export const INTRO_LAYOUTS = ['image-right', 'image-left', 'none'] as const
export const INTRO_TONES = ['default', 'brand'] as const
/** A library image of the project: `image-<hash>-<w>x<h>-<ext>`. */
const IMAGE_ID = '^image-[A-Za-z0-9]+-[0-9]+x[0-9]+-[a-z0-9]+$'

const ctas = {
  type: 'array', maxItems: INTRO_LIMITS.ctas, title: 'Buttons', description: 'Up to two: the first is the primary button. A link is a Studio path (content/post, media, /organizations) or an https:// address',
  items: {
    type: 'object', additionalProperties: false, required: ['label', 'url'], properties: {
      label: { type: 'string', minLength: 1, maxLength: INTRO_LIMITS.label, title: 'Label' },
      url: { type: 'string', minLength: 1, maxLength: INTRO_LIMITS.url, title: 'Link' },
    },
  },
}

function settingsFor(scope: 'project' | 'organization') {
  return {
    type: 'object', additionalProperties: false, required: ['title'], properties: {
      eyebrow: { type: 'string', maxLength: INTRO_LIMITS.eyebrow, title: 'Eyebrow', description: 'A short line above the title, such as the company\'s name' },
      title: { type: 'string', minLength: 1, maxLength: INTRO_LIMITS.title, title: 'Title' },
      body: { type: 'string', maxLength: INTRO_LIMITS.body, title: 'Text', description: 'Markdown: **bold**, lists, [links](content/post). Raw HTML is not shown', 'x-widget': 'markdown' },
      ...(scope === 'project' ? {
        image: { type: 'string', maxLength: 200, pattern: IMAGE_ID, title: 'Image', description: 'An image of the media library. Viewers who cannot read it see the intro without it', 'x-widget': 'image' },
        layout: { type: 'string', enum: [...INTRO_LAYOUTS], default: 'image-right', title: 'Layout', description: 'Where the image goes' },
      } : {}),
      tone: { type: 'string', enum: [...INTRO_TONES], default: 'default', title: 'Tone', description: 'brand tints the banner with the brand colour' },
      ctas,
    },
  }
}

/** What is wrong with the buttons (null: nothing). The JSON schema checks the shape; this checks each link. */
export function introProblem(s: Record<string, unknown>): string | null {
  if (typeof s.title === 'string' && !s.title.trim()) return 'title must not be empty'
  if (!Array.isArray(s.ctas)) return null
  for (const [i, c] of s.ctas.entries()) {
    if (!isObj(c)) continue
    if (typeof c.label === 'string' && !c.label.trim()) return `ctas[${i}].label must not be empty`
    if (typeof c.url !== 'string' || !INTRO_LINK.test(c.url.trim())) {
      return `ctas[${i}].url must be a Studio path (content/post, media, /organizations) or an https:// address; javascript:, data:, http: and other schemes are refused`
    }
  }
  return null
}

export interface IntroImage { id: string; url: string; alt: string; width: number | null; height: number | null }

/**
 * The intro's image as this viewer may see it: a library image of the dataset that the viewer's view holds (never a
 * private asset), its address signed in a private dataset; null otherwise.
 */
export function introImage(ctx: WidgetContext, id: unknown): IntroImage | null {
  if (ctx.scope !== 'project' || typeof id !== 'string' || !new RegExp(IMAGE_ID).test(id) || !ctx.project || !ctx.dataset || !ctx.projectAccess) return null
  const c = pctx(ctx)
  let doc: Record<string, any> | undefined
  try { doc = ctx.app.content.viewFor(c, 'raw').byId(id) as Record<string, any> | undefined } catch { return null }
  if (!doc || doc._id !== id || doc._type !== 'separe.imageAsset' || doc.private === true || typeof doc.url !== 'string') return null
  let url = doc.url as string
  if (c.ds.visibility === 'private') {
    try { url = signedAssetUrl(ctx.app, c, id).url } catch { return null }
  }
  const dims = isObj(doc.metadata) && isObj(doc.metadata.dimensions) ? doc.metadata.dimensions as { width?: unknown; height?: unknown } : {}
  return {
    id, url, alt: typeof doc.altText === 'string' ? doc.altText : '',
    width: typeof dims.width === 'number' ? dims.width : null, height: typeof dims.height === 'number' ? dims.height : null,
  }
}

/** The Intro widget of a scope. */
export const introWidget = (scope: 'project' | 'organization'): DashboardWidgetDef => ({
  id: 'intro', scope, title: 'Intro', category: 'editorial', width: 12, inDefault: false,
  description: scope === 'project'
    ? 'A full-width banner that introduces the project to everyone who opens it: an eyebrow, a title, Markdown text, an image of the media library (image right, left or none) and up to two buttons to Studio screens or https:// pages. Place it first.'
    : 'A full-width banner that introduces the organization: an eyebrow, a title, Markdown text and up to two buttons to Studio pages or https:// pages. No image on the organization dashboard. Place it first.',
  settings: settingsFor(scope),
  // Always the whole row.
  minWidth: () => 12,
  check: (_ctx, s) => introProblem(s),
  data: (ctx, s) => {
    const layout = scope === 'project' && INTRO_LAYOUTS.includes(s.layout as never) ? s.layout as string : 'none'
    const image = layout === 'none' ? null : introImage(ctx, s.image)
    return {
      eyebrow: typeof s.eyebrow === 'string' ? s.eyebrow : null, title: String(s.title ?? ''), body: typeof s.body === 'string' ? s.body : '',
      tone: s.tone === 'brand' ? 'brand' : 'default', layout: image ? layout : 'none', image,
      ctas: (Array.isArray(s.ctas) ? s.ctas : []).filter((c): c is { label: string; url: string } => isObj(c) && typeof c.label === 'string' && typeof c.url === 'string' && INTRO_LINK.test(c.url))
        .map((c, i) => ({ label: c.label, url: c.url, primary: i === 0, external: c.url.startsWith('https://') })),
    }
  },
  // No digest: an introduction is not news.
})
