#!/usr/bin/env node
// TES-735: what a write costs the reads that follow it, in process (no HTTP), on a copy of a dataset made by
// bench/generate.ts. Anonymous published reads (a website), the three queries of the `mixed.90r10w` scenario.
//
//   node --disable-warning=ExperimentalWarning bench/write-views.ts --data .bench/data/sqlite-50000 [--seconds 8] [--trials 30] [--modes none,rate,ratio] [--json]
//   … --root ../other-checkout      # the server code of another checkout (before / after on the same data)
//   … --reads indexes               # TES-757: the reads that use the carried indexes instead (see READS below)
//   … --reads seo                   # TES-757: the SEO plugin's keyphrase list (loads the built-in plugins)
//
// What it measures:
//   first read   for each query: its time as the first read after a publish (the dataset's views and their indexes
//                are new), as the second read (a lookup builds its value index on its second use in a view) and on
//                warm views (the fourth read); all uncached (app.content.query: no result cache), other parameters each time.
//                `rebuilt` (TES-757): the first two reads on views built from scratch, what they cost after a write the
//                views cannot follow (an import, a restore, a write by another process) or before they followed writes
//   write        one edit + publish of a post (actions, as the HTTP route runs them)
//   mixed        reads per second through the query result cache (as the query route), with no writes, with a
//                publish 5 times a second, and with a publish after every 9 reads (the HTTP scenario's mix)
// The event loop yields between operations, as it does between requests.
import { parseArgs } from 'node:util'
import { constants, cpSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { Q } from './scenarios.ts'

const { values } = parseArgs({ options: {
  data: { type: 'string' }, root: { type: 'string', default: resolve(import.meta.dirname, '..') },
  seconds: { type: 'string', default: '8' }, modes: { type: 'string', default: 'none,rate,ratio' }, trials: { type: 'string', default: '30' }, json: { type: 'boolean' },
  reads: { type: 'string', default: 'delivery' },
} })
if (!values.data) throw new Error('--data <dir made by bench/generate.ts>')
const src = resolve(values.data)
const info = JSON.parse(readFileSync(join(src, 'bench.json'), 'utf8'))
// Next to the data (one volume), cloned where the file system can (APFS, btrfs), else copied.
const work = mkdtempSync(join(dirname(src), '.write-views-'))
cpSync(src, work, { recursive: true, mode: constants.COPYFILE_FICLONE })
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 7).toString('base64')
const root = resolve(values.root!)
const { loadConfig } = await import(join(root, 'src/config.ts'))
const { App } = await import(join(root, 'src/server/context.ts'))
const { resolveAccess } = await import(join(root, 'src/auth/permissions.ts'))
const { runActions } = await import(join(root, 'src/releases/actions.ts'))

const app = new App(loadConfig({ dataDir: work, publicUrl: 'http://127.0.0.1' }))
const project = () => app.project(info.projectId)
const ds = app.dataset(project(), info.dataset)
const owner = app.admin.userByEmail(info.user.email)
const anon = () => ({ project: project(), ds, access: resolveAccess({ kind: 'anonymous' }, info.projectId, () => undefined) })
const admin = () => ({ project: project(), ds, access: resolveAccess({ kind: 'user', user: owner }, info.projectId, () => 'owner') })
const tick = () => new Promise((r) => setImmediate(r))
const at = <T>(xs: T[], i: number) => xs[i % xs.length]

// The read sets (--reads): `delivery`, the three queries of the HTTP scenario; `indexes` (TES-757), one read per index a
// write carries over: the reverse-reference index (posts of a category), the word index (a word in the titles), a
// sorted index (a page of the Studio's list, every post by _updatedAt) and a value index (a post by slug); `seo`, the
// SEO plugin's keyphrase list (its uniqueness check) after a fifth of the posts got a focus keyphrase.
interface Read { name: string; q: string; params: (i: number) => Record<string, unknown>; run?: (i: number) => unknown }
const READS: Record<string, Read[]> = {
  delivery: [
    { name: 'post by slug', q: Q.simple, params: (i) => ({ slug: at(info.samples.postSlugs, i * 7) }) },
    { name: 'latest 20, derefs', q: Q.deref, params: () => ({}) },
    { name: 'page by slug', q: Q.page, params: (i) => ({ slug: at(info.samples.pageSlugs, i * 3) }) },
  ],
  indexes: [
    { name: 'references', q: '*[_type == "post" && references($id)][0...10]{_id, title}', params: (i) => ({ id: `category-${(i * 7) % (info.counts.category ?? 20)}` }) },
    { name: 'word in titles', q: '*[_type == "post" && title.en match $w][0...10]{_id, title}', params: (i) => ({ w: at(info.samples.words, i * 5) }) },
    { name: 'studio list page', q: Q.studioPage, params: (i) => ({ from: (i % 3) * 50, to: (i % 3) * 50 + 50 }) },
    { name: 'post by slug', q: Q.simple, params: (i) => ({ slug: at(info.samples.postSlugs, i * 7) }) },
  ],
  seo: [],
}
const reads = READS[values.reads!]
if (!reads) throw new Error(`--reads ${Object.keys(READS).join(' | ')}`)
if (values.reads === 'seo') {
  // The keyphrases as the plugin reads them for each analysis (drafts, as the editor sees them).
  await app.plugins.loadFromEnv()
  const { keyphrases } = await import(join(root, 'plugins/seo/server/data.js'))
  const lp = app.plugins.plugins.get('seo')
  const posts = Array.from({ length: Math.floor(info.counts.post / 5) }, (_, i) => `post-${i * 5}`)
  const patches = posts.map((id, i) => ({ patch: { id, set: { seo: { focusKeyphrase: `${at(info.samples.words, i)} ${at(info.samples.words, i * 3 + 1)} ${i}` } } } }))
  for (let i = 0; i < patches.length; i += 1000) app.content.mutate(admin() as never, patches.slice(i, i + 1000), { strict: false })
  reads.push({ name: 'seo keyphrases', q: '', params: () => ({}), run: () => keyphrases(app.plugins.context(lp, project(), ds, admin().access), 'seo') })
}
let writes = 0
const publish = () => {
  const id = at(info.samples.postIds, writes * 13)
  const n = writes++
  runActions(app, admin() as never, [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: `Write views ${n}` } } }, { actionType: 'sanity.action.document.publish', publishedId: id }])
}
const ms = (f: () => void) => { const t = performance.now(); f(); return performance.now() - t }
const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0 }
const p95 = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] : 0 }
const r2 = (x: number) => Math.round(x * 100) / 100

