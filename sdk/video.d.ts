// TES-386: helpers for `video` field values (separe/video).
import type { ImageBuilderConfig } from './image.js'

export type VideoProvider = 'youtube' | 'vimeo' | 'mux' | 'hls' | 'url'
export type VideoTrackKind = 'subtitles' | 'captions' | 'descriptions' | 'chapters'
export declare const VIDEO_PROVIDERS: VideoProvider[]
export declare const VIDEO_TRACK_KINDS: VideoTrackKind[]

interface AssetLike { _ref?: string; _id?: string; url?: string; mimeType?: string; metadata?: { thumbnail?: { url?: string } } & Record<string, unknown> }

/** A stored `video` value (typegen's `SepareVideo`), with or without dereferenced assets. */
export interface VideoValue {
  _type?: 'video'
  /** In arrays and Portable Text. */
  _key?: string
  /** The uploaded video (a file asset). */
  asset?: AssetLike
  /** An external source: YouTube, Vimeo, an HLS or Mux stream, or a video file URL. */
  url?: string
  provider?: VideoProvider
  /** The resolved oEmbed preview of a YouTube or Vimeo URL. */
  // No index signatures on the nested objects: typegen's SepareEmbed and SepareImage interfaces must be assignable (TES-391).
  embed?: { url?: string; title?: string; thumbnailUrl?: string; width?: number; height?: number }
  /** The poster image: a frame captured in the Studio or an uploaded image. */
  poster?: { asset?: AssetLike; crop?: unknown; hotspot?: unknown }
  posterTime?: number
  /** Seconds. */
  duration?: number
  width?: number
  height?: number
  codec?: string
  mimeType?: string
  tracks?: Array<{ _key?: string; kind: VideoTrackKind; lang: string; label?: string; asset: AssetLike; default?: boolean }>
  alt?: string
  description?: string
  autoplay?: boolean
  loop?: boolean
  muted?: boolean
  controls?: boolean
  playsInline?: boolean
  // No index signature: generated types (typegen's SepareVideo interface) and values with extra fields are assignable.
}

export interface VideoOptions {
  /** The media host (like the image builder's): with projectId and dataset, asset ids resolve without `asset->`. */
  baseUrl?: string
  /** The client's media host; used like `baseUrl`. */
  mediaUrl?: string
  apiHost?: string
  /** TES-417: `apiHost` is the base domain of project hosts; files come from `https://<projectId>.<apiHost's host>`. */
  useProjectHostname?: boolean
  projectId?: string
  dataset?: string
  /** The image builder's config or a client, for the poster URL. Default: the options above. */
  image?: ImageBuilderConfig | { config(): unknown }
  /** Poster width in pixels (default: the video's width, at most 2560). */
  posterWidth?: number
  /** Your own poster URL (e.g. with other image parameters). */
  posterUrl?: (poster: NonNullable<VideoValue['poster']>) => string | null | undefined
  /** Language of the track labels made from language tags ("English", "Slovenčina"). Default: each track's own language. */
  lang?: string
}

export interface VideoTrackSource { kind: VideoTrackKind; srclang: string; label: string; src: string; default: boolean }

export interface ResolvedVideo {
  /** "iframe": a YouTube or Vimeo player URL; "video": a URL for <video src> (HLS needs native support or hls.js). */
  kind: 'video' | 'iframe'
  provider: 'upload' | VideoProvider
  src: string
  /** MIME type for <source type> (application/x-mpegURL for HLS and Mux). */
  type?: string
  poster: string | null
  tracks: VideoTrackSource[]
  width?: number
  height?: number
  aspectRatio?: number
  duration?: number
  /** The alt text, else the embed's title, else "Video". */
  title: string
  alt?: string
  description?: string
  autoplay: boolean
  loop: boolean
  /** True when muted or autoplaying (browsers start only muted videos on their own). */
  muted: boolean
  /** Default true. */
  controls: boolean
  /** Default true. */
  playsInline: boolean
}

export declare function videoProvider(url: string | undefined | null): VideoProvider | null
export declare function muxPlaybackId(url: string | undefined | null): string | null
export declare function videoEmbedUrl(url: string | undefined | null, hints?: Partial<Pick<ResolvedVideo, 'autoplay' | 'loop' | 'muted' | 'controls' | 'playsInline'>>): string | null
export declare function fileAssetUrl(asset: AssetLike | string | undefined | null, config?: Pick<VideoOptions, 'baseUrl' | 'mediaUrl' | 'apiHost' | 'useProjectHostname' | 'projectId' | 'dataset'>): string | null
export declare function videoTracks(value: VideoValue | null | undefined, options?: VideoOptions): VideoTrackSource[]
export declare function resolveVideo(value: VideoValue | null | undefined, options?: VideoOptions): ResolvedVideo | null
export declare function videoToHTML(value: VideoValue | null | undefined, options?: VideoOptions & { className?: string }): string
export declare function videoToMarkdown(value: VideoValue | null | undefined, options?: VideoOptions): string
