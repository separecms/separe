// TES-517 (B10): every environment variable the server reads, in one typed table. Nothing else in `src/` touches
// `process.env` for configuration: a reader calls `env.str('SEPARE_…')`, `env.num(…)`, `env.bool(…)` or `env.list(…)`,
// and a name that is not in the table does not compile. The doctor (unknown variables) and the docs coverage check
// (docs/reference/configuration.md documents exactly these names) read the same table.
//
// The rule for what belongs here: the environment is for what the server needs before its database is readable, for
// secrets and paths, and for limits that protect the process. A setting with a home in the Studio (AI, email, sessions,
// modules, plugins, caching, …) is stored there (`app.admin.settings`, organization and project settings) and has no
// variable. A tunable nobody sets is a constant next to the code that uses it.
import { resolve } from 'node:path'
import { SepareError } from './lib/errors.ts'
import { parseS3Url, type S3BlobConfig } from './store/backend-config.ts' // P (TES-013)

export type EnvType = 'string' | 'number' | 'boolean' | 'list' | 'secret'
export type EnvGroup = 'Server' | 'Storage' | 'Secrets and bootstrap' | 'Network and security' | 'Limits' | 'Backups' | 'Internal'
export interface EnvVar {
  type: EnvType
  /** The value when the variable is unset or empty (`undefined` = no default). */
  default?: string | number | boolean
  /** The section of the reference page. */
  group: EnvGroup
  description: string
  /** Not a `SEPARE_*` name: a variable of the platform or of another tool that the server also reads. */
  external?: true
  /** Test and benchmark hooks: not for operators, not in the public reference. */
  internal?: true
}

const v = (type: EnvType, group: EnvGroup, description: string, def?: string | number | boolean, extra: Pick<EnvVar, 'external' | 'internal'> = {}): EnvVar =>
  ({ type, group, description, ...(def !== undefined ? { default: def } : {}), ...extra })

