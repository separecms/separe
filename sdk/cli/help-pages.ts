// SPDX-License-Identifier: MIT

// TES-814: the help pages of the client CLI's commands, as data (src/cli/help-pages.ts has the server-only ones). ./help.ts renders them all with one template (title,
// Usage, Options, Examples, Advanced, then the one-line Target); ./commands.ts lists the commands and their one-line summaries for `separe help`.
// A row or a paragraph tagged 'server' shows only in the server CLI (separe-server: local mode, server commands), one
// tagged 'client' only in the client CLI of the separe package. `%name%` is a runtime value the command passes in.
// TES-818: a page lists the command's own flags. The options every command takes (--url, --project, --token, --dataset,
// --config, --json, --dry-run, --yes, --no-color) are printed once by `separe --help`; a page names one only when it
// means something particular there. Maintainer and rescue flags go to `advanced`.
// Changing a command's flags: update its page here (test/cli-help.test.ts checks every flag a page names exists).
// This file is text only: it imports nothing at runtime, so any command module can use it.
import type { HelpPage, HelpRow, HelpText } from './help.ts'

// ------------------------------------------------------------------------------------------------ shared parts

/** The target of a command that talks to a server, or (server CLI) to this machine's data directory: one line. */
export function remote(token = 'a token', opts: { readToken?: boolean } = {}): HelpText[] {
  return [
    `--url, --project and --token (${token}), else separe.config.*, SEPARE_URL, SEPARE_PROJECT_ID and ${opts.readToken ? 'SEPARE_READ_TOKEN or SEPARE_TOKEN' : 'SEPARE_TOKEN'}, else your login (docs: CLI › Targets).`,
    ['Without them: this machine\'s data, as the instance admin.', 'server'],
  ]
}
/** TES-818: the data commands take their server from the flags only (a website's config never moves data by accident). */
const DATA_REMOTE: HelpText[] = [
  '--url, --project and --token (an admin token; else SEPARE_TOKEN, else your login).',
  ['Without --url: this machine\'s data, as the instance admin.', 'server'],
]
/** The target of a command that runs on this machine's server. */
export const SERVER: HelpText = 'this machine\'s server: SEPARE_DATA_DIR (./data) or SEPARE_DATABASE_URL, from the environment and ./.env.'
export const pickup = (when: string): HelpText => `A running server picks the change up within ${when}.`

export const json = (shape?: string): HelpRow => ['--json', shape ? `print the result as JSON: ${shape}` : 'print the result as JSON']
export const SERVER_PROJECT: HelpRow = ['--project <id>', 'the project (default: every project)']
/** A page's own flag on standard output or a file. */
export const OUT: HelpRow = ['--out <file>', 'write to this file (default: standard output)']

// ------------------------------------------------------------------------------------------------ pages

const DOCTOR_REMOTE: Omit<HelpPage, 'client'> = {
  title: 'Check the way to a Separe server',
  about: ['Checks this machine\'s way to a server: health, versions, the project and a query.', 'No server code needed. Exit code 1 when a check fails.'],
  usage: [['separe doctor --url <server> [--project <id>] [--token <token>] [--strict]', 'run the checks against the server']],
  options: [json('{ ok, summary, checks: [{ id, status, message, hint }] }'), ['--strict', 'exit 1 on warnings too']],
  examples: ['separe doctor --url https://cms.example.com --project <id>'],
  target: remote('token', { readToken: true }).slice(0, 1),
}

const PARTS = 'schema, settings, automations, dictionary, plugins'

