// TES-430: server backups. One instance per App (serverBackups(app)), used by the routes, the MCP tools, the CLI,
// the scheduler and the doctor. Guide: docs/self-hosting/server-backups.md.
//
//   settings   meta 'instance.backups' (normalized here; secrets sealed with SEPARE_SECRET_KEY, never returned)
//   schedule   meta 'instance.backups.state' { nextRunAt } (compare-and-set: one process runs a slot)
//   history    backup_runs (src/backups/store.ts); a server archive is a run with status ok and no deleted_at
//   archives   <backupDir>/server/<file> on the built-in target, `server/<file>` (+ `.json` summary) on the others
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, statfsSync, copyFileSync, createReadStream, writeFileSync } from 'node:fs'
import { env as vars, processEnvironment } from '../config.ts'
import { maintenanceHeld } from '../store/maintenance/lease.ts' // TES-460
import { join, relative, sep, resolve, isAbsolute } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Readable } from 'node:stream'
import type { App } from '../server/context.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { pageInfo } from '../lib/paging.ts' // TES-539
import { nowIso } from '../lib/ids.ts'
import { Mutex } from '../lib/mutex.ts'
import { VERSION } from '../version.ts'
import { sealSecret, openSecret, secretKeyMaterial } from '../lib/secrets.ts'
import { kindsFor, prepareTarget, checkTargetName, buildTarget, kindSpec, OPERATOR, publicTarget, type TargetRecord, type SaveContext } from '../dataops/targets/index.ts'
import { failedTest, type BackupTarget, type TestResult } from '../dataops/targets/types.ts'
import { parseSchedule, applyRetention, checkRetention } from '../dataops/retention.ts'
import { DataOpsStore } from '../dataops/store.ts'
import { S3BlobStorage } from '../media/s3-blobs.ts'
import { ArchiveWriter, readServerArchive, archiveIsEncrypted, archiveFileName, type ServerManifest } from './archive.ts'
import { analyticsPlace } from '../analytics/target.ts'
import { copySqlite, dumpPostgres, sqliteProblem, sqliteTables } from './database.ts'
import { resolveCompression, checkPassphrase, zstdAvailable, type CompressionChoice } from './codec.ts'
import { RunStore, historyPaging, type RunRow, type HistoryQuery, type RunStatus, type RunKind } from './store.ts'
import { SETTINGS_KEY } from './policy.ts'
import { organizationBackups } from './organization.ts' // TES-925
import { S3_MEDIA, s3MediaInUse, isLocalEndpoint, mediaCopyWarning, type S3MediaSetting } from './media-copy.ts' // TES-706
import { serverBackupFailedEmail } from '../email/templates.ts'
import { notifyPerson, studio } from '../email/notices.ts' // TES-530

const STATE_KEY = 'instance.backups.state'
export const FREQUENCIES = ['off', 'hourly', 'every6h', 'every12h', 'daily', 'weekly'] as const
export type Frequency = (typeof FREQUENCIES)[number]
const COMPRESSIONS = ['auto', 'zstd', 'gzip', 'none'] as const

export interface Retention { keepLast: number; keepDaily?: number; keepWeekly?: number; keepMonthly?: number }

export interface Settings {
  frequency: Frequency
  /** HH:MM, UTC: the time of a daily or weekly run (hourly runs use its minute). */
  time: string
  /** 0 = Sunday … 6 = Saturday (weekly). */
  weekday: number
  retention: Retention
  media: boolean
  /** S3 media: a list of the bucket's keys, a full copy in the archive, or auto (default: a copy when the bucket is on this server, TES-706). */
  s3Media: S3MediaSetting
  compression: CompressionChoice
  /** Project snapshot datasets (src/backups/policy.ts). */
  projectCompression: CompressionChoice
  encrypt: boolean
  /** Sealed passphrase ("enc:v1:…"), or null. SEPARE_BACKUP_PASSPHRASE wins. */
  passphrase: string | null
  includeSecretKey: boolean
  notify: boolean
  /** Warn when the backup disk has less free space than this (percent). */
  diskWarnPercent: number
  localEnabled: boolean
  targets: (TargetRecord & { enabled: boolean })[]
  projects: Record<string, { disabled: true; reason: string; by: string; at: string }>
}

export const DEFAULTS: Omit<Settings, 'targets' | 'projects'> = {
  frequency: 'off', time: '03:00', weekday: 0, retention: { keepLast: 7, keepDaily: 7, keepWeekly: 4, keepMonthly: 6 }, media: true, s3Media: 'auto',
  compression: 'auto', projectCompression: 'auto', encrypt: false, passphrase: null, includeSecretKey: true, notify: true, diskWarnPercent: 10, localEnabled: true,
}

const bad = (message: string, hint?: string, details?: unknown) => new SepareError(400, 'invalid_backup_settings', message, { hint, details })

export function cronOf(s: Pick<Settings, 'frequency' | 'time' | 'weekday'>): string | null {
  const [h, m] = s.time.split(':').map(Number)
  switch (s.frequency) {
    case 'off': return null
    case 'hourly': return `${m} * * * *`
    case 'every6h': return `${m} ${h % 6}/6 * * *`
    case 'every12h': return `${m} ${h % 12}/12 * * *`
    case 'daily': return `${m} ${h} * * *`
    case 'weekly': return `${m} ${h} * * ${s.weekday}`
  }
}
const INTERVAL_MS: Record<Frequency, number> = { off: 0, hourly: 36e5, every6h: 6 * 36e5, every12h: 12 * 36e5, daily: 864e5, weekly: 7 * 864e5 }

export function describeSchedule(s: Pick<Settings, 'frequency' | 'time' | 'weekday'>): string {
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  switch (s.frequency) {
    case 'off': return 'Manual only'
    case 'hourly': return `Every hour at :${s.time.slice(3)}`
    case 'every6h': return `Every 6 hours (from ${s.time} UTC)`
    case 'every12h': return `Every 12 hours (from ${s.time} UTC)`
    case 'daily': return `Daily at ${s.time} UTC`
    case 'weekly': return `Weekly on ${days[s.weekday]} at ${s.time} UTC`
  }
}

/** Validate and complete stored or incoming settings. `input` fields override `base`. */
export function normalizeSettings(base: Partial<Settings>, input: Record<string, unknown> = {}): Settings {
  const s = { ...DEFAULTS, targets: [], projects: {}, ...base } as Settings
  const has = (k: string) => input[k] !== undefined
  if (has('frequency')) {
    if (!(FREQUENCIES as readonly string[]).includes(String(input.frequency))) throw bad(`frequency must be one of ${FREQUENCIES.join(', ')}`, 'off is the default (only when you press Back up now); daily is the usual choice')
    s.frequency = input.frequency as Frequency
  }
  if (has('time')) {
    const t = String(input.time)
    const m = /^(\d{1,2}):(\d{2})$/.exec(t)
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw bad('time must be HH:MM (00:00–23:59, UTC)', 'For example "03:00"')
    s.time = `${m[1].padStart(2, '0')}:${m[2]}`
  }
  if (has('weekday')) {
    const d = Number(input.weekday)
    if (!Number.isInteger(d) || d < 0 || d > 6) throw bad('weekday must be 0 (Sunday) to 6 (Saturday)')
    s.weekday = d
  }
  if (has('retention')) {
    const r = checkRetention(input.retention)
    if (r.keepHourly !== undefined) throw bad('Server backups keep the last N plus daily, weekly and monthly ones; keepHourly is not used', 'Use keepLast')
    const keepLast = r.keepLast ?? s.retention.keepLast
    if (!keepLast || keepLast < 1 || keepLast > 1000) throw bad('retention.keepLast must be 1 to 1000', 'At least one backup is always kept')
    for (const [k, max] of [['keepDaily', 3650], ['keepWeekly', 520], ['keepMonthly', 240]] as const) if ((r[k] ?? 0) > max) throw bad(`retention.${k} must be at most ${max}`)
    s.retention = { keepLast, ...(r.keepDaily ? { keepDaily: r.keepDaily } : {}), ...(r.keepWeekly ? { keepWeekly: r.keepWeekly } : {}), ...(r.keepMonthly ? { keepMonthly: r.keepMonthly } : {}) }
  }
  for (const k of ['media', 'encrypt', 'includeSecretKey', 'notify', 'localEnabled'] as const) {
    if (has(k)) { if (typeof input[k] !== 'boolean') throw bad(`${k} must be true or false`); s[k] = input[k] as boolean }
  }
  if (has('s3Media')) {
    if (!(S3_MEDIA as readonly string[]).includes(String(input.s3Media))) throw bad('s3Media must be "auto", "manifest" or "copy"', 'auto (the default) is a full copy when the S3 endpoint is on this server and a list otherwise')
    s.s3Media = input.s3Media as Settings['s3Media']
  }
  for (const k of ['compression', 'projectCompression'] as const) {
    if (has(k)) { if (!(COMPRESSIONS as readonly string[]).includes(String(input[k]))) throw bad(`${k} must be one of ${COMPRESSIONS.join(', ')}`, 'auto = zstd when this Node.js has it, else gzip'); s[k] = input[k] as CompressionChoice }
  }
  if (has('diskWarnPercent')) {
    const n = Number(input.diskWarnPercent)
    if (!Number.isFinite(n) || n < 0 || n > 90) throw bad('diskWarnPercent must be 0 to 90')
    s.diskWarnPercent = n
  }
  return s
}