export const ENV = {
  // ------------------------------------------------------------------------------------------------ Server
  SEPARE_PORT: v('number', 'Server', 'The port the server listens on.', 4400),
  PORT: v('number', 'Server', 'The port, as platforms such as Railway, Render or Heroku set it. SEPARE_PORT wins. The Docker image sets neither, so a platform\'s PORT works.', undefined, { external: true }),
  SEPARE_HOST: v('string', 'Server', 'The interface to listen on.', '0.0.0.0'),
  SEPARE_PUBLIC_URL: v('string', 'Server', 'The address people and websites reach the server at, without a trailing slash. Set, it wins over the site address setting and locks it in the Studio (409 site_address_locked); the first start with a public value also stores it as the setting. Unset or empty: the site address saved in Server admin › Site address, else localhost on the port.'),
  SEPARE_DATA_DIR: v('string', 'Server', 'Where the databases, media, caches and the secret key file live, relative to the working directory.', 'data'),
  SEPARE_CONFIG: v('string', 'Server', 'Path of the plugin config file. Unset: separe.config.{ts,mts,mjs,js,json} in the working directory.'),
  SEPARE_RUN_AS: v('string', 'Server', 'The user (uid:gid, or uid for the same group) a server started as root switches to, before any other server code runs. When the data directory belongs to another user (a volume a platform mounts as root), the server first gives it and everything in it to this user and sets its mode to 0700, without following symbolic links. A server that cannot switch (no SETUID and SETGID capabilities) stops with the fix: it never runs on as root. The Docker image sets 1000:1000 (node). Unset, or a server not started as root: nothing changes.'),
  SEPARE_SUPERVISED: v('string', 'Server', 'Whether a supervisor starts the server again when it exits, so a restore from the Studio can restart it. docker-compose.yml sets docker and the systemd unit of separe init sets systemd; any value but 0 means yes. 0: the Studio restores on the next start. Unset: a systemd service is asked for its Restart= setting (on-failure and always count); a container or a terminal counts as none.'),
  SEPARE_INSTALLER: v('string', 'Server', 'How the install script installed this server. The script writes local for an install on a computer; Server admin › Updates and separe-server doctor then show the upgrade command of that install.'),
  SEPARE_INSTALL_DIR: v('string', 'Server', 'The folder on the host that the install script installed this server in. The script writes it into .env, because a container does not see the host\'s folders; Server admin › Updates, GET /v1/instance/updates and separe-server doctor then show the upgrade command with the real folder. Unset: they show a placeholder instead. Read only in a container that the script installed.'),
  SEPARE_HOST_COMMAND: v('string', 'Server', 'The command the install script installed on the host for this server (separe-server in /usr/local/bin): sudo separe-server upgrade upgrades the install, and every other command runs in the container. The script writes it into .env on a server install and removes it when it cannot install the command; Server admin › Updates, GET /v1/instance/updates and separe-server doctor then show sudo separe-server upgrade --version vX.Y.Z instead of the curl command. Read only in a container that the script installed.'),
  SEPARE_UPDATER_SOCKET: v('string', 'Server', 'The Unix socket of the opt-in updater (TES-775). docker-compose.updater.yml mounts its folder into the server\'s container read-only; change it only for an updater outside Docker. Used only with SEPARE_UPDATER_SECRET.', '/run/separe-updater/updater.sock'),
  INVOCATION_ID: v('string', 'Server', 'Set by systemd for a service; used to detect that systemd restarts the server.', undefined, { external: true }),
  SEPARE_UPDATE_CHECK: v('boolean', 'Server', 'The daily check for a new Separe version: at most one anonymous request a day to the npm registry, with no instance id and no telemetry. 0 turns it off (no request leaves the server), and Server admin › Updates, get_instance_status (part updates) and separe doctor say so.', true),
  SEPARE_UPDATE_URL: v('string', 'Server', 'Where the update check reads releases from: a document in the npm registry\'s shape (dist-tags, versions, deprecated), such as a mirror or a test server. Default: https://registry.npmjs.org/@separecms%2fserver. Such a source may add releases with tag_name and body (the GitHub releases shape) for the notes; GitHub is asked only for the default source.'),

  // ------------------------------------------------------------------------------------------------ Storage
  SEPARE_DATABASE_URL: v('secret', 'Storage', 'A postgres:// URL: run on Postgres. It needs the pg driver (npm i pg; the Docker image has it). Connection options, the Postgres timeouts (statement_timeout, lock_timeout, idle_in_transaction_session_timeout) and pipeline=0 are parameters of the URL. Unset: SQLite in the data directory.'),
  SEPARE_DATABASE_CA: v('string', 'Storage', 'The PEM text of the CA certificate that signed the Postgres server certificate (for platforms without a disk to keep it on), for the content and the analytics. It turns on verified TLS and replaces sslrootcert in the URL. Several certificates in a row, or one line with a backslash-n for each line break, work too. A value without a certificate stops the server with database_ca_invalid.'),
  SQLITE_TMPDIR: v('string', 'Storage', 'Where SQLite writes its temporary files, such as the copy a full VACUUM makes. Unset: TMPDIR, then /var/tmp, /usr/tmp, /tmp. Database maintenance checks the free space there.', undefined, { external: true }),
  TMPDIR: v('string', 'Storage', 'The temporary folder of the system. SQLite uses it when SQLITE_TMPDIR is unset.', undefined, { external: true }),
  SEPARE_DATABASE_SCHEMA: v('string', 'Storage', 'The Postgres schema of the tables (default public), created if missing. The connection\'s search_path is always pinned to it. A * becomes a random suffix (test isolation).'),
  SEPARE_ANALYTICS_DATABASE_URL: v('secret', 'Storage', 'Where the analytics are kept. Unset: SQLite (analytics.db in the data directory), also when the content is on Postgres. main: the Postgres of the content, in a schema of its own. A postgres:// URL: another Postgres database, with the same URL parameters as SEPARE_DATABASE_URL. Any other value stops the server with analytics_database_url_invalid. separe-server analytics setup sets it and copies the numbers.'),
  SEPARE_ANALYTICS_DATABASE_SCHEMA: v('string', 'Storage', 'The Postgres schema of the analytics tables, created if missing. Nothing else may be in it, and each instance needs its own. A * becomes a random suffix (test isolation).', 'separe_analytics'),
  SEPARE_S3_URL: v('secret', 'Storage', 'Media in S3-compatible storage: s3://KEY:SECRET@host/bucket?region=…. Unset: files in the data directory.'),
  AWS_ACCESS_KEY_ID: v('string', 'Storage', 'The S3 access key when SEPARE_S3_URL carries no credentials.', undefined, { external: true }),
  AWS_SECRET_ACCESS_KEY: v('secret', 'Storage', 'The S3 secret when SEPARE_S3_URL carries no credentials.', undefined, { external: true }),
  SEPARE_MEDIA_URL: v('string', 'Storage', 'The origin of a media host or CDN (https://cdn.example.com), scheme and host only: a path stops the server with media_url_invalid. Asset URLs, preview images and llms.txt are built on it. Its host answers only image, file and thumbnail URLs: no Studio, API, MCP, credentials or cookies.'),
  SEPARE_MEDIA_HOSTS: v('list', 'Storage', 'Further host names that serve only media, such as the origin name a CDN pulls from when it sends its origin\'s host name. They pass the SEPARE_ALLOWED_HOSTS check.'),
  SEPARE_IMAGE_CACHE_MB: v('number', 'Storage', 'Disk space for transformed images, in megabytes. Beyond it, the least recently used transforms are deleted down to 90% of the cap, and regenerated on the next request.', 2048),
  SEPARE_GEOIP_DB: v('string', 'Storage', 'Path of a country database in MaxMind format (.mmdb: DB-IP Lite Country, GeoLite2 Country), read into memory on first use. Firewall country rules on the CMS layer need it (firewall_geoip_unavailable without it). Client details and the location in the details of account emails use it when no trusted proxy sent a geo header. Unset: countries come only from that header.'),

  // ------------------------------------------------------------------------------------------------ Secrets and bootstrap
  SEPARE_SECRET_KEY: v('secret', 'Secrets and bootstrap', 'The key that seals stored secrets (two-factor secrets, webhook signing secrets, backup-target, email, AI, automation and plugin credentials) and signs form tokens and private media URLs. Set it in production and never change it: data sealed with another key cannot be read. Unset: generated once into secret.key in the data directory (32 random bytes, mode 0600).'),
  SEPARE_SETUP_TOKEN: v('secret', 'Secrets and bootstrap', 'The token the first-run setup page asks for, for scripted installs. Used only while the instance has no users, and never printed. A weak value stops the server with setup_token_weak on a public address, and is a warning on localhost. Unset: generated and printed once in the server log.'),
  SEPARE_UPDATER_SECRET: v('secret', 'Secrets and bootstrap', 'The shared secret of the server and the opt-in updater (TES-775): the server sends it with every request on the updater socket, and the updater refuses any request without it. install.sh --with updater writes 64 random hex characters into .env (Docker installs); at least 32 characters. Set: Server admin › Updates offers Update to x.y.z, and doctor checks that the updater answers. Unset: no updater; Updates shows the upgrade command (docs/self-hosting/updater.md).'),
  SEPARE_METRICS_TOKEN: v('secret', 'Secrets and bootstrap', 'The bearer token of GET /v1/instance/metrics, for Prometheus scrapers. Unset: only instance admins read metrics.'),

  // ------------------------------------------------------------------------------------------------ Network and security
  SEPARE_TRUSTED_PROXIES: v('list', 'Network and security', 'The reverse proxies whose X-Forwarded-* headers are trusted: IP addresses, CIDR ranges, loopback, private, or a platform (fly, digitalocean) whose client address header is read too. Unset: no forwarded header counts. Set: they count only from a listed peer, and the client is the right-most hop that is not a listed proxy.'),
  SEPARE_ALLOWED_HOSTS: v('list', 'Network and security', 'Further host names the server answers on, next to loopback names, the site address, the media hosts and the project hosts. Setting it turns on the Host check (403 host_not_allowed).'),
  SEPARE_SERVER_IPS: v('list', 'Network and security', 'The public IP addresses of this server (the installer sets them). Server admin › Site address checks DNS records against them.'),
  SEPARE_IP_CERTIFICATE: v('list', 'Network and security', 'The IP addresses the bundled Caddy holds a certificate for (the installer sets them).'),
  SEPARE_ACME_CA: v('string', 'Network and security', 'The ACME directory of the bundled Caddy. With a staging directory, Server admin › Site address says the certificates are for testing.'),
  COMPOSE_PROFILES: v('list', 'Network and security', 'The Docker Compose profiles in use; tls tells Server admin › Site address that the bundled Caddy serves HTTPS.', undefined, { external: true }),
  SEPARE_ALLOW_PRIVATE_NETWORK: v('boolean', 'Network and security', '1 lets outbound requests reach private, loopback and link-local addresses: webhooks, CDN purges and preview checks, backup targets, automation requests, SMTP relays (never link-local ones), firewall list mirrors and URL imports. It turns off the SSRF guard for them, so use it only for addresses you control. 0 forbids them on a loopback site address too. Unset: allowed only on a loopback site address, except URL imports.'),
  SEPARE_STUDIO_CSP: v('string', 'Network and security', 'Replaces the Content-Security-Policy of the Studio, for example when a Studio plugin calls an external API from the browser. off sends none.'),
  SEPARE_OAUTH_DCR: v('boolean', 'Network and security', 'Dynamic client registration for MCP clients and separe login that sign in with OAuth. 0 turns it off; separe login then needs a token.', true),
  SEPARE_FIREWALL_SHARED: v('string', 'Network and security', 'sqlite shares firewall counters and bans between several server processes on one data directory.', 'memory'),
  SEPARE_FIREWALL_LISTS_URL: v('string', 'Network and security', 'Where the firewall downloads its bot, crawler and network lists from (a mirror for servers without access to GitHub).'),

  // ------------------------------------------------------------------------------------------------ Limits
  SEPARE_MAX_BODY_MB: v('number', 'Limits', 'The largest request body other than uploads and archive imports (JSON, CSV), in megabytes. Larger bodies get 413 payload_too_large, also without a Content-Length.', 32),
  SEPARE_MAX_IMAGE_MB: v('number', 'Limits', 'The largest image upload, in megabytes. Larger uploads get 413 too_large.', 25),
  SEPARE_MAX_FILE_MB: v('number', 'Limits', 'The largest file upload and URL import, in megabytes. Larger ones get 413 too_large.', 200),
  SEPARE_MAX_IMPORT_MB: v('number', 'Limits', 'The largest import archive, in megabytes. Larger ones get 413 too_large.', 2048),
  SEPARE_MAX_EXPANDED_MB: v('number', 'Limits', 'The most an archive or a snapshot object may expand to while it is read, in megabytes. It protects against gzip bombs.', 16384),
  SEPARE_QUERY_BUDGET: v('number', 'Limits', 'The work one GROQ query may do (expressions evaluated plus documents scanned or produced) before it fails with 422 query_too_expensive. 0 is unlimited.', 20_000_000),
  SEPARE_QUERY_MAX_RESULT_MB: v('number', 'Limits', 'The largest query result (its estimated JSON size), in megabytes.', 256),
  SEPARE_QUERY_CACHE_MAX_MB: v('number', 'Limits', 'Memory for cached query results, in megabytes, counted as twice the serialized size of each result. 0 turns the query cache off for every project; a project turns its own off in settings.cache.', 64),
  SEPARE_LIVE_MAX_CONNECTIONS: v('number', 'Limits', 'The most open live connections (listen, live events) at once. Anonymous readers share at most 90% of them.', 2000),
  SEPARE_LIVE_MAX_PER_CLIENT: v('number', 'Limits', 'The most open live connections of one client: a token, a user, or an anonymous address (IPv6 by /64). Waiting MCP wait_for_changes calls and open MCP subscriptions count too. Beyond it, 429 too_many_connections.', 20),

  // ------------------------------------------------------------------------------------------------ Backups
  SEPARE_BACKUP_DIR: v('string', 'Backups', 'Where server backups are written (archives go to its server folder). Unset: backups in the data directory. It is on the server\'s disk, so add an off-server target too.'),
  SEPARE_BACKUP_ROOTS: v('list', 'Backups', 'Absolute directories a local backup target may write to (separated by commas or colons). Project admins may use the folder of their project below a root; instance admins any folder below a root. Unset: only instance admins add local targets. The data directory is never allowed.'),
  SEPARE_BACKUP_PASSPHRASE: v('secret', 'Backups', 'The passphrase that encrypts server backups, and decrypts them in separe-server backup server verify and restore. It overrides the one saved in Server admin › Backups. Keep a copy apart from the server: a restore needs it.'),
  SEPARE_TARGET_ENV_ALLOW: v('list', 'Backups', 'The variables a backup target may read with env:NAME (a trailing * matches a prefix, such as AWS_*). Unset: every variable but Separe\'s own keys, secrets, tokens and passwords, which are never readable.'),

  // ------------------------------------------------------------------------------------------------ Internal
  SEPARE_EXEC_LOG: v('boolean', 'Internal', 'Tests: record the commands of backup targets.', false, { internal: true }),
  SEPARE_TEST_EMAIL_API_URL: v('string', 'Internal', 'Tests: send every email API call to this URL.', undefined, { internal: true }),
  SEPARE_BENCH_DB_LATENCY_MS: v('number', 'Internal', 'Benchmarks: add latency to every Postgres statement.', 0, { internal: true }),
} as const satisfies Record<string, EnvVar>

