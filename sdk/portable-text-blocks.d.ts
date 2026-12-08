import type { ImageBuilderConfig, ImageSource } from './image.js'
import type { VideoOptions, VideoValue } from './video.js'

/** A gallery image: an image value with a `_key`, `alt` and `caption` (a dereferenced `asset.url` is used when present). */
export interface PortableTextGalleryImage {
  _type?: string
  _key?: string
  asset?: { _ref?: string; _id?: string; url?: string; [key: string]: unknown }
  alt?: string
  caption?: string
  [key: string]: unknown
}
export interface PortableTextGallery { _type?: string; _key?: string; images?: PortableTextGalleryImage[]; display?: 'grid' | 'carousel' | (string & {}) }
export interface PortableTextCode { _type?: string; _key?: string; code?: string; language?: string; filename?: string; highlightedLines?: number[] }
export interface PortableTextTableRow { _type?: string; _key?: string; cells: string[] }
export interface PortableTextTable { _type?: string; _key?: string; rows?: PortableTextTableRow[]; caption?: string; headerRow?: boolean }
export interface PortableTextEmbed { _type?: string; _key?: string; url: string; provider?: string; title?: string; text?: string; authorName?: string; authorHandle?: string; publishedAt?: string; thumbnailUrl?: string; postId?: string; html?: string; [key: string]: unknown }

export interface BlockSerializerOptions extends Omit<VideoOptions, 'image'> {
  /** Build each image URL yourself (wins over `image`). */
  imageUrl?: (image: PortableTextGalleryImage, width: number) => string | undefined
  /** A client or `{ projectId, dataset, baseUrl? }`: image URLs come from the image builder (`createImageUrlBuilder`). */
  image?: ImageBuilderConfig | { config(): unknown } | object
  /** Image width for HTML galleries (default 1200). */
  width?: number
  /** 0.40, HTML code blocks: wrap each line in `<span class="line" data-line="n">` (`data-highlighted` on highlighted lines). */
  lines?: boolean
}

/** The URL of one gallery image ('' when none can be built). */
export declare function blockImageUrl(image: PortableTextGalleryImage | ImageSource, options?: BlockSerializerOptions, width?: number): string

export declare function galleryToMarkdown(value: PortableTextGallery, options?: BlockSerializerOptions): string
export declare function codeToMarkdown(value: PortableTextCode): string
export declare function tableToMarkdown(value: PortableTextTable): string
export declare function embedToMarkdown(value: PortableTextEmbed): string

export declare function galleryToHTML(value: PortableTextGallery, options?: BlockSerializerOptions): string
export interface CodeHTMLOptions {
  /** Wrap each line in `<span class="line" data-line="n">` (`data-highlighted` on highlighted lines). */
  lines?: boolean
}
export declare function codeToHTML(value: PortableTextCode, options?: CodeHTMLOptions | object): string
/** One line of a code value. */
export interface CodeLine { number: number; text: string; highlighted: boolean }
/** The lines of a code value (field or Portable Text block), trailing whitespace trimmed; [] when there is no code. */
export declare function codeLines(value: PortableTextCode | null | undefined): CodeLine[]
/** The value's language, safe for a `language-…` class ('' when none). */
export declare function codeLanguage(value: PortableTextCode | null | undefined): string
export declare function tableToHTML(value: PortableTextTable): string
/** A link card; the provider's untrusted player HTML is never inserted. */
export declare function embedToHTML(value: PortableTextEmbed): string
/**
 * TES-391: a `video` block as `<figure class="pt-video">` with `<video>` (source, poster, `<track>`s) or a lazy
 * `<iframe>` for YouTube and Vimeo, and the description as caption; '' without a playable source.
 */
export declare function videoBlockToHTML(value: VideoValue | null | undefined, options?: BlockSerializerOptions | object): string
/** TES-391: a `video` block as a Markdown link; '' without a source. */
export declare function videoBlockToMarkdown(value: VideoValue | null | undefined, options?: BlockSerializerOptions | object): string

/** A serializer; the second argument is the options, or a renderer's context (toMarkdown's `ctx`), which it ignores. */
export type BlockSerializer = (value: any, options?: BlockSerializerOptions | object) => string
export type BlockSerializers = { gallery: BlockSerializer; code: BlockSerializer; table: BlockSerializer; embed: BlockSerializer; video: BlockSerializer }

/** Bind options (image URLs) to every serializer of a map. */
export declare function withOptions<T extends Record<string, BlockSerializer>>(serializers: T, options: BlockSerializerOptions): { [K in keyof T]: (value: any) => string }
export declare const markdownSerializers: BlockSerializers
export declare const htmlSerializers: BlockSerializers
