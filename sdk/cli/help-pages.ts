// SPDX-License-Identifier: MIT

// TES-814: the help pages of the client CLI's commands, as data (src/cli/help-pages.ts has the server-only ones). ./help.ts renders them all with one template (title,
// Usage, Options, Examples, Target); ./commands.ts lists the commands and their one-line summaries for `separe help`.
// A row or a paragraph tagged 'server' shows only in the server CLI (separe-server: local mode, server commands), one
// tagged 'client' only in the client CLI of the separe package. `%name%` is a runtime value the command passes in.
// Changing a command's flags: update its page here (test/cli-help.test.ts checks every flag a page names exists).
// This file is text only: it imports nothing at runtime, so any command module can use it.
import type { HelpPage, HelpRow, HelpText } from './help.ts'

// ------------------------------------------------------------------------------------------------ shared parts

/** The target of a command that talks to a server, or (server CLI) to this machine's data directory. */
export function remote(token = 'a token', opts: { readToken?: boolean } = {}): HelpText[] {
  return [
    `A server: --url <server> --project <id> --token <${token}>. Without them: the api block and projectId of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID and ${opts.readToken ? 'SEPARE_READ_TOKEN or SEPARE_TOKEN' : 'SEPARE_TOKEN'} (also read from ./.env.local and ./.env), then the stored separe login.`,
    ['Where the server is installed, without --url: this machine\'s data directory (SEPARE_DATA_DIR), as the instance admin.', 'server'],
  ]
}
/** The target of a command that runs on this machine's server. */
export const SERVER: HelpText = 'This machine\'s server: its data directory (SEPARE_DATA_DIR, default ./data) or SEPARE_DATABASE_URL, from the environment and ./.env. Run it where the server is installed.'
export const pickup = (when: string): HelpText => `A running server picks the change up within ${when}.`

export const DATASET: HelpRow = ['--dataset <name>', 'the dataset (default SEPARE_DATASET, else production)']
export const CONFIG: HelpRow = ['--config <file>', 'the separe.config.* to read (default: the one in this directory)']
export const DRY_RUN: HelpRow = ['--dry-run', 'show what would change; change nothing']
export const YES: HelpRow = ['--yes', 'confirm without the question (required when not on a terminal: scripts, cron)']
export const json = (shape?: string): HelpRow => ['--json', shape ? `print the result as JSON: ${shape}` : 'print the result as JSON']
export const SERVER_PROJECT: HelpRow = ['--project <id>', 'the project (default: every project)']

// ------------------------------------------------------------------------------------------------ pages

const DOCTOR_REMOTE: Omit<HelpPage, 'client'> = {
  title: 'Check the way to a Separe server',
  about: ['Checks this machine\'s way to a server: health, versions, the project and a query.', 'No server code needed. Exit code 1 when a check fails.'],
  usage: [['separe doctor --url <server> [--project <id>] [--token <token>] [--dataset <name>] [--json] [--strict]', 'run the checks against the server']],
  options: [DATASET, CONFIG, json('{ ok, summary, checks: [{ id, status, message, hint }] }'), ['--strict', 'exit 1 on warnings too']],
  examples: ['separe doctor --url https://cms.example.com --project <id>'],
  target: remote('token', { readToken: true }).slice(0, 1),
}

