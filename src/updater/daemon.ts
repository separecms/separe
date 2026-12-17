// TES-775 (step 2): the updater daemon (`separe-server updater serve`). A small HTTP server on a Unix socket that the
// Separe server asks to update itself to a version from the official channel; the only part of an install with Docker
// rights. One job at a time, at most MAX_UPDATES_PER_DAY a day; every job:
//
//   verifying    the release against the official channel (src/updater/channel.ts): npm, provenance, tag, installer
//   checking     `separe-server doctor --json --offline` before, so a failure that was already there does not count
//   updating     `separe-server upgrade --version v<x> --yes --json --installer-sha256 <sum>`: the install script backs up
//                the databases, keeps the previous image, builds and starts the new one and waits for /healthz
//   confirming   /healthz answers with the new version, and doctor finds no failure that was not there before
//   rolling_back `separe-server upgrade --rollback --yes --json` when the installer failed after it switched, or the
//                confirmation failed: the previous image and the database backup come back
//
// The job is written to <state dir>/job.json after every change. The installer replaces this container with the new
// image half way (`docker compose up -d`); the new updater reads job.json and follows the step that still runs
// (src/updater/runner.ts resume), so a job always finishes. Guide: docs/self-hosting/updater.md.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { chmodSync, chownSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { MAX_REQUEST_BYTES, MAX_UPDATES_PER_DAY, UPDATER_PATHS, UpdaterError, parseUpdateRequest, summaryOf, type JobSummary, type ReleaseCheck, type UpdateJob, type UpdateOutcome, type UpdatePhase, type UpdatePlan, type UpdaterStatus } from './protocol.ts'
import { verifyRelease } from './channel.ts'
import type { Runner, RunResult } from './runner.ts'

/** The shortest secret the updater accepts (the install script writes 64 hex characters). */
export const MIN_SECRET_LENGTH = 32
const MAX_LOG_LINES = 600
const HISTORY = 20
const DAY = 864e5

export interface UpdaterOptions {
  secret: string
  socket: string
  stateDir: string
  runner: Runner
  /** The Separe server inside the Compose network (http://separe:4400): its /healthz says which version runs. */
  serverUrl: string
  /** The updater's own version. */
  version: string
  /** Release checks (default: the official channel). Tests inject one. */
  verify?: (version: string, current: string | null) => Promise<ReleaseCheck>
  fetch?: typeof fetch
  now?: () => number
  /** How long the new version may take to answer /healthz after the installer (default 5 minutes). */
  healthTimeoutMs?: number
  /** Between two /healthz tries (default 3 s). */
  healthIntervalMs?: number
  /** The owner of the socket (the server's user in its container, 1000:1000), when the updater runs as root. */
  socketOwner?: { uid: number; gid: number } | null
  log?: (line: string) => void
}

interface Stored { history: JobSummary[]; started: string[] }

const digest = (s: string) => createHash('sha256').update(s).digest()
const send = (res: ServerResponse, status: number, body: unknown) => {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' })
  res.end(text)
}

/** The last JSON object in a step's stdout (the installer's --json result, doctor's report), or null. */
export function lastJson(stdout: string): Record<string, any> | null {
  const t = stdout.trim()
  if (!t) return null
  try { const v = JSON.parse(t); return v && typeof v === 'object' ? v : null } catch { /* several lines */ }
  for (const line of t.split('\n').reverse()) {
    const l = line.trim()
    if (!l.startsWith('{')) continue
    try { const v = JSON.parse(l); if (v && typeof v === 'object') return v } catch { /* next */ }
  }
  return null
}

/** Doctor's failing check ids from its --json report (null: no report). */
export const failuresOf = (report: Record<string, any> | null): string[] | null =>
  report && Array.isArray(report.checks) ? report.checks.filter((c: any) => c && c.status === 'fail' && typeof c.id === 'string').map((c: any) => c.id as string) : null

