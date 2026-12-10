// TES-355: `separe-server upgrade [--to <version|tarball>] [--dry-run] [--yes] [--rollback] [--json]`.
//
// npm installs (a directory with node_modules/@separecms/server): print the changelog span with its highlights and security
// notes, back up the databases (TES-435: a server backup archive; when it fails, SQLite: an online
// copy with node:sqlite's backup(), Postgres: pg_dump) and refuse to go
// on when that fails, `npm install --save-exact @separecms/server@<v>` (or a local .tgz, so a build can be tried before the
// packages are on npm), verify that the new version loads and which migrations will run on the next start, and say how
// to restart (systemctl only with --restart <unit>). <data dir>/upgrades/last.json keeps what --rollback needs.
// --rollback reinstalls the previous version and puts the pre-upgrade database back: destructive, behind --yes.
//
// Docker images and git checkouts are never modified by the running code: the command prints the steps of
// docs/self-hosting/deployment.md for them. Nor does the server update itself from the Studio: a web process must not
// be able to rewrite its own code (docs/self-hosting/deployment.md#why-the-studio-does-not-upgrade-the-server).
import { parseArgs } from '../../sdk/cli/args.ts'
import { env as vars, processEnvironment } from '../config.ts'
import { chmodSync, chownSync, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, normalize, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { loadConfig, type Config } from '../config.ts'
import { VERSION } from '../version.ts'
import { CliError, printError, flagMessage } from '../../sdk/cli/tty.ts'
import { str } from '../../sdk/cli/args.ts'
import { compareVersions, changeKind, normalizeVersion } from '../lib/semver.ts'
import { entryTitle, notesSpan, parseChangelog, summarizeNotes } from '../updates/notes.ts'
import { checkForUpdates, releaseUrl, type UpdateCheck } from '../updates/check.ts'
import { detectInstall, hostCommandLine, upgradeSteps, type InstallInfo, type InstallMethod } from '../updates/install.ts'
import { readTar, maybeGunzip } from '../dataops/tar.ts'
import { openSecret } from '../lib/secrets.ts'
import { settingFromRows } from '../store/settings.ts'
import { migrationStatus, type MigrationStatus } from '../store/migrations.ts'
import { cliProbe } from '../setup/doctor.ts'

const HELP = `Upgrade this server (npm installs)

  separe upgrade [--to <version|path/to/separe-server-<v>.tgz>] [--dry-run] [--yes] [--json]
  separe upgrade --rollback [--to <version|tgz>] [--dry-run] [--yes] [--json]

  --to <v>          the version to install (default: the latest from the update check), or a local tarball
                    (a separe-<v>.tgz next to it is installed with it)
  --dry-run         show the plan (changelog span, backup, install, migrations) and change nothing
  --yes             do it without asking (required when not on a terminal)
  --rollback        reinstall the version before the last upgrade and put its database backup back (destructive:
                    every change since the upgrade is lost); stop the server first
  --restart <unit>  restart this systemd unit afterwards (systemctl restart <unit>); otherwise restart it yourself
  --dir <path>      the install directory (default: where this @separecms/server is installed)
  --passphrase-file <file>  --rollback of an encrypted pre-upgrade archive whose passphrase the server cannot read
                    (or SEPARE_BACKUP_PASSPHRASE)
  --json            machine-readable output

  Docker images and git checkouts are not modified: the command prints the steps for them instead.`

const PKG = '@separecms/server'

export interface NotesVersion { version: string; date?: string; highlights: string[]; security: string[]; url: string }
export interface UpgradePlan {
  action: 'upgrade' | 'rollback'
  method: InstallMethod
  /** False for Docker, git and unknown installs: the steps are printed, nothing is changed. */
  modifies: boolean
  dir: string | null
  /** TES-775: a Docker install by the install script ('server' or 'local'): its steps run on the host, not in this container. */
  installer?: 'server' | 'local'
  current: string
  target: string | null
  /** What `npm install` gets: package specs or absolute tarball paths. */
  install: string[]
  kind: string
  upToDate: boolean
  notes: { source: 'tarball' | 'registry' | 'none'; url: string | null; security: boolean; versions: NotesVersion[] }
  database: PlanDatabase
  /** `kind` is the plain copy; `archiveFirst` (TES-435): a server backup archive is tried first. A rollback names what it restores. */
  backup: { kind: 'sqlite' | 'pg_dump' | 'none' | 'archive'; path: string | null; archiveFirst?: boolean; restoreFrom?: string | null }
  steps: string[]
}

/**
 * TES-555: the database against the target's migrations, from the runner's own status (src/store/migrations.ts, the
 * same as `separe-server database migrations`). `state` null: not known here (a version from the registry, whose files are
 * not read before the install, or a database that cannot be read).
 */
export interface PlanDatabase {
  kind: 'sqlite' | 'postgres' | 'none'
  label: string
  /** The rows of _migrations_applied (null: not read). */
  applied: number | null
  /** The target's files the next start applies, after any squash stamp (null: not known). */
  pending: string[] | null
  /** current: nothing to apply; pending: the next start migrates (or stamps); unknown: the target refuses the database; empty: a new database. */
  state: MigrationStatus['state'] | null
  /** Squashed baselines the next start stamps the database to: the squashed files it runs first, and whether its schema matches the record. */
  stamps: MigrationStatus['squashes']
  /** Names the target does not know (the target refuses the database, database_schema_unknown). */
  unknown: string[]
}

interface State { at: string; from: string; to: string; install: string[]; dir: string; backup: { kind: string; path: string | null; id?: string; encrypted?: boolean; note?: string }; rolledBack?: string }

// ------------------------------------------------------------------------------------------------ inputs

/**
 * The package.json and CHANGELOG.md of a @separecms/server tarball (`package/…`), and its migrations directories
 * (src/store/<engine>/migrations with the squash records) unpacked into a temporary directory, so the runner's status
 * reads them as the installed package would. The caller removes `tmp`.
 */
export async function readServerTarball(file: string): Promise<{ name: string; version: string; changelog: string | null; tmp: string; migrations: { sqlite: string | null; postgres: string | null } }> {
  let pkg: { name?: unknown; version?: unknown } | null = null
  let changelog: string | null = null
  const tmp = mkdtempSync(join(tmpdir(), 'separe-upgrade-'))
  const migrations = { sqlite: null as string | null, postgres: null as string | null }
  try {
    for await (const e of readTar(maybeGunzip(createReadStream(file)))) {
      const name = e.name.replace(/^package\//, '')
      if (name === 'package.json') pkg = JSON.parse((await e.buffer()).toString('utf8'))
      else if (name === 'CHANGELOG.md') changelog = (await e.buffer()).toString('utf8')
      else {
        const m = /^src\/store\/(sqlite|postgres)\/migrations\/(.+)$/.exec(name)
        if (!m || e.type !== 'file') continue
        const engine = m[1] as 'sqlite' | 'postgres'
        const dir = join(tmp, engine)
        const dest = normalize(join(dir, m[2]))
        if (!dest.startsWith(dir + sep)) continue // nothing outside the directory
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, await e.buffer())
        migrations[engine] = dir
      }
    }
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw new CliError(`${file} is not a readable .tgz: ${(e as Error).message}`, { code: 'upgrade_bad_tarball', hint: 'Use a tarball from `node scripts/pack.mjs` (dist/separe-server-<version>.tgz)' })
  }
  if (!pkg || pkg.name !== PKG || !normalizeVersion(pkg.version)) {
    rmSync(tmp, { recursive: true, force: true })
    throw new CliError(`${file} is not a ${PKG} package`, { code: 'upgrade_bad_tarball', hint: 'Pass dist/separe-server-<version>.tgz, not the separe or create-separe tarball' })
  }
  return { name: PKG, version: normalizeVersion(pkg.version)!, changelog, tmp, migrations }
}

const installedVersion = (dir: string): string | null => {
  try { return normalizeVersion(JSON.parse(readFileSync(join(dir, 'node_modules', '@separecms', 'server', 'package.json'), 'utf8')).version) } catch { return null }
}

const NO_MIGRATIONS = { applied: null, pending: null, state: null, stamps: [], unknown: [] }

/**
 * TES-555: the database's migration state against a migrations directory (the target's), with the runner's own
 * status. The schema is checksummed only when a squash stamp is pending: the next start accepts the stamp only when
 * the schema matches the record. (The baseline-only check belongs to the running version, which already started on
 * this database.)
 */
function migrationState(config: Config, dir: string | null): Pick<PlanDatabase, 'applied' | 'pending' | 'state' | 'stamps' | 'unknown'> {
  let probe: ReturnType<typeof cliProbe>
  try { probe = cliProbe(config) } catch { return NO_MIGRATIONS }
  if (!probe) return NO_MIGRATIONS
  try {
    let rows: { name: string; applied_at: string | null }[]
    const read = (sql: string) => probe!.all(sql).map((r) => ({ name: String(r.name), applied_at: r.applied_at == null ? null : String(r.applied_at) }))
    try { rows = read('SELECT name, applied_at FROM _migrations_applied') } catch { try { rows = read('SELECT name FROM _migrations_applied') } catch { rows = [] } }
    if (!dir || !existsSync(dir)) return { ...NO_MIGRATIONS, applied: rows.length }
    let s = migrationStatus(rows, dir, probe.kind)
    if (s.squashes.length) s = migrationStatus(rows, dir, probe.kind, () => probe!.checksum())
    return { applied: rows.length, pending: s.pending, state: s.state, stamps: s.squashes, unknown: s.unknown }
  } catch { return NO_MIGRATIONS } finally { probe.close() }
}

/** What the next start of the target does with the database, as one sentence (null when it is not known). */
export function migrationSummary(d: Pick<PlanDatabase, 'pending' | 'state' | 'stamps' | 'unknown'>): string | null {
  if (!d.state) return null
  if (d.state === 'empty') return 'A new database: the next start creates the schema'
  if (d.state === 'unknown') {
    if (d.unknown.length) return `The new version does not know ${d.unknown.length} migration(s) this database records (${d.unknown.slice(0, 3).join(', ')}), so it will refuse to start on it (database_schema_unknown)`
    return `The schema of the database does not match the squash record of ${d.stamps[0]?.version}, so the new version will refuse to start on it (database_schema_unknown)`
  }
  if (d.state === 'current') return 'No migrations to run: the database is up to date for the new version'
  const parts = d.stamps.map((q) => `stamps the database to the squashed baseline of ${q.version}${q.run.length ? ` (it runs ${q.run.join(', ')} from the squash record first)` : ''}`)
  const pending = d.pending ?? []
  if (pending.length) parts.push(`runs ${pending.length} migration${pending.length === 1 ? '' : 's'}: ${pending.join(', ')}`)
  return `The next start ${parts.join(', then ')}`
}

/** The SQLite database of this installation: `<SEPARE_DATA_DIR>/separe.db`. */
const sqliteFile = (config: Config) => join(config.dataDir, 'separe.db')

function database(config: Config): { kind: 'sqlite' | 'postgres' | 'none'; label: string; path: string | null; separe: boolean } {
  if (config.databaseUrl) return { kind: 'postgres', label: 'Postgres (SEPARE_DATABASE_URL)', path: null, separe: true }
  const file = sqliteFile(config)
  if (!existsSync(file)) return { kind: 'none', label: `no database at ${file} yet`, path: null, separe: false }
  // TES-435: a server's database (with the backup history table) can be backed up with a server archive.
  return { kind: 'sqlite', label: `SQLite ${file}`, path: file, separe: hasTable(file, 'backup_runs') }
}

function hasTable(file: string, table: string): boolean {
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: true })
    try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) } finally { db.close() }
  } catch { return false }
}

