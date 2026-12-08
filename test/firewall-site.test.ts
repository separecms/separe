// TES-332: the framework-agnostic website firewall (separe/firewall/site). One test per docs snippet
// (docs/self-hosting/firewall.md#other-frameworks): each runs the snippet's code against the framework's call shape,
// with minimal structural fakes instead of the framework.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSiteFirewall, type SiteFirewall, type SiteFirewallSnapshot } from '../sdk/firewall/site.js'

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
const snapshot: SiteFirewallSnapshot = { version: 'v1', mode: 'enforce', rules: [
  { id: 'office', action: 'allow', layer: 'site', match: { ip: ['192.0.2.0/24'] } },
  { id: 'bots', action: 'block', layer: 'site', match: { userAgent: ['GPTBot'] } },
  { id: 'bad-net', action: 'block', layer: 'site', match: { ip: ['198.51.100.0/24'] } },
  { id: 'kp', action: 'block', layer: 'site', match: { country: ['KP'] } },
  { id: 'posts', action: 'rate_limit', layer: 'site', match: { method: ['POST'] }, rateLimit: { requests: 1, windowSeconds: 60 } },
] }
const req = (ua = BROWSER, init: RequestInit = {}, path = '/blog') => new Request(`https://site.test${path}`, { ...init, headers: { 'user-agent': ua, ...(init.headers as Record<string, string> ?? {}) } })

/** A fake CMS: records reports and serves the snapshot. */
function cms() {
  const reports: any[] = []
  const fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/firewall/report')) { reports.push(JSON.parse(String(init?.body))); return new Response('{"ok":true}') }
    return Response.json(snapshot, { headers: { etag: '"v1"' } })
  }) as typeof globalThis.fetch
  return { reports, options: { apiUrl: 'https://cms.test', projectId: 'p1', token: 't', reportInterval: 0, fetch } }
}

test('createSiteFirewall: Response to block or rate limit, null to continue; ip and country from the caller; monitor passes', async () => {
  const fw = createSiteFirewall({ snapshot })
  assert.equal(await fw.check(req()), null)
  const blocked = await fw.check(req('Mozilla/5.0 (compatible; GPTBot/1.2)'))
  assert.equal(blocked?.status, 403); assert.equal(blocked?.headers.get('x-separe-firewall'), 'bots')
  assert.equal((await fw.check(req(), { ip: '198.51.100.7' }))?.status, 403) // the framework's client address
  assert.equal(await fw.check(req('GPTBot'), { ip: '192.0.2.5' }), null) // allow rules come first
  assert.equal((await fw.check(req(), { country: 'kp' }))?.status, 403)
  assert.equal(await fw.check(req(BROWSER, { method: 'POST' }), { ip: '203.0.113.1' }), null)
  const limited = await fw.check(req(BROWSER, { method: 'POST' }), { ip: '203.0.113.1' })
  assert.equal(limited?.status, 429); assert.ok(Number(limited?.headers.get('retry-after')) >= 1)
  // getIp overrides the context; skip leaves paths alone; blockedResponse replaces the answer.
  const custom = createSiteFirewall({ snapshot, getIp: () => '198.51.100.1', skip: (p) => p.startsWith('/assets/'), blockedResponse: (d) => new Response(d.ruleId, { status: 451 }) })
  assert.equal((await custom.check(req(), { ip: '203.0.113.1' }))?.status, 451)
  assert.equal(await custom.check(req(BROWSER, {}, '/assets/app.js')), null)
  // Monitor mode: nothing is blocked.
  assert.equal(await createSiteFirewall({ snapshot: { ...snapshot, mode: 'monitor' } }).check(req('GPTBot')), null)
  assert.throws(() => createSiteFirewall({}), /snapshot/)
})

test('Astro middleware snippet: onRequest(context, next), prerendered pages skipped', async () => {
  const { options } = cms()
  let firewall: SiteFirewall | undefined
  // The snippet (defineMiddleware returns its argument unchanged).
  const onRequest = async (context: { request: Request; clientAddress: string; isPrerendered: boolean }, next: () => Promise<Response>) => {
    if (context.isPrerendered) return next()
    firewall ??= createSiteFirewall(options)
    const blocked = await firewall.check(context.request, { ip: context.clientAddress })
    return blocked ?? next()
  }
  const next = async () => new Response('page')
  const context = (request: Request, ip: string, isPrerendered = false) => ({
    request, isPrerendered,
    get clientAddress() { if (isPrerendered) throw new Error('clientAddress is not available on prerendered pages'); return ip },
  })
  assert.equal((await onRequest(context(req(), '203.0.113.1'), next)).status, 200)
  assert.equal((await onRequest(context(req('GPTBot'), '203.0.113.1'), next)).status, 403)
  assert.equal((await onRequest(context(req(), '198.51.100.9'), next)).status, 403)
  assert.equal((await onRequest(context(req('GPTBot'), '', true), next)).status, 200)
})

