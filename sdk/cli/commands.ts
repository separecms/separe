// SPDX-License-Identifier: MIT

// The `separe` command list: the help summary prints from it, and test/skills.test.ts checks that every
// `separe <command> [<subcommand>]` an agent skill mentions is listed here (and that this list matches the CLI).
// Adding a command or subcommand: dispatch it in src/cli.ts (or its module), add it here, document it in
// docs/reference/cli.md, and update the skills that should use it.

export interface CliCommand {
  name: string
  /** Subcommands, when the command takes one (`separe schema diff`). */
  subcommands?: string[]
  /** Help lines: [usage, summary]. */
  help: [string, string][]
  /**
   * AA (0.21): the part of the command in the client CLI of the separe package (sdk/cli/client.ts), which websites
   * and plugin repositories install: the subcommands it runs (all when absent) and its help lines. Commands without
   * `client` run on the server only (`separe-server`, @separecms/server or the Docker image).
   */
  client?: { subcommands?: string[]; help: [string, string][] }
}

export const CLI_COMMANDS: CliCommand[] = [
  { name: 'init', help: [['separe init [--yes | --config setup.json] [--template clean|blog] [--dry-run] [--json]', 'set up an instance: .env, secrets, database, email, first admin and project, starter schema']] }, // WS-O
  { name: 'doctor', help: [
    ['separe doctor [--json] [--offline] [--send-test <email>]', 'check the configuration, storage, email, URL, clock, disk and backups'],
    ['separe doctor --url <server> [--project --token]', 'check the way to a running server: health, versions, project, a query'],
  ], client: { help: [['separe doctor [--url <server> --project <id> --token <token>] [--json]', 'check the way to the server: health, versions, project, a query']] } }, // WS-O; AA: --url
  { name: 'serve', help: [['separe serve', 'start the server (SQLite or Postgres, multi-project, multi-user)']] },
  { name: 'seed', help: [['separe seed [--fetch-media] [--media-cache <dir|off>] [--organization <name> [--refresh [--dry-run]]]', 'the Demo site: schema, content, images and settings for every feature (--fetch-media: real photos and videos from Pexels into the demo media cache first; --refresh: an organization\'s Demo site back to the current demo content, accounts untouched)']] },
  // TES-780 (sdk/cli/example.ts): the demo's website next to any server
  { name: 'example', help: [['separe example [dir] [--url <server> --project <id>] [--ref <tag> | --from <folder>] [--no-install] [--no-start] [--dry-run] [--json]', 'the demo\'s website: the Next.js example of the server\'s release, its tokens and .env.local, installed and started on localhost:3000 (Preview shows it)']],
    client: { help: [['separe example [dir] [--url <server> --project <id>] [--ref <tag> | --from <folder>] [--no-install] [--no-start] [--dry-run] [--json]', 'the demo\'s website: the Next.js example of the server\'s release, its tokens and .env.local, installed and started on localhost:3000 (admin token)']] } },
  // TES-355 (src/cli/upgrade.ts): npm installs upgrade themselves with a backup first; Docker and git checkouts get the steps
  { name: 'upgrade', help: [['separe upgrade [--to <version|tgz>] [--dry-run] [--yes] [--rollback] [--restart <unit>] [--json]', 'upgrade an npm install: changelog span, database backup, npm install, verify; --rollback undoes it']] },
  { name: 'site-address', subcommands: ['show', 'check', 'set', 'base-domain'], help: [ // TES-396 (src/cli/site-address.ts)
    ['separe site-address show | check <address> [--json]', 'the address of this server; check: DNS and a token round-trip through it'],
    ['separe site-address set <address> [--dry-run] [--grace-days 30] [--skip-checks] [--skip-certificate]', 'move the server to a new address (certificate, switch, 301 from the old one)'],
    ['separe site-address base-domain <domain | off> [--dry-run]', 'project hosts: https://<projectId>.<domain>/v1/… (needs a wildcard DNS record)'],
  ] },
  { name: 'modules', subcommands: ['list', 'on', 'off'], help: [ // TES-517 (src/cli/modules.ts)
    ['separe modules list [--json]', 'the optional modules of this server and whether each is on'],
    ['separe modules on|off <module> [<module> …]', 'turn modules on or off for the whole server (off firewall: the way out of a firewall lockout)'],
  ] },
  { name: 'sign-in', subcommands: ['list', 'on', 'off'], help: [ // TES-537 (src/cli/sign-in.ts)
    ['separe sign-in list [--json]', 'the sign-in methods of this server (password, magic_link) and whether each is on'],
    ['separe sign-in on|off <method> [<method> …]', 'turn sign-in methods on or off (on password: the way back in when nobody can sign in)'],
  ] },
  { name: 'users', subcommands: ['create', 'reset-link'], help: [['separe users create --email --password [--name] [--admin]', 'a user in the database'], ['separe users reset-link <address> [--json]', 'a one-time link that sets the account\'s password (the way back in)']] },
  { name: 'tokens', subcommands: ['create', 'list', 'revoke'], help: [
    ['separe tokens create --project <id> [--role editor | --permissions a,b] [--datasets a,b]', 'an API token (+ MCP connect command)'],
    ['separe tokens create --personal --email <user> [--projects p1,p2] [--datasets <project>=a,b]', 'personal agent token, datasets per project'],
    ['separe tokens create --instance --scope read|ops [--expires-days 90]', 'instance token (tsi_…) for the whole server'], // TES-475
    ['separe tokens list|revoke --instance [<id>]', 'list or revoke instance tokens'],
  ] },
  // TES-535 (sdk/cli/project.ts): project settings as code
  { name: 'project', subcommands: ['create', 'list', 'settings'], help: [ // TES-698 (src/cli/project.ts): create and list on the server
    ['separe project create <name> [--dataset <name>] [--organization <id>] [--json]', 'a new, empty project (local, or --url --token with an organization token); prints its id and the next steps'],
    ['separe project list [--archived include|only] [--json]', 'the projects of this server'],
    ['separe project settings pull|diff|push [--file separe.settings.json]', 'project settings, plugin options, roles and webhooks as one reviewable file (no secrets)'],
  ], client: { subcommands: ['settings'], help: [['separe project settings pull|diff|push [--file separe.settings.json]', 'project settings, plugin options, roles and webhooks as one file (admin token)']] } },
  { name: 'cors', subcommands: ['list', 'add', 'remove'], help: [['separe cors list|add|remove [<origin>]', 'browser origins allowed to call the API (remote: --url --project --token, or local)']],
    client: { help: [['separe cors list|add|remove [<origin>]', 'browser origins allowed to call the API (admin token)']] } },
  { name: 'search', subcommands: ['reindex', 'status'], help: [ // TES-432 (src/cli/search.ts)
    ['separe search reindex [--project <id>] [--dataset <name>]', 'rebuild the full-text search index (every project and dataset without flags)'],
    ['separe search status [--project <id>] [--json]', 'the search index of each dataset and the engine\'s features (typo tolerance, words inside words)'],
  ] },
  { name: 'media', subcommands: ['warm', 'upload'], help: [
    ['separe media warm --document <id> | --assets <ids> | --all [--dataset <name>] [--dry-run] [--wait]', 'make the image sizes websites ask for before the first visitor (remote: --url --project --token, or local)'],
    ['separe media upload <file> [<file> …] [--alt <text>] [--title <text>] [--folder <path>] [--json]', 'upload files to the media library and print their asset ids (remote: --url --project --token, or local)'],
  ], // TES-707, TES-705 (sdk/cli/media.ts)
    client: { help: [
      ['separe media warm --document <id> | --assets <ids> | --all [--dataset <name>] [--dry-run] [--wait]', 'make the image sizes websites ask for before the first visitor (token with assets:write)'],
      ['separe media upload <file> [<file> …] [--alt <text>] [--title <text>] [--folder <path>] [--json]', 'upload files to the media library and print their asset ids (token with assets:write)'],
    ] } },
  { name: 'preview-links', subcommands: ['list', 'create', 'extend', 'revoke'], help: [ // TES-561 (sdk/cli/preview-links.ts)
    ['separe preview-links list|create|extend|revoke', 'links that show a draft or a release to someone without an account (the preview_links module; remote: --url --project --token, or local)'],
  ], client: { help: [['separe preview-links list|create|extend|revoke', 'links that show a draft or a release to someone without an account (token with preview:share)']] } },
  { name: 'embeds', subcommands: ['refresh'], help: [['separe embeds refresh --project <id> [--older-than-days 30] [--dry-run]', 're-resolve stale embed previews (cron)']] }, // WS-G (TES-179)
  { name: 'typegen', help: [['separe typegen --project <id> [--url http://cms --token t] | --schema schema.json [--out types.ts] [--queries "src/**/*.ts"]', 'TypeScript types; flags default to SEPARE_PROJECT_ID, SEPARE_URL, SEPARE_READ_TOKEN']],
    client: { help: [['separe typegen [--url <server> --project <id>] [--out types.ts] [--queries "src/**/*.ts"]', 'TypeScript types of the schema deployed on the server (SEPARE_URL, SEPARE_PROJECT_ID, or separe.config.ts)']] } },
  { name: 'documents', subcommands: ['validate', 'query', 'get', 'create', 'patch', 'publish', 'unpublish', 'delete'], help: [
    ['separe documents validate [--project <id>]', 'CI check: exits 1 if published content is invalid'],
    ['separe documents query \'<GROQ>\' | get <id>', 'query or fetch documents (remote: --url --project --token, or local)'],
    ['separe documents create <file | -> | patch <id> [<file>] [--set path=value]', 'write documents from a JSON or NDJSON file or standard input (--dry-run, --json)'],
    ['separe documents publish | unpublish | delete <id> [<id> …]', 'the draft lifecycle, one transaction (--dry-run, --json)'],
  ], client: { subcommands: ['query', 'get', 'create', 'patch', 'publish', 'unpublish', 'delete'], help: [
    ['separe documents query \'<GROQ>\' | get <id>', 'query or fetch documents (--url --project --token)'],
    ['separe documents create <file | -> | patch <id> [<file>] [--set path=value]', 'write documents from a JSON or NDJSON file or standard input (--dry-run, --json)'],
    ['separe documents publish | unpublish | delete <id> [<id> …]', 'the draft lifecycle, one transaction (--dry-run, --json)'],
  ] } },
  { name: 'schema', subcommands: ['diff', 'deploy', 'pull', 'owner', 'import-acf'], help: [
    ['separe schema diff|deploy|pull', 'schema and Structure as code against --url/--project or this machine\'s data (see separe schema --help); pull --format ts writes defineType / defineForm, --format structure the Structure'],
    ['separe schema owner [code|live]', 'who owns the schema: code (deploy) or live (Studio, MCP); admin token to change'],
    ['separe schema import-acf <file>', 'convert an ACF field group export to Sanity-style types [--out schema.ts]'],
  ], client: { subcommands: ['diff', 'deploy', 'pull', 'owner'], help: [
    ['separe schema diff|deploy|pull', 'schema and Structure as code against the server (--url --project --token or separe.config.ts; see separe schema --help)'],
    ['separe schema owner [code|live]', 'who owns the schema: code (deploy) or live (Studio, MCP); admin token to change'],
  ] } },
  { name: 'plugins', subcommands: ['list'], help: [['separe plugins list', 'installed plugins vs. the plugins in separe.config.*']],
    client: { help: [['separe plugins list', 'plugins on the server vs. the plugins in separe.config.*']] } },
  { name: 'skills', subcommands: ['list', 'install'], help: [['separe skills list|install [--dir .claude/skills] [--audience client|server|all] [--from package|github] [--plugins --url <server>]', 'agent skills for Claude Code, Cursor, Codex and other agents (--plugins: also those of a server\'s plugins)']],
    client: { help: [['separe skills list|install [--dir .claude/skills] [--from package|github] [--plugins --url <server>]', 'agent skills for Claude Code, Cursor, Codex and other agents (--plugins: also those of a server\'s plugins)']] } },
  // TES-344: browser login for the CLI and MCP setup for coding agents (sdk/cli/login.ts, sdk/cli/mcp-configure.ts)
  { name: 'login', help: [['separe login [--url <instance>] [--no-browser] [--skills] [--mcp]', 'sign in through the browser (OAuth); later commands use the stored login']], client: { help: [['separe login [--url <instance>] [--no-browser] [--skills] [--mcp]', 'sign in through the browser (OAuth); later commands use the stored login']] } },
  { name: 'logout', help: [['separe logout [--url <instance> | --all]', 'revoke and delete a stored login']], client: { help: [['separe logout [--url <instance> | --all]', 'revoke and delete a stored login']] } },
  { name: 'whoami', help: [['separe whoami [--url <instance>] [--json]', 'who the stored login is: user, auth method, projects and permissions']], client: { help: [['separe whoami [--url <instance>] [--json]', 'who the stored login is: user, auth method, projects and permissions']] } },
  { name: 'mcp', subcommands: ['configure'], help: [['separe mcp configure [--url <instance>] [--client <ids>] [--scope user|project] [--project <id>] [--dry-run]', 'add the Separe MCP server to Claude Code, Cursor, VS Code, Codex and others (OAuth)']],
    client: { help: [['separe mcp configure [--url <instance>] [--client <ids>] [--scope user|project] [--project <id>] [--dry-run]', 'add the Separe MCP server to Claude Code, Cursor, VS Code, Codex and others (OAuth)']] } },
  // TES-517 (B16): one command for every HTTP route (sdk/cli/api.ts), instead of a command per route
  { name: 'api', help: [['separe api <METHOD> <path> [--data <JSON|@file|->] [--query key=value]', 'call any HTTP route (remote: --url --project --token, or local); a path without a leading slash is under /v1/projects/<project>/']],
    client: { help: [['separe api <METHOD> <path> [--data <JSON|@file|->] [--query key=value]', 'call any HTTP route of the server; a path without a leading slash is under /v1/projects/<project>/']] } },
  // 0.17: data ops grouped like Sanity's CLI (src/cli/dataops.ts)
  { name: 'dataset', subcommands: ['list', 'export', 'import', 'promote'], help: [['separe dataset list|export|import|promote', 'datasets: export and import archives (Separe, Sanity, NDJSON, a Notion export), a selection of documents (--ids, --query), promote staging → production']] },
  { name: 'backup', subcommands: ['create', 'list', 'inspect', 'diff', 'download', 'delete', 'restore', 'prune', 'send', 'targets', 'schedule', 'server'], help: [
    ['separe backup create|list|inspect|diff|download|delete|restore|prune', 'snapshots (separe backup --help)'],
    ['separe backup send --target <separe target>', 'send a snapshot to another Separe server and restore it there'],
    ['separe backup targets|schedule …', 'backup targets (local, S3, SFTP, FTP, rclone, another Separe) and snapshot schedules'],
    ['separe backup server create|list|status|verify|restore', 'backups of the whole server; restore with the server stopped'], // TES-430
  ] },
  { name: 'migration', subcommands: ['run', 'rename-field'], help: [['separe migration run <file>|rename-field', 'content migrations: defineMigration() modules, field renames [--dry-run]']] },
  { name: 'database', subcommands: ['migrations', 'status', 'optimize', 'analyze', 'check', 'vacuum', 'reindex', 'unlock'], help: [ // TES-460; TES-654: migrations
    ['separe database migrations [--json]', 'schema migrations of the database: applied, pending on the next start, squashed baselines, unknown ones'],
    ['separe database status|optimize|analyze|check|vacuum|reindex', 'database maintenance on the server: [--database main|analytics] [--dry-run] [--yes]'],
    ['separe database unlock [--force]', 'clear a stuck maintenance lock and saving pause'],
  ] },
  { name: 'storage', subcommands: ['move'], help: [['separe storage move --to postgres://…|s3', 'move the data to Postgres, media to S3']] },
  { name: 'routes', subcommands: ['pull', 'rebuild'], help: [['separe routes pull|rebuild', 'routing snapshot for the Next proxy / re-sync the route index']],
    client: { subcommands: ['pull'], help: [['separe routes pull [--out separe.routing.json]', 'routing snapshot for the Next proxy (createSepareProxy)']] } },
  { name: 'automations', subcommands: ['pull', 'push', 'validate', 'test'], help: [ // TES-281 (WS-M)
    ['separe automations validate|push|pull [--dir automations]', 'automations as code: offline checks, save drafts (--dry-run, --enable), pull'],
    ['separe automations test <id|file.json>', 'dry run of one automation (remote: --url --project --token, or local)'],
  ] },
  { name: 'i18n', subcommands: ['extract'], help: [ // WS-I 0.15
    ['separe i18n extract [paths…] [--dry-run]', 'find t(\'key\', params, \'Fallback\') calls in code; list new, existing and unused keys; register the new ones'],
  ] },
  { name: 'firewall', subcommands: ['pull', 'lists', 'block', 'unblock', 'bans'], help: [
    ['separe firewall pull', 'website rule snapshot for withSepareFirewall [--url --project --token --out]'],
    ['separe firewall block|unblock <address|range>', 'ban a client (--duration 1h|24h|7d) or block it for good (permanent); unblock lifts both [--scope --reason --dry-run]'],
    ['separe firewall bans', 'every ban of every scope: target, reason, until, hits'],
    ['separe firewall lists [update]', 'curated user-agent lists: show, or update from --file / --from-sources / SEPARE_FIREWALL_LISTS_URL'],
    ['separe firewall lists sources [set]', 'public list sources (ai-robots-txt, crawler-user-agents): show, or choose with set <ids|none>'],
  ], client: { subcommands: ['pull'], help: [['separe firewall pull [--out separe.firewall.json]', 'website rule snapshot for withSepareFirewall']] } },
]

