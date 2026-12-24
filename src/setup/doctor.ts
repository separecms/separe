// WS-O (onboarding): `separe doctor`, GET /v1/instance/doctor and MCP get_instance_status (offline) run these checks.
// Every check returns ok / warn / fail / skip with one message and, when something is wrong, a one-line fix (`hint`).
// The CLI runs them against the configuration on disk without starting a server and without writing anything (the
// database is opened read-only and no migration runs); the server runs them against itself.
// Guide: docs/self-hosting/install-and-configure.md#doctor-checks. Reference: docs/reference/cli/server.md#doctor.
import { trustedProxies } from '../identity/request.ts' // TES-464
import { readSiteAddress, siteAddressFromRows } from './site-address.ts' // TES-396
import { settingFromRows } from '../store/settings.ts' // TES-517 (B4)
import { existsSync, statSync, accessSync, constants, statfsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import { databaseCa } from '../store/postgres/connection.ts' // TES-529
import { ENV, OTHER_ENV, env as table, loadConfig, mediaUrlProblem, baseDomainProblem, processEnvironment, type Config } from '../config.ts'
import { checkBaseDomain, storedBaseDomainFrom, type BaseDomainDeps } from './project-hosts.ts' // TES-417
import { VERSION } from '../version.ts'
import { assessSecret, isLocalUrl, isLoopbackHost } from './secrets.ts'
import { secretKeyFile, readSecretKeyFile } from './secret-key.ts'
import { envFilePath, modeOf } from './env-file.ts'
import { defaultMailer, Mailer } from '../email/mailer.ts'
import { withInstanceDefaults, buildTransport, plainSecrets, senderOf } from '../email/instance.ts' // 0.19 (WS-Q)
import { decryptSecret, type StoredSecrets } from '../lib/secrets.ts'
import { allowPrivateNetwork, guardedFetch } from '../lib/outbound.ts'
import { smtpVerify } from '../email/smtp.ts'
import { ORGANIZATION_TRANSPORTS_KEY } from '../email/organization.ts'
import { emailDeliveryStatus, outcomeFromRow, providerName, LAST_OUTCOME_SQL, FAILED_SINCE_SQL, type EmailDeliveryStatus } from '../email/status.ts'
import { S3BlobStorage } from '../media/s3-blobs.ts'
import { mediaCopyWarning, type MediaCopyInput } from '../backups/media-copy.ts' // TES-706
import { S3Target } from '../dataops/targets/s3.ts'
import { describeS3, type S3BlobConfig } from '../store/backend-config.ts'
import { TARGET_KINDS } from '../dataops/targets/index.ts'
import { rcloneVersion, RCLONE_IMAGE_VERSION } from '../dataops/targets/rclone.ts'
import { redactUrl, PgDatabase } from '../store/postgres/db.ts'
import { PG_MIN_VERSION_NUM } from '../store/postgres/connection.ts'
import { migrationStatus, migrationsDir, describeApplied } from '../store/migrations.ts'
import { schemaChecksum, schemaDump } from '../store/schema-dump.ts'
import { checkForUpdates, updateCheckEnabled, type UpdateCheck } from '../updates/check.ts' // TES-355
import { detectInstall, upgradeHint } from '../updates/install.ts'
import { updaterEndpoint, updaterSupported } from '../updates/updater.ts' // TES-775
import { updaterStatus } from '../updater/client.ts'
import { MIN_SECRET_LENGTH } from '../updater/daemon.ts'
import { SepareError } from '../lib/errors.ts'
import { testEmail } from '../email/templates.ts'
import { emailDetails } from '../email/details.ts' // 2026-12-01
import { fileMoveReport, fileMoveCheck } from '../media/follow-jobs.ts' // TES-509
import { search } from '../search/service.ts' // TES-432
import { readDatasetSizes, estimateHeap, heapAdvice, heapLimitFromNodeOptions, type LimitSource } from './heap-estimate.ts' // TES-570

import { AREA_TITLES, CHECKS, DOCTOR_AREAS, backupsScreenLabel, describeCheck, isCheckId, type CheckResult, type CheckStatus, type DoctorArea } from './doctor-checks.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash
// The shape of a check and the list of checks live in ./doctor-checks.ts (shared with the HTTP answer, MCP and the Studio).
export { DOCTOR_CHECKS, DOCTOR_AREAS, type CheckResult, type CheckStatus, type DoctorArea } from './doctor-checks.ts'

export interface DoctorReport {
  ok: boolean
  version: string
  where: 'cli' | 'server'
  generatedAt: string
  summary: Record<CheckStatus, number>
  /** The areas of the checks, in display order, with their titles. */
  areas: { id: DoctorArea; title: string }[]
  checks: CheckResult[]
}
export interface DoctorOptions {
  /** A running server (GET /v1/instance/doctor, MCP) or an opened App (CLI with --live). Without it the checks read the configuration. */
  app?: App
  where?: 'cli' | 'server'
  env?: NodeJS.ProcessEnv
  cwd?: string
  /** No outbound network calls (no SMTP/API verification, no time server, no public URL fetch). */
  offline?: boolean
  /** Send a test email to this address (CLI --send-test). */
  sendTest?: string
  /** Run only these check ids. */
  only?: string[]
  /** Injected for tests. */
  fetch?: typeof fetch
  /** TES-417: DNS lookups of the project_hosts check (tests). */
  dns?: BaseDomainDeps
  /** TES-745: whether doctor runs in a container (default: /.dockerenv or /run/.containerenv exists; tests). */
  container?: boolean
  now?: () => number
}

/** TES-894: a check an optional module adds (`doctorChecks` in src/modules/); its title, area and docs are in ./doctor-checks.ts. */
export interface DoctorCheck {
  id: string
  /** Runs without a server too: `app` is absent in the CLI, `setting` reads a stored instance setting in both. */
  run(ctx: {
    app?: App
    env: NodeJS.ProcessEnv
    offline: boolean
    fetch?: typeof fetch
    now: () => number
    setting<T>(key: string): T | undefined
    add(status: CheckStatus, message: string, extra?: { hint?: string; details?: Record<string, unknown> }): void
  }): Promise<void> | void
}

const ROOT = resolve(import.meta.dirname, '../..')

// ------------------------------------------------------------------------------------------------ database probe

export interface DbProbe {
  kind: 'sqlite' | 'postgres'
  label: string
  /** Rows of a portable query (works on both). */
  all(sql: string, params?: unknown[]): Record<string, unknown>[]
  /** Postgres-only SQL (version(), SHOW …; $n parameters). */
  native?(sql: string, params?: unknown[]): Record<string, unknown>[]
  /** The checksum of the database's schema (src/store/schema-dump.ts), read-only. */
  checksum(): string
  close(): void
}

function serverProbe(app: App): DbProbe {
  const db = app.admin.db as unknown as { prepare(sql: string): { all(...a: unknown[]): unknown[] }; worker?: { call<T>(m: string, a: unknown[]): T } }
  const pg = app.database === 'postgres' ? (db as unknown as PgDatabase) : null
  return {
    kind: app.database,
    label: app.storageInfo?.database ?? 'SQLite',
    all: (sql, params = []) => db.prepare(sql).all(...params) as Record<string, unknown>[],
    native: pg ? (sql, params) => pg.native(sql, params) : undefined,
    checksum: () => schemaChecksum(schemaDump(app.admin.db)),
    close: () => {},
  }
}

/** Open the configured database without creating or migrating it. Null when a SQLite file does not exist yet. */
export function cliProbe(config: Config): DbProbe | null {
  if (config.databaseUrl) {
    const schema = config.databaseSchema?.replace('*', createHash('sha256').update(config.dataDir).digest('hex').slice(0, 12))
    const db = new PgDatabase(config.databaseUrl, { schema, timeoutMs: 10_000 })
    return {
      kind: 'postgres', label: `Postgres ${redactUrl(config.databaseUrl)}${schema ? ` (schema ${schema})` : ''}`,
      all: (sql, params = []) => db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[],
      native: (sql, params) => db.native(sql, params),
      checksum: () => schemaChecksum(schemaDump(db)),
      close: () => db.close(),
    }
  }
  const file = join(config.dataDir, 'separe.db')
  if (!existsSync(file)) return null
  const db = new DatabaseSync(file, { readOnly: true })
  return { kind: 'sqlite', label: `SQLite ${file}`, all: (sql, params = []) => db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[], checksum: () => schemaChecksum(schemaDump(db)), close: () => db.close() }
}

// ------------------------------------------------------------------------------------------------ helpers

/** Every name the server reads (src/config.ts), plus the ones Docker Compose, Caddy and the client CLI read from the same .env. */
const known = () => new Set<string>([...Object.keys(ENV), ...Object.keys(OTHER_ENV)])

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  return d[a.length][b.length]
}

const inContainer = () => existsSync('/.dockerenv') || existsSync('/run/.containerenv')

function nearestExisting(p: string): string {
  let d = resolve(p)
  while (!existsSync(d)) { const up = dirname(d); if (up === d) break; d = up }
  return d
}

/** Postgres older than this (server_version_num) gets a warning. */
export { PG_MIN_VERSION_NUM }

/** The server version, the connected role and database, and whether the role may create schemas in the database. */
export function postgresBasics(native: (sql: string) => Record<string, unknown>[]): { version: string; num: number; user: string; database: string; canCreate: boolean; canCreateTables: boolean; superuser: boolean; collation: string } {
  const num = Number(native('SHOW server_version_num')[0]?.server_version_num ?? 0)
  const version = String(native('SHOW server_version')[0]?.server_version ?? '')
  // canCreate: may create a schema in the database (needed only while the schema of SEPARE_DATABASE_SCHEMA does not exist).
  // TES-507, canCreateTables: may create tables in the connection's schema, which is what migrations need. A
  // least-privilege role owns its schema and has no CREATE on the database.
  const who = native("SELECT current_user AS u, current_database() AS d, has_database_privilege(current_user, current_database(), 'CREATE') AS can_create, COALESCE(has_schema_privilege(current_user, current_schema(), 'CREATE'), false) AS can_create_tables")[0] ?? {}
  // TES-507: least privilege and the collation (docs/self-hosting/storage.md#hardening-postgres-and-s3, #collation).
  const yes = (v: unknown) => v === true || v === 1 || v === 't'
  let superuser = false, collation = ''
  try { superuser = yes(native('SELECT rolsuper AS s FROM pg_roles WHERE rolname = current_user')[0]?.s) } catch { /* pg_roles hidden: not a superuser */ }
  try { collation = String(native('SELECT datcollate AS c FROM pg_database WHERE datname = current_database()')[0]?.c ?? '') } catch { /* unknown */ }
  return { version, num, user: String(who.u ?? ''), database: String(who.d ?? ''), canCreate: yes(who.can_create), canCreateTables: yes(who.can_create_tables), superuser, collation }
}