const stamp = (now: number) => new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
const upgradesDir = (config: Config) => join(config.dataDir, 'upgrades')
const stateFile = (config: Config) => join(upgradesDir(config), 'last.json')
function readState(config: Config): State | null {
  try { return JSON.parse(readFileSync(stateFile(config), 'utf8')) as State } catch { return null }
}

function notesFromChangelog(md: string, from: string, to: string): NotesVersion[] {
  return notesSpan(parseChangelog(md), from, to).map((r) => {
    const s = summarizeNotes([r.sections])
    return { version: r.version, ...(r.date ? { date: r.date } : {}), highlights: s.highlights, security: (r.sections.Security ?? []).map(entryTitle), url: releaseUrl(r.version) }
  })
}

function notesFromCheck(check: UpdateCheck, to: string): NotesVersion[] {
  return check.versions.filter((v) => compareVersions(v.version, to) <= 0 && v.notes).map((v) => ({
    version: v.version, highlights: v.notes!.highlights, security: v.notes!.security ? [`${v.notes!.security} security entr${v.notes!.security === 1 ? 'y' : 'ies'}: read the notes`] : [],
    url: v.url,
  }))
}

// ------------------------------------------------------------------------------------------------ plan

export interface PlanOptions {
  to?: string
  dir?: string
  rollback?: boolean
  restart?: string
  env?: NodeJS.ProcessEnv
  cwd?: string
  now?: () => number
  config?: Config
  /** The running code's install (tests pass a fake one). */
  install?: Pick<InstallInfo, 'method' | 'dir' | 'installer' | 'local' | 'hostCommand'>
}

