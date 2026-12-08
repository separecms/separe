// WS-N: latency histograms with log-spaced buckets (≈12% wide), mergeable across rollup rows. Bucket i holds values up
// to BASE·GROWTH^i ms: 0.05 ms … ≈ 60 s, plus one overflow bucket. Stored as "i:count,i:count" (sparse).
const BASE = 0.05
const GROWTH = 1.25
export const BUCKETS = 64
const LOG = Math.log(GROWTH)

export type Hist = Map<number, number>

export function bucketOf(ms: number): number {
  if (!(ms > BASE)) return 0
  return Math.min(BUCKETS, Math.ceil(Math.log(ms / BASE) / LOG))
}
/** Upper edge of bucket i in ms (the overflow bucket reports its lower edge). */
const upperEdge = (i: number) => BASE * GROWTH ** Math.min(i, BUCKETS - 1)

export function add(h: Hist, ms: number, n = 1) { const b = bucketOf(ms); h.set(b, (h.get(b) ?? 0) + n) }
export function merge(into: Hist, from: Hist) { for (const [b, n] of from) into.set(b, (into.get(b) ?? 0) + n) }

export function encode(h: Hist): string {
  let s = ''
  for (const [b, n] of [...h].sort((x, y) => x[0] - y[0])) if (n) s += (s ? ',' : '') + b + ':' + n
  return s
}
export function decode(s: string | null | undefined, into: Hist = new Map()): Hist {
  if (!s) return into
  for (const part of s.split(',')) {
    const i = part.indexOf(':')
    const b = Number(part.slice(0, i)), n = Number(part.slice(i + 1))
    if (Number.isFinite(b) && Number.isFinite(n)) into.set(b, (into.get(b) ?? 0) + n)
  }
  return into
}

/**
 * TES-508: the accumulator of the SQL aggregate hist_sum and of hist_merge. Encoded histograms are added into a dense
 * array (index = bucket) by reading the characters, without a split, a Number() and a Map per row: summing hourly rows
 * was most of the time of a long report. A string that is not in the canonical "i:count,i:count" form switches the
 * accumulator to a Map and decode(), so the result is always encode() of what decode() would have summed.
 */
export interface HistAcc { dense: number[]; map: Hist | null }
export const histAcc = (): HistAcc => ({ dense: [], map: null })
const pairs: number[] = []
export function accAdd(acc: HistAcc, s: unknown): HistAcc {
  if (typeof s !== 'string' || !s) return acc
  if (!acc.map) {
    pairs.length = 0
    let v = 0, digits = 0, count = false, ok = true
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i)
      if (c >= 48 && c <= 57) { v = v * 10 + c - 48; digits++ }
      else if (c === 58 && !count && digits && v <= BUCKETS) { pairs.push(v); v = 0; digits = 0; count = true }
      else if (c === 44 && count && digits) { pairs.push(v); v = 0; digits = 0; count = false }
      else { ok = false; break }
    }
    if (ok && count && digits) {
      pairs.push(v)
      const d = acc.dense
      for (let i = 0; i < pairs.length; i += 2) d[pairs[i]] = (d[pairs[i]] ?? 0) + pairs[i + 1]
      return acc
    }
    acc.map = new Map()
    acc.dense.forEach((n, b) => { if (n !== undefined) acc.map!.set(b, n) })
  }
  decode(s, acc.map)
  return acc
}
export function accEncode(acc: HistAcc): string {
  if (acc.map) return encode(acc.map)
  let s = ''
  const d = acc.dense
  for (let b = 0; b < d.length; b++) if (d[b]) s += (s ? ',' : '') + b + ':' + d[b]
  return s
}

/**
 * Quantiles (0–1) from a histogram, in ms rounded to 0.01; null when empty. Values interpolate inside the bucket, so
 * they can pass the slowest request measured: `max` (the rows' ms_max) caps them (a p99 is never above the max).
 */
export function quantiles(h: Hist, qs: number[], max?: number | null): (number | null)[] {
  let total = 0
  for (const n of h.values()) total += n
  if (!total) return qs.map(() => null)
  const sorted = [...h].sort((a, b) => a[0] - b[0])
  const cap = (v: number) => (typeof max === 'number' && Number.isFinite(max) && max >= 0 ? Math.min(v, max) : v)
  return qs.map((q) => {
    const rank = q * total
    let seen = 0
    for (const [b, n] of sorted) {
      if (seen + n >= rank) {
        const hi = upperEdge(b), lo = b === 0 ? 0 : upperEdge(b - 1)
        const v = lo + (hi - lo) * Math.min(1, Math.max(0, (rank - seen) / n))
        return Math.round(cap(v) * 100) / 100
      }
      seen += n
    }
    return Math.round(cap(upperEdge(sorted[sorted.length - 1][0])) * 100) / 100
  })
}
