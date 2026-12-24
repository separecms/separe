// SPDX-License-Identifier: MIT

// The `separe` command list: the help summary prints from it, and test/skills.test.ts checks that every
// `separe <command> [<subcommand>]` an agent skill mentions is listed here (and that this list matches the CLI).
// Adding a command or subcommand: dispatch it in src/cli.ts (or its module), add it here, document it in
// docs/reference/cli.md, and update the skills that should use it.

import { PIPED_WIDTH, wrap } from './layout.ts'

/** The sections of the top-level help, in their order. */
export const SERVER_GROUPS = ['Start', 'Website and code', 'Data', 'Server'] as const
export const CLIENT_GROUPS = ['Connect', 'Code', 'Content', 'Data'] as const

export interface CliCommand {
  name: string
  /** Subcommands, when the command takes one (`separe schema diff`), or the parts of `separe pull <part>`. */
  subcommands?: string[]
  /** TES-818: the section of `separe-server --help` it is listed under. */
  group: (typeof SERVER_GROUPS)[number]
  /** One line for the top-level help: what the command is for, no flags (`<command> --help` has them). */
  summary: string
  /**
   * AA (0.21): the part of the command in the client CLI of the separe package (sdk/cli/client.ts), which websites
   * and plugin repositories install: the subcommands it runs (all when absent), its section and summary there.
   * Commands without `client` run on the server only (`separe-server`, @separecms/server or the Docker image).
   */
  client?: { subcommands?: string[]; group: (typeof CLIENT_GROUPS)[number]; summary?: string }
}

