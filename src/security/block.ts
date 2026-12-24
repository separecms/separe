// TES-767: blocking from Security › Sign-ins, Live traffic and Analytics, one path for people (the Block dialog), agents
// (TES-856: the Studio only, not agents) and the CLI (separe firewall block). A target is an address or a CIDR range; the scope
// is the instance or one project.
//
//   1h, 24h, 7d   a ban (src/firewall/index.ts): stops anonymous requests from the target until it ends; signed-in
//                 people keep working, so it never locks an admin out. Kept across restarts.
//   permanent     the target joins the `blocked-clients` block rule of the scope (an ip list), checked for lockouts like
//                 every rule change.
//   allow         the target joins the `allowed-clients` allow rule (it bypasses bans and every other rule).
//
// A preview (always returned; `dryRun` stops there) counts what the target did in the last 24 hours: events of the
// security log and requests of the analytics request log (where analytics keeps full addresses). A scope whose
// firewall is off (or in monitor mode) does not stop anything: the answer says so (`effective`), and `mode` on the
// request turns the scope's firewall on in that mode.
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { firewall, assertNoLockout, banKey, type ScopeKey } from '../firewall/index.ts'
import { applyFirewallPatch, type FirewallSettings } from '../firewall/settings.ts'
import { currentRequest } from '../identity/request.ts'
import { analytics } from '../analytics/index.ts'
import { cidrHexRange } from '../lib/ip-filter.ts'
import { blockTarget } from './client.ts'
import { securityLog } from './log.ts'

export const DURATIONS = { '1h': 3600, '24h': 86_400, '7d': 7 * 86_400, permanent: null } as const
export type Duration = keyof typeof DURATIONS
export const BLOCK_RULE = 'blocked-clients'
export const ALLOW_RULE = 'allowed-clients'

export interface BlockInput { target: string; scope: ScopeKey; duration: Duration; reason: string; mode: 'monitor' | 'enforce' | null; dryRun: boolean }

const bad = (message: string, field: string, hint: string) => new SepareError(400, 'invalid_block', message, { details: { field }, hint })

/** Validate a block, unblock or allow body. */
export function blockInput(app: App, b: Record<string, unknown>, o: { duration: boolean }): BlockInput {
  const target = blockTarget(b.target ?? b.ip)
  let scope: ScopeKey = '*'
  if (b.scope !== undefined && b.scope !== null && b.scope !== 'instance' && b.scope !== '*') {
    if (typeof b.scope !== 'string') throw bad('scope must be "instance" or a project id', 'scope', 'Pass scope: "instance" (every project) or the id of one project')
    if (!app.admin.project(b.scope)) throw new SepareError(404, 'project_not_found', `No project ${b.scope.slice(0, 40)}`, { hint: 'Pass scope: "instance" or the id of an existing project (GET /v1/projects)' })
    scope = b.scope
  }
  const duration = (b.duration ?? '24h') as Duration
  if (o.duration && !(duration in DURATIONS)) throw bad('duration must be 1h, 24h, 7d or permanent', 'duration', 'Bans end on their own (1h, 24h, 7d); permanent adds the target to the scope\'s blocked-clients rule')
  if (b.reason !== undefined && (typeof b.reason !== 'string' || b.reason.length > 200)) throw bad('reason must be a string of at most 200 characters', 'reason', 'Say why, for the next admin: "credential stuffing on sign-in"')
  if (b.mode !== undefined && b.mode !== null && b.mode !== 'monitor' && b.mode !== 'enforce') throw bad('mode must be monitor or enforce', 'mode', 'mode turns the scope\'s firewall on when it is off; leave it out to keep the current mode')
  return { target, scope, duration, reason: typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim() : 'Blocked from Security', mode: (b.mode as BlockInput['mode']) ?? null, dryRun: b.dryRun === true }
}

const settingsOf = (app: App, scope: ScopeKey) => (scope === '*' ? firewall(app).instanceSettings() : firewall(app).projectSettings(scope))

/** How long a block waits for the requests of its target (ms). */
const PREVIEW_MS = 5000

