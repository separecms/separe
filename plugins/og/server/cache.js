// The disk cache of rendered cards: one file per card version (`<hash>.jpg`) in ctx.cacheDir. The hash covers the
// template, the theme and the card's data, so a file never goes stale: a change makes a new hash. A card is only ever
// served to a caller who computed the same hash from content they may read. Capped per project, oldest first.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const MAX_FILES = 2000
const KEEP = 1500
const inflight = new Map()

const file = (dir, key, ext) => join(dir, `${key}.${ext}`)

export function readCached(dir, key, ext) {
  const f = file(dir, key, ext)
  try { return existsSync(f) ? readFileSync(f) : null } catch { return null }
}

export function writeCached(dir, key, ext, bytes) {
  mkdirSync(dir, { recursive: true })
  const f = file(dir, key, ext)
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, bytes)
  renameSync(tmp, f)
  prune(dir)
}

/**
 * Read the card, or render it once (concurrent requests for the same card share one render). A render that says it is
 * `incomplete` (an image could not be read) is returned but not written: the next request after the caller's hold
 * draws it again.
 */
export async function cached(dir, key, ext, render) {
  const hit = readCached(dir, key, ext)
  if (hit) return { bytes: hit, cached: true, incomplete: false }
  const id = `${dir}\u0000${key}.${ext}`
  if (!inflight.has(id)) {
    inflight.set(id, (async () => {
      try {
        const { bytes, incomplete = false } = await render()
        if (!incomplete) writeCached(dir, key, ext, bytes)
        return { bytes, incomplete }
      } finally { inflight.delete(id) }
    })())
  }
  const { bytes, incomplete } = await inflight.get(id)
  return { bytes, cached: false, incomplete }
}

/** Files in the cache: `{ count, bytes }`. */
export function stats(dir) {
  let count = 0
  let bytes = 0
  try { for (const n of readdirSync(dir)) if (/\.(jpg|png)$/.test(n)) { count++; bytes += statSync(join(dir, n)).size } } catch { /* empty */ }
  return { count, bytes }
}

/** Delete cards: every file, or those whose name (the hash) is in `keys`. Returns how many went. */
export function clear(dir, keys) {
  let n = 0
  try {
    for (const name of readdirSync(dir)) {
      if (!/\.(jpg|png|tmp)$/.test(name)) continue
      if (keys && !keys.has(name.replace(/\..*$/, ''))) continue
      rmSync(join(dir, name), { force: true }); n++
    }
  } catch { /* nothing cached */ }
  return n
}

function prune(dir) {
  let names
  try { names = readdirSync(dir).filter((n) => /\.(jpg|png)$/.test(n)) } catch { return }
  if (names.length <= MAX_FILES) return
  const rows = names.map((n) => { try { return { n, t: statSync(join(dir, n)).mtimeMs } } catch { return { n, t: 0 } } }).sort((a, b) => a.t - b.t)
  for (const r of rows.slice(0, rows.length - KEEP)) rmSync(join(dir, r.n), { force: true })
}
