// 0.17: `separe tokens create`: an API token of a project with the MCP connect command, or with
// --personal a personal agent token of a user (WS-G, TES-206: per-project dataset scopes). Runs on the CMS host against
// the data directory (SEPARE_DATA_DIR).
import { parseArgs } from '../../sdk/cli/args.ts'
import type { App } from '../server/context.ts'
import type { Permission, WriteScope } from '../store/types.ts'
import { assertWriteScopeAvailable, parseWriteScope } from '../auth/write-scope.ts' // TES-583
import { writeScopeWarnings } from '../content/write-scope.ts'
import { PERMISSIONS } from '../store/types.ts'
import { agents } from '../agent/index.ts'
import type { CredentialScope, PartInput } from '../agent/credentials.ts'
import { CliError, printError, say, sayErr, success, secretLine, sym, printTable, labelRows, outWidth } from '../../sdk/cli/tty.ts'
import { str, list, numberFlag } from '../../sdk/cli/args.ts'
import { organizationsOf, projectsForUser } from '../organizations/access.ts' // 0.18 (WS-O1)
import { INSTANCE_TOKEN_DEFAULT_DAYS, INSTANCE_TOKEN_MAX_DAYS, instanceTokenStatus, parseInstanceTokenInput } from '../identity/instance-tokens.ts' // TES-475
import { unknownProject } from './local.ts'
import { helpText } from './help.ts'

export const TOKENS_SUBCOMMANDS = ['create', 'list', 'revoke']

/** C15: `--read-types` of an instance token: names and "*" (every other type without private content), or `all` (read: null). */
function readTypesFlag(v: string | undefined): { types?: { read: string[] | null } } {
  if (v === undefined) return {}
  if (v.trim() === 'all') return { types: { read: null } }
  return { types: { read: list(v) ?? [] } }
}

/** TES-583: `--write-filter`, `--write-fields` and `--write-locales`: the writeScope of the HTTP API, undefined without them. */
function writeScopeFlags(v: Record<string, unknown>): Record<string, unknown> | undefined {
  const text = (k: string) => (typeof v[k] === 'string' ? v[k] as string : undefined)
  const filter = text('write-filter'), fields = text('write-fields'), locales = text('write-locales')
  if (filter === undefined && fields === undefined && locales === undefined) return undefined
  // A flag without a value would read as no limit.
  for (const [name, x] of [['--write-filter', filter], ['--write-fields', fields], ['--write-locales', locales]] as const) if (x !== undefined && !list(x)?.length) throw new CliError(`${name} needs a value`, { code: 'bad_flag', hint: 'Leave the flag out for no limit of that kind' })
  return { filter, fields: list(fields), locales: list(locales) }
}
/** The limit as a row of the created token. */
const limitRow = (s: WriteScope | null | undefined): [string, string][] => (s ? [['May change', [s.filter && `documents where ${s.filter}`, s.fields && `the fields ${s.fields.join(', ')}`, s.locales && `the languages ${s.locales.join(', ')}`].filter(Boolean).join('; ')]] : [])

