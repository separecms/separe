#!/usr/bin/env node
// TES-541: the validation pass after a large import, in process (no HTTP). On SQLite in a temp data directory, or on
// Postgres with SEPARE_DATABASE_URL (a scratch database: it creates a schema of its own and drops it afterwards).
//
//   node --disable-warning=ExperimentalWarning bench/validation.ts [--docs 50000] [--json]
//   SEPARE_DATABASE_URL=postgres://… node --disable-warning=ExperimentalWarning bench/validation.ts --docs 50000
//
// What it measures:
//   import       one quiet dataset import of `docs` posts (every tenth has no title, so it is invalid), as the import
//                routes run it: replaceDataset, then revalidate()
//   validation   the validation pass that follows: its time until the issues report is complete, and the longest the
//                event loop waited meanwhile (a server answers no request during a stall)
// The search index is switched off, so its own catch-up does not count.
import { parseArgs } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

const { values } = parseArgs({ options: { docs: { type: 'string', default: '50000' }, json: { type: 'boolean' } } })
const DOCS = Number(values.docs)
const dir = mkdtempSync(join(tmpdir(), 'separe-bench-validation-'))
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 7).toString('base64')
const pgUrl = /^postgres/.test(process.env.SEPARE_DATABASE_URL ?? '') ? process.env.SEPARE_DATABASE_URL : undefined
const schemaName = pgUrl ? `bench_validation_${randomBytes(4).toString('hex')}` : undefined
if (schemaName) process.env.SEPARE_DATABASE_SCHEMA = schemaName

const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { replaceDataset, revalidate } = await import('../src/dataops/core.ts')
const { expand, UNRESTRICTED } = await import('../src/auth/permissions.ts')

const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
app.content.listeners.splice(0, app.content.listeners.length, ...app.content.listeners.filter((l) => l.name !== 'search'))
const owner = app.localOwner()
const project = app.admin.createProject({ name: 'Validation bench', ownerId: owner.id, datasets: [{ name: 'production', visibility: 'public' }] })
app.schemas.save(project.id, { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true } }] },
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug' },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] },
    { name: 'category', type: 'string', options: { list: ['a', 'b', 'c'] } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
  ] },
] } as never, { via: 'code', author: owner.id, force: true })
const ds = app.dataset(app.project(project.id), 'production')
const ctx = () => ({ project: app.project(project.id), ds, access: { principal: { kind: 'user', user: owner }, projectId: project.id, perms: expand(['admin']), datasets: null, types: UNRESTRICTED, author: 'bench' } as never })
// The schema save schedules a pass of its own (an empty dataset): let it finish.
await new Promise((r) => setTimeout(r, 50))
await (app.content as unknown as { validationIdle?: () => Promise<void> }).validationIdle?.()

const block = (key: string, text: string) => ({ _type: 'block', _key: key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
const authors = Array.from({ length: 50 }, (_, i) => ({ _id: `author-${i}`, _type: 'author', name: `Author ${i}` }))
const docs = [...authors, ...Array.from({ length: DOCS }, (_, i) => ({
  _id: `post-${i}`, _type: 'post', ...(i % 10 === 0 ? {} : { title: `Post ${i}` }), slug: { _type: 'slug', current: `post-${i}` }, category: 'a',
  author: { _type: 'reference', _ref: `author-${i % 50}` }, body: [block('a', `Body of post ${i}, one paragraph of text.`)],
}))]
const invalidExpected = Math.ceil(DOCS / 10)

/** The longest wait of the event loop while `work` runs. */
async function stalls<T>(work: () => Promise<T>): Promise<{ value: T; ms: number; longestStallMs: number }> {
  let longest = 0, last = performance.now(), stop = false
  const tick = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; if (!stop) setImmediate(tick) }
  setImmediate(tick)
  const s0 = performance.now()
  const value = await work()
  await new Promise((r) => setImmediate(r))
  stop = true
  return { value, ms: performance.now() - s0, longestStallMs: Math.round(longest) }
}

let s = performance.now()
replaceDataset(app, app.project(project.id), ds, docs as never, { author: 'bench', kind: 'import' })
const importMs = performance.now() - s
let syncMs = 0
const pass = await stalls(async () => {
  const r0 = performance.now(); revalidate(app, project.id); syncMs = performance.now() - r0
  await (app.content as unknown as { validationIdle?: () => Promise<void> }).validationIdle?.()
})
const invalid = app.content.issues(ctx() as never).documents.length
const last = (app.content as unknown as { lastPass?: { longestChunkMs: number } }).lastPass

const result = {
  engine: pgUrl ? 'postgres' : 'sqlite', documents: DOCS,
  import: { ms: Math.round(importMs) },
  validation: { ms: Math.round(pass.ms), longestStallMs: pass.longestStallMs, longestChunkMs: last?.longestChunkMs ?? null, inCallMs: Math.round(syncMs), invalid, invalidExpected: Math.min(invalidExpected, 500) },
}
if (values.json) console.log(JSON.stringify(result, null, 2))
else {
  console.log(`Validation bench: ${DOCS} documents on ${result.engine}`)
  console.log(`  import:     ${result.import.ms} ms (one commit)`)
  console.log(`  validation: ${result.validation.ms} ms until the issues report is complete; longest event-loop stall ${result.validation.longestStallMs} ms (longest chunk ${result.validation.longestChunkMs ?? '-'} ms); ${invalid} invalid listed (expected ${result.validation.invalidExpected}, the report lists at most 500)`)
}
if (schemaName) { try { (app.admin.db as unknown as { exec(s: string): void }).exec(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`) } catch { /* best effort */ } }
;(app.admin.db as unknown as { close(): void }).close()
rmSync(dir, { recursive: true, force: true })
process.exit(invalid === result.validation.invalidExpected ? 0 : 1)
