// TES-477: files follow the visibility of their documents.
//
// A document that becomes public takes its private files (uploaded into it while it was private) into the media
// library, so the website can show them. A document that becomes private takes the library files that only private
// documents use into private storage, so their public URLs stop working. A file something public still uses stays
// public. "Becomes" covers every way a document's effective visibility changes: its own switch, an ancestor's, a move
// in the page tree.
//
// How it stays safe:
//  1. The write that changes the visibility stores a job row in the same transaction (the content service's `files`
//     hook), naming the documents and the direction. Privacy of the content itself is already in force.
//  2. The job copies the blobs to their new place (content-addressed keys: copying twice is harmless).
//  3. One transaction (ContentService.swapAssets) creates the new asset document, rewrites every reference to the old
//     one and removes the old one. The two ids differ only by the `private-` prefix. No reference is ever broken. The
//     same transaction records on the job row which old blobs are now unused.
//  4. The old blobs are deleted and the CDN is told to drop a file that became private. Then the row is deleted.
// A crash at any point leaves a row; `resume()` (server start) and the next job of the dataset finish it. Every step
// decides from the stored state, so repeating it changes nothing (also when two server processes try the same job).
//
// TES-509, when a move fails (storage credentials, permissions, an outage):
//  - The row keeps the count, the last error and the time of the next try. A sweep (every 30 seconds, `start()`)
//    retries with a growing delay (RETRY_BACKOFF_MS, about a day in total). The row is the state: a restart goes on,
//    and tries every waiting job at once (a restart usually follows a fixed configuration).
//  - After the last automatic try the job is `failed`: it is recorded in the activity log (visibility.files_failed)
//    and waits for a retry by hand (`retry()`: POST /v1/instance/file-moves/retry, also through MCP call_api) or a restart.
//  - A failing job does not hold up the other jobs of its dataset. Order does not matter: every job acts only on
//    documents that still have the visibility it was written for.
//  - Every storage call has a time limit, so a storage that does not answer fails the job instead of blocking the
//    dataset's worker. The call that hung is abandoned; if it completes later it leaves at most a copy with a
//    content-addressed name, which the retry uses or removes.
//  - `separe doctor` and Server admin › Health show what waits (src/media/follow-jobs.ts).
// C16 (TES-517): the rows are a durable queue (src/lib/queue.ts): a worker claims a job (a lease) before it works on
// it, so two server processes do not run the same job at once, and the backoff is the shared one. The steps stay
// idempotent: a job that outlives its lease (very large files) and is picked up by another process is still safe.
import { readFileSync } from 'node:fs'
import type { App } from '../server/context.ts'
import type { Ctx, FilePlan, VisibilityChange } from '../content/service.ts'
import { collectRefs } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { Dataset, Project } from '../store/types.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { privacyOf, isPrivateDoc, isPrivateLibraryFile } from '../content/visibility.ts'
import { privateFileOfAssetId, libraryFileOfAssetId, privateBlobKey } from '../forms/signed.ts'
import { systemCtx } from '../dataops/core.ts'
import { blobPut, blobLocalPath, blobExists, blobDelete, type BlobStorage } from './media.ts'
import { RETRY_BACKOFF_MS, fileMoveReport, leavesFilesPublic, type FileJobRow, type FileMoveJob, type FileMoveReport } from './follow-jobs.ts'
import { SepareError } from '../lib/errors.ts'
import { recordAssetUpload } from './uploads.ts'
import { isObj } from '../lib/json.ts'
import { randomUUID } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { releases } from '../releases/service.ts'
import { DurableQueue } from '../lib/queue.ts' // C16
import { MAX_VERSIONS } from './versions.ts' // TES-545
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

const draftOf = (id: string) => `drafts.${id}`
const PRIVATE = 'private-'

/** One file on its way: the asset document it leaves and the one it becomes. */
interface Move { to: 'public' | 'private'; from: string; into: string; kind: 'images' | 'files'; file: string; sha: string }
interface Decision { moves: Move[]; stayPublic: number }
type JobRow = FileJobRow

/** How long a write waits for its files before it answers (the job goes on after that). */
const SETTLE_MS = 20_000
/** How often the sweep looks for jobs whose next try is due. */
const SWEEP_MS = 30_000
/** How long a worker holds a job (C16). */
const LEASE_MS = 10 * 60_000
/** A storage call that takes longer fails the job (plus a second per 256 KB of the file). */
const STORAGE_TIMEOUT_MS = 60_000