// TES-818: 27 commands in four groups. A command that talks to a server lists `client`; the rest run where the server
// is installed. Every command's options are on its help page (./help-pages.ts, src/cli/help-pages.ts).
export const CLI_COMMANDS: CliCommand[] = [
  // Start
  { name: 'init', group: 'Start', summary: 'set up this server: .env, database, first admin and project' }, // WS-O
  { name: 'serve', group: 'Start', summary: 'start the server' },
  { name: 'doctor', group: 'Start', summary: 'check this server; --url: the way to another one',
    client: { group: 'Connect', summary: 'check the way to the server: health, versions, project, a query' } }, // WS-O; AA: --url
  { name: 'demo', subcommands: ['website'], group: 'Start', summary: 'the Demo site; demo website: its Next.js website',
    client: { subcommands: ['website'], group: 'Content', summary: 'the demo\'s Next.js website, set up and started' } }, // TES-818: was seed and example
  { name: 'upgrade', group: 'Start', summary: 'upgrade this server, or roll the upgrade back' }, // TES-355
  { name: 'updater', subcommands: ['serve', 'status'], group: 'Server', summary: 'the opt-in updater service (Update in the Studio)' }, // TES-775
  // Website and code
  { name: 'login', group: 'Website and code', summary: 'sign in through the browser (logout signs out)', client: { group: 'Connect' } }, // TES-344
  { name: 'logout', group: 'Website and code', summary: 'revoke and delete a stored login', client: { group: 'Connect' } },
  { name: 'whoami', group: 'Website and code', summary: 'who the stored login is: user, projects, permissions', client: { group: 'Connect' } },
  { name: 'agents', subcommands: ['mcp', 'skills'], group: 'Website and code', summary: 'add Separe to your coding agents: the MCP server and the skills', client: { group: 'Connect' } }, // TES-818
  { name: 'schema', subcommands: ['diff', 'deploy', 'pull'], group: 'Website and code', summary: 'the schema, the Structure and the dashboard as code', client: { group: 'Code' } },
  { name: 'deploy', group: 'Website and code', summary: 'schema, settings, automations and dictionary to the server', client: { group: 'Code' } }, // TES-818
  { name: 'pull', subcommands: ['settings', 'automations', 'routes', 'firewall'], group: 'Website and code', summary: 'the server\'s settings, automations, routes or firewall as files', client: { group: 'Code' } }, // TES-818
  { name: 'typegen', group: 'Website and code', summary: 'TypeScript types for the schema and your queries', client: { group: 'Code' } },
  { name: 'graphql', subcommands: ['schema'], group: 'Website and code', summary: 'the GraphQL schema of a project, as text', client: { group: 'Code' } }, // TES-756
  { name: 'documents', subcommands: ['validate', 'query', 'get', 'create', 'patch', 'publish', 'unpublish', 'delete'], group: 'Website and code', summary: 'query, get, create, patch, publish, unpublish, delete, validate',
    client: { subcommands: ['query', 'get', 'create', 'patch', 'publish', 'unpublish', 'delete'], group: 'Content', summary: 'query, get, create, patch, publish, unpublish, delete' } },
  { name: 'media', subcommands: ['upload'], group: 'Website and code', summary: 'upload files to the media library', client: { group: 'Content' } }, // TES-705
  { name: 'cors', subcommands: ['list', 'add', 'remove'], group: 'Website and code', summary: 'the browser origins allowed to call the API', client: { group: 'Content' } },
  { name: 'digest', subcommands: ['list', 'preview', 'send'], group: 'Website and code', summary: 'scheduled email digests: list, preview, send now', client: { group: 'Content' } }, // TES-819
  { name: 'api', group: 'Website and code', summary: 'call any HTTP route', client: { group: 'Content' } }, // TES-517
  // Data
  { name: 'dataset', subcommands: ['list', 'export', 'import', 'promote'], group: 'Data', summary: 'list, export, import (Separe, Sanity, NDJSON, Notion), promote', client: { group: 'Data' } },
  { name: 'backup', subcommands: ['create', 'list', 'show', 'delete', 'restore', 'prune', 'send', 'targets', 'schedule', 'server'], group: 'Data', summary: 'project snapshots, their targets and schedules; server backups',
    client: { subcommands: ['create', 'list', 'show', 'delete', 'restore', 'prune', 'send'], group: 'Data', summary: 'project snapshots: create, list, show, restore, prune, send' } },
  { name: 'migration', subcommands: ['run', 'rename-field', 'import-acf'], group: 'Data', summary: 'content migrations, field renames, ACF imports',
    client: { subcommands: ['rename-field'], group: 'Data', summary: 'field renames (migration run: where the server is installed)' } },
  // Server
  { name: 'instance', subcommands: ['on', 'off', 'address', 'base-domain', 'move'], group: 'Server', summary: 'address, modules and sign-in methods on or off, move the storage' }, // TES-818
  { name: 'project', subcommands: ['create', 'list'], group: 'Server', summary: 'create and list projects' }, // TES-698
  { name: 'tokens', subcommands: ['create', 'list', 'revoke'], group: 'Server', summary: 'project, personal and instance tokens' },
  { name: 'users', subcommands: ['create', 'reset-link'], group: 'Server', summary: 'create a user; a one-time password link' },
  { name: 'organizations', subcommands: ['sso'], group: 'Server', summary: 'single sign-on of the organizations; turn it off when nobody gets in' }, // TES-582
  { name: 'database', subcommands: ['status', 'optimize', 'check', 'vacuum', 'reindex', 'unlock', 'rebuild-search'], group: 'Server', summary: 'status, maintenance, the search index' }, // TES-460
  { name: 'analytics', subcommands: ['status', 'setup'], group: 'Server', summary: 'where the analytics are kept: SQLite or Postgres' }, // TES-995
  { name: 'firewall', subcommands: ['block', 'unblock', 'update-lists'], group: 'Server', summary: 'bans, blocks and the curated lists' },
  { name: 'embeds', subcommands: ['refresh'], group: 'Server', summary: 're-resolve stale embed previews (cron)' }, // WS-G (TES-179)
]