/** What `upgrade` (or `upgrade --rollback`) would do. Reads only; never changes anything. */
export async function planUpgrade(opts: PlanOptions = {}): Promise<UpgradePlan> {
  const env = opts.env ?? processEnvironment()
  const cwd = opts.cwd ?? process.cwd()
  const now = (opts.now ?? Date.now)()
  const config = opts.config ?? loadConfig({}, env)
  const install = opts.dir ? { method: 'npm' as const, dir: resolve(cwd, opts.dir) } : opts.install ?? detectInstall()
  if (install.method === 'npm' && (!install.dir || !existsSync(join(install.dir, 'package.json')))) {
    throw new CliError(`No npm install at ${install.dir ?? '(unknown)'}: package.json is missing`, { code: 'upgrade_no_install', hint: 'Run the command in the directory where @separecms/server is installed, or pass --dir <path>' })
  }
  const current = (install.method === 'npm' ? installedVersion(install.dir!) : null) ?? VERSION
  const db = database(config)
  const restartStep = opts.restart ? `Restart: systemctl restart ${opts.restart}` : 'Restart the server yourself (e.g. sudo systemctl restart separe); migrations run when it starts'

  if (opts.rollback) {
    if (install.method !== 'npm') {
      // TES-775: an install by the script rolls back with the script, on the host (this container keeps no upgrade record).
      const host = hostCommandLine(install, 'upgrade --rollback')
      throw new CliError(`--rollback works on npm installs; this one is ${install.method}`, { code: 'upgrade_not_npm', hint: host ? `On the host: ${host} (docs/self-hosting/install-script.md#roll-back-an-upgrade)` : 'Docker: start the previous image (SEPARE_IMAGE=separe:previous) with the backup restored, see docs/self-hosting/deployment.md#upgrading-and-rolling-back' })
    }
    const state = readState(config)
    if (!state) throw new CliError('Nothing to roll back: no upgrade was recorded on this server', { code: 'upgrade_no_rollback', hint: `separe upgrade keeps its record in ${stateFile(config)}` })
    if (state.rolledBack) throw new CliError(`The upgrade to ${state.to} was already rolled back (${state.rolledBack})`, { code: 'upgrade_no_rollback', hint: 'Upgrade again first; a rollback undoes only the last upgrade' })
    const spec = opts.to ? await installSpec(resolve(cwd, opts.to), opts.to) : null
    const target = spec?.version ?? state.from
    const backupPath = state.backup.path
    if (state.backup.kind !== 'none' && (!backupPath || !existsSync(backupPath))) throw new CliError(`The pre-upgrade backup ${backupPath} is missing`, { code: 'upgrade_backup_missing', hint: 'Restore the database from your own backup and install the old version with npm install @separecms/server@<version>' })
    const restore = state.backup.kind === 'archive' ? `Restore the server backup archive ${backupPath} (the databases; the current files are kept in <data>/pre-restore-<time>/)`
      : state.backup.kind === 'sqlite' ? `Replace ${db.path ?? sqliteFile(config)} with ${backupPath} (the current database is kept next to the backup)`
      : state.backup.kind === 'pg_dump' ? `Restore Postgres yourself: pg_restore --clean --if-exists --no-owner --dbname "$SEPARE_DATABASE_URL" ${backupPath}` : 'No database backup was made (there was no database)'
    return {
      action: 'rollback', method: 'npm', modifies: true, dir: install.dir, current, target, install: spec?.install ?? [`${PKG}@${state.from}`],
      kind: 'rollback', upToDate: false, notes: { source: 'none', url: null, security: false, versions: [] },
      database: { kind: db.kind, label: db.label, ...NO_MIGRATIONS },
      backup: { kind: state.backup.kind as UpgradePlan['backup']['kind'], path: null, restoreFrom: backupPath },
      steps: ['Check that the server is stopped (nothing answers on its port)', restore, `npm install --save-exact ${(spec?.install ?? [`${PKG}@${state.from}`]).join(' ')} in ${install.dir}`, `Verify: ${PKG} ${target} loads`, restartStep],
    }
  }

  // The target: --to (a version or a tarball), else the latest from the update check.
  let target: string | null = null
  let installArgs: string[] = []
  let notes: UpgradePlan['notes'] = { source: 'none', url: null, security: false, versions: [] }
  // TES-555: without a tarball the target's files are not known before the install (runUpgrade reads them after it).
  let migrations: ReturnType<typeof migrationState> = db.kind === 'none' ? NO_MIGRATIONS : migrationState(config, null)
  if (opts.to) {
    const spec = await installSpec(resolve(cwd, opts.to), opts.to)
    target = spec.version
    installArgs = spec.install
    if (spec.tarball) {
      try {
        if (spec.tarball.changelog) notes = { ...notes, source: 'tarball', versions: notesFromChangelog(spec.tarball.changelog, current, target) }
        if (db.kind !== 'none') migrations = migrationState(config, db.kind === 'postgres' ? spec.tarball.migrations.postgres : spec.tarball.migrations.sqlite)
      } finally { rmSync(spec.tarball.tmp, { recursive: true, force: true }) }
    }
  } else {
    const check = await checkForUpdates({ env, dataDir: config.dataDir, current, now: () => now })
    if (check.status !== 'ok') throw new CliError(`No version to upgrade to: ${check.message}`, { code: 'update_source_unavailable', hint: 'Pass the version or a tarball: separe upgrade --to 0.31.0, or --to ./separe-server-0.31.0.tgz' })
    target = check.updateAvailable ? check.latest : current
    installArgs = [`${PKG}@${target}`]
  }
  if (notes.source === 'none' && target && compareVersions(target, current) > 0) {
    const check = await checkForUpdates({ env, dataDir: config.dataDir, current, now: () => now }).catch(() => null)
    const versions = check?.status === 'ok' ? notesFromCheck(check, target) : []
    if (versions.length) notes = { ...notes, source: 'registry', versions }
  }
  notes.url = target && compareVersions(target, current) > 0 ? releaseUrl(target) : null
  notes.security = notes.versions.some((v) => v.security.length > 0)
  const upToDate = !target || compareVersions(target, current) === 0
  if (target && compareVersions(target, current) < 0) throw new CliError(`${target} is older than the installed ${current}`, { code: 'upgrade_not_newer', hint: 'Downgrading a database is not supported; separe upgrade --rollback undoes the last upgrade with its backup' })

  const backupDir = join(upgradesDir(config), `${stamp(now)}-${current}-to-${target}`)
  // TES-435: a Separe database is backed up with a server backup archive (the databases, on the server backup
  // targets, encrypted when that is on); the plain copy below is the fallback when the archive fails.
  const archiveFirst = db.kind === 'postgres' || (db.kind === 'sqlite' && db.separe)
  const fallback = db.kind === 'sqlite' ? { kind: 'sqlite' as const, path: join(backupDir, 'separe.db') } : db.kind === 'postgres' ? { kind: 'pg_dump' as const, path: join(backupDir, 'separe.dump') } : { kind: 'none' as const, path: null }
  const backup: UpgradePlan['backup'] = { ...fallback, archiveFirst }
  const copyStep = fallback.kind === 'sqlite' ? `an online copy of ${db.path} to ${fallback.path}` : fallback.kind === 'pg_dump' ? `pg_dump --format=custom to ${fallback.path}` : ''
  const planDb: PlanDatabase = { kind: db.kind, label: db.label, ...migrations }
  const base = { action: 'upgrade' as const, current, target, kind: changeKind(current, target ?? current), upToDate, notes, database: planDb }
  const summary = migrationSummary(planDb)
  if (install.method !== 'npm') {
    const installer = install.method === 'docker' && install.installer ? (install.local ? 'local' as const : 'server' as const) : undefined
    return { ...base, method: install.method, modifies: false, dir: install.dir, ...(installer ? { installer } : {}), install: [], backup: { kind: 'none', path: null }, steps: upToDate ? [] : upgradeSteps(install, target!, config) }
  }
  return {
    ...base, method: 'npm', modifies: !upToDate, dir: install.dir, install: installArgs, backup,
    steps: upToDate ? [] : [
      archiveFirst ? `Back up the databases: a server backup archive (Server admin › Backups, "Before upgrade"); when the archive fails, ${copyStep}`
        : fallback.kind !== 'none' ? `Back up the database: ${copyStep}` : 'No database yet: nothing to back up',
      `npm install --save-exact ${installArgs.join(' ')} in ${install.dir}`,
      `Verify: ${PKG} ${target} loads${summary ? `. ${summary}` : '; list what the next start migrates'}`,
      restartStep,
    ],
  }
}

