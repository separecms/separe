#!/usr/bin/env node
// WS-X: cached-query latency while the server fans out live events and publishes a large release.
//
//   node --disable-warning=ExperimentalWarning bench/live-release.ts --size 10000 [--pg postgres://…] [--listeners 500] [--docs 200]
//
// Phases, each with the same cached delivery read load (post by slug, 16 connections):
//   1. idle            reads only
//   2. live + writes   N SSE listeners on the dataset, one edit+publish every 50 ms
//   3. release         a release with --docs versions is published while the reads run (publish time, read p99/max)
// Ports 4430-4439 (first free); data on a copy of the generated dataset (Postgres: a database from its template).
import { parseArgs } from 'node:util'
import http from 'node:http'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { ensureGenerated } from './generate.ts'
import { runLoad, send } from './lib/load.ts'
import { startServer } from './lib/server.ts'
import { pgTemplate, pgRunDb, dropDb } from './lib/pg.ts'
import { Q } from './scenarios.ts'

const { values } = parseArgs({ options: {
  size: { type: 'string', default: '10000' }, pg: { type: 'string', default: process.env.SEPARE_BENCH_PG || undefined },
  listeners: { type: 'string', default: '500' }, docs: { type: 'string', default: '200' }, duration: { type: 'string', default: '4' },
  'server-root': { type: 'string' }, port: { type: 'string', default: '4430' },
} })
const ROOT = resolve(import.meta.dirname, '..')
const serverRoot = resolve(values['server-root'] ?? ROOT)
const info = await ensureGenerated(Number(values.size), resolve(ROOT, '.bench/data'))
const listeners = Number(values.listeners), nDocs = Number(values.docs), durationMs = Number(values.duration) * 1000
const enc = encodeURIComponent

async function freePort(start: number) {
  for (let p = start; p < start + 200; p++) {
    if (await new Promise<boolean>((done) => { const s = createServer().once('error', () => done(false)).listen(p, '127.0.0.1', () => s.close(() => done(true))) })) return p
  }
  throw new Error('no free port')
}
const port = await freePort(Number(values.port))
const env: Record<string, string> = { SEPARE_LIVE_MAX_PER_CLIENT: '100000', SEPARE_LIVE_MAX_CONNECTIONS: '100000' }
let runDb: string | null = null
if (values.pg) { runDb = `separe_bench_live_${port}`; env.SEPARE_DATABASE_URL = await pgRunDb(values.pg, await pgTemplate(values.pg, info, serverRoot), runDb) }
const srv = await startServer({ root: serverRoot, dataDir: info.dir, port, env, workDir: resolve(ROOT, '.bench/work') })
const base = new URL(srv.url)
const admin = { authorization: `Bearer ${info.tokens.admin}`, 'content-type': 'application/json' }
const dataPath = (kind: string) => `/p/${info.projectId}/v1/data/${kind}/${info.dataset}`
const read = (i: number) => ({ path: `${dataPath('query')}?query=${enc(Q.simple)}&${enc('$slug')}=${enc(JSON.stringify(info.samples.postSlugs[i % info.samples.postSlugs.length]))}` })
const agent = new http.Agent({ keepAlive: true })
const api = async (method: string, path: string, body?: unknown) => {
  const r = await send(agent, base, { method, path, headers: admin, body: body === undefined ? undefined : JSON.stringify(body) })
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${r.body}`)
  return r.body
}
const fmt = (r: { rps: number; p50: number; p99: number; max: number }) => `${Math.round(r.rps)} rps, p50 ${r.p50} ms, p99 ${r.p99} ms, max ${Math.round(r.max)} ms`
const out: string[] = []
try {
  for (let i = 0; i < 200; i++) await send(agent, base, read(i)) // warm the cache for every slug of the rotation
  const idle = await runLoad({ url: srv.url, concurrency: 16, durationMs, warmupMs: 500, next: (i) => read(i) })
  out.push(`| idle | ${fmt(idle)} |`)

  // ---- live listeners + writes
  let events = 0
  const streams: http.ClientRequest[] = []
  await Promise.all(Array.from({ length: listeners }, () => new Promise<void>((done, fail) => {
    const req = http.get({ host: base.hostname, port: base.port, path: `/p/${info.projectId}/v1/data/live/${info.dataset}`, agent: false }, (res) => {
      if (res.statusCode !== 200) { fail(new Error(`live: ${res.statusCode}`)); return }
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { for (const l of chunk.split('\n')) if (l.startsWith('data:')) events++ })
      done()
    })
    req.on('error', () => {})
    streams.push(req)
  })))
  let writing = true, writes = 0
  const writer = (async () => {
    while (writing) {
      const id = info.samples.postIds[writes % info.samples.postIds.length]
      await api('POST', dataPath('actions'), { actions: [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { excerpt: `Live ${writes}` } } }, { actionType: 'sanity.action.document.publish', publishedId: id }] })
      writes++
      await new Promise((r) => setTimeout(r, 50))
    }
  })()
  const live = await runLoad({ url: srv.url, concurrency: 16, durationMs, warmupMs: 500, next: (i) => read(i) })
  writing = false
  await writer
  await new Promise((r) => setTimeout(r, 300))
  out.push(`| ${listeners} SSE listeners, edit+publish every 50 ms (${writes} publishes, ${Math.round(events / listeners)} events per listener) | ${fmt(live)} |`)

  // ---- a release with nDocs versions
  const rel = JSON.parse(await api('POST', `/p/${info.projectId}/v1/releases/${info.dataset}`, { title: 'Bench release' })).id as string
  const t0 = performance.now()
  for (let i = 0; i < nDocs; i++) await api('PUT', `/p/${info.projectId}/v1/releases/${info.dataset}/${rel}/documents/${info.samples.postIds[(i * 13) % info.samples.postIds.length] ?? `post-${i}`}`, { patch: { set: { excerpt: `Release ${i}` } } })
  const setupMs = Math.round(performance.now() - t0)
  const before = events
  let publishMs = 0
  const publisher = (async () => {
    await new Promise((r) => setTimeout(r, 1000))
    const p0 = performance.now()
    await api('POST', `/p/${info.projectId}/v1/releases/${info.dataset}/${rel}/publish`)
    publishMs = Math.round(performance.now() - p0)
  })()
  const during = await runLoad({ url: srv.url, concurrency: 16, durationMs: Math.max(durationMs, 3000), next: (i) => read(i) })
  await publisher
  await new Promise((r) => setTimeout(r, 300))
  out.push(`| release of ${nDocs} documents published during the load (publish ${publishMs} ms; ${Math.round((events - before) / listeners)} events per listener; adding the versions took ${setupMs} ms) | ${fmt(during)} |`)
  for (const s of streams) s.destroy()
} finally {
  await srv.stop()
  if (runDb) await dropDb(values.pg!, runDb)
}
console.log(`Live and releases under load (${values.pg ? 'Postgres' : 'SQLite'}, ${info.size} documents, ${serverRoot === ROOT ? 'this checkout' : serverRoot})`)
console.log('| Phase | Cached reads (16 connections) |\n|---|---|')
for (const l of out) console.log(l)
process.exit(0)
