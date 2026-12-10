// WS-W (TES-263): firewall over MCP. Thin adapters over the HTTP API (run in-process as the agent), so the permission
// checks, validation and the self-lockout guard are exactly the ones the Studio gets.
// WS-F (TES-269): the instance firewall and the curated-list updates, for instance admins' personal credentials.
import { registerGlobalToolProvider, ANN, toolHelpers, type GlobalTool } from '../registry.ts'
import { registerScopedTools, scopeOf, scopeProp, projectOf, instanceAs } from './_scope.ts'
import { callApi } from '../dispatch.ts'
import { can, type Principal } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'

const RULE_HELP = 'A rule: { id, description?, enabled?, action: "allow"|"block"|"rate_limit"|"log", layer?: "cms"|"site"|"both", match: { ip?, country?, userAgent?, userAgentList?, emptyUserAgent?, path?, routeGroup?, method?, principal?, tokenId?, missingHeaders?, not? }, rateLimit?: { requests, windowSeconds, by: "ip"|"principal"|"global" }, ban?: { hits, windowSeconds, banSeconds } }. ' +
  'Conditions are ANDed, list entries ORed. allow rules run first, then bans, then the rest in order (custom rules before presets). ' +
  'ban (block rules on the CMS layer): an anonymous client the rule blocked hits times within windowSeconds is banned for banSeconds (monitor mode only logs it).'

const updateProps = {
  mode: { type: 'string', enum: ['off', 'monitor', 'enforce'] },
  presets: { type: 'array', items: { type: 'string' }, description: 'Enabled preset ids (get_firewall lists them), e.g. ["ai-training", "protect-forms"]. ai-training blocks AI training crawlers, data providers and scrapers; ai-search blocks AI search crawlers and removes the site from ChatGPT, Claude and Perplexity citations; secret-file-probes (instance) blocks requests for .env, .git/, *.php and other secret files and scripts and bans the address after three' },
  rules: { type: 'array', items: { type: 'object' }, description: 'All custom rules, in order' },
  autoBan: { type: 'object', description: '{ enabled, statuses: [401, 403, 429], threshold, windowSeconds, banSeconds, persist }' },
  ban: { type: 'array', items: { type: 'object', properties: { ip: { type: 'string' }, seconds: { type: 'integer' }, reason: { type: 'string' } }, required: ['ip'] }, description: 'Addresses to ban (IPv6: the /64)' },
  unban: { type: 'array', items: { type: 'string' }, description: 'Addresses (or IPv6 /64s) to unban' },
  dryRun: toolHelpers.dryRun,
}
type Run = <T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, query?: Record<string, string>) => Promise<T>
/** update_firewall: settings patch, then bans (never in a dry run). */
async function update(run: Run, a: Record<string, any>) {
  const patch = Object.fromEntries(['mode', 'presets', 'rules', 'autoBan'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]]))
  const out: Record<string, unknown> = {}
  if (Object.keys(patch).length || a.dryRun) Object.assign(out, await run('PATCH', '', { ...patch, ...(a.dryRun ? { dryRun: true } : {}) }))
  if (a.dryRun) return { ...out, ...(a.ban?.length || a.unban?.length ? { note: 'Bans are not changed in a dry run' } : {}) }
  if (a.ban?.length) out.banned = await Promise.all(a.ban.map((b: any) => run('POST', '/bans', b).then((r) => r.ban)))
  if (a.unban?.length) out.unbanned = await Promise.all(a.unban.map((ip: string) => run('DELETE', '/bans', undefined, { ip }).then((r) => ({ ip, removed: r.removed }))))
  return out
}
const brief = (r: any) => ({ firewall: r.firewall, status: r.status, catalog: { ...r.catalog, presets: r.catalog.presets.map((p: any) => ({ id: p.id, title: p.title, description: p.description, ...(p.tradeoff ? { tradeoff: p.tradeoff, tradeoffLevel: p.tradeoffLevel } : {}) })) } })

const request = {
  ip: { type: 'string', description: 'Client address (default 203.0.113.10)' },
  userAgent: { type: ['string', 'null'], description: 'User-Agent (null = none; default a desktop browser)' },
  path: { type: 'string', description: 'Request path (default: a GROQ query on the default dataset; "/" on the website layer)' },
  method: { type: 'string', description: 'HTTP method (default GET)' },
  principal: { type: 'string', enum: ['anonymous', 'user', 'token', 'agent'], description: 'Who calls (default anonymous)' },
  tokenId: { type: 'string', description: 'API token id (principal token)' },
  country: { type: 'string', description: 'Two-letter country code' },
  headers: { type: 'object', description: 'Extra request headers, e.g. {"accept-language": "en"}' },
  layer: { type: 'string', enum: ['cms', 'site'], description: 'cms (the Separe API, default) or site (the website helper)' },
}

