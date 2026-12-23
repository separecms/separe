// TES-399 (0.79): POST /v1/reach-probe, the reachability probe this server can offer to other Separe servers (their
// Check from outside, Server admin › Site address). The instance setting serve_probe (set over the API; Server admin › Site address turns it off; off by
// default; src/setup/reach-check.ts) switches it on; while it is off the route answers 404 probe_not_served. The work is src/lib/reach-probe.ts,
// the same module the website's /api/reach runs: public addresses only, port 80 and one redirect to the same check
// path over HTTPS, 5 s, the body never returned, nothing logged or stored, a rate limit per client network and host.
// Anyone may call it (no credentials are read or needed): it is a service to the internet, like the website's probe.
import type { Http } from './shared.ts'
import type { App } from '../context.ts'
import { clientIp } from '../../identity/request.ts'
import { createProbeLimits, handleReachProbe, type ProbeDeps, type ProbeLimits } from '../../lib/reach-probe.ts'
import { serveProbeView } from '../../setup/reach-check.ts'
import { SepareError } from '../../lib/errors.ts'

const LIMITS = new WeakMap<App, ProbeLimits>()
/** Tests only: where the probe's connections go (a local server stands in for a public address). */
export const reachProbeTestDeps = new WeakMap<App, ProbeDeps>()

export function registerReachProbe(http: Http, app: App) {
  http.post('/v1/reach-probe', { fromAnywhere: true }, async (c) => {
    if (!serveProbeView(app).enabled) throw new SepareError(404, 'probe_not_served', 'This server does not answer reachability checks for other servers', {
      hint: 'Use the default probe (https://separe.dev/api/reach/) or another server\'s. An instance admin of this server turns it on with PUT /v1/instance/site-address/serve-probe { "enabled": true }' })
    let limits = LIMITS.get(app)
    if (!limits) { limits = createProbeLimits(); LIMITS.set(app, limits) }
    return handleReachProbe(c.req.raw, { clientIp: clientIp(c), limits, deps: reachProbeTestDeps.get(app) })
  })
}