/** The options every command takes, printed once at the end of the top-level help (docs/reference/cli.md#global-options). */
export const GLOBAL_OPTIONS = ['--url', '--project', '--token', '--dataset', '--config', '--json', '--dry-run', '--yes', '--no-color']
export const CLIENT_GLOBAL_OPTIONS = ['--url', '--project', '--token', '--dataset', '--config', '--json', '--no-color']

/**
 * What people type for a command that has another name: common words from other tools, and (TES-818) the commands
 * and subcommands of earlier releases. unknownCommand() suggests the command on the right; the old name still fails.
 */
export const OTHER_NAMES: Record<string, string> = {
  start: 'serve', server: 'serve', run: 'serve', dev: 'serve', setup: 'init', install: 'init', create: 'init', update: 'upgrade', check: 'doctor', status: 'doctor',
  user: 'users create', export: 'dataset export', import: 'dataset import', promote: 'dataset promote', datasets: 'dataset list',
  snapshot: 'backup create', snapshots: 'backup list', backups: 'backup list', targets: 'backup targets', schedule: 'backup schedule', migrations: 'database status',
  push: 'deploy', diff: 'schema diff', validate: 'documents validate', query: 'documents query', types: 'typegen', signin: 'login', website: 'demo website', signout: 'logout',
  auth: 'instance', 'magic-link': 'instance', mcp: 'agents mcp', skills: 'agents skills', seed: 'demo', example: 'demo website', 'site-address': 'instance address',
  modules: 'instance', 'sign-in': 'instance', storage: 'instance move', search: 'database rebuild-search', reindex: 'database rebuild-search',
  routes: 'pull routes', automations: 'deploy', i18n: 'deploy', plugins: 'deploy', 'preview-links': 'api', settings: 'pull settings',
  // subcommands that moved (TES-818): `separe <command> <subcommand>`
  'schema owner': 'schema diff', 'schema import-acf': 'migration import-acf', 'project settings': 'deploy', 'firewall pull': 'pull firewall', 'firewall lists': 'firewall',
  'firewall bans': 'firewall', 'database migrations': 'database status', 'database analyze': 'database optimize', 'backup inspect': 'backup show', 'backup diff': 'backup show',
  'backup download': 'backup show', 'media warm': 'media upload', 'automations test': 'api', 'routes rebuild': 'api', 'routes pull': 'pull routes', 'automations pull': 'pull automations',
  'automations push': 'deploy', 'automations validate': 'deploy', 'i18n extract': 'deploy', 'plugins list': 'deploy', 'skills install': 'agents skills', 'skills list': 'agents skills',
  'mcp configure': 'agents mcp', 'search reindex': 'database rebuild-search', 'search status': 'database status', 'storage move': 'instance move', 'modules list': 'instance',
  'modules on': 'instance on', 'modules off': 'instance off', 'sign-in list': 'instance', 'sign-in on': 'instance on', 'sign-in off': 'instance off',
  'site-address show': 'instance', 'site-address check': 'instance address', 'site-address set': 'instance address', 'site-address base-domain': 'instance base-domain',
  'preview-links list': 'api', 'preview-links create': 'api', 'preview-links extend': 'api', 'preview-links revoke': 'api',
}

/** TES-818: the runnable line for a command that moved to the MCP tools or `separe api`, with the route. */
const API_FOR: Record<string, string> = {
  'automations test': 'separe api POST automations/dry-run --data \'{"id": "<id>"}\' (or the MCP tool test_automation)',
  'routes rebuild': 'separe api POST routes/rebuild',
  'preview-links': 'separe api GET preview-links (or the MCP tools create_preview_link, list_preview_links, update_preview_link, revoke_preview_links)',
}

/** Edit distance (insert, delete, replace, swap of neighbours) between two short words. */
export function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
  }
  return d[a.length][b.length]
}