// TES-517: one tool per operation with `scope` (project, the default, or instance); the instance twins
// (get_instance_firewall, update_instance_firewall, test_instance_firewall) are gone.
const SCOPES = ['project', 'instance'] as const
const scope = scopeProp(SCOPES, 'project: this project\'s firewall; instance: the rules for every request the server receives (sign-in, MCP, all projects)')
const G = 'instance.firewall'
const policy = (readOnly: boolean) => (a: { scope?: unknown; dryRun?: unknown }) => (a.scope === 'instance' ? { group: G, readOnly: readOnly || a.dryRun === true } : undefined)

registerScopedTools((env) => {
  /** The firewall routes of the call's scope, as the project caller or the instance admin. */
  const runner = (a: { scope?: unknown }): { run: Run; instance: boolean } => {
    if (scopeOf(env, a, SCOPES) === 'instance') {
      const as = instanceAs(env)
      return { instance: true, run: (method, path, body, query) => callApi(env.app, as, { method, path: '/v1/instance/firewall' + path, body, query }) }
    }
    const { project, access } = projectOf(env)
    return { instance: false, run: (method, path, body, query) => callApi(env.app, access.principal, { method, path: `/v1/projects/${project.id}/firewall${path}`, body, query }) }
  }
  // Reading needs firewall:write or analytics:read; list the read tools under whichever the credential has.
  const readPerm = !env.access || can(env.access, 'firewall:write') ? 'firewall:write' : 'analytics:read'
  return [
    {
      name: 'get_firewall', toolset: 'admin', title: 'Firewall settings and activity', group: 'admin.firewall', module: 'firewall', perm: readPerm, annotations: { title: 'Firewall settings and activity', ...ANN.read }, policyFor: policy(true),
      description: 'The project firewall: mode (off | monitor | enforce), enabled presets, custom rules, auto-ban settings, the preset catalog and route groups, ' +
        'and optionally the recent events (blocks, rate limits, bans, website reports) with per-rule counters and the current bans. ' +
        'Use it to answer "is something blocking my site or my agent?" and before update_firewall. ' +
        'AI presets: ai-training (training crawlers, AI data providers, undocumented AI crawlers, scrapers) and ai-search (search and citation crawlers; blocking it removes the site from AI search citations). ' +
        'A site that wants to stay out of model training but be cited turns on ai-training only. ' +
        'scope "instance" (instance admins only): the instance firewall, with the curated lists in use (version, source) and the shared-state backend; listEntries adds every entry of the lists; ' +
        'listSources adds the public sources that can feed them (ai-robots-txt: AI training, search and assistant crawlers; crawler-user-agents: HTTP libraries, SEO crawlers, scanners, browser automation; each with licence and link), which are selected, SEPARE_FIREWALL_LISTS_URL, the last check, the pending check and the last apply; ' +
        'listHistory adds the lists\' activity log (checks, applies, resets, source changes, document updates; historyLimit entries). Change the lists with update_firewall_lists.',
      inputSchema: toolHelpers.obj({ scope, events: { type: 'boolean', description: 'Include recent events and per-rule counters (needs access without dataset or type limits)' }, bans: { type: 'boolean', description: 'Include current bans' },
        limit: { type: 'integer', description: 'Events to return (default 50, max 300)' }, listEntries: { type: 'boolean', description: 'scope instance: include every entry of the curated lists' },
        listSources: { type: 'boolean', description: 'scope instance: include the public list sources, the selection, the last check and the last apply' },
        listHistory: { type: 'boolean', description: 'scope instance: include the activity log of the curated lists' },
        historyLimit: { type: 'integer', minimum: 1, maximum: 100, description: 'scope instance: history entries (default 20, max 100)' } }),
      run: async (a) => {
        const { run, instance } = runner(a)
        const out: Record<string, unknown> = brief(await run('GET', ''))
        if (a.events) Object.assign(out, await run('GET', '/events', undefined, { limit: String(a.limit ?? 50) }))
        if (a.bans) out.bans = (await run('GET', '/bans')).bans
        if (instance && a.listEntries) out.lists = (await run('GET', '/lists', undefined, { entries: '1' })).lists
        if (instance && a.listSources) out.listSources = await run('GET', '/lists/sources')
        if (instance && a.listHistory) out.listHistory = (await run('GET', '/lists/history', undefined, { limit: String(a.historyLimit ?? 20) })).entries
        return out
      },
    },
    {
      name: 'update_firewall', toolset: 'admin', title: 'Change the firewall', group: 'admin.firewall', module: 'firewall', perm: 'firewall:write', confirm: true, policyFor: policy(false),
      annotations: { title: 'Change the firewall', ...ANN.destructive },
      description: 'Change the project firewall. mode, presets and rules replace the stored values (send the full rules array); autoBan merges. ' +
        'Bans: ban [{ip, seconds?, reason?}] and unban [ip]. Start with dryRun: true (validates and shows the result), test with test_firewall, then confirm: true. ' +
        'A change that would block the project owners or admins (their recent sessions) or this credential is refused with firewall_self_lockout. ' +
        'Prefer mode "monitor" first, read get_firewall events, then switch to "enforce". ' +
        'scope "instance" (instance admins only) changes the instance firewall: its rules apply to every request and are CMS-layer only (no website layer); the presets protect-sign-in and secret-file-probes exist only there; ' +
        'a change that would stop instance admins from signing in is refused with firewall_self_lockout. ' + RULE_HELP,
      inputSchema: toolHelpers.obj({ scope, ...updateProps }),
      run: (a) => update(runner(a).run, a),
    },
    {
      name: 'test_firewall', toolset: 'admin', title: 'Test a request against the firewall', group: 'admin.firewall', module: 'firewall', perm: readPerm, annotations: { title: 'Test a request against the firewall', ...ANN.read }, policyFor: policy(true),
      description: 'Simulate a request (nothing is counted) and explain the outcome: for the instance and the project scope, every rule with match / no_match and the first ' +
        'condition that failed, the deciding rule, and whether the mode enforces it. Pass settings (an update_firewall-style patch) to test unsaved changes. ' +
        'Example: {"userAgent": "GPTBot/1.1", "path": "/p/<project>/v1/data/query/production"}. ' +
        'scope "instance" (instance admins only) tests against the instance rules (and the project rules when the path belongs to a project); default path /v1/auth/login; no website layer.',
      inputSchema: toolHelpers.obj({ scope, ...request, instanceAdmin: { type: 'boolean', description: 'scope instance: the caller is a signed-in instance admin (never blocked)' },
        settings: { type: 'object', description: 'Unsaved changes to test: { mode?, presets?, rules?, autoBan? }' } }),
      run: (a) => { const { scope: _s, ...body } = a; return runner(a).run('POST', '/test', body) },
    },
  ]
})

