// TES-430: restore a server backup archive, with the server stopped: a running server keeps content in memory and holds
// the databases open. Two callers share this code: `separe-server backup server restore` (CLI) and TES-441's Restore
// from the Studio, which the server applies at its next start, before it opens any store (src/backups/studio-restore.ts).
//   1. read the whole archive into a staging directory and check every checksum (a bad archive changes nothing)
//   2. check that it fits this server: the same mode, not made by a newer Separe (an older one is migrated on start)
//   3. --dry-run: report what would be replaced, and stop
//   4. move the current files to <data>/pre-restore-<time>/ (Postgres: a logical copy into it)
//   5. put the archive's files in place (Postgres: copied back in one transaction; S3 copies uploaded); the archive's
//      own backup run is recorded as successful in the database copy first (settleArchiveRun)
//   A failure in 4 or 5 puts the previous files back (rollbackRestore) before the error is thrown.
import { existsSync, mkdirSync, renameSync, rmSync, readdirSync, statSync, writeFileSync, chmodSync, readFileSync, accessSync, constants } from 'node:fs'
import { env } from '../config.ts'
import { join, resolve, dirname } from 'node:path'
import type { Config } from '../config.ts'
import { SepareError } from '../lib/errors.ts'
import { VERSION } from '../version.ts'
import { compareVersions } from '../lib/semver.ts'
import { DatabaseSync } from 'node:sqlite'
import { readServerArchive, archiveFileName, type ServerManifest } from './archive.ts'
import { RunStore } from './store.ts'
import { dumpPostgres, restorePostgres, sqliteProblem } from './database.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { S3BlobStorage } from '../media/s3-blobs.ts'
import { SERVER_RESTORED_KEY } from '../store/live-projects.ts'
import { databaseSchemaFor } from '../store/schema-name.ts'
import { INSTANCE_KEY, analyticsPlace } from '../analytics/target.ts'
import { cliProbe } from '../setup/doctor.ts'

export interface RestorePlanItem { path: string; action: 'replace' | 'create' | 'postgres' | 'upload' | 'check'; detail?: string }
export interface RestoreReport {
  archive: string
  id: string
  createdAt: string
  separeVersion: string
  dryRun: boolean
  plan: RestorePlanItem[]
  safetyDir: string | null
  warnings: string[]
  manifest: Pick<ServerManifest, 'database' | 'media' | 'encrypted' | 'secretKey' | 'compression' | 'totals'>
  /** TES-441: what was moved aside (current path → its copy in safetyDir) and what was put in place, for rollbackRestore. */
  moved: { from: string; to: string }[]
  placed: string[]
  /** The Postgres tables were replaced (a rollback copies safetyDir/postgres.sqlite back). */
  postgresReplaced: boolean
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile()) out.push(p)
  }
  return out
}