export interface Progress { runId: string; phase: 'databases' | 'media' | 'archive' | 'upload' | 'prune' | 'verify'; message: string; files: number; filesTotal: number | null; bytes: number; startedAt: string }

/** SEPARE_BACKUP_DIR, default <data>/backups. */
export function backupDirFor(config: { dataDir: string }): string {
  const env = vars.raw('SEPARE_BACKUP_DIR')
  if (env) return isAbsolute(env) ? env : resolve(env)
  return join(config.dataDir, 'backups')
}

const instances = new WeakMap<App, ServerBackups>()
export function serverBackups(app: App): ServerBackups {
  let s = instances.get(app)
  if (!s) instances.set(app, (s = new ServerBackups(app)))
  return s
}

const fmtBytes = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`)
const SECRET_ENV = /(PASS|SECRET|KEY|TOKEN|CREDENTIAL|PRIVATE)/i

/** The SEPARE_* environment with secrets removed (config/env.json in the archive). */
export function redactedEnv(env: NodeJS.ProcessEnv = processEnvironment()): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of Object.keys(env).sort()) {
    if (!/^SEPARE_/.test(k) && !['PORT', 'NODE_ENV'].includes(k)) continue
    const v = env[k] ?? ''
    if (/_URL$/.test(k) && /^[a-z][a-z0-9+.-]*:\/\//i.test(v)) {
      try {
        const u = new URL(v)
        if (!u.password && !u.username) { out[k] = v; continue }
        if (u.password) u.password = 'REDACTED'
        if (u.username && /^(s3|smtp|smtps)/.test(u.protocol)) u.username = 'REDACTED' // S3 access key ids, SMTP logins
        out[k] = u.toString(); continue
      } catch { out[k] = 'REDACTED'; continue }
    }
    out[k] = SECRET_ENV.test(k) ? 'REDACTED' : v
  }
  return out
}

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile() && !e.name.endsWith('.tmp')) out.push(p)
  }
  return out
}

export class ServerBackups {
  app: App
  runs: RunStore
  #mutex = new Mutex()
  #progress: Progress | null = null
  #ticking = false
  /** One-time download tickets: id → { runId, userId, expires }. */
  #tickets = new Map<string, { runId: string; userId: string; expires: number }>()

  constructor(app: App) {
    this.app = app
    this.runs = new RunStore(app.admin.db)
  }


  // ------------------------------------------------------------------ where things live
  /** The server's own directory (the data directory). */
  get homeDir() { return this.app.config.dataDir }
  /** SEPARE_BACKUP_DIR, default <data>/backups. */
  get backupDir() { return backupDirFor(this.app.config) }
  get archiveDir() { return join(this.backupDir, 'server') }
  get workDir() { return join(this.backupDir, '.work') }

  // ------------------------------------------------------------------ settings
  settings(): Settings {
    let raw: Partial<Settings> = {}
    try { raw = JSON.parse(this.runs.meta(SETTINGS_KEY) ?? '{}') } catch { /* defaults */ }
    try { return normalizeSettings(raw) } catch { return normalizeSettings({ ...raw, frequency: DEFAULTS.frequency }) }
  }
  #save(s: Settings) { this.runs.setMeta(SETTINGS_KEY, JSON.stringify(s)) }

  /** The passphrase in force: SEPARE_BACKUP_PASSPHRASE, else the stored one. Never logged or returned. */
  passphrase(s = this.settings()): string | null {
    const env = vars.secret('SEPARE_BACKUP_PASSPHRASE')
    if (env) return env
    if (!s.passphrase) return null
    try { return openSecret(s.passphrase, 'passphrase') ?? null } catch { return null }
  }
  passphraseSource(s = this.settings()): 'env' | 'stored' | null {
    if (vars.secret('SEPARE_BACKUP_PASSPHRASE')) return 'env'
    return s.passphrase ? 'stored' : null
  }

  /** Update settings. `encryption`: { passphrase } sets one, { generate: true } makes one (returned once), { passphrase: null } removes it. */
  updateSettings(input: Record<string, unknown>, actor?: string): { settings: ReturnType<ServerBackups['view']>; passphrase?: string } {
    const prev = this.settings()
    const { encryption, ...rest } = input as { encryption?: { passphrase?: string | null; generate?: boolean } }
    for (const k of Object.keys(rest)) {
      if (!['frequency', 'time', 'weekday', 'retention', 'media', 's3Media', 'compression', 'projectCompression', 'encrypt', 'includeSecretKey', 'notify', 'diskWarnPercent', 'localEnabled'].includes(k)) {
        throw bad(`Unknown setting "${k}"`, 'Settings: frequency, time, weekday, retention, media, s3Media, compression, projectCompression, encrypt, encryption, includeSecretKey, notify, diskWarnPercent, localEnabled')
      }
    }
    const next = normalizeSettings(prev, rest)
    let generated: string | undefined
    if (encryption !== undefined) {
      if (typeof encryption !== 'object' || encryption === null) throw bad('encryption must be an object: { passphrase } or { generate: true }')
      if (encryption.generate) generated = randomBytes(24).toString('base64url')
      const p = generated ?? encryption.passphrase
      if (p === null) next.passphrase = null
      else if (p !== undefined) {
        checkPassphrase(p)
        if (!secretKeyMaterial()) throw new SepareError(400, 'secret_key_missing', 'The passphrase is stored sealed with SEPARE_SECRET_KEY, which is not set', { hint: 'Set SEPARE_SECRET_KEY, or give the passphrase in SEPARE_BACKUP_PASSPHRASE instead' })
        next.passphrase = sealSecret(p)
      }
    }
    if (next.encrypt && !next.passphrase && !vars.secret('SEPARE_BACKUP_PASSPHRASE')) {
      throw new SepareError(400, 'passphrase_required', 'Encryption needs a passphrase', { hint: 'Send encryption: { generate: true } (shown once) or { passphrase: "…" }, or set SEPARE_BACKUP_PASSPHRASE' })
    }
    if (!next.localEnabled && !next.targets.some((t) => t.enabled)) throw bad('At least one target must be on: the server disk or another target', 'Add another target first (S3, SFTP, FTP or rclone), then turn off the server disk')
    this.#save(next)
    this.#reschedule(next)
    this.app.activity.record({ action: 'backups.settings', actor: actor ? { kind: 'user', id: actor, label: actor } : undefined, details: { changed: Object.keys(input), passphrase: encryption ? (generated ? 'generated' : encryption.passphrase === null ? 'removed' : 'set') : undefined } })
    return { settings: this.view(), ...(generated ? { passphrase: generated } : {}) }
  }

  // ------------------------------------------------------------------ targets
  #builtin(): TargetRecord & { enabled: boolean } {
    return { id: 'local', projectId: '_instance', name: 'Server disk', kind: 'local', config: { path: this.archiveDir }, secrets: {}, encrypt: false, builtin: true, createdAt: '', updatedAt: '', enabled: this.settings().localEnabled }
  }
  targetRecords(): (TargetRecord & { enabled: boolean })[] { return [this.#builtin(), ...this.settings().targets] }
  #targetRecord(id: string) {
    const t = this.targetRecords().find((x) => x.id === id || x.name === id)
    if (!t) throw new SepareError(404, 'not_found', `Backup target "${id}" not found`, { hint: `Targets: ${this.targetRecords().map((x) => x.id).join(', ')}` })
    return t
  }
  openTarget(rec: TargetRecord): BackupTarget {
    // Server backups are configured by instance admins: their targets may reach the local network (a NAS).
    return buildTarget({ ...rec, encrypt: false }, { localRoot: this.backupDir, forbiddenRoots: rec.builtin ? [] : [this.homeDir], allowPrivate: true })
  }
  publicTargets() {
    return this.targetRecords().map((r) => ({ ...publicTarget(r), enabled: r.enabled, ...(r.builtin ? { config: { path: this.archiveDir } } : {}) }))
  }

  /** The same target kinds and rules as project targets (src/dataops/targets), for the instance operator. */
  #ctx(): SaveContext { return { scope: 'server', projectId: '_instance', actor: OPERATOR, forbiddenRoots: [this.homeDir], allowPrivate: true } }

  createTarget(input: { name?: string; kind?: string; enabled?: boolean; config?: Record<string, unknown> }) {
    const kind = String(input.kind ?? '')
    kindSpec(kind)
    const name = checkTargetName(input.name)
    const s = this.settings()
    if (s.targets.some((t) => t.name === name)) throw new SepareError(409, 'target_exists', `A target named "${name}" exists`)
    const { config, secrets } = prepareTarget(kind, input.config ?? {}, this.#ctx())
    const now = nowIso()
    const rec = { id: `bkt_${randomBytes(8).toString('hex')}`, projectId: '_instance', name, kind, config, secrets, encrypt: false, createdAt: now, updatedAt: now, lastTest: null, enabled: input.enabled !== false }
    this.openTarget(rec) // validates the configuration
    s.targets.push(rec)
    this.#save(s)
    return this.publicTargets().find((t) => t.id === rec.id)!
  }

  updateTarget(id: string, input: { name?: string; enabled?: boolean; config?: Record<string, unknown> }) {
    const s = this.settings()
    if (id === 'local') {
      if (input.enabled === undefined || input.name !== undefined || input.config !== undefined) throw new SepareError(400, 'bad_request', 'The server disk target can only be turned on or off', { hint: 'Its directory is SEPARE_BACKUP_DIR (restart to change it)' })
      return this.updateSettings({ localEnabled: !!input.enabled }) && this.publicTargets()[0]
    }
    const i = s.targets.findIndex((t) => t.id === id || t.name === id)
    if (i < 0) throw notFound(`Backup target ${id}`)
    const prev = s.targets[i]
    const { config, secrets } = prepareTarget(prev.kind, input.config ?? {}, this.#ctx(), prev)
    const next = { ...prev, name: input.name?.trim() ? checkTargetName(input.name) : prev.name, config, secrets, enabled: input.enabled ?? prev.enabled, updatedAt: nowIso() }
    this.openTarget(next)
    s.targets[i] = next
    if (!s.localEnabled && !s.targets.some((t) => t.enabled)) throw bad('At least one target must be on')
    this.#save(s)
    return this.publicTargets().find((t) => t.id === next.id)!
  }

  deleteTarget(id: string) {
    if (id === 'local') throw new SepareError(400, 'bad_request', 'The server disk target cannot be deleted; turn it off instead (localEnabled: false)')
    const s = this.settings()
    const t = s.targets.find((x) => x.id === id || x.name === id)
    if (!t) throw notFound(`Backup target ${id}`)
    s.targets = s.targets.filter((x) => x !== t)
    if (!s.localEnabled && !s.targets.some((x) => x.enabled)) throw bad('At least one target must be on: turn the server disk on first')
    this.#save(s)
  }

  async testTarget(id: string) {
    const rec = this.#targetRecord(id)
    let res: TestResult
    try { res = await this.openTarget(rec).test() } catch (e) { res = failedTest(e) }
    if (!rec.builtin) {
      const s = this.settings()
      const t = s.targets.find((x) => x.id === rec.id)
      if (t) { t.lastTest = { ok: res.ok, message: res.message.slice(0, 300), at: nowIso() }; this.#save(s) }
    }
    return res
  }

  // ------------------------------------------------------------------ schedule
  #state(): { nextRunAt: string | null } { try { return JSON.parse(this.runs.meta(STATE_KEY) ?? '{}') } catch { return { nextRunAt: null } } }
  nextRunAt(s = this.settings()): string | null {
    if (s.frequency === 'off') return null
    return this.#state().nextRunAt ?? this.#computeNext(s)
  }
  #computeNext(s: Settings, from = new Date()): string | null {
    const cron = cronOf(s)
    return cron ? parseSchedule(cron).next(from).toISOString() : null
  }
  #reschedule(s: Settings) { this.runs.setMeta(STATE_KEY, JSON.stringify({ nextRunAt: this.#computeNext(s) })) }

  /** One scheduler tick: run when a slot is due and this process wins it. */
  async tick(now = new Date()) {
    if (this.#ticking) return
    this.#ticking = true
    try {
      // TES-435: a run whose process stopped (no heartbeat for STALE_RUN_MS) is marked failed by whichever process ticks.
      try { this.runs.failInterrupted({ except: this.#progress?.runId }) } catch { /* table missing on an old database */ }
      const s = this.settings()
      if (s.frequency === 'off') return
      const raw = this.runs.meta(STATE_KEY)
      let state: { nextRunAt?: string | null } = {}
      try { state = JSON.parse(raw ?? '{}') } catch { /* reset */ }
      if (!state.nextRunAt) { this.#reschedule(s); return }
      if (Date.parse(state.nextRunAt) > now.getTime()) return
      if (maintenanceHeld(this.app)) return // TES-460: a database maintenance action runs; the next tick tries again
      if (!this.runs.casMeta(STATE_KEY, raw, JSON.stringify({ nextRunAt: this.#computeNext(s, now) }))) return
      if (this.#progress || this.runs.liveRun()) return
      await this.run({ source: 'schedule' }).then((r) => r.done).catch(() => { /* recorded in the run */ })
    } finally { this.#ticking = false }
  }

  startScheduler(intervalMs = 30_000): () => void {
    // TES-435: only runs without a recent heartbeat: another process (a second server, the CLI) may be running one.
    try { this.runs.failInterrupted() } catch { /* table missing on an old database */ }
    return this.app.jobs.every('server-backups', { intervalMs, firstMs: 10_000, run: () => this.tick() })
  }

  // ------------------------------------------------------------------ run
  get progress(): Progress | null { return this.#progress }
  /** TES-441: work that reads archives while no backup or verify runs (the Studio restore's review and checks). */
  exclusive<T>(fn: () => Promise<T>): Promise<T> { return this.#mutex.run(fn) }

  /**
   * Start a server backup. Returns the run at once and `done`, which resolves with the finished run (the CLI awaits
   * it; HTTP and MCP return 202 and the client polls the status).
   */
  async run(opts: { source: 'schedule' | 'manual' | 'cli' | 'restore' | 'upgrade'; actor?: string | null; /** TES-435: override the media setting (upgrades back up the databases only). */ media?: boolean; details?: Record<string, unknown> }): Promise<{ run: RunRow; done: Promise<RunRow> }> {
    if (this.#progress) throw new SepareError(409, 'backup_running', 'A server backup is already running', { details: { runId: this.#progress.runId, phase: this.#progress.phase }, hint: 'Wait for it to finish (GET /v1/instance/backups shows its progress)' })
    // TES-435: another process (a second server on the same database, or `separe-server backup server create`).
    const other = this.runs.liveRun()
    if (other) throw new SepareError(409, 'backup_running', 'A server backup is already running in another process', { details: { runId: other.id, phase: other.details.progress?.phase ?? null, otherProcess: true }, hint: 'Wait for it to finish (GET /v1/instance/backups shows its progress)' })
    // TES-460: a database maintenance action (a full vacuum rewrites the file the backup copies) runs first.
    if (maintenanceHeld(this.app)) throw new SepareError(409, 'maintenance_busy', 'A database maintenance action is running', { details: { reason: 'maintenance' }, hint: 'Wait for it to finish (Server admin › Database & storage › Maintenance shows its progress), then back up' })
    const stored = this.settings()
    const s = opts.media === undefined ? stored : { ...stored, media: opts.media }
    const pass = s.encrypt ? this.passphrase(s) : null
    if (s.encrypt && !pass) throw new SepareError(400, 'passphrase_required', 'Encryption is on but the passphrase cannot be read', { hint: 'Set it again in Server admin › Backups › Settings (was SEPARE_SECRET_KEY changed?), or set SEPARE_BACKUP_PASSPHRASE' })
    const run = this.runs.start({ kind: 'server', source: opts.source, actor: opts.actor ?? null, details: { ...opts.details, media: s.media, heartbeatAt: nowIso() } })
    this.#progress = { runId: run.id, phase: 'databases', message: 'Starting', files: 0, filesTotal: null, bytes: 0, startedAt: run.startedAt }
    const done = this.#mutex.run(() => this.#execute(run, s, pass)).finally(() => { this.#progress = null })
    done.catch(() => { /* recorded */ })
    return { run, done }
  }

  #step(p: Partial<Progress>) {
    if (!this.#progress) return
    Object.assign(this.#progress, p)
  }

  async #execute(run: RunRow, s: Settings, pass: string | null): Promise<RunRow> {
    const work = join(this.workDir, run.id)
    const compression = resolveCompression(s.compression)
    const encrypted = !!pass
    const file = archiveFileName(run.id, run.startedAt, encrypted)
    const dest = join(work, file)
    // The progress and a heartbeat every 2 seconds: other processes show the progress and know the run is alive (TES-435).
    const flush = setInterval(() => { if (this.#progress) { try { this.runs.setDetails(run.id, { progress: this.#progress, heartbeatAt: nowIso() }) } catch { /* best effort */ } } }, 2000)
    flush.unref()
    let writer: ArchiveWriter | null = null
    try {
      mkdirSync(work, { recursive: true, mode: 0o700 })
      writer = new ArchiveWriter(dest, { compression, passphrase: pass ?? undefined, tmpDir: join(work, 'tmp'), header: { id: run.id, createdAt: run.startedAt, separeVersion: VERSION } })
      const databases: { name: string; kind: string; pages?: number; rows?: number }[] = []
      // 1. Databases: consistent online copies.
      this.#step({ phase: 'databases', message: 'Copying the databases' })
      const home = this.homeDir
      // TES-995: analytics in Postgres are not in the archive (docs/self-hosting/server-backups.md): a file of the time before is not theirs.
      const analytics = analyticsPlace(this.app.config).engine
      const dbFiles = [...(this.app.database === 'postgres' ? [] : ['separe.db']), ...(analytics === 'sqlite' ? ['analytics.db'] : []), 'firewall-shared.db']
      if (this.app.database === 'postgres') {
        const tmp = join(work, 'db', 'postgres.sqlite')
        mkdirSync(join(work, 'db'), { recursive: true })
        const schema = this.app.config.databaseSchema?.includes('*') ? (this.app.admin.db as unknown as { schema?: string }).schema : this.app.config.databaseSchema
        const r = await dumpPostgres(this.app.config.databaseUrl!, schema, tmp, (rows) => this.#step({ message: `Copying Postgres: ${rows} rows` }))
        await writer.add({ name: 'db/postgres.sqlite', file: tmp })
        rmSync(tmp, { force: true })
        databases.push({ name: 'postgres', kind: 'postgres', rows: r.rows })
      }
      for (const name of dbFiles) {
        const src = join(home, name)
        if (!existsSync(src)) continue
        const tmp = join(work, 'db', name)
        mkdirSync(join(work, 'db'), { recursive: true })
        const pages = await copySqlite(src, tmp)
        await writer.add({ name: `db/${name}`, file: tmp })
        rmSync(tmp, { force: true })
        databases.push({ name, kind: 'sqlite', pages })
        this.#step({ files: databases.length })
      }
      // 2. Config (redacted) and the secret key (encrypted archives only).
      await writer.add({ name: 'config/env.json', data: JSON.stringify({ note: 'SEPARE_* environment of the server at backup time; secret values are REDACTED', env: redactedEnv() }, null, 1) })
      let secretKey = false
      if (encrypted && s.includeSecretKey && secretKeyMaterial()) {
        await writer.add({ name: 'secret/secret.key', data: `${secretKeyMaterial()}\n` })
        secretKey = true
      }
      // Archived activity (monthly .ndjson.gz files past the activity retention): data, not a cache.
      const activityDir = join(this.homeDir, 'archive')
      for (const f of walk(activityDir)) await writer.add({ name: `files/archive/${relative(activityDir, f).split(sep).join('/')}`, file: f, compress: false })
      // 3. Media.
      const media: ServerManifest['media'] = { included: s.media, storage: this.app.blobs instanceof S3BlobStorage ? 's3' : 'local', s3: null, files: 0, bytes: 0 }
      if (s.media) {
        this.#step({ phase: 'media', message: 'Adding media', files: 0, filesTotal: null })
        if (this.app.blobs instanceof S3BlobStorage) {
          const mode = s3MediaInUse(s.s3Media, this.app.blobs.cfg.endpoint)
          media.s3 = mode
          const list = await this.app.blobs.list('')
          media.files = list.length
          media.bytes = list.reduce((n, o) => n + o.size, 0)
          await writer.add({ name: 'media/s3-manifest.json', data: JSON.stringify({ bucket: this.app.blobs.cfg.bucket, prefix: this.app.blobs.cfg.prefix ?? '', objects: list }) })
          if (mode === 'copy') {
            this.#step({ filesTotal: list.length })
            let i = 0
            for (const o of list) {
              const local = await this.app.blobs.localPath(o.key)
              if (local) await writer.add({ name: `media/s3/${o.key}`, file: local })
              this.#step({ files: ++i, bytes: writer.bytesWritten, message: `Copying S3 media: ${i} of ${list.length}` })
            }
          }
        } else {
          const root = join(this.app.config.dataDir, 'blobs')
          const files = walk(root)
          this.#step({ filesTotal: files.length })
          let i = 0
          for (const f of files) {
            await writer.add({ name: `media/blobs/${relative(root, f).split(sep).join('/')}`, file: f })
            media.files++; media.bytes += statSync(f).size
            if (++i % 25 === 0) this.#step({ files: i, bytes: writer.bytesWritten, message: `Adding media: ${i} of ${files.length}` })
          }
        }
      }
      this.#step({ phase: 'archive', message: 'Writing the manifest' })
      const result = await writer.finish({
        id: run.id, createdAt: run.startedAt, finishedAt: nowIso(), separeVersion: VERSION,
        database: this.app.database === 'postgres' ? 'postgres' : 'sqlite', analytics, media, secretKey,
      })
      writer = null
      // 4. Targets.
      this.#step({ phase: 'upload', message: 'Uploading', bytes: result.bytes })
      const summary = { id: run.id, file, createdAt: run.startedAt, separeVersion: VERSION, bytes: result.bytes, sha256: result.sha256, originalBytes: result.manifest.totals.size, encrypted, secretKey, media: media.included, compression: result.manifest.compression }
      const targets: { id: string; name: string; kind: string; ok: boolean; key: string; error?: string }[] = []
      for (const rec of this.targetRecords().filter((t) => t.enabled)) {
        const key = `server/${file}`
        try {
          if (rec.builtin) {
            mkdirSync(this.archiveDir, { recursive: true, mode: 0o700 })
            copyFileSync(dest, join(this.archiveDir, `${file}.tmp`))
            renameSync(join(this.archiveDir, `${file}.tmp`), join(this.archiveDir, file))
            writeFileSync(join(this.archiveDir, `${file}.json`), JSON.stringify(summary, null, 1), { mode: 0o600 })
          } else {
            const t = this.openTarget(rec)
            await t.put(key, { file: dest, size: result.bytes }, { contentType: 'application/octet-stream' })
            await t.put(`${key}.json`, Buffer.from(JSON.stringify(summary, null, 1)), { contentType: 'application/json' })
          }
          targets.push({ id: rec.id, name: rec.name, kind: rec.kind, ok: true, key })
        } catch (e) {
          targets.push({ id: rec.id, name: rec.name, kind: rec.kind, ok: false, key, error: (e as Error).message.slice(0, 300) })
        }
      }
      if (!targets.some((t) => t.ok)) {
        const errs = targets.map((t) => `${t.name}: ${t.error}`).join('; ')
        throw new SepareError(502, 'backup_upload_failed', `The archive could not be stored on any target: ${errs}`, { hint: 'Test the targets in Server admin › Backups › Settings', details: { targets } })
      }
      const failedTargets = targets.filter((t) => !t.ok)
      this.runs.finish(run.id, {
        status: 'ok', bytes: result.bytes, originalBytes: result.manifest.totals.size, media: media.included,
        error: failedTargets.length ? `Not stored on ${failedTargets.map((t) => t.name).join(', ')}: ${failedTargets[0].error}` : null,
        hint: failedTargets.length ? 'Test those targets in Server admin › Backups › Settings' : null,
        details: { file, sha256: result.sha256, targets, encrypted, secretKey, compression: result.manifest.compression, databases, mediaInfo: media, entries: result.manifest.totals.files, database: result.manifest.database, analytics, separeVersion: VERSION, progress: null },
      })
      // 5. Retention.
      this.#step({ phase: 'prune', message: 'Applying retention' })
      await this.prune().catch((e) => console.warn(`[separe] server backup retention failed: ${(e as Error).message}`))
      this.app.activity.record({ action: 'backups.server.create', details: { runId: run.id, bytes: result.bytes, source: run.source } })
      return this.runs.get(run.id)!
    } catch (e) {
      if (writer) await writer.abort()
      const err = e as SepareError
      this.runs.finish(run.id, { status: 'error', error: err.message, hint: err.hint ?? 'Check the server log and run `separe doctor`', details: { progress: this.#progress } })
      console.warn(`[separe] server backup failed: ${err.message}`)
      void this.#notifyFailure(run.id, err.message).catch(() => {})
      throw e
    } finally {
      clearInterval(flush)
      rmSync(work, { recursive: true, force: true })
    }
  }

  async #notifyFailure(runId: string, error: string) {
    const s = this.settings()
    if (!s.notify || this.runs.failingStreak() !== 1) return // once per failing streak
    // TES-530: a server notice (source system, Server admin › Email), each admin's switch server.alerts, the backup history.
    const url = `${studio(this.app)}/instance/backups/history`
    for (const user of this.app.admin.listUsers().filter((u) => u.isInstanceAdmin)) {
      await notifyPerson(this.app, { user, kind: 'server.alerts', projectId: null, source: 'system', ref: { backupRunId: runId }, key: `backup-failed:${runId}`,
        message: (to, manage) => serverBackupFailedEmail({ to, error, url, server: this.app.config.publicUrl, manage }) })
    }
  }

  // ------------------------------------------------------------------ archives
  archives() {
    return this.runs.archives().map((r) => this.#archiveView(r))
  }
  #archiveView(r: RunRow) {
    const d = r.details
    return {
      id: r.id, file: d.file as string, createdAt: r.startedAt, finishedAt: r.finishedAt, durationMs: r.durationMs, source: r.source, actor: r.actor,
      bytes: r.bytes, originalBytes: r.originalBytes, ratio: r.bytes && r.originalBytes ? Math.round((r.bytes / r.originalBytes) * 1000) / 1000 : null,
      media: !!r.media, encrypted: !!d.encrypted, secretKey: !!d.secretKey, compression: d.compression ?? null, database: d.database ?? null, separeVersion: d.separeVersion ?? null,
      targets: ((d.targets ?? []) as { id: string; name: string; ok: boolean; error?: string }[]).map((t) => ({ id: t.id, name: t.name, ok: t.ok, ...(t.error ? { error: t.error } : {}) })),
      warning: r.error, verify: r.verifyStatus ? { status: r.verifyStatus, at: r.verifiedAt, error: r.verifyError } : null,
      protected: (d.protect as { reason: string; restoreId: string; at: string } | undefined) ?? null, // TES-441: kept whatever the retention says
    }
  }
  archiveRun(id: string): RunRow {
    const r = this.runs.get(id)
    if (!r || r.kind !== 'server' || r.status !== 'ok' || r.deletedAt) throw new SepareError(404, 'not_found', `Server backup ${id} not found`, { hint: 'List them in Server admin › Backups, with `separe-server backup server list`, GET /v1/instance/backups/archives or MCP get_server_backups { part: "archives" }' })
    return r
  }

  /** A local copy of an archive: the built-in file, or a download from the first target that has it. */
  async localCopy(r: RunRow, into: string): Promise<{ file: string; temp: boolean; target: string }> {
    const file = String(r.details.file)
    const builtin = join(this.archiveDir, file)
    const targets = (r.details.targets ?? []) as { id: string; ok: boolean; key: string }[]
    if (targets.some((t) => t.id === 'local' && t.ok) && existsSync(builtin)) return { file: builtin, temp: false, target: 'local' }
    for (const t of targets.filter((x) => x.ok && x.id !== 'local')) {
      const rec = this.settings().targets.find((x) => x.id === t.id)
      if (!rec) continue
      const dest = join(into, file)
      mkdirSync(into, { recursive: true, mode: 0o700 })
      try { if (await this.openTarget(rec).getFile(t.key, dest)) return { file: dest, temp: true, target: rec.id } } catch { /* next */ }
    }
    throw new SepareError(404, 'backup_file_missing', `No target has the file of server backup ${r.id} any more`, { hint: 'Delete the record, or check the targets' })
  }

  /** Read an archive back, check every checksum, and open its databases in a temporary directory. */
  async verify(id: string, actor?: string | null) {
    const r = this.archiveRun(id)
    return this.#mutex.run(async () => {
      const dir = join(this.workDir, `verify-${randomBytes(4).toString('hex')}`)
      this.#progress = { runId: r.id, phase: 'verify', message: 'Verifying', files: 0, filesTotal: null, bytes: 0, startedAt: nowIso() }
      try {
        const copy = await this.localCopy(r, dir)
        const encrypted = archiveIsEncrypted(copy.file)
        const pass = encrypted ? this.passphrase() : undefined
        const res = await readServerArchive(copy.file, { passphrase: pass ?? undefined, dir: join(dir, 'x'), extract: (n) => n.startsWith('db/'), onBytes: (b) => this.#step({ bytes: b }) })
        const databases: { name: string; ok: boolean; tables?: number; rows?: number; problem?: string }[] = []
        for (const [name, f] of res.files) {
          const problem = sqliteProblem(f)
          databases.push(problem ? { name, ok: false, problem } : { name, ok: true, ...sqliteTables(f) })
        }
        const problems = [...res.problems, ...databases.filter((d) => !d.ok).map((d) => `${d.name}: ${d.problem}`)]
        const ok = problems.length === 0
        this.runs.setVerify(r.id, ok ? 'ok' : 'failed', ok ? null : problems.slice(0, 5).join('; '))
        this.app.activity.record({ action: 'backups.server.verify', details: { runId: r.id, ok, actor } })
        return { id: r.id, ok, target: copy.target, entries: res.manifest.entries.length, problems, databases, media: res.manifest.media, encrypted, secretKey: res.manifest.secretKey }
      } catch (e) {
        this.runs.setVerify(r.id, 'failed', (e as Error).message)
        throw e
      } finally {
        this.#progress = null
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }

  async delete(id: string) {
    const r = this.archiveRun(id)
    await this.#deleteFiles(r)
    this.runs.markDeleted(r.id)
    return { id: r.id, deleted: true }
  }
  async #deleteFiles(r: RunRow) {
    const file = String(r.details.file)
    for (const t of (r.details.targets ?? []) as { id: string; ok: boolean; key: string }[]) {
      if (!t.ok) continue
      if (t.id === 'local') { rmSync(join(this.archiveDir, file), { force: true }); rmSync(join(this.archiveDir, `${file}.json`), { force: true }); continue }
      const rec = this.settings().targets.find((x) => x.id === t.id)
      if (!rec) continue
      try { const tg = this.openTarget(rec); await tg.delete(t.key); await tg.delete(`${t.key}.json`) } catch (e) { console.warn(`[separe] could not delete ${t.key} on ${rec.name}: ${(e as Error).message}`) }
    }
  }

  /** Which archives the retention keeps and removes (`withNext`: as if one more backup were made now). */
  prunePlan(retention?: Retention, withNext = false) {
    // TES-441: archives a Studio restore protects (its safety backup and the archive being restored) are never pruned.
    const all = this.runs.archives(10_000).filter((r) => !r.details.protect).map((r) => ({ id: r.id, createdAt: r.startedAt, bytes: r.bytes ?? 0 }))
    const items = withNext ? [{ id: '(next)', createdAt: nowIso(), bytes: all[0]?.bytes ?? 0 }, ...all] : all
    const { keep, remove } = applyRetention(items, retention ?? this.settings().retention)
    return {
      keep: keep.map((x) => ({ id: x.id, createdAt: x.createdAt, bytes: x.bytes })),
      remove: remove.map((x) => ({ id: x.id, createdAt: x.createdAt, bytes: x.bytes })),
      freesBytes: remove.reduce((n, x) => n + x.bytes, 0),
    }
  }

  async prune() {
    const plan = this.prunePlan()
    for (const x of plan.remove) { const r = this.runs.get(x.id); if (r) { await this.#deleteFiles(r); this.runs.markDeleted(r.id) } }
    return { removed: plan.remove.length, freedBytes: plan.freesBytes }
  }

  // ------------------------------------------------------------------ download (one-time tickets)
  /** A one-time link (5 minutes). Archives with the secret key need the caller's password (checked by the route). */
  downloadTicket(id: string, userId: string) {
    const r = this.archiveRun(id)
    for (const [k, t] of this.#tickets) if (t.expires < Date.now()) this.#tickets.delete(k)
    const ticket = randomBytes(24).toString('base64url')
    const expires = Date.now() + 5 * 60e3
    this.#tickets.set(ticket, { runId: r.id, userId, expires })
    return { url: `/v1/instance/backups/archives/${encodeURIComponent(r.id)}/file?ticket=${ticket}`, expiresAt: new Date(expires).toISOString(), file: String(r.details.file), bytes: r.bytes }
  }
  containsSecretKey(id: string) { return !!this.archiveRun(id).details.secretKey }

  async download(id: string, ticket: string, userId: string): Promise<{ stream: Readable; file: string; bytes: number; cleanup(): void }> {
    const t = this.#tickets.get(ticket)
    if (!t || t.runId !== id || t.userId !== userId || t.expires < Date.now()) throw new SepareError(403, 'download_ticket_invalid', 'The download link expired or belongs to someone else', { hint: 'Ask for a new link (POST /v1/instance/backups/archives/<id>/download)' })
    this.#tickets.delete(ticket)
    const r = this.archiveRun(id)
    const dir = join(this.workDir, `dl-${randomBytes(4).toString('hex')}`)
    const copy = await this.localCopy(r, dir)
    const cleanup = () => { if (copy.temp) rmSync(dir, { recursive: true, force: true }) }
    return { stream: createReadStream(copy.file), file: String(r.details.file), bytes: statSync(copy.file).size, cleanup }
  }

  // ------------------------------------------------------------------ views
  view() {
    const s = this.settings()
    const last = this.runs.lastServer()
    const lastOk = this.runs.lastServer('ok')
    const disk = this.disk(s)
    return {
      running: this.#progress ? { ...this.#progress } : this.#otherRunning(),
      last: last ? { id: last.id, status: last.status, at: last.startedAt, finishedAt: last.finishedAt, durationMs: last.durationMs, bytes: last.bytes, originalBytes: last.originalBytes, error: last.error, hint: last.hint } : null,
      lastSuccessAt: lastOk?.startedAt ?? null,
      nextRunAt: this.nextRunAt(s),
      schedule: describeSchedule(s),
      failingStreak: this.runs.failingStreak(),
      settings: {
        frequency: s.frequency, time: s.time, weekday: s.weekday, retention: s.retention, media: s.media, s3Media: s.s3Media, compression: s.compression, projectCompression: s.projectCompression,
        encrypt: s.encrypt, includeSecretKey: s.includeSecretKey, notify: s.notify, diskWarnPercent: s.diskWarnPercent, localEnabled: s.localEnabled,
        passphrase: { set: !!this.passphraseSource(s), source: this.passphraseSource(s), readable: s.encrypt ? !!this.passphrase(s) : null },
      },
      environment: {
        backupDir: this.backupDir, database: this.app.database, analytics: analyticsPlace(this.app.config).engine, media: this.app.blobs instanceof S3BlobStorage ? 's3' : 'local',
        ...this.#s3Environment(s),
        zstd: zstdAvailable(), compressionInUse: resolveCompression(s.compression), secretKeyIncluded: s.encrypt && s.includeSecretKey && !!secretKeyMaterial(),
      },
      targets: this.publicTargets(),
      kinds: kindsFor('server'),
      disk,
      warnings: this.#warnings(s, lastOk, disk),
      restore: {
        command: 'separe-server backup server restore <archive> --dry-run',
        steps: ['Stop the server', 'separe-server backup server restore <archive> --dry-run', 'separe-server backup server restore <archive> --yes', 'Start the server'],
        docs: 'docs/self-hosting/server-backups.md#restore',
      },
    }
  }

  /** TES-435: a backup another process is running (its progress as last flushed), so every process shows it. */
  #otherRunning(): (Progress & { otherProcess: true }) | null {
    const r = this.runs.liveRun()
    if (!r) return null
    const p = (r.details.progress ?? {}) as Partial<Progress>
    return { runId: r.id, phase: p.phase ?? 'databases', message: p.message ?? 'Running in another process', files: p.files ?? 0, filesTotal: p.filesTotal ?? null, bytes: p.bytes ?? 0, startedAt: r.startedAt, otherProcess: true }
  }

  /** TES-706: where the S3 bucket is (local: on this server or its private network) and the S3 media mode a backup uses. */
  #s3Environment(s: Settings): { s3Local: boolean | null; s3MediaInUse: 'manifest' | 'copy' | null } {
    if (!(this.app.blobs instanceof S3BlobStorage)) return { s3Local: null, s3MediaInUse: null }
    const endpoint = this.app.blobs.cfg.endpoint
    return { s3Local: isLocalEndpoint(endpoint), s3MediaInUse: s3MediaInUse(s.s3Media, endpoint) }
  }

  disk(s = this.settings()) {
    let dir = this.backupDir
    while (!existsSync(dir)) { const up = resolve(dir, '..'); if (up === dir) break; dir = up }
    try {
      const st = statfsSync(dir)
      const total = Number(st.blocks) * Number(st.bsize), free = Number(st.bavail) * Number(st.bsize)
      const freePercent = total ? Math.round((free / total) * 1000) / 10 : null
      return { path: this.backupDir, totalBytes: total, freeBytes: free, freePercent, warn: freePercent !== null && freePercent < s.diskWarnPercent, warnPercent: s.diskWarnPercent }
    } catch { return { path: this.backupDir, totalBytes: null, freeBytes: null, freePercent: null, warn: false, warnPercent: s.diskWarnPercent } }
  }

  #warnings(s: Settings, lastOk: RunRow | undefined, disk: ReturnType<ServerBackups['disk']>) {
    // `at`: the moment a warning is about, as data (ISO), so the Studio shows it in the reader's format and zone.
    const w: { code: string; message: string; hint?: string; at?: string }[] = []
    if (!s.encrypt) w.push({ code: 'not_encrypted', message: 'Archives are not encrypted, so they do not contain the secret key: a restore on a new server cannot read sealed credentials and 2FA secrets', hint: 'Turn on encryption (a passphrase) to include the secret key, or keep SEPARE_SECRET_KEY apart yourself' })
    else if (!this.passphrase(s)) w.push({ code: 'passphrase_unreadable', message: 'The stored passphrase cannot be decrypted (was SEPARE_SECRET_KEY changed?)', hint: 'Set the passphrase again' })
    if (this.runs.failingStreak() > 0) w.push({ code: 'failing', message: `The last ${this.runs.failingStreak()} server backup(s) failed`, hint: 'Open History for the error' })
    const interval = INTERVAL_MS[s.frequency]
    if (interval && lastOk && Date.now() - Date.parse(lastOk.startedAt) > 2 * interval + 36e5) w.push({ code: 'stale', message: 'The last successful server backup is older than the schedule allows', hint: 'Check the schedule and History', at: lastOk.startedAt })
    if (!lastOk) w.push({ code: 'never', message: 'No server backup yet', hint: 'Press Back up now' })
    else if (lastOk.verifyStatus === 'failed') w.push({ code: 'verify_failed', message: 'The latest archive failed verification', hint: 'Make a new backup and verify it' })
    if (s.localEnabled && !s.targets.some((t) => t.enabled)) w.push({ code: 'same_disk', message: 'Archives are only on the server disk: a lost server or disk loses them too', hint: 'Add a target off this server: S3, SFTP (e.g. a Hetzner Storage Box), FTP or rclone' })
    // TES-706: media in a bucket on this server without a copy elsewhere (same_disk above already says "only on the server disk").
    const media = this.app.blobs instanceof S3BlobStorage ? mediaCopyWarning({ s3: this.app.blobs.cfg, settings: s }) : null
    if (media && !(media.code === 'media_copy_same_disk' && w.some((x) => x.code === 'same_disk'))) w.push(media)
    if (disk.warn) w.push({ code: 'disk_low', message: `The backup disk has ${disk.freePercent}% free (warning below ${disk.warnPercent}%)`, hint: 'Lower the retention, delete old archives or add space' })
    return w
  }

  // ------------------------------------------------------------------ the hub: every project
  /** TES-925: the names of every stored project: the history and the storage of a project in the trash are still on the server. */
  #projectNames() { return new Map(this.app.admin.storedProjects().map((p) => [p.id, this.app.admin.inTrash(p.id) ? `${p.name} (deleted)` : p.name])) }

  /** Every project, grouped by organization, with its project backup settings at a glance. */
  overview() {
    const ds = new DataOpsStore(this.app.admin.db)
    const s = this.settings()
    const orgs = this.app.identity?.orgs.list() ?? []
    const snapAgg = new Map<string, { count: number; bytes: number; last: string | null; lastKind: string | null }>()
    for (const r of this.app.admin.db.prepare('SELECT project_id, kind, created_at, summary FROM snapshots ORDER BY created_at').all() as { project_id: string; kind: string; created_at: string; summary: string }[]) {
      const a = snapAgg.get(r.project_id) ?? { count: 0, bytes: 0, last: null, lastKind: null }
      a.count++
      try { a.bytes += Number(JSON.parse(r.summary).bytes ?? 0) } catch { /* bad row */ }
      a.last = r.created_at; a.lastKind = r.kind
      snapAgg.set(r.project_id, a)
    }
    const schedules = ds.schedules()
    // TES-925: what an organization's policy covers is as its overview says; the projects' own schedules wait meanwhile.
    const covered = new Map(orgs.flatMap((o) => organizationBackups(this.app).store.policy(o.id)?.enabled ? organizationBackups(this.app).overview(o.id).projects.filter((p) => p.covered).map((p) => [p.id, p] as const) : []))
    const lastErrors = new Map<string, { at: string; error: string | null }>()
    for (const r of this.app.admin.db.prepare("SELECT project_id, started_at, error FROM backup_runs WHERE kind = 'project' AND status = 'error' ORDER BY started_at").all() as { project_id: string; started_at: string; error: string }[]) lastErrors.set(r.project_id, { at: r.started_at, error: r.error })
    const projects = this.app.admin.listProjects().map((p) => {
      const targets = ds.targets(p.id)
      const sch = schedules.filter((x) => x.projectId === p.id)
      const agg = snapAgg.get(p.id)
      const failing = sch.filter((x) => x.enabled && x.lastStatus === 'error')
      const policy = s.projects[p.id] ?? null
      const lastErr = lastErrors.get(p.id)
      // TES-820: schedules that exist but are all turned off are "paused", not "unscheduled" (Health says the same).
      const byPolicy = covered.get(p.id)
      const status = policy ? 'off' : byPolicy ? (byPolicy.status === 'failing' || byPolicy.status === 'late' ? 'failing' : 'ok') : failing.length ? 'failing' : sch.some((x) => x.enabled) ? 'ok' : sch.length ? 'paused' : 'unscheduled'
      return {
        id: p.id, name: p.name, organizationId: p.organizationId ?? null, archived: !!p.archivedAt,
        enabled: !policy, policy, organizationPolicy: byPolicy ? { nextRunAt: byPolicy.nextRunAt, lastSuccessAt: byPolicy.lastSuccessAt, error: byPolicy.error, late: byPolicy.status === 'late' } : null,
        targets: [{ id: 'local', name: 'Local (server disk)', kind: 'local' }, ...targets.map((t) => ({ id: t.id, name: t.name, kind: t.kind, encrypt: t.encrypt, lastTest: t.lastTest ?? null }))],
        schedules: sch.map((x) => ({ id: x.id, name: x.name, cron: x.cron, enabled: x.enabled, target: x.targetId, retention: x.retention, datasets: x.datasets, lastRunAt: x.lastRunAt, lastStatus: x.lastStatus, lastError: x.lastError, nextRunAt: x.nextRunAt })),
        snapshots: agg?.count ?? 0, bytes: agg?.bytes ?? 0, lastSnapshotAt: agg?.last ?? null, lastSnapshotKind: agg?.lastKind ?? null,
        lastFailure: lastErr && (!agg?.last || lastErr.at > agg.last) ? lastErr : null,
        status,
        settingsUrl: `/p/${p.id}/${encodeURIComponent(String(p.settings.defaultDataset ?? 'production'))}/settings/data/backups`, // the Studio route
      }
    })
    const groups = orgs.map((o) => ({ organization: { id: o.id, name: o.name }, projects: projects.filter((p) => p.organizationId === o.id) })).filter((g) => g.projects.length)
    const loose = projects.filter((p) => !orgs.some((o) => o.id === p.organizationId))
    if (loose.length) groups.push({ organization: { id: '', name: 'No organization' }, projects: loose })
    const nextRuns = [
      ...(this.nextRunAt(s) ? [{ kind: 'server' as const, at: this.nextRunAt(s)!, label: 'Server backup', projectId: null as string | null }] : []),
      ...schedules.filter((x) => x.enabled && x.nextRunAt && !s.projects[x.projectId] && !covered.has(x.projectId)).map((x) => ({ kind: 'project' as const, at: x.nextRunAt!, label: x.name, projectId: x.projectId })),
      ...[...covered.values()].filter((x) => x.nextRunAt).map((x) => ({ kind: 'project' as const, at: x.nextRunAt!, label: 'Organization backup', projectId: x.id })),
    ].sort((a, b) => a.at.localeCompare(b.at)).slice(0, 10)
    return {
      summary: { projects: projects.length, off: projects.filter((p) => !p.enabled).length, failing: projects.filter((p) => p.status === 'failing').length, unscheduled: projects.filter((p) => p.status === 'unscheduled').length, paused: projects.filter((p) => p.status === 'paused').length },
      groups, nextRuns,
    }
  }

  /** Turn project backups off or on for one project (instance admins). */
  setProjectBackups(projectId: string, enabled: boolean, reason: string | undefined, actor: string) {
    if (!this.app.admin.project(projectId)) throw notFound(`Project ${projectId}`)
    const s = this.settings()
    if (enabled) delete s.projects[projectId]
    else s.projects[projectId] = { disabled: true, reason: String(reason ?? '').trim().slice(0, 300), by: actor, at: nowIso() }
    this.#save(s)
    this.app.activity.record({ action: enabled ? 'backups.project.on' : 'backups.project.off', projectId, details: { reason: reason ?? null } })
    return { projectId, enabled, policy: s.projects[projectId] ?? null }
  }

  history(q: HistoryQuery) {
    const r = this.runs.history(q)
    const names = this.#projectNames()
    const snaps = new Set<string>()
    const projectRows = r.items.filter((x) => x.kind === 'project' && x.snapshotId)
    if (projectRows.length) {
      for (const row of this.app.admin.db.prepare(`SELECT project_id, target_id, id FROM snapshots WHERE id IN (${projectRows.map(() => '?').join(', ')})`).all(...projectRows.map((x) => x.snapshotId)) as { project_id: string; target_id: string; id: string }[]) snaps.add(`${row.project_id}/${row.target_id}/${row.id}`)
    }
    // TES-472: readable names. Project targets by their name ("local" is the server disk), people by their name (runs
    // store an email, or a user id for older rows and the seed), tokens as "token:<label>" stay as they are.
    const ds = new DataOpsStore(this.app.admin.db)
    const tnames = new Map<string, string>()
    for (const pid of new Set(r.items.filter((x) => x.kind === 'project').map((x) => x.projectId))) {
      if (pid) for (const t of ds.targets(pid)) tnames.set(`${pid}/${t.id}`, t.name)
      const oid = pid && this.app.admin.storedProject(pid)?.organizationId
      if (oid) for (const t of organizationBackups(this.app).store.targets(oid)) tnames.set(`${pid}/${t.id}`, t.name) // TES-925
    }
    const targetName = (pid: string | null, id: string | null) => id === null ? null : id === 'local' ? 'Local (server disk)' : tnames.get(`${pid}/${id}`) ?? id
    const people = new Map<string, string | null>()
    const actorName = (a: string | null) => {
      if (!a || a.startsWith('token:')) return null
      if (!people.has(a)) { const u = a.includes('@') ? this.app.admin.userByEmail(a) : this.app.admin.userById(a); people.set(a, u ? u.name || u.email : null) }
      return people.get(a) ?? null
    }
    return {
      ...pageInfo(q.paging ?? historyPaging(), r.total),
      items: r.items.map((x) => ({
        id: x.id, kind: x.kind, projectId: x.projectId, projectName: x.projectId ? names.get(x.projectId) ?? null : null, snapshotId: x.snapshotId, target: x.kind === 'server' ? ((x.details.targets ?? []) as { name: string; ok: boolean }[]).filter((t) => t.ok).map((t) => t.name).join(', ') || null : targetName(x.projectId, x.targetId),
        targetId: x.kind === 'project' ? x.targetId : null,
        source: x.source, actor: x.actor, actorName: actorName(x.actor), status: x.status, startedAt: x.startedAt, finishedAt: x.finishedAt, durationMs: x.durationMs, bytes: x.bytes, originalBytes: x.originalBytes,
        ratio: x.bytes && x.originalBytes ? Math.round((x.bytes / x.originalBytes) * 1000) / 1000 : null, media: x.media, error: x.error, hint: x.hint,
        encrypted: x.kind === 'server' ? !!x.details.encrypted : null, compression: x.details.compression ?? null,
        verify: x.verifyStatus ? { status: x.verifyStatus, at: x.verifiedAt } : null,
        available: x.status === 'ok' ? (x.kind === 'server' ? !x.deletedAt : !x.deletedAt && !!x.snapshotId && snaps.has(`${x.projectId}/${x.targetId}/${x.snapshotId}`)) : false,
      })),
    }
  }

  /** Sizes and space: per target, per project, the disk, a 30-day trend and what retention frees next. */
  usage() {
    const s = this.settings()
    const archives = this.runs.archives(10_000)
    const perTarget = new Map<string, { id: string; name: string; kind: string; scope: 'server' | 'project'; projectId: string | null; bytes: number; items: number }>()
    const add = (key: string, base: { id: string; name: string; kind: string; scope: 'server' | 'project'; projectId: string | null }, bytes: number) => {
      const t = perTarget.get(key) ?? { ...base, bytes: 0, items: 0 }
      t.bytes += bytes; t.items++
      perTarget.set(key, t)
    }
    const recs = new Map(this.targetRecords().map((t) => [t.id, t]))
    for (const a of archives) for (const t of (a.details.targets ?? []) as { id: string; name: string; kind: string; ok: boolean }[]) {
      if (t.ok) add(`server/${t.id}`, { id: t.id, name: recs.get(t.id)?.name ?? t.name, kind: t.kind, scope: 'server', projectId: null }, a.bytes ?? 0)
    }
    const ds = new DataOpsStore(this.app.admin.db)
    const names = this.#projectNames()
    const perProject = new Map<string, { projectId: string; name: string; bytes: number; snapshots: number }>()
    const tnames = new Map<string, { name: string; kind: string }>()
    for (const p of this.app.admin.storedProjects()) for (const t of ds.targets(p.id)) tnames.set(`${p.id}/${t.id}`, { name: t.name, kind: t.kind })
    const shared = new Map((this.app.identity?.orgs.list() ?? []).flatMap((o) => organizationBackups(this.app).store.targets(o.id)).map((t) => [t.id, { name: t.name, kind: t.kind }])) // TES-925
    for (const r of this.app.admin.db.prepare('SELECT project_id, target_id, summary FROM snapshots').all() as { project_id: string; target_id: string; summary: string }[]) {
      let bytes = 0
      try { bytes = Number(JSON.parse(r.summary).bytes ?? 0) } catch { /* bad row */ }
      const pp = perProject.get(r.project_id) ?? { projectId: r.project_id, name: names.get(r.project_id) ?? r.project_id, bytes: 0, snapshots: 0 }
      pp.bytes += bytes; pp.snapshots++
      perProject.set(r.project_id, pp)
      const tn = r.target_id === 'local' ? { name: 'Local (server disk)', kind: 'local' } : tnames.get(`${r.project_id}/${r.target_id}`) ?? shared.get(r.target_id) ?? { name: r.target_id, kind: '?' }
      add(`project/${r.project_id}/${r.target_id}`, { id: r.target_id, name: tn.name, kind: tn.kind, scope: 'project', projectId: r.project_id }, bytes)
    }
    // What the next prune frees: the server retention, and each project schedule's retention with one more snapshot.
    const serverPlan = this.prunePlan(undefined, true)
    const projectFrees: { projectId: string; name: string; schedule: string; snapshots: number; bytes: number }[] = []
    for (const sch of ds.schedules().filter((x) => x.enabled && !organizationBackups(this.app).policyFor(x.projectId))) {
      const items = ds.snapshots(sch.projectId, sch.targetId).filter((x) => x.scheduleId === sch.id).map((x) => ({ id: x.id, createdAt: x.createdAt, bytes: x.summary.bytes ?? 0 }))
      const { remove } = applyRetention([{ id: '(next)', createdAt: nowIso(), bytes: 0 }, ...items], sch.retention)
      if (remove.length) projectFrees.push({ projectId: sch.projectId, name: names.get(sch.projectId) ?? sch.projectId, schedule: sch.name, snapshots: remove.length, bytes: remove.reduce((n, x) => n + x.bytes, 0) })
    }
    const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)
    const serverBytes = archives.reduce((n, a) => n + (a.bytes ?? 0), 0)
    const serverOriginal = archives.reduce((n, a) => n + (a.originalBytes ?? 0), 0)
    // On the backup disk: the built-in directories (server archives and the projects' local snapshots).
    const dirSize = (d: string) => walk(d).reduce((n, f) => { try { return n + statSync(f).size } catch { return n } }, 0)
    return {
      totals: { serverBytes, serverOriginalBytes: serverOriginal, serverArchives: archives.length, projectBytes: [...perProject.values()].reduce((n, p) => n + p.bytes, 0), projectSnapshots: [...perProject.values()].reduce((n, p) => n + p.snapshots, 0) },
      onServerDisk: { serverArchivesBytes: existsSync(this.archiveDir) ? dirSize(this.archiveDir) : 0, projectSnapshotsBytes: dirSize(join(this.app.config.dataDir, 'snapshots')) },
      disk: this.disk(s),
      targets: [...perTarget.values()].sort((a, b) => b.bytes - a.bytes),
      projects: [...perProject.values()].sort((a, b) => b.bytes - a.bytes),
      trend: this.runs.daily(since),
      nextPrune: { server: { archives: serverPlan.remove.filter((x) => x.id !== '(next)').length, bytes: serverPlan.freesBytes }, projects: projectFrees.sort((a, b) => b.bytes - a.bytes) },
    }
  }
}

export { fmtBytes }
export type { RunKind, RunStatus }
