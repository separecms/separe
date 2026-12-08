// audio-field: helpers for `audio` field values (separe/audio).
import type { ImageBuilderConfig } from './image.js'
import type { VideoOptions } from './video.js'

interface AssetLike { _ref?: string; _id?: string; url?: string; mimeType?: string; title?: string; originalFilename?: string; metadata?: { duration?: number } & Record<string, unknown> }

/** A stored `audio` value (typegen's `SepareAudio`), with or without a dereferenced asset. */
export interface AudioValue {
  _type?: 'audio'
  /** In arrays. */
  _key?: string
  /** The audio file (a file asset). */
  asset?: AssetLike
  title?: string
  description?: string
  /** The cover image (artwork). */
  // No index signatures on nested objects: typegen's SepareImage interface must be assignable.
  cover?: { asset?: AssetLike; crop?: unknown; hotspot?: unknown }
  /** Seconds. */
  duration?: number
  mimeType?: string
  codec?: string
  chapters?: Array<{ _key?: string; start: number; title: string }>
  /** Reserved for transcription (not filled yet). */
  transcript?: { text?: string; lang?: string; segments?: Array<{ _key?: string; start: number; end: number; text: string }> }
}

export interface AudioOptions extends Pick<VideoOptions, 'baseUrl' | 'mediaUrl' | 'apiHost' | 'useProjectHostname' | 'projectId' | 'dataset'> {
  /** The image builder's config or a client, for the cover URL. Default: the options above. */
  image?: ImageBuilderConfig | { config(): unknown }
  /** Cover size in pixels (a square crop; default 600). */
  coverWidth?: number
  /** Your own cover URL. */
  coverUrl?: (cover: NonNullable<AudioValue['cover']>) => string | null | undefined
}

export interface ResolvedAudio {
  src: string
  /** The MIME type for <source type>, when known. */
  type?: string
  /** Seconds. */
  duration?: number
  /** "24:10"; '' without a duration. */
  durationText: string
  /** The value's title, else the asset's title or file name, else "Audio". */
  title: string
  description?: string
  cover: string | null
  /** Sorted by start. */
  chapters: Array<{ start: number; title: string; time: string }>
}

export declare function formatDuration(seconds: number | undefined | null): string
export declare function isoDuration(seconds: number | undefined | null): string
export declare function resolveAudio(value: AudioValue | null | undefined, options?: AudioOptions): ResolvedAudio | null
export declare function audioToHTML(value: AudioValue | null | undefined, options?: AudioOptions & { className?: string }): string
export declare function audioToMarkdown(value: AudioValue | null | undefined, options?: AudioOptions): string