/** Does a Separe server answer on this configuration's port? */
export async function serverIsRunning(config: Config): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/healthz`, { signal: AbortSignal.timeout(1500) })
    await res.body?.cancel().catch(() => {})
    return true
  } catch { return false }
}

/**
 * TES-441: can this server restore the archive? Refuses an archive made by a newer Separe (its
 * databases carry migrations this version does not know). An older archive is fine: the server migrates it on start.
 */
export function checkCompatibility(m: Pick<ServerManifest, 'separeVersion'>, current = VERSION): { migrate: boolean } {
  const cmp = compareVersions(String(m.separeVersion ?? ''), current)
  if (cmp > 0) {
    throw new SepareError(422, 'backup_too_new', `This archive was made by Separe ${m.separeVersion}, which is newer than this server (${current})`, {
      details: { archive: m.separeVersion, server: current }, hint: `Nothing was changed. Upgrade this server to Separe ${m.separeVersion} or newer first (separe-server upgrade), then restore`,
    })
  }
  return { migrate: cmp < 0 }
}

/** TES-995: the SQLite files next to the main database that the archive has and this server uses. */
const sideFiles = (config: Config, names: { has(n: string): boolean }): string[] =>
  ['analytics.db', 'firewall-shared.db'].filter((n) => names.has(`db/${n}`) && (n !== 'analytics.db' || analyticsPlace(config).engine === 'sqlite'))

/** What restoring an archive with these entries replaces on this server, and what to warn about (the dry run and the Studio's review). */
export function restorePlan(config: Config, m: ServerManifest, names: string[]): { plan: RestorePlanItem[]; warnings: string[]; postgres: boolean } {
  const home = config.dataDir
  const has = new Set(names)
  const plan: RestorePlanItem[] = []
  const warnings: string[] = []
  const postgres = !!config.databaseUrl
  const main = join(home, 'separe.db')
  if (postgres) plan.push({ path: `Postgres ${databaseSchemaFor(config) ?? 'public'}`, action: 'postgres', detail: `every table replaced from ${m.database === 'postgres' ? 'db/postgres.sqlite' : 'db/separe.db'} in one transaction` })
  else plan.push({ path: main, action: existsSync(main) ? 'replace' : 'create' })
  for (const n of sideFiles(config, has)) plan.push({ path: join(home, n), action: existsSync(join(home, n)) ? 'replace' : 'create' })
  if (m.analytics === 'postgres') warnings.push('The archive has no analytics: they were in a Postgres database, which is backed up on its own. The analytics of this server stay as they are')
  else if (has.has('db/analytics.db') && analyticsPlace(config).engine === 'postgres') {
    warnings.push('The analytics in the archive are not restored: this server keeps its analytics in Postgres, and they stay as they are. To take over the ones in the archive, unset SEPARE_ANALYTICS_DATABASE_URL, restore, then run `separe-server analytics setup`')
  }
  const keyFile = secretKeyFile(config)
  if (has.has('secret/secret.key')) plan.push({ path: keyFile, action: existsSync(keyFile) ? 'replace' : 'create' })
  else if (m.secretKey === false) warnings.push('The archive has no secret key (it is not encrypted): keep SEPARE_SECRET_KEY (or secret.key) of the old server, or sealed credentials and 2FA secrets cannot be read')
  const mediaFiles = names.filter((n) => n.startsWith('media/blobs/'))
  const s3Files = names.filter((n) => n.startsWith('media/s3/'))
  const archived = names.filter((n) => n.startsWith('files/archive/'))
  if (mediaFiles.length) plan.push({ path: join(home, 'blobs'), action: 'replace', detail: `${mediaFiles.length} file(s)` })
  else if (!m.media.included) warnings.push('The archive has no media (media were off for this backup): the media directory is left as it is')
  if (s3Files.length) plan.push({ path: config.s3 ? `S3 bucket ${config.s3.bucket}` : 'S3 (not configured)', action: 'upload', detail: `${s3Files.length} object(s), missing ones only` })
  else if (m.media.s3 === 'manifest') {
    // TES-706: say plainly that the files are not in the archive (a list restores "cleanly" with an empty bucket).
    plan.push({ path: config.s3 ? `S3 bucket ${config.s3.bucket}` : 'S3', action: 'check', detail: `the media files are not in this archive (it lists ${m.media.files} object(s) only); the bucket is not changed` })
    warnings.push(`The media files are not in this archive: it holds only a list of ${m.media.files} S3 object(s). The restore does not bring back files the bucket no longer has; they must come from the bucket itself (or its own backup or versioning)`)
  }
  if (archived.length) plan.push({ path: join(home, 'archive'), action: 'replace', detail: `${archived.length} archived activity file(s)` })
  return { plan, warnings, postgres }
}

const moveAside = (from: string, safety: string, name: string, moved: RestoreReport['moved']) => {
  if (!existsSync(from)) return false
  const to = join(safety, name)
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
  renameSync(from, to)
  moved.push({ from, to })
  return true
}

/**
 * TES-441: undo a restore: remove what it put in place and move the previous files back from the safety directory
 * (Postgres: copy its tables back). Used when a restore fails half way and when the server cannot start on the
 * restored files. S3 objects it uploaded stay (it only adds missing ones).
 */
export function rollbackRestore(config: Config, r: Pick<RestoreReport, 'moved' | 'placed' | 'postgresReplaced' | 'safetyDir'>, log: (l: string) => void = () => {}): void {
  const problems: string[] = []
  for (const p of [...r.placed].reverse()) {
    try { rmSync(p, { recursive: true, force: true }); for (const suf of ['-wal', '-shm']) rmSync(p + suf, { force: true }) } catch (e) { problems.push(`${p}: ${(e as Error).message}`) }
  }
  for (const m of [...r.moved].reverse()) {
    try {
      rmSync(m.from, { recursive: true, force: true })
      mkdirSync(dirname(m.from), { recursive: true })
      renameSync(m.to, m.from)
    } catch (e) { problems.push(`${m.from}: ${(e as Error).message}`) }
  }
  if (r.postgresReplaced && r.safetyDir && existsSync(join(r.safetyDir, 'postgres.sqlite'))) {
    log('Copying the previous database back into Postgres')
    const back = restorePostgres(config.databaseUrl!, databaseSchemaFor(config), join(r.safetyDir, 'postgres.sqlite'), (l) => log(`  ${l}`))
    if (!back.ok) problems.push('the Postgres copy back did not verify')
  }
  if (problems.length) {
    throw new SepareError(500, 'restore_rollback_failed', `Putting the previous files back failed: ${problems.slice(0, 3).join('; ')}`, {
      details: { problems, safetyDir: r.safetyDir }, hint: `The previous files are in ${r.safetyDir}: move them back by hand before starting the server`,
    })
  }
  log('The previous files are back in place')
}

/**
 * The database in an archive is copied while the archive's own backup run is still being written, so the copy records
 * that run as running, and the restored server would call it interrupted ("The last server backup failed") at its next
 * start. The archive is proof that the run finished: record it in the copy as a successful backup, from the manifest,
 * before the copy is put in place. Returns false when the copy has no backup history (an archive from a much older
 * Separe). A restore from the Studio adds the run's full record (its targets) afterwards, and so does a restore of an
 * archive on the server disk (adoptDiskArchives).
 */
export function settleArchiveRun(dbFile: string, m: ServerManifest, bytes: number): boolean {
  const db = new DatabaseSync(dbFile)
  try {
    if (!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'backup_runs'").get()) return false
    new RunStore(db).adopt({
      id: m.id, source: 'adopted', startedAt: m.createdAt, finishedAt: m.finishedAt ?? m.createdAt, bytes, originalBytes: m.totals?.size ?? null, media: m.media?.included ?? null,
      details: { file: archiveFileName(m.id, m.createdAt, !!m.encrypted), encrypted: !!m.encrypted, secretKey: !!m.secretKey, compression: m.compression ?? null, database: m.database, separeVersion: m.separeVersion, entries: m.totals?.files ?? null, mediaInfo: m.media ?? null },
    })
    // TES-925: projects in the trash of the archive get time to be restored before the job deletes them for good.
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(SERVER_RESTORED_KEY, JSON.stringify(new Date().toISOString()))
    // The copy may be in WAL mode: only the main file is moved into place.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    return true
  } finally { db.close() }
}

/**
 * TES-995: an archive from before the analytics were in Postgres has no id of the instance. It keeps the one of this server,
 * or the schema with its analytics would belong to another instance.
 */
function keepInstanceId(config: Config, dbFile: string) {
  if (analyticsPlace(config).engine !== 'postgres') return
  const probe = cliProbe(config)
  let id: unknown
  try { id = probe?.all('SELECT value FROM meta WHERE key = ?', [INSTANCE_KEY])[0]?.value } catch { /* an empty database */ } finally { probe?.close() }
  if (typeof id !== 'string') return
  const db = new DatabaseSync(dbFile)
  try { db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run(INSTANCE_KEY, id); db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } finally { db.close() }
}

export async function restoreServer(config: Config, archive: string, opts: { passphrase?: string; dryRun?: boolean; force?: boolean; log?: (l: string) => void } = {}): Promise<RestoreReport> {
  const log = opts.log ?? (() => {})
  const file = resolve(archive)
  const home = config.dataDir
  if (!opts.dryRun && !opts.force && await serverIsRunning(config)) {
    throw new SepareError(409, 'server_running', `A server answers on port ${config.port}: stop it before restoring`, { hint: 'systemctl stop separe / docker compose stop separe, then run the command again (--dry-run works while it runs). Or restore from the Studio: Server admin › Backups, Restore… on the archive' })
  }
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const staging = join(home, `.restore-${stamp()}`)
  try {
    log(`Reading and checking ${file}`)
    const res = await readServerArchive(file, { passphrase: opts.passphrase, dir: staging, extract: () => true })
    if (res.problems.length) {
      throw new SepareError(422, 'invalid_backup', `The archive is damaged: ${res.problems.slice(0, 3).join('; ')}${res.problems.length > 3 ? ` and ${res.problems.length - 3} more` : ''}`, { details: { problems: res.problems }, hint: 'Nothing was changed. Use another copy of the archive (another target) or an older one' })
    }
    const m = res.manifest
    checkCompatibility(m)
    const names = [...res.files.keys()]
    for (const n of names.filter((x) => x.startsWith('db/'))) { const p = sqliteProblem(res.files.get(n)!); if (p) throw new SepareError(422, 'invalid_backup', `${n} in the archive is damaged: ${p}`, { hint: 'Nothing was changed. Use another archive' }) }
    const mainDb = res.files.get('db/postgres.sqlite') ?? res.files.get('db/separe.db')
    if (!mainDb) throw new SepareError(422, 'invalid_backup', 'The archive has no main database')
    const { plan, warnings, postgres } = restorePlan(config, m, names)
    const keyFile = secretKeyFile(config)
    const archiveKey = res.files.has('secret/secret.key') ? readFileSync(res.files.get('secret/secret.key')!, 'utf8').trim() : null
    if (archiveKey && env.secret('SEPARE_SECRET_KEY') && env.secret('SEPARE_SECRET_KEY') !== archiveKey) warnings.push('SEPARE_SECRET_KEY in the environment differs from the key in the archive: set it to the restored key (in secret.key) or remove it, or sealed credentials and 2FA secrets cannot be read')
    const mediaFiles = names.filter((n) => n.startsWith('media/blobs/'))
    const s3Files = names.filter((n) => n.startsWith('media/s3/'))
    const archived = names.filter((n) => n.startsWith('files/archive/'))
    if (s3Files.length && !config.s3) throw new SepareError(400, 's3_misconfigured', 'The archive holds S3 media but SEPARE_S3_URL is not set', { hint: 'Set SEPARE_S3_URL to the bucket the media should go to' })
    const report: RestoreReport = {
      archive: file, id: m.id, createdAt: m.createdAt, separeVersion: m.separeVersion, dryRun: !!opts.dryRun, plan, safetyDir: null, warnings,
      manifest: { database: m.database, media: m.media, encrypted: m.encrypted, secretKey: m.secretKey, compression: m.compression, totals: m.totals },
      moved: [], placed: [], postgresReplaced: false,
    }
    if (opts.dryRun) return report

    // The archive's own run: recorded as a successful backup in the copy before it is put in place (both engines:
    // mainDb is an SQLite file in the staging directory).
    try { settleArchiveRun(mainDb, m, statSync(file).size) } catch (e) { log(`Could not record the archive's own backup run as finished: ${(e as Error).message}`) }

    try { keepInstanceId(config, mainDb) } catch (e) { log(`Could not keep the id of this instance for its analytics: ${(e as Error).message}`) }

    // Safety copy first: everything this restore replaces.
    const safety = join(home, `pre-restore-${stamp()}`)
    mkdirSync(safety, { recursive: true, mode: 0o700 })
    report.safetyDir = safety
    const { moved, placed } = report
    const place = (to: string) => { if (!placed.includes(to)) placed.push(to) }
    try {
      log(`Moving the current files to ${safety}`)
      if (postgres) await dumpPostgres(config.databaseUrl!, databaseSchemaFor(config), join(safety, 'postgres.sqlite'))
      for (const n of [...(postgres ? [] : ['separe.db']), ...sideFiles(config, res.files)]) {
        for (const suf of ['', '-wal', '-shm']) moveAside(join(home, n + suf), safety, n + suf, moved)
      }
      if (archiveKey) moveAside(keyFile, safety, 'secret.key', moved)
      if (mediaFiles.length) moveAside(join(home, 'blobs'), safety, 'blobs', moved)
      if (archived.length) moveAside(join(home, 'archive'), safety, 'archive', moved)

      // Put the archive's files in place.
      if (postgres) {
        log('Copying the database into Postgres')
        const r = restorePostgres(config.databaseUrl!, databaseSchemaFor(config), mainDb, (l) => log(`  ${l}`))
        if (!r.ok) throw new SepareError(500, 'restore_failed', 'The Postgres copy did not verify; nothing was committed', { details: r, hint: `The previous database is unchanged; the safety copy is in ${safety}` })
        report.postgresReplaced = true
      } else {
        const to = join(home, 'separe.db')
        place(to)
        renameSync(mainDb, to)
      }
      for (const n of sideFiles(config, res.files)) { place(join(home, n)); renameSync(res.files.get(`db/${n}`)!, join(home, n)) }
      if (archiveKey) {
        mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 })
        place(keyFile)
        writeFileSync(keyFile, `${archiveKey}\n`, { mode: 0o600 })
        try { chmodSync(keyFile, 0o600) } catch { /* best effort */ }
      }
      if (mediaFiles.length) place(join(home, 'blobs'))
      for (const n of mediaFiles) {
        const rel = n.replace(/^media\/blobs\//, '')
        const to = join(home, 'blobs', ...rel.split('/'))
        mkdirSync(dirname(to), { recursive: true })
        renameSync(res.files.get(n)!, to)
      }
      if (archived.length) place(join(home, 'archive'))
      for (const n of archived) {
        const to = join(home, 'archive', ...n.slice('files/archive/'.length).split('/'))
        mkdirSync(dirname(to), { recursive: true })
        renameSync(res.files.get(n)!, to)
      }
      if (s3Files.length && config.s3) {
        log(`Uploading ${s3Files.length} S3 object(s)`)
        const s3 = new S3BlobStorage(config.s3, join(config.dataDir, 'cache', 'blobs'))
        let uploaded = 0
        for (const n of s3Files) {
          const key = n.slice('media/s3/'.length)
          if (await s3.existsAsync(key)) continue
          await s3.putAsync(key, readFileSync(res.files.get(n)!))
          uploaded++
        }
        log(`Uploaded ${uploaded} missing object(s)`)
      }
    } catch (e) {
      log(`The restore failed: ${(e as Error).message}`)
      rollbackRestore(config, report, log)
      const err = e as SepareError
      throw new SepareError(err.status ?? 500, err.code ?? 'restore_failed', `The restore failed and the previous files are back in place: ${err.message}`, {
        details: err.details, hint: err.hint ?? `Check the server log; the previous files were also kept in ${safety}`,
      })
    }
    return report
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

