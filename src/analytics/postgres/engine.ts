// TES-995: analytics on Postgres: a schema of the content's database, or of another one. The contract is ../engine.ts.
//
//   flushes                 the outbox (../outbox.ts) and one transaction each (writer.ts)
//   reads                   a transaction of one state each (reader.ts)
//   retention, day and month rows, erases   short transactions under a lock (upkeep.ts)
//
// The database can be away: a start without it, a restart of it, a network that ends. Nothing of the content waits for it.
// While it is away flushes wait in the outbox, reads answer 503 at once, and a probe looks every few seconds until it is
// back. Its schema is made and brought up to date with the first contact.
import { randomBytes, randomUUID } from 'node:crypto'
import { SepareError } from '../../lib/errors.ts'
import type { AnalyticsEngine, ContentDay, DayNames, EngineHealth, EngineOptions, HourNames, Known, KnownRequest, RetentionPolicy } from '../engine.ts'
import type { Batch } from '../batch.ts'
import type { Approx } from '../filters.ts'
import { mediaNames } from '../media-store.ts'
import { Outbox, type OutboxLimits } from '../outbox.ts'
import type { AlertEventRow, AlertStateRow, ReadInput, ReadName, ReadOutput } from '../reads.ts'
import { analyticsClosed, type ReadLimits } from '../reading.ts'
import { ReportStore } from '../store.ts'
import { rowsOf } from '../tables.ts'
import { AnalyticsDb, describeFailure, isBadData, isContention, sqlState, type PgTarget, type Tx } from './db.ts'
import { pgQuery, readTiers } from './query.ts'
import { PgReader } from './reader.ts'
import { makePartitions, openSchema } from './schema.ts'
import { Upkeep } from './upkeep.ts'
import { ERASE, dayOfMs, storeParcel } from './writer.ts'

/** The pause before the next look at a database that is away, doubled up to the longest (ms). */
const PROBE_MS = 1000, PROBE_MAX_MS = 30_000
/** How long the last flush may take when the server stops. */
const CLOSE_MS = 5000
const noHour = (): HourNames => ({ origin: new Set(), client: new Set(), tag: new Set(), caller: new Set(), types: new Set() })
const noDay = (): DayNames => ({ files: new Set(), missing: new Set(), origins: new Set(), pairs: new Set() })
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref() })

export class PostgresEngine implements AnalyticsEngine {
  readonly name = 'postgres'
  readonly location: string
  readonly db: AnalyticsDb
  readonly reader: PgReader
  readonly upkeep: Upkeep
  readonly outbox: Outbox
  #o: EngineOptions
  /** This server since its start: the flushes it numbers. */
  #writer = randomUUID()
  #ready: Promise<void> | null = null
  #used = false
  #closed = false
  #away: { since: number; problem: NonNullable<EngineHealth['problem']>; wait: number; timer: NodeJS.Timeout | null } | null = null
  #sending: Promise<void> | null = null
  #retaining: Promise<void> | null = null
  /** Days whose partition is there. */
  #days = new Set<number>()
  #secret: string | null = null
  /** Erases of this server, and the projects other servers erase (as of the last flush). */
  #erases = new Map<string, Promise<boolean>>()
  #marked = new Set<string>()
  #refused = false