/** What the target did in the last 24 hours (security log; analytics requests where analytics keeps full addresses). */
export async function blockPreview(app: App, target: string) {
  const since = Date.now() - 86_400_000
  const log = securityLog(app)
  log.flush()
  const range = cidrHexRange(target)
  const events = range ? log.store.countRange(range, new Date(since).toISOString()) : 0
  let requests: number | null = null
  try {
    const col = analytics(app)
    if (!col.closed && col.opts.enabled) {
      const count = col.read('requests', { f: { project: null, scope: null, dims: { ip: { in: [target], not: [] } } }, q: { since, until: Date.now() }, page: { offset: 0, pageSize: 1, sort: 'time', order: 'desc' } }).then((x) => x.total)
      // A block does not wait for a long report: without the number after PREVIEW_MS.
      requests = await Promise.race([count, new Promise<null>((done) => setTimeout(() => done(null), PREVIEW_MS).unref())])
    }
  } catch { requests = null }
  return { since: new Date(since).toISOString(), securityEvents: events, requests,
    note: 'Requests count only where the analytics request log keeps full addresses (settings.analytics.ip: full); truncated or hashed addresses do not match' }
}

/** Does the scope's firewall stop anything now? */
function effectOf(s: FirewallSettings) {
  return { mode: s.mode, effective: s.mode === 'enforce', ...(s.mode !== 'enforce' ? { warning: s.mode === 'off' ? 'The firewall of this scope is off: nothing is blocked until it is on (pass mode: "enforce", or "monitor" to only record)' : 'The firewall of this scope is in monitor mode: matching requests are recorded, not blocked' } : {}) }
}

/** The rule list with the target added to (or removed from) an ip-list rule. */
function withEntry(s: FirewallSettings, ruleId: string, action: 'block' | 'allow', target: string, add: boolean, description: string): FirewallSettings['rules'] {
  const rules = s.rules.map((r) => ({ ...r, match: { ...r.match } }))
  let r = rules.find((x) => x.id === ruleId)
  if (!r && add) { r = { id: ruleId, action, description, match: { ip: [] } }; if (action === 'allow') rules.unshift(r); else rules.push(r) }
  if (!r) return rules
  const ips = new Set(r.match.ip ?? [])
  if (add) ips.add(target); else ips.delete(target)
  r.match.ip = [...ips]
  return r.match.ip.length ? rules : rules.filter((x) => x.id !== ruleId)
}

function saveSettings(app: App, scope: ScopeKey, patch: Record<string, unknown>, caller: Principal, check: boolean): FirewallSettings {
  const fw = firewall(app)
  const next = applyFirewallPatch(settingsOf(app, scope), patch, { scope: scope === '*' ? 'instance' : 'project', geoip: fw.geoipAvailable })
  if (check) {
    const req = currentRequest()
    assertNoLockout(fw.lockouts(scope, next, { ip: req.ip, userAgent: req.userAgent, principal: caller }))
  }
  const by = caller.kind === 'user' ? caller.user.email : caller.kind === 'anonymous' ? 'cli' : 'unknown'
  const saved = { ...next, updatedAt: new Date().toISOString(), updatedBy: by }
  if (scope === '*') fw.saveInstanceSettings(saved); else fw.saveProjectSettings(scope, saved)
  return saved
}

/** Block a client: a ban for a duration, or the blocked-clients rule for good. */
export async function block(app: App, i: BlockInput, caller: Principal) {
  const fw = firewall(app)
  const preview = await blockPreview(app, i.target)
  const cur = settingsOf(app, i.scope)
  const mode = i.mode && cur.mode !== 'enforce' ? i.mode : cur.mode
  const seconds = DURATIONS[i.duration]
  const plan = { target: i.target, scope: i.scope === '*' ? 'instance' : i.scope, duration: i.duration, reason: i.reason, until: seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null,
    kind: seconds ? 'ban' : 'rule', ...(seconds ? {} : { ruleId: BLOCK_RULE }), ...(mode !== cur.mode ? { modeChange: { from: cur.mode, to: mode } } : {}) }
  const next = { ...cur, mode }
  if (seconds === null) {
    // Validated (and checked for lockouts) in the dry run too: a dry run says whether the save would be refused.
    const rules = withEntry(cur, BLOCK_RULE, 'block', i.target, true, 'Clients blocked from Security (Sign-ins, Live traffic, Analytics)')
    const fwNext = applyFirewallPatch(cur, { rules, ...(mode !== cur.mode ? { mode } : {}) }, { scope: i.scope === '*' ? 'instance' : 'project', geoip: fw.geoipAvailable })
    const req = currentRequest()
    assertNoLockout(fw.lockouts(i.scope, fwNext, { ip: req.ip, userAgent: req.userAgent, principal: caller }))
    if (i.dryRun) return { dryRun: true, plan, preview, ...effectOf(fwNext) }
    const saved = saveSettings(app, i.scope, { rules, ...(mode !== cur.mode ? { mode } : {}) }, caller, false)
    record(app, caller, 'firewall.update', i.scope, { block: i.target, rule: BLOCK_RULE, reason: i.reason, ...(mode !== cur.mode ? { mode } : {}) })
    return { dryRun: false, plan, preview, ...effectOf(saved) }
  }
  if (i.dryRun) return { dryRun: true, plan, preview, ...effectOf(next) }
  if (mode !== cur.mode) { saveSettings(app, i.scope, { mode }, caller, true); record(app, caller, 'firewall.update', i.scope, { mode }) }
  const ban = fw.ban(i.scope, i.target, seconds, i.reason)
  record(app, caller, 'firewall.ban', i.scope, { ip: ban.ip, seconds, reason: i.reason })
  return { dryRun: false, plan, preview, ban, ...effectOf(settingsOf(app, i.scope)) }
}