/**
 * The commands a mistyped or unknown word most likely means, best first (at most three), as "demo" or "backup restore":
 * another name for a command (OTHER_NAMES: also the commands of earlier releases, `schema owner`), a command name
 * within a typo or two, a command the word starts, and the commands that have the word as a subcommand
 * (`restore` → `backup restore`).
 */
export function suggestCommands(input: string, commands: { name: string; subcommands?: string[] }[] = CLI_COMMANDS): string[] {
  const word = input.toLowerCase()
  const names = commands.map((c) => c.name)
  const found: string[] = []
  const other = OTHER_NAMES[word]
  if (other && names.includes(other.split(' ')[0])) found.push(other)
  if (word.includes(' ')) return found
  const close = names.map((n) => ({ n, d: distance(word, n) })).filter((x) => x.d <= (x.n.length <= 4 ? 1 : 2)).sort((a, b) => a.d - b.d).map((x) => x.n)
  found.push(...close, ...(word.length >= 3 ? names.filter((n) => n.startsWith(word)) : []))
  for (const c of commands) if (c.subcommands?.includes(word)) found.push(`${c.name} ${word}`)
  return [...new Set(found)].slice(0, 3)
}

/**
 * The message and hint for a command that does not exist: `{ message, hint }`. TES-818: the hint is the "Next:" line,
 * a command to run: the likely command, else where the list is. A command that moved to `separe api` names the route.
 */
export function unknownCommand(input: string, commands: { name: string; subcommands?: string[] }[] = CLI_COMMANDS): { message: string; hint: string } {
  const api = API_FOR[input] ?? API_FOR[input.split(' ')[0]]
  if (api && commands.some((c) => c.name === 'api')) return { message: `Unknown command: separe ${input}`, hint: `${api} (separe --help lists the commands)` }
  const likely = suggestCommands(input, commands)
  return {
    message: `Unknown command: separe ${input}`,
    hint: likely.length ? `${likely.map((c) => `separe ${c}`).join(' or ')} (separe --help lists the commands)` : 'separe --help lists the commands',
  }
}

/**
 * TES-818: the error for `separe <command> <subcommand>` when the subcommand does not exist: the command it moved to
 * (OTHER_NAMES), else the command's help. Code unknown_command; exit code 1.
 */
export function unknownSubcommand(cmd: string, sub: string): { message: string; hint: string; code: 'unknown_command' } {
  const moved = OTHER_NAMES[`${cmd} ${sub}`] || API_FOR[`${cmd} ${sub}`] ? unknownCommand(`${cmd} ${sub}`) : null
  return { message: `Unknown command: separe ${cmd} ${sub}`, hint: moved?.hint ?? `separe ${cmd} --help (it lists the subcommands and options)`, code: 'unknown_command' }
}

/** One section of the top-level help: a heading and a line per command (name, then the summary from column 14). */
function section(heading: string, rows: [string, string][], width: number): string {
  return `${heading}\n${rows.map(([name, summary]) => name.length + 4 <= 14 ? `  ${name.padEnd(12)}${wrapText(summary, width, 14, 14).slice(14)}` : `  ${name}\n${wrapText(summary, width, 14, 14)}`).join('\n')}`
}

/**
 * TES-818: the help of the server CLI, laid out for `width` columns (helpWidth: the terminal, or 80 when piped): the
 * commands in four groups, one line each, then the options every command takes. Usage lines are `<command> --help`.
 */
export function cliHelp(width = helpWidth()): string {
  const groups = SERVER_GROUPS.map((g) => section(g, CLI_COMMANDS.filter((c) => c.group === g).map((c) => [c.name, c.summary]), width))
  return `Separe CMS

${groups.join('\n\n')}

${wrapText(`Every command: ${GLOBAL_OPTIONS.join(' ')}`, width, 0, 2)}
${wrapText('separe <command> --help shows its options. Docs: https://separe.dev/docs/reference/cli', width, 0, 2)}`
}