export type EnvName = keyof typeof ENV
export type Environment = Record<string, string | undefined>

const FALSE = /^(0|false|off|no)$/i
const TRUE = /^(1|true|on|yes)$/i
const text = (name: EnvName, e: Environment) => { const s = e[name]?.trim(); return s ? s : undefined }
const def = (name: EnvName) => (ENV[name] as EnvVar).default

/**
 * Typed reads of the table. `e` is the environment to read (default `process.env`; the doctor and tests pass another).
 * Reads are live: nothing is cached, so the value can change between calls (tests, the secret key read from its file).
 */
export const env = {
  /** The trimmed value, or undefined when unset or empty. No default is applied. */
  raw: (name: EnvName, e: Environment = process.env): string | undefined => text(name, e),
  isSet: (name: EnvName, e: Environment = process.env): boolean => text(name, e) !== undefined,
  /** The value, else the table's default as a string, else undefined. */
  str: (name: EnvName, e: Environment = process.env): string | undefined => {
    const d = def(name)
    return text(name, e) ?? (d === undefined ? undefined : String(d))
  },
  /** A finite number, else the table's default (0 when it has none). */
  num: (name: EnvName, e: Environment = process.env): number => {
    const s = text(name, e)
    const n = s === undefined ? NaN : Number(s)
    const d = def(name)
    return Number.isFinite(n) ? n : typeof d === 'number' ? d : 0
  },
  /** A number above zero, else the table's default: for sizes and budgets where 0 or a typo must not remove the limit. */
  positive: (name: EnvName, e: Environment = process.env): number => {
    const n = Number(text(name, e))
    return Number.isFinite(n) && n > 0 ? n : (def(name) as number)
  },
  /** `1/true/on/yes` and `0/false/off/no`; anything else is the table's default (undefined when it has none). */
  flag: (name: EnvName, e: Environment = process.env): boolean | undefined => {
    const s = text(name, e)
    if (s !== undefined && TRUE.test(s)) return true
    if (s !== undefined && FALSE.test(s)) return false
    const d = def(name)
    return typeof d === 'boolean' ? d : undefined
  },
  bool: (name: EnvName, e: Environment = process.env): boolean => env.flag(name, e) === true,
  /** Comma or whitespace separated values. */
  list: (name: EnvName, e: Environment = process.env): string[] => (text(name, e) ?? '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
  /** A secret exactly as written (not trimmed), or undefined when unset or empty. */
  secret: (name: EnvName, e: Environment = process.env): string | undefined => e[name] || undefined,
  /** Set a value for this process (the secret key read from its file, `separe init` starting the server). */
  set: (name: EnvName, value: string, e: Environment = process.env) => { e[name] = value },
  unset: (name: EnvName, e: Environment = process.env) => { delete e[name] },
}

/**
 * Names that may sit in the server's `.env` although the server does not read them: Docker Compose and the bundled
 * Caddy take them from the same file (src/setup/deploy-files.ts), and so do the client CLI (`sdk/cli`) and a website
 * that lives next to the server; first-party plugins read their own demo switches. The doctor does not report them as
 * unknown.
 */
export const OTHER_ENV: Record<string, string> = {
  SEPARE_IMAGE: 'Docker Compose: the image to run',
  SEPARE_HOST_PORT: 'Docker Compose: the host port the server is published on',
  SEPARE_POSTGRES_PASSWORD: 'Docker Compose: the password of the bundled Postgres',
  SEPARE_S3_ROOT_PASSWORD: 'Docker Compose: the root password of the bundled object storage',
  SEPARE_ACME_EMAIL: 'Caddy: the contact address of the certificate account',
  SEPARE_ENV_FILE: 'CLI: the .env file to load (none = do not load one)',
  SEPARE_URL: 'Client CLI and websites: the address of the server',
  SEPARE_READ_TOKEN: 'Client CLI and websites: a token with content:read',
  SEPARE_MCP_URL: 'The Separe agent plugin: the MCP endpoint',
  SEPARE_PREVIEW_SECRET: 'Websites: the preview secret of draft mode',
  SEPARE_WEBHOOK_SECRET: 'Websites: the signing secret of the revalidation webhook',
  SEPARE_FORMS_TOKEN: 'Websites: the token that submits forms',
  SEPARE_BROWSER_TOKEN: 'Websites: a token for live content in the browser',
  SEPARE_LIVE_SECRET: 'Websites: the secret of the live content route',
  SEPARE_LIVE_TAG_PREFIX: 'Websites: a prefix for live cache tags',
  SEPARE_DICTIONARY_TOKEN: 'Websites: the token that registers UI dictionary keys in development',
  SEPARE_AI_ASSETS_MOCK: 'The AI Assets plugin: the mock provider (demos and tests)',
  SEPARE_SEO_INSIGHTS_MOCK: 'The SEO insights plugin: made-up search data (demos and tests)',
  SEPARE_PROJECT_ID: 'Client CLI and websites: the project',
  SEPARE_DATASET: 'Client CLI and websites: the dataset',
  SEPARE_CONFIG_DIR: 'Client CLI: where its credentials are kept',
  SEPARE_CLIENT_ONLY: 'Client CLI: do not look for the server package',
}

/** The names an operator may set (the doctor's unknown-variable check, the reference page). */
export const publicEnvNames = (): EnvName[] => (Object.keys(ENV) as EnvName[]).filter((k) => !(ENV[k] as EnvVar).internal)

/**
 * The whole process environment, for the places that need more than the table: a child process that inherits it, a
 * stored `env:NAME` reference the operator allowed (SEPARE_TARGET_ENV_ALLOW) and the doctor listing unknown names.
 */
export const processEnvironment = (): NodeJS.ProcessEnv => process.env

export interface Config {
  port: number
  host: string
  dataDir: string
  publicUrl: string
  /**
   * H (0.15): base URL of the media host (SEPARE_MEDIA_URL, e.g. https://cdn.example.com), like Sanity's cdn.sanity.io.
   * Asset `url`s are built on it and requests on its host get only media. Undefined = assets on publicUrl.
   */
  mediaUrl?: string
  /** H: further host names that serve only media (SEPARE_MEDIA_HOSTS), e.g. the origin name a CDN pulls from. */
  mediaHosts?: string[]
  /**
   * TES-417 (0.44): the base domain of project hosts (Server admin › Site address), e.g. `api.example.com`:
   * `https://<projectId>.api.example.com/v1/…` is the project API (src/setup/project-hosts.ts). Not from the environment.
   */
  baseDomain?: string
  maxImageBytes: number
  maxFileBytes: number
  imageCacheMb: number
  /** P (TES-013): Postgres (SEPARE_DATABASE_URL). Undefined = SQLite in dataDir. */
  databaseUrl?: string
  /** P: Postgres schema (SEPARE_DATABASE_SCHEMA); a `*` becomes a random suffix (test isolation). */
  databaseSchema?: string
  /** TES-995: `main` or a Postgres URL (SEPARE_ANALYTICS_DATABASE_URL). Undefined = SQLite in dataDir. Read it with analyticsPlace (src/analytics/target.ts). */
  analyticsDatabaseUrl?: string
  /** TES-995: the Postgres schema of the analytics (SEPARE_ANALYTICS_DATABASE_SCHEMA). */
  analyticsDatabaseSchema?: string
  /** P: media in S3-compatible storage (SEPARE_S3_URL). Undefined = local blobs in dataDir. */
  s3?: S3BlobConfig
}

/** Media storage from SEPARE_S3_URL (undefined when it is not set). Throws `s3_url_invalid` for a bad URL. */
export function s3ConfigFromEnv(e: Environment = process.env): S3BlobConfig | undefined {
  const url = env.raw('SEPARE_S3_URL', e)
  return url ? parseS3Url(url, { AWS_ACCESS_KEY_ID: env.raw('AWS_ACCESS_KEY_ID', e), AWS_SECRET_ACCESS_KEY: env.raw('AWS_SECRET_ACCESS_KEY', e) }) : undefined
}

/** SEPARE_DATABASE_URL when it names Postgres; a different scheme is an error (SQLite needs no URL). */
export function databaseUrlFromEnv(e: Environment = process.env): string | undefined {
  const url = env.raw('SEPARE_DATABASE_URL', e)
  if (!url) return undefined
  if (/^postgres(ql)?:\/\//i.test(url)) return url
  if (/^sqlite:/i.test(url)) return undefined // explicit SQLite: the default database in SEPARE_DATA_DIR
  throw new SepareError(500, 'database_url_invalid', 'SEPARE_DATABASE_URL must start with postgres:// or postgresql://', { hint: 'Leave it unset for SQLite (SEPARE_DATA_DIR/separe.db)' })
}

/** `e` is the environment to read (default process.env; WS-O: `separe doctor` checks another one). */
export function loadConfig(overrides: Partial<Config> = {}, e: Environment = process.env): Config {
  const port = env.isSet('SEPARE_PORT', e) ? Number(env.raw('SEPARE_PORT', e)) : env.isSet('PORT', e) ? Number(env.raw('PORT', e)) : env.num('SEPARE_PORT', {})
  const host = env.raw('SEPARE_HOST', e) ?? env.str('SEPARE_HOST', {})!
  return {
    port,
    host,
    dataDir: resolve(env.str('SEPARE_DATA_DIR', e)!),
    publicUrl: (env.raw('SEPARE_PUBLIC_URL', e) || `http://localhost:${port}`).replace(/\/$/, ''), // TES-396: empty = unset (the stored site address applies)
    mediaUrl: env.raw('SEPARE_MEDIA_URL', e)?.replace(/\/+$/, '') || undefined,
    mediaHosts: env.list('SEPARE_MEDIA_HOSTS', e).map((h) => h.toLowerCase()),
    maxImageBytes: env.num('SEPARE_MAX_IMAGE_MB', e) * 1024 * 1024,
    maxFileBytes: env.num('SEPARE_MAX_FILE_MB', e) * 1024 * 1024,
    imageCacheMb: env.num('SEPARE_IMAGE_CACHE_MB', e),
    databaseUrl: databaseUrlFromEnv(e),
    databaseSchema: env.raw('SEPARE_DATABASE_SCHEMA', e),
    analyticsDatabaseUrl: env.raw('SEPARE_ANALYTICS_DATABASE_URL', e),
    analyticsDatabaseSchema: env.raw('SEPARE_ANALYTICS_DATABASE_SCHEMA', e),
    s3: s3ConfigFromEnv(e),
    ...overrides,
  }
}

/**
 * H (0.15): SEPARE_MEDIA_URL must be an http(s) origin without a path, query or credentials (the server builds
 * `<mediaUrl>/images/<projectId>/<dataset>/<file>` and the CDN pulls the same path from the origin). Returns a problem
 * description, or null when the value is fine or unset.
 */
export function mediaUrlProblem(config: Pick<Config, 'mediaUrl'>): string | null {
  if (!config.mediaUrl) return null
  let u: URL
  try { u = new URL(config.mediaUrl) } catch { return `SEPARE_MEDIA_URL "${config.mediaUrl}" is not a URL` }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return `SEPARE_MEDIA_URL "${config.mediaUrl}" is not an http(s) URL`
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return `SEPARE_MEDIA_URL "${config.mediaUrl}" must be an origin only (scheme and host, no path or query)`
  return null
}

/** H: the host names (lower case, no port) that serve only media: SEPARE_MEDIA_URL's host and SEPARE_MEDIA_HOSTS, minus the public host. */
export function mediaOnlyHosts(config: Pick<Config, 'mediaUrl' | 'mediaHosts' | 'publicUrl'>): string[] {
  const out = new Set(config.mediaHosts ?? [])
  if (config.mediaUrl && !mediaUrlProblem(config)) out.add(new URL(config.mediaUrl).hostname.toLowerCase())
  try { out.delete(new URL(config.publicUrl).hostname.toLowerCase()) } catch { /* invalid public URL: doctor reports it */ }
  return [...out]
}

/**
 * TES-417: a base domain as written ("api.example.com", "https://api.example.com/", "*.api.example.com", "API.example.com.")
 * reduced to the host name. Undefined when empty. Validity is baseDomainProblem()'s job.
 */
export function cleanBaseDomain(v: string | undefined | null): string | undefined {
  const s = (v ?? '').trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/\/+$/, '').replace(/^\*\./, '').replace(/\.$/, '')
  return s || undefined
}

/** TES-417: why a (cleaned) base domain cannot be used, or null. A host name with at least two labels, or `localhost` (development). */
export function baseDomainProblem(domain: string | undefined): string | null {
  if (!domain) return null
  if (/[/:?#@\s[\]]/.test(domain)) return `"${domain}" must be a host name only (no port, path or query)`
  if (/^\d+(\.\d+){3}$/.test(domain)) return `"${domain}" is an IP address; project hosts need a domain with a wildcard DNS record`
  if (domain.length > 200 || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(domain)) return `"${domain}" is not a valid host name`
  if (!domain.includes('.') && domain !== 'localhost') return `"${domain}" needs at least two labels, such as api.example.com`
  return null
}
