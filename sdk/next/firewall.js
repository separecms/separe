// WS-W (TES-264): `withSepareFirewall` for Next.js `proxy.ts` (Next 16) / `middleware.ts` (Next 15). Zero dependencies;
// `next/server` is imported lazily, and only when no handler is wrapped. TES-332: the engine around the rules
// (snapshot fetch, ETag revalidation, fallback snapshot, reports) is shared with the other frameworks in
// sdk/firewall/site.js.

import { createSiteFirewall, firewallDecision, compileSnapshot, defaultClientIp, defaultCountry } from '../firewall/site.js'

/**
 * Wrap a proxy (or use it alone):
 *
 *   export const proxy = withSepareFirewall(createSepareProxy({ config: routing }), {
 *     apiUrl: process.env.SEPARE_URL, projectId: process.env.SEPARE_PROJECT_ID, token: process.env.SEPARE_READ_TOKEN,
 *   })
 *
 * Options: `snapshot` (static, instead of apiUrl/projectId/token), `fallbackSnapshot` (a bundled snapshot from
 * `separe firewall pull`: used from the first request until the CMS answers, and whenever it is unreachable),
 * `revalidate` (seconds, default 60), `timeoutMs` for the first fetch (default 1500; without a fallback the firewall
 * fails open until a snapshot arrives), `report` (default true),
 * `reportInterval` (seconds, default 30), `getIp`, `getCountry`, `skip(pathname)`, `onDecision(decision, request)`,
 * `blockedResponse(decision, request)`, `fetch`.
 */
export function withSepareFirewall(handlerOrOptions, maybeOptions) {
  const handler = typeof handlerOrOptions === 'function' ? handlerOrOptions : null
  const o = (handler ? maybeOptions : handlerOrOptions) || {}
  const fw = createSiteFirewall({ ...o, name: 'withSepareFirewall', noStore: true, skip: (p) => p.startsWith('/_next/static/') || !!(o.skip && o.skip(p)) })
  return async function separeFirewall(request, event) {
    const blocked = await fw.check(request, { waitUntil: event && typeof event.waitUntil === 'function' ? (p) => event.waitUntil(p) : undefined })
    if (blocked) return blocked
    if (handler) return handler(request, event)
    const { NextResponse } = await import('next/server')
    return NextResponse.next()
  }
}