/** The pages of the commands in the client CLI; src/cli/help-pages.ts has those of the server-only commands. */
export const HELP_PAGES: Record<string, HelpPage> = {
  doctor: {
    title: 'Check this server',
    about: ['Checks the configuration, database, storage, email, URL, clock, disk and backups.', 'Exit code 1 when a check fails (with --strict also on a warning).'],
    usage: [
      ['separe doctor [--offline] [--strict] [--send-test <email>] [--only <id,id>]', 'run the checks on this machine'],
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
    target: ['this machine\'s server: its configuration, data and the services it uses (email, storage, AI).'],
    client: DOCTOR_REMOTE,
  },
  'doctor --url': DOCTOR_REMOTE,

  demo: {
    title: 'The Demo site',
    about: [
      ['Schema, content, images and settings for every feature, on this server. Prints the demo logins (demo@example.com / demo on a new instance) and tokens: for local use only.', 'server'],
      ['Every run creates another Demo site project; delete the data directory (./data) to start over. Then: separe serve. Guide: docs/getting-started/demo.md', 'server'],
      ['The demo\'s website runs anywhere: separe demo website. The Demo site itself is made where the server is installed (npx separe-server demo).', 'client'],
    ],
    usage: [
      ['separe demo [--photos]', 'create the Demo site on this server', 'server'],
      ['separe demo --organization <name> [--refresh [--dry-run]]', 'the demo next to real projects, in an organization of its own; --refresh brings it back to the current demo content', 'server'],
      ['separe demo website [dir]', 'the demo\'s Next.js website, set up and started (separe demo website --help)'],
    ],
    options: [
      ['--photos', 'real photos and videos from Pexels instead of the drawn pictures: downloaded into ~/.cache/separe/demo-media once (about 77 MB); later runs use the cache when it is there', 'server'],
      ['--organization <name>', 'the Demo site in a new organization of this name, owned by the instance\'s admin. Nothing outside it changes, the demo people cannot sign in, and no token is printed.', 'server'],
      ['--refresh', 'with --organization: reset the seeded documents and files to the demo content (hand-made documents, submissions and settings stay; accounts never change). A safety snapshot is taken first.', 'server'],
      json('the project, the logins, the tokens and the image sizes (with --refresh: what changed)'),
    ],
    examples: [['separe demo', 'server'], ['separe demo --photos', 'server'], ['separe demo --organization "Demo" --refresh --dry-run', 'server'], 'separe demo website'],
    target: [['this machine\'s server: SEPARE_DATA_DIR (./data) or SEPARE_DATABASE_URL.', 'server'], ['a server (separe demo website).', 'client']],
  },

  'demo website': {
    title: 'The demo\'s website',
    about: [
      'The Next.js example of the server\'s release, set up and started.',
      'Downloads examples/next-site of the server\'s release into [dir] (%dir%), pins separe to the server\'s version, creates the website\'s three tokens (read, browser preview, write-only forms), writes .env.local (mode 600; the tokens are not printed), allows the CORS origin %origin%, then runs npm install and npm run dev. The Studio\'s Preview and Presentation show it at %origin%.',
      'The project must be the Demo site (separe demo): the example renders its content model.',
    ],
    usage: [['separe demo website [dir] [--no-install] [--force]', 'download, set up and start the example website']],
    options: [
      ['--no-install', 'write the files only: no npm install, no npm run dev'],
      ['--force', 'write into a folder that is not empty (the example\'s files and .env.local are replaced)'],
      json('the plan or the result'),
    ],
    examples: ['separe demo website', 'separe demo website site --url https://cms.example.com --project <id> --token <admin token>'],
    advanced: [
      ['--ref <tag>', 'another tag or branch of %repository% (default v<server version>)'],
      ['--from <folder>', 'copy a local examples/next-site instead of downloading (offline, a checkout)'],
    ],
    target: remote('an admin token: it creates tokens'),
  },

  login: {
    title: 'Sign in to a Separe server through the browser (OAuth)',
    about: ['The CLI stores a login per server in %credentials% (0600). Commands that talk to that server use it when neither --token nor SEPARE_TOKEN is set. A login never holds admin.'],
    usage: [['separe login [--url <server>] [--no-browser]', 'sign in through the browser (OAuth with PKCE); later commands use the stored login']],
    options: [['--no-browser', 'print the sign-in address instead of opening a browser']],
    examples: ['separe login --url https://cms.example.com'],
    target: ['--url, else SEPARE_URL (also from .env.local and .env), else the only stored login.'],
  },

  logout: {
    title: 'Sign out: revoke a stored login and delete it',
    usage: [['separe logout [--url <server> | --all]', 'revoke the login on the server and delete it']],
    options: [['--all', 'every stored login']],
    examples: ['separe logout', 'separe logout --all'],
    target: ['--url, else SEPARE_URL (also from .env.local and .env), else the only stored login.'],
  },

  whoami: {
    title: 'Who the stored login is',
    about: ['User, auth method, projects and permissions, checked live against the server.'],
    usage: [['separe whoami [--url <server>]', 'the stored login and what it reaches']],
    examples: ['separe whoami'],
    target: ['--url, else SEPARE_URL (also from .env.local and .env), else the only stored login.'],
  },

  agents: {
    title: 'Connect coding agents to Separe',
    about: [
      'Adds <server>/mcp to the coding agents on this machine (Claude Code, Cursor, VS Code, Codex CLI, Gemini CLI, OpenCode, Windsurf) and installs the client skills into .claude/skills. Only the URL is written: each agent signs in with OAuth once per server.',
      'Agents connected over MCP read the server skills there. A known server\'s plugin skills are installed too. The same client skills: npx skills add %repository%',
    ],
    usage: [
      ['separe agents [--url <server>] [--client <ids>|all] [--scope user|project] [--dir <path>]', 'both: the MCP server and the skills'],
      ['separe agents mcp [--url <server>] [--client <ids>|all] [--scope user|project] [--project <id>]', 'only the MCP server'],
      ['separe agents skills [name …] [--dir <path>]', 'only the skills'],
      ['separe agents --list', 'what it would install: the skills and the agents found'],
    ],
    options: [
      ['--client <ids>', 'the agents to configure, or all (default: the ones installed; with --scope project, the ones this repository uses or whose program is installed)'],
      ['--scope <where>', 'user (default) or project: the repository\'s files (.mcp.json, .cursor/mcp.json, .vscode/mcp.json, …), with its projectId as the default project'],
      ['--project <id>', 'the connection\'s default project (<server>/mcp?project=<id>)'],
      ['--dir <path>', 'where the skills go (default .claude/skills; Cursor, Codex and others: any folder their agent reads)'],
      ['--list', 'show the skills and the agents; change nothing'],
      ['--force', 'replace an MCP entry of the same name, and skills that differ (local edits are lost)'],
    ],
    examples: ['separe agents --url https://cms.example.com', 'separe agents mcp --scope project --client claude-code', 'separe agents skills --dir .cursor/skills'],
    advanced: [
      ['--name <name>', 'the server\'s name in the agents (default separe)'],
      ['--from <source>', 'skills from a folder with skills/<name>/SKILL.md or a git URL (plugin authors)'],
    ],
    target: ['this machine\'s agents (or this repository with --scope project); the server: --url, else SEPARE_URL, else the only stored login.'],
  },

  schema: {
    title: 'Schema, Structure and dashboard as code',
    about: ['separe deploy deploys the schema together with the settings, automations and dictionary of this repository.'],
    usage: [
      ['separe schema diff [--schema <file>] [--exit-code]', 'what a deploy would change on the server, and who owns the schema (code or live)'],
      ['separe schema deploy [--schema <file>] [--structure <file>] [--force] [--takeover]', 'deploy the schema, the Structure (config `structure`; none = the default Structure) and the project dashboard (config `dashboard`; none = it stays as it is)'],
      ['separe schema pull [--out schema.ts|schema.json] [--format ts|json|json-schema|structure|dashboard]', 'the stored schema as code or JSON'],
    ],
    options: [
      ['--schema <file>', 'the schema file to deploy or compare (default: separe.config.*)'],
      ['--structure <file>', 'deploy: the Structure file; --skip-structure leaves the Structure, --skip-dashboard the dashboard as they are'],
      ['--exit-code', 'diff: exit 1 when there are changes'],
      ['--force', 'deploy: also changes that drop fields with data'],
      ['--takeover', 'deploy: take back a schema or a dashboard an admin is editing live (owner "live"); the schema is managed in code again'],
      ['--format <f>', 'pull: ts (defineType / defineForm code for separe.config.ts), json, json-schema (JSON Schema 2020-12 of the stored documents), structure (the stored Structure as JSON) or dashboard (defineDashboard code)'],
      OUT,
    ],
    examples: ['separe schema diff', 'separe schema deploy --dry-run', 'separe schema pull --format ts --out schema.ts'],
    target: remote('schema:write'),
  },

  deploy: {
    title: 'Deploy: make the server match this repository',
    about: [
      `Parts: ${PARTS}. A part runs when this repository has it: \`schema\` in separe.config.*, a settings file (separe.settings.json, or \`settings\` in the config), automation files (./automations or \`automations\` in the config), \`i18n.extract\` in the config, \`plugins\` in the config.`,
      'Every part is checked first; nothing is saved while one has a problem. Plugins are compared only: install them on the server.',
    ],
    usage: [
      ['separe deploy [--only <parts>] [--dry-run]', 'check every part, then save; --dry-run shows what would change and saves nothing'],
    ],
    options: [
      ['--only <parts>', `only these parts, comma separated (${PARTS}; default: every part this repository has)`],
      ['--dry-run', 'what deploy would change; nothing is saved'],
      ['--exit-code', 'with --dry-run: exit 1 when something would change or a plugin differs (CI)'],
      ['--force', 'schema: also changes that drop fields with data'],
      ['--takeover', 'schema: take back a schema or dashboard an admin is editing live'],
      ['--yes', 'settings: confirm without the question (required when not on a terminal: CI)'],
      json('{ dryRun, parts: { schema, settings, automations, dictionary, plugins }, changed }'),
    ],
    examples: ['separe deploy --dry-run', 'separe deploy', 'separe deploy --only schema,settings --yes'],
    advanced: [
      ['--schema <file>', 'schema: a schema file instead of `schema` in separe.config.*'],
      ['--structure <file>', 'schema: a Structure file instead of `structure` in the config'],
      ['--skip-structure', 'schema: leave the server\'s Structure as it is'],
      ['--skip-dashboard', 'schema: leave the server\'s dashboard as it is'],
    ],
    target: remote('a token that can write each part; settings need an admin'),
  },

  pull: {
    title: 'Pull: the server\'s parts as files of this repository',
    about: ['The reverse of separe deploy. The schema: separe schema pull.'],
    usage: [
      ['separe pull settings [--out separe.settings.json]', 'the project\'s settings, plugin options, roles, webhooks, forms, AI settings, retention and shared views as one file. Never a secret.'],
      ['separe pull automations [--out automations]', 'every automation\'s draft into <folder>/<id>.json ("enabled": true when it is on)'],
      ['separe pull routes [--site <id>] [--out separe.routing.json]', 'the public routing snapshot for the Next proxy (createSepareProxy)'],
      ['separe pull firewall [--out separe.firewall.json]', 'the website rule snapshot for withSepareFirewall'],
    ],
    options: [
      ['--out <path>', 'the file or folder to write (default: the one named above, or the config\'s; - for standard output)'],
      ['--site <id>', 'routes: one site of the project'],
    ],
    examples: ['separe pull settings', 'separe pull routes --out separe.routing.json'],
    target: remote('settings: an admin token; routes and firewall: a read token', { readToken: true }),
  },

  typegen: {
    title: 'TypeScript types',
    about: ['For the schema and the results of defineQuery().'],
    usage: [
      ['separe typegen [--out types.ts] [--queries "src/**/*.ts"]', 'types from the first schema source found (Target)'],
      ['separe typegen --schema schema.json [--out types.ts]', 'types from a schema file (separe schema pull --out schema.json)', 'server'],
    ],
    options: [
      ['--out <file>', 'write the types there (default: standard output)'],
      ['--queries <glob>', 'scan for defineQuery() and add result types (repeatable; quote the glob)'],
      ['--schema <file>', 'a schema file instead of the server', 'server'],
      json('{ "file", "source", "queries", "files", "issues" }, and "typescript" (the types) without --out'),
    ],
    examples: ['separe typegen --out src/separe.types.ts --queries "src/**/*.ts"'],
    target: [
      ['separe.config.* with `schema` here, else a server (--url, separe.config.*, SEPARE_URL, a content:read token), else --schema <file>, else this machine\'s data.', 'server'],
      ['the schema deployed on the server: --url, else separe.config.*, SEPARE_URL and SEPARE_READ_TOKEN or SEPARE_TOKEN, else your login.', 'client'],
    ],
  },

  graphql: {
    title: 'The GraphQL schema of a project',
    about: ['For editors and code generators. The schema has what the token may read, and needs the GraphQL API module on.'],
    usage: [['separe graphql schema [--dataset <name>] [--out schema.graphql]', 'print the schema, or write it to a file; what is left out is a note on standard error']],
    options: [
      ['--out <file>', 'write the schema there (default: standard output)'],
      ['--dataset <name>', 'the dataset (default: the config\'s, then SEPARE_DATASET, then production)'],
      json('{ "file", "dataset", "warnings" }, and "sdl" (the schema) without --out'),
    ],
    examples: ['separe graphql schema --out schema.graphql'],
    target: remote('a read token (content:read), or none when the project publishes its schema', { readToken: true }),
  },

  documents: {
    title: 'Documents: query, fetch, write and validate content',
    about: ['One command is one transaction. --dry-run runs everything (validation, references) and saves nothing.'],
    usage: [
      ['separe documents validate [--project <id>]', 'validate every published document with publish rules; exit 1 on errors (a CI check)', 'server'],
      ['separe documents query \'<GROQ>\' [--params \'<JSON>\'] [--perspective published|drafts|raw]', 'run a GROQ-lite query; prints the result as JSON'],
      ['separe documents get <id> [<id> …]', 'fetch documents by id'],
      ['separe documents create <file | -> [--replace | --missing] [--strict]', 'create the documents of a JSON file (an object or an array) or NDJSON, by their exact _id (drafts.<id> makes a draft; without _id a published document gets a new id)'],
      ['separe documents patch <id> [<file | ->] [--set path=value …] [--unset path …] [--if-revision <rev>]', 'apply patch operations ({ "set", "unset", "inc", "dec", "insert", … }) to that exact id; a drafts.<id> is made from the published document when there is no draft'],
      ['separe documents publish | unpublish | delete <id> [<id> …] [--force]', 'publish the drafts, take published documents down (kept as drafts), or delete them with their drafts'],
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
      json('the server\'s answer ({ transactionId, results, validation, … }); an error prints { "error": { "code", "message", "hint" } } on standard error'),
    ],
    examples: [
      'separe documents query \'*[_type == "post"][0...5]{title}\' --url https://cms.example.com --project <id>',
      'separe documents create post.json --dry-run',
      'separe documents patch drafts.post-1 --set title=Hello && separe documents publish post-1',
    ],
    target: [...remote('content:read; writes: content:write or content:publish', { readToken: true }), 'A public dataset needs no token.'],
  },

  media: {
    title: 'Media: upload files to the media library',
    about: ['The server makes the image sizes websites ask for on its own: after uploads, publishes, imports and restores.'],
    usage: [
      ['separe media upload <file> [<file> …] [--alt <text>] [--title <text>] [--folder <id or path>] [--kind image|file]', 'upload each file and print its asset id (image-… or file-…), the id an image or file field references. The same bytes uploaded again give the existing asset.'],
    ],
    options: [
      ['--alt <text>', 'the alt text of every file'],
      ['--title <text>', 'the title of every file'],
      ['--folder <id or path>', 'a media folder for new files ("Brand/Campaign" or its fld_ id)'],
      ['--kind <image|file>', 'images (jpg, png, webp, avif, gif, svg) become image assets, everything else file assets; --kind chooses'],
    ],
    examples: ['separe media upload hero.jpg --alt "The team at work" --folder Brand'],
    target: remote('assets:write'),
  },

  cors: {
    title: 'CORS origins: the browser origins allowed to call the API',
    usage: [
      ['separe cors list', 'the allowed origins'],
      ['separe cors add <origin> [--credentials]', 'allow an origin, e.g. https://www.example.com, or * for any origin'],
      ['separe cors remove <origin|id>', 'remove an origin'],
    ],
    options: [['--credentials', 'add: allow requests with credentials (cookies)']],
    examples: ['separe cors add https://www.example.com', 'separe cors list'],
    target: remote('an admin token'),
  },

  digest: {
    title: 'Digests: list, preview and send email digests',
    usage: [
      ['separe digest list', 'the digests, their next run and whether they are paused'],
      ['separe digest preview <id> [--as <user id>] [--html]', 'the digest as it would go out now (Markdown; --html the email\'s HTML), as you or one recipient'],
      ['separe digest send <id> --dry-run', 'who would get it now and who would be skipped'],
      ['separe digest send <id> --yes', 'send it to every recipient now'],
    ],
    options: [
      ['--org <id>', 'an organization\'s digests (its administrators)'],
      ['--instance', 'the server\'s own digests (instance admins)'],
      ['--as <user id>', 'preview: as this recipient, with their access and time zone'],
      ['--html', 'preview: print the email\'s HTML'],
      ['--dry-run', 'send: list the recipients and what would happen, send nothing'],
      ['--yes', 'send: confirm the send (a paused digest is refused: notifications_paused)'],
      ['--json', 'the API\'s answer as JSON'],
    ],
    examples: ['separe digest list', 'separe digest preview dig_… --as usr_…', 'separe digest send dig_… --dry-run'],
    target: remote('an admin token'),
  },

  api: {
    title: 'Call any HTTP route of the server',
    about: ['The answer is printed as JSON (other content types as they come). An error answer exits 1 and prints the server\'s code, message, details and hint. Routes: docs/reference/http-api.md'],
    usage: [['separe api <METHOD> <path> [--data <JSON | @file.json | ->] [--query key=value …] [--out <file>]', 'send one request']],
    options: [
      ['<METHOD>', 'GET, POST, PUT, PATCH or DELETE'],
      ['<path>', '/v1/… or /p/…: an absolute route; {project} stands for the project id. A path without a leading slash (members, email/messages) is under /v1/projects/<project>/. Content routes (documents, queries, history, assets) are under /p/{project}/v1/: pass them absolute.'],
      ['--data <body>', 'the JSON body: inline, @file.json, or - to read standard input'],
      ['--query <key=value>', 'a query parameter; repeat it (a ?query in the path works too)'],
      OUT,
      ['--json', 'print an error answer as the server\'s JSON ({ error: { code, message, details, hint } })'],
    ],
    examples: [
      'separe api GET members',
      'separe api GET email/messages --query status=failed --query pageSize=20',
      'separe api POST automations/dry-run --data \'{"id": "weekly-digest"}\'',
      'separe api GET preview-links',
      'separe api POST routes/rebuild',
    ],
    target: remote(),
  },

  dataset: {
    title: 'Datasets: list, export, import and promote',
    about: ['--conflict overwrite and --delete-missing overwrite or delete documents: they ask on a terminal, and need --yes otherwise. Imports, promotions and restores make the image sizes in the background.'],
    usage: [
      ['separe dataset list', 'the datasets of the project'],
      ['separe dataset export [<dataset>] [--datasets a,b] [--no-assets] [--no-drafts] [--types post,author] [--with-comments] [--out file.tar.gz] [--put <presigned URL>]', 'an archive of datasets with their media'],
      ['separe dataset export <dataset> --ids a,b | --query \'<GROQ>\' [--references direct]', 'a selection: those documents and the media they use'],
      ['separe dataset import <file> [--conflict skip|overwrite|newIds] [--as draft|published|archive] [--schema] [--settings]', 'a Separe or Sanity export (.tar.gz), NDJSON, or a Notion export (.zip: pages as a page tree, databases as types, files into the media library; --page-type, --columns), through the write pipeline'],
      ['separe dataset promote --from <dataset> --to <dataset> [--mode published|all] [--delete-missing] [--ids a,b] [--no-redirects]', 'copy one dataset into another; the managed redirects go along (merged), except with --ids or --no-redirects'],
    ],
    options: [
      ['--conflict <c>', 'import: skip (default), overwrite or newIds for documents that exist'],
      ['--as <state>', 'import: draft (default), published or archive'],
      ['--schema', 'import: apply the archive\'s schema (admin)'],
      ['--settings', 'import: apply the archive\'s settings (admin)'],
      ['--page-type <type>', 'import, Notion: the type of the pages'],
      ['--columns <map>', 'import, Notion: database columns to fields (JSON or @file.json)'],
      ['--source-dataset <name>', 'import: the dataset of a multi-dataset archive to read'],
      ['--no-comments', 'import: leave the archive\'s comments out'],
      ['--allow-remote-assets', 'import: download asset URLs of NDJSON from other hosts'],
    ],
    examples: ['separe dataset export production --out site.tar.gz', 'separe dataset import site.tar.gz --dataset staging --dry-run', 'separe dataset promote --from staging --to production --dry-run'],
    target: DATA_REMOTE,
  },

  backup: {
    title: 'Backups',
    about: ['Snapshots of a project, their targets and schedules.', 'delete, prune and restore delete or overwrite data: they ask on a terminal, and need --yes otherwise (cron, CI).'],
    usage: [
      ['separe backup create [--label <text>] [--datasets a,b] [--target <name>]', 'a snapshot of the project'],
      ['separe backup list [--target <name>] [--rescan]', 'the snapshots'],
      ['separe backup show <id> [--against live|<id>] [--out file.tar.gz] [--target <name>]', 'what a snapshot holds; --against: how it differs from the live content or another snapshot; --out: the archive itself'],
      ['separe backup delete <id> [--target <name>]', 'delete a snapshot'],
      ['separe backup restore <id> [--datasets a,b] [--ids a,b] [--no-schema] [--settings] [--no-redirects] [--target <name>]', 'put a snapshot back (all of it, datasets or documents)'],
      ['separe backup restore <id> --new-project [--name <name>] [--project <id>] [--organization <slug>] [--target <name>]', 'make a new project from it, also of a deleted project', 'server'],
      ['separe backup prune [--target <name>] [--keep-last N] [--keep-hourly N] [--keep-daily N] [--keep-weekly N] [--keep-monthly N]', 'delete the snapshots the retention rule does not keep'],
      ['separe backup send --target <separe target> [--datasets a,b] [--snapshot <id>] [--no-schema] [--no-settings]', 'send a snapshot to another Separe server and restore it there'],
      ['separe backup targets list | add --name <n> --kind <local|s3|sftp|ftp|rclone|separe> --config \'<json>|@file.json\' [--encrypt] | test <name> | remove <name>', 'where snapshots go', 'server'],
      ['separe backup schedule list | add --name <n> --cron "0 3 * * *" [--target <name>] [--keep-last N …] | run <id> | remove <id>', 'snapshots on a schedule', 'server'],
      ['separe backup server create|list|status|verify|restore', 'backups of the whole server (separe backup server --help)', 'server'],
    ],
    examples: ['separe backup create --label "Before the redesign"', 'separe backup show <id> --against live', 'separe backup prune --keep-daily 7 --keep-weekly 4 --yes'],
    target: [...DATA_REMOTE, ['targets, schedule and server: this machine\'s server only.', 'server']],
  },

  'backup server': {
    title: 'Server backups',
    about: ['The whole server. In the Studio: Server admin › Services › Backups.', 'Restore with the server stopped. It verifies the archive first and moves the current files to <data>/pre-restore-<time>/.'],
    usage: [
      ['separe backup server create [--upgrade]', 'a backup of the databases, files and settings'],
      ['separe backup server list', 'the server backups'],
      ['separe backup server status', 'the last backup, the schedule and the target'],
      ['separe backup server verify [<id|file>] [--passphrase-file <file>]', 'check that an archive is whole and readable'],
      ['separe backup server restore <id|file> [--passphrase-file <file>]', 'put a server backup back'],
    ],
    options: [
      ['--passphrase-file <file>', 'the passphrase of an encrypted archive (or SEPARE_BACKUP_PASSPHRASE)'],
    ],
    examples: ['separe backup server create', 'separe backup server restore <id> --dry-run'],
    advanced: [['--upgrade', 'a backup before an upgrade: the databases only, marked "Before upgrade" (the installer uses it)']],
    target: [SERVER],
  },

  migration: {
    title: 'Content migrations',
    about: ['defineMigration() modules, field renames and ACF imports.'],
    usage: [
      ['separe migration run <migration.js> [--datasets a,b]', 'run a defineMigration() module', 'server'],
      ['separe migration rename-field --type <type> --from <field> --to <field> [--datasets a,b] [--no-schema]', 'rename a field in the documents and the schema'],
      ['separe migration import-acf <acf-export.json> [--out schema.ts|schema.json]', 'convert ACF field groups (WordPress) to Sanity-style types; no server needed', 'server'],
    ],
    options: [['--no-schema', 'rename-field: leave the schema as it is'], ['--out <file>', 'import-acf: write the types there (default: standard output)', 'server']],
    examples: [['separe migration run migrations/split-name.js --dry-run', 'server'], 'separe migration rename-field --type post --from summary --to excerpt', ['separe migration import-acf acf-export.json --out schema.ts', 'server']],
    target: [...DATA_REMOTE, ['migration run needs the server package (npx separe-server migration run --url …).', 'client']],
  },
}
