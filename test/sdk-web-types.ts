// TES-293/294/295: compile-time checks of the framework-neutral SDK exports (run by `npm run typecheck`).
import { createClient, type Perspective } from 'separe'
import { readWebhook, verifySepareSignature, webhookTags, type WebhookResult } from 'separe/webhooks'
import { createRevalidateHandler } from 'separe/next/revalidate'
import { enableDraftMode, disableDraftMode, readDraftMode, safeRedirect, type DraftState } from 'separe/preview'
import { startLive, liveTagsFor, createQueryCache } from 'separe/live'
import { defineLive } from 'separe/next/live'
import { defineEnableDraftMode, defineDisableDraftMode } from 'separe/next'
import { createSiteFirewall, type SiteFirewall } from 'separe/firewall/site' // TES-332

const client = createClient({ apiHost: 'http://cms.test', projectId: 'p', dataset: 'production' })

export async function checks(request: Request) {
  const hook: WebhookResult = await readWebhook(request, process.env.SEPARE_WEBHOOK_SECRET)
  if (hook.ok) { const tags: string[] = hook.tags; void tags } else { const res: Response = hook.response; void res }
  await readWebhook(request, { secret: () => 's', tagPrefix: 'site', tags: (b) => [String(b.slug)] })
  await readWebhook(request, { secret: 's', projectId: 'p1' })
  const ok: boolean = await verifySepareSignature('{}', request.headers.get('separe-signature'), 's')
  void createRevalidateHandler
  void ok; void webhookTags({ _type: 'post' }, 'separe:p1')

  const on: Response = await enableDraftMode(request, { secret: 's', projectId: 'p', dataset: 'production' })
  const off: Response = await disableDraftMode(request, { fallback: '/' })
  const draft: DraftState = await readDraftMode(request, 's')
  await readDraftMode({ headers: new Headers() }, { secret: undefined })
  // The draft perspective (a release stack such as `<id>,drafts`) goes to fetch as is.
  const p: Perspective = draft.perspective
  const stack: Perspective = 'rSpring,drafts'
  await client.fetch('*[_type == "post"]', {}, { perspective: p })
  void on; void off; void stack; void safeRedirect('/x')

  const cache = createQueryCache({ max: 100, maxAge: 60 })
  const posts = await cache.fetch<{ title: string }[]>(client, '*[_type == "post"]{title}', {}, { tags: ['posts'] })
  const n: number = cache.invalidate(liveTagsFor({ type: 'change', tags: [] }))
  const stop: () => void = startLive({ client, revalidate: (tags) => cache.invalidate(tags), onError: console.error })
  void posts; void n; stop()

  // next-sanity names (0.17): defineLive({ client, serverToken, browserToken }), defineEnableDraftMode({ client, secret }).
  const { separeFetch, SepareLive, resolveRoute, isDraftMode } = defineLive({ client, serverToken: 'r', browserToken: 'b' })
  const enable: { GET(r: Request): Promise<Response>; POST(r: Request): Promise<Response> } = defineEnableDraftMode({ client, secret: process.env.SEPARE_PREVIEW_SECRET })
  const disable = defineDisableDraftMode({ redirectTo: '/' })
  // @ts-expect-error readToken was renamed to serverToken
  defineLive({ client, readToken: 'r' })
  void separeFetch; void SepareLive; void resolveRoute; void isDraftMode; void enable; void disable.GET

  // TES-332: the framework-agnostic website firewall (separe/firewall/site).
  const firewall: SiteFirewall = createSiteFirewall({ apiUrl: 'https://cms.test', projectId: 'p', token: 't' })
  const blocked: Response | null = await firewall.check(request, { ip: '203.0.113.1', country: 'DE', waitUntil: (p) => { void p } })
  void blocked
}
