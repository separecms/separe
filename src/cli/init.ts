// `separe init`: set up an instance in four questions (local or server, the public URL, the admin email or
// "later", the first project). It writes .env with defaults and generated secrets (0600, never overwritten without --force, backed up
// first) and the .gitignore entries, and can create the first admin and an empty first project.
// Postgres, S3 and deployment files are options: `--with postgres,s3,docker,caddy,nginx,systemd` asks for their
// settings and tests them live; the value flags (--database-url, --s3-url) imply them. Email and the AI provider are
// set up in the Studio afterwards (Server admin › Email, Server admin › AI): they have no environment variables (TES-517). `--yes` with flags, or `--config setup.json`, runs without questions (agents and CI);
// `--dry-run` shows the plan, `--json` prints a machine-readable result.
// TES-360: like `sanity init`, a starter schema: `--template clean` (default: a siteSettings singleton with SEO defaults)
// or `--template blog` (post, page, author, category) goes into separe.config.ts and is deployed to the first project
// init creates; existing schema code is never replaced.
// Guide: docs/self-hosting/install-and-configure.md. Reference: docs/reference/cli/server.md#init.
import { parseArgs } from '../../sdk/cli/args.ts'
import { env as vars, processEnvironment } from '../config.ts'
import { parseS3Url as parseServerS3Url, type S3BlobConfig } from '../store/backend-config.ts'
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, copyFileSync } from 'node:fs'
import { resolve, join, relative, isAbsolute, sep } from 'node:path'
import { createServer } from 'node:net'
import { SepareError } from '../lib/errors.ts'
import { generateSecretKey, generateSetupToken, generatePassword, isLocalUrl, passwordScore } from '../setup/secrets.ts'
import { renderEnv, readEnvFile, writeSecretFile, ensureGitignore, modeOf, type EnvGroup } from '../setup/env-file.ts'
import { deployFiles, domainOf, DEPLOY_KINDS, type DeployKind } from '../setup/deploy-files.ts'
import { postgresBasics, looksLikePooler, s3Target, PG_MIN_VERSION_NUM } from '../setup/doctor.ts'
import { isEmail } from '../email/mailer.ts'
import { redactUrl } from '../store/postgres/db.ts'
import { analyticsPlace, DEFAULT_SCHEMA, isPostgresUrl } from '../analytics/target.ts'
import { VERSION } from '../version.ts'
import { isCommandLine } from '../../sdk/cli/layout.ts'
import { c, sym, out as ttyOut, step, setColor, Prompter, Cancelled, withSpinner, withProgress, pad, width, banner, reflow, outWidth, tint, plural, labelRows } from '../../sdk/cli/tty.ts'
import { isObj } from '../lib/json.ts'
import { createRequire } from 'node:module'
import { CONFIG_FILES, configFileName } from '../../sdk/cli/config.ts'
import { invokedName } from './invoked.ts' // TES-747: the files it writes name the command that was run
import { SCHEMA_TEMPLATES, TEMPLATE_INFO, isSchemaTemplate, templateConfig, templateSchema, type SchemaTemplate } from '../setup/templates.ts'
import { helpText } from './help.ts'

/** TES-811: every line of init wrapped to the terminal with a hanging indent, URLs in the brand colour. */
const out = (line = '') => ttyOut(tint(reflow(line, outWidth())))

const ROOT = resolve(import.meta.dirname, '../..')
/** AA (0.21): the server CLI: src/cli.ts in a checkout, src/cli.js in the @separecms/server package (compiled). */
const CLI = join(ROOT, 'src', import.meta.filename.endsWith('.ts') ? 'cli.ts' : 'cli.js')
/** AA (0.21): installed from npm (node_modules/@separecms/server) rather than run from a checkout. */
const INSTALLED = ROOT.split(sep).includes('node_modules')

// ------------------------------------------------------------------------------------------------ the plan

export type InitWhere = 'local' | 'server'
/** The options of `--with`: storage and services (asked and tested live), then deployment files. */
export const WITH_OPTIONS = ['postgres', 's3', ...DEPLOY_KINDS] as const
export type WithOption = (typeof WITH_OPTIONS)[number]

/** The setup a run describes. The JSON accepted by --config has this shape (docs/self-hosting/install-and-configure.md#config-file). */
export interface InitConfig {
  /** Local development on this computer, or a server other people and websites reach. */
  where: InitWhere
  /** Where .env (and deployment files) go. Default: the current directory. */
  dir: string
  /** The data directory (SQLite, uploads, keys). Default ./data. */
  dataDir: string
  publicUrl: string
  port: number
  /** Create the first admin now; null leaves it to the Studio with the setup token. */
  admin: { email: string; name?: string; password?: string } | null
  /** The name of an empty first project (created with the admin). */
  project: string | null
  /** TES-360: the starter schema written to separe.config.ts (and deployed to the first project). */
  template: SchemaTemplate
  with: WithOption[]
  databaseUrl?: string
  databaseSchema?: string
  /** TES-995: where the analytics are: sqlite (the default), main (the Postgres of the content, a schema of its own) or postgres://… */
  analytics?: string
  /** s3://KEY:SECRET@host/bucket?region=…&prefix=…&pathStyle=1 */
  s3Url?: string
  /** smtp://user:pass@host:587, smtps://…:465, log: or capture: */
  /** Host name for TLS in the Caddyfile or nginx.conf when the public URL is not https. */
  domain?: string
}

interface ConfigIssue { path: string; message: string }

const DEFAULTS = (cwd: string): InitConfig => ({
  where: 'local', dir: cwd, dataDir: './data', publicUrl: '', port: 4400, admin: null, project: null, template: 'clean', with: [],
})

const has = (cfg: InitConfig, w: WithOption) => cfg.with.includes(w)
const deployOf = (cfg: InitConfig) => cfg.with.filter((w): w is DeployKind => (DEPLOY_KINDS as string[]).includes(w))
const LOOPBACK_DB = /@(localhost|127\.0\.0\.1)[:/]/
/** Postgres runs as a Docker Compose service: postgres and docker without a URL. */
const composePostgres = (cfg: InitConfig) => has(cfg, 'postgres') && has(cfg, 'docker') && !cfg.databaseUrl
const storageOf = (cfg: InitConfig) => (has(cfg, 'postgres') ? 'postgres' : 'sqlite')

/** The value options imply their `--with` entry. */
function implied(cfg: InitConfig) {
  const add = (w: WithOption, when: unknown) => { if (when && !cfg.with.includes(w)) cfg.with.push(w) }
  add('postgres', cfg.databaseUrl); add('s3', cfg.s3Url)
}

const CONFIG_KEYS = ['where', 'dir', 'dataDir', 'publicUrl', 'port', 'admin', 'project', 'template', 'with', 'databaseUrl', 'databaseSchema', 'analytics', 's3Url', 'domain']

/** Merge a --config JSON object into the defaults, collecting every problem (unknown keys included). */
export function configFromJson(raw: unknown, base: InitConfig): { config: InitConfig; issues: ConfigIssue[] } {
  if (!isObj(raw)) return { config: base, issues: [{ path: '$', message: 'must be a JSON object' }] }
  const issues: ConfigIssue[] = []
  const cfg: InitConfig = structuredClone(base)
  for (const k of Object.keys(raw)) if (k !== '$schema' && !CONFIG_KEYS.includes(k)) issues.push({ path: k, message: `unknown key (allowed: ${CONFIG_KEYS.join(', ')})` })
  for (const k of CONFIG_KEYS) {
    if (!(k in raw)) continue
    const v = raw[k]
    if (k === 'admin') {
      if (v === null || v === 'later') cfg.admin = null
      else if (typeof v === 'string') cfg.admin = { email: v }
      else if (isObj(v)) {
        for (const sk of Object.keys(v)) if (!['email', 'name', 'password'].includes(sk)) issues.push({ path: `admin.${sk}`, message: 'unknown key (allowed: email, name, password)' })
        const s = (x: unknown) => (typeof x === 'string' ? x : undefined)
        cfg.admin = { email: s(v.email) ?? '', name: s(v.name), password: s(v.password) }
      } else issues.push({ path: 'admin', message: 'must be an email address, an object { email, name?, password? }, "later" or null' })
    } else (cfg as unknown as Record<string, unknown>)[k] = v
  }
  return { config: cfg, issues }
}

