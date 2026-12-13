// TES-814: the help pages of separe-server's server-only commands, as data in the format of sdk/cli/help-pages.ts
// (the client CLI's commands), kept out of the separe package. ./help.ts registers them; sdk/cli/help.ts renders every
// page with one template (title, Usage, Options, Examples, Target).
// Changing a command's flags: update its page here (test/cli-help.test.ts checks every flag a page names exists).
import type { HelpPage } from '../../sdk/cli/help.ts'
import { remote, SERVER, pickup, CONFIG, DRY_RUN, YES, json, SERVER_PROJECT } from '../../sdk/cli/help-pages.ts'

export const SERVER_HELP_PAGES: Record<string, HelpPage> = {
  init: {
    title: 'Set up an instance',
    about: ['Writes .env with its secrets, sets up the database, email, the first admin and project, and a starter schema.'],
    usage: [
      ['separe init', 'four questions: local or server, the public URL, the admin email (or later), the first project'],
      ['separe init --yes [flags]', 'no questions: the defaults plus the flags below'],
      ['separe init --config setup.json [flags]', 'no questions, from a JSON file (https://separe.dev/docs/self-hosting/install-and-configure#config-file)'],
    ],
    options: [
      ['--server', 'a server (default: this computer, for development)'],
      ['--public-url <url>', 'e.g. https://cms.example.com (default http://localhost:<port>)'],
      ['--admin-email <email>', 'create the first admin now (no password: one is generated and shown once); without it, a one-time setup token goes into .env for the Studio'],
      ['--admin-name <name>', 'the first admin\'s name'],
      ['--admin-password <p>', 'the first admin\'s password; --admin-password-file <file> reads it from a file'],
      ['--project <name>', 'also create the first project (with the starter schema deployed)'],
      ['--template <clean|blog>', 'the starter schema in separe.config.ts: clean (default: site settings with SEO defaults) or blog (post, page, author, category); existing schema code is kept'],
      ['--with <list>', 'options, asked for and tested live: postgres, s3; deployment files: docker, caddy, nginx, systemd'],
      ['--database-url <url>', 'Postgres (implies postgres; with docker and no URL, Postgres runs in Compose); --database-schema <name> its schema'],
      ['--s3-url <url>', 's3://KEY:SECRET@host/bucket?region=…&prefix=…&pathStyle=1 (implies s3; s3+http:// for plain HTTP, no host for AWS)'],
      ['--domain <host>', 'the host name for TLS in the Caddyfile or nginx.conf'],
      ['--dir <path>', 'where .env and the deployment files go (default .)'],
      ['--data-dir <path>', 'the data directory (default ./data)'],
      ['--port <n>', 'default 4400, or the next free port'],
      ['--force', 'replace an existing .env and files (backups are kept)'],
      ['--dry-run', 'validate and show the plan; write nothing'],
      ['--no-test', 'skip the live connection tests'],
      json('the plan or the result (with --yes or --config)'),
      ['--agent-skills', 'also install the Separe agent skills into <dir>/.claude/skills'],
      ['--mcp', 'also add <public URL>/mcp to the coding agents on this machine (Claude Code, Cursor, VS Code, Codex, …; OAuth, never a token; see separe mcp configure)'],
    ],
    examples: [
      'separe init',
      'separe init --yes --admin-email you@example.com --project "My site"',
      'separe init --yes --server --public-url https://cms.example.com --with docker,caddy --dry-run',
    ],
    target: ['This machine: .env and the deployment files in --dir, the data directory, and with --admin-email the first admin and project in the new database.'],
  },

  serve: {
    title: 'Start the server',
    about: ['SQLite or Postgres, many projects and users.', 
      'The Studio is at <address>/admin/, the API at /v1 and MCP at /mcp. Ctrl+C stops the server.',
      'First time: separe init sets the instance up, separe seed adds the demo project, separe doctor checks the setup.',
    ],
    usage: [['separe serve', 'start the server in the foreground']],
    examples: ['separe serve', 'SEPARE_PORT=4500 separe serve'],
    target: ['This machine: settings from the environment and ./.env (separe init writes it): SEPARE_PORT (4400), SEPARE_HOST (0.0.0.0), SEPARE_DATA_DIR (./data), SEPARE_PUBLIC_URL, SEPARE_DATABASE_URL (Postgres). Reference: docs/reference/configuration.md'],
  },

  seed: {
    title: 'Seed the Demo site',
    about: ['Schema, content, images and settings for every feature.', 
      'Prints the demo logins (demo@example.com / demo on a new instance) and tokens. They are for local use only.',
      'Every run creates another Demo site project; delete the data directory (SEPARE_DATA_DIR, ./data) to start over. Then start the server: separe serve',
      'Guide: docs/getting-started/demo.md',
    ],
    usage: [
      ['separe seed [--fetch-media] [--media-cache <dir|off>] [--json]', 'create the Demo site on this server'],
      ['separe seed --organization <name> [--refresh [--dry-run]] [--json]', 'the demo next to real projects, in an organization of its own'],
    ],
    options: [
      ['--organization <name>', 'the Demo site in a new organization of this name, owned by the instance\'s admin. Nothing outside that organization changes, the demo people get a random password (they cannot sign in), existing accounts are never changed, and no token is printed.'],
      ['--refresh', 'with --organization: bring that organization\'s Demo site to the current demo content. The documents and files of the seed are reset to the seed (a document deleted by hand comes back); documents made by hand, form submissions, settings and the files the Demo site has stay. Accounts, members and roles are never changed. A safety snapshot is taken first.'],
      ['--dry-run', 'with --refresh: show what would change, change nothing'],
      json('the project, the logins, the tokens and the image sizes (with --refresh: what changed); errors as { "error": { "code", "message", "hint" } }'),
      ['--fetch-media', 'download the demo\'s real photos and videos from Pexels into the cache first (about 77 MB, once; later runs keep what is there), then seed with them'],
      ['--media-cache <dir|off>', 'the demo media cache: real photos and videos from Pexels instead of the drawn pictures (default ~/.cache/separe/demo-media when it is there); off: the drawn pictures only. Without --fetch-media the seed never downloads anything.'],
    ],
    examples: ['separe seed', 'separe seed --fetch-media', 'separe seed --organization "Demo" --refresh --dry-run'],
    target: [SERVER],
  },

  upgrade: {
    title: 'Upgrade this server',
    about: ['npm installs: the changelog span, a database backup, npm install, a check.', 'Docker images and git checkouts are not modified: the command prints the steps for them instead.'],
    usage: [
      ['separe upgrade [--to <version|path/to/separe-server-<v>.tgz>] [--dry-run] [--yes] [--json]', 'upgrade to the latest version, or to --to'],
      ['separe upgrade --rollback [--to <version|tgz>] [--dry-run] [--yes] [--json]', 'reinstall the version before the last upgrade and put its database backup back'],
    ],
    options: [
      ['--to <v>', 'the version to install (default: the latest from the update check), or a local tarball (a separe-<v>.tgz next to it is installed with it)'],
      ['--dry-run', 'show the plan (changelog span, backup, install, migrations) and change nothing'],
      ['--yes', 'do it without asking (required when not on a terminal)'],
      ['--rollback', 'destructive: every change since the upgrade is lost; stop the server first'],
      ['--restart <unit>', 'restart this systemd unit afterwards (systemctl restart <unit>); otherwise restart it yourself'],
      ['--dir <path>', 'the install directory (default: where this @separecms/server is installed)'],
      ['--passphrase-file <file>', '--rollback of an encrypted pre-upgrade archive whose passphrase the server cannot read (or SEPARE_BACKUP_PASSPHRASE)'],
      json(),
    ],
    examples: ['separe upgrade --dry-run', 'separe upgrade --yes --restart separe'],
    target: ['This machine\'s npm install of @separecms/server (--dir) and its database (backed up first).'],
  },

  'site-address': {
    title: 'The address of this server',
    about: ['The Studio is at <address>/admin/, the API at /v1 and MCP at /mcp.', 
      'Locked while SEPARE_PUBLIC_URL is set in the environment (.env): remove it and restart to change the address here.',
      'Guides: docs/self-hosting/site-address.md, docs/self-hosting/project-hosts.md',
    ],
    usage: [
      ['separe site-address show [--json]', 'the address of this server'],
      ['separe site-address check <address> [--json]', 'DNS and a token round-trip on port 80 through the address; names the cause when it fails'],
      ['separe site-address set <address> [--dry-run] [--grace-days 30] [--skip-checks] [--skip-certificate] [--json]', 'checks, gets the certificate (Caddy, on demand), switches; the old address redirects (301) for --grace-days'],
      ['separe site-address base-domain <domain | off> [--dry-run] [--json]', 'project hosts: https://<projectId>.<domain>/v1/… serves each project\'s API (needs a wildcard DNS record *.<domain>); off turns them off'],
    ],
    options: [
      ['--dry-run', 'set: list what the change affects and run the checks; base-domain: check the DNS record. Nothing changes.'],
      ['--grace-days <n>', 'how long the old address redirects (default 30)'],
      ['--skip-checks', 'store the address without the checks (the installer uses it before the first start)'],
      ['--skip-certificate', 'store the address without getting a certificate'],
      json(),
    ],
    examples: ['separe site-address check cms.example.com', 'separe site-address set cms.example.com --dry-run'],
    target: [SERVER, pickup('10 seconds')],
  },

  modules: {
    title: 'Modules: the optional parts of this server',
    about: ['In the Studio: Server admin › Modules & plugins.', 'The magic link is a sign-in method: separe sign-in on|off magic_link.'],
    usage: [
      ['separe modules list [--json]', 'the optional modules and whether each is on'],
      ['separe modules on <module> [<module> …] [--json]', 'turn modules on for the whole server'],
      ['separe modules off <module> [<module> …] [--json]', 'turn modules off for the whole server; off firewall is the way out when a firewall rule locked everyone out of the Studio'],
    ],
    options: [json()],
    examples: ['separe modules list', 'separe modules off firewall'],
    target: [SERVER, 'An organization or a project can still turn a module off for itself.', pickup('a few seconds')],
  },

  'sign-in': {
    title: 'Sign-in methods: how people sign in',
    about: ['In the Studio: Server admin › Sign-in methods.', 'Methods: password (email and password), magic_link (a sign-in link by email).'],
    usage: [
      ['separe sign-in list [--json]', 'the sign-in methods and whether each is on'],
      ['separe sign-in on <method> [<method> …] [--json]', 'on password is the way back in when nobody can sign in: password sign-in works again for everyone, with the passwords they had'],
      ['separe sign-in off <method> [<method> …] [--json]', 'refused while it would lock people out (password off needs the magic link on, an email transport that delivers, a delivered test email and an instance admin with a verified address)'],
    ],
    options: [json()],
    examples: ['separe sign-in on password', 'docker compose exec separe separe-server sign-in on password'],
    target: [SERVER, pickup('a few seconds')],
  },

  users: {
    title: 'Users of this server',
    usage: [
      ['separe users create --email <address> --password <at least 10 characters> [--name <text>] [--admin] [--json]', 'a user in the database; --admin makes it an instance admin'],
      ['separe users reset-link <address> [--json]', 'print a one-time link (24 hours) that sets the account\'s password: the way back in for an account without a password, after separe sign-in on password'],
    ],
    options: [
      ['--email <address>', 'the user\'s email address'],
      ['--password <p>', 'at least 10 characters'],
      ['--name <text>', 'the user\'s name'],
      ['--admin', 'an instance admin'],
      json('create: { "user": { "id", "email", "name", "instanceAdmin" }, "signInUrl" }'),
    ],
    examples: ['separe users create --email ada@example.com --password "correct horse battery" --admin', 'separe users reset-link ada@example.com'],
    target: [SERVER],
  },

  tokens: {
    title: 'API tokens',
    about: ['For a project, for a person\'s agents, or for the whole server.', 'The secret is printed once, last, alone on its line.'],
    usage: [
      ['separe tokens create --project <id> [--label <text>] [--role <role> | --permissions <list>] [--datasets a,b]', 'an API token of the project; prints the secret once and the MCP connect command'],
      ['separe tokens create --personal --email <user> [--organizations o1,o2] [--projects p1,p2] [--datasets <projectId>=a,b] [--expires-days 90|never]', 'a personal agent token of a user (MCP only): every organization of the user, or the ones named; datasets per project'],
      ['separe tokens create --instance --scope read|ops [--expires-days 90] [--organizations o1,o2] [--read-types <types>] [--allow-ips <ranges>] [--rate-limit 600]', 'an instance token (tsi_…): read = the content of every project in reach, ops = health, metrics, database, backups, updates (no content)'],
      ['separe tokens list --instance [--json]', 'the instance tokens with their status (never the secrets)'],
      ['separe tokens revoke --instance <id> [--json]', 'revoke an instance token at once'],
    ],
    options: [
      ['--label <text>', 'the token\'s name in the Studio'],
      ['--role <role>', 'viewer, contributor, editor, developer or admin'],
      ['--permissions <list>', 'permissions instead of a role, e.g. content:read,content:write'],
      ['--datasets <list>', 'the datasets it reaches (a,b; --personal: <projectId>=a,b per project)'],
      ['--expires-days <n>', 'instance tokens: required, 1 to 365 (default 90); personal tokens: a number or never'],
      ['--description <text>', 'instance tokens: what it is for'],
      ['--read-types <types>', 'instance read tokens: the types it reads (default *: every type without private content; name a private type such as lead to read it; all = private content too)'],
      ['--allow-ips <ranges>', 'instance tokens: the addresses it may come from (10.0.0.0/8,203.0.113.7)'],
      ['--rate-limit <n>', 'instance tokens: requests per minute'],
      json('create: { "token": { "id", "label", "secret", "permissions", "expiresAt", … }, "mcp": { "url", "claudeCode" } }; the secret is in it once, like on the terminal'),
    ],
    examples: ['separe tokens create --project <id> --role editor --label "Website"', 'separe tokens create --instance --scope ops --expires-days 30', 'separe tokens list --instance'],
    target: [SERVER],
  },

  search: {
    title: 'The full-text search index of this server',
    usage: [
      ['separe search reindex [--project <id>] [--dataset <name>] [--json]', 'rebuild the search index (every project and dataset without flags)'],
      ['separe search status [--project <id>] [--json]', 'the index of each dataset and the engine\'s features (typo tolerance, words inside words)'],
    ],
    options: [SERVER_PROJECT, ['--dataset <name>', 'reindex: the dataset (default: every dataset)'], json()],
    examples: ['separe search status', 'separe search reindex --project <id>'],
    target: [SERVER],
  },

  embeds: {
    title: 'Embeds: re-resolve stale embed previews (for cron)',
    usage: [['separe embeds refresh --project <id> [--dataset production] [--older-than-days 30] [--limit 25] [--dry-run]', 'fetch the previews older than --older-than-days again; prints a JSON report, exit 1 when one failed']],
    options: [
      ['--project <id>', 'the project (required)'],
      ['--dataset <name>', 'the dataset (default production)'],
      ['--older-than-days <n>', 'refresh previews older than this (default 30)'],
      ['--limit <n>', 'at most this many (default 25)'],
      DRY_RUN,
    ],
    examples: ['separe embeds refresh --project <id> --older-than-days 7'],
    target: [SERVER],
  },

  dataset: {
    title: 'Datasets: list, export, import and promote',
    about: ['--conflict overwrite and --delete-missing overwrite or delete documents: they ask on a terminal, and need --yes otherwise.'],
    usage: [
      ['separe dataset list [--json]', 'the datasets of the project'],
      ['separe dataset export [<dataset>] [--datasets a,b] [--no-assets] [--no-drafts] [--types post,author] [--with-comments] [--out file.tar.gz] [--put <presigned URL>]', 'an archive of datasets with their media'],
      ['separe dataset export <dataset> --ids a,b | --query \'<GROQ>\' [--references direct] [--types …]', 'a selection: those documents and the media they use'],
      ['separe dataset import <file> [--dataset <name>] [--conflict skip|overwrite|newIds] [--as draft|published|archive] [--schema] [--settings] [--dry-run] [--yes]', 'a Separe or Sanity export (.tar.gz) or NDJSON into one dataset, through the write pipeline (content:write; --schema and --settings apply the archive\'s schema and settings and need admin)'],
      ['separe dataset import <export.zip> [--dataset <name>] [--page-type <type>] [--publish] [--overwrite] [--columns <JSON | @file.json>] [--dry-run]', 'a Notion export (Markdown & CSV), detected from the file: pages as a page tree, databases as types, files into the media library (docs/guides/migrating/notion.md)'],
      ['separe dataset promote --from <dataset> --to <dataset> [--mode published|all] [--delete-missing] [--ids a,b] [--no-redirects | --redirects] [--dry-run] [--yes]', 'copy one dataset into another; the managed redirects go along (merged; the target keeps its own), except with --ids or --no-redirects'],
    ],
    options: [
      ['--source-dataset <name>', 'import: the dataset of a multi-dataset archive to read'],
      ['--no-comments', 'import: leave the archive\'s comments out'],
      ['--allow-remote-assets', 'import: download asset URLs of NDJSON from other hosts'],
      DRY_RUN,
      YES,
      json(),
    ],
    examples: ['separe dataset export production --out site.tar.gz', 'separe dataset import site.tar.gz --dataset staging --dry-run', 'separe dataset promote --from staging --to production --dry-run'],
    target: ['--project <id>: this machine\'s data directory, as the instance admin; or a server: --url <server> --project <id> --token <admin token> (SEPARE_TOKEN).'],
  },

  backup: {
    title: 'Backups',
    about: ['Snapshots of a project, their targets and schedules.', 'delete, prune and restore delete or overwrite data: they ask on a terminal, and need --yes otherwise (cron, CI).'],
    usage: [
      ['separe backup create [--label <text>] [--datasets a,b] [--target <name>]', 'a snapshot of the project'],
      ['separe backup list [--target <name>] [--rescan] [--json]', 'the snapshots'],
      ['separe backup inspect|diff|download <id> [--target <name>] [--against live|<id>] [--out file]', 'what a snapshot holds, how it differs, the archive itself'],
      ['separe backup delete <id> [--target <name>] [--yes]', 'delete a snapshot'],
      ['separe backup restore <id> [--datasets a,b] [--ids a,b] [--no-schema] [--settings] [--no-redirects] [--target <name>] [--dry-run] [--yes]', 'put a snapshot back (all of it, datasets or documents)'],
      ['separe backup prune [--target <name>] [--keep-last N] [--keep-hourly N] [--keep-daily N] [--keep-weekly N] [--keep-monthly N] [--yes]', 'delete the snapshots the retention rule does not keep'],
      ['separe backup send --target <separe target> [--datasets a,b] [--snapshot <id>] [--no-schema] [--no-settings] [--dry-run]', 'send a snapshot to another Separe server and restore it there'],
      ['separe backup targets list | add --name <n> --kind <local|s3|sftp|ftp|rclone|separe> --config \'<json>|@file.json\' [--encrypt] | test <name> | remove <name>', 'where snapshots go (this machine\'s server only)'],
      ['separe backup schedule list | add --name <n> --cron "0 3 * * *" [--target <name>] [--keep-last N …] | run <id> | remove <id>', 'snapshots on a schedule (this machine\'s server only)'],
      ['separe backup server create|list|status|verify|restore', 'backups of the whole server (separe backup server --help)'],
    ],
    options: [DRY_RUN, YES, json()],
    examples: ['separe backup create --label "Before the redesign"', 'separe backup restore <id> --dry-run', 'separe backup prune --keep-daily 7 --keep-weekly 4 --yes'],
    target: ['--project <id>: this machine\'s data directory, as the instance admin; or a server: --url <server> --project <id> --token <admin token> (SEPARE_TOKEN). targets and schedule run on this machine\'s server only.'],
  },

  'backup server': {
    title: 'Server backups',
    about: ['The whole server. In the Studio: Server admin › Services › Backups.', 'Restore with the server stopped. It verifies the archive first and moves the current files to <data>/pre-restore-<time>/.'],
    usage: [
      ['separe backup server create [--upgrade] [--json]', 'a backup of the databases, files and settings'],
      ['separe backup server list [--json]', 'the server backups'],
      ['separe backup server status [--json]', 'the last backup, the schedule and the target'],
      ['separe backup server verify [<id|file>] [--passphrase-file <file>] [--json]', 'check that an archive is whole and readable'],
      ['separe backup server restore <id|file> [--dry-run] [--yes] [--passphrase-file <file>] [--json]', 'put a server backup back'],
    ],
    options: [
      ['--upgrade', 'a backup before an upgrade: the databases only, marked "Before upgrade" (the installer uses it)'],
      ['--passphrase-file <file>', 'the passphrase of an encrypted archive (or SEPARE_BACKUP_PASSPHRASE)'],
      DRY_RUN,
      YES,
      json(),
    ],
    examples: ['separe backup server create', 'separe backup server restore <id> --dry-run'],
    target: [SERVER],
  },

  migration: {
    title: 'Content migrations',
    about: ['defineMigration() modules and field renames.'],
    usage: [
      ['separe migration run <migration.js> [--dataset <name> | --datasets a,b] [--dry-run]', 'run a defineMigration() module'],
      ['separe migration rename-field --type <type> --from <field> --to <field> [--datasets a,b] [--no-schema] [--dry-run]', 'rename a field in the documents and the schema'],
    ],
    options: [['--no-schema', 'rename-field: leave the schema as it is'], DRY_RUN, json()],
    examples: ['separe migration run migrations/split-name.js --dry-run', 'separe migration rename-field --type post --from summary --to excerpt'],
    target: ['--project <id>: this machine\'s data directory, as the instance admin; or a server: --url <server> --project <id> --token <admin token> (SEPARE_TOKEN).'],
  },

  database: {
    title: 'The server\'s databases: schema migrations and maintenance',
    about: [
      'One action runs at a time per server: a running server\'s action (or another CLI\'s) makes this one wait for it (exit 1, maintenance_busy).',
      'Guide: docs/self-hosting/database.md#maintenance',
    ],
    usage: [
      ['separe database migrations [--json]', 'the schema migrations the database has applied, the ones the next start applies (pending), the squashed baselines it is stamped to, and the ones this version does not know (the server then refuses to start; exit 1). Read-only: migrations run when the server starts; content migrations are separe migration run.'],
      ['separe database status [--json]', 'the actions of each database with what they lock, an estimate and the last run'],
      ['separe database optimize [--database main|analytics] [--dry-run] [--json]', 'SQLite: refresh the planner statistics where needed and fold the write-ahead log into the file'],
      ['separe database analyze [--database main|analytics] [--dry-run] [--json]', 'refresh the planner statistics of every table'],
      ['separe database check [--quick] [--database main|analytics] [--dry-run] [--json]', 'the integrity check (SQLite: integrity_check and foreign keys; Postgres: amcheck, or a scan of every table)'],
      ['separe database vacuum [--incremental | --full] [--database main|analytics] [--dry-run] [--yes] [--json]', 'SQLite: rewrite the file without free pages (heavy: needs about twice the data free on disk). Postgres: VACUUM (ANALYZE), online'],
      ['separe database reindex [--database main|analytics] [--dry-run] [--yes] [--json]', 'rebuild every index, one table at a time (heavy; Postgres 12+: CONCURRENTLY)'],
      ['separe database unlock [--force] [--json]', 'clear a stuck maintenance lock and "saving paused" (a process that hangs, a host that is gone)'],
    ],
    options: [
      ['--database <which>', 'main (default): separe.db or the Postgres schema; analytics: analytics.db'],
      ['--quick', 'check: SQLite\'s quick_check'],
      ['--incremental', 'vacuum, SQLite: return free pages only'],
      ['--full', 'vacuum, Postgres: VACUUM FULL (heavy: takes each table offline while it is rewritten)'],
      ['--force', 'unlock: also while the holder still runs on this host or another host\'s lock has not expired'],
      ['--dry-run', 'the estimate and what stands in the way, without running anything'],
      ['--yes', 'run a heavy action without the question (scripts, cron)'],
      json(),
    ],
    examples: ['separe database status', 'separe database vacuum --dry-run', 'separe database migrations --json'],
    target: [SERVER],
  },

  storage: {
    title: 'Storage: move the data to Postgres, the files to S3',
    about: ['Stop the server first.'],
    usage: [
      ['separe storage move --to postgres://… [--from sqlite:<separe.db>] [--schema <name>] [--dry-run]', 'copy every table into an empty Postgres database (default --from: sqlite:$SEPARE_DATA_DIR/separe.db)'],
      ['separe storage move --to s3 [--from local:<blobs dir>] [--dry-run]', 'upload every stored file to the bucket of SEPARE_S3_*: the media library, form uploads, comment attachments and private files (default --from: local:$SEPARE_DATA_DIR/blobs; missing objects only)'],
    ],
    options: [
      ['--to <where>', 'postgres://… or s3'],
      ['--from <where>', 'sqlite:<file> or local:<folder> (defaults above)'],
      ['--schema <name>', 'Postgres: the schema to copy into'],
      ['--dry-run', 'show what would be copied; change nothing'],
      json('the report'),
    ],
    examples: ['separe storage move --to postgres://separe@localhost/separe --dry-run', 'separe storage move --to s3'],
    target: [SERVER],
  },

  automations: {
    title: 'Automations as code',
    about: ['Lists, runs, enabling and approval tasks are API routes (docs/reference/http-api/automations-and-webhooks.md#automations): separe api GET automations, separe api POST automations/<id>/run, separe api GET tasks --query mine=1.'],
    usage: [
      ['separe automations pull [--dir automations]', 'write every draft to <dir>/<id>.json'],
      ['separe automations push [files…] [--dir automations] [--dry-run] [--enable]', 'validate, then save changed files as drafts (--enable: and enable them)'],
      ['separe automations validate [files…] [--dir automations]', 'static checks, offline (no server needed); exit 1 on errors'],
      ['separe automations test <id|file.json> [--document <id>] [--sample <file.json|JSON>] [--json]', 'a dry run: content writes simulated, HTTP and email skipped'],
    ],
    options: [
      ['--dir <path>', 'the automations folder. Files: positional paths, else --dir, else `automations` in separe.config.* (definitions or a folder), else ./automations/'],
      ['--enable', 'push: also enable them'],
      ['--document <id>', 'test: the document the automation runs on'],
      ['--sample <file|JSON>', 'test: the event to run it with'],
      DRY_RUN,
      json(),
      CONFIG,
    ],
    examples: ['separe automations validate', 'separe automations push --dry-run', 'separe automations test weekly-digest'],
    target: remote(),
  },

  i18n: {
    title: 'UI dictionary: the translation keys of a website\'s code',
    usage: [['separe i18n extract [paths…] [--dry-run] [--functions t,i18n.t,$t] [--ext .ts,.vue] [--lang en] [--unused] [--json]', 'scan JS/TS/JSX/TSX/Astro/Svelte/Vue files (default: this folder) for t(\'key\', params, \'Fallback\') calls, print new, existing and unused keys, then register the new ones (status "new", source "extract")']],
    options: [
      ['--dry-run', 'print only; register nothing'],
      ['--functions <names>', 'the translation function names (default %functions%)'],
      ['--ext <list>', 'the file extensions to scan'],
      ['--lang <code>', 'the language of the fallback texts (default: the project\'s default language)'],
      ['--unused', 'list every dictionary key the code no longer uses (otherwise the first 20); never deletes them'],
      json(),
      CONFIG,
    ],
    examples: ['separe i18n extract src --dry-run'],
    target: [...remote(), 'Permissions: dictionary:register registers keys; content:read also lists existing and unused keys.'],
  },

}
