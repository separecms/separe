// The data-access module: the Separe HTTP API, with Next.js cache tags, draft mode and live updates.
import { createClient, type SepareQueries, type TypedQuery } from 'separe'
import { defineLive } from 'separe/next/live'
import { createImageUrlBuilder } from 'separe/image'
import { fileAssetUrl } from 'separe/video'

export const projectId = process.env.SEPARE_PROJECT_ID ?? 'local'
export const dataset = process.env.SEPARE_DATASET ?? 'production'
export const apiHost = process.env.SEPARE_URL ?? 'http://localhost:4400'

/** A cache tag of this project (`separe:<projectId>:<rest>`, e.g. `routes`, `type:topic`), as the query API names them. */
export const cacheTag = (rest: string) => `separe:${projectId}:${rest}`

/** The Studio (the CMS URL); clicking an outlined element in draft mode opens it there. */
export const studioUrl = process.env.SEPARE_STUDIO_URL ?? apiHost

// Visual editing: stega marks every prose string with its source field, so the overlay can outline it and open the
// field in the Studio. It only applies in draft mode (never to published pages); stegaClean() strips it.
// Request tags: every request is tagged `website.<page>` (`requestTagPrefix`), so Analytics shows which page made it
// (filter `tag=website.blog*`, or Analytics › Requests grouped by Tag).
export const client = createClient({ apiHost, projectId, dataset, apiVersion: '2026-11-01', useCdn: true, stega: { enabled: true, studioUrl }, requestTagPrefix: 'website' })

// Like next-sanity's defineLive: cached queries, the dictionary, the route helpers and <SepareLive/>. The server token
// reads drafts and releases in draft mode; the browser token (content:read only) reaches the browser in draft mode only.
const hosted = defineLive({ client, serverToken: process.env.SEPARE_READ_TOKEN, browserToken: process.env.SEPARE_BROWSER_TOKEN })

/**
 * Live content (app/[site]/[lang]/layout.tsx): published changes revalidate the matching cache tags and refresh the
 * page; in draft mode, draft edits in the Studio refresh the preview.
 */
export const SepareLive = hosted.SepareLive

/** `requestTag`: the page or part that asks (`blog.list`), sent as `website.blog.list`. */
type FetchOptions<Q extends string = string> = { query: Q; params?: Record<string, unknown>; tags?: string[]; revalidate?: number; requestTag?: string }

/** A query from defineQuery() (lib/queries.ts) returns the type `npm run typegen` inferred for it (lib/separe.types.ts). */
export async function fetchContent<Q extends TypedQuery>(opts: FetchOptions<Q>): Promise<SepareQueries[Q]>
export async function fetchContent<T>(opts: FetchOptions): Promise<T>
export async function fetchContent<T>(opts: FetchOptions): Promise<T> {
  return hosted.separeFetch<T>(opts)
}

/** True inside a request in draft mode (the Studio's preview). */
export const isDraftMode = () => hosted.isDraftMode()

/**
 * Route helpers: `resolveRoute`, `separeStaticParams`, `separeSitemap`. They ask the CMS resolver (cached with the
 * `separe:<projectId>:routes` tag).
 */
export async function routes() {
  return hosted
}

/**
 * UI strings (Content › Dictionary): `const { t } = await dictionary(lang)`; `t('nav.contact')`, read from the CMS
 * dictionary (cached with the `separe:<projectId>:dictionary` tag).
 */
export async function dictionary(lang: string) {
  return hosted.getDictionary(lang, { requestTag: 'layout.dictionary' })
}

const imageConfig = { apiHost, projectId, dataset }
/** Image URLs with the editor's crop and hotspot: `urlFor(image).width(800).height(450).fit('crop').url()`. */
export const urlFor = createImageUrlBuilder(imageConfig).image

/** <Video> options (separe/react): uploaded files and tracks resolve from their asset ids, posters through the image builder. */
export const videoOptions = { apiHost, projectId, dataset }

/** The download URL of a file field (a PDF, a price list): `fileUrl(doc.brochure.asset)`. */
export const fileUrl = (asset: Parameters<typeof fileAssetUrl>[0]) => fileAssetUrl(asset, videoOptions)
