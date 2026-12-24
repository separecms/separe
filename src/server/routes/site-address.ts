// TES-396 (0.42): the site address (src/setup/site-address.ts) and the first-run wizard's progress (src/setup/wizard.ts).
// Instance admins only. The infrastructure endpoints (the TLS ask endpoint, the check token, the redirect from the
// previous address) are middleware in src/server/http.ts, before authentication.
// MCP: get_instance_status (reads), call_api on these routes. CLI: separe instance (address, base-domain).
// Site address guard: changing the address, the base domain or ending the redirect early asks a signed-in person for
// a step-up confirmation (TES-537: src/auth/step-up.ts, the Studio's StepUpDialog); agents with confirm: true need none.
import type { Http, Helpers } from './shared.ts'
import { requireStepUp } from '../../auth/step-up.ts' // TES-537: one confirmation for every sensitive change
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { changeSiteAddress, checkSiteAddress, createHandoff, endGracePeriod, normalizeSiteAddress, siteAddressView as addressView } from '../../setup/site-address.ts'
import { baseDomainView, normalizeBaseDomain, setBaseDomain } from '../../setup/project-hosts.ts' // TES-417
import { updateWizard, wizardActive, wizardView } from '../../setup/wizard.ts'
import { checkFromOutside, normalizeProbeUrl, reachProbeView, serveProbeView, setReachProbe, setServeProbe } from '../../setup/reach-check.ts' // TES-399

const flag = (v: unknown, name: string): boolean => {
  if (v === undefined || v === null) return false
  if (typeof v !== 'boolean') throw new SepareError(400, 'bad_request', `${name} must be true or false`)
  return v
}

