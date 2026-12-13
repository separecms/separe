// TES-441: Restore from the Studio. A running server cannot replace its own databases (it holds them open and keeps
// content in memory), so the restore is split in two, like Discourse's admin restore and Home Assistant's Supervisor:
//
//   in the running server (StudioRestore, routes in src/server/routes/backups.ts)
//     review    read the archive, check every checksum, count what it holds, say what it replaces and whether it fits
//     start     verify again, switch to maintenance mode (503 + Retry-After), take a safety backup of the current state
//               (protected from retention until the admin confirms), write <home>/restore-pending.json, then either exit
//               with RESTORE_EXIT_CODE so the supervisor starts Separe again (Docker restart policy, systemd Restart=)
//               or, without a supervisor, stay in maintenance until someone restarts it ("on the next start")
//   at the next start, before any store opens (openAppWithRestore, called by start() in src/main.ts)
//     apply     restoreServer() — the code of `separe-server backup server restore` — with the pre-restore copy in
//               <home>/pre-restore-<time>/; a failure puts the previous files back
//     open      new App(): migrations run on the restored databases; if that fails, the previous files go back too
//     record    the result in meta 'instance.backups.restore' and the activity log; archives the restored database does
//               not know (the safety backup, newer archives on the server disk) are registered again
//
// The passphrase of an encrypted archive is kept in the marker sealed with the secret key, never in plain text, and is
// never logged. Agents read the status (get_server_backups { part: "restore" }); starting a restore is for people only.
// Guide: docs/self-hosting/server-backups.md#restore-from-the-studio. Design: internal/research-server-backups.md.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { env as vars, processEnvironment, type Environment } from '../config.ts'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import type { Config } from '../config.ts'
import type { User } from '../store/types.ts'
import { maintenanceHeld } from '../store/maintenance/lease.ts' // TES-460
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { VERSION } from '../version.ts'
import { sealSecret, openSecret } from '../lib/secrets.ts'
import { ensureSecretKey } from '../setup/secret-key.ts'
import { readServerArchive, archiveIsEncrypted } from './archive.ts'
import { sqliteProblem, sqliteTables } from './database.ts'
import { checkCompatibility, restorePlan, restoreServer, rollbackRestore, type RestoreReport } from './restore.ts'
import { serverBackups, type ServerBackups } from './service.ts'
import type { RunRow } from './store.ts'

/** The exit code that asks the supervisor for a restart (EX_TEMPFAIL): non-zero, so systemd's Restart=on-failure acts on it. */
export const RESTORE_EXIT_CODE = 75
export const PENDING_FILE = 'restore-pending.json'
export const APPLIED_FILE = 'restore-applied.json'
export const RESULT_KEY = 'instance.backups.restore'
const MAX_ATTEMPTS = 3

export type RestoreMode = 'restart' | 'next-start'
type PassSource = 'stored' | 'env' | 'typed' | null

interface RunSnapshot { id: string; source: string; actor: string | null; startedAt: string; finishedAt: string | null; bytes: number | null; originalBytes: number | null; media: boolean | null; details: Record<string, unknown>; verifiedAt: string | null; verifyStatus: string | null; verifyError: string | null }

export interface PendingRestore {
  version: 1
  restoreId: string
  mode: RestoreMode
  /** The local archive file (the server disk, or a copy downloaded from a target into <backups>/restore/). */
  archive: string
  /** The local copy is ours to delete after the restore. */
  tempArchive: boolean
  archiveId: string
  archiveFile: string
  archiveCreatedAt: string
  archiveVersion: string | null
  /** Sealed with the secret key ("enc:v1:…"), or null; with source "env" it is read from SEPARE_BACKUP_PASSPHRASE again. */
  passphrase: string | null
  passphraseSource: PassSource
  requestedBy: { id: string; email: string }
  requestedAt: string
  /** The runs the restored database needs to know: the safety backup (protected) and the restored archive itself. */
  safety: RunSnapshot | null
  restored: RunSnapshot | null
  attempts: number
}

export interface RestoreResult {
  restoreId: string
  status: 'ok' | 'failed'
  mode: RestoreMode
  archiveId: string
  archiveFile: string
  archiveCreatedAt: string
  archiveVersion: string | null
  serverVersion: string
  migrated: boolean
  requestedBy: { id: string; email: string }
  requestedAt: string
  appliedAt: string
  durationMs: number
  safetyBackupId: string | null
  /** <home>/pre-restore-<time>/: the files the restore replaced. */
  safetyDir: string | null
  warnings: string[]
  error: string | null
  code: string | null
  hint: string | null
  confirmedAt: string | null
  confirmedBy: string | null
}

interface Applied { result: RestoreResult; pending: PendingRestore | null; rollback: Pick<RestoreReport, 'moved' | 'placed' | 'postgresReplaced' | 'safetyDir'> | null }

export const homeOf = (config: { dataDir: string }) => config.dataDir
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')

