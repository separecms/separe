// TES-995: the reads of ../store.ts on Postgres: their SQL is translated from the SQLite dialect as the content's is, and
// histograms come back as the text ../hist.ts reads.
import { translate } from '../../store/postgres/dialect.ts'
import { BUCKETS, decode } from '../hist.ts'
import type { Query } from '../store.ts'
import type { TierBounds } from '../tiers.ts'
import type { Row, Tx } from './db.ts'

/** A histogram is one number: the count of bucket i in the twelve decimal digits from 10^(12 i) on, so numbers add as histograms do. */
const DIGITS = 12, MOST = 10 ** DIGITS - 1
export function histNumber(text: string): string {
  const h = decode(text)
  let out = ''
  for (let i = BUCKETS; i >= 0; i--) {
    const n = String(Math.min(MOST, h.get(i) ?? 0))
    if (out) out += n.padStart(DIGITS, '0'); else if (n !== '0') out = n
  }
  return out || '0'
}
export function histText(number: string): string {
  let out = ''
  for (let end = number.length, i = 0; end > 0; end -= DIGITS, i++) {
    const n = Number(number.slice(Math.max(0, end - DIGITS), end))
    if (n) out += `${out ? ',' : ''}${i}:${n}`
  }
  return out
}

const texts = new Map<string, string>()
function translated(sql: string): string {
  let t = texts.get(sql)
  if (t === undefined) { if (texts.size >= 1000) texts.clear(); texts.set(sql, (t = translate(sql).sql ?? '')) }
  return t
}

/** The reads over one transaction. */
export function pgQuery(c: Tx, tiers: () => Promise<TierBounds>): Query {
  const all = async (sql: string, args: unknown[]): Promise<Row[]> => {
    const { rows } = await c.query(translated(sql), args)
    for (const r of rows) if (typeof r.hist === 'string') r.hist = histText(r.hist)
    return rows
  }
  return {
    prepare: (sql) => ({ all: (...args) => all(sql, args), get: async (...args) => (await all(sql, args))[0] }),
    histSum: 'sum(hist)::text', list: (column) => `string_agg(DISTINCT ${column}, ',')`, tiers,
  }
}

/** The hours the day and month rows cover, read in the transaction of the caller. */
export async function readTiers(c: Tx): Promise<TierBounds> {
  const meta = new Map((await c.query("SELECT k, v FROM meta WHERE k IN ('tiers_from', 'tiers_until')")).rows.map((r) => [r.k as string, Number(r.v)]))
  return { from: meta.get('tiers_from') ?? 0, until: meta.get('tiers_until') ?? null }
}