test('SvelteKit handle snippet: handle({ event, resolve }), building skipped', async () => {
  const { options } = cms()
  let firewall: SiteFirewall | undefined
  let building = false
  type Event = { request: Request; getClientAddress(): string }
  const handle = async ({ event, resolve }: { event: Event; resolve: (e: Event) => Promise<Response> }) => {
    if (building) return resolve(event)
    firewall ??= createSiteFirewall(options)
    const blocked = await firewall.check(event.request, { ip: event.getClientAddress() })
    return blocked ?? resolve(event)
  }
  const resolve = async () => new Response('page')
  const event = (request: Request, ip = '203.0.113.2') => ({ request, getClientAddress: () => ip })
  assert.equal((await handle({ event: event(req()), resolve })).status, 200)
  assert.equal((await handle({ event: event(req('GPTBot')), resolve })).status, 403)
  assert.equal((await handle({ event: event(req(), '198.51.100.3'), resolve })).status, 403)
  building = true
  assert.equal((await handle({ event: event(req('GPTBot')), resolve })).status, 200)
})

test('Nuxt / Nitro server middleware snippet: (event) => Response | undefined', async () => {
  const { options } = cms()
  let firewall: SiteFirewall | undefined
  // Minimal stand-ins for h3 1's event, toWebRequest and getRequestIP, and Nuxt's runtime config.
  const useRuntimeConfig = (_e: unknown) => ({ separe: { url: options.apiUrl, projectId: options.projectId, readToken: options.token } })
  type H3Event = { node: { req: { method: string; url: string; headers: Record<string, string>; socket: { remoteAddress: string } } } }
  const toWebRequest = (e: H3Event) => new Request(`http://${e.node.req.headers.host}${e.node.req.url}`, { method: e.node.req.method, headers: e.node.req.headers })
  const getRequestIP = (e: H3Event, o: { xForwardedFor?: boolean } = {}) => (o.xForwardedFor && e.node.req.headers['x-forwarded-for']?.split(',')[0].trim()) || e.node.req.socket.remoteAddress
  const defineEventHandler = <T>(fn: (e: H3Event) => T) => fn
  const middleware = defineEventHandler(async (event) => {
    const { url, projectId, readToken } = useRuntimeConfig(event).separe
    firewall ??= createSiteFirewall({ ...options, apiUrl: url, projectId, token: readToken })
    const blocked = await firewall.check(toWebRequest(event), { ip: getRequestIP(event, { xForwardedFor: true }) })
    if (blocked) return blocked
  })
  const event = (ua: string, xff?: string): H3Event => ({ node: { req: { method: 'GET', url: '/blog?x=1', headers: { host: 'site.test', 'user-agent': ua, ...(xff ? { 'x-forwarded-for': xff } : {}) }, socket: { remoteAddress: '203.0.113.3' } } } })
  assert.equal(await middleware(event(BROWSER)), undefined) // undefined: Nitro goes on to the route
  assert.equal((await middleware(event('GPTBot')))?.status, 403)
  assert.equal((await middleware(event(BROWSER, '198.51.100.4, 10.0.0.1')))?.status, 403)
})

test('Cloudflare Worker snippet: fetch(request, env, ctx), reports through ctx.waitUntil, country from request.cf', async () => {
  const { options, reports } = cms()
  let firewall: SiteFirewall | undefined
  const origin = async () => new Response('origin')
  const worker = {
    async fetch(request: Request, env: { SEPARE_URL: string; SEPARE_PROJECT_ID: string; SEPARE_READ_TOKEN: string }, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
      firewall ??= createSiteFirewall({ ...options, apiUrl: env.SEPARE_URL, projectId: env.SEPARE_PROJECT_ID, token: env.SEPARE_READ_TOKEN })
      const blocked = await firewall.check(request, { ip: request.headers.get('cf-connecting-ip') ?? '', waitUntil: (p) => ctx.waitUntil(p) })
      return blocked ?? origin()
    },
  }
  const env = { SEPARE_URL: 'https://cms.test', SEPARE_PROJECT_ID: 'p1', SEPARE_READ_TOKEN: 't' }
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p) } }
  const cfReq = (ua: string, ip: string, country = 'DE') => Object.assign(req(ua, { headers: { 'cf-connecting-ip': ip } }), { cf: { country } })
  assert.equal(await (await worker.fetch(cfReq(BROWSER, '203.0.113.4'), env, ctx)).text(), 'origin')
  assert.equal((await worker.fetch(cfReq('GPTBot', '203.0.113.4'), env, ctx)).status, 403)
  assert.equal((await worker.fetch(cfReq(BROWSER, '198.51.100.5'), env, ctx)).status, 403)
  assert.equal((await worker.fetch(cfReq(BROWSER, '203.0.113.4', 'KP'), env, ctx)).status, 403)
  assert.ok(pending.length > 0, 'the counter report was handed to ctx.waitUntil')
  await Promise.all(pending)
  const counted = reports.flatMap((r) => r.counters).filter((c: any) => c.action === 'block').map((c: any) => c.ruleId).sort()
  assert.deepEqual(counted, ['bad-net', 'bots', 'kp'])
})
