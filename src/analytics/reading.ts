// The rules of answering reports that hold for every database behind the analytics: how long one may take and wait, when
// two are the same question, and the errors. Who runs them: ./sqlite/reader.ts (a worker thread), ./postgres/reader.ts.
import { SepareError } from '../lib/errors.ts'

export interface ReadLimits {
  /** How long one read may run, and how long one may wait for its turn (ms). */
  runMs: number; waitMs: number
  /** Reads in line, without the running ones. */
  queue: number
}
export const READ_LIMITS: ReadLimits = { runMs: 30_000, waitMs: 30_000, queue: 50 }

/** Times of the same second are the same question: the range of "last 24 hours" ends now. */
export const readKey = (name: string, input: unknown): string => `${name} ${JSON.stringify(input, (_k, v) => (typeof v === 'number' && v > 1e11 ? Math.floor(v / 1000) : v))}`

const busy = (message: string) => new SepareError(503, 'analytics_busy', message, { headers: { 'Retry-After': '5' }, hint: 'Reports are answered one after the other. Try again in a few seconds, or ask for a shorter range' })
export const tooMany = (line: number) => busy(`Too many analytics reports are waiting (${line})`)
export const waitedTooLong = () => busy('The analytics report waited too long for its turn')
export const readTimeout = (runMs: number) => new SepareError(504, 'analytics_timeout', `The analytics report took longer than ${Math.round(runMs / 1000)} seconds`, { hint: 'Ask for a shorter range (range=24h) or fewer filters. A search of the request log reads every request of the range' })
export const readFailed = (hint: string) => new SepareError(503, 'analytics_read_failed', 'The analytics report could not be finished', { headers: { 'Retry-After': '1' }, hint })
export const analyticsClosed = () => new SepareError(503, 'analytics_unavailable', 'Analytics is closed', { hint: 'The server is shutting down' })