/** --to: a local tarball (with a separe-<v>.tgz beside it, installed together) or a version. */
async function installSpec(path: string, raw: string): Promise<{ version: string; install: string[]; tarball?: Awaited<ReturnType<typeof readServerTarball>> }> {
  if (raw.endsWith('.tgz') || (existsSync(path) && statSync(path).isFile())) {
    if (!existsSync(path)) throw new CliError(`No such file: ${path}`, { code: 'upgrade_bad_tarball', hint: 'Build it with node scripts/pack.mjs (needs npm run build:admin) and pass dist/separe-server-<version>.tgz' })
    const t = await readServerTarball(path)
    const client = join(dirname(path), `separe-${t.version}.tgz`)
    return { version: t.version, install: [...(existsSync(client) ? [client] : []), path], tarball: t }
  }
  const v = normalizeVersion(raw)
  if (!v) throw new CliError(`"${raw}" is neither a version nor a .tgz file`, { code: 'invalid_version', hint: 'Pass a version such as 0.31.0, or the path of separe-server-<version>.tgz' })
  return { version: v, install: [`${PKG}@${v}`] }
}

// ------------------------------------------------------------------------------------------------ run

export interface RunResult { ok: boolean; backup?: string | null; archive?: { id: string; targets: string[]; encrypted: boolean }; installed?: string; pending?: string[]; migrations?: { state: NonNullable<PlanDatabase['state']>; stamps: PlanDatabase['stamps']; unknown: string[]; summary: string }; restarted?: boolean | null; keptDatabase?: string | null; note?: string }