function writeJson(file: string, data: unknown) {
  const tmp = `${file}.${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 })
  renameSync(tmp, file)
}
function readJson<T>(file: string): T | null {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T } catch { return null }
}
export const readPending = (config: { dataDir: string }) => readJson<PendingRestore>(join(homeOf(config), PENDING_FILE))

const snapshot = (r: RunRow | undefined): RunSnapshot | null => r ? { id: r.id, source: r.source, actor: r.actor, startedAt: r.startedAt, finishedAt: r.finishedAt, bytes: r.bytes, originalBytes: r.originalBytes, media: r.media, details: r.details, verifiedAt: r.verifiedAt, verifyStatus: r.verifyStatus, verifyError: r.verifyError } : null

// ------------------------------------------------------------------ supervisor

export interface Supervisor {
  /** A deliberate exit is followed by a start (a restart policy that acts on a non-zero exit code). */
  supervised: boolean
  kind: 'docker' | 'systemd' | 'other' | null
  /** How it was found: SEPARE_SUPERVISED, systemd's own Restart= setting, or nothing. */
  source: 'env' | 'systemd' | 'none'
  detail: string
  /** What an admin runs to restart it, when known. */
  restartCommand: string | null
}

const isContainer = () => existsSync('/.dockerenv') || existsSync('/run/.containerenv')

let systemdMemo: { unit: string | null; restart: string | null } | undefined
/** The systemd unit this process runs in and its Restart= setting (best effort: /proc/self/cgroup and `systemctl show`). */
function systemdUnit(): { unit: string | null; restart: string | null } {
  if (systemdMemo) return systemdMemo
  let unit: string | null = null, restart: string | null = null
  try {
    const m = /\/([^/\s]+\.service)\s*$/m.exec(readFileSync('/proc/self/cgroup', 'utf8'))
    unit = m?.[1] ?? null
    if (unit) {
      const r = spawnSync('systemctl', ['show', '-p', 'Restart', '--value', unit], { encoding: 'utf8', timeout: 2000 })
      restart = r.status === 0 ? r.stdout.trim() || null : null
    }
  } catch { /* not Linux, or no systemctl */ }
  return (systemdMemo = { unit, restart })
}

/**
 * TES-441: is there a supervisor that starts Separe again after it exits on purpose? SEPARE_SUPERVISED decides when set
 * (docker-compose.yml and the generated systemd unit set it; 0 turns the restart off). Otherwise a systemd service is
 * asked for its Restart= setting (on-failure and always restart after exit code 75). A container without the variable
 * cannot see its own restart policy, and a terminal has none: both get "restore on the next start".
 */
export function detectSupervisor(env: Environment = processEnvironment(), probe: () => { unit: string | null; restart: string | null } = systemdUnit): Supervisor {
  const v = vars.raw('SEPARE_SUPERVISED', env)?.toLowerCase()
  const inSystemd = vars.isSet('INVOCATION_ID', env)
  const container = isContainer()
  const cmd = (kind: Supervisor['kind'], unit?: string | null) => kind === 'docker' ? 'docker compose restart separe' : kind === 'systemd' ? `sudo systemctl restart ${(unit ?? 'separe.service').replace(/\.service$/, '')}` : null
  if (v && ['0', 'false', 'no', 'off'].includes(v)) {
    const kind = inSystemd ? 'systemd' : container ? 'docker' : null
    return { supervised: false, kind, source: 'env', detail: 'SEPARE_SUPERVISED=0: Separe does not restart itself', restartCommand: cmd(kind, inSystemd ? probe().unit : null) }
  }
  if (v) {
    const kind = v === 'docker' || v === 'systemd' ? v : inSystemd ? 'systemd' : container ? 'docker' : 'other'
    return { supervised: true, kind, source: 'env', detail: `SEPARE_SUPERVISED=${v}: a supervisor starts Separe again when it exits`, restartCommand: cmd(kind, kind === 'systemd' ? probe().unit : null) }
  }
  if (inSystemd) {
    const { unit, restart } = probe()
    const ok = restart === 'on-failure' || restart === 'always'
    return { supervised: ok, kind: 'systemd', source: restart ? 'systemd' : 'none', detail: restart ? `systemd ${unit ?? 'service'} has Restart=${restart}${ok ? '' : ': it does not start Separe again after it exits'}` : 'Runs under systemd, but its Restart= setting could not be read', restartCommand: cmd('systemd', unit) }
  }
  if (container) return { supervised: false, kind: 'docker', source: 'none', detail: 'Runs in a container without SEPARE_SUPERVISED: Separe cannot see the container\'s restart policy', restartCommand: cmd('docker') }
  return { supervised: false, kind: null, source: 'none', detail: 'No supervisor found (started from a terminal or a process manager Separe does not know)', restartCommand: null }
}

// ------------------------------------------------------------------ the next start

/**
 * Server start (src/main.ts), after the secret key is loaded and before any store opens: apply a pending restore.
 * Returns null when there is none. Also picks up a result an earlier start applied but could not record.
 */
export async function applyPendingRestore(config: Config, o: { secretFromEnv: boolean; log?: (l: string) => void }): Promise<Applied | null> {
  const log = o.log ?? ((l: string) => console.log(`  ${l}`))
  const home = homeOf(config)
  const appliedFile = join(home, APPLIED_FILE)
  const pendingFile = join(home, PENDING_FILE)
  if (!existsSync(pendingFile)) {
    const left = readJson<Applied>(appliedFile)
    return left ? { ...left, rollback: null } : null
  }
  const p = readJson<PendingRestore>(pendingFile)
  if (!p || p.version !== 1) {
    renameSync(pendingFile, join(home, `restore-pending.invalid-${stamp()}.json`))
    log('Restore: the pending restore file is unreadable; it was set aside and nothing was restored')
    return null
  }
  p.attempts = (p.attempts ?? 0) + 1
  writeJson(pendingFile, p)
  const t0 = Date.now()
  const result: RestoreResult = {
    restoreId: p.restoreId, status: 'failed', mode: p.mode, archiveId: p.archiveId, archiveFile: p.archiveFile, archiveCreatedAt: p.archiveCreatedAt, archiveVersion: p.archiveVersion,
    serverVersion: VERSION, migrated: false, requestedBy: p.requestedBy, requestedAt: p.requestedAt, appliedAt: nowIso(), durationMs: 0, safetyBackupId: p.safety?.id ?? null,
    safetyDir: null, warnings: [], error: null, code: null, hint: null, confirmedAt: null, confirmedBy: null,
  }
  let rollback: Applied['rollback'] = null
  if (p.attempts > MAX_ATTEMPTS) {
    Object.assign(result, { code: 'restore_interrupted', error: `The restore was started ${MAX_ATTEMPTS} times without finishing; it was not tried again`, hint: 'Check the server log and the pre-restore-* directories in the data directory; restore with `separe-server backup server restore` (server stopped), or restore the safety backup' })
  } else {
    log(`Restore: applying ${p.archiveFile} (requested by ${p.requestedBy.email} at ${p.requestedAt})`)
    try {
      let passphrase: string | undefined
      if (p.passphraseSource === 'env') {
        passphrase = vars.secret('SEPARE_BACKUP_PASSPHRASE')
        if (!passphrase) throw new SepareError(400, 'passphrase_required', 'The archive is encrypted and SEPARE_BACKUP_PASSPHRASE is no longer set', { hint: 'Set SEPARE_BACKUP_PASSPHRASE again and restore from the Studio once more' })
      } else if (p.passphrase) {
        passphrase = openSecret(p.passphrase, 'passphrase')
        if (!passphrase) throw new SepareError(400, 'passphrase_required', 'The sealed passphrase of the pending restore cannot be opened (was the secret key changed?)', { hint: 'Restore from the Studio once more and type the passphrase' })
      }
      // The archive may bring its own secret key file: read the key again afterwards (a variable always wins).
      if (!o.secretFromEnv) vars.unset('SEPARE_SECRET_KEY')
      let report: RestoreReport
      try { report = await restoreServer(config, p.archive, { passphrase, force: true, log: (l) => log(`Restore: ${l}`) }) } finally { if (!o.secretFromEnv) ensureSecretKey(config, processEnvironment(), log) }
      rollback = { moved: report.moved, placed: report.placed, postgresReplaced: report.postgresReplaced, safetyDir: report.safetyDir }
      Object.assign(result, { status: 'ok', safetyDir: report.safetyDir, warnings: report.warnings, migrated: checkCompatibility({ separeVersion: report.separeVersion }).migrate })
      log(`Restore: done; the previous files are in ${report.safetyDir}`)
    } catch (e) {
      const err = e as SepareError
      Object.assign(result, { code: err.code ?? 'restore_failed', error: err.message, hint: err.hint ?? 'Check the server log' })
      log(`Restore: FAILED (${err.message}); the server starts on its previous files`)
    }
  }
  result.durationMs = Date.now() - t0
  const applied: Applied = { result, pending: p, rollback }
  writeJson(appliedFile, { ...applied, rollback: null })
  rmSync(pendingFile, { force: true })
  if (p.tempArchive) rmSync(p.archive, { force: true })
  return applied
}

/**
 * Server start: apply a pending restore, open the App and record the result. When the App cannot open the restored
 * files (a migration fails), the previous files are put back and the App opens on them.
 */
export async function openAppWithRestore(config: Config, makeApp: (c: Config) => App, o: { secretFromEnv: boolean; log?: (l: string) => void }): Promise<App> {
  const log = o.log ?? ((l: string) => console.log(`  ${l}`))
  const applied = await applyPendingRestore(config, o)
  let app: App
  try { app = makeApp(config) } catch (e) {
    if (!applied?.rollback || applied.result.status !== 'ok') throw e
    log(`Restore: the server cannot start on the restored files (${(e as Error).message}); putting the previous files back`)
    if (!o.secretFromEnv) vars.unset('SEPARE_SECRET_KEY')
    try { rollbackRestore(config, applied.rollback, (l) => log(`Restore: ${l}`)) } finally { if (!o.secretFromEnv) ensureSecretKey(config, processEnvironment(), log) }
    Object.assign(applied.result, { status: 'failed', code: 'restore_start_failed', error: `The server could not start on the restored files: ${(e as Error).message}`, hint: 'The previous files are back in place. Check the server log; the archive may need a newer Separe, or restore another archive' })
    app = makeApp(config)
  }
  if (applied) recordRestoreResult(app, applied)
  return app
}

/** Record a restore applied at start: the result, the activity log, and the archives the database must know again. */
export function recordRestoreResult(app: App, applied: Applied) {
  const svc = serverBackups(app)
  const { result, pending } = applied
  try { adoptArchives(svc, pending, result) } catch (e) { console.warn(`[separe] restore: could not register the archives again: ${(e as Error).message}`) }
  const prev = lastResults(svc)
  svc.runs.setMeta(RESULT_KEY, JSON.stringify({ last: result, history: [result, ...prev.history.filter((r) => r.restoreId !== result.restoreId)].slice(0, 10) }))
  const actor = { kind: 'user' as const, id: result.requestedBy.id, label: result.requestedBy.email }
  const details = { restoreId: result.restoreId, archive: result.archiveId, file: result.archiveFile, mode: result.mode, safetyBackup: result.safetyBackupId, requestedAt: result.requestedAt }
  // The "requested" and "started" entries were written to the database the restore replaced: write them here again.
  app.activity.record({ action: 'backups.server.restore.requested', actor, details })
  app.activity.record({ action: result.status === 'ok' ? 'backups.server.restore.finished' : 'backups.server.restore.failed', actor, details: { ...details, durationMs: result.durationMs, migrated: result.migrated, error: result.error, code: result.code, safetyDir: result.safetyDir } })
  rmSync(join(homeOf(app.config), APPLIED_FILE), { force: true })
}

/**
 * After a restore the database is the archive's: it does not know the safety backup or archives made after it, and
 * its copy of the restored archive's own run still says "running". Register them again from the pending restore and
 * from the summaries next to the archives on the server disk; forget server-disk archives whose file is gone.
 */
function adoptArchives(svc: ServerBackups, pending: PendingRestore | null, result: RestoreResult) {
  for (const s of [pending?.restored, pending?.safety]) {
    if (!s) continue
    const keep = s.id === pending?.safety?.id && result.status === 'ok'
    const { protect: _p, progress: _g, ...rest } = s.details as Record<string, unknown>
    svc.runs.adopt({ ...s, details: keep ? { ...rest, protect: { reason: 'safety', restoreId: result.restoreId, at: result.appliedAt } } : rest })
  }
  adoptDiskArchives(svc)
}

/**
 * TES-750: this server's records of the archives a target other than the server disk holds, read before a restore
 * replaces the database. The restored database's copy of the restored archive's own run has no targets (it was copied
 * while the run was still running); with these records a restore on the same server still knows where it is stored.
 */
export function heldArchiveRuns(svc: ServerBackups): RunSnapshot[] {
  return svc.runs.archives(10_000).filter((r) => ((r.details.targets ?? []) as { id: string; ok: boolean }[]).some((t) => t.id !== 'local' && t.ok))
    .map((r) => snapshot(r)!)
}

/**
 * After any restore (the Studio's, or `separe-server backup server restore`, TES-450): register the archives on the
 * server disk from the summaries next to them (the restored archive's own run, archives made after it), forget
 * server-disk archives whose file is gone, and mark a restored archive that no target of this server has as not on
 * this server. TES-750: `held` (heldArchiveRuns before the restore) gives back the targets of the runs the restored
 * database knows, so an archive held only by another target of this server is not marked.
 */
export function adoptDiskArchives(svc: ServerBackups, held: RunSnapshot[] = []) {
  for (const s of held) {
    if (!svc.runs.get(s.id)) continue // an archive made after the restored one: the restored database never had it
    const { protect: _p, progress: _g, notOnThisServer: _n, ...rest } = s.details as Record<string, unknown>
    svc.runs.adopt({ ...s, details: rest })
  }
  const dir = svc.archiveDir
  const files = new Set(existsSync(dir) ? readdirSync(dir).filter((f) => /\.tar(\.enc)?$/.test(f)) : [])
  for (const f of files) {
    const sum = readJson<{ id: string; file: string; createdAt: string; separeVersion?: string; bytes?: number; sha256?: string; originalBytes?: number; encrypted?: boolean; secretKey?: boolean; media?: boolean; compression?: unknown }>(join(dir, `${f}.json`))
    if (!sum?.id || sum.file !== f) continue
    const row = svc.runs.get(sum.id)
    // A run the restore recorded from the archive's manifest (settleArchiveRun) has no targets yet: the summary adds the disk.
    if (row && row.status === 'ok' && !row.deletedAt && ((row.details.targets ?? []) as unknown[]).length) continue
    svc.runs.adopt({ id: sum.id, source: row?.source ?? 'adopted', actor: row?.actor ?? null, startedAt: sum.createdAt, finishedAt: row?.finishedAt ?? sum.createdAt, bytes: sum.bytes ?? statSync(join(dir, f)).size, originalBytes: sum.originalBytes ?? null, media: sum.media ?? null,
      details: { file: f, sha256: sum.sha256, encrypted: !!sum.encrypted, secretKey: !!sum.secretKey, compression: sum.compression ?? null, separeVersion: sum.separeVersion ?? null, targets: [{ id: 'local', name: 'Server disk', kind: 'local', ok: true, key: `server/${f}` }], adopted: true } })
  }
  for (const r of svc.runs.archives(10_000)) {
    const targets = (r.details.targets ?? []) as { id: string; ok: boolean }[]
    // TES-745: an archive no target of this server holds (the server disk lacks its file, no other target has it, or it
    // is the restored archive's own run, recorded with no targets by settleArchiveRun): made elsewhere, as after a move
    // to a new server from a mounted file. It stays in the history as what the data came from, but it is not a backup
    // of this server: not listed, and not its last backup (RunStore.lastServer and doctor skip it).
    if (!targets.length || (targets.every((t) => t.id === 'local' || !t.ok) && !files.has(String(r.details.file)))) {
      svc.runs.setDetails(r.id, { notOnThisServer: true })
      svc.runs.markDeleted(r.id)
    }
  }
}

function lastResults(svc: ServerBackups): { last: RestoreResult | null; history: RestoreResult[] } {
  try { const v = JSON.parse(svc.runs.meta(RESULT_KEY) ?? 'null'); return { last: v?.last ?? null, history: Array.isArray(v?.history) ? v.history : [] } } catch { return { last: null, history: [] } }
}

// ------------------------------------------------------------------ the running server

export type Phase = 'verifying' | 'backing-up' | 'scheduling' | 'restarting' | 'pending-restart' | 'failed'
export interface JobState { restoreId: string; phase: Phase; message: string; mode: RestoreMode; archiveId: string; archiveFile: string; startedAt: string; by: string; safetyBackupId: string | null; error: string | null; code: string | null; hint: string | null; restartAt: string | null }

const PHASE_MESSAGE: Record<Phase, string> = {
  verifying: 'Verifying the archive', 'backing-up': 'Backing up the current state', scheduling: 'Preparing the restore', restarting: 'Restarting to apply the restore',
  'pending-restart': 'Waiting for a restart: the restore is applied when the server starts', failed: 'The restore did not start',
}

const instances = new WeakMap<App, StudioRestore>()
export function studioRestore(app: App): StudioRestore {
  let s = instances.get(app)
  if (!s) instances.set(app, (s = new StudioRestore(app)))
  return s
}

export class StudioRestore {
  app: App
  #state: JobState | null = null
  /** Tests wait on the job; the server does not. */
  done: Promise<void> = Promise.resolve()
  /** Delay before the exit, so the Studio sees "Restarting" first. */
  restartDelayMs = 1500
  /** Overridable for tests. */
  detect: () => Supervisor = () => detectSupervisor()

  constructor(app: App) { this.app = app }
  get svc() { return serverBackups(this.app) }
  get home() { return homeOf(this.app.config) }
  /** What the confirmation field must say: the host of the site address. */
  get confirmText() { try { return new URL(this.app.config.publicUrl).host } catch { return 'restore' } }

  supervisor(): Supervisor & { canRestart: boolean } {
    const s = this.detect()
    return { ...s, canRestart: s.supervised && !!this.app.restartHandler }
  }

  status() {
    const pending = readPending(this.app.config)
    const { last } = lastResults(this.svc)
    return {
      maintenance: this.app.maintenance,
      job: this.#state ? { ...this.#state } : null,
      pending: pending ? { restoreId: pending.restoreId, mode: pending.mode, archiveId: pending.archiveId, archiveFile: pending.archiveFile, archiveCreatedAt: pending.archiveCreatedAt, requestedBy: pending.requestedBy.email, requestedAt: pending.requestedAt, passphrase: pending.passphraseSource, safetyBackupId: pending.safety?.id ?? null, attempts: pending.attempts } : null,
      last,
      supervisor: this.supervisor(),
      confirmText: this.confirmText,
      exitCode: RESTORE_EXIT_CODE,
      serverVersion: VERSION,
    }
  }

  #passphrase(encrypted: boolean, typed: unknown): { pass: string | undefined; source: PassSource } {
    if (!encrypted) return { pass: undefined, source: null }
    if (typeof typed === 'string' && typed !== '') return { pass: typed, source: 'typed' }
    const src = this.svc.passphraseSource()
    const pass = this.svc.passphrase() ?? undefined
    return pass ? { pass, source: src } : { pass: undefined, source: null }
  }

  /** The review: what the archive holds, whether it fits, what a restore replaces. Reads and checks the whole archive. */
  async review(id: string, typed?: unknown) {
    const svc = this.svc
    const r = svc.archiveRun(id)
    if (typed !== undefined && typeof typed !== 'string') throw new SepareError(400, 'bad_request', 'passphrase must be a string')
    return svc.exclusive(async () => {
      const dir = join(svc.workDir, `review-${randomBytes(4).toString('hex')}`)
      try {
        const copy = await svc.localCopy(r, dir)
        const encrypted = archiveIsEncrypted(copy.file)
        const { pass, source } = this.#passphrase(encrypted, typed)
        if (encrypted && !pass) throw new SepareError(400, 'passphrase_required', 'This archive is encrypted and no passphrase is stored on this server', { hint: 'Type the passphrase the archive was made with' })
        let res
        try { res = await readServerArchive(copy.file, { passphrase: pass, dir: join(dir, 'x'), extract: (n) => n.startsWith('db/') }) } catch (e) {
          if ((e as SepareError).code === 'backup_decrypt_failed' && source !== 'typed') throw new SepareError(422, 'backup_decrypt_failed', `The ${source === 'env' ? 'SEPARE_BACKUP_PASSPHRASE' : 'stored'} passphrase does not open this archive (it was made with another one)`, { details: { passphrase: source }, hint: 'Type the passphrase the archive was made with' })
          throw e
        }
        const m = res.manifest
        const databases = [...res.files].map(([name, f]) => { const problem = sqliteProblem(f); return problem ? { name, ok: false, problem, bytes: statSync(f).size } : { name, ok: true, bytes: statSync(f).size, ...sqliteTables(f) } })
        const problems = [...res.problems, ...databases.filter((d) => !d.ok).map((d) => `${d.name}: ${d.problem}`)]
        const main = res.files.get('db/postgres.sqlite') ?? res.files.get('db/separe.db')
        let compatibility: { ok: boolean; migrate: boolean; code: string | null; message: string; hint: string | null }
        try {
          const c = checkCompatibility(m)
          compatibility = { ok: true, migrate: c.migrate, code: null, hint: null, message: c.migrate ? `Made by Separe ${m.separeVersion}: the server migrates the databases to ${VERSION} when it starts` : `Made by this version of Separe (${VERSION})` }
        } catch (e) { const err = e as SepareError; compatibility = { ok: false, migrate: false, code: err.code, message: err.message, hint: err.hint ?? null } }
        const { plan, warnings } = restorePlan(this.app.config, m, m.entries.map((e) => e.name))
        if (m.encrypted && !m.secretKey) warnings.push('The archive has no secret key: the server keeps its current one')
        return {
          archive: { id: r.id, file: String(r.details.file), createdAt: m.createdAt, separeVersion: m.separeVersion, bytes: r.bytes, originalBytes: m.totals.size, entries: m.entries.length, target: copy.target,
            encrypted: m.encrypted, secretKey: m.secretKey, database: m.database, compression: m.compression, media: m.media },
          ok: problems.length === 0 && compatibility.ok,
          integrity: { ok: problems.length === 0, problems },
          databases,
          counts: { archive: main ? countsOf(main) : null, current: this.#currentCounts() },
          compatibility,
          plan, warnings,
          passphrase: { needed: encrypted, source },
          safetyBackup: { encrypted: svc.settings().encrypt, media: svc.settings().media, targets: svc.targetRecords().filter((t) => t.enabled).map((t) => t.name) },
          supervisor: this.supervisor(),
          confirmText: this.confirmText,
        }
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  }

  #currentCounts() {
    const one = (sql: string) => { try { return Number((this.app.admin.db.prepare(sql).get() as { n: number }).n) } catch { return null } }
    return { projects: one('SELECT COUNT(*) AS n FROM projects'), organizations: one('SELECT COUNT(*) AS n FROM organizations'), users: one('SELECT COUNT(*) AS n FROM users'), documents: one('SELECT COUNT(*) AS n FROM documents') }
  }

  /** Start a restore. Returns at once; the status follows the job. */
  start(o: { id: string; user: User; passphrase?: unknown; mode?: unknown }) {
    const svc = this.svc
    if (this.#state && this.#state.phase !== 'failed') throw new SepareError(409, 'restore_running', 'A restore is already in progress', { details: { phase: this.#state.phase }, hint: 'Follow it with GET /v1/instance/backups/restore' })
    if (readPending(this.app.config)) throw new SepareError(409, 'restore_pending', 'A restore waits for the next start of the server', { hint: 'Restart the server to apply it, or cancel it (POST /v1/instance/backups/restore/cancel)' })
    if (svc.progress) throw new SepareError(409, 'backup_running', 'A server backup is running', { details: { runId: svc.progress.runId }, hint: 'Wait for it to finish, then restore' })
    if (maintenanceHeld(this.app)) throw new SepareError(409, 'maintenance_busy', 'A database maintenance action is running', { details: { reason: 'maintenance' }, hint: 'Wait for it to finish (Server admin › Database & storage › Maintenance shows its progress), then restore' }) // TES-460
    if (o.passphrase !== undefined && typeof o.passphrase !== 'string') throw new SepareError(400, 'bad_request', 'passphrase must be a string')
    const sup = this.supervisor()
    const mode: RestoreMode = o.mode === undefined ? (sup.canRestart ? 'restart' : 'next-start') : o.mode === 'restart' || o.mode === 'next-start' ? o.mode : (() => { throw new SepareError(400, 'bad_request', 'mode must be "restart" or "next-start"') })()
    if (mode === 'restart' && !sup.canRestart) {
      throw new SepareError(409, 'restart_unavailable', `Separe cannot restart itself here: ${sup.detail}`, { details: { supervisor: sup },
        hint: 'Use mode "next-start" and restart the server yourself, or set SEPARE_SUPERVISED=1 where a supervisor starts Separe again after it exits (Docker restart policy, systemd Restart=on-failure)' })
    }
    const r = svc.archiveRun(o.id)
    if (!svc.settings().localEnabled && !svc.targetRecords().some((t) => t.enabled)) throw new SepareError(409, 'backup_target_missing', 'No backup target is on, so no safety backup can be made', { hint: 'Turn on a target in Server admin › Backups › Settings' })
    const restoreId = newId('rst')
    this.#state = { restoreId, phase: 'verifying', message: PHASE_MESSAGE.verifying, mode, archiveId: r.id, archiveFile: String(r.details.file), startedAt: nowIso(), by: o.user.email, safetyBackupId: null, error: null, code: null, hint: null, restartAt: null }
    const actor = { kind: 'user' as const, id: o.user.id, label: o.user.email }
    this.app.activity.record({ action: 'backups.server.restore.requested', actor, details: { restoreId, archive: r.id, file: r.details.file, mode } })
    this.done = this.#run(r, o.user, o.passphrase as string | undefined, mode, restoreId).catch(() => { /* recorded in the state */ })
    return this.status()
  }

  #step(phase: Phase, extra: Partial<JobState> = {}) { if (this.#state) Object.assign(this.#state, { phase, message: PHASE_MESSAGE[phase], ...extra }) }

  async #run(r: RunRow, user: User, typed: string | undefined, mode: RestoreMode, restoreId: string) {
    const svc = this.svc
    const actor = { kind: 'user' as const, id: user.id, label: user.email }
    const restoreDir = join(svc.backupDir, 'restore', restoreId)
    const protectedHere = !r.details.protect
    let markerWritten = false
    let archivePath = ''
    let tempArchive = false
    try {
      // The archive being restored must not be pruned by the safety backup's retention.
      if (protectedHere) svc.runs.setDetails(r.id, { protect: { reason: 'restoring', restoreId, at: nowIso() } })
      // 1. Verify the whole archive (a local copy that stays until the next start).
      const v = await svc.exclusive(async () => {
        const copy = await svc.localCopy(r, restoreDir)
        archivePath = copy.file; tempArchive = copy.temp
        const encrypted = archiveIsEncrypted(copy.file)
        const { pass, source } = this.#passphrase(encrypted, typed)
        if (encrypted && !pass) throw new SepareError(400, 'passphrase_required', 'This archive is encrypted and no passphrase is stored on this server', { hint: 'Type the passphrase the archive was made with' })
        const tmp = join(restoreDir, 'check')
        try {
          const res = await readServerArchive(copy.file, { passphrase: pass, dir: tmp, extract: (n) => n.startsWith('db/') })
          const problems = [...res.problems, ...[...res.files].map(([n, f]) => { const p = sqliteProblem(f); return p ? `${n}: ${p}` : null }).filter((x): x is string => !!x)]
          if (problems.length) throw new SepareError(422, 'invalid_backup', `The archive is damaged: ${problems.slice(0, 3).join('; ')}`, { details: { problems }, hint: 'Nothing was changed. Restore another archive, or another copy of this one' })
          return { pass, source, migrate: checkCompatibility(res.manifest).migrate }
        } finally { rmSync(tmp, { recursive: true, force: true }) }
      })
      // 2. Maintenance mode, then the safety backup of the current state.
      this.app.maintenance = { reason: 'restore', restoreId, since: nowIso(), message: 'Separe is being restored from a backup. It is back in a few minutes.', retryAfter: 30 }
      this.#step('backing-up')
      const { done } = await svc.run({ source: 'restore', actor: user.email })
      const safety = await done
      svc.runs.setDetails(safety.id, { protect: { reason: 'safety', restoreId, at: nowIso() } })
      this.#step('scheduling', { safetyBackupId: safety.id })
      // 3. The marker the next start applies. The passphrase is sealed with the secret key (never stored in plain text).
      const pending: PendingRestore = {
        version: 1, restoreId, mode, archive: archivePath, tempArchive, archiveId: r.id, archiveFile: String(r.details.file), archiveCreatedAt: r.startedAt,
        archiveVersion: (r.details.separeVersion as string | undefined) ?? null, passphrase: v.pass && v.source !== 'env' ? sealSecret(v.pass) : null, passphraseSource: v.source,
        requestedBy: { id: user.id, email: user.email }, requestedAt: this.#state?.startedAt ?? nowIso(), safety: snapshot(svc.runs.get(safety.id)), restored: snapshot(svc.runs.get(r.id)), attempts: 0,
      }
      mkdirSync(this.home, { recursive: true, mode: 0o700 })
      writeJson(join(this.home, PENDING_FILE), pending)
      markerWritten = true
      this.app.activity.record({ action: 'backups.server.restore.started', actor, details: { restoreId, archive: r.id, mode, safetyBackup: safety.id, migrate: v.migrate } })
      // 4. Restart now, or wait for one.
      if (mode === 'restart') {
        this.#step('restarting', { restartAt: new Date(Date.now() + this.restartDelayMs).toISOString() })
        this.app.maintenance = { ...this.app.maintenance, message: 'Separe is restarting to apply a restore. It is back in a few minutes.', retryAfter: 30 }
        console.log(`  Restore: restarting to apply ${r.details.file} (exit code ${RESTORE_EXIT_CODE}; the supervisor starts Separe again)`)
        const t = setTimeout(() => this.app.restartHandler?.(RESTORE_EXIT_CODE), this.restartDelayMs)
        t.unref?.()
      } else {
        this.#step('pending-restart')
        this.app.maintenance = { ...this.app.maintenance, message: 'Separe waits for a restart to apply a restore from a backup.', retryAfter: 60 }
        console.log(`  Restore: ${r.details.file} is applied at the next start. Restart Separe now (it stays in maintenance mode until then).`)
      }
    } catch (e) {
      const err = e as SepareError
      this.app.maintenance = null
      if (markerWritten) rmSync(join(this.home, PENDING_FILE), { force: true })
      rmSync(restoreDir, { recursive: true, force: true })
      if (protectedHere) this.#unprotect(r.id)
      if (this.#state?.safetyBackupId) this.#unprotect(this.#state.safetyBackupId)
      this.#step('failed', { error: err.message, code: err.code ?? 'restore_failed', hint: err.hint ?? 'Check the server log' })
      this.app.activity.record({ action: 'backups.server.restore.failed', actor, details: { restoreId, archive: r.id, error: err.message, code: err.code ?? null } })
      console.warn(`[separe] restore from the Studio failed before the restart: ${err.message}`)
      throw e
    }
  }

  #unprotect(id: string) {
    const row = this.svc.runs.get(id)
    if (!row?.details.protect) return
    const { protect: _p, ...rest } = row.details
    this.svc.runs.replaceDetails(id, rest)
  }

  /** Cancel a restore that waits for the next start (or clear a failed one). */
  cancel(user: User) {
    const pending = readPending(this.app.config)
    if (!pending && this.#state?.phase !== 'failed') throw new SepareError(409, 'no_pending_restore', this.#state ? `The restore cannot be cancelled now (${this.#state.message.toLowerCase()})` : 'No restore is waiting', { hint: 'GET /v1/instance/backups/restore shows the state' })
    if (pending) {
      rmSync(join(this.home, PENDING_FILE), { force: true })
      if (pending.tempArchive) rmSync(join(this.svc.backupDir, 'restore', pending.restoreId), { recursive: true, force: true })
      this.#unprotect(pending.archiveId)
      if (pending.safety) this.#unprotect(pending.safety.id)
      this.app.activity.record({ action: 'backups.server.restore.cancelled', actor: { kind: 'user', id: user.id, label: user.email }, details: { restoreId: pending.restoreId, archive: pending.archiveId } })
    }
    this.app.maintenance = null
    this.#state = null
    return this.status()
  }

  /** The admin checked the restored server: the safety backup goes back under the retention, and the result is acknowledged. */
  confirm(user: User) {
    const svc = this.svc
    const { last, history } = lastResults(svc)
    if (!last) throw new SepareError(409, 'no_restore', 'No restore to confirm', { hint: 'GET /v1/instance/backups/restore shows the last one' })
    if (!last.confirmedAt) {
      for (const r of svc.runs.archives(10_000)) if ((r.details.protect as { restoreId?: string } | undefined)?.restoreId === last.restoreId) this.#unprotect(r.id)
      Object.assign(last, { confirmedAt: nowIso(), confirmedBy: user.email })
      svc.runs.setMeta(RESULT_KEY, JSON.stringify({ last, history: history.map((h) => (h.restoreId === last.restoreId ? last : h)) }))
      this.app.activity.record({ action: 'backups.server.restore.confirmed', actor: { kind: 'user', id: user.id, label: user.email }, details: { restoreId: last.restoreId, status: last.status } })
    }
    return this.status()
  }
}

/** Projects, organizations, users and documents in a database file of an archive (null where a table is missing). */
function countsOf(file: string) {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const one = (t: string) => { try { return Number((db!.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n) } catch { return null } }
    return { projects: one('projects'), organizations: one('organizations'), users: one('users'), documents: one('documents') }
  } catch { return null } finally { db?.close() }
}