/** Lift a block: the ban of the target and its entry in the blocked-clients rule. */
export function unblock(app: App, i: BlockInput, caller: Principal) {
  const fw = firewall(app)
  const ban = fw.bans(i.scope).find((b) => b.ip === i.target) ?? null
  const cur = settingsOf(app, i.scope)
  const inRule = !!cur.rules.find((r) => r.id === BLOCK_RULE)?.match.ip?.includes(i.target)
  const plan = { target: i.target, scope: i.scope === '*' ? 'instance' : i.scope, ban: !!ban, rule: inRule }
  if (!ban && !inRule) throw new SepareError(404, 'block_not_found', `${i.target} is not banned or blocked in this scope`, { details: plan,
    hint: 'GET /v1/instance/firewall/bans/all lists the bans; a block by a rule you wrote yourself is changed under Server admin › Firewall' })
  if (i.dryRun) return { dryRun: true, plan }
  if (ban) { fw.unban(i.scope, i.target); record(app, caller, 'firewall.unban', i.scope, { ip: i.target }) }
  if (inRule) { saveSettings(app, i.scope, { rules: withEntry(cur, BLOCK_RULE, 'block', i.target, false, '') }, caller, false); record(app, caller, 'firewall.update', i.scope, { unblock: i.target, rule: BLOCK_RULE }) }
  return { dryRun: false, plan }
}

/** Always allow a client in a scope (it bypasses bans and the other rules). */
export function allow(app: App, i: BlockInput, caller: Principal) {
  const cur = settingsOf(app, i.scope)
  const rules = withEntry(cur, ALLOW_RULE, 'allow', i.target, true, 'Clients allowed from Security (Live traffic)')
  const plan = { target: i.target, scope: i.scope === '*' ? 'instance' : i.scope, ruleId: ALLOW_RULE, liftsBan: !!firewall(app).bans(i.scope).find((b) => b.ip === i.target) }
  applyFirewallPatch(cur, { rules }, { scope: i.scope === '*' ? 'instance' : 'project', geoip: firewall(app).geoipAvailable })
  if (i.dryRun) return { dryRun: true, plan, ...effectOf(cur) }
  const saved = saveSettings(app, i.scope, { rules }, caller, false)
  if (plan.liftsBan) firewall(app).unban(i.scope, i.target)
  record(app, caller, 'firewall.update', i.scope, { allow: i.target, rule: ALLOW_RULE, reason: i.reason })
  return { dryRun: false, plan, ...effectOf(saved) }
}

function record(app: App, caller: Principal, action: 'firewall.ban' | 'firewall.unban' | 'firewall.update', scope: ScopeKey, details: Record<string, unknown>) {
  app.activity.record({ action, projectId: scope === '*' ? null : scope, ...(scope === '*' ? { target: { type: 'firewall', id: 'instance' } } : {}), actor: caller.kind === 'anonymous' ? { kind: 'system', id: null, label: 'cli' } : caller, details: { ...(scope === '*' ? { scope: 'instance' } : {}), via: 'security', ...details } })
}

/** Every ban of every scope, newest first (the Bans panel of Live traffic). */
export function allBans(app: App) {
  const fw = firewall(app)
  return fw.banScopes().flatMap((s) => fw.bans(s)).sort((a, b) => b.createdAt - a.createdAt).map((b) => ({
    scope: b.scope === '*' ? 'instance' : b.scope, target: b.ip, reason: b.reason, auto: b.auto, since: new Date(b.createdAt).toISOString(), until: new Date(b.until).toISOString(), hits: b.hits ?? 0,
  }))
}

export { banKey }