const DOCKER_MOUNT = 'In Docker, mount the file into the container and pass that path: docker compose run --rm --no-deps -v /root/<file>:/restore/<file>:ro separe backup server restore /restore/<file>'

/** Find an archive by path, file name or run id in the backup directory. */
export function findArchive(arg: string, backupDir: string): string {
  if (existsSync(arg) && statSync(arg).isFile()) {
    const file = resolve(arg)
    try { accessSync(file, constants.R_OK) } catch {
      throw new SepareError(403, 'archive_unreadable', `${file} cannot be read by this user`, { hint: 'Make the file readable (chmod 644 <file>); the Docker image runs as the user node (uid 1000), not as root' })
    }
    return file
  }
  const dir = join(backupDir, 'server')
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => /\.tar(\.enc)?$/.test(f)) : []
  const hit = names.find((f) => f === arg) ?? names.find((f) => arg.length >= 6 && f.replace(/\.tar(\.enc)?$/, '').endsWith(arg.slice(-6)))
  if (hit) return join(dir, hit)
  throw new SepareError(404, 'not_found', `No archive "${arg}" (not a file, and not in ${dir})`, { hint: `Pass the path of the .tar or .tar.enc file; download it from a target first if it is not on this server. ${DOCKER_MOUNT}` })
}

export { walk as walkFiles }