export class Updater {
  readonly o: UpdaterOptions
  #server: Server | null = null
  #job: UpdateJob | null = null
  #running: Promise<void> | null = null
  #stored: Stored = { history: [], started: [] }
  #expected: Buffer

  constructor(o: UpdaterOptions) {
    if (!o.secret || o.secret.length < MIN_SECRET_LENGTH) throw new Error(`SEPARE_UPDATER_SECRET must be at least ${MIN_SECRET_LENGTH} characters`)
    this.o = o
    this.#expected = digest(o.secret)
    mkdirSync(o.stateDir, { recursive: true, mode: 0o700 })
    this.#job = this.#read<UpdateJob>('job.json')
    this.#stored = this.#read<Stored>('history.json') ?? { history: [], started: [] }
  }

  get now() { return (this.o.now ?? Date.now)() }
  #iso() { return new Date(this.now).toISOString() }
  #log(line: string) { (this.o.log ?? ((l: string) => console.log(`[separe-updater] ${l}`)))(line) }

  #read<T>(name: string): T | null { try { return JSON.parse(readFileSync(join(this.o.stateDir, name), 'utf8')) as T } catch { return null } }
  #write(name: string, v: unknown) {
    const file = join(this.o.stateDir, name)
    writeFileSync(`${file}.tmp`, JSON.stringify(v), { mode: 0o600 })
    renameSync(`${file}.tmp`, file)
  }
  #save() { if (this.#job) this.#write('job.json', this.#job) }

  status(): UpdaterStatus {
    return { updater: this.o.version, runner: this.o.runner.kind, busy: !!this.#job && !this.#job.finishedAt, job: this.#job, history: this.#stored.history }
  }

  // ---------------------------------------------------------------------------------------------- the socket

  async listen(): Promise<void> {
    if (existsSync(this.o.socket)) rmSync(this.o.socket, { force: true }) // a socket file of an earlier process
    this.#server = createServer((req, res) => { void this.#handle(req, res) })
    await new Promise<void>((resolve, reject) => { this.#server!.once('error', reject); this.#server!.listen(this.o.socket, () => resolve()) })
    chmodSync(this.o.socket, 0o600)
    if (this.o.socketOwner) { try { chownSync(this.o.socket, this.o.socketOwner.uid, this.o.socketOwner.gid) } catch (e) { this.#log(`could not give the socket to ${this.o.socketOwner.uid}:${this.o.socketOwner.gid}: ${(e as Error).message}`) } }
    this.#log(`listening on ${this.o.socket} (runner: ${this.o.runner.kind})`)
    this.resume()
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()))
    this.#server = null
  }

  /** Wait for the running job (tests). */
  async idle(): Promise<void> { while (this.#running) await this.#running }

  #authorized(req: IncomingMessage): boolean {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
    return !!m && timingSafeEqual(digest(m[1]), this.#expected)
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      // The secret first: without it every path is the same 401, so nothing can be learned about the updater.
      if (!this.#authorized(req)) throw new UpdaterError(401, 'updater_unauthorized', 'Wrong or missing updater secret', 'The server and the updater must have the same SEPARE_UPDATER_SECRET (.env of the install)')
      const path = (req.url ?? '').split('?')[0]
      if (path === UPDATER_PATHS.status) {
        if (req.method !== 'GET') throw new UpdaterError(405, 'method_not_allowed', `${req.method} is not allowed on ${path}`)
        return send(res, 200, this.status())
      }
      if (path === UPDATER_PATHS.update) {
        if (req.method !== 'POST') throw new UpdaterError(405, 'method_not_allowed', `${req.method} is not allowed on ${path}`)
        const body = await readBody(req)
        const r = await this.request(body)
        return send(res, 'dryRun' in r ? 200 : 202, r)
      }
      throw new UpdaterError(404, 'not_found', 'The updater answers GET /v1/status and POST /v1/update only')
    } catch (e) {
      const err = e instanceof UpdaterError ? e : new UpdaterError(500, 'updater_error', (e as Error).message)
      if (!res.headersSent) send(res, err.status, err.toJSON())
    }
  }

  // ---------------------------------------------------------------------------------------------- requests

  /** The current version from the server's /healthz (null when it does not answer). */
  async current(): Promise<string | null> {
    try {
      const r = await (this.o.fetch ?? fetch)(`${this.o.serverUrl.replace(/\/$/, '')}/healthz`, { signal: AbortSignal.timeout(5000) })
      const j = await r.json() as { ok?: boolean; version?: string }
      return r.ok && j.ok && typeof j.version === 'string' ? j.version : null
    } catch { return null }
  }

  /** POST /v1/update: check, then start the job (or answer the plan of a dry run). */
  async request(body: unknown): Promise<UpdatePlan | { job: UpdateJob }> {
    const req = parseUpdateRequest(body)
    if (this.#job && !this.#job.finishedAt) throw new UpdaterError(409, 'update_in_progress', `An update to ${this.#job.version} is running`, 'Wait for it to finish: GET /v1/instance/updates shows its progress', { job: this.#job.id })
    const since = this.now - DAY
    this.#stored.started = this.#stored.started.filter((t) => Date.parse(t) > since)
    if (!req.dryRun && this.#stored.started.length >= MAX_UPDATES_PER_DAY) {
      throw new UpdaterError(429, 'update_rate_limited', `The updater ran ${MAX_UPDATES_PER_DAY} updates in the last 24 hours`, 'Wait until tomorrow, or upgrade on the server: sudo separe-server upgrade --version v<x>')
    }
    const from = await this.current()
    if (!from) throw new UpdaterError(503, 'server_unreachable', 'The Separe server does not answer /healthz, so the updater does not know which version runs', 'Start the server first (docker compose up -d), then try again')
    const release = await (this.o.verify ?? ((v, c) => verifyRelease(v, c, { fetch: this.o.fetch })))(req.version, from)
    const steps = [
      `check the server: ${this.o.runner.kind === 'docker' ? 'separe-server doctor --json --offline (the host command)' : 'doctor'}`,
      `run sudo separe-server upgrade --version ${release.tag} --yes --json (the installer ${release.installer.tag}, SHA-256 ${release.installer.sha256.slice(0, 12)}…): it backs up the databases, keeps the previous image, builds the new one and starts it`,
      `confirm that Separe ${release.version} answers /healthz and that doctor finds no new failure`,
      'roll back (the previous image and the database backup) when it does not',
    ]
    if (req.dryRun) return { dryRun: true, version: req.version, from, release, steps }
    const at = this.#iso()
    this.#job = { id: `upd_${randomBytes(6).toString('hex')}`, version: req.version, from, requestedBy: req.requestedBy, requestedAt: at, finishedAt: null, phase: 'checking', outcome: null, message: null, hint: null, error: null, release, backup: null, failingBefore: null, newFailures: [], log: [] }
    this.#stored.started.push(at)
    this.#write('history.json', this.#stored)
    this.#step(`Update to ${release.version} requested${req.requestedBy ? ` by ${req.requestedBy}` : ''}; the release passed its checks (tag ${release.tag}, npm provenance, installer ${release.installer.sha256.slice(0, 12)}…)`)
    this.#start(() => this.#run(this.#job!))
    return { job: this.#job }
  }

  #start(work: () => Promise<void>) {
    const p: Promise<void> = work().catch((e) => { this.#finish('failed', `The updater stopped: ${(e as Error).message}`, 'Check the server (sudo separe-server doctor) and the updater\'s log (docker compose logs updater)', 'updater_error') })
    this.#running = p
    void p.finally(() => { if (this.#running === p) this.#running = null })
  }

  /** After a restart: carry an unfinished job on from the step it was in. */
  resume() {
    const j = this.#job
    if (!j || j.finishedAt) return
    const since = j.log.at(-1)?.at ?? null // the step's lines after this one are new; the earlier ones are in the log
    this.#step(`The updater restarted during the job (phase ${j.phase}); carrying on`, 'warn')
    this.#start(() => this.#run(j, j.phase, since))
  }

  // ---------------------------------------------------------------------------------------------- the job

  #step(text: string, level: 'info' | 'warn' | 'error' = 'info') {
    const j = this.#job
    this.#log(text)
    if (!j) return
    j.log.push({ at: this.#iso(), text: text.slice(0, 2000), ...(level !== 'info' ? { level } : {}) })
    if (j.log.length > MAX_LOG_LINES) j.log.splice(1, j.log.length - MAX_LOG_LINES, { at: this.#iso(), text: '… (earlier lines left out)' })
    this.#save()
  }
  #phase(p: UpdatePhase) { if (this.#job) { this.#job.phase = p; this.#save() } }

  #finish(outcome: UpdateOutcome, message: string, hint: string | null = null, error: string | null = null) {
    const j = this.#job
    if (!j || j.finishedAt) return
    Object.assign(j, { phase: 'finished', outcome, message, hint, error, finishedAt: this.#iso() })
    this.#step(message, outcome === 'updated' ? 'info' : outcome === 'failed' ? 'error' : 'warn')
    this.#stored.history = [summaryOf(j), ...this.#stored.history.filter((h) => h.id !== j.id)].slice(0, HISTORY)
    this.#write('history.json', this.#stored)
  }

  async #exec(j: UpdateJob, step: string, args: string[], resume: boolean, since: string | null = null): Promise<RunResult | null> {
    const name = `${j.id}-${step}`
    const onLine = (l: string) => this.#step(l)
    if (resume) return this.o.runner.resume(name, onLine, since)
    return this.o.runner.run(name, args, onLine)
  }

  async #doctor(j: UpdateJob, step: string): Promise<string[] | null> {
    const r = await this.#exec(j, step, ['doctor', '--json', '--offline'], false)
    const f = failuresOf(lastJson(r?.stdout ?? ''))
    if (!f) this.#step('doctor gave no report', 'warn')
    return f
  }

  /** Wait until /healthz answers `version` (or the timeout); the version that answered last. */
  async #healthy(version: string): Promise<string | null> {
    const until = Date.now() + (this.o.healthTimeoutMs ?? 5 * 60e3) // a real deadline (the `now` option is the date of records)
    let seen: string | null = null
    for (;;) {
      seen = await this.current()
      if (seen === version || Date.now() >= until) return seen
      await new Promise((r) => setTimeout(r, this.o.healthIntervalMs ?? 3000))
    }
  }

  async #run(j: UpdateJob, from: UpdatePhase = 'checking', since: string | null = null): Promise<void> {
    const v = j.version
    if (from === 'verifying') { this.#finish('unchanged', 'The updater restarted before the update began; nothing was changed', 'Start the update again'); return }
    let before: string[] | null = null
    if (from === 'checking') {
      this.#phase('checking')
      this.#step('Checking the server before the update (separe-server doctor)')
      before = await this.#doctor(j, 'doctor-before')
      if (before?.length) this.#step(`Already failing before the update: ${before.join(', ')} (not counted against the new version)`, 'warn')
      j.failingBefore = before
      this.#save()
    } else before = j.failingBefore ?? null

    if (from === 'checking' || from === 'updating') {
      this.#phase('updating')
      if (from === 'checking') this.#step(`Running the installer: separe-server upgrade --version v${v}`)
      const sha = j.release?.installer.sha256
      const args = ['upgrade', '--version', `v${v}`, '--yes', '--json', ...(sha ? ['--installer-sha256', sha] : [])]
      const r = await this.#exec(j, 'upgrade', args, from === 'updating', since)
      if (r) {
        const result = lastJson(r.stdout)
        if (typeof result?.backup === 'string' && result.backup) j.backup = result.backup
        if (r.code !== 0) {
          const why = typeof result?.error === 'string' ? result.error : `the installer exited with ${r.code}`
          if (!j.backup) {
            const now = await this.current()
            this.#finish(now === j.from ? 'unchanged' : 'failed', `The update to ${v} stopped before anything was switched: ${why}. Separe ${now ?? '?'} keeps running`,
              typeof result?.hint === 'string' ? result.hint : 'Read the installer log on the server (/var/log/separe-install.log), fix the cause and try again', 'installer_failed')
            return
          }
          this.#step(`The installer failed after it switched: ${why}`, 'error')
          return this.#rollback(j, `the installer failed (${why})`)
        }
        this.#step(`The installer finished${j.backup ? `; backup: ${j.backup}` : ''}`)
      } else this.#step('The installer step was not found after the restart; checking which version runs', 'warn')
    }

    if (from !== 'rolling_back') {
      this.#phase('confirming')
      this.#step(`Waiting for Separe ${v} to answer /healthz`)
      const seen = await this.#healthy(v)
      if (seen !== v) return this.#rollback(j, seen ? `Separe ${seen} answers instead of ${v}` : `Separe ${v} did not answer /healthz in time`)
      this.#step(`Separe ${v} answers; checking it with separe-server doctor`)
      const after = await this.#doctor(j, 'doctor-after')
      const fresh = after ? after.filter((id) => !(before ?? []).includes(id)) : []
      if (fresh.length) { j.newFailures = fresh; return this.#rollback(j, `doctor finds new failures: ${fresh.join(', ')}`) }
      this.#finish('updated', `Updated from ${j.from ?? '?'} to ${v}${after ? '' : ' (doctor gave no report; /healthz answers)'}`)
      return
    }
    return this.#rollback(j, 'carrying on the rollback after a restart', true, since)
  }

  async #rollback(j: UpdateJob, reason: string, resume = false, since: string | null = null): Promise<void> {
    this.#phase('rolling_back')
    if (!resume) this.#step(`Rolling back: ${reason}`, 'warn')
    const args = ['upgrade', '--rollback', '--yes', '--json']
    let r = await this.#exec(j, 'rollback', args, resume, since)
    // A restart before the rollback's helper started: start it now, unless the previous version already answers.
    if (!r && resume && (await this.current()) !== j.from) r = await this.#exec(j, 'rollback', args, false)
    const now = await this.current()
    if ((r && r.code === 0) || (!r && now && now === j.from)) {
      this.#finish('rolled_back', `The update to ${j.version} was rolled back (${reason}); Separe ${now ?? j.from ?? '?'} runs with the database of the backup${j.backup ? ` ${j.backup}` : ''}`,
        'Read the log above and the release notes, then try again or upgrade on the server: sudo separe-server upgrade', 'update_rolled_back')
      return
    }
    const why = typeof lastJson(r?.stdout ?? '')?.error === 'string' ? `: ${lastJson(r!.stdout)!.error}` : ''
    this.#finish('failed', `The update to ${j.version} failed (${reason}) and the rollback did not finish${why}`,
      'On the server: sudo separe-server upgrade --rollback, then sudo separe-server doctor (docs/self-hosting/install-script.md#roll-back-an-upgrade)', 'rollback_failed')
  }
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    // Past the limit the rest is read and dropped (not kept), so the answer is a 413 rather than a cut connection.
    req.on('data', (b: Buffer) => { size += b.length; if (size <= MAX_REQUEST_BYTES) chunks.push(b) })
    req.on('end', () => {
      if (size > MAX_REQUEST_BYTES) return reject(new UpdaterError(413, 'payload_too_large', `The body is larger than ${MAX_REQUEST_BYTES} bytes`))
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text.trim()) return resolve({})
      try { resolve(JSON.parse(text)) } catch { reject(new UpdaterError(400, 'bad_request', 'The body is not JSON')) }
    })
    req.on('error', reject)
  })
}