export async function tokensCli(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      project: { type: 'string' }, label: { type: 'string' }, role: { type: 'string' }, permissions: { type: 'string' }, datasets: { type: 'string', multiple: true },
      personal: { type: 'boolean' }, email: { type: 'string' }, projects: { type: 'string' }, 'expires-days': { type: 'string' }, help: { type: 'boolean', short: 'h' },
      // TES-475: instance tokens
      instance: { type: 'boolean' }, scope: { type: 'string' }, organizations: { type: 'string' }, 'read-types': { type: 'string' }, json: { type: 'boolean' },
      // TES-583: what the token may change
      'write-filter': { type: 'string' }, 'write-fields': { type: 'string' }, 'write-locales': { type: 'string' },
    } })
  } catch (e) { printError(e, { json: argv.includes('--json') }); return 1 }
  const { values: v, positionals } = parsed
  const json = !!v.json // TES-811: create, list and revoke print JSON with --json
  if (v.help || !positionals[0]) { console.log(helpText('tokens')); return v.help ? 0 : 1 }
  if (!TOKENS_SUBCOMMANDS.includes(positionals[0])) { printError(new CliError(`Unknown command: separe tokens ${positionals[0]}`, { code: 'unknown_command', hint: `separe tokens ${TOKENS_SUBCOMMANDS.join('|')}; separe tokens --help shows the options` }), { json }); return 1 }
  if (positionals[0] !== 'create' && !v.instance) { printError(new CliError(`separe tokens ${positionals[0]} is for instance tokens: add --instance`, { code: 'bad_request', hint: `separe tokens ${positionals[0]} --instance${positionals[0] === 'list' ? '' : ' <id>'}` }), { json }); return 1 }
  try {
    const { App: AppClass } = await import('../server/context.ts')
    const { loadConfig } = await import('../config.ts')
    const app = new AppClass(loadConfig())
    const datasetArgs = v.datasets ?? []
    const writeScope = writeScopeFlags(v)
    if (v.instance && writeScope) throw new CliError('An instance token changes no content, so it takes no write limit', { code: 'bad_flag', hint: 'Use --write-filter, --write-fields and --write-locales with --project or --personal' })
    if (v.instance) return instanceTokensCli(app, positionals[0], positionals[1], v, json) // TES-475
    if (v.personal) {
      const { token, secret, mcp } = createPersonalToken(app, { email: str(v.email), label: str(v.label), projects: str(v.projects), datasets: datasetArgs, permissions: str(v.permissions), expiresDays: str(v['expires-days']), organizations: str(v.organizations), writeScope })
      const scope = token.projectDatasets ? Object.entries(token.projectDatasets).map(([p, d]) => `${p}: ${d.join(', ')}`).join('; ') + (token.datasets ? `; other projects: ${token.datasets.join(', ')}` : '') : token.datasets?.join(', ') ?? 'all'
      const reach = token.scope === 'instance' ? 'instance scope (every project)' : token.scope === 'all' ? 'all of the user\'s organizations, now and later'
        : token.organizations.map((o) => `${o.organizationId}${o.projects ? ` (${o.projects.join(', ')})` : ' (all projects)'}`).join('; ')
      if (json) { console.log(JSON.stringify({ token: { id: token.id, label: token.label, kind: 'personal', secret, scope: token.scope, organizations: token.organizations, datasets: token.datasets, projectDatasets: token.projectDatasets, permissions: token.permissions, writeScope: token.writeScope, expiresAt: token.expiresAt ?? null }, mcp: { url: mcp.url, claudeCode: mcp.claudeCode } }, null, 2)); return 0 }
      printCreated(`Created the personal agent token "${token.label}"`, [['Reaches', reach], ['Datasets', scope], ...limitRow(token.writeScope), ['Expires', token.expiresAt ?? 'never']], mcp.claudeCode, secret)
      return 0
    }
    const pid = str(v.project)
    if (!pid || !app.admin.project(pid)) { const u = pid ? unknownProject(app, pid, 'separe tokens create --project <id> [--label] [--permissions content:read,content:write] [--datasets production]') : { message: 'Pass --project <id>', hint: 'separe tokens create --project <id> [--label] [--permissions content:read,content:write] [--datasets production]' }; throw new CliError(u.message, { code: 'bad_request', hint: u.hint }) }
    // TES-673: the checks, the activity entry and the admin-token notice of POST /v1/projects/:pid/tokens
    // (src/auth/project-tokens.ts): a role or a permission list, existing datasets, no admin limited to datasets. Without
    // --role and --permissions the command keeps its own default: the draft-only agent token it prints the connect command for.
    const { checkProjectToken, assertAdminProjectWide, announceProjectToken } = await import('../auth/project-tokens.ts')
    const { role, perms, datasets, writeScope: limit } = checkProjectToken(app, pid, { role: str(v.role), permissions: list(v.permissions) ?? (v.role === undefined ? ['content:read', 'content:write', 'assets:write'] : undefined), datasets: list(datasetArgs), writeScope })
    assertAdminProjectWide(perms, datasets)
    const label = (str(v.label) ?? 'CLI token').slice(0, 200)
    const { token, secret } = app.admin.createToken({ projectId: pid, label, permissions: perms, ...(role ? { role } : {}), datasets, writeScope: limit, createdBy: null })
    for (const w of writeScopeWarnings(app.schemas.get(pid), app.project(pid), limit)) sayErr(`${sym.warn()} ${w}`)
    const mcp = app.mcpSnippet(secret)
    const noticed = announceProjectToken(app, { projectId: pid, token: app.admin.tokens(pid).find((t) => t.id === token.id) ?? token, actor: { kind: 'system', id: 'cli', label: 'separe CLI' }, by: null })
    await Promise.race([noticed, new Promise<void>((r) => setTimeout(r, 10_000).unref())]) // the owners and admins hear about an admin token: at most 10 s, the process ends right after
    if (json) { console.log(JSON.stringify({ token: { id: token.id, label, kind: 'project', project: pid, secret, role: role ?? null, permissions: perms, datasets: datasets ?? null, writeScope: limit, expiresAt: null }, mcp: { url: mcp.url, claudeCode: mcp.claudeCode } }, null, 2)); return 0 }
    printCreated(`Created the API token "${label}" in project ${pid}`, [['Permissions', perms.join(', ')], ...(datasets ? [['Datasets', datasets.join(', ')] as [string, string]] : []), ...limitRow(limit)], mcp.claudeCode, secret)
    return 0
  } catch (e) { printError(e, { json }); return 1 }
}