/**
 * TES-508: a database with a language collation works, but text comparisons (ids, timestamps) are slower. Nothing is
 * broken, so the `postgres` check stays ok: its message names the collation and where the guide to change it is.
 */
export function collationAdvice(collation: string): { note: string; hint: string } | null {
  if (!collation || ['C', 'POSIX', 'C.UTF-8', 'C.utf8'].includes(collation)) return null
  const guide = 'docs/self-hosting/storage.md#move-an-existing-database-to-c'
  return { note: `, collation ${collation} (C is faster: ${guide})`, hint: `Optional: move the database to the C collation for faster id and timestamp comparisons (a dump and a restore): ${guide}` }
}

/** A connection pooler in transaction mode (PgBouncer, Supabase, Neon) breaks LISTEN; spotted by its port or host name. */
export function looksLikePooler(u: URL): boolean {
  return u.port === '6432' || u.port === '6543' || /pooler|pgbouncer/i.test(u.hostname)
}

/** "1 project", "3 projects" (messages read as sentences, never "project(s)"). */
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const gib = (n: number) => `${(n / 1024 ** 3).toFixed(n < 10 * 1024 ** 3 ? 1 : 0)} GB`

// TES-316 (C8): the probes `separe init` runs before it writes .env are these, so init and doctor test the same way.

/** The S3 target doctor and `separe init` test: path-style addressing for a host without a dot, as the server does. */
export function s3Target(cfg: S3BlobConfig): S3Target {
  let host = ''
  try { host = cfg.endpoint ? new URL(cfg.endpoint).hostname : '' } catch { /* reported by S3Target */ }
  const forcePathStyle = cfg.forcePathStyle ?? (host && !host.includes('.') ? true : undefined)
  return new S3Target({ endpoint: cfg.endpoint, region: cfg.region, bucket: cfg.bucket, prefix: cfg.prefix, forcePathStyle }, { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, sessionToken: cfg.sessionToken })
}