// Load the mirror and warm everything once.
const tLoad = ms(() => app.store.load(ds))
for (let i = 0; i < 20; i++) { for (const r of reads) r.run ? r.run(i) : app.content.queryCached(anon() as never, r.q, r.params(i), 'published'); await tick() }
publish(); await tick()

// ---- (a) first read after a write vs the same read on warm views (uncached: app.content.query)
const trials = Number(values.trials)
const first: Record<string, number[]> = {}, second: Record<string, number[]> = {}, again: Record<string, number[]> = {}, rebuilt: Record<string, number[]> = {}, writeMs: number[] = []
for (let t = 0; t < trials; t++) {
  const r = reads[t % reads.length]
  writeMs.push(ms(publish))
  await tick()
  first[r.name] ??= []; second[r.name] ??= []; again[r.name] ??= []; rebuilt[r.name] ??= []
  const run = (k: number) => ms(() => (r.run ? r.run(t + k) : app.content.query(anon() as never, r.q, r.params(t + k), 'published')))
  // The second read of a lookup builds the view's value index (on its second use); the fourth reads warm.
  first[r.name].push(run(0))
  second[r.name].push(run(1))
  run(2)
  again[r.name].push(run(3))
  if (app.content.withFreshViews) rebuilt[r.name].push(ms(() => app.content.withFreshViews(ds, () => { run(4); run(5) })))
  await tick()
}

// ---- (b) mixed load through the result cache
async function mixed(kind: 'none' | 'rate' | 'ratio', seconds: number) {
  const end = performance.now() + seconds * 1000
  const t0 = performance.now()
  let n = 0, w = 0, readMs = 0, wMs = 0, nextWrite = t0 + 200
  const lat: number[] = []
  while (performance.now() < end) {
    const now = performance.now()
    if ((kind === 'rate' && now >= nextWrite) || (kind === 'ratio' && n > 0 && n % 9 === 0 && w < n / 9)) {
      wMs += ms(publish); w++; nextWrite += 200
    } else {
      const r = reads[n % reads.length]
      const d = ms(() => (r.run ? r.run(n) : app.content.queryCached(anon() as never, r.q, r.params(n), 'published')))
      readMs += d; lat.push(d); n++
    }
    await tick()
  }
  const secs = (performance.now() - t0) / 1000
  return { kind, reads: n, writes: w, readsPerSec: Math.round(n / secs), readMsTotal: Math.round(readMs), writeMsTotal: Math.round(wMs), readP50: r2(med(lat)), readP95: r2(p95(lat)), seconds: r2(secs) }
}
const seconds = Number(values.seconds)
const load = []
for (const k of values.modes!.split(',') as ('none' | 'rate' | 'ratio')[]) { load.push(await mixed(k, seconds)); await tick() }

// What each write costs the reads after it: read time beyond what as many reads cost without writes.
const quiet = load.find((m) => !m.writes)
const base = quiet ? quiet.readMsTotal / Math.max(1, quiet.reads) : 0
for (const m of load as Record<string, number>[]) if (m.writes) m.readMsPerWrite = r2((m.readMsTotal - base * m.reads) / m.writes)
const out = {
  root, size: info.size, docs: app.store.load(ds).size, loadMs: Math.round(tLoad),
  write: { p50: r2(med(writeMs)), p95: r2(p95(writeMs)) },
  firstRead: Object.fromEntries(reads.filter((r) => first[r.name]).map((r) => [r.name, { afterWrite: r2(med(first[r.name])), second: r2(med(second[r.name])), warm: r2(med(again[r.name])), afterWriteP95: r2(p95(first[r.name])), rebuiltTwo: r2(med(rebuilt[r.name])) }])),
  mixed: load,
}
if (values.json) console.log(JSON.stringify(out))
else {
  console.log(`${out.size} (${out.docs} documents), ${root}`)
  console.log(`write (edit + publish): p50 ${out.write.p50} ms, p95 ${out.write.p95} ms`)
  for (const [k, v] of Object.entries(out.firstRead)) console.log(`${k.padEnd(20)} first read after a write ${v.afterWrite} ms (p95 ${v.afterWriteP95}), second ${v.second} ms, warm ${v.warm} ms; first two on views built again ${v.rebuiltTwo} ms`)
  for (const m of load) console.log(`mixed ${m.kind.padEnd(5)} ${m.readsPerSec} reads/s (${m.reads} reads, ${m.writes} writes; read time ${m.readMsTotal} ms, write time ${m.writeMsTotal} ms; read p50 ${m.readP50} ms, p95 ${m.readP95} ms)${'readMsPerWrite' in m ? `; reads pay ${(m as Record<string, number>).readMsPerWrite} ms per write` : ''}`)
}
void app.plugins.dispose?.()
rmSync(work, { recursive: true, force: true })
process.exit(0)