/**
 * TES-811: a new token on the terminal. The success line, the token's facts, the MCP connect command, and last the
 * secret alone on its line in the accent colour, so it is the one thing to copy (stdout; email notices went to stderr).
 */
function printCreated(what: string, facts: [string, string][], claudeCode: string, secret: string) {
  say(success(what))
  console.log(labelRows(facts.map(([k, v]) => [`${k}:`, v]), { width: outWidth() }))
  say(`\n  Connect Claude Code:\n    ${claudeCode}`)
  say(`\n  The token, shown once (copy it now; it is not shown again):`)
  console.log(secretLine(secret))
  console.log('')
}

/**
 * `--datasets production,staging` limits every project; `--datasets <projectId>=production,staging` (repeatable)
 * limits one project. Returns the two stored forms.
 */
export function parseDatasetArgs(values: string[]): { datasets: string[] | null; projectDatasets: Record<string, string[]> | null } {
  let datasets: string[] | null = null
  const perProject: Record<string, string[]> = {}
  for (const v of values) {
    const eq = v.indexOf('=')
    if (eq > 0) perProject[v.slice(0, eq).trim()] = list(v.slice(eq + 1)) ?? []
    else datasets = list(v) ?? null
  }
  return { datasets, projectDatasets: Object.keys(perProject).length ? perProject : null }
}

/** WS-G (TES-206): a personal agent token, the same as Account → Connections. */
export function createPersonalToken(app: App, opts: { email?: string; label?: string; projects?: string; datasets: string[]; permissions?: string; expiresDays?: string; organizations?: string; writeScope?: unknown }) {
  if (!opts.email) throw new CliError('Pass --email <user>', { code: 'bad_request', hint: 'separe tokens create --personal --email <user> [--organizations <id>[,<id>]] [--label] [--projects p1,p2] [--datasets production] [--datasets <projectId>=production,staging] [--permissions …] [--expires-days 90]' })
  const user = app.admin.userByEmail(opts.email)
  if (!user || user.status !== 'active') throw new CliError(`No active user ${opts.email}`, { code: 'not_found' })
  // TES-446: one token reaches every organization of the user (instance admins: the instance scope), or the ones named
  // with --organizations, or the organizations of the projects named with --projects.
  const orgs = organizationsOf(app, { kind: 'user', user })
  const organizationIds = list(opts.organizations) ?? null
  for (const oid of organizationIds ?? []) if (!orgs.some((o) => o.organization.id === oid)) throw new CliError(`${opts.email} is not in organization ${oid}`, { code: 'organization_not_found', hint: `Organizations: ${orgs.map((o) => o.organization.id).join(', ') || 'none'}` })
  const mine = new Set(projectsForUser(app, user).map((p) => p.id))
  const projects = list(opts.projects) ?? null
  for (const pid of projects ?? []) if (!mine.has(pid)) throw new CliError(`${opts.email} is not a member of project ${pid}`, { code: 'bad_flag' })
  const parts: PartInput[] = (organizationIds ?? []).map((oid) => ({ organizationId: oid, projects: null, permissions: null }))
  for (const pid of projects ?? []) {
    const oid = app.admin.project(pid)!.organizationId
    const part = parts.find((p) => p.organizationId === oid)
    if (!part) parts.push({ organizationId: oid, projects: [pid], permissions: null })
    else if (part.projects) part.projects.push(pid)
    else part.projects = [pid]
  }
  const scope: CredentialScope = parts.length ? 'organizations' : user.isInstanceAdmin ? 'instance' : 'all'
  const permissions = (list(opts.permissions) ?? null) as Permission[] | null
  for (const p of permissions ?? []) if (!PERMISSIONS.includes(p)) throw new CliError(`Unknown permission ${p}`, { code: 'bad_flag', hint: `One of: ${PERMISSIONS.join(', ')}` })
  const writeScope = parseWriteScope(opts.writeScope) // TES-583
  if (permissions) assertWriteScopeAvailable(writeScope, permissions)
  const { datasets, projectDatasets } = parseDatasetArgs(opts.datasets)
  for (const [pid, names] of Object.entries(projectDatasets ?? {})) {
    if (!mine.has(pid)) throw new CliError(`${opts.email} is not a member of project ${pid}`, { code: 'bad_flag' })
    const known = new Set(app.admin.datasets(pid).map((d) => d.name))
    const unknown = names.filter((n) => !known.has(n))
    if (!names.length || unknown.length) throw new CliError(`Project ${pid}: unknown or missing datasets ${unknown.join(', ')}`, { code: 'bad_flag', hint: `Datasets: ${[...known].join(', ')}` })
  }
  const days = opts.expiresDays === 'never' ? null : numberFlag(opts.expiresDays, '--expires-days', { min: 1, max: 3650 }) ?? 90
  const { token, secret } = agents(app).credentials.createPersonal({
    userId: user.id, kind: 'pat', label: opts.label ?? 'CLI agent token', permissions: permissions ? [...new Set<Permission>(['content:read', ...permissions])] : null,
    datasets, projectDatasets, writeScope, expiresAt: days === null ? null : new Date(Date.now() + days * 864e5).toISOString(), scope, organizations: parts,
  })
  app.activity.record({ action: 'agent_token.created', actor: { kind: 'system', id: 'cli', label: 'separe CLI' }, target: { type: 'agent_token', id: token.id }, details: { label: token.label, user: user.email, scope, organizations: parts, datasets, projectDatasets, ...(writeScope ? { writeScope } : {}) } })
  return { token, secret, mcp: app.mcpSnippet(secret) }
}

