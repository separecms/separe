// TES-814: the help pages of separe-server's server-only commands, as data in the format of sdk/cli/help-pages.ts
// (the client CLI's commands), kept out of the separe package. ./help.ts registers them; sdk/cli/help.ts renders every
// page with one template (title, Usage, Options, Examples, Advanced, then the one-line Target).
// Changing a command's flags: update its page here (test/cli-help.test.ts checks every flag a page names exists).
import type { HelpPage } from '../../sdk/cli/help.ts'
import { SERVER, pickup, json, SERVER_PROJECT } from '../../sdk/cli/help-pages.ts'

export const SERVER_HELP_PAGES: Record<string, HelpPage> = {
  init: {
    title: 'Set up an instance',
    about: ['Writes .env with its secrets, sets up the database, email, the first admin and project, and a starter schema. Then: separe serve, and separe agents to connect your coding agents.'],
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
      ['--analytics <where>', 'sqlite (the default), main (the Postgres of the content), or postgres: the URL is in SEPARE_ANALYTICS_DATABASE_URL, or asked for'],
      ['--s3-url <url>', 's3://KEY:SECRET@host/bucket?region=…&prefix=…&pathStyle=1 (implies s3; s3+http:// for plain HTTP, no host for AWS)'],
      ['--domain <host>', 'the host name for TLS in the Caddyfile or nginx.conf'],
      ['--dir <path>', 'where .env and the deployment files go (default .)'],
      ['--data-dir <path>', 'the data directory (default ./data)'],
      ['--port <n>', 'default 4400, or the next free port'],
      ['--force', 'replace an existing .env and files (backups are kept)'],
      ['--no-test', 'skip the live connection tests'],
      json('the plan or the result (with --yes or --config)'),
    ],
    examples: [
      'separe init',
      'separe init --yes --admin-email you@example.com --project "My site"',
      'separe init --yes --server --public-url https://cms.example.com --with docker,caddy --dry-run',
    ],
    target: ['this machine: .env and the deployment files in --dir, the data directory, and with --admin-email the first admin and project.'],
  },

  serve: {
    title: 'Start the server',
    about: ['SQLite or Postgres, many projects and users.',
      'The Studio is at <address>/admin/, the API at /v1 and MCP at /mcp. Ctrl+C stops the server.',
      'First time: separe init sets the instance up, separe demo adds the Demo site, separe doctor checks the setup.',
    ],
    usage: [['separe serve', 'start the server in the foreground']],
    examples: ['separe serve', 'SEPARE_PORT=4500 separe serve'],
    target: ['this machine: settings from the environment and ./.env (separe init writes it). Reference: docs/reference/configuration.md'],
  },

  upgrade: {
    title: 'Upgrade this server',
    about: ['npm installs: the changelog span, a database backup, npm install, a check.', 'Docker images and git checkouts are not modified: the command prints the steps for them instead.'],
    usage: [
      ['separe upgrade [--to <version>]', 'upgrade to the latest version, or to --to'],
      ['separe upgrade --rollback', 'reinstall the version before the last upgrade and put its database backup back'],
    ],
    options: [
      ['--to <version>', 'the version to install (default: the latest from the update check)'],
      ['--rollback', 'destructive: every change since the upgrade is lost; stop the server first'],
      ['--restart <unit>', 'restart this systemd unit afterwards (systemctl restart <unit>); otherwise restart it yourself'],
      ['--yes', 'do it without asking (required when not on a terminal)'],
    ],
    examples: ['separe upgrade --dry-run', 'separe upgrade --yes --restart separe'],
    advanced: [
      ['--to <tgz>', 'a local tarball (a separe-<v>.tgz next to it is installed with it)'],
      ['--dir <path>', 'the install directory (default: where this @separecms/server is installed)'],
      ['--passphrase-file <file>', '--rollback of an encrypted pre-upgrade archive whose passphrase the server cannot read (or SEPARE_BACKUP_PASSPHRASE)'],
    ],
    target: ['this machine\'s npm install of @separecms/server and its database (backed up first).'],
  },

  updater: {
    title: 'The opt-in updater: Update in the Studio',
    about: [
      'A separate service of Docker installs, added with sudo separe-server upgrade --with updater: the only part with rights over Docker and the host. The server asks it over a Unix socket, with the shared secret SEPARE_UPDATER_SECRET, to update to a release of the official channel; it checks the release, backs up, runs the installer and doctor, and rolls back when the new version is not healthy.',
      'Guide: docs/self-hosting/updater.md',
    ],
    usage: [
      ['separe updater serve', 'run the updater (its Compose service does; as root, with the Docker socket)'],
      ['separe updater status [--json]', 'ask the updater on its socket: its version, the running or last update, the history'],
    ],
    options: [
      ['--socket <path>', 'the Unix socket (default SEPARE_UPDATER_SOCKET, /run/separe-updater/updater.sock)'],
      json('status: the updater\'s answer as JSON'),
    ],
    examples: ['sudo separe-server updater status', 'sudo docker compose logs -f updater'],
    advanced: [
      ['--state-dir <dir>', 'serve: where the running job and the history are kept (default /var/lib/separe-updater)'],
      ['--server-url <url>', 'serve: the server it checks after an update (default http://separe:4400, the Compose service)'],
      ['--runner <docker|local>', 'serve: docker (default) runs each step in a helper container on the host; local runs the host command itself (an updater on the host)'],
      ['--host-command <path>', 'serve: the host command that upgrades (default /usr/local/bin/separe-server)'],
      ['--socket-owner <uid:gid>', 'serve: the user that may use the socket, the server\'s (default 1000:1000)'],
    ],
    target: ['the updater\'s socket on this host (status), or the host\'s Docker and install folder (serve).'],
  },

  instance: {
    title: 'This server: address, modules, sign-in, access, storage',
    about: ['In the Studio: Server admin. Guides: docs/self-hosting/site-address.md, docs/self-hosting/modules.md, docs/guides/sign-in-methods.md, docs/self-hosting/security.md#allowed-addresses'],
    usage: [
      ['separe instance', 'the address, the project hosts, the modules, the sign-in methods and the allowed addresses'],
      ['separe instance on|off <name> [<name> …]', 'turn modules (%modules%), sign-in methods (password, magic_link) and the allowed addresses (allowed_addresses) on or off for the whole server. on password: the way back in when nobody can sign in; off allowed_addresses: the way back in when the allowed addresses locked everyone out; off firewall: the way out when a firewall rule locked everyone out of the Studio'],
      ['separe instance address check|set <address> [--grace-days 30]', 'check: DNS and a token round-trip through the address; set: checks, gets the certificate (Caddy, on demand), switches, and the old address redirects (301) for --grace-days'],
      ['separe instance base-domain <domain | off>', 'project hosts: https://<projectId>.<domain>/v1/… serves each project\'s API (needs a wildcard DNS record *.<domain>)'],
      ['separe instance move --to postgres://…|s3', 'copy the data into an empty Postgres database, or upload the stored files to the bucket of SEPARE_S3_*. Stop the server first.'],
    ],
    options: [
      ['--grace-days <n>', 'address set: how long the old address redirects (default 30)'],
      ['--to <where>', 'move: postgres://… or s3'],
      ['--dry-run', 'address set: what the change affects, and the checks; base-domain: the DNS record; move: what would be copied'],
    ],
    examples: ['separe instance', 'separe instance on password', 'separe instance address set cms.example.com --dry-run', 'separe instance off allowed_addresses', 'docker compose exec separe separe-server instance off firewall'],
    advanced: [
      ['--skip-checks', 'address set: store the address without the checks (the installer uses it before the first start)'],
      ['--skip-certificate', 'address set: store the address without getting a certificate'],
      ['--from <where>', 'move: sqlite:<file> or local:<folder> (default: the data directory\'s)'],
      ['--schema <name>', 'move: the Postgres schema to copy into'],
    ],
    target: [SERVER, pickup('a few seconds')],
  },

  project: {
    title: 'Projects: create and list them',
    about: ['A project\'s settings as code: separe deploy and separe pull settings.'],
    usage: [
      ['separe project create <name> [--dataset <name>] [--organization <id>]', 'a new, empty project with its first dataset (default production). It goes into your only organization; name one with --organization when the server has several. Prints the project id and the next steps.'],
      ['separe project list [--archived include|only]', 'the projects, with their organization and whether they are archived'],
      ['separe project list --deleted', 'the deleted projects an administrator can still restore in the Studio, and until when'],
    ],
    options: [
      ['--dataset <name>', 'create: the first dataset (default production)'],
      ['--organization <id>', 'create: the organization (separe project list shows each project\'s organization)'],
      ['--archived <which>', 'list: include or only the archived projects'],
      ['--deleted', 'list: the projects in the trash instead'],
    ],
    examples: ['separe project create "Marketing site"', 'separe project list --json'],
    target: ['this machine\'s data, as the instance admin; or --url <server> --token <an organization token or an organization admin\'s personal token>. Guide: docs/guides/projects.md#new-projects'],
  },

  users: {
    title: 'Users of this server',
    usage: [
      ['separe users create --email <address> --password <at least 10 characters> [--name <text>] [--admin]', 'a user in the database; --admin makes it an instance admin'],
      ['separe users reset-link <address>', 'print a one-time link (24 hours) that sets the account\'s password: the way back in for an account without a password, after separe instance on password'],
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

  organizations: {
    title: 'Single sign-on of the organizations',
    about: ['The way back in when single sign-on is required and nobody can sign in with the provider.'],
    usage: [
      ['separe organizations sso', 'the organizations with single sign-on: on or off, required, the provider and its domains'],
      ['separe organizations sso off <organization>', 'turn single sign-on of one organization off (its slug or id); the setup is kept, sessions made with it end, people sign in with their password or a link by email again'],
    ],
    options: [
      json('the same as data: { "connections": [ … ] }, or what off changed'),
    ],
    examples: ['separe organizations sso', 'separe organizations sso off acme', 'docker compose exec separe separe-server organizations sso off acme'],
    target: [SERVER],
  },

  tokens: {
    title: 'API tokens',
    about: ['For a project, for a person\'s agents, or for the whole server.', 'The secret is printed once, last, alone on its line. Descriptions, address ranges and rate limits of instance tokens: Studio › Server admin › Security › API.'],
    usage: [
      ['separe tokens create --project <id> [--label <text>] [--role <role> | --permissions <list>] [--datasets a,b] [--write-locales de,fr] [--write-fields <list>] [--write-filter <filter>]', 'an API token of the project; prints the secret once and the MCP connect command'],
      ['separe tokens create --personal --email <user> [--organizations o1,o2] [--projects p1,p2] [--datasets <projectId>=a,b] [--expires-days 90|never]', 'a personal agent token of a user (MCP only): every organization of the user, or the ones named; datasets per project'],
      ['separe tokens create --instance --scope read|ops [--expires-days 90] [--organizations o1,o2] [--read-types <types>]', 'an instance token (tsi_…): read = the content of every project in reach, ops = health, metrics, database, backups, updates (no content)'],
      ['separe tokens list --instance', 'the instance tokens with their status (never the secrets)'],
      ['separe tokens revoke --instance <id>', 'revoke an instance token at once'],
    ],
    options: [
      ['--label <text>', 'the token\'s name in the Studio'],
      ['--role <role>', 'viewer, contributor, editor, developer or admin'],
      ['--permissions <list>', 'permissions instead of a role, e.g. content:read,content:write'],
      ['--datasets <list>', 'the datasets it reaches (a,b; --personal: <projectId>=a,b per project)'],
      ['--expires-days <n>', 'instance tokens: required, 1 to 365 (default 90); personal tokens: a number or never'],
      ['--write-locales <list>', 'project and personal tokens: change content only in these languages, e.g. de,fr'],
      ['--write-fields <list>', 'change only these fields, e.g. title,body'],
      ['--write-filter <filter>', 'change only the documents that match, e.g. \'office._ref == "office-north"\''],
      ['--read-types <types>', 'instance read tokens: the types it reads (default *: every type without private content; name a private type such as lead to read it; all = private content too)'],
      json('create: { "token": { "id", "label", "secret", "permissions", "expiresAt", … }, "mcp": { "url", "claudeCode" } }; the secret is in it once, like on the terminal'),
    ],
    examples: ['separe tokens create --project <id> --role editor --label "Website"', 'separe tokens create --project <id> --role editor --label "German translator" --write-locales de', 'separe tokens create --instance --scope ops --expires-days 30', 'separe tokens list --instance'],
    target: [SERVER],
  },

  embeds: {
    title: 'Embeds: re-resolve stale embed previews (for cron)',
    usage: [['separe embeds refresh --project <id> [--older-than-days 30] [--limit 25]', 'fetch the previews older than --older-than-days again; prints a JSON report, exit 1 when one failed']],
    options: [
      ['--project <id>', 'the project (required)'],
      ['--older-than-days <n>', 'refresh previews older than this (default 30)'],
      ['--limit <n>', 'at most this many (default 25)'],
    ],
    examples: ['separe embeds refresh --project <id> --older-than-days 7'],
    target: [SERVER],
  },

  database: {
    title: 'The server\'s databases: status, maintenance, search',
    about: [
      'One action runs at a time per server: a running server\'s action (or another CLI\'s) makes this one wait for it (exit 1, maintenance_busy).',
      'Guide: docs/self-hosting/database.md#maintenance',
    ],
    usage: [
      ['separe database status', 'the schema migrations (applied, pending on the next start, unknown to this version: exit 1), each database\'s maintenance actions with an estimate and the last run, and the search index of every dataset. Read-only: it does not migrate.'],
      ['separe database optimize [--database main|analytics]', 'refresh the planner statistics where needed (SQLite: also fold the write-ahead log into the file)'],
      ['separe database check [--quick] [--database main|analytics]', 'the integrity check (SQLite: integrity_check and foreign keys; Postgres: amcheck, or a scan of every table)'],
      ['separe database vacuum [--incremental | --full] [--database main|analytics]', 'SQLite: rewrite the file without free pages (heavy: needs about twice the data free on disk). Postgres: VACUUM (ANALYZE), online'],
      ['separe database reindex [--database main|analytics]', 'rebuild every database index, one table at a time (heavy; Postgres 12+: CONCURRENTLY)'],
      ['separe database rebuild-search [--project <id> [--dataset <name>]]', 'rebuild the full-text search index (every project and dataset without flags)'],
      ['separe database unlock [--force]', 'clear a stuck maintenance lock and "saving paused" (a process that hangs, a host that is gone)'],
    ],
    options: [
      ['--database <which>', 'main (default): the content; analytics: the request log and its statistics'],
      ['--quick', 'check: SQLite\'s quick_check'],
      ['--incremental', 'vacuum, SQLite: return free pages only'],
      ['--full', 'vacuum, Postgres: VACUUM FULL (heavy: takes each table offline while it is rewritten)'],
      SERVER_PROJECT,
      ['--dry-run', 'the estimate and what stands in the way, without running anything'],
      ['--yes', 'run a heavy action without the question (scripts, cron)'],
    ],
    examples: ['separe database status', 'separe database vacuum --dry-run', 'separe database rebuild-search --project <id>'],
    advanced: [['--force', 'unlock: also while the holder still runs on this host or another host\'s lock has not expired']],
    target: [SERVER],
  },

  analytics: {
    title: 'Where the analytics are kept: SQLite or Postgres',
    about: [
      'The analytics are in the file analytics.db until this command puts them into a Postgres database. The content is not touched.',
      'Guide: docs/self-hosting/analytics.md#keep-the-analytics-in-postgres',
    ],
    usage: [
      ['separe analytics status', 'the database, whether it answers, its size and when the server last stored something'],
      ['separe analytics setup --to <sqlite|main|postgres|postgres://…>', 'check the target, make the database, the schema and the tables, copy the counters and statistics, and write the setting into .env. Restart the server afterwards. The same command goes back'],
    ],
    options: [
      ['--to <where>', 'sqlite: the file analytics.db; main: the Postgres of the content, in a schema of its own; postgres: another Postgres, its URL is asked for or read from SEPARE_ANALYTICS_DATABASE_URL; postgres://…: the same, with the URL on the command line (it stays in the shell history)'],
      ['--schema <name>', 'setup: the schema of the tables (default separe_analytics)'],
      ['--no-history', 'setup: start with empty analytics'],
      ['--dry-run', 'setup: check the target and show every step, without changing anything'],
      ['--yes', 'setup: replace the numbers in the target without the question'],
    ],
    examples: ['separe analytics setup --to main --dry-run', 'separe analytics setup --to postgres', 'separe analytics setup --to sqlite'],
    target: [SERVER],
  },

  firewall: {
    title: 'Firewall: bans, blocks and the curated lists',
    about: ['The website rule snapshot for withSepareFirewall: separe pull firewall.'],
    usage: [
      ['separe firewall', 'the curated user-agent lists in use (version, source, sizes), their public sources and every ban of every scope'],
      ['separe firewall block <address|range> [--duration 1h|24h|7d|permanent] [--scope instance|<project id>] [--reason <text>] [--mode enforce|monitor]', 'stop a client on this server: a ban (anonymous requests refused) or a permanent rule'],
      ['separe firewall unblock <address|range> [--scope …]', 'lift the ban and the permanent block'],
      ['separe firewall update-lists [--file lists.json | --reset | --sources <ids|none>]', 'update the curated lists (default: download SEPARE_FIREWALL_LISTS_URL and merge the chosen public sources); --sources chooses the sources (ai-robots-txt, crawler-user-agents), comma separated'],
    ],
    options: [
      ['--duration <d>', 'block: 1h, 24h (default), 7d, or permanent (adds it to the blocked-clients rule of the scope)'],
      ['--scope <scope>', 'block, unblock: instance (default: every project) or a project id'],
      ['--reason <text>', 'block: why'],
      ['--mode <mode>', 'block: enforce or monitor; turns the scope\'s firewall on when it is off'],
      ['--file <file>', 'update-lists: a lists document'],
      ['--reset', 'update-lists: back to the lists built into this release'],
      ['--sources <ids>', 'update-lists: the public sources to merge, or none'],
      ['--dry-run', 'show the change only'],
    ],
    examples: ['separe firewall', 'separe firewall block 203.0.113.7 --duration 7d --reason "scraper"', 'separe firewall update-lists --dry-run'],
    advanced: [['--force', 'update-lists: accept a version that is not newer']],
    target: [SERVER],
  },
}