  constructor(o: EngineOptions, target: PgTarget, limits: { read?: Partial<ReadLimits>; outbox?: Partial<OutboxLimits> } = {}) {
    this.#o = o
    this.db = new AnalyticsDb(target)
    this.location = this.db.label
    this.outbox = new Outbox(limits.outbox)
    this.reader = new PgReader(this.db, { minuteDays: o.minuteDays, minuteStatsHours: o.minuteStatsHours }, (e) => this.#lost(e), limits.read)
    this.upkeep = new Upkeep(this.db, () => this.#closed || o.paused())
  }

  // ---------------------------------------------------------------------------------------------- the connection
  health(): EngineHealth {
    return { available: !this.#away, since: this.#away?.since ?? null, problem: this.#away?.problem ?? null, waiting: this.outbox.waiting(), lost: { ...this.outbox.lost } }
  }

  /** The schema is there and up to date (once per contact with the database). */
  #open(): Promise<void> {
    this.#used = true
    return (this.#ready ??= (async () => {
      await openSchema(this.db, this.#o.instance())
      await this.upkeep.partitions(Date.now())
      // Erases a restart interrupted go on.
      const { rows } = await this.db.query('SELECT k FROM meta WHERE substr(k, 1, $1) = $2', [ERASE.length, ERASE])
      this.#marked = new Set(rows.map((r) => (r.k as string).slice(ERASE.length)))
      for (const p of this.#marked) void this.#startErase(p)
    })().catch((e) => { this.#ready = null; throw e }))
  }

  /** The database does not answer, or not as it must: from now on the server goes on without it, and looks for it. */
  #lost(e: unknown): Error {
    if (this.#closed) return analyticsClosed()
    this.#ready = null; this.#days.clear()
    const problem = describeFailure(e, this.db.target)
    if (!this.#away) {
      this.#away = { since: Date.now(), problem, wait: PROBE_MS, timer: null }
      console.error(`[separe] The analytics database is not available: ${problem.message}. The content is not affected; recording goes on by itself when the database answers again. ${problem.hint}`)
    } else this.#away.problem = problem
    this.#probeLater()
    return this.#unavailable()
  }
  #unavailable(): SepareError {
    return new SepareError(503, 'analytics_unavailable', 'The analytics database is not available', { headers: { 'Retry-After': '10' }, hint: 'The content is not affected, and requests are still counted. An instance admin sees the reason in Server admin › Database & storage, or with `separe-server analytics status`' })
  }
  #probeLater(): void {
    const away = this.#away
    if (!away || away.timer || this.#closed) return
    away.timer = setTimeout(() => { away.timer = null; void this.probe() }, away.wait)
    away.timer.unref()
    away.wait = Math.min(PROBE_MAX_MS, away.wait * 2)
  }
  /** Look whether the database is back, and store what waited. */
  async probe(): Promise<boolean> {
    try { await this.#open() } catch (e) { this.#lost(e); return false }
    const away = this.#away
    if (away) {
      if (away.timer) clearTimeout(away.timer)
      this.#away = null
      const { requests, logRows } = this.outbox.lost
      console.log(`[separe] The analytics database is back after ${Math.max(1, Math.round((Date.now() - away.since) / 1000))} s; what was counted meanwhile is stored now${requests || logRows ? ` (missing since the start of the server: ${requests} requests in the counts, ${logRows} rows of the request log)` : ''}`)
    }
    await this.#send()
    return !this.#away
  }

  /** Work with the database; when it is away, or the connection fails, 503 analytics_unavailable. */
  async #with<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#closed) throw analyticsClosed()
    if (this.#away) throw this.#unavailable()
    try { await this.#open() } catch (e) { throw this.#lost(e) }
    try { return await fn() } catch (e) {
      if (e instanceof SepareError) throw e
      // A statement can fail alone; one that finds no table means the schema went (the next contact makes it).
      if (sqlState(e) && !/^(08|3F|42P01|53|57P|58)/.test(sqlState(e)!)) throw e
      throw this.#lost(e)
    }
  }

  async exists(): Promise<boolean> { return this.#used || !this.#away }
  active(): boolean { return this.#used }

  // ---------------------------------------------------------------------------------------------- recording
  async known(need: KnownRequest): Promise<Known> {
    const none = { hours: need.hours.map(noHour), days: need.days.map(noDay), secret: this.#secret }
    this.#used = true
    if (!need.hours.length && !need.days.length && (!need.secret || this.#secret)) return none
    // Without the database the names start empty: an hour can get more of them than its cap, once.
    if (this.#away || this.#closed) { this.#probeLater(); return none }
    try {
      return await this.#with(async () => {
        if (need.secret) this.#secret ??= await this.#makeSecret()
        return this.db.tx(async (c) => {
          const store = new ReportStore(pgQuery(c, () => readTiers(c)))
          const hours: HourNames[] = [], days: DayNames[] = []
          for (const x of need.hours) hours.push(await store.cubeValues(x.project, x.hour))
          for (const x of need.days) days.push(await mediaNames(store.q, x.project, x.day))
          return { hours, days, secret: this.#secret }
        }, { mode: 'read' })
      })
    } catch { return none }
  }
  #makeSecret(): Promise<string> {
    return this.db.tx(async (c) => {
      await c.query("INSERT INTO meta (k, v) VALUES ('secret', $1) ON CONFLICT (k) DO NOTHING", [randomBytes(24).toString('base64url')])
      return (await c.query("SELECT v FROM meta WHERE k = 'secret'")).rows[0].v as string
    })
  }

  async write(b: Batch): Promise<void> {
    this.outbox.add(rowsOf(b), b.raw)
    await this.#send()
  }
  /** Store what waits, one parcel after the other. */
  #send(): Promise<void> { return (this.#sending ??= this.#sendAll().finally(() => { this.#sending = null })) }
  async #sendAll(): Promise<void> {
    for (let parcel = this.outbox.next(); parcel; parcel = this.outbox.next()) {
      if (this.#away) return this.#probeLater()
      try {
        await this.#open()
        const days = [...new Set(parcel.raw.map((r) => dayOfMs(r.ts)))]
        for (let tries = 1; ; tries++) {
          try {
            const missing = days.filter((d) => !this.#days.has(d))
            if (missing.length) { await makePartitions(this.db, missing); for (const d of missing) this.#days.add(d) }
            this.#marked = new Set(await this.db.tx((c) => storeParcel(c, this.#writer, parcel!, Date.now()), { mode: 'flush' }))
            break
          } catch (e) {
            // 23514: another server dropped the partition of an old day.
            const again = isContention(e) || (sqlState(e) === '23514' && tries === 1)
            if (!again || tries >= 5) throw e
            this.#days.clear()
            await pause(50 * tries)
          }
        }
        this.outbox.stored()
        this.reader.changed()
      } catch (e) {
        if (isBadData(e)) {
          this.outbox.giveUp()
          if (!this.#refused) { this.#refused = true; console.error(`[separe] Postgres refused a flush of the analytics (further ones are only counted): ${(e as Error).message}`) }
          continue
        }
        this.#lost(e)
        return
      }
    }
  }

  /** The row decides: a second server waits for the first one's transaction, and then finds another state or a row. */
  claimAlert(from: Pick<AlertStateRow, 'state' | 'since'> | null, r: AlertStateRow, e: Omit<AlertEventRow, 'id'> | null): Promise<number | null> {
    const row = [r.project, r.rule, r.state, r.since, r.value, r.checked, r.notified]
    return this.#with(() => this.db.tx(async (c: Tx) => {
      const { rowCount } = from
        ? await c.query('UPDATE alert_state SET state = $3, since = $4, value = $5, checked = $6, notified = $7 WHERE project = $1 AND rule = $2 AND state = $8 AND since = $9', [...row, from.state, from.since])
        : await c.query('INSERT INTO alert_state (project, rule, state, since, value, checked, notified) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (project, rule) DO NOTHING', row)
      if (!rowCount) return null
      if (!e) return 0
      return (await c.query('INSERT INTO alert_events (ts, project, rule, label, metric, kind, value, threshold, "window", notified) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
        [e.ts, e.project, e.rule, e.label, e.metric, e.kind, e.value, e.threshold, e.window, e.notified])).rows[0].id as number
    }).catch((x) => { if (isContention(x)) return null; throw x }))
  }
  keepAlertStates(project: string, keep: string[]): Promise<void> { return this.#with(async () => { await this.db.query('DELETE FROM alert_state WHERE project = $1 AND rule <> ALL($2::text[])', [project, keep]) }) }
  setAlertNotified(id: number, notified: string, was?: string): Promise<boolean> {
    return this.#with(async () => (await this.db.query(`UPDATE alert_events SET notified = $2 WHERE id = $1${was === undefined ? '' : ' AND notified = $3'}`, was === undefined ? [id, notified] : [id, notified, was])).rowCount > 0)
  }
  setContentDay(project: string, day: string, rows: ContentDay[], now: number): Promise<void> {
    return this.#with(async () => {
      await this.db.tx(async (c: Tx) => {
        await c.query('DELETE FROM content_daily WHERE project = $1 AND day = $2', [project, day])
        await c.query('INSERT INTO content_daily (project, day, dataset, documents, assets, asset_bytes, ts) SELECT $1, $2, d, n, a, b, $3 FROM unnest($4::text[], $5::bigint[], $6::bigint[], $7::bigint[]) AS x(d, n, a, b) ON CONFLICT (project, day, dataset) DO UPDATE SET documents = excluded.documents, assets = excluded.assets, asset_bytes = excluded.asset_bytes, ts = excluded.ts',
          [project, day, now, rows.map((r) => r.dataset), rows.map((r) => r.documents), rows.map((r) => r.assets), rows.map((r) => r.assetBytes)])
      })
      this.reader.changed()
    })
  }
  mark(key: string): Promise<string | null> { return this.#with(async () => (await this.db.query('SELECT v FROM meta WHERE k = $1', [key])).rows[0]?.v ?? null) }
  setMark(key: string, value: string): Promise<void> { return this.#with(async () => { await this.db.query('INSERT INTO meta (k, v) VALUES ($1, $2) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [key, value]) }) }

  // ---------------------------------------------------------------------------------------------- reading
  read<K extends ReadName>(name: K, input: ReadInput<K>, approx?: Approx): Promise<ReadOutput<K>> { return this.#with(() => this.reader.read(name, input, approx)) }

  // ---------------------------------------------------------------------------------------------- keeping
  /** An outage in the middle ends the run; the next one goes on. */
  retain(p: RetentionPolicy): Promise<void> {
    if (this.#closed || this.#o.paused()) return this.#retaining ?? Promise.resolve()
    return (this.#retaining ??= this.#with(async () => { await this.upkeep.retain(p); this.reader.changed() })
      .catch((e) => { if (!(e instanceof SepareError)) console.error('[separe] analytics compaction failed:', (e as Error).message) })
      .finally(() => { this.#retaining = null }))
  }

  async erase(project: string): Promise<boolean> {
    const running = this.#erases.get(project)
    if (running) return running
    // Marked in the database first: an erase that was asked for is done, also by the next start or another server.
    this.#marked.add(project)
    try { await this.#with(() => this.upkeep.markErase(project)) } catch (e) { this.#marked.delete(project); throw e }
    return this.#startErase(project)
  }
  erasing(project: string): boolean { return this.#erases.has(project) || this.#marked.has(project) }
  #startErase(project: string): Promise<boolean> {
    const running = this.#erases.get(project)
    if (running) return running
    const run = (async () => {
      for (;;) {
        try {
          if (this.#o.paused() && !this.#closed) { await pause(500); continue }
          const done = await this.upkeep.erase(project)
          if (!done && !this.#closed) continue // maintenance came in between
          return done
        } catch (e) {
          if (this.#closed) return false
          this.#lost(e)
          await pause(5000)
        }
      }
    })().finally(() => { this.#erases.delete(project); this.#marked.delete(project); this.reader.changed() })
    this.#erases.set(project, run)
    return run
  }

  async close(): Promise<void> {
    if (this.#closed) return
    if (this.#away?.timer) clearTimeout(this.#away.timer)
    if (!this.#away && this.#used) await Promise.race([this.#send(), pause(CLOSE_MS)])
    this.#closed = true
    const { requests, logRows } = this.outbox.waiting()
    if (requests || logRows) console.error(`[separe] analytics: ${requests} requests and ${logRows} rows of the request log were not stored: the analytics database was not available when the server stopped`)
    this.reader.close()
    await this.db.close()
  }
}