/**
 * TES-475: `separe tokens create|list|revoke --instance`, the same as Server admin › Security › API. Runs on the server as the
 * system (recorded in the activity log as the separe CLI).
 */
function instanceTokensCli(app: App, cmd: string, id: string | undefined, v: Record<string, string | boolean | string[] | undefined>, json = false): number {
  const store = app.identity.instanceTokens
  const actor = { kind: 'system' as const, id: 'cli', label: 'separe CLI' }
  if (cmd === 'list') {
    const tokens = store.list().map((t) => ({ ...t, status: instanceTokenStatus(t) }))
    if (v.json) { console.log(JSON.stringify({ tokens }, null, 2)); return 0 }
    if (!tokens.length) { say('No instance tokens. Create one: separe tokens create --instance --scope read|ops --expires-days 90'); return 0 }
    printTable(tokens.map((t) => [t.id, `${t.prefix}…`, t.scope, t.status, t.expiresAt.slice(0, 10), t.lastUsedAt?.slice(0, 16).replace('T', ' ') ?? 'never', t.label]),
      { header: ['ID', 'PREFIX', 'SCOPE', 'STATUS', 'EXPIRES', 'LAST USED', 'LABEL'], status: [3] })
    return 0
  }
  if (cmd === 'revoke') {
    if (!id) throw new CliError('Pass the token id', { code: 'bad_request', hint: 'separe tokens list --instance shows the ids (itk_…)' })
    const t = store.get(id)
    if (!t) throw new CliError(`No instance token ${id}`, { code: 'not_found', hint: 'separe tokens list --instance shows the ids' })
    if (store.revoke(t.id, null)) app.activity.record({ action: 'instance_token.revoked', actor, target: { type: 'instance_token', id: t.id, label: t.label }, details: { label: t.label, scope: t.scope, prefix: t.prefix } })
    if (json) { console.log(JSON.stringify({ revoked: { id: t.id, label: t.label } }, null, 2)); return 0 }
    say(success(`Revoked ${t.id} (${t.label})`))
    return 0
  }
  const days = numberFlag(str(v['expires-days'] as string | undefined), '--expires-days', { min: 1, max: INSTANCE_TOKEN_MAX_DAYS }) ?? INSTANCE_TOKEN_DEFAULT_DAYS
  let input
  try {
    input = parseInstanceTokenInput({
      // TES-818: the description, address ranges and rate limit are set in Studio › Server admin › Security › API.
      scope: v.scope, expiresInDays: days, label: str(v.label as string | undefined),
      organizations: list(v.organizations as string | undefined) ?? null, ...readTypesFlag(str(v['read-types'] as string | undefined)),
    }, (oid) => !!app.identity.orgs.get(oid))
  } catch (e) {
    const err = e as { code?: string; message: string; hint?: string }
    throw new CliError(err.message, { code: err.code ?? 'bad_flag', hint: err.hint ?? 'separe tokens create --instance --scope read|ops --expires-days 90' })
  }
  const { token, secret } = store.create({ ...input, createdBy: null })
  app.activity.record({ action: 'instance_token.created', actor, target: { type: 'instance_token', id: token.id, label: token.label },
    details: { label: token.label, scope: token.scope, prefix: token.prefix, expiresAt: token.expiresAt, organizations: token.organizations, types: token.types, allowedIps: token.allowedIps, rateLimit: token.rateLimit } })
  const mcp = app.mcpSnippet(secret)
  if (json) { console.log(JSON.stringify({ token: { ...token, kind: 'instance', secret }, mcp: { url: mcp.url, claudeCode: mcp.claudeCode } }, null, 2)); return 0 }
  printCreated(`Created the instance token "${token.label}" (${token.id})`, [['Scope', token.scope], ['Expires', token.expiresAt], ['Organizations', token.organizations?.join(', ') ?? 'all'],
    ['Reads', token.types.read ? token.types.read.join(', ') : 'every type, private content included'], ...(token.allowedIps ? [['Allowed addresses', token.allowedIps.join(', ')] as [string, string]] : [])], mcp.claudeCode, secret)
  return 0
}
