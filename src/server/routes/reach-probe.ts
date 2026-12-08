// TES-399 (0.79): POST /v1/reach-probe, the reachability probe this server can offer to other Separe servers (their
// Check from outside, Server admin › Site address). The module reach_probe (instance-only, off by default) switches it on; the
// route gate in src/server/http.ts answers 404 module_disabled while it is off. The work is src/lib/reach-probe.ts,
// the same module the website's /api/reach runs: public addresses only, port 80 and one redirect to the same check
// path over HTTPS, 5 s, the body never returned, nothing logged or stored, a rate limit per client network and host.
// Anyone may call it (no credentials are read or needed): it is a service to the internet, like the website's probe.
import type { Http } from './shared.ts'
import type { App } from '../context.ts'
import { clientIp } from '../../identity/request.ts'
import { createProbeLimits, handleReachProbe, type ProbeDeps, type ProbeLimits } from '../../lib/reach-probe.ts'

const LIMITS = new WeakMap<App, ProbeLimits>()
/** Tests only: where the probe's connections go (a local server stands in for a public address). */
export const reachProbeTestDeps = new WeakMap<App, ProbeDeps>()

export function registerReachProbe(http: Http, app: App) {
  http.post('/v1/reach-probe', async (c) => {
    let limits = LIMITS.get(app)
    if (!limits) { limits = createProbeLimits(); LIMITS.set(app, limits) }
    return handleReachProbe(c.req.raw, { clientIp: clientIp(c), limits, deps: reachProbeTestDeps.get(app) })
  })
}