// ---------------------------------------------------------------- instance firewall (WS-F, TES-269)
const noInstance = () => new SepareError(403, 'forbidden', 'The instance firewall tools need a personal agent token of an instance admin (with admin permission)', { details: { required: 'instance:admin' }, hint: 'Create one under Account → Connections, or ask an instance admin' })
const LISTS_DOC = 'A lists document: { "format": "separe-firewall-lists/1", "version": "2026.12.1", "lists": { "ai-training": [...], "ai-search": [...], "ai-assistants": [...], "scrapers": [...], "tools": [...] } } (lists you leave out keep the built-in entries). '

registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  if (!cred.instancePrincipal() && !catalog) return []
  const as = (): Principal => { const p = cred.instancePrincipal(); if (!p) throw noInstance(); return p }
  const run: Run = (method, path, body, query) => callApi(app, as(), { method, path: '/v1/instance/firewall' + path, body, query })
  return [
    // TES-677: one tool writes the curated lists (the sources, a check, its apply, a document, a reset); get_firewall
    // { scope: "instance", listSources, listHistory } reads them.
    {
      name: 'update_firewall_lists', toolset: 'instance', title: 'Update the curated firewall lists', group: G, module: 'firewall', perm: 'admin', confirm: true,
      annotations: { title: 'Update the curated firewall lists', ...ANN.destructiveWrite, openWorldHint: true },
      policyFor: (a: Record<string, unknown>) => ({ group: G, readOnly: a.dryRun === true }),
      description: 'Update the curated user-agent lists (ai-training, ai-search, ai-assistants, scrapers, tools) that presets and userAgentList rules use, without a Separe release (instance admins only). get_firewall { scope: "instance", listSources: true } shows the sources, the selection, the last check and apply. ' +
        'From public sources: sources chooses which feed the lists (["ai-robots-txt"], ["crawler-user-agents"], both, or [] for the built-in lists only; nothing changes in the lists until a check is applied). ' +
        'dryRun: true makes network requests: it downloads the selected sources (and SEPARE_FIREWALL_LISTS_URL when set), normalizes them, runs the safety check (no entry may match a browser, search engine or link preview) and returns the change per list ' +
        '(diff.<list>.added / removed with each entry\'s source and category, counts, per-source versions, skipped entries) and a checkId; nothing is applied. Then checkId with confirm: true applies exactly that check (409 firewall_lists_check_expired after an hour, or when the lists changed since). ' +
        'confirm: true alone checks and applies in one go. Built-in entries are never removed. ' +
        'Or a lists document: document (validated like custom rules, newer than the active version unless force: true; dryRun shows the entries added and removed). ' + LISTS_DOC +
        'reset: true goes back to the built-in lists (dryRun shows the change). Every change is logged; websites get the new lists with their next snapshot.',
      inputSchema: toolHelpers.obj({
        sources: { type: 'array', items: { type: 'string', enum: ['ai-robots-txt', 'crawler-user-agents'] }, description: 'The public sources to select ([] for none); saved before the rest of the call (not with dryRun)' },
        checkId: { type: 'string', description: 'Apply this check (the checkId a dryRun returned)' },
        document: { type: 'object', description: 'A lists document to apply instead of the sources' },
        reset: { type: 'boolean', description: 'Go back to the lists built into this release' },
        force: { type: 'boolean', description: 'With document: accept a version that is not newer than the active one' },
        full: { type: 'boolean', description: 'With dryRun: return every added and removed entry (default: the first 50 per list and the counts)' },
        dryRun: { type: 'boolean', description: 'Check without applying. Downloads the selected sources and the configured URL (network requests); returns the diff and a checkId' },
      }),
      run: async (a) => {
        const actions = (['document', 'reset', 'checkId'] as const).filter((k) => a[k] !== undefined && a[k] !== false)
        if (actions.length > 1) throw new SepareError(400, 'bad_request', `Send one of document, reset and checkId (got ${actions.join(', ')})`, { hint: 'One call does one thing: apply a check (checkId), a document, or a reset' })
        if (a.checkId !== undefined && a.dryRun) throw new SepareError(400, 'bad_request', 'checkId applies a check; it has no dry run', { hint: 'The dryRun that returned the checkId was the preview: call again with { checkId, confirm: true }' })
        if (a.force !== undefined && a.document === undefined) throw new SepareError(400, 'bad_request', 'force goes with document', { hint: 'force: true accepts a lists document whose version is not newer than the active one' })
        if (a.sources !== undefined && a.dryRun) throw new SepareError(400, 'bad_request', 'A dry run changes nothing, not even the sources', { hint: 'Choose the sources first ({ sources, confirm: true }), then check them with { dryRun: true }' })
        const out: Record<string, unknown> = {}
        if (a.sources !== undefined) out.sources = await run('PUT', '/lists/sources', { sources: a.sources })
        if (a.reset) return { ...out, ...(await run('POST', '/lists', { reset: true, ...(a.dryRun ? { dryRun: true } : {}) })) }
        if (a.document !== undefined) return { ...out, ...(await run('POST', '/lists', { document: a.document, ...(a.force ? { force: true } : {}), ...(a.dryRun ? { dryRun: true } : {}) })) }
        if (a.checkId !== undefined) return { ...out, ...(await run('POST', '/lists/apply', { checkId: a.checkId })) }
        if (a.sources !== undefined) return { ...out, note: 'Sources saved; the lists change when a check is applied. Check them with { dryRun: true }, then apply the check with { checkId, confirm: true }' }
        // A check (dry run) or a check and its apply: there must be something to download.
        const src = await run<{ selected: string[]; custom: { configured: boolean } }>('GET', '/lists/sources')
        if (!src.selected.length && !src.custom.configured) {
          throw new SepareError(400, 'firewall_lists_url_missing', 'No list source is selected and no lists URL is configured', { hint: 'Choose sources ({ sources: ["ai-robots-txt", "crawler-user-agents"], confirm: true }), set SEPARE_FIREWALL_LISTS_URL, or send a lists document ({ document })' })
        }
        if (!a.dryRun) return { ...out, ...(await run('POST', '/lists/apply', {})) }
        const r = await run('POST', '/lists/check', {})
        const checked = { checkId: r.id, ...r }
        if (a.full) return checked
        const diff = Object.fromEntries(Object.entries(r.diff as Record<string, { added: unknown[]; removed: unknown[] }>).map(([n, d]) => [n, { added: d.added.slice(0, 50), removed: d.removed.slice(0, 50) }]))
        return { ...checked, diff, skipped: r.skipped.slice(0, 50), ...(Object.values(r.counts as Record<string, { added: number; removed: number }>).some((c) => c.added > 50 || c.removed > 50) ? { note: 'Lists are cut to 50 entries; pass full: true for all' } : {}) }
      },
    },
  ]
})
