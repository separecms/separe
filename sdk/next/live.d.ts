import type { SepareClient, LiveChangeEvent, Perspective } from '../index.js'
import type { LiveEventProof } from './live-core.js'
import type { SepareFetchHelpers, DraftModeFn } from './index.js'
import type { MissingKeyReporter } from '../i18n.js'

export interface SepareLiveProps {
  apiHost: string
  /** TES-417: listen on the project host (`createClient({ useProjectHostname })`); defineLive passes the client's value. */
  useProjectHostname?: boolean
  projectId: string
  dataset: string
  apiVersion?: string
  /** Listen to draft changes too (needs `token` with content:read). */
  includeDrafts?: boolean
  /** Read token for draft events. It is visible in the browser: use a read-only token, and only in draft mode. */
  token?: string
  /** Replaces the `separe:<projectId>` part of the tags, as in `defineLive({ tagPrefix })` (default: none). */
  tagPrefix?: string
  /** TES-361: the client's `requestTagPrefix` (the live stream is tagged `<prefix>.next-live`); defineLive passes it. */
  requestTagPrefix?: string
  /** Server action that expires cache tags (default with defineLive: `revalidateSepareTags`). TES-283: the second argument carries the signed events behind the tags. */
  revalidate?: (tags: string[], proof?: { events: LiveEventProof[] }) => Promise<unknown>
  /** Call `router.refresh()` after a change (default true). */
  refresh?: boolean
  /** Merge changes arriving within this many ms (default 150). */
  debounceMs?: number
  onChange?: (event: LiveChangeEvent) => void
  onError?: (error: unknown) => void
}
/** The client component (renders nothing). */
export declare function SepareLiveClient(props: SepareLiveProps): null

/** Like next-sanity's `defineLive` options. */
export interface DefineLiveOptions {
  client: SepareClient
  /**
   * Server-only token with `content:read`: drafts and releases in draft mode, and the published queries of `separeFetch`
   * outside it, with `visibility: 'public'` (the server answers with the public view, so nothing private reaches a public page;
   * anonymous queries share a time budget per address). Never expose it to the browser.
   */
  serverToken?: string
  /** Read token sent to the browser in draft mode only, so draft edits refresh the preview. Use a token with content:read and nothing else. */
  browserToken?: string
  /** Default revalidate: seconds, `0` for no caching, or `false`/undefined to cache until a tag is revalidated. */
  revalidate?: number | false
  /**
   * Replaces the `separe:<projectId>` part of the cache tags. Default: none, so tags are `separe:<projectId>`,
   * `separe:<projectId>:type:<type>`, … for the client's project. Must match the revalidate handler.
   */
  tagPrefix?: string
  /** Override for `draftMode` from `next/headers` (tests). */
  draftMode?: DraftModeFn
  /** TES-009: the draft-mode perspective (default: the `separe-preview-perspective` cookie the enable route sets, else `drafts`). */
  perspective?: () => Promise<Perspective>
  /** WS-I 0.15: register keys `t()` from `getDictionary()` cannot find (a `createMissingKeyReporter({ enabled, client, token })`). */
  missingKeys?: MissingKeyReporter | null
}
/**
 * `export const { separeFetch, SepareLive } = defineLive({ client, serverToken, browserToken })`: cached queries
 * (`separeFetch`), the UI dictionary, the route helpers and the live component, bound to one client.
 */
export declare function defineLive(options: DefineLiveOptions): SepareFetchHelpers & {
  /** Server component: put it once in the root layout. Props override the defaults. */
  SepareLive(props?: Partial<SepareLiveProps>): Promise<any> // a React element (react stays a peer of the app)
}

/**
 * Server action: expire `separe:<projectId>…` cache tags (at most 64; tags under `SEPARE_LIVE_TAG_PREFIX` instead when set). TES-283: with `SEPARE_LIVE_SECRET` (or
 * `SEPARE_PREVIEW_SECRET`) set, it expires the tags of the validly signed events in `proof.events` (each once per
 * process); `rejected` counts requested tags no event proves. Without a secret (or `SEPARE_LIVE_SECRET=off`) it expires
 * the requested tags, throttled to 20 calls per second per process.
 */
export declare function revalidateSepareTags(tags: string[], proof?: { events: LiveEventProof[] }): Promise<{ revalidated: string[]; throttled?: boolean; rejected?: number }>
export { verifiedLiveTags } from './live-core.js'
export type { LiveEventProof } from '../live.js'
