// TES-008: data fetching and live content for the Next App Router, like next-sanity's `defineLive`.
//
//   // lib/separe.ts
//   export const { separeFetch, SepareLive } = defineLive({ client, serverToken, browserToken })
//   // app/layout.tsx
//   <body>{children}<SepareLive /></body>
//
// `SepareLive` (from defineLive) is a server component: it renders the client <SepareLive/> with the project's
// coordinates, the draft-mode flag and, only in draft mode, the browser token that may read draft events.
import { createElement } from 'react'
import { SepareLive as SepareLiveClient } from './live-client.js'
import { revalidateSepareTags } from './live-actions.js'
import { createFetchHelpers, liveProps } from './fetch.js'

export { SepareLive as SepareLiveClient } from './live-client.js'
export { revalidateSepareTags } from './live-actions.js'
export { verifiedLiveTags } from './live-core.js' // startLive, liveTagsFor and proofOf are separe/live

/**
 * `defineLive({ client, serverToken, browserToken })` → `{ separeFetch, getDictionary, isDraftMode, resolveRoute,
 * separeStaticParams, separeSitemap, SepareLive }`. `serverToken` (content:read, server only) reads drafts in draft
 * mode and the published queries outside it (TES-601); `browserToken` (content:read and nothing else) reaches the browser in draft mode only, for draft live events.
 */
export function defineLive({ client, serverToken, browserToken, revalidate, tagPrefix, draftMode, perspective, missingKeys } = {}) {
  if (!client) throw new Error('defineLive: `client` is required')
  const base = createFetchHelpers({ client, serverToken, revalidate, tagPrefix, draftMode, perspective, missingKeys })

  async function SepareLive(props = {}) {
    const draft = await base.isDraftMode()
    return createElement(SepareLiveClient, { ...liveProps(client.config(), { draft, browserToken, tagPrefix }), revalidate: revalidateSepareTags, ...props })
  }

  return { ...base, SepareLive }
}