/** The workers the writes of the current request started (see settle()). */
const started = new AsyncLocalStorage<Set<Promise<void>>>()
async function settled(jobs: Promise<void>[], timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  await Promise.race([Promise.allSettled(jobs), new Promise((r) => { timer = setTimeout(r, timeoutMs); timer.unref?.() })])
  clearTimeout(timer)
}

class FileFollow {
  app: App
  #running = new Map<string, Promise<void>>()
  /** Test hook: called between the steps of a job ("copied", "swapped"); a throw simulates a crash there. */
  onStep?: (step: 'copied' | 'swapped', job: string) => void
  /** The time limit of one storage call (tests shorten it). */
  storageTimeoutMs = STORAGE_TIMEOUT_MS
  /** The clock of the retry schedule (tests move it). */
  now: () => number = Date.now

  /** C16: the job rows as a durable queue. Every row waits (a finished job is deleted); the schedule is #isDue's. */
  readonly queue: DurableQueue

  constructor(app: App) {
    this.app = app
    this.queue = new DurableQueue(() => this.#db, { table: 'visibility_file_jobs', waiting: '1 = 1', backoffMs: RETRY_BACKOFF_MS, leaseMs: LEASE_MS, live: (a) => notInTrash(`${a}project_id`), dueWithoutTime: true })
    app.content.files = {
      plan: (ctx, changes, get) => { const d = this.#decide(ctx, changes, get); return { toPublic: d.moves.filter((m) => m.to === 'public').length, toPrivate: d.moves.filter((m) => m.to === 'private').length, stayPublic: d.stayPublic } satisfies FilePlan },
      enqueue: (ctx, changes, transactionId) => this.#enqueue(ctx, changes, transactionId),
      kick: (ctx) => { const p = this.#kick(ctx.ds.id); started.getStore()?.add(p) },
    }
  }

  get #db() { return this.app.admin.db }

  #enqueue(ctx: Ctx, changes: VisibilityChange[], transactionId: string) {
    // Nothing to follow when no changed document references a file: most visibility changes end here, without a row.
    const raw = this.app.store.load(ctx.ds)
    const touches = changes.some((c) => [raw.get(c.id), raw.get(draftOf(c.id))].some((d) => d && collectRefs(d).some((r) => /^(private-)?(image|file)-/.test(r.id))))
    if (!touches) return
    this.#db.prepare('INSERT INTO visibility_file_jobs (id, dataset_id, project_id, author, changes, copied, moved, attempts, error, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, 0, NULL, ?)')
      .run(`vfj_${transactionId}_${randomUUID().slice(0, 8)}`, ctx.ds.id, ctx.project.id, ctx.access.author, JSON.stringify(changes), new Date().toISOString())
  }

  /** Every job row of the live projects (all datasets, or one), oldest first. */
  pending(datasetId?: string): JobRow[] {
    const rows = datasetId
      ? this.#db.prepare(`SELECT * FROM visibility_file_jobs WHERE dataset_id = ? AND ${notInTrash()} ORDER BY created_at, id`).all(datasetId)
      : this.#db.prepare(`SELECT * FROM visibility_file_jobs WHERE ${notInTrash()} ORDER BY created_at, id`).all()
    return rows as unknown as JobRow[]
  }

  /** Is the job's next try due? New jobs at once; failed ones when their delay is over; given up ones never on their own. */
  #isDue(row: JobRow): boolean {
    return !row.failed_at && (!row.next_attempt_at || Date.parse(row.next_attempt_at) <= this.now())
  }

  /**
   * Start working on a dataset's jobs (one worker per dataset; a second call joins the running one). The worker takes
   * the jobs that are due, oldest first, each once; `all` takes every job whatever its schedule (server start).
   */
  #kick(datasetId: string, all = false): Promise<void> {
    const running = this.#running.get(datasetId)
    if (running) return all ? running.catch(() => {}).then(() => this.#kick(datasetId, true)) : running
    const p = (async () => {
      // 0.63 review: the worker leaves `#running` in the same turn in which it saw no row. With `.finally()` it left a
      // tick later, and a write that committed in between joined a worker that had already finished: its job waited
      // for the next visibility change of the dataset or a restart.
      try {
        await Promise.resolve() // after the commit that enqueued the job has returned
        const tried = new Set<string>()
        for (;;) {
          const row = this.pending(datasetId).find((r) => !tried.has(r.id) && (all || this.#isDue(r)))
          if (!row) break
          tried.add(row.id)
          // C16: another server process may be on it; then it is that process's job.
          if (!this.queue.claim(row.id, this.now())) continue
          // TES-509: a job that fails is scheduled again and the worker goes on with the next one.
          try { await this.#job(row) } catch (e) { this.#failed(row, e) } finally { this.#release(row.id) }
        }
      } finally { this.#running.delete(datasetId) }
    })()
    this.#running.set(datasetId, p)
    p.catch(() => {}) // a failure is logged and counted on the row; nobody has to await the worker
    return p
  }

  /** Resolves when no job is running, in any dataset (tests, the CLI). */
  async idle(timeoutMs = SETTLE_MS): Promise<void> {
    if (!this.#running.size) return
    await settled([...this.#running.values()], timeoutMs)
  }

  /**
   * Run one request and answer once the files of *its* writes have followed (so "make public" answers with the files
   * in place), at most `timeoutMs` later; the job goes on after that. 0.63 review: a request waits only for the jobs
   * its own writes started. Before, every POST of the instance (other projects, form submissions, MCP calls) waited
   * up to 20 seconds while any job was running.
   */
  async settle(fn: () => Promise<void>, timeoutMs = SETTLE_MS): Promise<void> {
    const mine = new Set<Promise<void>>()
    await started.run(mine, fn)
    if (mine.size) await settled([...mine], timeoutMs)
  }

  /** TES-509: count the failure, keep the error and schedule the next try; after the last one the job waits for a person. */
  #failed(row: JobRow, e: unknown) {
    console.error('[separe] files could not follow a visibility change', row.id, e)
    const at = new Date(this.now()).toISOString()
    const error = String((e as Error)?.message ?? e).slice(0, 500)
    const { attempts, gaveUp, nextAttemptAt: next } = this.queue.failure(Number(row.attempts), this.now()) // C16: the shared backoff
    try {
      this.#db.prepare('UPDATE visibility_file_jobs SET attempts = ?, error = ?, last_attempt_at = ?, next_attempt_at = ?, failed_at = ? WHERE id = ?')
        .run(attempts, error, at, next, gaveUp ? row.failed_at ?? at : null, row.id)
    } catch (err) { console.error('[separe] could not record a failed file move', row.id, err); return }
    if (!gaveUp || row.failed_at) return // recorded once, when the automatic retries end
    try {
      const names = this.#names(row)
      this.app.activity.record({
        action: 'visibility.files_failed', category: 'media', outcome: 'failed', projectId: names.project ? row.project_id : null, dataset: names.dataset,
        target: { type: 'file_move', id: row.id, label: names.dataset ? `${names.project} / ${names.dataset}` : null },
        details: { job: row.id, attempts, error, stillPublic: leavesFilesPublic(row) },
      })
    } catch (err) { console.error('[separe] could not record a failed file move in the activity log', row.id, err) }
  }

  /** C16: give the lease back (the row is gone when the job finished). */
  #release(id: string) {
    try { this.queue.release(id) } catch (err) { console.error('[separe] could not release a file move', id, err) }
  }

  #names(row: JobRow): { project: string | null; dataset: string | null } {
    const project = this.app.admin.project(row.project_id)
    const ds = project && this.app.admin.datasets(project.id).find((d) => d.id === row.dataset_id)
    return { project: project?.name ?? null, dataset: ds?.name ?? null }
  }

  /** Server start: finish what a previous process left. Every waiting job is tried, whatever its schedule. */
  async resume(): Promise<void> {
    let ids: string[] = []
    try { ids = [...new Set(this.pending().map((r) => r.dataset_id))] } catch { return } // a database without the table
    await Promise.allSettled(ids.map((id) => this.#kick(id, true)))
  }

  /** TES-509: try the jobs whose delay is over (the periodic sweep; a write of the dataset does the same). */
  async sweep(): Promise<void> {
    let ids: string[] = []
    try { ids = [...new Set(this.pending().filter((r) => this.#isDue(r)).map((r) => r.dataset_id))] } catch { return }
    await Promise.allSettled(ids.map((id) => this.#kick(id)))
  }

  /** Server start: finish what a previous process left, then retry failed moves on their schedule. Returns the stop function. */
  start(intervalMs = SWEEP_MS): () => void {
    void this.resume()
    return this.app.jobs.every('file-moves', { intervalMs, run: () => this.sweep() })
  }

  /** TES-509: what is waiting, for people and agents (GET /v1/instance/file-moves, MCP get_instance_status { part: "file_moves" }). */
  report(): FileMoveReport {
    return fileMoveReport((sql, params = []) => this.#db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[])
  }

  /**
   * TES-509: retry by hand. The chosen jobs (all without `ids`) start their schedule again and are tried now; the
   * answer comes when they finished or after `timeoutMs` (they go on). `dryRun` only lists what would be retried.
   */
  async retry(opts: { ids?: string[]; dryRun?: boolean; timeoutMs?: number } = {}): Promise<{ dryRun: boolean; retried: number; done: number; remaining: FileMoveJob[]; jobs: FileMoveJob[] }> {
    const before = this.report().jobs
    const unknown = opts.ids?.filter((id) => !before.some((j) => j.id === id)) ?? []
    if (unknown.length) throw new SepareError(404, 'file_move_not_found', `No waiting file move with the id ${unknown.join(', ')}`, { details: { ids: unknown }, hint: 'List the waiting moves with GET /v1/instance/file-moves (MCP: get_instance_status { part: "file_moves" }); a move that finished is no longer listed' })
    const jobs = opts.ids ? before.filter((j) => opts.ids!.includes(j.id)) : before
    if (opts.dryRun || !jobs.length) return { dryRun: !!opts.dryRun, retried: 0, done: 0, remaining: opts.dryRun ? jobs : [], jobs }
    for (const j of jobs) this.#db.prepare('UPDATE visibility_file_jobs SET attempts = 0, next_attempt_at = NULL, failed_at = NULL WHERE id = ?').run(j.id)
    // A worker that is running may have tried these jobs already: wait for it, then start one that sees them as new.
    const run = async (datasetId: string) => { await this.#running.get(datasetId)?.catch(() => {}); await this.#kick(datasetId) }
    await settled([...new Set(jobs.map((j) => j.datasetId))].map(run), opts.timeoutMs ?? SETTLE_MS)
    const after = new Map(this.report().jobs.map((j) => [j.id, j]))
    const remaining = jobs.flatMap((j) => after.get(j.id) ?? [])
    return { dryRun: false, retried: jobs.length, done: jobs.length - remaining.length, remaining, jobs }
  }

  /** One storage call with a time limit (TES-509): a storage that does not answer fails the job, it does not block the worker. */
  async #storage<T>(what: string, call: Promise<T>, bytes = 0): Promise<T> {
    const ms = this.storageTimeoutMs + Math.ceil(bytes / (256 * 1024)) * 1000
    let timer: NodeJS.Timeout | undefined
    call.catch(() => {}) // when the limit wins, a later rejection of the abandoned call has no listener
    try {
      return await Promise.race([call, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`The storage did not answer within ${Math.round(ms / 1000)} s (${what})`)), ms); timer.unref?.() })])
    } finally { clearTimeout(timer) }
  }
  #delete(s: BlobStorage, key: string): Promise<void> { return this.#storage(`deleting ${key}`, blobDelete(s, key)) }

  /** Work on one dataset's jobs now and wait for them (tests, the CLI). */
  run(datasetId: string): Promise<void> { return this.#kick(datasetId) }

  // ---------------------------------------------------------------- deciding
  /**
   * Which files move for these changes, in the state `get` shows. A change is acted on only while the document still
   * has that visibility, so a job that runs late (or twice) follows the document as it is now.
   */
  #decide(ctx: Ctx, changes: VisibilityChange[], get: (id: string) => Doc | undefined): Decision {
    const privacy = privacyOf(this.app.schemas.get(ctx.project.id))
    const isPrivate = (base: string) => { const d = get(base) ?? get(draftOf(base)); return d ? isPrivateDoc(d, privacy) : undefined }
    const moves = new Map<string, Move>()
    const candidates = new Set<string>()
    for (const c of changes) {
      if (isPrivate(c.id) !== (c.to === 'private')) continue
      for (const d of [get(c.id), get(draftOf(c.id))]) {
        if (!d) continue
        for (const r of collectRefs(d)) {
          const asset = get(r.id)
          if (!asset || !ASSET_TYPES.has(asset._type) || moves.has(r.id)) continue
          if (c.to === 'public') {
            const own = privateFileOfAssetId(r.id)
            if (own && asset.private === true && asset._type === own.type) {
              moves.set(r.id, { to: 'public', from: r.id, into: r.id.slice(PRIVATE.length), kind: own.type === 'separe.imageAsset' ? 'images' : 'files', file: own.file, sha: own.file.slice(0, 40) })
            }
          } else if (libraryFileOfAssetId(r.id)?.type === asset._type && asset.private !== true && !isPrivateLibraryFile(asset)) candidates.add(r.id) // TES-982: a private library file stays in the library, whatever happens to the document
        }
      }
    }
    // To private: only when every use is private. Something public still showing the file keeps it public.
    let stayPublic = 0
    const keepsPublic = (id: string) => {
      const users = this.app.content.referrers(ctx.ds, id)
      return users.some((u) => { const d = get(u); return !!d && (ASSET_TYPES.has(d._type) || !isPrivateDoc(d, privacy)) }) || this.#usedElsewhere(ctx, id)
    }
    const toPrivate = (id: string) => { const lib = libraryFileOfAssetId(id)!; moves.set(id, { to: 'private', from: id, into: PRIVATE + id, kind: lib.kind, file: lib.file, sha: lib.file.slice(0, 40) }) }
    for (const id of candidates) {
      if (keepsPublic(id)) { stayPublic++; continue }
      toPrivate(id)
    }
    // TES-545: earlier versions follow their file. A file that moves takes the files it replaced (`replaces`) along, so
    // a file that turned private leaves no public copy of an earlier version, and one that turned public brings its
    // versions back to the library. Going private, a version something public still uses stays public.
    for (const m of [...moves.values()]) {
      const seen = new Set([m.from])
      let id: unknown = get(m.from)?.replaces
      while (typeof id === 'string' && !seen.has(id) && seen.size < MAX_VERSIONS) {
        seen.add(id)
        const v = get(id)
        if (!v || !ASSET_TYPES.has(v._type)) break
        if (!moves.has(id)) {
          if (m.to === 'private' && libraryFileOfAssetId(id)?.type === v._type && v.private !== true && !isPrivateLibraryFile(v)) { if (keepsPublic(id)) stayPublic++; else toPrivate(id) }
          const own = m.to === 'public' ? privateFileOfAssetId(id) : null
          if (own && v.private === true && v._type === own.type) moves.set(id, { to: 'public', from: id, into: id.slice(PRIVATE.length), kind: own.type === 'separe.imageAsset' ? 'images' : 'files', file: own.file, sha: own.file.slice(0, 40) })
        }
        id = v.replaces
      }
    }
    return { moves: [...moves.values()], stayPublic }
  }

  /** A library file used outside this dataset's documents: project settings, a waiting release, another dataset, a profile. */
  #usedElsewhere(ctx: Ctx, id: string): boolean {
    if (JSON.stringify(ctx.project.settings).includes(id)) return true
    for (const d of this.app.admin.datasets(ctx.project.id)) if (d.id !== ctx.ds.id && this.app.store.load(d).has(id)) return true
    try {
      if (this.#db.prepare("SELECT 1 FROM release_documents d JOIN releases r ON r.dataset_id = d.dataset_id AND r.id = d.release_id WHERE d.dataset_id = ? AND r.state IN ('active','scheduled') AND d.doc LIKE ? LIMIT 1")
        .get(ctx.ds.id, `%"${id}"%`)) return true
    } catch { /* no releases in this mode */ }
    // 0.63 review: a member's profile shows the file (profile fields take library images and files; they are public content).
    try {
      if (this.#db.prepare('SELECT 1 FROM project_profiles WHERE project_id = ? AND fields LIKE ? LIMIT 1').get(ctx.project.id, `%"${id}"%`)) return true
    } catch { /* no profiles in this mode */ }
    return false
  }

  // ---------------------------------------------------------------- the job
  async #job(row: JobRow) {
    const remove = () => this.#db.prepare('DELETE FROM visibility_file_jobs WHERE id = ?').run(row.id)
    const project = this.app.admin.project(row.project_id)
    const ds = project && this.app.admin.datasets(project.id).find((d) => d.id === row.dataset_id)
    if (!project || !ds) { remove(); return }
    const ctx = systemCtx(this.app, project, ds, row.author)
    // Copies an earlier try made (or this one makes) that no asset document ends up naming are removed at the end.
    const attempted = new Map<string, Move>((row.copied ? JSON.parse(row.copied) as Move[] : []).map((m) => [m.from, m]))
    const done = async () => { await this.#sweep(project, [...attempted.values()]); remove() }
    if (row.moved) { await this.#cleanup(project, ds, JSON.parse(row.moved) as Move[]); await done(); return }
    const changes = JSON.parse(row.changes) as VisibilityChange[]
    const lookup = () => { const raw = this.app.store.load(ds); return (id: string) => raw.get(id) }
    const first = this.#decide(ctx, changes, lookup())
    if (!first.moves.length) { await done(); return }
    for (const m of first.moves) attempted.set(m.from, m)
    let swapped = false
    try {
      swapped = await this.#move(row, ctx, changes, first, attempted, lookup)
    } catch (e) {
      // The documents were not swapped: no copy may stay behind (a public copy of a private file least of all).
      // (When the storage is the reason for the failure this can fail too: `copied` stays on the row for the next try.)
      if (!swapped && !this.#moved(row.id)) await this.#sweep(project, [...attempted.values()]).catch(() => {})
      throw e
    }
    await done()
  }

  #moved(id: string): boolean {
    return !!(this.#db.prepare('SELECT moved FROM visibility_file_jobs WHERE id = ?').get(id) as { moved?: string | null } | undefined)?.moved
  }

  /** Steps 1 to 3 of a job. Returns once the old blobs are gone. */
  async #move(row: JobRow, ctx: Ctx, changes: VisibilityChange[], first: Decision, attempted: Map<string, Move>, lookup: () => (id: string) => Doc | undefined): Promise<boolean> {
    const { project, ds } = ctx
    // 1. The blobs, at their new place. The old ones stay until the documents point at the new ones.
    this.#db.prepare('UPDATE visibility_file_jobs SET copied = ? WHERE id = ?').run(JSON.stringify([...attempted.values()]), row.id)
    const copied = new Set<string>()
    for (const m of first.moves) {
      const pub = this.app.blobKey(project.id, `${m.kind}/${m.file}`), priv = privateBlobKey(project.id, m.file)
      const target = m.to === 'public' ? this.app.blobs : this.app.privateBlobs, key = m.to === 'public' ? pub : priv
      const src = await this.#storage(`reading ${m.kind}/${m.file}`, m.to === 'public' ? blobLocalPath(this.app.privateBlobs, priv) : blobLocalPath(this.app.blobs, pub))
      if (!src) { // the file is gone: nothing to move, the asset stays as it is; the target may be there from an earlier try
        if (await this.#storage(`looking for ${m.kind}/${m.file}`, blobExists(target, key))) copied.add(m.from)
        continue
      }
      const body = readFileSync(src)
      await this.#storage(`copying ${m.kind}/${m.file}`, blobPut(target, key, body), body.byteLength)
      copied.add(m.from)
    }
    this.onStep?.('copied', row.id)
    // 2. The documents, in one transaction. Decided again: the copies took time, and from here on nothing awaits.
    const get = lookup()
    // A document of a type the schema no longer has cannot be rewritten: its files stay where they are.
    const schema = this.app.schemas.get(project.id)
    const rewritable = (m: Move) => this.app.content.referrers(ds, m.from).every((u) => { const d = get(u); return !d || ASSET_TYPES.has(d._type) || schema.get(d._type)?.type === 'document' })
    const moves = this.#decide(ctx, changes, get).moves.filter((m) => copied.has(m.from) && rewritable(m))
    if (!moves.length) return false
    const swap = new Map(moves.map((m) => [m.from, m.into]))
    const assets: Doc[] = []
    for (const m of moves) {
      if (get(m.into)) continue // the same file is already there (uploaded on its own): the references just move over
      const old = get(m.from)!
      const next: Doc = { ...old, _id: m.into }
      if (m.to === 'public') { delete next.private; next.path = `${m.kind}/${m.file}`; next.url = this.app.assetUrl(ctx, m.file, m.kind) } else { next.private = true; next.path = `private/${m.file}`; next.url = null }
      // TES-545: the version links follow the files that move with them.
      for (const k of ['replaces', 'replacedBy'] as const) { const to = typeof next[k] === 'string' ? swap.get(next[k] as string) : undefined; if (to) next[k] = to }
      assets.push(next)
    }
    const documents = new Map<string, Doc>()
    for (const m of moves) {
      for (const u of this.app.content.referrers(ds, m.from)) {
        const d = documents.get(u) ?? get(u)
        if (d && !ASSET_TYPES.has(d._type)) documents.set(u, rewriteRefs(d, swap) as Doc)
      }
    }
    this.app.content.swapAssets(ctx, { assets, remove: moves.map((m) => m.from), documents: [...documents.values()],
      inTransaction: () => {
        this.#db.prepare('UPDATE visibility_file_jobs SET moved = ? WHERE id = ?').run(JSON.stringify(moves), row.id)
        // 0.63 review: versions waiting in releases name the file too. Without this a release that held a version
        // with a file that moved could not be published any more (asset_missing).
        releases(this.app).store.rewriteWaitingVersions(ds.id, [...swap.keys()], (d) => rewriteRefs(d, swap) as Doc)
      } })
    for (const a of assets) if (a.private !== true) recordAssetUpload(this.#db, ds.id, a._id, row.author)
    this.onStep?.('swapped', row.id)
    // 3. The old blobs.
    await this.#cleanup(project, ds, moves)
    return true
  }

  /** A copy made for a move that did not happen (the document changed again, a crash): removed unless an asset names it. */
  async #sweep(project: Project, attempted: Move[]) {
    const held = (id: string) => this.app.admin.datasets(project.id).some((d) => this.app.store.load(d).has(id))
    for (const m of attempted) {
      if (held(m.into)) continue
      if (m.to === 'public') await this.#delete(this.app.blobs, this.app.blobKey(project.id, `${m.kind}/${m.file}`))
      else await this.#delete(this.app.privateBlobs, privateBlobKey(project.id, m.file))
    }
  }

  /** Delete the blobs the moved assets left behind, unless another dataset of the project still holds the same asset. */
  async #cleanup(project: Project, ds: Dataset, moves: Move[]) {
    const held = (id: string) => this.app.admin.datasets(project.id).some((d) => this.app.store.load(d).has(id))
    const purge: string[] = []
    for (const m of moves) {
      if (held(m.from)) continue
      if (m.to === 'public') { await this.#delete(this.app.privateBlobs, privateBlobKey(project.id, m.file)); continue }
      await this.#delete(this.app.blobs, this.app.blobKey(project.id, `${m.kind}/${m.file}`))
      await this.#delete(this.app.blobs, this.app.blobKey(project.id, `thumbs/${ds.name}/${m.sha}.webp`))
      await this.#delete(this.app.blobs, this.app.blobKey(project.id, `thumbs/${m.sha}.webp`))
      purge.push(m.sha)
    }
    // The public URL of a file that became private must stop answering from the CDN too (every size and format).
    const settings = project.settings.cache?.purge
    if (purge.length && settings) {
      try {
        const [{ purger }, { assetCacheTag }] = await Promise.all([import('../cache/index.ts'), import('../cache/http.ts')])
        await this.#storage('purging the CDN', purger(this.app).purgeNow(project.id, ds.name, settings, purge.map((sha) => assetCacheTag(project.id, sha))))
      } catch (e) { console.error('[separe] asset purge failed', e) }
    }
  }
}

/** `v` with every reference to a key of `swap` pointing at its value (copies only what changes). */
export function rewriteRefs(v: unknown, swap: Map<string, string>): unknown {
  if (Array.isArray(v)) {
    let out: unknown[] | undefined
    v.forEach((x, i) => { const n = rewriteRefs(x, swap); if (n !== x) (out ??= [...v])[i] = n })
    return out ?? v
  }
  if (!isObj(v)) return v
  let out: Record<string, unknown> | undefined
  if (typeof v._ref === 'string' && swap.has(v._ref)) out = { ...v, _ref: swap.get(v._ref)! }
  for (const [k, x] of Object.entries(v)) {
    const n = rewriteRefs(x, swap)
    if (n !== x) (out ??= { ...v })[k] = n
  }
  return out ?? v
}

const services = new WeakMap<App, FileFollow>()
export function fileFollow(app: App): FileFollow {
  let s = services.get(app)
  if (!s) services.set(app, (s = new FileFollow(app)))
  return s
}
