// 0.44 (TES-414): share card templates for Share images (the SEO plugin). Docs: docs/reference/share-images.md.

/** A value a template binds: a card value or a theme token. */
export type OgBinding =
  | 'title' | 'subtitle' | 'eyebrow' | 'image' | 'logo' | 'alt' | 'date' | 'author' | 'site.name' | 'site.host' | 'type.title'
  | `theme.${OgThemeKey}`
  /** A public top-level field of the document, as text (a price, a date, the title of a reference). */
  | `field.${string}`
  /** The text colour that can be read on the accent colour (no token of its own). */
  | 'theme.onAccent'
export type OgThemeKey = 'background' | 'text' | 'muted' | 'accent' | 'fallbackBackground' | 'headingFont' | 'bodyFont' | 'logo' | 'fallbackImage'

/** Theme tokens. Colours are CSS colours; fonts a bundled family (Inter, Funnel Display, Source Serif 4) or a font file id (file-…); images an image id (image-…). */
export interface OgTheme {
  background?: string; text?: string; muted?: string; accent?: string; fallbackBackground?: string
  headingFont?: string; bodyFont?: string
  logo?: string; fallbackImage?: string
}

/** A size that depends on a value's length: the size of the last step whose minimum length the value reaches. */
export interface OgFit { $fit: OgBinding; steps: [minLength: number, size: number][] }
export type OgStyle = Record<string, string | number | OgFit>
export type OgNode = OgElement | string | number
export interface OgElement {
  type: 'div' | 'span' | 'p' | 'img'
  props: { style?: OgStyle; children?: OgNode | OgNode[]; src?: string; width?: number; height?: number; alt?: string; $if?: OgBinding; $unless?: OgBinding }
}

/** One block of a layout. Top and bottom rows take one line per block; the title and the subtitle go in the middle. */
export type OgBlock =
  | { block: 'logo' | 'siteName' | 'eyebrow' | 'author' | 'date' | 'siteAddress' | 'line' }
  /** Default: size "m", at most 3 lines (fewer when the other blocks need the room). */
  | { block: 'title'; size?: 's' | 'm' | 'l'; lines?: number }
  | { block: 'subtitle'; lines?: number }
  /** A public field of the document by name. Private fields are never drawn; a type without the field shows nothing. */
  | { block: 'field'; field: string; before?: string; after?: string }
  | { block: 'text'; text: string }

/** A card made of blocks: what the Studio's builder saves. */
export interface OgLayout {
  /** Where the page's picture stands (default: none), and its share of the width (default: a third). */
  image?: { place: 'right' | 'left' | 'behind' | 'none'; size?: 'third' | 'half' }
  /** The colour behind the text (default: the background colour). */
  ground?: 'background' | 'accent'
  /** At most three blocks, side by side. */
  top?: OgBlock[]
  /** At most six blocks, one under the other. */
  middle?: OgBlock[]
  bottom?: OgBlock[]
}

interface OgTemplateBase {
  /** ^[a-z][a-zA-Z0-9-]{0,47}$. A name used by two types must have one body. */
  name: string
  title?: string
  description?: string
  /** "jpeg" (default, quality 82) or "png". */
  format?: 'jpeg' | 'png'
  /** Tokens the template fixes. Editors cannot change them in the Studio. */
  theme?: OgTheme
}
export type OgTemplateDefinition = OgTemplateBase & (
  | {
    /** The card: one element. */
    root: OgElement
    /** Default 1200 × 630. */
    size?: { width: number; height: number }
    layout?: undefined
  }
  | {
    /** The card as blocks, drawn at 1200 × 630. */
    layout: OgLayout
    root?: undefined
    size?: undefined
  }
)
export type OgTemplate = OgTemplateDefinition & { readonly _og: 1 }

/**
 * A type's share card (`options.og` on a document type). `false`: no card. `true`: the defaults. The object names the
 * template and the GROQ-lite expressions that fill it; every key is optional.
 */
export type OgTypeOptions = boolean | {
  /** A built-in template ("standard", "split", "banner", "minimal") or defineOgTemplate(...). */
  template?: string | OgTemplate
  /** Default: the type's preview title, else `title`. */
  title?: string
  /** Default: `seo.metaDescription`, `excerpt`, `description` or `summary`. */
  subtitle?: string
  /** Default: the type's title. */
  eyebrow?: string
  /** An image field or expression. Default: the featured image, else the first image field. */
  image?: string
  /** og:image:alt. Default: the title and the site name. */
  alt?: string
  /** Tokens fixed for this type (they win over the template's and the Studio's). */
  theme?: OgTheme
  /** "card" (default): the card wins over the featured image. "image": a document's featured image wins. */
  prefer?: 'card' | 'image'
}

export declare const OG_VALUES: readonly string[]
export declare const OG_THEME_KEYS: readonly OgThemeKey[]
export declare const OG_BINDINGS: readonly string[]
export declare const OG_ELEMENTS: readonly string[]
export declare const OG_SIZE: { width: 1200; height: 630 }
export declare const OG_LIMITS: { nodes: number; depth: number; bytes: number }
export declare const OG_BLOCKS: readonly OgBlock['block'][]
export declare const OG_LAYOUT_LIMITS: { row: number; middle: number; text: number; affix: number; titleLines: number; subtitleLines: number }
export declare const Fragment: unique symbol

export interface OgIssue { path: string; message: string }

/** An element (components run now): `h('div', { style }, h('span', null, slot('title')))`. */
export function h(type: string | ((props: any) => OgElement) | typeof Fragment, props?: Record<string, unknown> | null, ...children: unknown[]): OgElement
/** "{{name}}". */
export function slot(name: OgBinding): string
export function fit(value: OgBinding, steps: [number, number][]): OgFit
/** Checks the template now; a mistake throws with every problem and its path. */
export function defineOgTemplate<const T extends OgTemplateDefinition>(def: T): T & { readonly _og: 1 }
export function checkOgTemplate(def: unknown): OgIssue[]
export function checkOgLayout(layout: unknown): OgIssue[]
/** The tree a layout stands for. */
export function ogLayoutRoot(layout: OgLayout): OgElement
/** The tree a template draws: its `root`, or the one its `layout` stands for. */
export function ogTemplateRoot(def: OgTemplateDefinition): OgElement
/** The names of the values a tree binds (`title`, `field.price`, `theme.accent`). */
export function ogValuesIn(root: unknown): Set<string>
export function checkOgTheme(theme: unknown): OgIssue[]
export function checkOgTypeOptions(value: unknown, opts?: { checkExpression?: (expr: string) => string | null }): OgIssue[]
/** The template with bindings applied (what Satori renders). A style value whose bound text holds `url()` or `image-set()` (or a backslash from a value) is left out. */
export function bindOgTemplate(root: OgElement, values: Record<string, string | undefined>): OgElement | null
