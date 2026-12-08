// Webhook receiver for Next.js App Router: verifies `separe-signature` (§12) and revalidates cache tags.
//   app/api/revalidate/route.ts:  export { POST } from 'separe/next/revalidate'
// `next/cache` is imported lazily inside the handler so this module also loads outside Next.

import { readWebhook } from '../webhooks.js'

/**
 * `createRevalidateHandler({ secret, tags? })` → `POST(request)`. Revalidates `separe:<projectId>:type:<_type>`,
 * `separe:<projectId>:doc:<_id>`, `separe:<projectId>:untyped` and whatever `tags(body)` returns. The project id comes
 * from `projectId`, else the delivery's `separe-project-id` header. `revalidateTag` can be injected (tests, custom caches).
 */
export function createRevalidateHandler({ secret, tags, tagPrefix, projectId, revalidateTag, toleranceSec = 300 } = {}) {
  return async function POST(request) {
    const hook = await readWebhook(request, { secret, tags, tagPrefix, projectId, toleranceSec })
    if (!hook.ok) return hook.response
    const out = hook.tags
    const revalidate = revalidateTag || (await import('next/cache')).revalidateTag
    for (const t of out) await revalidate(t, 'max')
    return Response.json({ revalidated: out })
  }
}

/** Ready-made route handler that reads `SEPARE_WEBHOOK_SECRET` from the environment at request time. */
export const POST = createRevalidateHandler({
  secret: () => (typeof process !== 'undefined' ? process.env.SEPARE_WEBHOOK_SECRET : undefined),
})