export function registerSiteAddress(http: Http, app: App, h: Helpers) {
  // TES-417: the view carries the project hosts' base domain (projectHosts), shown next to the address; TES-399 the
  // probe of Check from outside (reachProbe); TES-888 whether this server is a probe for others (serveProbe).
  const siteAddressView = (a: App) => ({ ...addressView(a), projectHosts: baseDomainView(a), reachProbe: reachProbeView(a), serveProbe: serveProbeView(a) })
  http.get('/v1/instance/site-address', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(siteAddressView(app))
  })

  // DNS and the token round-trip for an address, without changing anything (allowed while the address is locked).
  http.post('/v1/instance/site-address/check', async (c) => {
    h.instanceAdmin(c)
    const b = await h.body<{ url?: unknown }>(c)
    return c.json(await checkSiteAddress(app, b.url as string))
  })

  // TES-399: Check from outside, on request only. The probe (the reachProbe URL) fetches the check token from the
  // internet over IPv4 and IPv6; the address defaults to the current one.
  http.post('/v1/instance/site-address/check-outside', async (c) => {
    h.instanceAdmin(c)
    const b = await h.body<{ url?: unknown }>(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await checkFromOutside(app, b.url))
  })

  // TES-399: the probe URL ("" turns Check from outside off, "default" or null the default). A change asks a person
  // for the step-up confirmation, like the site address; agents pass confirm: true (MCP call_api).
  http.put('/v1/instance/site-address/reach-probe', async (c) => {
    const me = h.instanceAdmin(c)
    const b = await h.body<Record<string, unknown>>(c)
    if (!('url' in b)) throw new SepareError(422, 'invalid_reach_probe', 'url is required: a probe URL, "default", or "" to turn Check from outside off', { hint: 'For example { "url": "https://separe.dev/api/reach/" }' })
    if (normalizeProbeUrl(app, b.url) !== reachProbeView(app).url) await requireStepUp(c, app, h, me, b, { agents: 'allow' }) // site address guard
    const r = setReachProbe(app, b.url, me.id)
    if (r.changed) app.activity.record({ action: 'instance.reach_probe_changed', actor: c.get('principal'), target: { type: 'instance', id: 'site_address' }, details: { from: r.from || null, to: r.to || null } })
    return c.json({ ...r, siteAddress: siteAddressView(app) })
  })

  // TES-888: whether this server answers POST /v1/reach-probe for other Separe servers (their Check from outside). A
  // public endpoint of this server: agents' changes wait for a person (src/auth/agent-boundaries.ts).
  http.put('/v1/instance/site-address/serve-probe', async (c) => {
    const me = h.instanceAdmin(c)
    const b = await h.body<Record<string, unknown>>(c)
    if (typeof b.enabled !== 'boolean') throw new SepareError(400, 'bad_request', 'enabled must be true or false', { hint: 'Send { "enabled": true } to answer other servers\' checks from outside, { "enabled": false } to stop' })
    const r = setServeProbe(app, b.enabled, me.id)
    if (r.changed) app.activity.record({ action: 'instance.serve_probe_changed', actor: c.get('principal'), target: { type: 'instance', id: 'site_address' }, details: { enabled: b.enabled } })
    return c.json({ ...r, siteAddress: siteAddressView(app) })
  })

  http.put('/v1/instance/site-address', { dryRun: true }, async (c) => {
    const me = h.instanceAdmin(c)
    const b = await h.body<Record<string, unknown>>(c)
    if (b.graceDays !== undefined && typeof b.graceDays !== 'number') throw new SepareError(422, 'invalid_site_address', 'graceDays must be a number of days', { hint: 'For example { "graceDays": 30 }' })
    const dryRun = flag(b.dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    // Site address guard: a real change asks for the password; a dry run, a locked address and the same address again
    // do not (changeSiteAddress refuses or returns changed: false). An invalid address is refused first, before a code
    // is used.
    if (!dryRun && !addressView(app).locked && normalizeSiteAddress(b.url) !== app.config.publicUrl) await requireStepUp(c, app, h, me, b, { wizard: true, agents: 'allow' })
    const r = await changeSiteAddress(app, b.url, {
      dryRun, graceDays: b.graceDays as number | undefined, skipChecks: flag(b.skipChecks, 'skipChecks'), skipCertificate: flag(b.skipCertificate, 'skipCertificate'), by: me.id,
    })
    let handoff: ReturnType<typeof createHandoff> | null = null
    if (r.changed) {
      // The wizard's step is done here: after the switch the browser's old address only redirects.
      if (wizardActive(app)) updateWizard(app, { steps: { site: 'done' } })
      app.activity.record({ action: 'instance.site_address_changed', actor: c.get('principal'), target: { type: 'instance', id: 'site_address' },
        details: { from: r.from, to: r.to, graceDays: r.graceDays, checks: r.checks ? 'passed' : 'skipped', certificate: r.certificate ? r.certificate.issuer : 'skipped', assetsRewritten: r.assets?.rewritten ?? 0 } })
      // TES-398: a person signed in with a browser session keeps it on the new address (a one-time ticket). Tokens,
      // agents and OAuth connections get none: they do not sign in with a browser.
      const session = c.get('session')
      if (session) handoff = createHandoff(app, { userId: me.id, to: r.to, remember: !!session.remember, origin: { ...(session.sso ? { ssoConnectionId: session.sso.connectionId, ssoAt: session.sso.at } : {}), secondFactor: !!session.secondFactorAt } })
    }
    c.header('Cache-Control', 'private, no-store')
    return c.json({ ...r, siteAddress: siteAddressView(app), handoff })
  })

  // TES-417 (0.44): the base domain of project hosts (<projectId>.<base>/v1/…). null turns them off. The wildcard DNS
  // lookup is reported (check, warnings) but does not block: the record may come later.
  http.put('/v1/instance/site-address/base-domain', { dryRun: true }, async (c) => {
    const me = h.instanceAdmin(c)
    const b = await h.body<Record<string, unknown>>(c)
    if (!('baseDomain' in b)) throw new SepareError(422, 'invalid_base_domain', 'baseDomain is required: a domain such as api.example.com, or null to turn project hosts off', { hint: 'For example { "baseDomain": "api.example.com", "dryRun": true }' })
    const dryRun = flag(b.dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    const off = b.baseDomain === null || b.baseDomain === '' || b.baseDomain === 'off'
    if (!dryRun && (off ? null : normalizeBaseDomain(b.baseDomain)) !== (app.config.baseDomain ?? null)) await requireStepUp(c, app, h, me, b, { agents: 'allow' }) // site address guard
    const r = await setBaseDomain(app, b.baseDomain, { dryRun, by: me.id })
    if (r.changed) app.activity.record({ action: 'instance.base_domain_changed', actor: c.get('principal'), target: { type: 'instance', id: 'base_domain' }, details: { from: r.from, to: r.to, wildcard: r.check?.wildcard ?? null } })
    return c.json({ ...r, siteAddress: siteAddressView(app) })
  })

  // Stop redirecting the previous address now (instead of at the end of the grace period).
  http.delete('/v1/instance/site-address/previous', async (c) => {
    const me = h.instanceAdmin(c)
    const before = siteAddressView(app).previous
    if (before) await requireStepUp(c, app, h, me, await h.body<Record<string, unknown>>(c), { agents: 'allow' }) // Site address guard: { currentPassword?, code? } or a confirmed session
    endGracePeriod(app)
    if (before) app.activity.record({ action: 'instance.site_address_redirect_ended', actor: c.get('principal'), target: { type: 'instance', id: 'site_address' }, details: { previous: before.url } })
    return c.json(siteAddressView(app))
  })

  // TES-517 (B15): the wizard's state (one server step, the site address) and the server's Getting started checklist
  // (site address, email, first project, backups), computed from real state. `dismissed` hides the checklist card for
  // the person who asks; agents read the same answer with get_instance_status { part: "setup" }.
  http.get('/v1/instance/setup', (c) => {
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(wizardView(app, me.id))
  })
  http.patch('/v1/instance/setup', async (c) => {
    const me = h.instanceAdmin(c)
    return c.json(updateWizard(app, await h.body<Record<string, unknown>>(c), c.get('principal').kind === 'user' ? me.id : null))
  })
}
