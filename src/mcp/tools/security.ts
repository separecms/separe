// TES-767: the agent path of Security › Sign-ins and Live traffic (instance admins only). Every tool calls the HTTP
// route the Studio uses (src/server/routes/security.ts), so permissions, validation and errors are the same.
//   list_sign_ins   core: sign-in events with the full address, or with summary: true the totals and top values
//   list_traffic    firewall module: security traffic (or every request with all: true), or one client's detail
//   block_client    firewall module: ban an address or range (1h, 24h, 7d) or block it for good; dryRun previews
//   unblock_client  firewall module: lift a ban or a permanent block; dryRun shows what would be lifted
import { registerGlobalToolProvider, ANN, toolHelpers, type GlobalTool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import type { Principal } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'

const noInstance = () => new SepareError(403, 'forbidden', 'The security tools need a personal agent token of an instance admin (with admin permission)', { details: { required: 'instance:admin' }, hint: 'Create one under Account → Connections, or ask an instance admin' })

const FILTER_HELP = 'Filters (each a value or a list; a value ending in * is a prefix; "(none)" matches empty; exclude: { dim: values } leaves values out): ' +
  'result (success, password, unknown_account, account_disabled, account_inactive, two_factor, locked, rate_limited, link_expired, link_used, link_invalid, other_browser), ' +
  'method (password, magic_link, …), factor (totp, recovery_code), action (auth.login_failed; auth.* for all), user (a user id), account (an email address), ' +
  'ip (an address, a CIDR range like 203.0.113.0/24, or a prefix 203.0.113.*), country (DE), uaClass (browser, bot, ai, tool, unknown), userAgent, ' +
  'status (4xx, 401, error), httpMethod, path (/v1/auth/*), rule, scope (a project id, - for the instance), kind (sign_in, firewall, probe, denied, ban), hit (person, bot, agent, warning, blocked), q (text).'
const DIMS = ['kind', 'hit', 'result', 'method', 'factor', 'action', 'user', 'account', 'ip', 'country', 'uaClass', 'userAgent', 'status', 'httpMethod', 'path', 'rule', 'scope', 'q']

const listProps = {
  range: { type: 'string', description: 'The period: 1h, 24h (default), 7d, 30d, today, yesterday; or from/to' },
  from: { type: 'string', description: 'ISO time (with to: a custom period)' },
  to: { type: 'string', description: 'ISO time' },
  filters: { type: 'object', description: FILTER_HELP },
  exclude: { type: 'object', description: 'Values to leave out, by dimension: { country: ["DE"] }' },
  summary: { type: 'boolean', description: 'Return the totals, the timeline and the top addresses, countries, accounts and user agents instead of events' },
  page: { type: 'integer', minimum: 1 },
  pageSize: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50' },
}

/** Tool arguments → the query string of the list routes. */
function query(a: Record<string, any>): Record<string, string> {
  const q: Record<string, string> = {}
  for (const k of ['range', 'from', 'to', 'page', 'pageSize']) if (a[k] !== undefined) q[k] = String(a[k])
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String).join(',') : String(v))
  for (const [k, v] of Object.entries((a.filters ?? {}) as Record<string, unknown>)) {
    if (!DIMS.includes(k)) throw new SepareError(400, 'bad_request', `Unknown filter ${k}`, { hint: `Filters: ${DIMS.join(', ')}` })
    q[k] = list(v)
  }
  for (const [k, v] of Object.entries((a.exclude ?? {}) as Record<string, unknown>)) {
    if (!DIMS.includes(k) || k === 'q') throw new SepareError(400, 'bad_request', `Unknown filter ${k}`, { hint: `Exclude by: ${DIMS.filter((d) => d !== 'q').join(', ')}` })
    q[`not.${k}`] = list(v)
  }
  return q
}

/** Events without the parts an agent rarely needs (the whole user-agent reading is kept as its label and class). */
const brief = (e: any) => ({ id: e.id, time: e.time, ...(e.count > 1 ? { count: e.count, lastTime: e.lastTime } : {}), kind: e.kind, hit: e.hit, label: e.label, sentence: e.sentence, result: e.result, method: e.method, factor: e.factor,
  userId: e.userId, account: e.account, ip: e.ip, network: e.network, hostName: e.hostName, country: e.country, userAgent: e.ua?.label, uaClass: e.ua?.class, bot: e.ua?.bot ?? null,
  httpMethod: e.httpMethod, path: e.path, status: e.status, rule: e.rule, scope: e.scope, requestId: e.requestId, sessionId: e.sessionId, details: e.details })

const target = { type: 'string', description: 'An IPv4 or IPv6 address (IPv6 covers its /64) or a CIDR range: "203.0.113.7", "203.0.113.0/24", "2001:db8::/48"' }
const scope = { type: 'string', description: '"instance" (default: every project) or a project id' }

registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  if (!cred.instancePrincipal() && !catalog) return []
  const as = (): Principal => { const p = cred.instancePrincipal(); if (!p) throw noInstance(); return p }
  const run = <T = any>(method: 'GET' | 'POST', path: string, body?: unknown, q?: Record<string, string>) => callApi<T>(app, as(), { method, path, body, query: q })
  return [
    {
      name: 'list_sign_ins', toolset: 'instance', title: 'List sign-in attempts', group: 'instance', perm: 'admin',
      annotations: { title: 'List sign-in attempts', ...ANN.read },
      description: 'Every sign-in attempt on this server and its outcome (instance admins only): successful sign-ins, wrong passwords, unknown accounts, disabled accounts, wrong two-factor codes, lockouts, refused attempts and sign-in links, ' +
        'with the full client address, its network and host name, country, the user agent read (browser and version, or the bot), the method, the account or the address someone typed (only when it is a valid email address), the session a sign-in started, and one sentence that says what happened. ' +
        'Newest first, paged. Events are kept for the security log\'s retention (default 7 days; get_settings section security). summary: true returns the totals (signIns, failures, lockouts, unknownAccounts), the timeline and the top values instead. ' +
        'Example: brute force on one account: { filters: { account: "ana@example.com" }, summary: true }; everything from one network: { filters: { ip: "203.0.113.0/24" } }. ' +
        'For one address\'s counts (attempts in the last hour and day, accounts it tried, bans) use list_traffic { client: "<ip>" }.',
      inputSchema: toolHelpers.obj(listProps),
      run: async (a) => {
        const q = query(a)
        if (a.summary) return run('GET', '/v1/instance/security/sign-ins/summary', undefined, q)
        const r = await run('GET', '/v1/instance/security/sign-ins', undefined, q)
        return { ...r, events: r.events.map(brief) }
      },
    },
    {
      name: 'list_traffic', toolset: 'instance', title: 'List security traffic', group: 'instance.firewall', module: 'firewall', perm: 'admin',
      annotations: { title: 'List security traffic', ...ANN.read },
      description: 'What Server admin › Live traffic shows (instance admins only, firewall module): sign-ins, firewall decisions (blocked, rate limited, would block in monitor mode), probes of secret paths (/.env, /.git/…), anonymous requests refused with 401, 403 or 429, and bans, ' +
        'each with the client address, host name, country, user agent read, method and path, status, rule and the sentence of what happened. all: true lists every request instead (the analytics request log; its addresses are stored as the client details IP policy says, and only the ip, status, httpMethod and q filters apply). ' +
        'summary: true returns totals per type (person, bot, agent, warning, blocked), the timeline and the top addresses, paths, rules and user agents. ' +
        'client: "<ip>" returns one client instead: its network, host name, country and city, attempts in the last hour and day, first and last seen, the accounts it tried, its user agents, its bans and the firewall rules that name it. ' +
        'Then block_client to stop it.',
      inputSchema: toolHelpers.obj({ ...listProps, all: { type: 'boolean', description: 'Every request (the analytics request log), not only security traffic' },
        client: { type: 'string', description: 'One client address: return its detail instead of a list' }, account: { type: 'string', description: 'With client: also the addresses that tried this account' } }),
      run: async (a) => {
        if (a.client) return run('GET', `/v1/instance/security/clients/${encodeURIComponent(String(a.client))}`, undefined, a.account ? { account: String(a.account) } : undefined)
        const q = { ...query(a), ...(a.all ? { all: 'true' } : {}) }
        if (a.summary) return run('GET', '/v1/instance/firewall/traffic/summary', undefined, q)
        const r = await run('GET', '/v1/instance/firewall/traffic', undefined, q)
        return { ...r, events: r.events.map(brief) }
      },
    },
    {
      name: 'block_client', toolset: 'instance', title: 'Block a client', group: 'instance.firewall', module: 'firewall', perm: 'admin', confirm: true,
      annotations: { title: 'Block a client', ...ANN.destructiveWrite },
      policyFor: (a: Record<string, unknown>) => ({ group: 'instance.firewall', readOnly: a.dryRun === true }),
      description: 'Stop an address or a network (instance admins only, firewall module). duration 1h, 24h (default) or 7d bans it: anonymous requests from it are refused until the ban ends (people who are signed in keep working, so a ban never locks an admin out). ' +
        'permanent adds it to the blocked-clients rule of the scope (refused with firewall_self_lockout when that would block the admins). scope: "instance" (default) or a project id. ' +
        'The answer has a preview: what the target did in the last 24 hours (security events; analytics requests where analytics keeps full addresses). dryRun: true returns the plan and the preview and changes nothing. ' +
        'A scope whose firewall is off or in monitor mode blocks nothing: the answer says so (effective: false, warning); pass mode: "enforce" (or "monitor" to only record) to turn it on with the block.',
      inputSchema: toolHelpers.obj({ target, scope, duration: { type: 'string', enum: ['1h', '24h', '7d', 'permanent'] }, reason: { type: 'string', description: 'Why, for the next admin (at most 200 characters)' },
        mode: { type: 'string', enum: ['monitor', 'enforce'], description: 'Turn the scope\'s firewall on in this mode when it is off' }, dryRun: toolHelpers.dryRun }, ['target']),
      run: (a) => run('POST', '/v1/instance/firewall/block', a),
    },
    {
      name: 'unblock_client', toolset: 'instance', title: 'Unblock a client', group: 'instance.firewall', module: 'firewall', perm: 'admin', confirm: true,
      annotations: { title: 'Unblock a client', ...ANN.destructiveWrite, idempotentHint: true },
      policyFor: (a: Record<string, unknown>) => ({ group: 'instance.firewall', readOnly: a.dryRun === true }),
      description: 'Lift the ban of an address or range and remove it from the blocked-clients rule of the scope (instance admins only, firewall module). The target is written as the ban lists it (list_traffic { client } shows the bans that cover an address, with their target). ' +
        '404 block_not_found when nothing blocks it in that scope. dryRun: true says what would be lifted.',
      inputSchema: toolHelpers.obj({ target, scope, dryRun: toolHelpers.dryRun }, ['target']),
      run: (a) => run('POST', '/v1/instance/firewall/unblock', a),
    },
  ]
})
