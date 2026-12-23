// TES-993: Server admin › Security › Allowed addresses. Instance admins in the Studio; agents and tokens are refused,
// reads included (src/auth/agent-boundaries.ts).
//
//   GET   /v1/instance/allowed-addresses        the switches, the list, the caller's own address and what is wrong with it
//   PATCH /v1/instance/allowed-addresses        { enabled?, credentials?, entries?, revision?, dryRun? } under the lock-out guard
//   POST  /v1/instance/allowed-addresses/test   { address }: is it on the list, and which entry lets it in?
//
// The logic is in src/auth/allowed-addresses.ts. Recovery on the server: separe-server instance off allowed_addresses.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { dryRunOf, noStore, type Env, type Helpers, type Http } from './shared.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { formatIp, parseIp } from '../../../sdk/firewall.js'
import { clientIp } from '../../identity/request.ts'
import { requireStepUp } from '../../auth/step-up.ts'
import { ADDRESS_LIMITS, ALLOWED_ADDRESSES_RECOVERY, adminsShutOut, allowedAddresses, assertNoLockout, checkEntries, clientAddressProblem, diffOf, matchingEntry, preview, setAllowedAddresses, suggestedAddress,
  type AddressChange } from '../../auth/allowed-addresses.ts'

export function registerAllowedAddresses(http: Http, app: App, h: Helpers) {
  const r = http.scope({ base: '/v1/instance/allowed-addresses' })
  const person = (id: string | null) => { const u = id && id !== 'cli' ? app.admin.userById(id) : null; return u ? { id: u.id, name: u.name || u.email } : id ? { id, name: id === 'cli' ? 'The command line' : 'A former member' } : null }
  const view = (c: Context<Env>) => {
    const s = allowedAddresses(app)
    const address = clientIp(c)
    return {
      enabled: s.enabled, credentials: s.credentials, revision: s.revision, updatedAt: s.updatedAt, updatedBy: person(s.updatedBy),
      entries: s.entries.map((e) => ({ address: e.address, note: e.note, addedAt: e.addedAt, addedBy: person(e.addedBy) })),
      you: { address, entry: matchingEntry(s.entries, address)?.address ?? null, suggestion: suggestedAddress(address), problem: clientAddressProblem(app, c) },
      recovery: ALLOWED_ADDRESSES_RECOVERY, limits: ADDRESS_LIMITS,
    }
  }
  const flag = (b: Record<string, unknown>, k: 'enabled' | 'credentials') => {
    if (b[k] !== undefined && typeof b[k] !== 'boolean') throw badRequest(`${k} must be true or false`, { path: k })
    return b[k] as boolean | undefined
  }

  r.get('/', (c) => { h.instanceAdmin(c); noStore(c); return c.json(view(c)) })

  r.patch('/', { dryRun: true }, async (c) => {
    const me = h.instanceAdmin(c)
    noStore(c)
    const { dry, rest: b } = dryRunOf(c, await h.body(c))
    const now = allowedAddresses(app)
    const change: AddressChange = { enabled: flag(b, 'enabled'), credentials: flag(b, 'credentials'), ...(b.entries !== undefined ? { entries: checkEntries(b.entries, now.entries, me.id) } : {}) }
    if (b.revision !== undefined && b.revision !== now.revision) {
      throw new SepareError(409, 'allowed_addresses_changed', 'Somebody else changed the allowed addresses while you were editing', { details: { revision: now.revision }, hint: 'Load the list again, then make your change once more' })
    }
    const next = preview(now, change)
    assertNoLockout(app, c, next)
    const changed = diffOf(now, change)
    if (dry) return c.json({ ...view(c), dryRun: true, changed, shutOut: adminsShutOut(app, now, next, c.get('session')?.idHash) })
    // A list that is off guards nothing yet: only a change that is, was or becomes active asks for the confirmation.
    if ((now.enabled || next.enabled) && Object.keys(changed).length) await requireStepUp(c, app, h, me, b)
    setAllowedAddresses(app, change, { by: me.id, actor: c.get('principal') })
    return c.json({ ...view(c), changed })
  })

  r.post('/test', { whilePaused: true }, async (c) => {
    h.instanceAdmin(c)
    noStore(c)
    const b = await h.body(c)
    const ip = parseIp(typeof b.address === 'string' ? b.address.trim() : '')
    if (!ip) throw new SepareError(400, 'invalid_allowed_address', 'Enter one IP address to test', { details: { path: 'address' }, hint: 'Such as 203.0.113.7 or 2001:db8::7 (a range cannot be tested)' })
    const address = formatIp(ip)
    const entry = matchingEntry(allowedAddresses(app).entries, address)
    return c.json({ address, allowed: !!entry, entry })
  })
}