/** The pages of the commands in the client CLI; src/cli/help-pages.ts has those of the server-only commands. */
export const HELP_PAGES: Record<string, HelpPage> = {
  doctor: {
    title: 'Check this server',
    about: ['Checks the configuration, database, storage, email, URL, clock, disk and backups.', 'Exit code 1 when a check fails (with --strict also on a warning).'],
    usage: [
      ['separe doctor [--json] [--offline] [--strict] [--send-test <email>] [--only <id,id>]', 'run the checks on this machine'],
      ['separe doctor --url <server> [--project <id>] [--token <token>]', 'check this machine\'s way to another server instead (separe doctor --url <server> --help)'],
    ],
    options: [
      json('{ ok, summary, checks: [{ id, status, message, hint }] }'),
      ['--offline', 'no outbound calls (SMTP, API keys, the public URL, the time server)'],
      ['--send-test <email>', 'also send a real test email'],
      ['--only <id,id>', 'run only these checks: %checks%'],
      ['--strict', 'exit 1 on warnings too'],
    ],
    examples: ['separe doctor', 'separe doctor --offline --only database,email'],
    target: ['This machine\'s server: the configuration in the environment and ./.env, the data directory or database, and the services it uses (email, storage, AI).'],
    client: DOCTOR_REMOTE,
  },
  'doctor --url': DOCTOR_REMOTE,

  example: {
    title: 'The demo\'s website',
    about: ['The Next.js example of the server\'s release, set up and started.', 
      'Downloads examples/next-site of the server\'s release (GitHub tag v<version>) into [dir] (%dir%), pins separe to the server\'s version, creates the website\'s three tokens (read, browser preview, write-only forms), writes .env.local (mode 600, the tokens are not printed), allows the CORS origin %origin%, then runs npm install and npm run dev. The Studio\'s Preview and Presentation show the website at %origin%.',
      'The project must be the demo (separe seed): the example renders the demo\'s content model.',
    ],
    usage: [['separe example [dir] [--url <server> --project <id>] [--token <admin token>] [--ref <tag> | --from <folder>] [--no-install] [--no-start] [--dry-run] [--json]', 'download, set up and start the example website']],
    options: [
      DATASET,
      ['--ref <tag>', 'another tag or branch of %repository% (default v<server version>)'],
      ['--from <folder>', 'copy a local examples/next-site instead of downloading (offline, a checkout)'],
      ['--read-token <t>', 'use this read token instead of creating one; --browser-token <t> and --forms-token <t> the same (no admin needed for that part)'],
      ['--force', 'write into a folder that is not empty (the example\'s files and .env.local are replaced)'],
      ['--no-install', 'do not run npm install'],
      ['--no-start', 'do not run npm run dev'],
      ['--dry-run', 'show the plan: nothing is downloaded, created or written'],
      json('the plan or the result'),
      CONFIG,
    ],
    examples: ['separe example', 'separe example site --url https://cms.example.com --project <id> --token <admin token>'],
    target: [
      ...remote('admin token'),
      'Creating tokens needs a project admin: an admin token (--token or SEPARE_TOKEN; Settings › API › Tokens), or run it where the server is installed (as the instance admin). separe login never holds admin.',
    ],
  },

  project: {
    title: 'Projects: create and list them; their settings as code',
    usage: [
      ['separe project create <name> [--dataset <name>] [--organization <id>] [--json]', 'a new, empty project with its first dataset (default production). It goes into your only organization; name one with --organization when the server has several. Prints the project id and the next steps.'],
      ['separe project list [--archived include|only] [--json]', 'the projects, with their organization and whether they are archived'],
      ['separe project settings pull|diff|push', 'project settings as code (separe project settings --help)'],
    ],
    options: [
      ['--dataset <name>', 'create: the first dataset (default production)'],
      ['--organization <id>', 'create: the organization (separe project list shows each project\'s organization)'],
      ['--archived <which>', 'list: include or only the archived projects'],
      json(),
    ],
    examples: ['separe project create "Marketing site"', 'separe project list --json'],
    target: [
      'This machine\'s data directory, as the instance admin (SEPARE_DATA_DIR, SEPARE_DATABASE_URL); or a running server with --url <server> --token <token>: an organization token (tsg_…) or a personal token of an organization administrator or developer. A project token cannot create projects.',
      'Guide: docs/guides/projects.md#new-projects',
    ],
  },

  'project settings': {
    title: 'Project settings as code: one reviewable file, no secrets',
    about: ['Guide: docs/guides/settings-as-code.md'],
    usage: [
      ['separe project settings pull [--file separe.settings.json]', 'write the project\'s settings file: settings (sites, languages, modules, media, cache, preview, …), the project options of its plugins, custom roles, webhooks, form settings, AI settings, data retention and shared saved views. Never a secret: secret settings, plugin secrets, webhook secrets, headers, URLs and AI provider keys stay on the server.'],
      ['separe project settings diff [--file separe.settings.json] [--json]', 'what push would change in the project, and every problem in the file (nothing is written)'],
      ['separe project settings push [--file separe.settings.json] [--dry-run] [--yes] [--json]', 'apply the file: everything is checked first, then saved. Keys the file leaves out stay as they are, null clears one; plugins, roles, webhooks, forms and views are created or updated, never deleted.'],
    ],
    options: [
      ['--file <path>', 'the settings file (default %file%; - for standard output or input)'],
      ['--dry-run', 'push: the same as diff'],
      YES,
      json(),
      CONFIG,
    ],
    examples: ['separe project settings pull', 'separe project settings diff', 'separe project settings push --yes'],
    target: remote('admin token'),
  },

  cors: {
    title: 'CORS origins: the browser origins allowed to call the API',
    usage: [
      ['separe cors list [--json]', 'the allowed origins'],
      ['separe cors add <origin> [--credentials]', 'allow an origin, e.g. https://www.example.com, or * for any origin; --credentials also sends cookies'],
      ['separe cors remove <origin|id>', 'remove an origin'],
    ],
    options: [['--credentials', 'add: allow requests with credentials (cookies)'], json(), CONFIG],
    examples: ['separe cors add https://www.example.com', 'separe cors list'],
    target: remote('admin token'),
  },

  media: {
    title: 'Media',
    about: ['Upload files and make the image sizes websites ask for.'],
    usage: [
      ['separe media upload <file> [<file> …] [--alt <text>] [--title <text>] [--folder <id or path>] [--kind image|file] [--json]', 'upload each file to the media library and print its asset id (image-… or file-…), the id a document\'s image or file field references. The same bytes uploaded again give the existing asset.'],
      ['separe media warm --document <id> | --assets <id,id,…> | --all [--dry-run] [--wait] [--json]', 'make the image sizes websites ask for (the width ladder as AVIF and WebP, field crops, the plain URL\'s rendition) in the background on the server, behind visitors'],
    ],
    options: [
      ['--alt <text>', 'upload: the alt text of every file'],
      ['--title <text>', 'upload: the title of every file'],
      ['--folder <id or path>', 'upload: a media folder for new files ("Brand/Campaign" or its fld_ id)'],
      ['--kind <image|file>', 'upload: images (jpg, png, webp, avif, gif, svg) become image assets, everything else file assets; --kind chooses'],
      ['--document <id>', 'warm: the images of one document'],
      ['--assets <ids>', 'warm: these assets'],
      ['--all', 'warm: every image of the dataset'],
      ['--dry-run', 'warm: count the sizes that would be made'],
      ['--wait', 'warm: answer when they are made (always on a local data directory)'],
      DATASET,
      json(),
      CONFIG,
    ],
    examples: ['separe media upload hero.jpg --alt "The team at work" --folder Brand', 'separe media warm --all --dry-run'],
    target: remote('token with assets:write'),
  },

  'preview-links': {
    title: 'Preview links',
    about: ['Show a draft or a release to someone without an account (the preview_links module).'],
    usage: [
      ['separe preview-links list [--document <id> | --release <id>] [--status <list>] [--search <text>] [--json]', 'the links, newest first'],
      ['separe preview-links create --document <id> | --release <id> [--label <for whom>] [--days <n> | --expires-at <ISO time>] [--json]', 'a new link; prints it. Without SEPARE_SECRET_KEY on the server it is shown once: copy it then.'],
      ['separe preview-links extend <id> --days <n> | --expires-at <ISO time> [--label <for whom>] [--json]', 'a later expiry; also revives an expired link, at the same address'],
      ['separe preview-links revoke <id> [<id> …] [--dry-run] [--json]', 'turn links off for good, all or none (up to 200)'],
    ],
    options: [
      ['--document <id>', 'a document\'s link (list: that document\'s links)'],
      ['--release <id>', 'a release\'s link (list: that release\'s links)'],
      ['--status <list>', 'list: active, expiring, expired, revoked, suspended'],
      ['--search <text>', 'list: links whose label or document matches'],
      ['--label <for whom>', 'who the link is for'],
      ['--days <n>', 'counts from now and stays within the project\'s longest expiry (30 days unless changed); without it a new link gets the project\'s default (7 days)'],
      ['--expires-at <time>', 'an ISO time instead of --days'],
      ['--dry-run', 'revoke: show the links without revoking them'],
      DATASET,
      json(),
      CONFIG,
    ],
    examples: ['separe preview-links create --document post-1 --label "Client review" --days 3', 'separe preview-links list --status active'],
    target: remote('token with preview:share'),
  },

  typegen: {
    title: 'TypeScript types',
    about: ['For the schema and the results of defineQuery().'],
    usage: [
      ['separe typegen [--out types.ts] [--queries "src/**/*.ts"] [--json]', 'types from the first schema source found (Target)'],
      ['separe typegen --schema schema.json [--out types.ts]', 'types from a schema file (separe schema pull --out schema.json)', 'server'],
    ],
    options: [
      ['--out <file>', 'write the types there (default: standard output)'],
      ['--queries <glob>', 'scan for defineQuery() and add result types (repeatable; quote the glob)'],
      ['--schema <file>', 'a schema file instead of the server', 'server'],
      json('{ "file", "source", "queries", "files", "issues" }, and "typescript" (the types) without --out'),
      CONFIG,
    ],
    examples: ['separe typegen --out src/separe.types.ts --queries "src/**/*.ts"'],
    target: [
      ['The schema, from the first source found: separe.config.* with `schema` in this directory (no running server needed); a server (--url <server> --project <id> --token <content:read token>; else the api block of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN or SEPARE_TOKEN); --schema <file>; --project <id> alone: this machine\'s data directory.', 'server'],
      ['The schema deployed on the server: --url <server> --project <id> --token <content:read token>; else the api block of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN or SEPARE_TOKEN, then the stored separe login. Run separe schema deploy first.', 'client'],
    ],
  },

  documents: {
    title: 'Documents: query, fetch, write and validate content',
    about: ['One command is one transaction. --dry-run runs everything (validation, references) and saves nothing.'],
    usage: [
      ['separe documents validate [--project <id>] [--dataset <name>]', 'validate every published document with publish rules; exit 1 on errors (a CI check)', 'server'],
      ['separe documents query \'<GROQ>\' [--params \'<JSON>\'] [--perspective published|drafts|raw]', 'run a GROQ-lite query; prints the result as JSON'],
      ['separe documents get <id> [<id> …]', 'fetch documents by id'],
      ['separe documents create <file | -> [--replace | --missing] [--strict] [--dry-run] [--json]', 'create the documents of a JSON file (an object or an array) or NDJSON, by their exact _id (drafts.<id> makes a draft; without _id a published document gets a new id)'],
      ['separe documents patch <id> [<file | ->] [--set path=value …] [--unset path …] [--if-revision <rev>] [--dry-run] [--json]', 'apply patch operations ({ "set", "unset", "inc", "dec", "insert", … }) to that exact id; a drafts.<id> is made from the published document when there is no draft'],
      ['separe documents publish <id> [<id> …] [--dry-run] [--json]', 'publish the drafts'],
      ['separe documents unpublish <id> [<id> …] [--dry-run] [--json]', 'take the published documents down (kept as drafts)'],
      ['separe documents delete <id> [<id> …] [--force] [--dry-run] [--json]', 'delete the published documents and their drafts'],
    ],
    options: [
      ['--params <JSON>', 'query: the query\'s parameters'],
      ['--perspective <p>', 'query: published (default), drafts or raw'],
      ['--replace', 'create: overwrite documents with the same _id'],
      ['--missing', 'create: skip documents whose _id exists'],
      ['--set <path=value>', 'patch: set a value (JSON, else a string); repeatable'],
      ['--unset <path>', 'patch: remove a value; repeatable'],
      ['--if-revision <rev>', 'patch: only if the document is still at this revision'],
      ['--strict', 'create, patch: a validation warning is an error too'],
      ['--force', 'delete: even while other documents reference them'],
      DRY_RUN,
      json('the server\'s answer ({ transactionId, results, validation, … }); an error then prints { "error": { "code", "message", "hint" } } on standard error'),
      DATASET,
      CONFIG,
    ],
    examples: [
      'separe documents query \'*[_type == "post"][0...5]{title}\' --url https://cms.example.com --project <id>',
      'separe documents create post.json --dry-run',
      'separe documents patch drafts.post-1 --set title=Hello && separe documents publish post-1',
    ],
    target: [
      ...remote('token', { readToken: true }),
      'A public dataset needs no token; a private one and drafts need content:read. Writes need a token with content:write (drafts) or content:publish (published documents, publish, unpublish, delete): --token or SEPARE_TOKEN.',
    ],
  },

  schema: {
    title: 'Schema, Structure and dashboard as code',
    usage: [
      ['separe schema diff [--schema <file>] [--exit-code] [--json]', 'what deploy would change on the server'],
      ['separe schema deploy [--schema <file>] [--structure <file>] [--force] [--dry-run] [--takeover] [--json]', 'deploy the schema, the Structure (config `structure`; none = the default Structure) and the project dashboard (config `dashboard`, defineDashboard; none = the dashboard stays as it is)'],
      ['separe schema pull [--out schema.ts|schema.json] [--format ts|json|json-schema|structure|dashboard]', 'the stored schema as code or JSON'],
      ['separe schema owner [code|live] [--dashboard] [--dry-run] [--json]', 'show or change who owns the schema (code: deploy; live: Studio, MCP), or with --dashboard the project dashboard (admin token to change)'],
      ['separe schema import-acf <acf-export.json> [--out schema.ts|schema.json] [--json]', 'convert ACF field groups to Sanity-style types', 'server'],
    ],
    options: [
      ['--schema <file>', 'the schema file to deploy or compare (default: separe.config.*)'],
      ['--structure <file>', 'deploy: the Structure file; --skip-structure leaves the Structure, --skip-dashboard the dashboard as they are'],
      ['--exit-code', 'diff: exit 1 when there are changes'],
      ['--force', 'deploy: also changes that drop fields with data'],
      ['--takeover', 'deploy: replace a schema or a dashboard an admin took over for live editing (owner "live")'],
      ['--format <f>', 'pull: ts (defineType / defineForm code for separe.config.ts), json, json-schema (JSON Schema 2020-12 of the stored documents), structure (the stored Structure as JSON) or dashboard (defineDashboard code)'],
      ['--out <file>', 'write to this file (default: standard output)'],
      ['--dashboard', 'owner: the project dashboard instead of the schema'],
      DRY_RUN,
      DATASET,
      json(),
      CONFIG,
    ],
    examples: ['separe schema diff', 'separe schema deploy --dry-run', 'separe schema pull --format ts --out schema.ts'],
    target: remote('schema:write token'),
  },

  plugins: {
    title: 'Plugins',
    about: ['The plugins on the server and the ones separe.config.* names.'],
    usage: [['separe plugins list [--check] [--json]', 'installed plugins vs. the plugins in separe.config.*']],
    options: [['--check', 'exit 1 when they differ'], json(), CONFIG],
    examples: ['separe plugins list --check'],
    target: remote(),
  },

  skills: {
    title: 'Agent skills',
    about: ['For Claude Code, Cursor, Codex and other agents.', 
      'Client skills link to the docs of this version on GitHub; server skills to separe://docs/… (read over MCP). Every Separe server also serves the skills: MCP resources separe://skill/<name> and GET /v1/skills.',
      'The same client skills install with the skills CLI: npx skills add %repository%',
    ],
    usage: [
      ['separe skills list [--audience client|server|all] [--plugins [--url <server>]] [--json]', 'the skills of this package (and of a server\'s plugins)'],
      ['separe skills install [name …] [--dir .claude/skills] [--from package|github|<git URL or folder>] [--force] [--json]', 'install skills into a folder an agent reads'],
    ],
    options: [
      ['--dir <path>', 'where to install (default .claude/skills; Cursor, Codex and others: any folder their agent reads)'],
      ['--audience <which>', 'which skills to install without names (default client: the skills for a website or plugin repository; server: the skills for agents connected over MCP; all: both)'],
      ['--from <source>', 'package (default): the skills of this separe package, no network; github: the mirror %repository% at --ref (git and your GitHub credentials); a git URL or a local folder with skills/<name>/SKILL.md'],
      ['--ref <tag>', 'tag or branch of --from github or a git URL (default v%version%, the mirror of this version)'],
      ['--force', 'overwrite skills that exist and differ (local edits are lost)'],
      ['--plugins', 'also the skills of the plugins that are on in a Separe server (GET /v1/skills; every audience; names pick them too)'],
      ['--url <server>', 'with --plugins: the server (default SEPARE_URL; a stored separe login is used when there is one)'],
      json(),
    ],
    examples: ['separe skills install', 'separe skills install --audience all --dir .cursor/skills'],
    target: ['This folder: skills are written into --dir. With --from github, a git repository; with --plugins, a server.'],
  },

  login: {
    title: 'Sign in to a Separe server through the browser (OAuth)',
    about: ['The CLI stores a login per server in %credentials% (0600). Commands that talk to that server use it when neither --token nor a token variable (SEPARE_TOKEN, also from .env) is set. A login never holds admin.'],
    usage: [['separe login [--url <instance>] [--no-browser] [--skills] [--mcp] [--json]', 'sign in through the browser (OAuth with PKCE); later commands use the stored login']],
    options: [
      ['--url <instance>', 'the server (default SEPARE_URL, also from .env.local and .env, then the only stored login)'],
      ['--no-browser', 'print the sign-in address instead of opening a browser'],
      ['--skills', 'also install the client skills into .claude/skills'],
      ['--mcp', 'also run separe mcp configure'],
      json(),
    ],
    examples: ['separe login --url https://cms.example.com', 'separe login --url https://cms.example.com --skills --mcp'],
    target: ['A server: --url <instance>, else SEPARE_URL (also from .env.local and .env), then the only stored login.'],
  },

  logout: {
    title: 'Sign out: revoke a stored login and delete it',
    usage: [['separe logout [--url <instance> | --all] [--json]', 'revoke the login on the server and delete it']],
    options: [['--url <instance>', 'the server whose login to remove'], ['--all', 'every stored login'], json()],
    examples: ['separe logout', 'separe logout --all'],
    target: ['A server: --url <instance>, else SEPARE_URL (also from .env.local and .env), then the only stored login.'],
  },

  whoami: {
    title: 'Who the stored login is',
    about: ['User, auth method, projects and permissions.'],
    usage: [['separe whoami [--url <instance>] [--json]', 'the stored login, checked live against the server']],
    options: [['--url <instance>', 'the server (default SEPARE_URL, then the only stored login)'], json()],
    examples: ['separe whoami'],
    target: ['A server: --url <instance>, else SEPARE_URL (also from .env.local and .env), then the only stored login.'],
  },

  mcp: {
    title: 'Connect coding agents to a Separe server over MCP',
    about: ['Only the URL is written: each client signs in with OAuth, once per server, and the connection reaches the projects you choose on the consent screen.'],
    usage: [['separe mcp configure [--url <instance>] [--client <ids>|all] [--scope user|project] [--project <id>] [--name separe] [--force] [--dry-run] [--json]', 'add <instance>/mcp to Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode and Windsurf (the ones installed, or --client)']],
    options: [
      ['--url <instance>', 'the server (default SEPARE_URL, then the only stored login)'],
      ['--client <ids>', 'the clients to configure, or all (default: the ones installed)'],
      ['--scope <where>', 'user (default) or project: the project files (.mcp.json, .cursor/mcp.json, .vscode/mcp.json, …), with the repository\'s project (projectId in separe.config.*) as the default: <instance>/mcp?project=<id>'],
      ['--project <id>', 'the default project (with --scope user it applies everywhere)'],
      ['--name <name>', 'the server\'s name in the clients (default separe)'],
      ['--force', 'replace an entry of the same name'],
      DRY_RUN,
      json(),
    ],
    examples: ['separe mcp configure --url https://cms.example.com', 'separe mcp configure --scope project --client claude-code'],
    target: ['The coding agents\' configuration files on this machine (or in this repository with --scope project); the server: --url <instance>, else SEPARE_URL, then the only stored login.'],
  },

  api: {
    title: 'Call any HTTP route of the server',
    about: ['The answer is printed as JSON (other content types as they come). An error answer exits 1 and prints the server\'s code, message, details (one line per validation issue) and hint. Routes: docs/reference/http-api.md'],
    usage: [['separe api <METHOD> <path> [--data <JSON | @file.json | ->] [--query key=value …] [--out <file>] [--json]', 'send one request']],
    options: [
      ['<METHOD>', 'GET, POST, PUT, PATCH or DELETE'],
      ['<path>', '/v1/… or /p/…: an absolute route; {project} (or :projectId, :pid) stands for the project id. A path without a leading slash (members, email/messages) is under /v1/projects/<project>/. Content routes (documents, queries, history, assets) are under /p/{project}/v1/: pass them absolute.'],
      ['--data <body>', 'the JSON body: inline, @file.json, or - to read standard input'],
      ['--query <key=value>', 'a query parameter; repeat it (a ?query in the path works too)'],
      ['--out <file>', 'write the answer to a file instead of standard output'],
      ['--json', 'print an error answer as the server\'s JSON ({ error: { code, message, details, hint } })'],
      CONFIG,
    ],
    examples: [
      'separe api GET members',
      'separe api GET email/messages --query status=failed --query pageSize=20',
      'separe api PATCH automations/weekly-digest --data \'{"enabled": true}\'',
      'separe api GET /p/{project}/v1/data/integrity/production',
      'separe api GET /v1/instance/users',
    ],
    target: remote(),
  },

  routes: {
    title: 'Routes: the public routing snapshot for the Next proxy',
    usage: [
      ['separe routes pull [--site <id>] [--out separe.routing.json]', 'write the public routing snapshot for the Next proxy (createSepareProxy)'],
      ['separe routes rebuild [--project <id>]', 're-sync the route index of every dataset', 'server'],
    ],
    options: [
      ['--site <id>', 'pull: one site of the project'],
      ['--out <file>', 'pull: where to write (default separe.routing.json)'],
      ['--dataset <name>', 'the dataset (default production)'],
      CONFIG,
    ],
    examples: ['separe routes pull --out separe.routing.json'],
    target: remote('read token', { readToken: true }),
  },

  firewall: {
    title: 'Firewall',
    about: ['The website rule snapshot, curated lists and bans.'],
    usage: [
      ['separe firewall pull [--out separe.firewall.json]', 'write the website rule snapshot for withSepareFirewall (bundle it with a static or edge site)'],
      ['separe firewall lists', 'the curated user-agent lists in use (version, source, sizes)', 'server'],
      ['separe firewall lists update [--file lists.json] [--reset] [--from-sources] [--dry-run] [--force]', 'update the curated lists on this server\'s database (default: download SEPARE_FIREWALL_LISTS_URL)', 'server'],
      ['separe firewall lists sources [set <ids|none>]', 'the public sources (ai-robots-txt, crawler-user-agents), the last check and apply; set chooses them, comma separated', 'server'],
      ['separe firewall block <address|range> [--duration 1h|24h|7d|permanent] [--scope instance|<project id>] [--reason <text>] [--mode enforce|monitor] [--dry-run]', 'stop a client on this server: a ban (anonymous requests refused) or a permanent rule', 'server'],
      ['separe firewall unblock <address|range> [--scope …] [--dry-run]', 'lift the ban and the permanent block', 'server'],
      ['separe firewall bans', 'every ban of every scope: target, reason, until, hits', 'server'],
    ],
    options: [
      ['--out <file>', 'pull: where to write (default separe.firewall.json)'],
      ['--file <file>', 'lists update: a lists document', 'server'],
      ['--reset', 'lists update: back to the lists built into this release', 'server'],
      ['--from-sources', 'lists update: download the selected public sources and merge them (--dry-run shows the diff)', 'server'],
      ['--force', 'lists update: accept a version that is not newer', 'server'],
      ['--duration <d>', 'block: 1h, 24h (default), 7d, or permanent (adds it to the blocked-clients rule of the scope)', 'server'],
      ['--scope <scope>', 'block, unblock: instance (default: every project) or a project id', 'server'],
      ['--reason <text>', 'block: why', 'server'],
      ['--mode <mode>', 'block: enforce or monitor; turns the scope\'s firewall on when it is off', 'server'],
      ['--dry-run', 'show the change only', 'server'],
      CONFIG,
    ],
    examples: ['separe firewall pull --out separe.firewall.json', ['separe firewall block 203.0.113.7 --duration 7d --reason "scraper"', 'server']],
    target: [
      'pull: a server, --url <server> --project <id> [--token <read token>]; without them the api block and projectId of separe.config.*, then SEPARE_URL, SEPARE_PROJECT_ID, SEPARE_READ_TOKEN or SEPARE_TOKEN.',
      ['lists, block, unblock and bans: this machine\'s server (its data directory or SEPARE_DATABASE_URL).', 'server'],
    ],
  },
}
