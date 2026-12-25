// TES-994: the contract between Separe and the database that keeps the analytics. The collector (collector.ts) is the only
// caller: everything else in the server asks the collector, so nothing outside src/analytics/ knows where the numbers are.
//
//   AnalyticsEngine   what an engine does: record, answer reads, keep the retention, erase, close
//   Reads             every read with its input and output (./reads.ts)
//   Batch             what one flush writes (./batch.ts)
//
// The methods say what must be true afterwards, never how: "nothing older than this is left", "the log takes at most this
// many bytes". The SQLite engine deletes rows in short steps for it; an engine with partitions drops them.
//
// `Awaitable`: an engine in the same process may answer at once, one behind a connection with a promise. The collector
// takes both. A read is always a promise.
import type { Batch } from './batch.ts'
import type { AlertEventRow, AlertStateRow, AnalyticsRead } from './reads.ts'

export type Awaitable<T> = T | Promise<T>
/** Go on with a value now, or when it is there: a flush of an engine that answers at once stays synchronous. */
export const then = <T, R>(v: Awaitable<T>, go: (v: T) => Awaitable<R>): Awaitable<R> => (v instanceof Promise ? v.then(go) : go(v))

/** The names a project has already in one hour (dimensions) or one day (media). New ones above a cap are counted as "(other)". */
export type HourNames = Record<'origin' | 'client' | 'tag' | 'caller' | 'types', Set<string>>
export interface DayNames { files: Set<string>; missing: Set<string>; origins: Set<string>; pairs: Set<string> }
/** What the first flush of an hour or a day has to know (a restart in the middle of it). Buckets are epoch seconds. */
export interface KnownRequest { hours: { project: string; hour: number }[]; days: { project: string; day: number }[]; secret: boolean }
export interface Known { hours: HourNames[]; days: DayNames[]; /** The key of the address hashes of this server, made once. */ secret: string | null }

/** What is kept. Everything else is gone when `retain` resolves. */
export interface RetentionPolicy {
  now: number
  /** Days the requests of a project are kept. null: the project is deleted, nothing of it is kept in any table. */
  requestDays: (project: string) => number | null
  /** Days the counters per minute are kept; the statistics of routes, queries and dimensions per minute, in hours. */
  minuteDays: number
  minuteStatsHours: number
  /** Days the counters per hour are kept, and everything made of them (days, months, alerts, media traffic, usage). */
  hourDays: number
  /**
   * The request log of all projects together takes at most this many bytes: above it the oldest requests of the largest
   * projects go. `chosen`: an admin set it; a default waits a day on a log that was larger before there was a limit.
   */
  log: { maxBytes: number; chosen: boolean }
}

/**
 * TES-995: does the database answer, and what has the server not stored? One in the same process always answers; one
 * behind a connection can be away for a while: recording goes on in memory meanwhile, up to a limit (./outbox.ts).
 */
export interface EngineHealth {
  available: boolean
  /** Since when it does not answer (ms), and why, without credentials. */
  since: number | null
  problem: { code: string; message: string; hint: string } | null
  /** Waits in memory: counted requests, and rows of the request log. */
  waiting: { requests: number; logRows: number }
  /** Given up since the server started, because the memory for it was full or the database refused it. */
  lost: { requests: number; logRows: number }
}
export const HEALTHY: EngineHealth = { available: true, since: null, problem: null, waiting: { requests: 0, logRows: 0 }, lost: { requests: 0, logRows: 0 } }

export interface AnalyticsEngine {
  /** `sqlite`: a file of this server (analytics.db). `postgres`: a schema of a Postgres database. */
  readonly name: 'sqlite' | 'postgres'
  /** Where the numbers are, for an admin: a file or an address without its password. */
  readonly location: string
  health(): EngineHealth

  // ---------------------------------------------------------------------------------------------- recording
  /** Is anything stored? Answers without creating a database. */
  exists(): Awaitable<boolean>
  /** Has this process used the database? The periodic work leaves a server that never recorded alone. */
  active(): boolean
  known(need: KnownRequest): Awaitable<Known>
  /**
   * Store one flush, all or nothing, or keep it until the database answers again. Sets `id` on the rows of the request
   * log that are stored (the live stream sends them).
   */
  write(b: Batch): Awaitable<void>
  /**
   * TES-996: store the state of a rule, if it is still the one the caller read (`from`; null: the rule had none), and with
   * it the event of the change: both, or nothing. Of several servers that evaluate a rule at once, one gets the id of the
   * event (0: a state without an event), the others null.
   */
  claimAlert(from: Pick<AlertStateRow, 'state' | 'since'> | null, to: AlertStateRow, event: Omit<AlertEventRow, 'id'> | null): Awaitable<number | null>
  /** Forget the state of the rules of a project that are not in `keep`. */
  keepAlertStates(project: string, keep: string[]): Awaitable<void>
  /** Note what became of an event's notification. With `was`, only while that is still what is stored: false otherwise. */
  setAlertNotified(id: number, notified: string, was?: string): Awaitable<boolean>
  /** The content of a project on a day (YYYY-MM-DD), for the usage by month. */
  setContentDay(project: string, day: string, rows: ContentDay[], now: number): Awaitable<void>
  /** A note the server keeps next to the numbers (the demo marks the projects it generated a history for). */
  mark(key: string): Awaitable<string | null>
  setMark(key: string, value: string): Awaitable<void>

  // ---------------------------------------------------------------------------------------------- reading
  read: AnalyticsRead

  // ---------------------------------------------------------------------------------------------- keeping
  /**
   * Bring the data to the policy, and prepare what long reports read (day and month sums). The server goes on answering
   * meanwhile. A call while one runs gets the same run. Resolves when it is done, or the engine closed (the next run goes on).
   */
  retain(p: RetentionPolicy): Promise<void>
  /**
   * Remove everything of a project. True when nothing is left; false when the engine closed first: the next start goes on
   * with it by itself. While `erasing`, the caller records nothing of the project.
   */
  erase(project: string): Promise<boolean>
  erasing(project: string): boolean
  close(): Awaitable<void>
}

export interface ContentDay { dataset: string; documents: number; assets: number; assetBytes: number }
/** What the collector gives an engine. */
export interface EngineOptions {
  dataDir: string
  minuteDays: number; minuteStatsHours: number
  /** Heavy maintenance holds the database: `retain` stops and an erase waits. */
  paused: () => boolean
  /** The id of this instance: a database that several servers can reach holds the analytics of one (made with the first use). */
  instance: () => string
}
