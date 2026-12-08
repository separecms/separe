import type { ComponentType, CSSProperties, ReactElement, ReactNode } from 'react'
import type { CodeLine, PortableTextCode } from './portable-text-blocks.js'

export type { CodeLine }

export interface CodeProps {
  /** A `code` field value or a Portable Text `code` block ({ code, language?, filename?, highlightedLines? }). */
  value: PortableTextCode | null | undefined
  /** Added to the <figure class="separe-code">. */
  className?: string
  /** Sets `data-line-numbers` on <pre> (show the numbers with CSS counters or `[data-line]::before`). */
  lineNumbers?: boolean
  /** The content of one line (default: its text), e.g. tokens from a highlighter. */
  renderLine?: (line: CodeLine, language: string) => ReactNode
  /** Show the language in the caption when there is no filename. */
  showLanguage?: boolean
}

/**
 * A code snippet: `<figure class="separe-code">` with the filename in <figcaption>, then `<pre><code class="language-…">`
 * with one `<span class="line" data-line="n">` per line (`data-highlighted` on highlighted lines). Server-component
 * safe; null when there is no code. With @portabletext/react: `components={{ types: { code: Code } }}`.
 */
export declare function Code(props: CodeProps): ReactElement | null

// TES-386: video fields.
import type { VideoOptions, VideoValue } from './video.js'
export type { VideoOptions, VideoValue, ResolvedVideo } from './video.js'

/** The hls.js class (`import Hls from 'hls.js'`), or anything with the same shape. */
export interface HlsLike {
  new (): { loadSource(src: string): void; attachMedia(el: HTMLMediaElement): void; destroy(): void }
  isSupported?(): boolean
}

export interface VideoProps {
  /** A `video` field value: dereference the assets (`video{..., asset->, poster{..., asset->}, tracks[]{..., asset->}}`) or pass `options` with the media host. */
  value: VideoValue | null | undefined
  /** resolveVideo's options: `{ baseUrl | apiHost, projectId, dataset }`, `image`, `posterWidth`, `lang`. */
  options?: VideoOptions
  /** hls.js, for HLS and Mux streams in browsers without native HLS (pass it from a client component). */
  hls?: HlsLike
  className?: string
  style?: CSSProperties
  /** Other attributes go to the <video> or <iframe> element. */
  [attribute: string]: unknown
}

/**
 * A `video` field: <video> with poster, source and <track>s, or an <iframe> for YouTube and Vimeo; null without a
 * source. Server-component safe unless `hls` is passed (then render it in a client component).
 */
export declare function Video(props: VideoProps): ReactElement | null

// 2026-11-22: custom blocks and page-builder sections, including the ones a plugin ships.

/** The props every block or section component gets: the item as queried, plus what `<Sections>` passes on. */
export interface BlockComponentProps<T = any> {
  /** The block or section as the query projected it (`_type`, `_key` and its fields). */
  value: T
  /** Its position in the list. */
  index?: number
  [prop: string]: unknown
}
/** A component for one `_type`. */
export type BlockComponent<T = any> = ComponentType<BlockComponentProps<T>>
/** Components by `_type`. */
export type BlockComponentMap = Record<string, BlockComponent>
/** A kit: a map, or an object with a `components` map (a plugin's website module). */
export type BlockComponentKit = BlockComponentMap | { components: BlockComponentMap } | null | undefined
/** A map entry that removes a type a previous kit added. */
export type BlockComponentOverrides = Record<string, BlockComponent | null | undefined>

/**
 * One map of components by `_type` from component kits (a plugin's `components`, your own map). Later kits win; a
 * `null` entry removes a type. Pass it to `<Sections components>`, and to @portabletext/react as `components={{ types }}`.
 */
export declare function blockComponents(...kits: (BlockComponentKit | BlockComponentOverrides)[]): BlockComponentMap

/** Not `_hidden` and inside its `_visibleFrom` / `_visibleUntil` window: the rule of GROQ `separe::visible()`. */
export declare function isVisibleItem(item: unknown, now?: number): boolean

export interface SectionsProps {
  /** The array as queried (a page builder, or a list of blocks). */
  value: ReadonlyArray<{ _type?: string; _key?: string; [key: string]: unknown }> | null | undefined
  /** Components by `_type` (`blockComponents(...)`). */
  components?: BlockComponentMap
  /** Rendered for an item whose `_type` has no component (gets `{ value, index }`). Default: nothing. */
  fallback?: BlockComponent
  /** Render hidden and scheduled-out items too (a preview of the whole list). */
  all?: boolean
  /** The time the schedule is checked against (ms or an ISO datetime; default now). */
  now?: number | string
  /** Other props reach every component (a locale, an image URL builder). */
  [prop: string]: unknown
}

/**
 * Render each item with the component of its `_type`, keyed by `_key`; hidden and scheduled-out items are skipped
 * unless `all`. Server-component safe.
 */
export declare function Sections(props: SectionsProps): ReactElement[] | null

// TES-482 (N4): synced blocks.
import type { SyncedBlockValue } from './portable-text.js'
export type { SyncedBlockValue }

export interface SyncedBlockProps {
  /** A synced block with its original's blocks projected as `content` (`"content": @->body`). */
  value: SyncedBlockValue | null | undefined
  /** Renders the original's blocks, usually `(blocks) => <PortableText value={blocks} components={components} />`. */
  children: (blocks: NonNullable<SyncedBlockValue['content']>) => ReactNode
  /** Added to the <div class="synced-block">. */
  className?: string
}

/** `<div class="synced-block">` around `children(value.content)`; null when the original is not readable (content null). */
export declare function SyncedBlock(props: SyncedBlockProps): ReactElement | null