/**
 * What people type for a command that has another name: common words from other tools.
 * unknownCommand() suggests the command on the right.
 */
const OTHER_NAMES: Record<string, string> = {
  start: 'serve', server: 'serve', run: 'serve', dev: 'serve', setup: 'init', install: 'init', create: 'init', update: 'upgrade', check: 'doctor', status: 'doctor',
  user: 'users create', export: 'dataset export', import: 'dataset import',
  promote: 'dataset promote', datasets: 'dataset list', preview: 'preview-links list', share: 'preview-links create', snapshot: 'backup create', snapshots: 'backup list', backups: 'backup list',
  targets: 'backup targets', schedule: 'backup schedule', migrations: 'database migrations',
  deploy: 'schema deploy', validate: 'documents validate', query: 'documents query', types: 'typegen', signin: 'login', website: 'example', signout: 'logout', auth: 'sign-in list', 'magic-link': 'sign-in list', // TES-537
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
 * The commands a mistyped or unknown word most likely means, best first (at most three), as "seed" or "backup restore":
 * another name for a command (OTHER_NAMES), a command name within a typo or two, a command the word starts, and the
 * commands that have the word as a subcommand (`restore` → `backup restore`).
 */
export function suggestCommands(input: string, commands: { name: string; subcommands?: string[] }[] = CLI_COMMANDS): string[] {
  const word = input.toLowerCase()
  const names = commands.map((c) => c.name)
  const found: string[] = []
  const other = OTHER_NAMES[word]
  if (other && names.includes(other.split(' ')[0])) found.push(other)
  const close = names.map((n) => ({ n, d: distance(word, n) })).filter((x) => x.d <= (x.n.length <= 4 ? 1 : 2)).sort((a, b) => a.d - b.d).map((x) => x.n)
  found.push(...close, ...(word.length >= 3 ? names.filter((n) => n.startsWith(word)) : []))
  for (const c of commands) if (c.subcommands?.includes(word)) found.push(`${c.name} ${word}`)
  return [...new Set(found)].slice(0, 3)
}

/** The message and hint for a command that does not exist: `{ message, hint }` with the likely commands, else where the list is. */
export function unknownCommand(input: string, commands: { name: string; subcommands?: string[] }[] = CLI_COMMANDS): { message: string; hint: string } {
  const likely = suggestCommands(input, commands)
  return {
    message: `Unknown command: separe ${input}`,
    hint: likely.length ? `Did you mean ${likely.map((c) => `separe ${c}`).join(' or ')}? separe --help lists the commands` : 'separe --help lists the commands',
  }
}

/** The help of the server CLI, laid out for `width` columns (helpWidth: the terminal, or 100 when piped). */
export function cliHelp(width = helpWidth()): string {
  return `Separe CMS\n\n${helpTable(CLI_COMMANDS.flatMap((c) => c.help), width, 40)}`
}

/** AA (0.21): the commands of the client CLI (sdk/cli/client.ts) with the subcommands it runs. */
export function clientCommands(): { name: string; subcommands?: string[]; help: [string, string][] }[] {
  return CLI_COMMANDS.filter((c) => c.client).map((c) => ({ name: c.name, subcommands: c.client!.subcommands ?? c.subcommands, help: c.client!.help }))
}

/**
 * TES-746: whether a command line runs a website-side command, which reads ./.env.local before ./.env in both CLIs: a
 * command (and subcommand) the client CLI runs. `doctor` checks this machine's server unless it has --url.
 */
export function readsSiteEnv(argv: string[]): boolean {
  const [cmd, ...rest] = argv
  const c = clientCommands().find((x) => x.name === cmd)
  if (!c) return false
  if (cmd === 'doctor') return rest.some((a) => a === '--url' || a.startsWith('--url='))
  const sub = rest.find((a) => !a.startsWith('-'))
  const all = CLI_COMMANDS.find((x) => x.name === cmd)!.subcommands
  return !sub || !all?.includes(sub) || !!c.subcommands?.includes(sub)
}

/** The help of the client CLI: its commands, then the server's commands it does not run. */
export function clientHelp(width = helpWidth()): string {
  const server = CLI_COMMANDS.filter((c) => !c.client).map((c) => c.name)
  const partly = clientCommands().flatMap((c) => (CLI_COMMANDS.find((x) => x.name === c.name)!.subcommands ?? []).filter((s) => !c.subcommands?.includes(s)).map((s) => `${c.name} ${s}`))
  return `${wrapText('Separe CLI (the separe package): website and plugin commands against a Separe server.', width, 0, 2)}

${helpTable(clientCommands().flatMap((c) => c.help), width)}

${wrapText('Target, first found wins: --url <server> --project <id> --token <token>, then the api block and projectId of separe.config.ts, then SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_TOKEN (also read from ./.env.local and ./.env), then the stored separe login. `separe <command> --help` shows the options.', width, 2, 2)}

${wrapText(`Server commands (${[...server, ...partly].join(', ')}) run where the server is installed:`, width, 0, 2)}
${wrapText('npx separe-server <command> (npm install @separecms/server, or npm create separe), or in the Docker image.', width, 4, 6)}`
}

// ------------------------------------------------------------------ help layout (TES-380)

const ANSI_RE = /\x1b\[[0-9;]*m/g
const visible = (s: string) => s.replace(ANSI_RE, '').length

/** The width help is laid out for: the terminal's columns, 100 when piped or unknown, between 60 and 110. */
export function helpWidth(columns: number | undefined = process.stdout.columns): number {
  return Math.max(60, Math.min(110, columns || 100))
}

/**
 * Word-wraps `text` to `width` columns: the first line starts after `first` spaces, every further line after `rest`
 * spaces, so wrapped text never falls back to column 0. ANSI colour codes do not count towards the width; a word longer
 * than a line is broken.
 */
export function wrapText(text: string, width: number, first = 0, rest = first): string {
  const lines: string[] = []
  let line = ' '.repeat(first), used = first, empty = true
  const room = () => width - used - (empty ? 0 : 1)
  const push = () => { lines.push(line); line = ' '.repeat(rest); used = rest; empty = true }
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (!empty && visible(word) > room()) push()
    while (visible(word) > width - used) { // a word longer than a whole line: break it
      const n = Math.max(1, width - used)
      let cut = 0, seen = 0
      while (cut < word.length && seen < n) { const m = /^\x1b\[[0-9;]*m/.exec(word.slice(cut)); if (m) cut += m[0].length; else { cut++; seen++ } }
      line += word.slice(0, cut); used += seen; empty = false
      word = word.slice(cut)
      push()
    }
    if (!word) continue
    line += (empty ? '' : ' ') + word
    used += visible(word) + (empty ? 0 : 1)
    empty = false
  }
  if (!empty || !lines.length) lines.push(line)
  return lines.map((l) => l.trimEnd()).join('\n')
}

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
