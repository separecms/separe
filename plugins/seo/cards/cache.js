// The disk cache of rendered cards: one file per card version (`<hash>.jpg`) in ctx.cacheDir. The hash covers the
// template, the theme and the card's data, so a file never goes stale: a change makes a new hash. A card is only ever
// served to a caller who computed the same hash from content they may read. A project has a limit in files, the server
// one in bytes; the cards nobody asked for the longest go first.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { opendir, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const CACHE_LIMITS = { projectFiles: 5000, serverBytes: 2 * 1024 ** 3 }
/** What a clean-up leaves, so that it does not run again for every new card. */
const KEEP = 0.9
const DAY = 24 * 60 * 60 * 1000
const CARD = /\.(jpg|png)$/
const inflight = new Map()

const file = (dir, key, ext) => join(dir, `${key}.${ext}`)

// ------------------------------------------------------------------ what is on the disk, in memory

/**
 * The files under one root (`<data dir>/cache/plugins/seo`, a folder per project): read once in the background after the
 * first card, then kept up to date by this module. `used` is when it was last served; on the
 * disk that is the file's time stamp, renewed at most once a day.
 */
const INDEXES = new Map()
function indexOf(dir) {
  const root = dirname(dir)
  let index = INDEXES.get(root)
  if (!index) {
    index = { root, dirs: new Map(), bytes: 0, ready: false, work: null }
    INDEXES.set(root, index)
    index.work = scan(index)
  }
  return index
}
const filesOf = (index, dir) => { if (!index.dirs.has(dir)) index.dirs.set(dir, new Map()); return index.dirs.get(dir) }
function note(index, dir, name, size, used) {
  const files = filesOf(index, dir)
  index.bytes += size - (files.get(name)?.size ?? 0)
  files.set(name, { size, used })
}
function forget(index, dir, name) {
  const known = index.dirs.get(dir)?.get(name)
  if (known) { index.bytes -= known.size; index.dirs.get(dir).delete(name) }
}

async function scan(index) {
  const list = async (path) => { try { return await opendir(path) } catch { return [] } }
  for await (const project of await list(index.root)) {
    if (!project.isDirectory()) continue
    const dir = join(index.root, project.name)
    for await (const entry of await list(dir)) {
      if (filesOf(index, dir).has(entry.name)) continue // written since
      try {
        const s = await stat(join(dir, entry.name))
        if (CARD.test(entry.name)) { if (!filesOf(index, dir).has(entry.name)) note(index, dir, entry.name, s.size, s.mtimeMs) }
        else if (entry.name.endsWith('.tmp') && Date.now() - s.mtimeMs > DAY) await unlink(join(dir, entry.name)) // a write that never ended
      } catch { /* gone meanwhile */ }
    }
  }
  index.ready = true
  await tidy(index)
}

/** Deletes what is over the limits, the least recently used first. */
async function tidy(index) {
  const oldest = (rows) => rows.sort((a, b) => a[2].used - b[2].used)
  const rowsOf = (dir) => [...index.dirs.get(dir)].map(([name, f]) => [dir, name, f])
  const out = []
  const take = (rows, enough) => { for (const r of oldest(rows)) { if (enough()) break; forget(index, r[0], r[1]); out.push(join(r[0], r[1])) } }
  for (const [dir, files] of index.dirs) if (files.size > CACHE_LIMITS.projectFiles) take(rowsOf(dir), () => files.size <= CACHE_LIMITS.projectFiles * KEEP)
  if (index.bytes > CACHE_LIMITS.serverBytes) take([...index.dirs.keys()].flatMap(rowsOf), () => index.bytes <= CACHE_LIMITS.serverBytes * KEEP)
  for (const path of out) await unlink(path).catch(() => {})
}
const over = (index, dir) => index.bytes > CACHE_LIMITS.serverBytes || filesOf(index, dir).size > CACHE_LIMITS.projectFiles

/** Waits until the cache knows its files and is inside its limits (tests). */
export async function cacheSettled(dir) {
  const index = indexOf(dir)
  for (let work; work !== index.work;) { work = index.work; await work }
}
/** Forgets what is known about the disk, as a restart does (tests). */
export const forgetIndex = () => INDEXES.clear()

// ------------------------------------------------------------------ read and write

export function readCached(dir, key, ext) {
  const f = file(dir, key, ext)
  let bytes
  try { bytes = readFileSync(f) } catch { return null }
  const now = Date.now()
  const known = INDEXES.get(dirname(dir))?.dirs.get(dir)?.get(`${key}.${ext}`)
  if (known) known.used = now
  try {
    if (now - statSync(f).mtimeMs > DAY) utimesSync(f, new Date(now), new Date(now))
  } catch { /* deleted meanwhile, or a read-only disk: it is served all the same */ }
  return bytes
}

export function writeCached(dir, key, ext, bytes) {
  mkdirSync(dir, { recursive: true })
  const f = file(dir, key, ext)
  const tmp = `${f}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, bytes)
  renameSync(tmp, f)
  const index = indexOf(dir)
  note(index, dir, `${key}.${ext}`, bytes.length, Date.now())
  if (index.ready && over(index, dir)) index.work = index.work.then(() => tidy(index))
}

/**
 * Read the card, or render it once (concurrent requests for the same card share one render; `joined(id)` hears of a
 * request that waits for another's). A render that says it is `incomplete` (an image could not be read) is returned
 * but not written: the next request after the caller's hold draws it again.
 */
export async function cached(dir, key, ext, render, joined = () => {}) {
  const hit = readCached(dir, key, ext)
  if (hit) return { bytes: hit, cached: true, incomplete: false }
  const id = file(dir, key, ext)
  if (inflight.has(id)) joined(id)
  else {
    inflight.set(id, (async () => {
      try {
        const { bytes, incomplete = false } = await render(id)
        if (!incomplete) writeCached(dir, key, ext, bytes)
        return { bytes, incomplete }
      } finally { inflight.delete(id) }
    })())
  }
  const { bytes, incomplete } = await inflight.get(id)
  return { bytes, cached: false, incomplete }
}

/** Files in the cache of a project: `{ count, bytes }`. */
export function stats(dir) {
  const index = INDEXES.get(dirname(dir))
  if (index?.ready) { const files = [...(index.dirs.get(dir)?.values() ?? [])]; return { count: files.length, bytes: files.reduce((n, f) => n + f.size, 0) } }
  let count = 0
  let bytes = 0
  try { for (const n of readdirSync(dir)) if (CARD.test(n)) { count++; bytes += statSync(join(dir, n)).size } } catch { /* empty */ }
  return { count, bytes }
}

/** Delete cards: every file, or those whose name (the hash) is in `keys`. Returns how many went. */
export function clear(dir, keys) {
  let n = 0
  const index = INDEXES.get(dirname(dir))
  try {
    for (const name of readdirSync(dir)) {
      if (!/\.(jpg|png|tmp)$/.test(name)) continue
      if (keys && !keys.has(name.replace(/\..*$/, ''))) continue
      rmSync(join(dir, name), { force: true }); n++
      if (index) forget(index, dir, name)
    }
  } catch { /* nothing cached */ }
  return n
}