function semverGt(a: string, b: string): boolean {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((x) => Number(x) || 0), pb = b.replace(/^v/, '').split(/[.-]/).map((x) => Number(x) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

/** Verify the email transport's connection or credentials without sending anything. */
export async function verifyMailer(mailer: Mailer, f: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  const t = mailer.transport as unknown as { name: string; options?: Parameters<typeof smtpVerify>[0]; apiKey?: string; baseUrl?: string; token?: string }
  try {
    if (t.name === 'smtp' && t.options) {
      const r = await smtpVerify({ ...t.options, timeoutMs: 8000 })
      return { ok: true, message: `Connected to ${t.options.host}:${t.options.port ?? ''}${r.encrypted ? ' with TLS' : ' without TLS'}${r.auth ? `, logged in (${r.auth})` : ''}` }
    }
    if (t.name === 'resend') {
      const res = await f(`${t.baseUrl}/domains`, { headers: { authorization: `Bearer ${t.apiKey}` }, signal: AbortSignal.timeout(8000) })
      const body = await res.text()
      if (res.ok) return { ok: true, message: 'Resend accepted the API key' }
      if (res.status === 401 && /restricted/i.test(body)) return { ok: true, message: 'Resend accepted the API key (a sending-only key)' }
      return { ok: false, message: `Resend answered ${res.status}: ${body.slice(0, 160)}` }
    }
    if (t.name === 'postmark') {
      const res = await f(`${t.baseUrl}/server`, { headers: { 'x-postmark-server-token': String(t.token), accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
      return res.ok ? { ok: true, message: 'Postmark accepted the server token' } : { ok: false, message: `Postmark answered ${res.status}: ${(await res.text()).slice(0, 160)}` }
    }
    return { ok: true, message: `The ${t.name} transport needs no connection` }
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
}


// ------------------------------------------------------------------------------------------------ the checks

export async function runDoctor(opts: DoctorOptions = {}): Promise<DoctorReport> {
  const env = opts.env ?? processEnvironment()
  const cwd = opts.cwd ?? process.cwd()
  const f = opts.fetch ?? fetch
  const now = opts.now ?? Date.now
  const where = opts.where ?? (opts.app ? 'server' : 'cli')
  const checks: CheckResult[] = []
  const want = (id: string) => !opts.only?.length || opts.only.includes(id)
  const add = (id: string, status: CheckStatus, message: string, extra: { hint?: string; details?: Record<string, unknown>; ms?: number } = {}) => {
    if (want(id)) checks.push({ id, title: isCheckId(id) ? CHECKS[id].title : id, status, message, ...extra })
  }
  const timed = async (id: string, fn: () => Promise<void> | void) => {
    if (!want(id)) return
    const t0 = performance.now(), before = checks.length
    try { await fn() } catch (e) { add(id, 'fail', (e as Error).message, { hint: (e as { hint?: string }).hint }) }
    for (const c of checks.slice(before)) c.ms ??= Math.round(performance.now() - t0)
  }

  // node
  const major = Number(process.versions.node.split('.')[0])
  add('node', major >= 24 ? 'ok' : 'fail', `Node.js ${process.versions.node}`, major >= 24 ? {} : { hint: 'Separe needs Node.js 24 or newer (it runs TypeScript directly): https://nodejs.org' })

  // config
  let config: Config | null = opts.app?.config ?? null
  if (!config) {
    try { config = loadConfig({}, env) } catch (e) {
      add('config', 'fail', (e as Error).message, { hint: (e as { hint?: string }).hint ?? 'Fix the variable in .env (docs/reference/configuration.md)' })
    }
  }
  // TES-396: without SEPARE_PUBLIC_URL the address is the stored setting (Server admin › Site address); the CLI reads it too.
  let addressSource = table.raw('SEPARE_PUBLIC_URL', env) ? 'SEPARE_PUBLIC_URL' : 'default'
  if (config && opts.app) addressSource = table.raw('SEPARE_PUBLIC_URL', env) ? 'SEPARE_PUBLIC_URL' : readSiteAddress(opts.app.admin.db) ? 'setting' : 'default'
  else if (config && !table.raw('SEPARE_PUBLIC_URL', env)) {
    try {
      const p = cliProbe(config)
      const url = p ? siteAddressFromRows((sql, params) => p.all(sql, params)) : undefined
      p?.close()
      if (url) { config = { ...config, publicUrl: url }; addressSource = 'setting' }
    } catch { /* no database yet */ }
  }
  // TES-746: the config file (SEPARE_CONFIG, else ./separe.config.*) loads as `serve` loads it; a file the server cannot
  // import fails this check instead of the start. With a running server it has loaded already.
  let configFile: { file: string; problem?: string; hint?: string } | undefined
  if (!opts.app && want('config')) {
    const { serverConfigPath, loadConfigFile } = await import('../plugins/config.ts')
    const file = serverConfigPath({ env, cwd })
    if (file) {
      configFile = { file }
      try { await loadConfigFile(file, { checkSchema: false }) } catch (e) { configFile.problem = (e as Error).message; configFile.hint = (e as { hint?: string }).hint }
    }
  }
  if (configFile?.problem && !config) add('config', 'fail', configFile.problem, { hint: configFile.hint })
  if (config && want('config')) {
    const problems: string[] = []
    let hint: string | undefined
    if (configFile?.problem) { problems.push(configFile.problem); hint = configFile.hint ?? `Fix ${configFile.file}, or point SEPARE_CONFIG at another file` }
    if (!/^https?:\/\//.test(config.publicUrl)) { problems.push(`SEPARE_PUBLIC_URL "${config.publicUrl}" is not an http(s) URL`); hint = 'Set SEPARE_PUBLIC_URL=https://cms.example.com (or http://localhost:4400 locally)' }
    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) { problems.push(`SEPARE_PORT "${table.raw('SEPARE_PORT', env) ?? table.raw('PORT', env)}" is not a port number`); hint ??= 'Set SEPARE_PORT to a number between 1 and 65535' }
    const media = mediaUrlProblem(config) // H (0.15)
    if (media) { problems.push(media); hint ??= 'Set SEPARE_MEDIA_URL to the origin of the media host, e.g. https://cdn.example.com (docs/self-hosting/performance-and-caching.md#media-cdn)' }
    const names = known()
    const unknown = Object.keys(env).filter((k) => k.startsWith('SEPARE_') && !names.has(k) && !/^SEPARE_(TEST|BENCH|E2E|DEV|GATES)_/.test(k))
    const suggestions = unknown.map((k) => {
      const best = [...names].map((n) => [n, distance(k, n)] as const).sort((a, b) => a[1] - b[1])[0]
      return best && best[1] <= 3 ? `${k} (did you mean ${best[0]}?)` : k
    })
    if (problems.length) add('config', 'fail', problems.join('; '), { hint })
    else if (suggestions.length) add('config', 'warn', `Unknown variables: ${suggestions.join(', ')}`, { hint: 'Fix the name or remove it; the full list is in docs/reference/configuration.md' })
    else add('config', 'ok', `${config.databaseUrl ? 'Postgres' : 'SQLite'}, public URL ${config.publicUrl} (${addressSource})${config.mediaUrl ? `, media on ${config.mediaUrl}` : ''}${configFile ? `, ${configFile.file.split(/[\\/]/).pop()} loads` : ''}`)
  }
  const publicUrl = config?.publicUrl ?? 'http://localhost:4400'
  const local = isLocalUrl(publicUrl)

  // env_file
  const envFile = envFilePath(env, cwd)
  if (want('env_file')) {
    if (!envFile || !existsSync(envFile)) add('env_file', 'skip', envFile ? `No ${envFile} (variables come from the environment)` : '.env loading is off (SEPARE_ENV_FILE=none)')
    else {
      const mode = parseInt(modeOf(envFile) || '0', 8)
      const detail = { path: envFile, mode: mode.toString(8) }
      if (mode & 0o004) add('env_file', 'fail', `${envFile} is readable by every user (mode ${mode.toString(8)})`, { hint: `chmod 600 ${envFile}`, details: detail })
      else if (mode & 0o070) add('env_file', 'warn', `${envFile} is readable by its group (mode ${mode.toString(8)})`, { hint: `chmod 600 ${envFile}`, details: detail })
      else add('env_file', 'ok', `${envFile} (mode ${mode.toString(8)})`, { details: detail })
    }
  }

  // data_dir
  if (config && want('data_dir')) {
    const dir = config.dataDir
    if (!existsSync(dir)) add('data_dir', local ? 'ok' : 'warn', `${dir} does not exist yet; the server creates it on first start`, local ? {} : { hint: `mkdir -p ${dir} && chmod 700 ${dir}` })
    else {
      let writable = true
      try { accessSync(dir, constants.W_OK) } catch { writable = false }
      const mode = statSync(dir).mode & 0o777
      if (!writable) add('data_dir', 'fail', `${dir} is not writable by this user`, { hint: `chown -R $(whoami) ${dir}` })
      else if (mode & 0o002) add('data_dir', 'fail', `${dir} is writable by every user (mode ${mode.toString(8)})`, { hint: `chmod 700 ${dir}` })
      else if (mode & 0o007 && !local) add('data_dir', 'warn', `${dir} is readable by other users (mode ${mode.toString(8)}); it holds the database, uploads and keys`, { hint: `chmod 700 ${dir}` })
      else add('data_dir', 'ok', `${dir} (mode ${mode.toString(8)})`)
    }
  }

  // secret_key: the variable, or the key file the server generates next to the data (src/setup/secret-key.ts).
  if (want('secret_key')) {
    const key = table.secret('SEPARE_SECRET_KEY', env)
    const file = config ? secretKeyFile(config) : null
    const fileKey = file ? readSecretKeyFile(file) : null
    const fromFile = !!fileKey && (!key || key === fileKey)
    const envHint = `For production, set SEPARE_SECRET_KEY to the same value in the environment (\`cat ${file ?? '<data>/secret.key'}\`), keep a copy apart from the backups, then delete the file`
    if (fromFile) {
      add('secret_key', 'ok', `Generated key in ${file} (SEPARE_SECRET_KEY is not set). A backup of the data directory contains the key together with the data it protects`, { hint: envHint })
    } else if (!key) {
      add('secret_key', local ? 'ok' : 'warn', `SEPARE_SECRET_KEY is not set; the server generates ${file ?? 'secret.key in the data directory'} on first start`, { hint: envHint })
    } else {
      const a = assessSecret(key, { minLength: 32, minBits: 128 })
      if (a.strong) add('secret_key', 'ok', `Set (${key.length} characters, about ${a.bits} bits)`)
      else add('secret_key', local ? 'warn' : 'fail', `SEPARE_SECRET_KEY is weak: ${a.reasons.join(', ')}`, { hint: 'Use `openssl rand -base64 32`. Changing it makes stored credentials and 2FA secrets unreadable: re-enter them afterwards' })
    }
  }

  // database (+ users for setup_token, migrations, postgres, backups)
  let probe: DbProbe | null = null
  let users: number | null = null
  if (config) {
    // The probe also feeds later checks, so it opens even when `only` leaves the database check out (add() filters).
    const openDb = () => {
      const t0 = performance.now()
      try { probe = opts.app ? serverProbe(opts.app) : cliProbe(config!) } catch (e) {
        add('database', 'fail', (e as Error).message, { hint: (e as { hint?: string }).hint ?? 'Check SEPARE_DATABASE_URL' })
        return
      }
      if (!probe) { add('database', 'ok', `SQLite ${join(config!.dataDir, 'separe.db')} does not exist yet; it is created on first start`); return }
      const p = probe as DbProbe
      try {
        users = Number(p.all('SELECT COUNT(*) AS n FROM users')[0]?.n ?? 0)
        add('database', 'ok', `${p.label} reachable in ${Math.round((performance.now() - t0) * 10) / 10} ms`, { details: { kind: p.kind, users } })
      } catch (e) {
        const msg = (e as Error).message
        if (/no such table|does not exist/i.test(msg)) add('database', 'warn', `${p.label} is reachable but empty; the server creates its tables on first start`, { hint: 'Start the server once (separe serve)' })
        else add('database', 'fail', `${p.label}: ${msg}`, { hint: 'Check that the database is running and SEPARE_DATABASE_URL is right' })
      }
    }
    if (want('database')) await timed('database', openDb)
    else if (['setup_token', 'migrations', 'postgres', 'analytics', 'search', 'file_moves', 'data_integrity', 'clock', 'memory', 'backups', 'server_backups', 'rclone', 'project_email', 'single_sign_on', 'email', 'ai', 'project_hosts'].some(want)) openDb()
  }
  const db = probe as DbProbe | null
  /** One instance setting of the `meta` table (undefined without a database, before the first migration, or when unset). */
  const setting = <T,>(key: string): T | undefined => (db ? settingFromRows<T>((sql, params) => db.all(sql, params), key) : undefined)

  // setup_token
  if (want('setup_token')) {
    if (users === null) {
      const t = table.secret('SEPARE_SETUP_TOKEN', env)
      if (t && !assessSecret(t).strong) add('setup_token', local ? 'warn' : 'fail', `SEPARE_SETUP_TOKEN is weak: ${assessSecret(t).reasons.join(', ')}${local ? '' : '; the server refuses to start with it'}`, { hint: 'Unset it to get a generated token in the log, or use `openssl rand -base64 24`' })
      else add('setup_token', 'ok', t ? 'SEPARE_SETUP_TOKEN is strong' : 'A one-time token is generated and printed on first start')
    } else if (users > 0) add('setup_token', 'skip', `Not needed: the instance has ${users} user${users === 1 ? '' : 's'}`)
    else {
      const t = table.secret('SEPARE_SETUP_TOKEN', env)
      if (!t) add('setup_token', 'warn', 'No admin yet: the setup token is printed in the server log on start', { hint: `Open ${publicUrl}/admin/ and finish setup soon, or create the admin with \`separe init\`` })
      else {
        const a = assessSecret(t)
        if (a.strong) add('setup_token', 'warn', 'No admin yet; SEPARE_SETUP_TOKEN is strong', { hint: `Finish setup at ${publicUrl}/admin/ soon, then remove SEPARE_SETUP_TOKEN from .env` })
        else add('setup_token', local ? 'warn' : 'fail', `No admin yet and SEPARE_SETUP_TOKEN is weak (${a.reasons.join(', ')}): anyone who reaches the server first can take it over`, { hint: 'Use `openssl rand -base64 24` and finish setup now' })
      }
    }
  }

  // migrations
  if (want('migrations')) {
    if (!db) add('migrations', 'skip', config ? 'No database yet' : 'No configuration')
    else {
      try {
        // 0.84 (W-H): the runner's own status, squash stamps included (separe-server database status prints it in full).
        const rows = db.all('SELECT name, applied_at FROM _migrations_applied').map((r) => ({ name: String(r.name), applied_at: r.applied_at === null ? null : String(r.applied_at) }))
        const s = migrationStatus(rows, migrationsDir(db.kind === 'postgres' ? 'postgres' : 'sqlite'), db.kind === 'postgres' ? 'postgres' : 'sqlite', () => db.checksum())
        const details = { applied: s.applied.map((a) => a.name), pending: s.pending, squashes: s.squashes, unknown: s.unknown, baseline: s.baseline }
        const stamp = s.squashes.length ? `; stamped to the squashed baseline of ${s.squashes.map((q) => q.version).join(', ')} on the next start` : ''
        if (s.unknown.length) add('migrations', 'fail', `The database records ${count(s.unknown.length, 'migration')} this version does not have (${s.unknown.slice(0, 3).join(', ')}): it was made by Separe 0.68 or older, by a newer release, or by a build that is not a release`, { hint: 'The server does not start on it (database_schema_unknown). A database of a newer Separe: upgrade Separe to that release. A database of 0.68 or older: move it away and start again, then seed or import your content. `separe-server database status` lists them', details })
        else if (s.baseline === 'differs') add('migrations', 'fail', 'The database records only 000_baseline.sql, but its schema is not that baseline\'s: it was not made by a release, or it was changed outside the migrations', { hint: 'The server does not start on it (database_schema_unknown): start on a new database and import the content (export it with the version that made the database), or restore a server backup. `separe-server database status` shows the details', details })
        else if (s.state === 'unknown') add('migrations', 'fail', `The schema of the database is not the one its migrations describe, so it cannot be stamped to the squashed baseline of ${s.squashes[0]?.version}`, { hint: 'The server does not start on it (database_schema_unknown): it was changed outside the migrations. Restore a backup made by a release, or start on a new database and import your content. `separe-server database status` shows the details', details })
        // Pending is a warning, in the CLI and in Server admin › Health alike: the files are on disk (an upgrade without a
        // restart yet), and the server applies them when it starts. A failure is kept for what stops the start (above).
        else if (s.state === 'pending') {
          const n = s.pending.length
          const what = n ? `apply ${n} migration${n === 1 ? '' : 's'}: ${s.pending.slice(0, 5).join(', ')}${n > 5 ? ', …' : ''}` : `stamp the database to the squashed baseline of ${s.squashes.map((q) => q.version).join(', ')}`
          add('migrations', 'warn', `Restart the server to ${what}${n ? stamp : ''}`, { hint: 'Migrations run automatically when the server starts, each in its own transaction: restart it after an upgrade (for example sudo systemctl restart separe). `separe-server database status` lists them', details })
        }
        else {
          // TES-745: the words of `separe-server database status` ("Up to date: the baseline of 0.251.0").
          add('migrations', 'ok', `Up to date: ${describeApplied(s.applied.map((a) => a.name))}`, { details })
        }
      } catch {
        add('migrations', 'warn', 'No migrations recorded yet', { hint: 'Start the server once (separe serve)' })
      }
    }
  }

  // postgres
  if (want('postgres')) {
    if (!config?.databaseUrl) add('postgres', 'skip', 'Not using Postgres')
    else {
      const issues: string[] = []
      let hint: string | undefined
      let u: URL | null = null
      try { u = new URL(config.databaseUrl) } catch { /* reported by config */ }
      const host = u?.hostname ?? ''
      if (u && looksLikePooler(u)) {
        issues.push(`${host}:${u.port || 5432} looks like a connection pooler; in transaction mode LISTEN does not work, so changes made by other processes are not seen`)
        hint = 'Point SEPARE_DATABASE_URL at the database directly (or a session-mode pooler): docs/self-hosting/storage.md'
      }
      const sslmode = u?.searchParams.get('sslmode')
      const privateHost = isLoopbackHost(host) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || !host.includes('.')
      // TES-529: SEPARE_DATABASE_CA turns on verified TLS unless the URL says disable or no-verify (src/store/postgres/connection.ts).
      let ca: string | undefined, caProblem: string | undefined
      try { ca = databaseCa(env) } catch (e) { caProblem = (e as Error).message }
      if (caProblem) { issues.push(caProblem); hint ??= 'Paste the whole PEM certificate into SEPARE_DATABASE_CA, or unset it' }
      const tls = ['require', 'verify-ca', 'verify-full'].includes(sslmode ?? '') || (!!ca && !['disable', 'no-verify'].includes(sslmode ?? ''))
      if (u && !privateHost && !tls) { issues.push('the connection to a remote host is not required to use TLS'); hint ??= 'Add ?sslmode=require (or verify-full) to SEPARE_DATABASE_URL' }
      let version = '', note = '', superuser: boolean | undefined, collation: string | undefined, collationHint: string | undefined
      if (db?.native) {
        try {
          const pg = postgresBasics(db.native)
          version = pg.version
          if (pg.num && pg.num < PG_MIN_VERSION_NUM) { issues.push(`Postgres ${version} is older than 14`); hint ??= 'Upgrade to Postgres 14 or newer (16 or 17 recommended)' }
          if (!pg.canCreateTables) { issues.push(`the role "${pg.user}" cannot create tables in its schema, so migrations will fail`); hint ??= 'Make the role the owner of the schema (ALTER SCHEMA <schema> OWNER TO <role>), or GRANT CREATE, USAGE ON SCHEMA <schema> TO <role>: docs/self-hosting/storage.md#postgres-role' }
          superuser = pg.superuser; collation = pg.collation
          // A superuser on a database server others can reach is a finding; on the bundled Compose Postgres (a private
          // network, a database only Separe uses) it is what the image creates, so it is only mentioned.
          if (pg.superuser && !privateHost) { issues.push(`the role "${pg.user}" is a superuser; Separe needs none of its rights`); hint ??= 'Create a role that only owns Separe\'s schema: docs/self-hosting/storage.md#postgres-role' }
          else if (pg.superuser) note = `, role "${pg.user}" is a superuser (use a least-privilege role on a shared server)`
          const c = collationAdvice(pg.collation)
          if (c) { note += c.note; collationHint = c.hint }
        } catch (e) { issues.push((e as Error).message) }
      }
      add('postgres', issues.length ? 'warn' : 'ok', issues.length ? issues.join('; ') : `Postgres ${version || '(version unknown)'}${sslmode ? `, sslmode=${sslmode}` : ''}${ca ? ', CA from SEPARE_DATABASE_CA' : ''}${note}`, { hint: hint ?? collationHint, details: { host, version, ...(superuser === undefined ? {} : { superuser, collation }) } })
    }
  }

  // analytics (TES-995): loaded here, as the checks of the modules.
  if (config && want('analytics')) await timed('analytics', async () => (await import('./doctor-analytics.ts')).checkAnalytics({ app: opts.app, config: config!, offline: !!opts.offline, setting, add: (...a) => add('analytics', ...a) }))

  // search (TES-432): Postgres keeps typo tolerance and words inside words in pg_trgm, which the server creates when it may.
  if (want('search')) {
    const degradedHint = 'As a superuser, run CREATE EXTENSION pg_trgm SCHEMA public; in the database of SEPARE_DATABASE_URL (or install the Postgres contrib package), then restart the server: docs/guides/search.md#postgres'
    if (opts.app) {
      const f = search(opts.app).engine.features()
      if (f.degraded) add('search', 'warn', `Full-text search runs without pg_trgm: typos are corrected only from words with the same first letters, and words inside words are not found (${f.degraded})`, { hint: degradedHint, details: { ...f } })
      else add('search', 'ok', f.stemming === 'per-language' ? 'Postgres full-text search with pg_trgm (stemming per language, typo tolerance, words inside words)' : 'SQLite FTS5 (bm25 ranking, English stems, typo tolerance, words inside words)', { details: { ...f } })
    } else if (!db) add('search', 'skip', config ? 'No database yet' : 'No configuration')
    else if (db.kind === 'postgres' && db.native) {
      try {
        const installed = db.native("SELECT 1 AS one FROM pg_extension WHERE extname = 'pg_trgm'").length > 0
        const available = db.native("SELECT 1 AS one FROM pg_available_extensions WHERE name = 'pg_trgm'").length > 0
        if (installed) add('search', 'ok', 'Postgres full-text search with pg_trgm')
        else if (available) add('search', 'ok', 'pg_trgm is available: the server creates it on start (the role needs CREATE on the database, else run it as a superuser)', { hint: degradedHint })
        else add('search', 'warn', 'pg_trgm is not installed on the Postgres server: typos are corrected only from words with the same first letters, and words inside words are not found', { hint: degradedHint })
      } catch (e) { add('search', 'warn', `pg_trgm could not be checked: ${(e as Error).message}`, { hint: degradedHint }) }
    } else add('search', 'ok', 'SQLite FTS5 (bm25 ranking, English stems, typo tolerance, words inside words)')
  }

  // media
  if (config && want('media')) {
    await timed('media', async () => {
      if (!config!.s3) {
        const dir = join(config!.dataDir, 'blobs')
        add('media', 'ok', `Local files in ${dir}`)
        return
      }
      if (opts.offline) { add('media', 'skip', `${describeS3(config!.s3)} (not tested: offline)`); return }
      const blobs = opts.app?.blobs
      const target = blobs instanceof S3BlobStorage ? blobs.s3 : s3Target(config!.s3)
      const r = await target.test()
      add('media', r.ok ? 'ok' : 'fail', `${describeS3(config!.s3)}: ${r.message}`, r.ok ? { ms: r.ms } : { hint: 'Check the bucket, the endpoint host and ?pathStyle=1 in SEPARE_S3_URL, and the key\'s permissions (put, get, list, delete)', ms: r.ms })
    })
  }

  // file_moves (TES-509): files that have not followed their document's visibility (src/media/follow.ts)
  if (want('file_moves')) {
    if (!db) add('file_moves', 'skip', config ? 'No database yet' : 'No configuration')
    else {
      try {
        const r = fileMoveCheck(fileMoveReport((sql, params) => db.all(sql, params)), now())
        add('file_moves', r.status, r.message, { hint: r.hint, details: r.details })
      } catch (e) {
        if (/no such table|does not exist/i.test((e as Error).message)) add('file_moves', 'skip', 'The database has no file moves yet (the server creates the table on start)')
        else add('file_moves', 'warn', `The waiting file moves could not be read: ${(e as Error).message}`, { hint: 'Check the database (separe doctor --only database,migrations)' })
      }
    }
  }

  // data_integrity (TES-514): stored documents that hold data their project's schema does not describe. Read-only.
  // A running server answers from its own state. The CLI opens the data in-process for this one check, and only when
  // the database exists and has no pending migration, so the check itself never creates or migrates anything.
  if (want('data_integrity')) {
    await timed('data_integrity', async () => {
      let app: App | undefined = opts.app
      let opened: App | null = null
      if (!app) {
        if (!db || !config) { add('data_integrity', 'skip', config ? 'No database yet' : 'No configuration'); return }
        try {
          const rows = db.all('SELECT name FROM _migrations_applied').map((r) => ({ name: String(r.name) }))
          if (migrationStatus(rows, migrationsDir(db.kind === 'postgres' ? 'postgres' : 'sqlite'), db.kind === 'postgres' ? 'postgres' : 'sqlite').state !== 'current') { add('data_integrity', 'skip', 'Not checked: the database has pending migrations (they run when the server starts)'); return }
          const { App: AppClass } = await import('../server/context.ts')
          app = opened = new AppClass(config)
        } catch (e) {
          add('data_integrity', 'skip', `Not checked: ${(e as Error).message}`, { hint: 'Check one project: `separe-server api GET /p/<project>/v1/data/integrity/<dataset>`' }); return
        }
      }
      try {
        const { integritySummary } = await import('../content/integrity.ts')
        const projects = app.admin.listProjects()
        if (!projects.length) { add('data_integrity', 'skip', 'No projects yet'); return }
        const found: { id: string; name: string; dataset: string; scanned: number; affected: number; issues: number; kinds: Record<string, number | undefined>; serious: number }[] = []
        let scanned = 0
        for (const p of projects) {
          let project
          try { project = app.project(p.id) } catch { continue }
          for (const d of integritySummary(app.content, project)) {
            scanned += d.scanned
            if (d.affected) found.push({ id: p.id, name: p.name, dataset: d.dataset, scanned: d.scanned, affected: d.affected, issues: d.issues, kinds: d.kinds, serious: d.severities.error + d.severities.warning })
          }
        }
        const serious = found.filter((x) => x.serious)
        const details = { projects: found.slice(0, 50).map(({ serious: _serious, ...x }) => x) }
        // "unknown_field 3" reads as "3 unknown fields".
        const kindsText = (k: Record<string, number | undefined>) => Object.entries(k).filter(([, n]) => n).map(([name, n]) => count(n!, name.replace(/_/g, ' '))).join(', ')
        if (!serious.length) {
          const weak = found.reduce((n, x) => n + x.issues, 0)
          add('data_integrity', 'ok', `${count(scanned, 'stored document version')} in ${count(projects.length, 'project')} match their schema${found.length ? ` (${count(weak, 'weak reference')} to missing documents)` : ''}`, found.length ? { details } : {})
          return
        }
        const first = serious[0]
        const total = serious.reduce((n, x) => n + x.affected, 0)
        const also = serious.length > 1 ? `; also ${serious.slice(1, 4).map((x) => `${x.name} (${x.dataset}): ${x.affected}`).join(', ')}${serious.length > 4 ? ', …' : ''}` : ''
        add('data_integrity', 'warn', `${count(total, 'stored document version')} ${total === 1 ? 'holds' : 'hold'} data their schema does not describe: ${first.name} (${first.dataset}): ${first.affected} (${kindsText(first.kinds)})${also}`, {
          hint: `Nothing is lost and nothing is removed on its own. Review them in Schema › Data check of the project (or \`separe-server api GET /p/${first.id}/v1/data/integrity/<dataset>\`), then clean up what is not needed (POST …/clean with "dryRun": true first)`, details })
      } finally {
        try { opened?.admin.db.close() } catch { /* already closed */ }
      }
    })
  }

  // single_sign_on (TES-582): the stored client secret opens and the provider answers, for every connection that is on.
  if (want('single_sign_on')) {
    await timed('single_sign_on', async () => {
      if (!db || users === null) { add('single_sign_on', 'skip', 'No database yet'); return }
      let rows: { name: string; slug: string; required: boolean; live: { issuer: string; clientSecret: string } }[]
      try {
        rows = db.all('SELECT o.name, o.slug, c.live, c.required FROM sso_connections c JOIN organizations o ON o.id = c.organization_id WHERE c.enabled = 1 AND c.live IS NOT NULL ORDER BY o.name')
          .map((r) => ({ name: String(r.name), slug: String(r.slug), required: !!Number(r.required), live: JSON.parse(String(r.live)) }))
      } catch (e) { add('single_sign_on', 'skip', `Cannot read the connections: ${(e as Error).message}`, { hint: 'Start the server once so its migrations run' }); return }
      if (!rows.length) { add('single_sign_on', 'skip', 'No organization uses single sign-on'); return }
      const checked = await Promise.all(rows.map(async (r) => {
        let problem: string | null = null
        try { decryptSecret(r.live.clientSecret) } catch { problem = 'the stored client secret cannot be opened with the current secret key' }
        if (!problem && !opts.offline) {
          const url = `${r.live.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`
          try {
            const res = await (opts.fetch ? opts.fetch(url, { redirect: 'manual' }) : guardedFetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }, { allowPrivate: allowPrivateNetwork(publicUrl), denyLinkLocal: true }))
            void res.body?.cancel()
            if (res.status !== 200) problem = `the provider ${r.live.issuer} answers ${res.status}`
          } catch (e) { problem = (e as { code?: unknown }).code === 'private_address' ? `the provider ${r.live.issuer} has an address that Separe never connects to` : `the provider ${r.live.issuer} does not answer` }
        }
        return { ...r, problem }
      }))
      const bad = checked.filter((r) => r.problem)
      const details = { organizations: checked.map((r) => ({ name: r.name, slug: r.slug, required: r.required, issuer: r.live.issuer, problem: r.problem })) }
      if (!bad.length) { add('single_sign_on', 'ok', `${count(checked.length, 'organization')}: ${opts.offline ? 'the stored secrets open (the providers were not asked: offline)' : 'the providers answer'}`, { details }); return }
      const first = bad.find((r) => r.required) ?? bad[0]
      add('single_sign_on', bad.some((r) => r.required) ? 'fail' : 'warn', `${first.name}: ${first.problem}${first.required ? ', and it requires single sign-on' : ''}${bad.length > 1 ? `; also ${bad.filter((r) => r !== first).slice(0, 3).map((r) => r.name).join(', ')}` : ''}`,
        { details, hint: `Enter the client secret again, or check the issuer, in Organization settings › Single sign-on. If nobody gets in: \`separe-server organizations sso off ${first.slug}\`` })
    })
  }

  // email
  let mailer: Mailer | null = opts.app?.identity.mailer ?? null
  if (want('email') || want('email_send') || want('project_email')) {
    // The server defaults to the dev inbox on a loopback URL (src/server/context.ts); so does doctor.
    if (!mailer) {
      try {
        mailer = defaultMailer({ dev: local })
        // 0.19 (WS-Q): the transport saved in Server admin › Email decides.
        if (db) {
          const v = setting<{ settings?: unknown; secrets?: StoredSecrets }>('instance.email')
          if (v) {
            const s = withInstanceDefaults(v.settings)
            mailer = new Mailer(buildTransport(s, plainSecrets(v.secrets ?? {})), senderOf(s))
          }
        }
      } catch (e) { add('email', 'fail', (e as Error).message, { hint: (e as { hint?: string }).hint ?? 'Fix the transport in Server admin › Email (docs/self-hosting/email.md)' }) }
    }
  }
  if (mailer) {
    const m = mailer
    await timed('email', async () => {
      const name = m.transport.name
      if (name === 'log' || name === 'memory' || name === 'capture') {
        const where = name === 'log' ? 'printed to the server log' : name === 'capture' ? 'kept in the dev inbox (Insights › Email log)' : 'kept in memory'
        add('email', local ? 'ok' : 'warn', `Emails are ${where}, not sent${local ? ' (fine for local development)' : ': invitations and password resets never arrive'}`, local ? {} : { hint: 'Configure email in Server admin › Email (docs/self-hosting/email.md)' })
        return
      }
      if (opts.offline) { add('email', 'skip', `${name} from ${m.from} (not verified: offline)`); return }
      const r = await verifyMailer(m, f)
      add('email', r.ok ? 'ok' : 'fail', `${name} from ${m.from}: ${r.message}`, r.ok ? {} : { hint: 'Check the host, port, credentials and TLS settings; `separe doctor --send-test you@example.com` sends a real message' })
    })
    if (opts.sendTest && want('email_send')) {
      await timed('email_send', async () => {
        const r = await m.send({ ...testEmail({ to: [opts.sendTest!], project: null, provider: m.transport.name, publicUrl,
          details: emailDetails({ by: 'separe-server doctor --send-test', more: [{ label: 'Transport', value: m.transport.name }, { label: 'Sender', value: m.from }], server: publicUrl }) }), to: opts.sendTest! })
        add('email_send', r.ok ? 'ok' : 'fail', r.ok ? `Sent to ${opts.sendTest}${m.delivers ? '' : ` (the ${m.transport.name} transport does not deliver)`}` : `Could not send to ${opts.sendTest}: ${r.error}`, r.ok ? {} : { hint: 'See the email check above' })
      })
    }
  }

  // project_email (TES-298): each project's own email settings and the outcome of its last email.
  if (want('project_email')) {
    await timed('project_email', () => {
      if (!db || users === null) { add('project_email', 'skip', 'No database yet'); return }
      if (!mailer) { add('project_email', 'skip', 'The instance transport is not configured (see the email check)'); return }
      let projects: { id: string; name: string }[]
      try { projects = db.all('SELECT id, name FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL ORDER BY created_at').map((r) => ({ id: String(r.id), name: String(r.name) })) } catch (e) {
        add('project_email', 'skip', `Cannot read projects: ${(e as Error).message}`); return
      }
      if (!projects.length) { add('project_email', 'skip', 'No projects yet'); return }
      const since = new Date(now() - 864e5).toISOString()
      const inst = { transport: mailer.transport.name, from: mailer.from }
      const orgLocked = setting<boolean>(ORGANIZATION_TRANSPORTS_KEY) === false // TES-655: Server admin › Email
      let statuses: { id: string; name: string; s: EmailDeliveryStatus }[]
      try {
        statuses = projects.map((p) => {
          if (opts.app) return { ...p, s: opts.app.email.deliveryStatus(p.id) }
          const row = db.all('SELECT settings, secrets, updated_at FROM email_settings WHERE project_id = ?', [p.id])[0]
          const parse = (v: unknown) => { try { return typeof v === 'string' && v ? JSON.parse(v) : null } catch { return null } }
          // TES-345: "inherit" means the organization's transport when the organization has one (0.22, TES-333), as in
          // EmailService.inheritance; the server's otherwise.
          const org = orgLocked ? undefined : (() => { try {
            return db.all(`SELECT o.name, e.settings FROM projects p JOIN organization_email e ON e.organization_id = p.organization_id
              JOIN organizations o ON o.id = p.organization_id WHERE p.id = ?`, [p.id])[0]
          } catch { return undefined } })()
          const os = org && withInstanceDefaults(parse(org.settings), 'smtp')
          return { ...p, s: emailDeliveryStatus({
            settings: parse(row?.settings), secretKeys: Object.keys(parse(row?.secrets) ?? {}), settingsUpdatedAt: row ? String(row.updated_at) : null, instance: inst,
            ...(os ? { inheritsFrom: { transport: os.kind, from: senderOf(os), label: `organization ${String(org!.name)}` } } : {}),
            last: outcomeFromRow(db.all(LAST_OUTCOME_SQL, [p.id])[0]), failed24h: Number(db.all(FAILED_SINCE_SQL, [p.id, since])[0]?.n ?? 0),
          }) }
        })
      } catch (e) { add('project_email', 'skip', `Cannot read the email settings: ${(e as Error).message}`, { hint: 'Start the server once so its migrations run' }); return }
      const details = { projects: statuses.map(({ id, name, s }) => ({ id, name, mode: s.mode, provider: s.provider, inherited: s.inherited, sandbox: s.sandbox, last: s.last && { status: s.last.status, at: s.last.at, error: s.last.error?.message ?? null }, failed24h: s.failed24h, message: s.message })) }
      const broken = statuses.filter((x) => x.s.mode === 'failing' || x.s.mode === 'not_configured')
      const offServer = statuses.filter((x) => !x.s.delivers && x.s.mode !== 'not_configured')
      const sandboxed = statuses.filter((x) => x.s.mode === 'sandbox')
      const delivering = statuses.filter((x) => x.s.ok)
      const names = (xs: { name: string }[]) => `${xs.slice(0, 3).map((x) => `"${x.name}"`).join(', ')}${xs.length > 3 ? ` and ${xs.length - 3} more` : ''}`
      if (broken.length) {
        const first = broken[0]
        add('project_email', 'warn', `${broken.length} of ${count(statuses.length, 'project')} cannot send email. ${first.name}: ${first.s.message}${broken.length > 1 ? `; also ${names(broken.slice(1))}` : ''}`, { hint: first.s.hint ?? 'Open Settings › Email › Delivery of the project', details })
        return
      }
      const parts = [
        delivering.length && `${delivering.length} deliver${delivering.length === 1 ? 's' : ''} (${[...new Set(delivering.map((x) => providerName(x.s.provider)))].join(', ')})`,
        sandboxed.length && `${sandboxed.length} in sandbox mode`,
        offServer.length && `${offServer.length} keep${offServer.length === 1 ? 's' : ''} email on the server (${[...new Set(offServer.map((x) => providerName(x.s.provider)))].join(', ')})`,
      ].filter(Boolean)
      const warn = !local && offServer.length > 0
      add('project_email', warn ? 'warn' : 'ok', `${count(statuses.length, 'project')}: ${parts.join(', ')}`, { details, ...(warn ? { hint: `Choose a provider in Settings › Email › Delivery of ${names(offServer)}, or configure the server transport` } : {}) })
    })
  }

  // the checks of the optional modules (TES-894). Loaded here: doctor also runs in the CLI, without a server.
  const { moduleDoctorChecks } = await import('../modules/index.ts')
  for (const check of moduleDoctorChecks()) await timed(check.id, () => check.run({ app: opts.app, env, offline: !!opts.offline, fetch: opts.fetch, now, setting, add: (...a) => add(check.id, ...a) }))

  // public_url (+ a time source for clock)
  let remoteDate: { source: string; ms: number } | null = null
  if (want('public_url') || want('clock')) {
    await timed('public_url', async () => {
      const problems: string[] = []
      let hint: string | undefined
      if (!local && !publicUrl.startsWith('https://')) { problems.push('the public URL is not https'); hint = 'Put a TLS reverse proxy in front (Caddy, nginx: `separe init --with caddy`) and set SEPARE_PUBLIC_URL=https://…' }
      // TES-745: a local address in a container (Docker on a computer, `docker compose exec separe separe-server doctor`)
      // is the host's: Compose publishes the container's port on 127.0.0.1:<SEPARE_HOST_PORT>. The server is reached in
      // the container on its own port, and the address is compared with the published port (a copy restored from
      // another install keeps that install's address).
      const docker = local && (opts.container ?? inContainer())
      const hostPort = docker ? String(env.SEPARE_HOST_PORT ?? '').trim() : ''
      if (docker && /^\d+$/.test(hostPort)) {
        const u = new URL(publicUrl)
        const urlPort = u.port || (u.protocol === 'https:' ? '443' : '80')
        if (urlPort !== hostPort) {
          const fix = `http://localhost:${hostPort}`
          add('public_url', 'warn', `${publicUrl} is not the address of this install: Docker publishes it on 127.0.0.1:${hostPort}. A copy restored from another install keeps that install's site address`, { hint: `Set the site address to ${fix}: Server admin › Site address, or docker compose exec separe separe-server instance address set ${fix}`, details: { publicUrl, hostPort: Number(hostPort) } })
          return
        }
      }
      if (opts.offline) { add('public_url', problems.length ? 'fail' : 'skip', problems.length ? `${publicUrl}: ${problems.join('; ')}` : `${publicUrl} (not fetched: offline)`, { hint }); return }
      if (docker) {
        const port = config?.port ?? 4400
        try {
          const r = await f(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(5000), redirect: 'manual' })
          let b: { version?: string; ok?: boolean } = {}
          try { b = await r.json() as typeof b } catch { /* not Separe */ }
          if (r.ok && b.ok === true) add('public_url', 'ok', `${publicUrl} is the address on this computer; the server answers in its container on port ${port} (Separe ${b.version ?? '?'})`)
          else add('public_url', 'warn', `The server in this container answered ${r.status} on port ${port}${b.ok === undefined ? ' (not a Separe server?)' : ''}`, { hint: 'docker compose logs separe shows why (in the install folder)' })
        } catch (e) {
          const msg = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message
          add('public_url', 'warn', `The server does not answer in this container on port ${port} (${msg})`, { hint: 'Start it in the install folder with docker compose up -d, then run docker compose exec separe separe-server doctor' })
        }
        return
      }
      let res: Response
      try { res = await f(`${publicUrl}/healthz`, { signal: AbortSignal.timeout(5000), redirect: 'manual' }) } catch (e) {
        const msg = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message
        if (where === 'cli' && local) add('public_url', problems.length ? 'fail' : 'warn', `${publicUrl} is not reachable (${msg}): is the server running?`, { hint: hint ?? 'Start it with `separe serve` (or `npm start`) and run doctor again' })
        else add('public_url', where === 'server' ? 'warn' : 'fail', `${publicUrl} is not reachable from ${where === 'server' ? 'the server itself' : 'here'} (${msg})`, { hint: hint ?? 'Check DNS, the reverse proxy and the firewall; SEPARE_PUBLIC_URL must be the address people and agents use' })
        return
      }
      const date = res.headers.get('date')
      if (date && !local) remoteDate = { source: new URL(publicUrl).host, ms: Date.parse(date) }
      let body: { version?: string; ok?: boolean } = {}
      try { body = await res.json() as typeof body } catch { /* not Separe */ }
      if (!res.ok || body.ok !== true) problems.push(`${publicUrl}/healthz answered ${res.status}${body.ok === undefined ? ' (not a Separe server?)' : ''}`)
      if (body.version && body.version !== VERSION) problems.push(`it runs Separe ${body.version}, this installation is ${VERSION}`)
      if (publicUrl.startsWith('https://') && !res.headers.get('strict-transport-security')) { problems.push('no Strict-Transport-Security header'); hint ??= 'Separe sends HSTS itself when the public URL is https: check that the proxy does not strip the header' }
      const fatal = problems.some((p) => p.startsWith('the public URL is not https') || p.includes('/healthz answered'))
      add('public_url', problems.length ? (fatal ? 'fail' : 'warn') : 'ok', problems.length ? `${publicUrl}: ${problems.join('; ')}` : `${publicUrl} answers (Separe ${body.version ?? '?'})${publicUrl.startsWith('https://') ? ' with HSTS' : ''}`, { hint })
    })
  }

  // project_hosts (TES-417): the base domain's wildcard DNS record, when project hosts are on.
  if (want('project_hosts')) {
    await timed('project_hosts', async () => {
      const source = 'Server admin › Site address'
      const base: string | undefined = opts.app ? opts.app.config.baseDomain : storedBaseDomainFrom(setting('instance.base_domain'))?.domain ?? undefined
      if (!base) { add('project_hosts', 'skip', 'Off: no base domain (Server admin › Site address)'); return }
      const problem = baseDomainProblem(base)
      if (problem) { add('project_hosts', 'fail', `${source}: ${problem}`, { hint: 'Use a domain such as api.example.com with a wildcard DNS record *.api.example.com' }); return }
      if (opts.offline) { add('project_hosts', 'skip', `https://<projectId>.${base} (${source}; DNS not checked: offline)`); return }
      const r = await checkBaseDomain(publicUrl, base, opts.dns)
      add('project_hosts', r.ok ? 'ok' : 'warn', `${r.message} (${source})`, { ...(r.hint ? { hint: r.hint } : {}), details: { domain: r.domain, probe: r.probe, a: r.a, aaaa: r.aaaa, matches: r.matches } })
    })
  }

  // clock
  if (want('clock')) {
    await timed('clock', async () => {
      let ref: { source: string; ms: number } | null = null
      if (db?.native) {
        try { const t0 = now(); const r = db.native('SELECT EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS ms')[0]; ref = { source: 'Postgres', ms: Number(r.ms) - (now() - t0) / 2 } } catch { /* ignore */ }
      }
      ref ??= remoteDate
      if (!ref && !opts.offline) {
        try { const res = await f('https://www.cloudflare.com/cdn-cgi/trace', { method: 'HEAD', signal: AbortSignal.timeout(3000) }); const d = res.headers.get('date'); if (d) ref = { source: 'cloudflare.com', ms: Date.parse(d) + 500 } } catch { /* offline */ }
      }
      if (!ref) { add('clock', 'skip', 'No time source to compare with (offline, no Postgres)', { hint: 'Keep NTP on (timedatectl set-ntp true)' }); return }
      const skew = Math.round((now() - ref.ms) / 1000)
      const abs = Math.abs(skew)
      if (abs > 60) add('clock', 'fail', `The clock is ${abs} s ${skew > 0 ? 'ahead of' : 'behind'} ${ref.source}: 2FA codes, signed URLs and schedules break`, { hint: 'Turn on time sync (timedatectl set-ntp true, or chrony)' })
      else if (abs > 5) add('clock', 'warn', `The clock is ${abs} s ${skew > 0 ? 'ahead of' : 'behind'} ${ref.source}`, { hint: 'Turn on time sync (timedatectl set-ntp true, or chrony)' })
      else add('clock', 'ok', `In sync with ${ref.source} (±${Math.max(abs, 1)} s)`)
    })
  }

  // disk
  if (config && want('disk')) {
    const dir = nearestExisting(config.dataDir)
    try {
      const s = statfsSync(dir)
      const free = Number(s.bavail) * Number(s.bsize), total = Number(s.blocks) * Number(s.bsize)
      const pct = total ? (free / total) * 100 : 100
      const details = { path: dir, freeBytes: free, totalBytes: total }
      if (free < 512 * 1024 ** 2 || pct < 2) add('disk', 'fail', `${gib(free)} free of ${gib(total)} (${pct.toFixed(1)}%) at ${dir}`, { hint: 'Free space now: uploads, snapshots and the database stop working when the disk is full', details })
      else if (free < 2 * 1024 ** 3 || pct < 10) add('disk', 'warn', `${gib(free)} free of ${gib(total)} (${pct.toFixed(1)}%) at ${dir}`, { hint: 'Free space or grow the volume; SEPARE_IMAGE_CACHE_MB caps the image cache', details })
      else add('disk', 'ok', `${gib(free)} free of ${gib(total)} (${pct.toFixed(0)}%)`, { details })
    } catch (e) { add('disk', 'skip', `Cannot read free space: ${(e as Error).message}`) }
  }

  // memory (TES-570): the heap the in-memory datasets need against the heap limit, from row counts and stored JSON
  // sizes (src/setup/heap-estimate.ts; no document is loaded). The running server compares with its own limit; the CLI
  // with the NODE_OPTIONS the server gets (the environment and .env), else Node's default on this machine.
  if (want('memory')) {
    if (!db || users === null) add('memory', 'skip', config ? 'No database yet' : 'No configuration')
    else {
      await timed('memory', () => {
        const d = db
        const sizes = readDatasetSizes(d.kind === 'postgres' && d.native ? { kind: 'postgres', query: (sql, params) => d.native!(sql, params) } : { kind: 'sqlite', query: (sql, params) => d.all(sql, params) })
        const fromOptions = opts.app ? null : heapLimitFromNodeOptions(env.NODE_OPTIONS)
        const source: LimitSource = opts.app ? 'server' : fromOptions ? 'node_options' : 'process'
        const e = estimateHeap(sizes, { limitBytes: fromOptions ?? undefined, queryCacheMb: table.num('SEPARE_QUERY_CACHE_MAX_MB', env) })
        const a = heapAdvice(e, source)
        const details = { estimateMb: e.estimateMb, limitMb: e.limitMb, limitSource: source, recommendMb: e.recommendMb, setting: a.setting, memoryMb: e.memoryMb, rows: e.rows, jsonMb: e.jsonMb, urls: e.urls, parts: e.parts,
          datasets: e.datasets.map((x) => ({ project: x.project, dataset: x.name, rows: x.rows, jsonMb: Math.ceil(x.jsonBytes / 1024 ** 2), urls: x.urls, heapMb: x.heapMb, sampled: x.sampled })) }
        add('memory', e.status, a.message, { ...(a.hint ? { hint: a.hint } : {}), details })
      })
    }
  }

  // backups
  if (want('backups')) {
    if (!db || users === null) add('backups', 'skip', 'No database yet')
    else {
      try {
        const d = db
        const list = (v: unknown): any[] => { try { const x = JSON.parse(String(v)); return Array.isArray(x) ? x : [] } catch { return [] } }
        const projects = d.all('SELECT id, name, organization_id FROM projects WHERE archived_at IS NULL AND deleted_at IS NULL ORDER BY created_at')
        // TES-925: an organization's backup policy covers its projects (but those left out); their own schedules wait meanwhile.
        const policies = (() => { try { return d.all('SELECT p.organization_id, o.name, p.targets, p.left_out FROM organization_backup_policies p JOIN organizations o ON o.id = p.organization_id WHERE p.enabled = 1') } catch { return [] } })() // older database
          .map((p) => ({ id: String(p.organization_id), name: String(p.name), local: list(p.targets).every((t) => t === 'local'), leftOut: new Set(list(p.left_out).map((x) => String(x?.projectId))) }))
        const byPolicy = new Set(projects.filter((p) => policies.some((o) => o.id === String(p.organization_id) && !o.leftOut.has(String(p.id)))).map((p) => String(p.id)))
        const policyFailures = byPolicy.size ? d.all(`SELECT project_id, last_error FROM organization_backup_state WHERE last_status = 'error' AND ${notInTrash()}`).filter((s) => byPolicy.has(String(s.project_id))) : []
        const onDiskOnly = policies.filter((p) => p.local && projects.some((x) => byPolicy.has(String(x.id)) && String(x.organization_id) === p.id))
        const schedules = d.all(`SELECT project_id, enabled, last_status, last_error FROM backup_schedules WHERE ${notInTrash()}`).filter((s) => !byPolicy.has(String(s.project_id)))
        if (!projects.length) add('backups', 'skip', 'No projects yet')
        else {
          const on = (s: Record<string, unknown>) => Number(s.enabled) === 1 || s.enabled === true
          const covered = new Set([...byPolicy, ...schedules.filter(on).map((s) => String(s.project_id))])
          const missing = projects.filter((p) => !covered.has(String(p.id)))
          // TES-820: the words of Server admin › Backups › Projects. A project whose schedules are all turned off is paused,
          // not unscheduled, and a turned-off schedule's old failure is not a failure now.
          const hasAny = new Set(schedules.map((s) => String(s.project_id)))
          const paused = missing.filter((p) => hasAny.has(String(p.id)))
          const none = missing.filter((p) => !hasAny.has(String(p.id)))
          const failing = schedules.filter((s) => on(s) && s.last_status && !['ok', 'success', 'succeeded', 'running'].includes(String(s.last_status)))
          // TES-791: the hint names the screen the Studio's button opens (backupsScreenLabel): one project's or Server admin's.
          const failedIn = [...new Set(failing.map((s) => String(s.project_id)))]
          if (policyFailures.length) add('backups', 'warn', `The organization's backup policy failed for ${count(policyFailures.length, 'project')} on the last run: ${String(policyFailures[0].last_error ?? '').slice(0, 120)}`, { hint: 'Check the targets in Organization › Settings › Backups, then choose Run now for the project' })
          else if (failing.length) add('backups', 'warn', `${count(failing.length, 'snapshot schedule')} failed on the last run: ${String(failing[0].last_error ?? failing[0].last_status).slice(0, 120)}`, { hint: `Check ${failedIn.length === 1 ? 'the schedule in' : 'the schedules in'} ${backupsScreenLabel(failedIn.length)}, or \`separe backup schedule list --project <id>\``, details: { projects: failedIn } })
          else if (missing.length) {
            const names = (list: typeof missing) => `${list.map((p) => `"${p.name}"`).slice(0, 4).join(', ')}${list.length > 4 ? ` and ${list.length - 4} more` : ''}`
            const message = [none.length ? `No snapshot schedule for ${names(none)}` : '', paused.length ? `${none.length ? 'schedules paused' : 'Snapshot schedules paused'} for ${names(paused)}` : ''].filter(Boolean).join('; ')
            add('backups', 'warn', message, { hint: `${paused.length && !none.length ? `Turn ${paused.length === 1 ? 'a schedule' : 'the schedules'} on again` : missing.length === 1 ? 'Add one' : 'Add one per project'} in ${backupsScreenLabel(missing.length)}, or \`separe backup schedule add --project <id> --name nightly --cron "0 3 * * *" --target <target>\` (docs/self-hosting/backups-and-migration.md)`, details: { projects: missing.map((p) => String(p.id)), paused: paused.map((p) => String(p.id)), names: Object.fromEntries(missing.map((p) => [String(p.id), String(p.name)])) } })
          }
          else if (onDiskOnly.length) add('backups', 'warn', `The backups of ${onDiskOnly.map((p) => `"${p.name}"`).slice(0, 4).join(', ')} are only on the server disk: a lost server or disk loses them too`, { hint: 'Add a target on another machine in Organization › Settings › Backups' })
          else add('backups', 'ok', byPolicy.size ? `Every project is backed up on a schedule (${byPolicy.size} by an organization's policy${schedules.length ? `, ${count(schedules.length, 'own schedule')}` : ''})` : `Every project has a snapshot schedule (${schedules.length})`)
        }
      } catch (e) { add('backups', 'skip', `Cannot read schedules: ${(e as Error).message}`) }
    }
  }

  // server_backups (TES-430): the age of the last server backup; TES-706: media in a bucket on this server need a copy elsewhere
  if (want('server_backups')) {
    if (!db || users === null) add('server_backups', 'skip', 'No database yet')
    else {
      try {
        {
          const settings = setting<{ frequency?: string } & MediaCopyInput['settings']>('instance.backups') ?? {}
          const frequency = settings.frequency ?? 'off'
          const hours = ({ hourly: 1, every6h: 6, every12h: 12, daily: 24, weekly: 168 } as Record<string, number>)[frequency]
          // TES-745: an archive restored from another server (notOnThisServer) is not a backup of this one.
          const own = `AND details NOT LIKE '%"notOnThisServer":true%'`
          const last = db.all(`SELECT started_at, status, error FROM backup_runs WHERE kind = 'server' AND status IN ('ok', 'error') ${own} ORDER BY started_at DESC LIMIT 1`)[0]
          const lastOk = db.all(`SELECT started_at FROM backup_runs WHERE kind = 'server' AND status = 'ok' ${own} ORDER BY started_at DESC LIMIT 1`)[0]
          const hint = 'Server admin › Services › Backups, or `separe-server backup server create` (docs/self-hosting/server-backups.md)'
          let r: { status: CheckStatus; message: string; hint?: string }
          if (!last && frequency === 'off') r = { status: 'skip', message: 'Server backups have no schedule (project snapshots are checked under Backups)', hint: 'Choose a frequency in Server admin › Services › Backups › Settings' }
          else if (!lastOk) r = { status: 'warn', message: last ? `No server backup has succeeded yet. The last one failed: ${String(last.error ?? '').slice(0, 120)}` : 'No server backup yet', hint }
          else {
            const ageH = (now() - Date.parse(String(lastOk.started_at))) / 36e5
            const age = ageH >= 48 ? `${Math.round(ageH / 24)} days` : `${Math.round(ageH)} hours`
            if (last && last.status === 'error') r = { status: 'warn', message: `The last server backup failed: ${String(last.error ?? '').slice(0, 120)}. The last good one is ${age} old`, hint }
            else if (hours && ageH > 2 * hours + 1) r = { status: 'warn', message: `The last server backup is ${age} old (schedule: ${frequency})`, hint: 'Check that the server runs and the schedule in Server admin › Services › Backups' }
            else if (!hours && ageH > 7 * 24) r = { status: 'warn', message: `The last server backup is ${age} old and no schedule is set`, hint: 'Choose a frequency in Server admin › Services › Backups › Settings' }
            else r = { status: 'ok', message: `Last server backup ${age} ago (schedule: ${frequency})` }
          }
          const blobs = opts.app?.blobs
          const media = mediaCopyWarning({ s3: blobs instanceof S3BlobStorage ? blobs.cfg : config?.s3, settings })
          if (media) {
            const more = r.status === 'warn'
            r = { status: 'warn', message: more ? `${r.message}. ${media.message}` : media.message, hint: more ? `${r.hint}. ${media.hint}` : `${media.hint} (Server admin › Services › Backups)` }
          }
          add('server_backups', r.status, r.message, { ...(r.hint ? { hint: r.hint } : {}), ...(media ? { details: { media: media.code } } : {}) })
        }
      } catch (e) { add('server_backups', 'skip', `Cannot read the server backups: ${(e as Error).message}`) }
    }
  }

  // studio
  // rclone (TES-442): the engine of the SFTP, FTP/FTPS and rclone targets. The Docker image ships it.
  if (want('rclone')) {
    await timed('rclone', async () => {
      const v = await rcloneVersion()
      const rcloneKinds = TARGET_KINDS.filter((k) => ['sftp', 'ftp', 'rclone'].includes(k.kind)).map((k) => k.kind)
      let used: string[] = []
      if (db && users !== null) {
        try {
          used = db.all(`SELECT DISTINCT kind FROM backup_targets WHERE kind IN (${rcloneKinds.map(() => '?').join(', ')})`, rcloneKinds).map((r) => String(r.kind))
          try { for (const r of db.all('SELECT DISTINCT kind FROM organization_backup_targets')) if (rcloneKinds.includes(String(r.kind) as typeof rcloneKinds[number]) && !used.includes(String(r.kind))) used.push(String(r.kind)) } catch { /* TES-925: older database */ }
          for (const t of setting<{ targets?: { kind?: string }[] }>('instance.backups')?.targets ?? []) if (t.kind && rcloneKinds.includes(t.kind) && !used.includes(t.kind)) used.push(t.kind)
        } catch { /* older database */ }
      }
      const hint = 'Install rclone (https://rclone.org/install/) and make sure it is on the PATH of the Separe process. The Docker image includes it'
      if (v) add('rclone', 'ok', `rclone ${v}${used.length ? ` (used by ${used.join(', ')} targets)` : ''}`, { details: { version: v, imageVersion: RCLONE_IMAGE_VERSION } })
      else if (used.length) add('rclone', 'fail', `rclone is not installed, but ${used.join(', ')} backup targets need it`, { hint })
      else add('rclone', 'skip', 'rclone is not installed (only SFTP, FTP/FTPS and rclone targets need it)', { hint })
    })
  }

  if (want('studio')) {
    const index = join(ROOT, 'admin', 'dist', 'index.html')
    add('studio', existsSync(index) ? 'ok' : 'warn', existsSync(index) ? `Built (${join('admin', 'dist')})` : 'The Studio is not built: /admin/ shows a hint page', existsSync(index) ? {} : { hint: 'npm run build:admin' })
  }

  // network
  if (config && want('network')) {
    const issues: string[] = []
    let hint: string | undefined
    const allInterfaces = config.host === '0.0.0.0' || config.host === '::'
    if (!local) {
      if (allInterfaces && !inContainer()) { issues.push(`the server listens on all interfaces (${config.host}:${config.port}), so it is reachable without the reverse proxy`); hint ??= `Set SEPARE_HOST=127.0.0.1, or block port ${config.port} in the firewall (ufw deny ${config.port})` }
      if (publicUrl.startsWith('https://') && !table.raw('SEPARE_TRUSTED_PROXIES', env)) { issues.push('behind a TLS proxy but SEPARE_TRUSTED_PROXIES is not set: rate limits, the firewall and logs see the proxy\'s address'); hint ??= 'Set SEPARE_TRUSTED_PROXIES=loopback (a proxy on this machine), private (Docker, a private network) or the proxy\'s address' }
    }
    // TES-464: entries that are not addresses, CIDR ranges, loopback or private are ignored.
    const badProxies = trustedProxies(table.raw('SEPARE_TRUSTED_PROXIES', env) ?? '').invalid
    if (badProxies.length) { issues.push(`SEPARE_TRUSTED_PROXIES ignores ${badProxies.join(', ')}`); hint ??= 'Use IP addresses, CIDR ranges (10.0.0.0/8), loopback or private, separated by commas' }
    add('network', issues.length ? 'warn' : 'ok', issues.length ? issues.join('; ') : local ? `Local (${config.host}:${config.port})` : `Listening on ${config.host}:${config.port}${table.raw('SEPARE_TRUSTED_PROXIES', env) ? `, proxies trusted: ${table.raw('SEPARE_TRUSTED_PROXIES', env)}` : ''}`, { hint })
  }

  // version
  if (want('version')) {
    let latest: string | null = null
    try {
      const out = execFileSync('git', ['-C', ROOT, 'tag', '--list', 'v*', '--sort=-v:refname'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 })
      latest = out.split('\n').map((s) => s.trim()).find((s) => /^v\d+\.\d+\.\d+$/.test(s)) ?? null
    } catch { /* not a git checkout */ }
    // TES-355: the daily update check (cached; offline and SEPARE_UPDATE_CHECK=0 skip it). No update source is quiet.
    let update: UpdateCheck | null = null
    if (!opts.offline && updateCheckEnabled(env)) {
      try { update = await checkForUpdates({ env, dataDir: config?.dataDir, fetch: opts.fetch, now }) } catch { /* rate limits do not apply without refresh */ }
    }
    const checked = !updateCheckEnabled(env) ? ' (update check off)' : opts.offline ? '' : update?.status === 'unavailable' ? ' (update check: no update source)' : ''
    if (update?.updateAvailable) {
      add('version', 'warn', `Separe ${VERSION}; ${update.latest} is available${update.summary?.security ? ' (security fixes)' : ''}`, {
        hint: upgradeHint(detectInstall(), update.latest!, update.releaseNotesUrl, config ?? { dataDir: 'data' }),
        details: { latest: update.latest, security: !!update.summary?.security },
      })
    } else if (!latest) add('version', 'ok', `Separe ${VERSION}${update?.status === 'ok' && update.latest ? ` (latest release ${update.latest})` : checked}`)
    else if (semverGt(latest, VERSION)) add('version', 'warn', `Separe ${VERSION}; ${latest} is available in this checkout`, { hint: `git checkout ${latest} && npm ci && npm run build:admin, then restart (read CHANGELOG.md first)` })
    else add('version', 'ok', `Separe ${VERSION} (latest local tag ${latest})${checked}`)
  }

  // updater (TES-775): the opt-in updater is installed (SEPARE_UPDATER_SECRET) and answers on its socket.
  if (want('updater')) {
    const ep = updaterEndpoint(env)
    const install = detectInstall()
    if (!ep) add('updater', 'ok', 'Not installed: upgrades run on the server with the upgrade command (Server admin › Updates shows it)', updaterSupported(install) ? { hint: `Optional: \`sudo ${install.hostCommand} upgrade --with updater\` adds Update to Server admin › Updates (docs/self-hosting/updater.md)` } : {})
    else if (ep.secret.length < MIN_SECRET_LENGTH) add('updater', 'fail', `SEPARE_UPDATER_SECRET is shorter than ${MIN_SECRET_LENGTH} characters: the updater refuses to start`, { hint: install.hostCommand ? `\`sudo ${install.hostCommand} upgrade --with updater\` writes a new secret` : 'Set 64 random hex characters (openssl rand -hex 32) in .env for the server and the updater' })
    else {
      try {
        const s = await updaterStatus(ep)
        const last = s.job
        const running = s.busy && last ? `; an update to ${last.version} runs (${last.phase})` : ''
        if (!s.busy && last?.outcome === 'failed') add('updater', 'warn', `Updater ${s.updater} answers; the last update (to ${last.version}) failed: ${last.message ?? last.error}`, { hint: last.hint ?? 'Server admin › Updates has its log', details: { job: last.id, outcome: last.outcome } })
        else add('updater', 'ok', `Updater ${s.updater} answers on ${ep.socket} (${s.runner})${running}`, { details: { version: s.updater, runner: s.runner, busy: s.busy } })
      } catch (e) {
        const err = e instanceof SepareError ? e : null
        add('updater', 'warn', `The updater does not answer: ${(e as Error).message}`, { hint: err?.hint ?? 'cd <install folder> && sudo docker compose up -d updater', details: { code: err?.code ?? 'updater_unreachable' } })
      }
    }
  }

  db?.close()
  const order = new Map<string, number>(Object.keys(CHECKS).map((id, i) => [id, i]))
  checks.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99))
  const summary: Record<CheckStatus, number> = { ok: 0, warn: 0, fail: 0, skip: 0 }
  for (const c of checks) summary[c.status]++
  return { ok: summary.fail === 0, version: VERSION, where, generatedAt: new Date(now()).toISOString(), summary, areas: DOCTOR_AREAS.map((id) => ({ id, title: AREA_TITLES[id] })), checks: checks.map(describeCheck) }
}
