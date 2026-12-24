// `separe-server doctor`, check analytics (TES-995): the database of the analytics, when it is Postgres: whether it answers,
// what is missing since, and what stands in the way. A running server knows it from its own connection.
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { App } from '../server/context.ts'
import type { Config } from '../config.ts'
import { plural } from '../../sdk/cli/layout.ts'
import { analyticsStatus } from '../store/backends.ts'
import { analyticsPlace, INSTANCE_KEY } from '../analytics/target.ts'
import { checkPostgres } from '../analytics/postgres/check.ts'
import { locationOf, withDatabase } from '../analytics/setup.ts'
import type { CheckStatus } from './doctor-checks.ts'

interface Input {
  app?: App
  config: Config
  offline: boolean
  setting: <T>(key: string) => T | undefined
  add: (status: CheckStatus, message: string, extra?: { hint?: string; details?: Record<string, unknown> }) => void
}
const joined = (xs: { message: string; hint: string }[]) => ({ message: xs.map((x) => x.message).join('. '), hint: xs.map((x) => x.hint).join('. ') })

export async function checkAnalytics({ app, config, offline, setting, add }: Input): Promise<void> {
  let place: ReturnType<typeof analyticsPlace>
  try { place = analyticsPlace(config) } catch (e) { return add('fail', (e as Error).message, { hint: (e as { hint?: string }).hint }) }
  const file = join(config.dataDir, 'analytics.db')
  if (place.engine === 'sqlite') return add('ok', `SQLite, ${file}`)
  const details: Record<string, unknown> = { kind: 'postgres', location: locationOf(place, config.dataDir) }
  if (app) {
    const s = analyticsStatus(app)
    Object.assign(details, { available: s.available, since: s.since, waiting: s.waiting, lost: s.lost })
    const missing = s.lost.requests + s.lost.logRows ? `. Missing since the server started: ${plural(s.lost.requests, 'counted request')} and ${plural(s.lost.logRows, 'row')} of the request log` : ''
    if (s.problem) return add('warn', `Stopped answering at ${s.since}: ${s.problem.message}. The content is not affected; ${plural(s.waiting.requests, 'request')} wait in memory${missing}`, { hint: s.problem.hint, details })
    if (missing) return add('warn', `Answers again${missing}`, { hint: 'The database was away longer than the memory for it lasts, or refused the rows (the log of the server says which). Restarting the server clears this message', details })
  }
  if (offline) return add('ok', `Postgres ${details.location}${app ? '' : ' (not tested: offline)'}`, { details })
  try {
    const found = await withDatabase(place, checkPostgres)
    Object.assign(details, { postgres: found.version, freeConnections: found.freeConnections, lastStored: found.lastStored })
    const own = setting<string>(INSTANCE_KEY)
    if (found.schema.owner && own && found.schema.owner !== own) found.problems.push({ message: `The schema ${place.schema} holds the analytics of another Separe instance`, hint: 'Set SEPARE_ANALYTICS_DATABASE_SCHEMA to another name, or take the schema over with `separe-server analytics setup`' })
    const issues = [...found.problems, ...found.warnings]
    if (issues.length) { const x = joined(issues); return add('warn', x.message, { hint: x.hint, details }) }
    const old = existsSync(file) ? Math.round(statSync(file).size / 1048576) : null
    add('ok', `Postgres ${found.version}, ${details.location}${old === null ? '' : `. ${file} (${old} MB) is from before and is not used: delete it when you do not need it`}`, { details: { ...details, ...(old === null ? {} : { oldFile: file }) } })
  } catch (e) { add('warn', (e as Error).message, { hint: (e as { hint?: string }).hint, details }) }
}