/** AA (0.21): the commands of the client CLI (sdk/cli/client.ts) with the subcommands it runs. */
export function clientCommands(): { name: string; subcommands?: string[]; group: (typeof CLIENT_GROUPS)[number]; summary: string }[] {
  return CLI_COMMANDS.filter((c) => c.client).map((c) => ({ name: c.name, subcommands: c.client!.subcommands ?? c.subcommands, group: c.client!.group, summary: c.client!.summary ?? c.summary }))
}

/**
 * TES-746: whether a command line runs a website-side command, which reads ./.env.local before ./.env in both CLIs: a
 * command (and subcommand) the client CLI runs. `doctor` checks this machine's server unless it has --url; `dataset`,
 * `backup` and `migration` work on this machine's data unless they have --url (TES-818).
 */
export function readsSiteEnv(argv: string[]): boolean {
  const [cmd, ...rest] = argv
  const c = clientCommands().find((x) => x.name === cmd)
  if (!c) return false
  if (cmd === 'doctor' || c.group === 'Data') return rest.some((a) => a === '--url' || a.startsWith('--url='))
  const sub = rest.find((a) => !a.startsWith('-'))
  if (cmd === 'demo') return sub === 'website' // the bare demo seeds this server's data directory
  const all = CLI_COMMANDS.find((x) => x.name === cmd)!.subcommands
  return !sub || !all?.includes(sub) || !!c.subcommands?.includes(sub)
}

/** TES-818: the help of the client CLI: its commands in four groups, the options every command takes, and where the server's commands run. */
export function clientHelp(width = helpWidth()): string {
  const groups = CLIENT_GROUPS.map((g) => section(g, clientCommands().filter((c) => c.group === g).map((c) => [c.name === 'demo' ? 'demo website' : c.name, c.summary]), width))
  return `Separe CLI: your website's commands against a Separe server.

${groups.join('\n\n')}

${wrapText(`Every command: ${CLIENT_GLOBAL_OPTIONS.join(' ')}`, width, 0, 2)}
${wrapText('Server commands (init, serve, instance, backup server …) run where the server is installed: npx separe-server <command>', width, 0, 2)}
${wrapText('separe <command> --help shows its options. Docs: https://separe.dev/docs/reference/cli', width, 0, 2)}`
}

// ------------------------------------------------------------------ help layout (TES-380)

/** The width help is laid out for: the terminal's columns, 80 when piped or unknown (TES-811), between 60 and 110. */
export function helpWidth(columns: number | undefined = process.stdout.isTTY ? process.stdout.columns : undefined): number {
  return Math.max(60, Math.min(110, columns || PIPED_WIDTH))
}

/**
 * Word-wraps `text` to `width` columns: the first line starts after `first` spaces, every further line after `rest`
 * spaces, so wrapped text never falls back to column 0. ANSI colour codes do not count towards the width; a word longer
 * than a line is never broken (TES-811): it gets a line of its own.
 */
export const wrapText = wrap

/**
 * Two columns: the usage at column 2, the description from column `col` with a hanging indent. A usage too long for
 * the left column gets its own line(s) (wrapped under column 6) and the description starts on the next line at `col`.
 * A row without a description is printed as a heading at column 2.
 */
export function helpTable(rows: [string, string][], width: number, maxCol = 54): string {
  const fit = rows.map(([u]) => u.length).filter((n) => n + 4 <= Math.min(maxCol, Math.floor(width / 2)))
  const col = Math.min(maxCol, Math.floor(width / 2), Math.max(0, ...fit) + 4)
  return rows.map(([usage, summary]) => {
    if (!summary) return wrapText(usage, width, 2, 6)
    if (usage.length + 4 <= col) return `  ${usage.padEnd(col - 2)}${wrapText(summary, width, col, col).slice(col)}`
    return `${wrapText(usage, width, 2, 6)}\n${wrapText(summary, width, col, col)}`
  }).join('\n')
}
