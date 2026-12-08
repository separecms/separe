// TES-388 (0.40): embed providers, social post snapshots and the consent helper (separe/embed).

export type EmbedProviderId =
  | 'youtube' | 'vimeo' | 'spotify' | 'soundcloud'
  | 'x' | 'instagram' | 'facebook' | 'tiktok' | 'threads' | 'bluesky' | 'linkedin' | 'pinterest' | 'reddit' | 'mastodon'
export type EmbedKind = 'video' | 'audio' | 'social'

/** An `embed` field value: the URL plus the snapshot the server stored when it resolved it. */
export interface EmbedValue {
  _type?: 'embed'
  _key?: string
  url: string
  /** Provider id ("instagram", "youtube", "mastodon", …) or the host name of any other page. */
  provider?: string
  title?: string
  /** The post's text (an excerpt of at most 500 characters), plain text. */
  text?: string
  authorName?: string
  /** The author's handle without "@" ("separe", "jan@mastodon.social"). */
  authorHandle?: string
  authorUrl?: string
  /** When the post was published (ISO 8601). */
  publishedAt?: string
  /** Hosted by the provider (Pinterest, Mastodon, LinkedIn, YouTube, Vimeo); Meta, X, Bluesky and TikTok answers have none. */
  thumbnailUrl?: string
  /** The thumbnail's size in pixels, as the provider gives it (oEmbed thumbnail_width / thumbnail_height). */
  thumbnailWidth?: number
  thumbnailHeight?: number
  /** The provider's id of the post (tweet id, Instagram shortcode, Bluesky at:// URI, LinkedIn URN, …). */
  postId?: string
  /** The provider's embed markup: untrusted, never insert it as is. */
  html?: string
  width?: number
  height?: number
  fetchedAt?: string
}

export declare const EMBED_PROVIDERS: Record<EmbedProviderId, { name: string; kind: EmbedKind }>
/** The social networks: x, instagram, facebook, tiktok, threads, bluesky, linkedin, pinterest, reddit, mastodon. */
export declare const SOCIAL_PROVIDERS: EmbedProviderId[]
/** `options.providers` presets: `social` stands for every network. */
export declare const EMBED_PRESETS: { social: EmbedProviderId[] }
/** The scripts the consent helper may load, per provider. */
export declare const EMBED_SCRIPTS: Partial<Record<EmbedProviderId, string>>
/** The GROQ projection of an embed without `html`: `*[_type == "post"]{ social{${EMBED_FIELDS}} }`. */
export declare const EMBED_FIELDS: string

/** Presets expanded (`['social', 'youtube']` → the networks plus YouTube), deduplicated. */
export declare function expandProviders(list: readonly string[] | null | undefined): string[]
/** The provider id of a URL, the bare host name of any other page, or undefined for a non-http(s) value. */
export declare function embedProvider(url: string): EmbedProviderId | (string & {}) | undefined
export declare function embedProviderName(provider: string | null | undefined): string
export declare function isSocialProvider(provider: string | null | undefined): boolean
/** The provider's post id in a URL (tweet id, shortcode, LinkedIn URN, Mastodon status id, …). */
export declare function embedPostId(url: string, provider?: string): string | undefined

export type EmbedOriginal =
  | { type: 'iframe'; provider: string; src: string; title: string; height?: number; /** Maximum width in pixels. */ width?: number; aspectRatio?: string }
  | { type: 'script'; provider: string; html: string; script: string }
/** How to load the provider's own embed (built from the URL and post id, never from `html`); null when there is none. */
export declare function embedOriginal(value: EmbedValue | string | null | undefined): EmbedOriginal | null

export interface EmbedCard {
  url: string
  provider: string
  providerName: string
  kind: EmbedKind | 'link'
  title: string
  text: string
  authorName: string
  authorHandle: string
  authorUrl: string
  publishedAt: string
  thumbnailUrl: string
  /** Pixels, or null when the provider gave no size. */
  thumbnailWidth: number | null
  thumbnailHeight: number | null
  original: EmbedOriginal | null
}
/** The card fields of a value, cleaned (plain text; http(s) URLs or ''); null without a URL. */
export declare function embedCard(value: EmbedValue | null | undefined): EmbedCard | null
/**
 * The thumbnail to show, or '': nothing unless asked. `true` gives the provider's URL; a function maps it to your proxy
 * (an absolute http(s) URL or a root-relative path) and is only called when there is a thumbnail.
 */
export declare function embedThumbnailSrc(card: Pick<EmbedCard, 'thumbnailUrl'> | null | undefined, option: boolean | ((url: string) => string) | undefined): string

export interface EmbedLabels {
  /** The button that loads the original ("Show the Instagram post"). */
  load: (providerName: string) => string
  /** The line under the button (what loading shares with the provider). */
  notice: (providerName: string) => string
  /** The link to the original ("Open on Instagram"). */
  open: (providerName: string) => string
}
export interface EmbedCardOptions {
  /** Add the "load the original" button (default: true when the provider has an original embed). */
  consent?: boolean
  /** Show the thumbnail: true loads it from the provider; a function maps it to your own (proxied) URL. Default false. */
  thumbnail?: boolean | ((url: string) => string)
  /** Locale for the date (default: the runtime's). */
  locale?: string
  labels?: Partial<EmbedLabels>
}
/** A privacy-friendly card as HTML (`<figure class="separe-embed" data-separe-embed …>`). */
export declare function embedCardHTML(value: EmbedValue | null | undefined, options?: EmbedCardOptions): string

/** Puts the original embed into a container (an iframe, or the provider's markup and script). */
export declare function mountEmbedOriginal(container: Element, value: EmbedValue | string): boolean
/** Click-to-load for every `embedCardHTML()` card under `root` (default: document). Returns a cleanup function. */
export declare function enableEmbedConsent(options?: { root?: ParentNode & EventTarget; remember?: boolean }): () => void
export declare function hasEmbedConsent(provider: string): boolean
export declare function rememberEmbedConsent(provider: string): void
/** Forget remembered consent for one provider, or for all of them. */
export declare function forgetEmbedConsent(provider?: string): void