/**
 * TES-473: the `npm install` to spawn. On Windows npm is `npm.cmd`, a batch file, which Node only runs through the
 * shell (spawning a .cmd without it fails with EINVAL since Node 20.12). cmd.exe then parses the line, so each argument
 * that is not plainly safe is put in double quotes, and arguments cmd.exe cannot quote (`"`, `%`, line breaks) are
 * refused before anything runs.
 */
export function npmInstallCommand(args: string[], platform: string = process.platform): { command: string; args: string[]; shell: boolean } {
  const all = ['install', '--save-exact', '--no-audit', '--no-fund', ...args]
  if (platform !== 'win32') return { command: 'npm', args: all, shell: false }
  const bad = all.find((a) => /["%\r\n]/.test(a))
  if (bad !== undefined) throw new CliError(`Cannot pass ${JSON.stringify(bad)} to npm on Windows: it contains a quote, a percent sign or a line break`, { code: 'upgrade_bad_tarball', hint: 'Move the tarball to a folder whose path has no " or % and pass that path' })
  return { command: 'npm.cmd', args: all.map((a) => (/^[\w@./:=+-]+$/.test(a) ? a : `"${a}"`)), shell: true }
}

function npmInstall(dir: string, args: string[], quiet: boolean) {
  const npm = npmInstallCommand(args)
  const r = spawnSync(npm.command, npm.args, { cwd: dir, shell: npm.shell, stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8' })
  if (r.status !== 0) throw new CliError(`npm install ${args.join(' ')} failed${r.error ? `: ${r.error.message}` : ` (exit ${r.status})`}`, { code: 'upgrade_install_failed', details: quiet ? { stderr: String(r.stderr ?? '').slice(-2000) } : undefined,
    hint: 'The database was not changed (migrations run only when the server starts). Fix the npm error and run the command again, or reinstall the old version' })
}

function verify(dir: string, version: string): void {
  const pkg = join(dir, 'node_modules', '@separecms', 'server')
  const got = installedVersion(dir)
  if (got !== version) throw new CliError(`After npm install, ${PKG} is ${got ?? 'missing'}, not ${version}`, { code: 'upgrade_verify_failed', hint: 'separe upgrade --rollback --yes reinstalls the previous version' })
  const cli = [join(pkg, 'src', 'cli.js'), join(pkg, 'src', 'cli.ts')].find((f) => existsSync(f))
  const r = cli ? spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', cli, '--version'], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...processEnvironment(), NO_COLOR: '1' } }) : null
  if (!r || r.status !== 0 || r.stdout.trim() !== version) {
    throw new CliError(`The new ${PKG} ${version} does not load${r ? `: ${(r.stderr || r.stdout).trim().slice(0, 500)}` : ' (no src/cli.js)'}`, { code: 'upgrade_verify_failed', hint: 'separe upgrade --rollback --yes reinstalls the previous version; the database was not changed yet' })
  }
}

async function backupDatabase(plan: UpgradePlan, config: Config): Promise<string | null> {
  if (plan.backup.kind === 'none' || !plan.backup.path) return null
  const dest = plan.backup.path
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
  try {
    if (plan.backup.kind === 'sqlite') {
      const { DatabaseSync, backup } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
      const src = new DatabaseSync(sqliteFile(config), { readOnly: true })
      try { await backup(src, dest) } finally { src.close() }
      const check = new DatabaseSync(dest, { readOnly: true })
      try {
        const r = check.prepare('PRAGMA quick_check').get() as Record<string, unknown>
        if (Object.values(r)[0] !== 'ok') throw new Error(`the copy fails PRAGMA quick_check: ${JSON.stringify(r)}`)
      } finally { check.close() }
    } else {
      // The password goes to pg_dump in PGPASSWORD, so it does not show in the process list.
      const url = new URL(config.databaseUrl!)
      const password = decodeURIComponent(url.password)
      url.password = ''
      const r = spawnSync('pg_dump', ['--format=custom', `--file=${dest}`, url.href], { encoding: 'utf8', env: { ...processEnvironment(), ...(password ? { PGPASSWORD: password } : {}) } })
      if (r.status !== 0) throw new Error(r.error ? `${r.error.message} (is the PostgreSQL client installed?)` : String(r.stderr).trim().slice(0, 500))
    }
  } catch (e) {
    rmSync(dirname(dest), { recursive: true, force: true })
    throw new CliError(`The database backup failed, so nothing was upgraded: ${(e as Error).message}`, { code: 'upgrade_backup_failed', hint: plan.backup.kind === 'pg_dump' ? 'Install pg_dump (postgresql-client, the same major version as the server) and run the command again' : 'Check the free disk space and the permissions of the data directory' })
  }
  return dest
}

function restart(unit: string | undefined, quiet: boolean): boolean | null {
  if (!unit) return null
  const r = spawnSync('systemctl', ['restart', unit], { stdio: quiet ? 'pipe' : 'inherit' })
  return r.status === 0
}

async function serverAnswers(config: Config): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/healthz`, { signal: AbortSignal.timeout(1500) })
    await res.body?.cancel().catch(() => {})
    return true
  } catch { return false }
}

/**
 * TES-435: a server backup archive of the databases before an upgrade, made by this (the old) version. An error when the archive could not be made (the caller falls back to the plain copy).
 */
async function archiveBackup(plan: UpgradePlan, config: Config): Promise<{ id: string; file: string; encrypted: boolean; targets: string[] }> {
  const { App } = await import('../server/context.ts')
  const { serverBackups } = await import('../backups/service.ts')
  const app = new App(config)
  const svc = serverBackups(app)
  const { done } = await svc.run({ source: 'upgrade', actor: 'cli', media: false, details: { upgrade: { from: plan.current, to: plan.target } } })
  const r = await done
  const a = svc.archives().find((x) => x.id === r.id)
  // The rollback needs a file on this machine: the server disk target, else a copy fetched into the upgrades directory.
  const copy = await svc.localCopy(r, join(upgradesDir(config), `archive-${r.id}`))
  return { id: r.id, file: copy.file, encrypted: !!a?.encrypted, targets: (a?.targets ?? []).filter((t) => t.ok).map((t) => t.name) }
}

/** The passphrase of an encrypted pre-upgrade archive: --passphrase-file, SEPARE_BACKUP_PASSPHRASE, or the stored one. */
function archivePassphrase(config: Config, file: string | undefined): string {
  if (file) return readFileSync(file, 'utf8').replace(/\r?\n$/, '')
  const fromEnv = vars.secret('SEPARE_BACKUP_PASSPHRASE')
  if (fromEnv) return fromEnv
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    const db = new DatabaseSync(sqliteFile(config), { readOnly: true })
    try {
      const sealed = settingFromRows<{ passphrase?: string | null }>((sql, params = []) => db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[], 'instance.backups')?.passphrase
      const pass = sealed ? openSecret(sealed, 'passphrase') : undefined
      if (pass) return pass
    } finally { db.close() }
  } catch { /* below */ }
  throw new CliError('The pre-upgrade backup is encrypted and its passphrase cannot be read here', { code: 'passphrase_required', hint: 'Pass --passphrase-file <file> or set SEPARE_BACKUP_PASSPHRASE, then run the rollback again' })
}

export async function runUpgrade(plan: UpgradePlan, opts: { config: Config; restart?: string; quiet?: boolean; now?: () => number; passphraseFile?: string }): Promise<RunResult> {
  const now = (opts.now ?? Date.now)()
  if (plan.action === 'rollback') {
    if (await serverAnswers(opts.config)) throw new CliError(`A server answers on port ${opts.config.port}: stop it before rolling back`, { code: 'server_running', hint: 'sudo systemctl stop separe (or docker compose stop separe), then run the rollback again' })
    const state = readState(opts.config)!
    let kept: string | null = null
    if (state.backup.kind === 'archive' && state.backup.path) {
      // TES-435: the server backup archive made before the upgrade (databases only), with the server's own restore.
      const { restoreServer } = await import('../backups/restore.ts')
      const passphrase = state.backup.encrypted ? archivePassphrase(opts.config, opts.passphraseFile) : undefined
      const r = await restoreServer(opts.config, state.backup.path, { passphrase, log: opts.quiet ? undefined : (l) => console.log(`  ${l}`) })
      kept = r.safetyDir
      // Run as root (sudo): the restored files belong to the data directory's owner, as before.
      const owner = statSync(opts.config.dataDir)
      for (const p of r.placed) { try { chownSync(p, owner.uid, owner.gid) } catch { /* not root: ours already */ } }
    } else if (state.backup.kind === 'sqlite' && state.backup.path) {
      const file = sqliteFile(opts.config)
      const owner = existsSync(file) ? statSync(file) : null
      if (existsSync(file)) { kept = join(dirname(state.backup.path), `replaced-${stamp(now)}.db`); renameSync(file, kept) }
      for (const x of ['-wal', '-shm']) rmSync(file + x, { force: true })
      copyFileSync(state.backup.path, `${file}.restore`)
      // Run as root (sudo), keep the database owned by the service user, as it was.
      if (owner) { try { chownSync(`${file}.restore`, owner.uid, owner.gid); chmodSync(`${file}.restore`, owner.mode & 0o777) } catch { /* not root: the file is ours already */ } }
      renameSync(`${file}.restore`, file)
    }
    npmInstall(plan.dir!, plan.install, !!opts.quiet)
    verify(plan.dir!, plan.target!)
    writeFileSync(stateFile(opts.config), JSON.stringify({ ...state, rolledBack: new Date(now).toISOString() }, null, 2))
    return { ok: true, installed: plan.target!, keptDatabase: kept, restarted: restart(opts.restart, !!opts.quiet),
      ...(state.backup.kind === 'pg_dump' ? { note: `Restore Postgres now, before starting the server: pg_restore --clean --if-exists --no-owner --dbname "$SEPARE_DATABASE_URL" ${state.backup.path}` } : {}) }
  }
  // TES-435: a server backup archive first; the plain copy when the archive fails.
  let archive: Awaited<ReturnType<typeof archiveBackup>> | null = null
  let archiveNote: string | undefined
  if (plan.backup.archiveFirst) {
    try { archive = await archiveBackup(plan, opts.config) } catch (e) { archiveNote = `The server backup archive failed (${(e as Error).message}); a plain copy of the database was made instead` }
  }
  const backup = archive ? archive.file : await backupDatabase(plan, opts.config)
  npmInstall(plan.dir!, plan.install, !!opts.quiet)
  verify(plan.dir!, plan.target!)
  const pkg = join(plan.dir!, 'node_modules', '@separecms', 'server')
  // TES-555: the installed package's migrations against the database, with the runner's status (after a squash the
  // next start stamps the database; file names alone said "0 pending").
  const known = plan.database.kind === 'none' ? null : migrationState(opts.config, join(pkg, 'src', 'store', plan.database.kind, 'migrations'))
  const migrations = known?.state ? { state: known.state, stamps: known.stamps, unknown: known.unknown, summary: migrationSummary(known)! } : undefined
  const pending = plan.database.kind === 'none' ? [] : known?.pending ?? plan.database.pending ?? undefined
  mkdirSync(upgradesDir(opts.config), { recursive: true, mode: 0o700 })
  const state: State = { at: new Date(now).toISOString(), from: plan.current, to: plan.target!, install: plan.install, dir: plan.dir!, backup: archive ? { kind: 'archive', path: archive.file, id: archive.id, encrypted: archive.encrypted } : { kind: plan.backup.kind, path: backup, ...(archiveNote ? { note: archiveNote } : {}) } }
  writeFileSync(stateFile(opts.config), JSON.stringify(state, null, 2))
  return { ok: true, backup, ...(archive ? { archive: { id: archive.id, targets: archive.targets, encrypted: archive.encrypted } } : {}), ...(archiveNote ? { note: archiveNote } : {}), installed: plan.target!, pending, ...(migrations ? { migrations } : {}), restarted: restart(opts.restart, !!opts.quiet) }
}

// ------------------------------------------------------------------------------------------------ output

export function renderPlan(plan: UpgradePlan, dryRun: boolean): string {
  const lines: string[] = []
  if (plan.action === 'rollback') {
    lines.push(`Rollback: ${PKG} ${plan.current} → ${plan.target} in ${plan.dir}`, '', '  This is destructive: the database goes back to the copy made before the upgrade, and every change since then', '  (content, users, tokens, settings) is lost.', '')
  } else if (plan.upToDate) return `${PKG} ${plan.current} is up to date.`
  else {
    lines.push(`Upgrade: ${PKG} ${plan.current} → ${plan.target} (${plan.kind})${plan.dir ? ` in ${plan.dir}` : ''}`)
    if (plan.notes.versions.length) {
      lines.push('', `Changes (${plan.notes.source === 'tarball' ? 'CHANGELOG.md of the package' : 'release notes'}):`)
      for (const v of plan.notes.versions) {
        lines.push(`  ${v.version}${v.date ? ` (${v.date})` : ''}`)
        for (const s of v.security) lines.push(`    ! Security: ${s}`)
        for (const h of v.highlights.filter((h) => !h.startsWith('Security: '))) lines.push(`    - ${h}`)
      }
    } else lines.push('', 'No release notes could be read here.')
    if (plan.notes.url) lines.push(`  Notes: ${plan.notes.url}`)
    if (plan.notes.security) lines.push('', '  The span has security fixes: upgrade soon.')
    lines.push('')
  }
  if (!plan.modifies && plan.action === 'upgrade' && plan.installer) {
    // TES-775: inside the container of an install by the script; the script upgrades it from the host.
    lines.push(`This Separe runs in a container that the install script installed: upgrade it on the ${plan.installer === 'local' ? 'computer' : 'server'}, outside the container (docs/self-hosting/install-script.md#upgrade):`, '')
    for (const s of plan.steps) lines.push(`  ${s}`)
    return lines.join('\n')
  }
  if (!plan.modifies && plan.action === 'upgrade') {
    lines.push(`This is a ${plan.method === 'unknown' ? 'installation of an unknown kind' : plan.method === 'git' ? 'git checkout' : 'Docker image'}: separe upgrade does not modify it. The steps (docs/self-hosting/deployment.md#upgrading):`, '')
    for (const s of plan.steps) lines.push(`  ${s}`)
    return lines.join('\n')
  }
  lines.push(dryRun ? 'Plan (dry run, nothing changed):' : 'Steps:')
  plan.steps.forEach((s, i) => lines.push(`  ${i + 1}. ${s}`))
  const summary = migrationSummary(plan.database)
  if (summary) lines.push('', `Migrations: ${summary}.`)
  if (plan.database.state === 'unknown') lines.push('  Do not upgrade this database: `separe database migrations` and `separe doctor --only migrations` show the details.')
  return lines.join('\n')
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try { return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim()) } finally { rl.close() }
}

export async function upgradeCli(argv: string[]): Promise<number> {
  let v: Record<string, string | boolean | undefined>
  try {
    v = parseArgs({ args: argv, allowPositionals: false, strict: true, options: {
      to: { type: 'string' }, 'dry-run': { type: 'boolean' }, yes: { type: 'boolean', short: 'y' }, rollback: { type: 'boolean' }, json: { type: 'boolean' },
      restart: { type: 'string' }, dir: { type: 'string' }, 'passphrase-file': { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } }).values
  } catch (e) { console.error(`${flagMessage((e as Error).message)}\n\n${HELP}`); return 1 }
  if (v.help) { console.log(HELP); return 0 }
  const json = !!v.json, dryRun = !!v['dry-run']
  try {
    const config = loadConfig()
    const plan = await planUpgrade({ to: str(v.to), dir: str(v.dir), rollback: !!v.rollback, restart: str(v.restart), config })
    const text = renderPlan(plan, dryRun)
    if (dryRun || plan.upToDate || !plan.modifies) {
      if (json) console.log(JSON.stringify({ ok: true, dryRun, upgraded: false, plan }, null, 2))
      else console.log(text)
      return !dryRun && !plan.upToDate && !plan.modifies ? 2 : 0
    }
    if (!json) console.log(text + '\n')
    if (!v.yes) {
      const q = plan.action === 'rollback' ? `Roll back to ${plan.target} and replace the database with the pre-upgrade backup?` : `Upgrade to ${plan.target}?`
      if (!process.stdin.isTTY || json) { printError(new CliError(`${plan.action === 'rollback' ? 'Rolling back' : 'Upgrading'} needs confirmation`, { code: 'confirmation_required', hint: 'Run with --dry-run to see the plan, then with --yes' }), { json, print: json ? (l) => console.log(l) : undefined }); return 1 } // TES-467: one rule, exit 1
      if (!(await confirm(q))) { console.error('Cancelled; nothing changed.'); return 1 }
    }
    const result = await runUpgrade(plan, { config, restart: str(v.restart), quiet: json, passphraseFile: str(v['passphrase-file']) })
    if (json) console.log(JSON.stringify({ ok: true, dryRun: false, upgraded: plan.action === 'upgrade', rolledBack: plan.action === 'rollback', plan, result }, null, 2))
    else {
      const out: string[] = []
      if (plan.action === 'rollback') {
        out.push(`Rolled back to ${PKG} ${result.installed}.`)
        if (result.keptDatabase) out.push(`The database from after the upgrade is kept at ${result.keptDatabase}.`)
        if (result.note) out.push(result.note)
      } else {
        out.push(`Installed ${PKG} ${result.installed}.`)
        if (result.archive) out.push(`Backup: server backup archive ${result.archive.id} (${result.backup}${result.archive.targets.length ? `, on ${result.archive.targets.join(', ')}` : ''}). separe upgrade --rollback puts it back.`)
        else if (result.backup) out.push(`Backup: ${result.backup} (separe upgrade --rollback puts it back).`)
        if (result.note) out.push(result.note)
        if (result.migrations) out.push(`${result.migrations.summary}.${result.migrations.state === 'unknown' ? ' Roll back before you start it: separe upgrade --rollback --yes.' : ''}`)
        else if (result.pending) out.push(result.pending.length ? `${result.pending.length} migration${result.pending.length === 1 ? '' : 's'} will run on the next start: ${result.pending.join(', ')}.` : 'No migrations to run.')
      }
      out.push(result.restarted === true ? `Restarted ${v.restart}.` : result.restarted === false ? `systemctl restart ${v.restart} failed: restart the server yourself.` : 'Restart the server now (e.g. sudo systemctl restart separe); it applies migrations on start. Then run separe doctor.')
      console.log(out.join('\n'))
    }
    return 0
  } catch (e) {
    printError(e, { json, print: json ? (l) => console.log(l) : undefined })
    return 1
  }
}

