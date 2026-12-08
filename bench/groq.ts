#!/usr/bin/env node
// WS-X: GROQ evaluation hot paths on a generated dataset, in process and uncached (no HTTP, no query cache), so the
// numbers are the evaluator's own cost. Profile with --cpu-prof.
//
//   cp -c -R .bench/data/sqlite-50000 .bench/work/groq-50000      # a copy: opening the app applies pending migrations
//   node --disable-warning=ExperimentalWarning bench/groq.ts --dir .bench/work/groq-50000 [--runs 7] [--only match]
//   … --root ../other-checkout    the same queries with another checkout's evaluator
//   node --cpu-prof --cpu-prof-dir .bench/prof --disable-warning=ExperimentalWarning bench/groq.ts --dir …
import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { groqQueries } from './lib/queries.ts'

const { values } = parseArgs({ options: { root: { type: 'string' }, dir: { type: 'string' }, runs: { type: 'string', default: '7' }, only: { type: 'string' }, json: { type: 'boolean', default: false } } })
if (!values.dir) { console.error('usage: bench/groq.ts --dir <copy of a bench data dir> [--runs 7] [--only name,…]'); process.exit(2) }
const dir = resolve(values.dir)
const info = JSON.parse(readFileSync(join(dir, 'bench.json'), 'utf8'))
process.env.SEPARE_QUERY_CACHE_MAX_MB = '0' // the query cache off
process.env.SEPARE_LOG_LEVEL ??= 'error'
// --root: evaluate with another checkout's code (before/after comparisons on the same data).
const src = (m: string) => pathToFileURL(join(resolve(values.root ?? join(import.meta.dirname, '..')), 'src', m)).href
const { loadConfig } = await import(src('config.ts'))
const { App } = await import(src('server/context.ts'))
const { resolveAccess } = await import(src('auth/permissions.ts'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
const project = app.project(info.projectId)
const ds = app.dataset(project, info.dataset)
const ctx = { project, ds, access: resolveAccess({ kind: 'anonymous' }, project.id, () => undefined) }

const GROQ = groqQueries(info)

const only = values.only?.split(',')
const runs = Number(values.runs)
const rows: { name: string; ms: number; min: number; rows: number }[] = []
for (const q of GROQ) {
  if (only && !only.some((o) => q.name.includes(o))) continue
  const ms: number[] = []
  let n = 0
  app.content.query(ctx, q.query, q.params ?? {}, 'published') // warm (views, indexes)
  for (let i = 0; i < runs; i++) {
    const r = app.content.query(ctx, q.query, q.params ?? {}, 'published')
    ms.push(r.ms)
    n = Array.isArray(r.result) ? r.result.length : r.result == null ? 0 : 1
  }
  ms.sort((a, b) => a - b)
  rows.push({ name: q.name, ms: ms[Math.floor(ms.length / 2)], min: ms[0], rows: n })
}
// TES-009: the content source map is a second evaluation per request (not cached with the result).
const { sourceMapFor } = await import(src('query/sourcemap.ts'))
const view = app.content.viewFor(ctx, 'published')
for (const name of ['type+field eq', 'order+slice', 'deref 20 posts', 'projection all posts']) {
  const q = GROQ.find((g) => g.name === name)!
  if (only && !only.some((o) => `sourcemap ${name}`.includes(o))) continue
  const ms: number[] = []
  sourceMapFor(q.query, view, q.params ?? {}, { defaultLocale: project.settings.defaultLocale })
  for (let i = 0; i < runs; i++) { const t0 = performance.now(); sourceMapFor(q.query, view, q.params ?? {}, { defaultLocale: project.settings.defaultLocale }); ms.push(Math.round((performance.now() - t0) * 100) / 100) }
  ms.sort((a, b) => a - b)
  rows.push({ name: `sourcemap: ${name}`, ms: ms[Math.floor(ms.length / 2)], min: ms[0], rows: 0 })
}
if (values.json) console.log(JSON.stringify({ size: info.size, rows }, null, 2))
else {
  console.log(`GROQ in process, ${info.size} documents, query cache off, median of ${runs}`)
  console.log('| Query | Rows | Median ms | Min ms |\n|---|---:|---:|---:|')
  for (const r of rows) console.log(`| ${r.name} | ${r.rows} | ${r.ms} | ${r.min} |`)
}
process.exit(0)