/** Every rule a plan must pass before anything is tested or written. */
export function validateConfig(cfg: InitConfig): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  const bad = (path: string, message: string) => issues.push({ path, message })
  if (!['local', 'server'].includes(cfg.where)) bad('where', 'must be "local" or "server"')
  if (typeof cfg.dir !== 'string' || !cfg.dir) bad('dir', 'must be a directory path')
  const url = String(cfg.publicUrl).replace(/\/$/, '')
  if (!/^https?:\/\/[^/\s]+$/.test(url)) bad('publicUrl', 'must be an http(s) URL without a path, e.g. https://cms.example.com')
  else if (cfg.where === 'server' && isLocalUrl(url)) bad('publicUrl', 'must be the address people and websites use for a server, e.g. https://cms.example.com')
  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) bad('port', 'must be a port number (1-65535)')
  // Written into the Caddyfile, nginx.conf and the systemd unit as they are.
  const host = url.replace(/^https?:\/\//, '').replace(/:\d+$/, '')
  if (/^https?:\/\//.test(url) && !/^([A-Za-z0-9-]+\.)*[A-Za-z0-9-]+$|^\[[0-9A-Fa-f:.]+\]$/.test(host)) bad('publicUrl', 'has characters a host name cannot have')
  if (cfg.domain !== undefined && cfg.domain !== null && !/^([A-Za-z0-9-]+\.)*[A-Za-z0-9-]+$/.test(String(cfg.domain))) bad('domain', 'must be a host name such as cms.example.com')
  for (const k of ['dir', 'dataDir'] as const) {
    const v = cfg[k]
    if (typeof v === 'string' && /[\0-\x1f\x7f]/.test(v)) bad(k, 'must not contain control characters or line breaks')
    else if (typeof v === 'string' && /\s/.test(v) && cfg.with?.includes?.('systemd')) bad(k, 'must not contain spaces when a systemd unit is written')
  }
  const withOk = Array.isArray(cfg.with) && cfg.with.every((w) => (WITH_OPTIONS as readonly string[]).includes(w))
  if (!withOk) { bad('with', `must be a list of ${WITH_OPTIONS.join(', ')}`); cfg = { ...cfg, with: [] } }
  // TES-450: both would start a server on the same port (and two proxies would both claim 80 and 443).
  if (has(cfg, 'docker') && has(cfg, 'systemd')) bad('with', 'docker and systemd both run Separe: choose one (docker runs it in Compose, systemd on the host with Node.js)')
  if (has(cfg, 'caddy') && has(cfg, 'nginx')) bad('with', 'caddy and nginx are both reverse proxies on ports 80 and 443: choose one')
  if (has(cfg, 'postgres')) {
    if (cfg.databaseUrl !== undefined && !/^postgres(ql)?:\/\//.test(cfg.databaseUrl)) bad('databaseUrl', 'must start with postgres://')
    if (cfg.databaseUrl === undefined && !has(cfg, 'docker')) bad('databaseUrl', 'is required for Postgres (or add docker to run Postgres in Docker Compose)')
    if (cfg.databaseSchema && !/^[a-z_][a-z0-9_]{0,62}$/.test(cfg.databaseSchema)) bad('databaseSchema', 'must be a lowercase identifier (a-z, 0-9, _)')
    if (has(cfg, 'docker') && cfg.databaseUrl && LOOPBACK_DB.test(cfg.databaseUrl)) bad('databaseUrl', 'points at localhost, which inside the container is the container itself; leave it out to run Postgres in Compose, or use a host name')
  }
  if (cfg.analytics !== undefined) {
    if (cfg.analytics === 'postgres') bad('analytics', 'is postgres: its URL belongs in the environment variable SEPARE_ANALYTICS_DATABASE_URL')
    else if (typeof cfg.analytics !== 'string' || !(['sqlite', 'main'].includes(cfg.analytics) || isPostgresUrl(cfg.analytics))) bad('analytics', 'must be sqlite, main or a postgres:// URL')
    else if (cfg.analytics === 'main' && !has(cfg, 'postgres')) bad('analytics', 'is main, the Postgres of the content, but the content is on SQLite: add postgres, or give a postgres:// URL')
    else if (cfg.analytics === 'main' && cfg.databaseSchema === DEFAULT_SCHEMA) bad('databaseSchema', `must not be ${DEFAULT_SCHEMA}, the schema of the analytics`)
    else if (has(cfg, 'docker') && LOOPBACK_DB.test(cfg.analytics)) bad('analytics', 'points at localhost, which inside the container is the container itself; use a host name, or main')
  }
  if (has(cfg, 's3') && !parseS3Url(cfg.s3Url ?? '')) bad('s3Url', 'must look like s3://KEY:SECRET@host/bucket?region=auto&prefix=separe/ (s3+http:// for plain HTTP; no host for AWS)')
  if (!isSchemaTemplate(cfg.template)) bad('template', `must be ${SCHEMA_TEMPLATES.join(' or ')}`)
  if (cfg.project !== null && (typeof cfg.project !== 'string' || !cfg.project.trim() || cfg.project.length > 120)) bad('project', 'must be a project name (up to 120 characters) or null')
  if (cfg.admin) {
    if (!isEmail(cfg.admin.email)) bad('admin.email', 'must be an email address')
    if (cfg.admin.password !== undefined) {
      if (cfg.admin.password.length < 10) bad('admin.password', 'must have at least 10 characters')
      else if (passwordScore(cfg.admin.password, [cfg.admin.email, cfg.admin.name ?? '']).score < 2) bad('admin.password', `is too easy to guess (${passwordScore(cfg.admin.password, [cfg.admin.email]).tips.join('; ')})`)
    }
  }
  return issues
}

const invalid = (issues: ConfigIssue[]) => new SepareError(400, 'init_invalid_config', `The setup has ${issues.length} problem${issues.length === 1 ? '' : 's'}: ${issues.map((i) => `${i.path} ${i.message}`).join('; ')}`, { details: { errors: issues }, hint: 'Fix the values (flags or the --config file) and run separe init again; --dry-run checks without writing' })

/** SEPARE_S3_URL parsed by the server's parser (src/store/backend-config.ts), or null when it is not valid. */
export function parseS3Url(url: string, env: { AWS_ACCESS_KEY_ID?: string; AWS_SECRET_ACCESS_KEY?: string } = { AWS_ACCESS_KEY_ID: vars.raw('AWS_ACCESS_KEY_ID'), AWS_SECRET_ACCESS_KEY: vars.secret('AWS_SECRET_ACCESS_KEY') }): S3BlobConfig | null {
  try { return parseServerS3Url(url, env) } catch { return null }
}

// ------------------------------------------------------------------------------------------------ live tests
// TES-316 (C8): the probes are doctor's (src/setup/doctor.ts): the Postgres basics and pooler check and the S3 target.
// Only the questions differ: init asks whether the setup can start.

export interface TestResult { id: 'database' | 'analytics' | 'media'; ok: boolean; message: string; warnings?: string[] }

export async function testPostgres(url: string, schema?: string): Promise<TestResult> {
  const { PgDatabase } = await import('../store/postgres/db.ts')
  let db: InstanceType<typeof PgDatabase> | null = null
  try {
    db = new PgDatabase(url, { timeoutMs: 10_000 })
    const q = (sql: string) => db!.native(sql)
    const pg = postgresBasics(q)
    const version = pg.version || '?'
    const who = { u: pg.user, d: pg.database }
    const warnings: string[] = []
    if (pg.num && pg.num < PG_MIN_VERSION_NUM) warnings.push(`Postgres ${version} is older than 14; 16 or 17 is recommended`)
    const target = schema || 'public'
    const s = q(`SELECT nspname, has_schema_privilege(current_user, nspname, 'CREATE') AS can_create FROM pg_namespace WHERE nspname = '${target.replace(/'/g, "''")}'`)[0]
    if (s && !(s.can_create === true || s.can_create === 1)) return { id: 'database', ok: false, message: `Connected to Postgres ${version} as ${who.u}, but the role cannot create tables in schema "${target}"`, warnings }
    if (!s && !pg.canCreate) return { id: 'database', ok: false, message: `Schema "${target}" does not exist and ${who.u} may not create it`, warnings }
    let u: URL | null = null
    try { u = new URL(url) } catch { /* validated before */ }
    if (u && looksLikePooler(u)) warnings.push('This looks like a connection pooler; use a direct (or session-mode) connection: LISTEN does not work in transaction mode')
    const tables = Number(q(`SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = '${target.replace(/'/g, "''")}'`)[0]?.n ?? 0)
    if (tables) warnings.push(`Schema "${target}" already has ${plural(tables, 'table')}${existsSepare(q, target) ? ' from an existing Separe installation (it will be reused)' : ''}`)
    return { id: 'database', ok: true, message: `Postgres ${version}, database ${who.d}, user ${who.u}, schema ${target}${s ? '' : ' (created on first start)'}`, warnings }
  } catch (e) {
    return { id: 'database', ok: false, message: (e as Error).message.replace(url, redactUrl(url)) }
  } finally { try { db?.close() } catch { /* closed */ } }
}
/** TES-995: can the analytics be in this database? The checks of `separe-server analytics setup`. */
export async function testAnalytics(cfg: Pick<InitConfig, 'analytics' | 'databaseUrl' | 'databaseSchema' | 'dataDir' | 'dir'>): Promise<TestResult> {
  const { withDatabase, locationOf } = await import('../analytics/setup.ts')
  const { checkPostgres } = await import('../analytics/postgres/check.ts')
  try {
    const place = analyticsPlace({ dataDir: resolve(cfg.dir, cfg.dataDir), databaseUrl: cfg.databaseUrl, databaseSchema: cfg.databaseSchema, analyticsDatabaseUrl: cfg.analytics })
    if (place.engine === 'sqlite') return { id: 'analytics', ok: true, message: 'SQLite' }
    const r = await withDatabase(place, checkPostgres)
    if (r.problems.length) return { id: 'analytics', ok: false, message: r.problems.map((x) => `${x.message}. ${x.hint}`).join('. ') }
    return { id: 'analytics', ok: true, message: `Postgres ${r.version}, ${locationOf(place, cfg.dataDir)}${r.schema.exists ? '' : ' (created on first start)'}`, warnings: [...r.warnings.map((x) => x.message), ...(r.schema.owner ? [`The schema ${place.schema} already has the analytics of a Separe instance; only that instance can go on with them`] : [])] }
  } catch (e) { return { id: 'analytics', ok: false, message: (e as Error).message } }
}
function existsSepare(q: (sql: string) => Record<string, unknown>[], schema: string) {
  try { return !!q(`SELECT 1 FROM information_schema.tables WHERE table_schema = '${schema.replace(/'/g, "''")}' AND table_name = '_migrations_applied'`).length } catch { return false }
}

export async function testS3(url: string): Promise<TestResult> {
  const m = parseS3Url(url)
  if (!m) return { id: 'media', ok: false, message: 'Not an s3:// URL' }
  try {
    const r = await s3Target(m).test()
    return { id: 'media', ok: r.ok, message: r.ok ? `s3://${m.bucket}/${m.prefix ?? ''}: ${r.message.toLowerCase()} (${r.ms} ms)` : r.message }
  } catch (e) { return { id: 'media', ok: false, message: (e as Error).message } }
}

async function freePort(start: number): Promise<number> {
  for (let p = start; p < start + 30; p++) if (await portFree(p)) return p
  return start
}
export function portFree(port: number): Promise<boolean> {
  return new Promise((res) => {
    const s = createServer()
    s.once('error', () => res(false))
    s.listen(port, '0.0.0.0', () => s.close(() => res(true)))
  })
}

// ------------------------------------------------------------------------------------------------ env

interface Generated { secretKey: string; setupToken: string | null; postgresPassword: string | null; adminPassword: string | null }


export function envGroups(cfg: InitConfig, gen: Generated): EnvGroup[] {
  const docker = has(cfg, 'docker')
  const https = cfg.publicUrl.startsWith('https://')
  const server: EnvGroup = { title: 'Server', entries: [{ key: 'SEPARE_PUBLIC_URL', value: cfg.publicUrl, comment: 'The URL people, websites and agents use (asset URLs contain it)' }] }
  if (docker) { if (cfg.port !== 4400) server.entries.push({ key: 'SEPARE_HOST_PORT', value: String(cfg.port), comment: 'Host port Docker Compose publishes on 127.0.0.1' }) }
  else {
    server.entries.push({ key: 'SEPARE_PORT', value: String(cfg.port) })
    server.entries.push({ key: 'SEPARE_DATA_DIR', value: cfg.dataDir, comment: 'SQLite database, uploads and keys (relative to the directory Separe starts in)' })
    if (https) server.entries.push({ key: 'SEPARE_HOST', value: '127.0.0.1', comment: 'Only the reverse proxy on this machine reaches the server' })
  }
  // TES-464: forwarded headers count only from these proxies (Caddy on the Compose network, or a proxy on this machine).
  if (https) server.entries.push(docker ? { key: 'SEPARE_TRUSTED_PROXIES', value: 'private', comment: 'A reverse proxy reaches the container through Docker (a private address): trust its X-Forwarded-* headers' }
    : { key: 'SEPARE_TRUSTED_PROXIES', value: 'loopback', comment: 'The TLS reverse proxy on this machine: trust its X-Forwarded-* headers' })
  const secrets: EnvGroup = { title: `Secrets (generated by ${invokedName()} init; keep a copy with your backups)`, entries: [
    { key: 'SEPARE_SECRET_KEY', value: gen.secretKey, comment: 'Encrypts stored credentials and 2FA secrets, signs URLs. Changing it makes them unreadable' },
  ] }
  if (gen.setupToken) secrets.entries.push({ key: 'SEPARE_SETUP_TOKEN', value: gen.setupToken, comment: 'One-time token for the first admin in the Studio; remove it after setup' })
  const storage: EnvGroup = { title: 'Storage (https://separe.dev/docs/self-hosting/storage)', entries: [] }
  if (has(cfg, 'postgres')) {
    storage.entries.push({ key: 'SEPARE_DATABASE_URL', value: composePostgres(cfg) ? `postgres://separe:${encodeURIComponent(gen.postgresPassword!)}@postgres:5432/separe` : cfg.databaseUrl! })
    if (cfg.databaseSchema) storage.entries.push({ key: 'SEPARE_DATABASE_SCHEMA', value: cfg.databaseSchema })
    if (composePostgres(cfg)) storage.entries.push({ key: 'SEPARE_POSTGRES_PASSWORD', value: gen.postgresPassword!, comment: 'Password of the Postgres service in docker-compose.yml' })
  }
  if (cfg.analytics && cfg.analytics !== 'sqlite') storage.entries.push({ key: 'SEPARE_ANALYTICS_DATABASE_URL', value: cfg.analytics, comment: cfg.analytics === 'main' ? 'The analytics in the same Postgres, in a schema of their own' : 'The analytics in a Postgres of their own' })
  if (has(cfg, 's3')) storage.entries.push({ key: 'SEPARE_S3_URL', value: cfg.s3Url!, comment: 'Uploaded media in S3-compatible storage' })
  return [server, secrets, storage]
}

const SECRET_KEYS = /SECRET|PASSWORD|TOKEN|API_KEY|DATABASE_URL|S3_URL|EMAIL_URL/
/** The env as a list for --dry-run and --json output: secrets redacted. */
function redactedEnv(groups: EnvGroup[]) {
  // S3: the access key id too, and URLs without a host (AWS) that URL() cannot parse.
  const url = (key: string, value: string) => (key === 'SEPARE_S3_URL' ? value.replace(/^(s3(?:\+http)?:\/\/)[^@/]*@/, '$1***:***@') : value === 'main' ? value : redactUrl(value))
  return groups.flatMap((g) => g.entries).map((e) => ({ key: e.key, value: SECRET_KEYS.test(e.key) ? (e.key.endsWith('_URL') ? url(e.key, e.value) : '***') : e.value }))
}

// ------------------------------------------------------------------------------------------------ interactive

async function wizard(p: Prompter, cfg: InitConfig, given: { where: boolean; url: boolean; admin: boolean; template: boolean }) {
  out('')
  out(banner(VERSION, 'Set up a new instance') ?? `  ${c.bold('Separe')} ${c.dim(VERSION)}  ${c.dim('·')}  ${c.bold('Set up a new instance')}`)
  out(`  ${c.dim('Four questions; nothing is written until you confirm. Ctrl-C cancels.')}`)

  step(1, 4, 'Where does it run?')
  if (!given.where) {
    cfg.where = await p.select('Where will Separe run?', [
      { value: 'local', label: 'This computer', hint: 'development; the Studio on localhost' },
      { value: 'server', label: 'A server', hint: 'a public address for people, websites and agents' },
    ], cfg.where)
  } else out(`    ${c.dim(cfg.where === 'server' ? 'A server' : 'This computer')}`)

  step(2, 4, 'Public URL')
  if (!given.url) {
    const def = cfg.where === 'local' ? `http://localhost:${await freePort(cfg.port)}` : undefined
    cfg.publicUrl = (await p.text('Public URL', {
      def, hint: cfg.where === 'server' ? 'The address people and agents use, e.g. https://cms.example.com' : 'Where the Studio and the API answer on this computer',
      validate: (v) => (!/^https?:\/\/[^/\s]+\/?$/.test(v) ? 'An http(s) URL without a path' : cfg.where === 'server' && isLocalUrl(v) ? 'A server needs the address people use, e.g. https://cms.example.com' : null),
    })).replace(/\/$/, '')
  } else out(`    ${c.dim(cfg.publicUrl)}`)
  if (cfg.where === 'local') { const port = Number(new URL(cfg.publicUrl).port); if (port) cfg.port = port }
  if (cfg.where === 'server' && !cfg.publicUrl.startsWith('https://')) out(`    ${sym.warn()} ${c.yellow('A public server should use https://; put a TLS reverse proxy in front (separe init --with caddy writes a Caddyfile).')}`)

  step(3, 4, 'First admin')
  if (!given.admin) {
    if (has(cfg, 'docker')) {
      out(`    ${c.dim('With Docker the database lives in the container: create the admin in the Studio after `docker compose up`,')}`)
      out(`    ${c.dim('with the one-time setup token that goes into .env.')}`)
    } else {
      const email = await p.text('Admin email', {
        optional: true, hint: 'A password is generated and shown once. Empty: create the admin later in the Studio with a one-time setup token',
        validate: (v) => (isEmail(v) ? null : 'An email address, or empty for later'),
      })
      cfg.admin = email ? { email } : null
    }
  }

  // TES-360: the starter schema, as `sanity init` asks for a project template.
  step(4, 4, 'Starter schema')
  if (!given.template) {
    cfg.template = await p.select('Which schema should the project start with?', SCHEMA_TEMPLATES.map((t) => ({ value: t, label: TEMPLATE_INFO[t].label, hint: TEMPLATE_INFO[t].hint })), cfg.template)
  } else out(`    ${c.dim(TEMPLATE_INFO[cfg.template]?.label ?? cfg.template)}`)

  // Options from --with: their settings, tested live.
  if (has(cfg, 'postgres') && !composePostgres(cfg)) {
    for (;;) {
      if (!cfg.databaseUrl) cfg.databaseUrl = await p.secret('Postgres URL', { hint: 'postgres://user:password@host:5432/db?sslmode=require (hidden)', validate: (v) => (/^postgres(ql)?:\/\//.test(v) ? null : 'Must start with postgres://') })
      const r = await withSpinner('Connecting to Postgres…', () => testPostgres(cfg.databaseUrl!, cfg.databaseSchema))
      report(r)
      if (r.ok || !(await p.confirm('Enter the URL again?', true))) break
      cfg.databaseUrl = undefined
    }
  }
  // TES-995: asked only here, where there is a choice to make; SQLite is the answer for almost everyone.
  if (has(cfg, 'postgres') && !cfg.analytics) {
    cfg.analytics = await p.select('Where should the analytics be stored?', [
      { value: 'sqlite', label: 'In a SQLite file on this server', hint: 'the default; fast, nothing to run' },
      { value: 'main', label: 'In the same Postgres', hint: 'a schema of its own; for servers without a lasting disk' },
      { value: 'postgres', label: 'In another Postgres', hint: 'for high traffic: the content is not slowed down' },
    ], 'sqlite')
  }
  if (cfg.analytics === 'postgres' || (cfg.analytics && cfg.analytics !== 'sqlite' && !(cfg.analytics === 'main' && composePostgres(cfg)))) {
    for (;;) {
      if (cfg.analytics === 'postgres') cfg.analytics = await p.secret('Postgres URL of the analytics', { hint: 'postgres://user:password@host:5432/db?sslmode=require (hidden)', validate: (v) => (isPostgresUrl(v) ? null : 'Must be a postgres:// URL') })
      const r = await withSpinner('Connecting to the database of the analytics…', () => testAnalytics(cfg))
      report(r)
      if (r.ok || cfg.analytics === 'main' || !(await p.confirm('Enter the URL again?', true))) break
      cfg.analytics = 'postgres'
    }
  }
  if (has(cfg, 's3')) {
    for (;;) {
      if (!cfg.s3Url) cfg.s3Url = await p.secret('S3 URL', { hint: 's3://KEY:SECRET@<endpoint host>/<bucket>?region=auto&prefix=separe/ (hidden; s3+http:// for plain HTTP, no host for AWS)', validate: (v) => (parseS3Url(v) ? null : 'Format: s3://KEY:SECRET@host/bucket') })
      const r = await withSpinner('Writing, reading and deleting a test object…', () => testS3(cfg.s3Url!))
      report(r)
      if (r.ok || !(await p.confirm('Enter the S3 URL again?', true))) break
      cfg.s3Url = undefined
    }
  }
  if ((has(cfg, 'caddy') || has(cfg, 'nginx')) && !domainOf(cfg.publicUrl) && !cfg.domain) cfg.domain = await p.text('Domain for TLS', { def: 'cms.example.com' })
}

function report(r: TestResult) {
  out(`    ${r.ok ? sym.ok() : sym.fail()} ${r.ok ? r.message : c.red(r.message)}`)
  for (const w of r.warnings ?? []) out(`    ${sym.warn()} ${c.yellow(w)}`)
}

// ------------------------------------------------------------------------------------------------ run

/** One prompter per run: with piped stdin it reads all answers once. */
let shared: Prompter | null = null
const prompter = () => (shared ??= new Prompter())

interface RunResult {
  ok: boolean
  dryRun: boolean
  dir: string
  where: InitWhere
  storage: 'sqlite' | 'postgres'
  with: WithOption[]
  publicUrl: string
  studioUrl: string
  files: { path: string; action: 'create' | 'replace' | 'append' | 'mkdir' | 'unchanged'; mode?: string; backup?: string | null; description: string }[]
  env: { key: string; value: string }[]
  generated: string[]
  tests: TestResult[]
  admin: { email: string; created: boolean; generatedPassword?: string } | null
  setup: { tokenIn: string } | null
  project: { id: string; name: string } | null
  /** TES-360: the starter schema: where it was written, whether it was deployed, or why not. */
  schema: { template: SchemaTemplate; file: string | null; deployed: { version: number; types: string[] } | null; skipped?: string } | null
  next: string[]
  warnings: string[]
  /** --dry-run: what would happen besides writing files. */
  actions?: string[]
}

export async function initCli(argv: string[]): Promise<number> {
  let parsed: ReturnType<typeof parseArgs>
  try {
    parsed = parseArgs({ args: argv, allowPositionals: false, strict: true, options: {
      help: { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, config: { type: 'string' }, 'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, force: { type: 'boolean' },
      'no-color': { type: 'boolean' }, 'no-test': { type: 'boolean' }, server: { type: 'boolean' },
      dir: { type: 'string' }, 'data-dir': { type: 'string' }, 'public-url': { type: 'string' }, port: { type: 'string' },
      'admin-email': { type: 'string' }, 'admin-name': { type: 'string' }, 'admin-password': { type: 'string' }, 'admin-password-file': { type: 'string' }, project: { type: 'string' },
      with: { type: 'string' }, 'database-url': { type: 'string' }, 'database-schema': { type: 'string' }, analytics: { type: 'string' }, 's3-url': { type: 'string' },
      domain: { type: 'string' },
      template: { type: 'string' }, // TES-360
    } })
  } catch (e) {
    return fail(new SepareError(400, 'init_invalid_config', (e as Error).message, { hint: 'separe init --help lists the flags' }), argv.includes('--json'))
  }
  const v = parsed.values as Record<string, string | boolean | undefined>
  if (v['no-color']) setColor(false)
  if (v.help) { console.log(helpText('init')); return 0 }
  const json = !!v.json
  const interactive = !v.yes && !v.config
  if (json && interactive) return fail(new SepareError(400, 'init_invalid_config', '--json needs --yes or --config (it cannot ask questions)', { hint: 'separe init --yes --json [flags]' }), true)
  const cwd = process.cwd()
  const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string) : undefined)

  try {
    let cfg = DEFAULTS(cwd)
    let fromConfig = { where: false, url: false, admin: false, template: false }
    if (v.config) {
      let raw: unknown
      try { raw = JSON.parse(readFileSync(resolve(String(v.config)), 'utf8')) } catch (e) {
        throw new SepareError(400, 'init_invalid_config', `Cannot read ${v.config}: ${(e as Error).message}`, { hint: 'Pass a JSON file; the format is in https://separe.dev/docs/self-hosting/install-and-configure#config-file' })
      }
      const r = configFromJson(raw, cfg)
      if (r.issues.length) throw invalid(r.issues)
      cfg = r.config
      if (isObj(raw)) fromConfig = { where: 'where' in raw, url: 'publicUrl' in raw, admin: 'admin' in raw, template: 'template' in raw }
    }
    // Flags win over the config file.
    if (s('dir')) cfg.dir = s('dir')!
    cfg.dir = resolve(cwd, cfg.dir)
    if (v.server) cfg.where = 'server'
    if (s('data-dir')) cfg.dataDir = s('data-dir')!
    if (s('port')) cfg.port = Number(s('port'))
    if (s('public-url')) cfg.publicUrl = s('public-url')!
    if (cfg.publicUrl && !v.server && !fromConfig.where && !isLocalUrl(cfg.publicUrl)) cfg.where = 'server'
    if (s('with')) cfg.with = [...new Set([...cfg.with, ...s('with')!.split(/[,\s]+/).filter(Boolean) as WithOption[]])]
    if (s('database-url')) cfg.databaseUrl = s('database-url')
    if (s('database-schema')) cfg.databaseSchema = s('database-schema')
    if (s('analytics')) cfg.analytics = s('analytics')
    // TES-995: `postgres`: the URL is in the environment (a password on the command line ends in the shell history) or asked for.
    if (cfg.analytics === 'postgres' && vars.secret('SEPARE_ANALYTICS_DATABASE_URL')) cfg.analytics = vars.secret('SEPARE_ANALYTICS_DATABASE_URL')
    if (s('s3-url')) cfg.s3Url = s('s3-url')
    if (s('domain')) cfg.domain = s('domain')
    if (s('project')) cfg.project = s('project')!
    if (s('template')) cfg.template = s('template') as SchemaTemplate
    if (s('admin-email')) {
      cfg.admin = { email: s('admin-email')!, name: s('admin-name'), password: s('admin-password') }
      if (s('admin-password-file')) cfg.admin.password = readFileSync(resolve(s('admin-password-file')!), 'utf8').trim()
    }
    implied(cfg)

    if (interactive) {
      // Unknown or impossible --with entries fail before the first question.
      const early = validateConfig({ ...cfg, publicUrl: 'http://localhost:4400', where: 'local' }).filter((i) => i.path === 'with' || i.path === 'template')
      if (early.length) throw invalid(early)
      await wizard(prompter(), cfg, { where: !!v.server || fromConfig.where, url: !!s('public-url') || fromConfig.url, admin: !!s('admin-email') || fromConfig.admin, template: !!s('template') || fromConfig.template })
    } else {
      const b = json ? null : banner(VERSION, 'Set up a new instance') // a terminal only; never with --json
      if (b) { out(''); out(b) }
      if (!s('port') && !v.config && !has(cfg, 'docker') && cfg.where === 'local') cfg.port = await freePort(cfg.port)
    }
    if (!cfg.publicUrl) cfg.publicUrl = cfg.where === 'local' ? `http://localhost:${cfg.port}` : ''
    cfg.publicUrl = cfg.publicUrl.replace(/\/$/, '')
    const issues = validateConfig(cfg)
    if (issues.length) throw invalid(issues)
    return await execute(cfg, { dryRun: !!v['dry-run'], json, force: !!v.force, test: !v['no-test'], interactive })
  } catch (e) {
    if (e instanceof Cancelled) {
      out(''); out(`  ${sym.skip()} Cancelled. Nothing was written.`)
      // The questions ran out of answers (a script, CI, an agent): say how to run it without them.
      if (!process.stdin.isTTY) out(`    ${c.dim('No terminal to answer on? Run separe init --yes (defaults plus flags) or --config setup.json; separe init --help lists them.')}`)
      return 130
    }
    return fail(e, json)
  }
}

function fail(e: unknown, json: boolean): number {
  const err = e instanceof SepareError ? e : new SepareError(500, 'init_failed', (e as Error).message, { hint: 'Run separe init again; nothing is left half-written (the .env is written last)' })
  if (json) console.log(JSON.stringify({ ok: false, ...err.toJSON() }, null, 2))
  else {
    console.error(`\n  ${sym.fail()} ${c.bold(err.message)}`)
    const errors = (err.details as { errors?: ConfigIssue[] } | undefined)?.errors
    for (const i of errors ?? []) console.error(`      ${c.red(i.path)}  ${i.message}`)
    if (err.hint) console.error(`    ${c.dim(err.hint)}`)
    console.error('')
  }
  return 1
}

async function execute(cfg: InitConfig, o: { dryRun: boolean; json: boolean; force: boolean; test: boolean; interactive: boolean }): Promise<number> {
  const docker = has(cfg, 'docker')
  const envPath = join(cfg.dir, '.env')
  const result: RunResult = { ok: true, dryRun: o.dryRun, dir: cfg.dir, where: cfg.where, storage: storageOf(cfg), with: cfg.with, publicUrl: cfg.publicUrl, studioUrl: `${cfg.publicUrl}/admin/`, files: [], env: [], generated: [], tests: [], admin: null, setup: null, project: null, schema: null, next: [], warnings: [] }

  // Admin and project are created here only when this process can reach the database (not inside Docker).
  const adminNow = !docker && !!cfg.admin
  const bootstrap = adminNow
  if (cfg.admin && docker) result.warnings.push('With Docker the admin is created in the Studio (setup token in .env); the admin email was not used')
  if (cfg.project && !adminNow) result.warnings.push('The first project is created with the first admin: name it in the Studio after setup')
  // Replacing an existing .env keeps its secret key and Compose Postgres password. A new key would make stored
  // credentials and 2FA secrets unreadable; a new password would not match the existing volume.
  let previous: Record<string, string> = {}
  try { if (existsSync(envPath)) previous = readEnvFile(envPath) } catch { /* unreadable: generate new values */ }
  const kept = [...(previous.SEPARE_SECRET_KEY ? ['SEPARE_SECRET_KEY'] : []), ...(composePostgres(cfg) && previous.SEPARE_POSTGRES_PASSWORD ? ['SEPARE_POSTGRES_PASSWORD'] : [])]
  const gen: Generated = {
    secretKey: previous.SEPARE_SECRET_KEY || generateSecretKey(),
    setupToken: !adminNow ? generateSetupToken() : null,
    postgresPassword: composePostgres(cfg) ? previous.SEPARE_POSTGRES_PASSWORD || generatePassword() : null,
    adminPassword: cfg.admin && !cfg.admin.password && adminNow ? generatePassword() : null,
  }
  result.generated = [...(kept.includes('SEPARE_SECRET_KEY') ? [] : ['SEPARE_SECRET_KEY']), ...(gen.setupToken ? ['SEPARE_SETUP_TOKEN'] : []), ...(gen.postgresPassword && !kept.includes('SEPARE_POSTGRES_PASSWORD') ? ['SEPARE_POSTGRES_PASSWORD'] : []), ...(gen.adminPassword ? ['admin password'] : [])]
  if (kept.length) result.warnings.push(`Kept ${kept.join(' and ')} from the existing ${envPath}`)
  if (cfg.admin && gen.adminPassword) cfg.admin.password = gen.adminPassword
  const groups = envGroups(cfg, gen)
  result.env = redactedEnv(groups)

  // TES-814: each step of the run on a line of its own with its status, like other long commands (a terminal only;
  // never with --json or --dry-run).
  const progress = <T>(label: string, fn: () => Promise<T>, done: string | ((r: T) => string)): Promise<T> => (o.json || o.dryRun ? fn() : withProgress(label, fn, done))

  // Live tests (the interactive wizard ran them already, one by one).
  if (o.test && !o.dryRun && !o.interactive) {
    if (has(cfg, 'postgres') && !composePostgres(cfg)) result.tests.push(await progress('Testing the Postgres connection', () => testPostgres(cfg.databaseUrl!, cfg.databaseSchema), (t) => t.ok ? 'Tested the Postgres connection' : 'The Postgres connection failed'))
    if (cfg.analytics && cfg.analytics !== 'sqlite' && !(cfg.analytics === 'main' && composePostgres(cfg))) result.tests.push(await progress('Testing the database of the analytics', () => testAnalytics(cfg), (t) => t.ok ? 'Tested the database of the analytics' : 'The database of the analytics cannot be used'))
    if (has(cfg, 's3')) result.tests.push(await progress('Testing the S3 bucket', () => testS3(cfg.s3Url!), (t) => t.ok ? 'Tested the S3 bucket' : 'The S3 bucket test failed'))
    const failed = result.tests.filter((t) => !t.ok)
    if (failed.length) throw new SepareError(400, 'init_check_failed', `${failed.map((t) => `${t.id}: ${t.message}`).join('; ')}`, { details: { tests: result.tests }, hint: 'Fix the settings, or pass --no-test to write them anyway' })
  }

  // Files.
  const existingEnv = existsSync(envPath)
  if (existingEnv && !o.force) {
    if (o.interactive && !o.dryRun) {
      out('')
      if (!(await prompter().confirm(`${envPath} exists. Replace it? A backup is kept next to it`, false))) throw new SepareError(409, 'init_env_exists', `${envPath} exists`, { hint: 'Run with --force to replace it (a backup is kept), or choose another --dir' })
      o.force = true
    } else if (!o.dryRun) throw new SepareError(409, 'init_env_exists', `${envPath} exists; separe init never overwrites it silently`, { hint: 'Pass --force to replace it (the old one is kept as .env.bak-<time>), or use another --dir' })
  }
  const deploy = deployFiles(deployOf(cfg), { dir: cfg.dir, separeRoot: ROOT, cli: CLI, dockerfile: existsSync(join(ROOT, 'Dockerfile')), port: cfg.port, publicUrl: cfg.publicUrl, domain: cfg.domain, postgres: composePostgres(cfg), dataDir: resolve(cfg.dir, cfg.dataDir) })
  const clashes = deploy.filter((d) => existsSync(join(cfg.dir, d.file)))
  if (clashes.length && !o.force && !o.dryRun) throw new SepareError(409, 'init_file_exists', `${clashes.map((d) => d.file).join(', ')} already exist in ${cfg.dir}`, { hint: 'Pass --force to replace them (backups are kept), or use another --dir' })

  const envContent = renderEnv(groups, [`Separe configuration, written by \`${invokedName()} init\` (${VERSION}) on ${new Date().toISOString().slice(0, 10)}.`, 'Secrets: keep this file out of git (it is in .gitignore) and readable only by the user that runs Separe.', 'All variables: https://separe.dev/docs/reference/configuration. Check the setup any time with `separe doctor`.'])
  const dataDir = resolve(cfg.dir, cfg.dataDir)

  const plan: RunResult['files'] = []
  plan.push({ path: envPath, action: existingEnv ? 'replace' : 'create', mode: '600', description: `${groups.reduce((n, g) => n + g.entries.length, 0)} settings, ${plural(result.generated.length, 'generated secret')}` })
  const giDir = cfg.dir
  const missing = ensureGitignore(giDir, undefined, { dryRun: true })
  if (missing.length) plan.push({ path: join(giDir, '.gitignore'), action: existsSync(join(giDir, '.gitignore')) ? 'append' : 'create', description: `+ ${missing.join(' ')}` })
  if (!docker) plan.push({ path: dataDir, action: existsSync(dataDir) ? 'unchanged' : 'mkdir', mode: '700', description: 'data directory' })
  for (const d of deploy) plan.push({ path: join(cfg.dir, d.file), action: existsSync(join(cfg.dir, d.file)) ? 'replace' : 'create', description: d.description })
  // TES-360: the starter schema (never over existing schema code).
  const schemaFile = schemaFilePlan(cfg)
  result.schema = { template: cfg.template, file: schemaFile.path, deployed: null, ...(schemaFile.skipped ? { skipped: schemaFile.skipped } : {}) }
  if (schemaFile.skipped) result.warnings.push(schemaFile.skipped)
  if (schemaFile.path) plan.push({ path: schemaFile.path, action: 'create', description: `starter schema "${cfg.template}": ${TEMPLATE_INFO[cfg.template].types.join(', ')}` })
  const actions = [
    ...(adminNow && cfg.admin ? [`Create the instance admin ${cfg.admin.email}`] : []),
    ...(cfg.project && bootstrap ? [`Create the project "${cfg.project}"`] : []),
    ...(cfg.project && bootstrap && schemaFile.path ? [`Deploy the "${cfg.template}" starter schema to the project`] : []),
    ...(!adminNow ? ['Generate a one-time setup token for the Studio'] : []),
  ]

  if (o.interactive && !o.dryRun) {
    out('')
    out(`  ${c.bold('Review')}`)
    printPlan(plan, actions, result.env)
    out('')
    if (!(await prompter().confirm('Write these files and set up Separe?', true))) throw new Cancelled()
  }

  if (o.dryRun) {
    result.files = plan
    result.actions = actions
  } else {
    await progress('Writing the files', async () => {
      mkdirSync(cfg.dir, { recursive: true })
      if (!docker) {
        const made = !existsSync(dataDir)
        mkdirSync(dataDir, { recursive: true, mode: 0o700 })
        try { if (made) chmodSync(dataDir, 0o700) } catch { /* best effort */ }
        result.files.push({ path: dataDir, action: made ? 'mkdir' : 'unchanged', mode: modeOf(dataDir), description: 'data directory' })
      }
      for (const d of deploy) {
        const path = join(cfg.dir, d.file)
        let backup: string | null = null
        if (existsSync(path)) { backup = `${path}.bak-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '')}`; copyFileSync(path, backup) }
        writeFileSync(path, d.content)
        result.files.push({ path, action: backup ? 'replace' : 'create', backup, description: d.description })
      }
      const hadGitignore = existsSync(join(giDir, '.gitignore'))
      const added = ensureGitignore(giDir)
      if (added.length) result.files.push({ path: join(giDir, '.gitignore'), action: hadGitignore ? 'append' : 'create', description: `+ ${added.join(' ')}` })
    }, () => `Wrote ${plural(result.files.filter((f) => f.path !== dataDir).length, 'file')}${docker ? '' : ' and the data directory'}`)

    // Bootstrap before the .env is written: if it fails, no half-configured .env is left behind.
    if (bootstrap) {
      const what = cfg.project ? `the admin and the project "${cfg.project.trim()}"` : 'the admin'
      await progress(`Creating ${what}`, () => bootstrapInstance(cfg, gen, groups, result, adminNow, !!schemaFile.path),
        () => result.admin?.created ? `Created ${what}${result.schema?.deployed ? ` and deployed the "${cfg.template}" schema` : ''}` : 'Kept the existing users: no admin was created')
    }
    if (schemaFile.path) {
      writeFileSync(schemaFile.path, templateConfig(cfg.template, { projectId: result.project?.id, apiUrl: cfg.publicUrl }))
      result.files.push({ path: schemaFile.path, action: 'create', description: `starter schema "${cfg.template}": ${TEMPLATE_INFO[cfg.template].types.join(', ')}` })
    }
    await progress('Writing .env', async () => {
      const w = writeSecretFile(envPath, envContent, { force: o.force })
      result.files.unshift({ path: envPath, action: w.backup ? 'replace' : 'create', mode: w.mode, backup: w.backup, description: `${groups.reduce((n, g) => n + g.entries.length, 0)} settings, ${plural(result.generated.length, 'generated secret')}` })
    }, `Wrote ${relative(process.cwd(), envPath) || envPath} with ${plural(result.generated.length, 'generated secret')}`)
  }

  if (!adminNow) result.setup = { tokenIn: `${envPath} (SEPARE_SETUP_TOKEN)` }
  result.next = nextSteps(cfg, result)
  result.warnings = [...new Set(result.warnings)]
  if (o.json) { console.log(JSON.stringify(result, null, 2)); return 0 }
  printSummary(cfg, result, gen, o)
  return 0
}

/**
 * TES-360: where the starter schema goes (the server directory), or why it is
 * not written: schema code exists there already, the directory is a Separe checkout, or the separe package (which the
 * config imports) does not resolve from it.
 */
function schemaFilePlan(cfg: InitConfig): { path: string | null; skipped?: string } {
  const dir = cfg.dir
  const existing = CONFIG_FILES.filter((f) => !f.endsWith('.json')).map((f) => join(dir, f)).find((f) => existsSync(f))
  if (existing) return { path: null, skipped: `Kept ${existing}: init never replaces schema code, so the "${cfg.template}" starter schema was not written` }
  if (resolve(dir) === ROOT) return { path: null, skipped: 'This is a Separe checkout: no separe.config.ts was written (run separe init with --dir for a new project)' }
  try { createRequire(join(dir, 'noop.js')).resolve('separe/schema') } catch {
    return { path: null, skipped: `The separe package does not resolve from ${dir}, so the "${cfg.template}" starter schema was not written: npm install separe there, then write separe.config.ts (https://separe.dev/docs/getting-started/quick-start)` }
  }
  // TES-746: .mts where the package.json is not "type": "module" (npm init -y writes "commonjs"), so the server loads it.
  return { path: join(dir, configFileName(dir)) }
}

/** Create the admin and the first project with the new configuration (this process only); deploy the starter schema. */
async function bootstrapInstance(cfg: InitConfig, gen: Generated, groups: EnvGroup[], result: RunResult, adminNow: boolean, withSchema: boolean) {
  const environment = processEnvironment()
  for (const g of groups) for (const e of g.entries) if (environment[e.key] === undefined) environment[e.key] = e.value
  vars.set('SEPARE_DATA_DIR', resolve(cfg.dir, cfg.dataDir))
  const { loadConfig } = await import('../config.ts')
  const { App } = await import('../server/context.ts')
  const { hashPassword } = await import('../auth/password.ts')
  const { createNewProject } = await import('../setup/project.ts')
  const app = new App(loadConfig())
  try {
    if (!adminNow || !cfg.admin) return
    const existing = app.admin.userCount()
    if (existing > 0) { result.warnings.push(`The database already has ${plural(existing, 'user')}; no admin was created`); return }
    const user = app.admin.createUser({ email: cfg.admin.email, name: cfg.admin.name ?? '', passwordHash: await hashPassword(cfg.admin.password!), isInstanceAdmin: true })
    result.admin = { email: user.email, created: true, ...(gen.adminPassword ? { generatedPassword: gen.adminPassword } : {}) }
    if (cfg.project) {
      const p = createNewProject(app, { name: cfg.project.trim(), dataset: 'production' }, user)
      result.project = { id: p.id, name: p.name }
      if (withSchema) await deployTemplate(app, p.id, cfg.template, result)
    }
  } finally {
    ;(app.admin.db as unknown as { close?: () => void }).close?.()
  }
}

/** TES-360: the starter schema and Structure into the new project, as `separe schema deploy` would (owner code). */
async function deployTemplate(app: InstanceType<typeof import('../server/context.ts').App>, pid: string, template: SchemaTemplate, result: RunResult) {
  const { builtinEntries } = await import('../plugins/builtin.ts')
  const { structureService } = await import('../structure/service.ts')
  try {
    await app.plugins.register(builtinEntries(new Set())) // the SEO plugin's seo and seoSite field types
    const t = templateSchema(template)
    const r = app.schemas.save(pid, t.schema, { author: 'separe init', via: 'code', takeover: true })
    structureService(app).save(pid, t.structure as never, { author: 'separe init', via: 'code' })
    result.schema!.deployed = { version: r.version, types: t.schema.types.map((x) => x.name) }
  } catch (e) {
    result.warnings.push(`The "${template}" starter schema was written but not deployed: ${(e as Error).message}. Deploy it with npx separe schema deploy`)
  } finally {
    await app.plugins.dispose().catch(() => {})
  }
}

/** How to start Separe from the project directory. */
function startCommand(cfg: InitConfig): string {
  if (has(cfg, 'docker')) return 'docker compose up -d --build'
  const pkg = join(cfg.dir, 'package.json')
  if (cfg.dir === ROOT) return 'npm start'
  if (existsSync(pkg)) { try { if (JSON.parse(readFileSync(pkg, 'utf8')).scripts?.start?.includes('separe')) return 'npm start' } catch { /* not JSON */ } }
  if (INSTALLED) return 'npx separe-server serve'
  const cli = relative(cfg.dir, CLI)
  const shown = isAbsolute(cli) || cli.startsWith('../../..') ? CLI : cli.startsWith('.') ? cli : `./${cli}`
  return `node ${shown} serve`
}

function nextSteps(cfg: InitConfig, r: RunResult): string[] {
  const steps = [`Start Separe: ${startCommand(cfg)}`]
  if (r.setup) steps.push(`Open ${r.studioUrl} and finish setup with the token in .env (SEPARE_SETUP_TOKEN)`)
  else steps.push(`Open ${r.studioUrl}${r.admin ? ` and sign in as ${r.admin.email}` : ''}`)
  if (cfg.where === 'server' && cfg.publicUrl.startsWith('https://') && !has(cfg, 'caddy') && !has(cfg, 'nginx') && !has(cfg, 'docker')) steps.push('Put a TLS reverse proxy in front: https://separe.dev/docs/self-hosting/deployment (separe init --with caddy writes a Caddyfile)')
  // 0.17 (WS-E): the schema is modeled in code (the first deploy makes code the owner); the Quick start walks through it. TES-360: the starter schema file.
  const file = r.schema?.file && !r.schema.skipped ? relative(process.cwd(), r.schema.file) || 'separe.config.ts' : null
  if (!file) steps.push('Model the content in your site: defineType in separe.config.ts, then npx separe schema deploy (https://separe.dev/docs/getting-started/quick-start)')
  else if (r.project) steps.push(`Model the content in ${file} (starter schema "${cfg.template}", deployed to ${r.project.name}); deploy changes with npx separe login, then npx separe schema deploy (https://separe.dev/docs/getting-started/quick-start)`)
  else steps.push(`Create a project in the Studio, set its id as projectId in ${file} (starter schema "${cfg.template}") and deploy it: npx separe login, then npx separe schema deploy (https://separe.dev/docs/getting-started/quick-start)`)
  steps.push('Set up email (invitations, password resets) in Server admin › Email and, for AI features, a provider in Server admin › AI (https://separe.dev/docs/self-hosting/email, https://separe.dev/docs/guides/ai)')
  steps.push(`Connect a frontend (https://separe.dev/docs/guides/frameworks/nextjs) or your coding agents: npx separe agents --url ${cfg.publicUrl} (https://separe.dev/docs/getting-started/ai-coding-agents)`)
  steps.push(`Check the setup any time: ${startCommand(cfg) === 'npm start' && cfg.dir !== ROOT ? 'npm run doctor' : cfg.dir === ROOT ? 'npm run separe -- doctor' : INSTALLED ? 'npx separe-server doctor' : 'separe doctor'}`)
  return steps
}

function printSummary(cfg: InitConfig, r: RunResult, gen: Generated, o: { dryRun: boolean }) {
  out('')
  out(o.dryRun ? `  ${c.bold(c.brand('Dry run'))} ${c.dim('· nothing was written')}` : `  ${sym.ok()} ${c.bold('Separe is set up')}`)
  out('')
  out(`  ${c.bold(o.dryRun ? 'Would write' : 'Created')}`)
  const w = Math.max(...r.files.map((f) => width(relative(process.cwd(), f.path) || f.path)), 10)
  for (const f of r.files) {
    const rel = relative(process.cwd(), f.path) || f.path
    out(`    ${pad(rel, w)}  ${c.dim(`${f.action}${f.mode ? ` · ${f.mode}` : ''}${f.backup ? ` · backup ${relative(process.cwd(), f.backup)}` : ''}`)}  ${f.description}`)
  }
  if (o.dryRun) {
    if (r.actions?.length) { out(''); out(`  ${c.bold('Would do')}`); for (const a of r.actions) out(`    ${sym.arrow()} ${a}`) }
    out('')
    out(`  ${c.bold('.env')} ${c.dim('(secrets hidden)')}`)
    for (const e of r.env) out(`    ${c.dim(e.key + '=')}${e.value}`)
  }
  if (r.tests.length) { out(''); out(`  ${c.bold('Checks')}`); for (const t of r.tests) report(t) }
  // TES-814: the instance under a heading of its own, as label rows two columns in (like every section here).
  const rows: [string, string][] = []
  if (r.admin?.created) {
    rows.push(['Admin:', r.admin.email])
    if (r.admin.generatedPassword) rows.push(['Password:', `${c.bold(r.admin.generatedPassword)} ${c.dim('(shown once: store it in your password manager)')}`])
  }
  if (r.project) rows.push(['Project:', `${r.project.name} ${c.dim(`(${r.project.id})${r.schema?.deployed ? '' : ' · empty: define its schema in code (https://separe.dev/docs/getting-started/quick-start)'}`)}`])
  if (r.schema?.file && !r.schema.skipped) rows.push(['Schema:', `${TEMPLATE_INFO[r.schema.template].label.toLowerCase()} (${TEMPLATE_INFO[r.schema.template].types.join(', ')}) ${c.dim(`in ${relative(process.cwd(), r.schema.file) || r.schema.file}${r.schema.deployed ? ` · deployed, schema version ${r.schema.deployed.version}` : ''}`)}`])
  rows.push(['Studio:', r.studioUrl])
  out('')
  out(`  ${c.bold(o.dryRun ? 'Would set up' : 'Instance')}`)
  ttyOut(tint(labelRows(rows, { width: outWidth(), indent: 4 })))
  if (r.setup && gen.setupToken && !o.dryRun) {
    out('')
    out(`  ${c.bold('Setup token')} ${c.dim('(the Studio asks for it once; it is also in .env)')}`)
    out(`    ${c.bold(c.accent(gen.setupToken))}`)
  }
  if (r.warnings.length) { out(''); out(`  ${c.bold('Warnings')}`); for (const wmsg of r.warnings) out(`    ${sym.warn()} ${wmsg}`) }
  out('')
  out(`  ${c.bold('Next')}`)
  r.next.forEach((n, i) => {
    // A step that ends in a command ("Start Separe: npx separe-server serve") puts the command on a line of its own,
    // never wrapped, so it copies whole.
    const m = /^([^:]+): (.+)$/.exec(n)
    if (m && isCommandLine(m[2])) { out(`    ${c.brand(String(i + 1))}  ${m[1]}:`); ttyOut(`       ${m[2]}`) } else out(`    ${c.brand(String(i + 1))}  ${n}`)
  })
  out('')
}

function printPlan(files: RunResult['files'], actions: string[], env: RunResult['env']) {
  const w = Math.max(...files.map((f) => width(relative(process.cwd(), f.path) || f.path)), 10)
  out(`  ${c.bold('Files')}`)
  for (const f of files) out(`    ${pad(relative(process.cwd(), f.path) || f.path, w)}  ${c.dim(`${f.action}${f.mode ? ` · ${f.mode}` : ''}`)}  ${f.description}`)
  if (actions.length) { out(''); out(`  ${c.bold('Then')}`); for (const a of actions) out(`    ${sym.arrow()} ${a}`) }
  out('')
  out(`  ${c.bold('.env')} ${c.dim('(secrets hidden)')}`)
  for (const e of env) out(`    ${c.dim(e.key + '=')}${e.value}`)
}
