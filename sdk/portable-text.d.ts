export interface PortableTextSpan {
  _type: 'span'
  _key?: string
  text: string
  marks?: string[]
}

export interface PortableTextMarkDef {
  _key: string
  _type: string
  [key: string]: unknown
}

export interface PortableTextBlock {
  _type: 'block'
  _key?: string
  style?: string
  listItem?: 'bullet' | 'number' | 'todo' | string
  level?: number
  /** A to-do item (`listItem: "todo"`) is done. */
  checked?: boolean
  /** A toggle heading (a heading style): it folds the blocks after it up to the next heading of its level or higher. */
  toggle?: boolean
  markDefs?: PortableTextMarkDef[]
  children: Array<PortableTextSpan | { _type: string; [key: string]: unknown }>
}

export type PortableTextValue = Array<PortableTextBlock | { _type: string; _key?: string; [key: string]: unknown }>

/** Custom renderers return HTML strings and are responsible for escaping their own output (see `escapeHTML`). */
export interface HTMLComponents {
  /** Custom block or inline object types, e.g. `callout`, `inlineImage`. */
  types?: Record<string, (value: any) => string>
  /** Decorators receive `{ _type: name }`; annotations receive their markDef. `children` is already-rendered HTML. */
  marks?: Record<string, (children: string, value: any) => string>
  /** Block styles; `children` is already-rendered HTML. */
  block?: Record<string, (children: string, block: PortableTextBlock) => string>
}

export declare function toPlainText(blocks: PortableTextValue | null | undefined): string
/**
 * TES-482 (N4): a synced block as the query projects it: `body[]{..., _type == "syncedBlock" => { "content": @->body }}`.
 * toHTML renders `content` in `<div class="synced-block">` and toMarkdown as its blocks; nothing when `content` is null
 * (an original the reader may not see, or one that was deleted).
 */
export interface SyncedBlockValue { _type: 'syncedBlock'; _key: string; _ref?: string; content?: PortableTextValue | null }

/** A divider between sections: a line, or a lighter break ("dots", "space"). */
export interface DividerValue { _type: 'divider'; _key?: string; style?: 'line' | 'dots' | 'space' }
/** A highlighted note: plain text with line breaks; tone "info" when unset. */
export interface CalloutValue { _type: 'callout'; _key?: string; tone?: 'info' | 'note' | 'success' | 'warning'; text?: string }
/** A collapsible section: its title shows, its body (Portable Text) opens. */
export interface ToggleValue { _type: 'toggle'; _key?: string; title?: string; body?: PortableTextValue }
/** A table of contents of the text it sits in (stores nothing; the headings are read from the text). */
export interface TableOfContentsValue { _type: 'tableOfContents'; _key?: string }

/** Two to four columns side by side; each column's body is Portable Text. */
export interface ColumnsValue { _type: 'columns'; _key?: string; columns?: Array<{ _type?: 'column'; _key?: string; body?: PortableTextValue }> }
/** A block equation: LaTeX source without `$$`. toHTML writes `<div class="equation" data-latex>` for KaTeX or MathJax to enhance. */
export interface EquationValue { _type: 'equation'; _key?: string; latex?: string }
/**
 * A call-to-action button. Project its URL in the query (`"href": separe::href(link, $lang)`); without `href`, an
 * external, email, phone or anchor link's own URL is used. Style "primary" when unset.
 */
export interface ButtonValue { _type: 'button'; _key?: string; label?: string; link?: { kind?: string; href?: string; anchor?: string; newTab?: boolean; reference?: { _ref: string } }; style?: 'primary' | 'secondary' | 'outline'; href?: string | null }
/**
 * The page's place in its page tree. It stores nothing: project the trail,
 * `_type == "breadcrumb" => { "trail": separe::ancestors(^._id){ _id, title, "href": separe::url(_id) }, "current": ^.title }`.
 */
export interface BreadcrumbValue { _type: 'breadcrumb'; _key?: string; trail?: Array<{ _id?: string; title?: string | null; href?: string | null }> | null; current?: string | null }
/** A toggle heading and the blocks it folds, as foldToggleHeadings returns them. */
export interface ToggleHeadingValue { _type: 'toggleHeading'; _key?: string; heading: PortableTextBlock; body: PortableTextValue }

/**
 * Portable Text as HTML. To-do items render with a disabled checkbox, headings carry their `_key` as `id`, and
 * `divider`, `callout`, `toggle`, `tableOfContents` and `file` (with `asset->` projected) have built-in renderers;
 * `components.types` wins over them. A toggle heading and what it folds render as
 * `<details class="toggle-heading"><summary><h2 id>…</h2></summary>…</details>` (`components.types.toggleHeading`
 * gets a ToggleHeadingValue); `columns`, `equation`, `button` and `breadcrumb` have built-in renderers too.
 */
export declare function toHTML(blocks: PortableTextValue | null | undefined, options?: { components?: HTMLComponents }): string
export declare function escapeHTML(value: unknown): string
/** The headings of rich text (h1 to `maxLevel`, default 4) for a table of contents; `key` is the heading's id, null without a usable `_key`. */
export declare function headingsOf(blocks: PortableTextValue | null | undefined, options?: { maxLevel?: number }): Array<{ key: string | null; level: number; text: string }>
/**
 * Rich text with each toggle heading and the blocks it folds (up to the next heading of the same or a higher level) as
 * one ToggleHeadingValue, nested by level; other blocks unchanged. For renderers that map types, such as @portabletext/react.
 */
export declare function foldToggleHeadings(blocks: PortableTextValue | null | undefined): PortableTextValue
/** A button block's URL: its projected `href`, else an external, email, phone or anchor link's own; "" without one. */
export declare function buttonHref(button: Partial<ButtonValue> | null | undefined): string
/** A file's kind and size for people: "PDF · 2.4 MB". */
export declare function fileMeta(mimeType?: string | null, size?: number | null): string

/** Context passed to Markdown serializers. */
export interface MarkdownContext {
  /** Convert nested Portable Text with the same options. */
  toMarkdown(value: PortableTextValue | null | undefined): string
  /** Escape plain text for Markdown. */
  escape(value: unknown): string
  /** True for inline objects inside a paragraph, false for block objects. */
  inline: boolean
  /** The blocks being converted (block objects only), e.g. for a table of contents. */
  blocks?: PortableTextValue
}

export interface MarkdownOptions {
  /** Serializers for block and inline objects by `_type`; they return Markdown and win over the defaults. */
  types?: Record<string, (node: any, ctx: MarkdownContext) => string>
  /** Block objects without a serializer. Default: skipped (no output). */
  unknownType?: (node: any, ctx: MarkdownContext) => string
  /** Resolve an annotation (markDef) to a URL, e.g. internal links; null keeps the text only. Default: `markDef.href`. */
  linkUrl?: (markDef: PortableTextMarkDef) => string | null | undefined
}

/** Portable Text as CommonMark: escaped text, safe links, nested lists, `types` serializers; images by default. */
export declare function toMarkdown(blocks: PortableTextValue | PortableTextBlock | null | undefined, options?: MarkdownOptions): string
/** Escape text so Markdown renders it literally. */
export declare function escapeMarkdown(value: unknown): string
/** A link target that is safe in Markdown (http(s), mailto, tel, relative), encoded; null otherwise. */
export declare function markdownUrl(href: unknown): string | null
