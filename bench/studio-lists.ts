#!/usr/bin/env node
// TES-199: measure the Studio's document-list and ⌘K palette queries on a large dataset, before and after paging.
// "Before" replays the queries the 0.5 Studio sent; "after" builds them with the Studio's own query builders
// (admin/src/lib/doclist.ts, lib/palette.ts, loaded through Vite so the aliases resolve).
//
//   node --disable-warning=ExperimentalWarning bench/generate.ts --size 40000 --out .bench/data/u-40000
//   node --disable-warning=ExperimentalWarning bench/studio-lists.ts --dir .bench/data/u-40000 [--type post]
//
// Requests go through the HTTP app in process (no network), with the query cache off, so "server ms" is the query
// evaluation time the API reports and "bytes" is the JSON body the browser would download.
import { parseArgs } from 'node:util'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { values } = parseArgs({ options: { dir: { type: 'string' }, type: { type: 'string', default: 'post' }, runs: { type: 'string', default: '5' } } })
if (!values.dir) { console.error('usage: bench/studio-lists.ts --dir <bench data dir> [--type post]'); process.exit(2) }
const dir = resolve(values.dir)
const info = JSON.parse(readFileSync(join(dir, 'bench.json'), 'utf8'))
process.env.SEPARE_QUERY_CACHE_MAX_MB = '0' // the query cache off
process.env.SEPARE_LOG_LEVEL ??= 'error'

const ROOT = resolve(import.meta.dirname, '..')
const { loadConfig } = await import('../src/config.ts')
const { App } = await import('../src/server/context.ts')
const { createHttpApp } = await import('../src/server/http.ts')
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
const http = createHttpApp(app)

// The Studio's query builders, through Vite's SSR loader (aliases, extensionless imports).
const vite = await import(pathToFileURL(join(ROOT, 'admin/node_modules/vite/dist/node/index.js')).href)
const server = await vite.createServer({ root: join(ROOT, 'admin'), configFile: join(ROOT, 'admin/vite.config.ts'), logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' })
const doclist = await server.ssrLoadModule('/src/lib/doclist.ts')
const palette = await server.ssrLoadModule('/src/lib/palette.ts')
const preview = await server.ssrLoadModule('/src/lib/preview.ts')

const schemaRes = await http.request(`http://bench.test/v1/projects/${info.projectId}/schema`, { headers: { authorization: `Bearer ${info.tokens.admin}` } })
const schema = (await schemaRes.json()) as any
const types = ((schema.resolved ?? schema.schema)?.types ?? []) as any[]
if (!types.length) throw new Error(`no schema: ${schemaRes.status} ${JSON.stringify(schema).slice(0, 200)}`)
const typeDef = types.find((t) => t.name === values.type)
if (!typeDef) throw new Error(`type ${values.type} not in the schema`)
const docTypes = types.filter((t) => t.type === 'document' && !t.name.startsWith('separe.'))

async function measure(label: string, query: string, params: Record<string, unknown>, perspective: string) {
  const runs = Number(values.runs)
  const ms: number[] = []
  const wall: number[] = []
  let bytes = 0
  let rows = 0
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now()
    const res = await http.request(`http://bench.test/p/${info.projectId}/v1/data/query/${info.dataset}`, {
      method: 'POST', headers: { authorization: `Bearer ${info.tokens.admin}`, 'content-type': 'application/json' }, body: JSON.stringify({ query, params, perspective }),
    })
    const text = await res.text()
    wall.push(performance.now() - t0)
    if (res.status !== 200) throw new Error(`${label}: ${res.status} ${text.slice(0, 300)}`)
    const body = JSON.parse(text)
    ms.push(body.ms)
    bytes = Buffer.byteLength(text)
    const r = body.result
    rows = Array.isArray(r) ? r.length : Array.isArray(r?.items) ? r.items.length : 0
  }
  const med = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  return { label, rows, bytes, serverMs: +med(ms).toFixed(1), wallMs: +med(wall).toFixed(1) }
}

const lang = 'en'
const extra = '_lang, _sites, _translationOf'
const spec = { types: [typeDef], filter: null, params: { site: null }, siteTypes: [] }
const opts = (o: Record<string, unknown> = {}) => ({ lang, defaultLocale: lang, sort: 'updated', search: '', language: undefined, ...o })
const oldPalette = `*[_type in $types]{_id, _type, _updatedAt, "title": ${preview.titleSelectExpr(docTypes)}} | order(_updatedAt desc)[0...300]`
const sampleWord = (info.samples?.words?.[0] as string | undefined) ?? 'alpha'

const results = []
// Before (0.5): every document of the type, both versions (raw), grouped and sorted in the browser.
results.push(await measure(`before: list ${values.type} (all documents)`, `*[_type == $t]${preview.previewProjection(typeDef, extra)}`, { t: typeDef.name, lang, site: null }, 'raw'))
results.push(await measure('before: palette (project all, then order)', oldPalette, { types: docTypes.map((t) => t.name), lang }, 'raw'))
// After: one page with the count, a later page, a server search, title order, and the palette.
for (const [label, o, from] of [
  [`after: list ${values.type}, first page + count`, opts(), 0],
  [`after: list ${values.type}, page 3`, opts(), 100],
  [`after: list ${values.type}, page 101 (row 5000)`, opts(), 5000],
  [`after: list ${values.type}, search "${sampleWord}"`, opts({ search: sampleWord }), 0],
  [`after: list ${values.type}, sort by title`, opts({ sort: 'title' }), 0],
] as const) {
  const { query, params } = doclist.pageQuery(spec, o, from)
  results.push(await measure(label, query, params, 'drafts'))
}
// TES-341: the empty palette lists places, not documents; only a typed search queries the server.
{
  const { query, params } = palette.paletteQuery(docTypes, sampleWord, lang)!
  results.push(await measure(`after: palette search "${sampleWord}"`, query, params, 'drafts'))
}
await server.close()

const kb = (b: number) => b > 1048576 ? `${(b / 1048576).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`
console.log(`dataset: ${dir} (${Object.entries(info.counts).map(([k, v]) => `${k} ${v}`).join(', ')})`)
console.log('| Query | Rows | Response | Server ms | Wall ms |\n|---|---:|---:|---:|---:|')
for (const r of results) console.log(`| ${r.label} | ${r.rows} | ${kb(r.bytes)} | ${r.serverMs} | ${r.wallMs} |`)
process.exit(0)
