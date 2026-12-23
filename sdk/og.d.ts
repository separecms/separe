// 0.44 (TES-414): share card templates for Share images (the SEO plugin). Docs: docs/reference/share-images.md.

/** A value a template binds: a card value or a theme token. */
export type OgBinding =
  | 'title' | 'subtitle' | 'eyebrow' | 'image' | 'logo' | 'alt' | 'date' | 'site.name' | 'site.host' | 'type.title'
  | `theme.${OgThemeKey}`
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

export interface OgTemplateDefinition {
  /** ^[a-z][a-zA-Z0-9-]{0,47}$. A name used by two types must have one body. */
  name: string
  title?: string
  description?: string
  /** Default 1200 × 630. */
  size?: { width: number; height: number }
  /** "jpeg" (default, quality 82) or "png". */
  format?: 'jpeg' | 'png'
  /** Tokens the template fixes. Editors cannot change them in the Studio. */
  theme?: OgTheme
  /** The card: one element. */
  root: OgElement
}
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
export function checkOgTheme(theme: unknown): OgIssue[]
export function checkOgTypeOptions(value: unknown, opts?: { checkExpression?: (expr: string) => string | null }): OgIssue[]
/** The template with bindings applied (what Satori renders). A style value whose bound text holds `url()` or `image-set()` (or a backslash from a value) is left out. */
export function bindOgTemplate(root: OgElement, values: Record<string, string | undefined>): OgElement | null
