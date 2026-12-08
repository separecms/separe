#!/usr/bin/env node
// TES-570: a news archive at scale. Generates a newsroom's dataset (articles with a Portable Text body of about 500
// words, references to authors, a section and topics, images) and measures, in one fresh process per size, what the
// in-memory mirror costs as the archive grows: cold start until the dataset answers, memory, reads, writes, the
// database file, a backup and a project snapshot. internal/archive-scale.md has the numbers and what they mean.
//
//   node --disable-warning=ExperimentalWarning bench/archive.ts generate --docs 200000 --dir .bench/archive/200000
//   node --expose-gc --disable-warning=ExperimentalWarning bench/archive.ts measure --dir .bench/archive/200000 \
//     [--runs 7] [--backup] [--snapshot] [--search] [--studio] [--routes] [--rebuild] [--json]
//   node --expose-gc --disable-warning=ExperimentalWarning bench/archive.ts dataops --dir .bench/archive/200000 \
//     --step snapshot|export|read-export|download|restore|restore-in-place [--json]
//
// dataops (TES-570): one data operation on the whole dataset, in a fresh process, so the peak RSS is the operation's:
// snapshot (a project snapshot on the local target), export (the dataset as a .tar.gz into <dir>/export.tar.gz),
// read-export (that archive read back as an import reads it), download (the newest snapshot as a .tar.gz) and restore
// (the newest snapshot into the dataset "restored", then its document count against the source) and restore-in-place
// (the newest snapshot over the dataset it was taken of). Run them in this order: download and the restores need a
// snapshot, read-export needs the export.
//
// generate: the project, schema, sections, authors, topics and 24 images go through the normal write pipeline; the
// articles are written as rows (documents, one import revision each, one transaction row per 1,000), as
// bench/seed-large.ts does, so a million articles take minutes and the generating process never holds the mirror.
// 300 articles a day, newest first from 2026-12-01; 1 % of the newest have an unpublished draft.
//
// measure: works on the data directory in place (opening the app applies pending migrations: generate with the same
// checkout). Requests go through the HTTP app in process (no network) with an admin token, the query cache on. An
// "uncached" run adds an unused parameter that differs per run, so it misses the cache but reuses the view's indexes.
// It also reports the server's heap estimate (src/setup/heap-estimate.ts), read before the mirror loads, next to the
// measured heap.
import { parseArgs } from 'node:util'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  docs: { type: 'string', default: '50000' }, dir: { type: 'string' }, runs: { type: 'string', default: '7' }, writes: { type: 'string', default: '10' },
  backup: { type: 'boolean', default: false }, snapshot: { type: 'boolean', default: false }, search: { type: 'boolean', default: false },
  studio: { type: 'boolean', default: false }, routes: { type: 'boolean', default: false }, json: { type: 'boolean', default: false },
  rebuild: { type: 'boolean', default: false },
  step: { type: 'string' },
} })
const mode = positionals[0]
const STEPS = ['snapshot', 'export', 'read-export', 'download', 'restore', 'restore-in-place']
if ((mode !== 'generate' && mode !== 'measure' && mode !== 'dataops') || !values.dir || (mode === 'dataops' && !STEPS.includes(values.step ?? ''))) {
  console.error(`usage: bench/archive.ts generate --docs <n> --dir <new dir> | measure --dir <dir> [--runs 7] [--writes 10] [--backup] [--snapshot] [--search] [--studio] [--routes] [--rebuild] [--json] | dataops --dir <dir> --step ${STEPS.join('|')} [--json]`)
  process.exit(2)
}
const dir = resolve(values.dir)
process.env.SEPARE_SECRET_KEY ??= Buffer.alloc(32, 5).toString('base64')
process.env.SEPARE_LOG_LEVEL ??= 'error'

// ---------------------------------------------------------------- deterministic text
let seedN = 20261207
const rnd = () => { seedN = (seedN + 0x6d2b79f5) >>> 0; let t = seedN; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const SYL = ['ka', 'lo', 'mi', 'ne', 'ru', 'sa', 'to', 'vi', 'ze', 'por', 'tan', 'gel', 'mar', 'dis', 'qua', 'bre', 'chi', 'fol', 'nor', 'pel', 'ster', 'ing', 'tion', 'ment']
const VOCAB = Array.from({ length: 30_000 }, (_, i) => { let w = ''; let n = 1 + (i % 3); let x = i * 7919 + 13; while (n--) { w += SYL[x % SYL.length]; x = Math.floor(x / SYL.length) + 31 } return w })
// Zipf-like: a few words are in almost every article, most are rare.
const word = () => VOCAB[Math.floor(VOCAB.length * Math.pow(rnd(), 3))]
const words = (n: number) => Array.from({ length: n }, word).join(' ')
const sentence = (n: number) => { const w = words(n); return w[0].toUpperCase() + w.slice(1) + '.' }
const paragraph = (n: number) => { const out: string[] = []; let left = n; while (left > 0) { const k = Math.min(left, 8 + Math.floor(rnd() * 12)); out.push(sentence(k)); left -= k } return out.join(' ') }

const NEWS_SCHEMA = { types: [
  { name: 'section', type: 'document', title: 'Section', fields: [
    { name: 'title', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug', options: { source: 'title' } } ] },
  { name: 'author', type: 'document', title: 'Author', fields: [
    { name: 'name', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug', options: { source: 'name' } },
    { name: 'role', type: 'string' }, { name: 'avatar', type: 'image' } ] },
  { name: 'topic', type: 'document', title: 'Topic', fields: [
    { name: 'title', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug', options: { source: 'title' } } ] },
  { name: 'article', type: 'document', title: 'Article', fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { required: true } },
    { name: 'kicker', type: 'string' },
    { name: 'publishedAt', type: 'datetime' },
    { name: 'section', type: 'reference', to: [{ type: 'section' }] },
    { name: 'authors', type: 'array', of: [{ type: 'reference', to: [{ type: 'author' }] }] },
    { name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }] }] },
    { name: 'mainImage', type: 'image', fields: [{ name: 'alt', type: 'string' }, { name: 'caption', type: 'string' }, { name: 'credit', type: 'string' }] },
    { name: 'standfirst', type: 'text' },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image', name: 'inlineImage', fields: [{ name: 'caption', type: 'string' }] }] },
    { name: 'wordCount', type: 'number' },
  ] },
] }

interface ArchiveInfo {
  size: number; dir: string; projectId: string; dataset: string; tokens: { admin: string }
  counts: Record<string, number>
  samples: { sections: string[]; authors: string[]; topics: string[]; oldSlugs: string[]; newSlugs: string[]; oldIds: string[]; newIds: string[]; rare: string[]; common: string[] }
  jsonBytes: { article: number }
  generatedMs: number
}

// ---------------------------------------------------------------- generate
async function generate(): Promise<void> {
  const N = Number(values.docs)
  if (existsSync(dir) && readdirSync(dir).length) { console.error(`${dir} is not empty`); process.exit(2) }
  mkdirSync(dir, { recursive: true })
  const t0 = performance.now()
  const sharp = (await import('sharp')).default
  const { loadConfig } = await import('../src/config.ts')
  const { App } = await import('../src/server/context.ts')
  const { resolveAccess } = await import('../src/auth/permissions.ts')
  const { newTxId } = await import('../src/lib/ids.ts')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
  const owner = app.localOwner()
  const created = app.admin.createProject({ name: 'Archive bench', ownerId: owner.id, datasets: [{ name: 'production', visibility: 'public' }] } as never)
  const project = app.project(created.id)
  const ds = app.dataset(project, 'production')
  const ctx = { project, ds, access: resolveAccess({ kind: 'user', user: owner } as never, project.id, () => 'owner') }
  app.schemas.save(project.id, NEWS_SCHEMA as never, { author: owner.id, force: true, via: 'code' })
  const schemaVersion = app.schemas.get(project.id).version

  const images: string[] = []
  for (let i = 0; i < 24; i++) {
    const w = 400, h = 250, px = Buffer.alloc(w * h * 3)
    for (let p = 0; p < px.length; p++) px[p] = (p * (i + 3) + Math.floor(rnd() * 40)) & 255
    const bytes = new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 70 }).toBuffer())
    const up = await app.uploadAsset(ctx as never, bytes, { kind: 'image', filename: `archive-${i}.jpg`, altText: `Archive image ${i}` })
    images.push(String(up.document._id))
  }
  const img = (i: number) => ({ _type: 'reference', _ref: images[i % images.length] })
  const nSection = 30, nAuthor = Math.max(50, Math.round(N / 1000)), nTopic = Math.max(100, Math.round(N / 250))
  const small: Record<string, unknown>[] = [
    ...Array.from({ length: nSection }, (_, i) => ({ _id: `section-${i}`, _type: 'section', title: `Section ${VOCAB[i]}`, slug: { _type: 'slug', current: `section-${i}` } })),
    ...Array.from({ length: nAuthor }, (_, i) => ({ _id: `author-${i}`, _type: 'author', name: `Author ${i} ${VOCAB[i % 500]}`, slug: { _type: 'slug', current: `author-${i}` }, role: i % 5 ? 'Reporter' : 'Editor', avatar: { _type: 'image', asset: img(i) } })),
    ...Array.from({ length: nTopic }, (_, i) => ({ _id: `topic-${i}`, _type: 'topic', title: `Topic ${VOCAB[(i * 13) % VOCAB.length]} ${i}`, slug: { _type: 'slug', current: `topic-${i}` } })),
  ]
  for (let i = 0; i < small.length; i += 500) app.content.mutate(ctx as never, small.slice(i, i + 500).map((d) => ({ createOrReplace: d })) as never, { strict: false })

  // The articles, as rows. Article k = 0 is the newest; 300 a day.
  const db = app.admin.db
  const END = Date.UTC(2026, 11, 1, 18)
  const nArticle = Math.max(1, N - small.length - images.length)
  let k = 0
  const key = () => `k${(k++).toString(36)}`
  const block = (text: string, style = 'normal') => ({ _type: 'block', _key: key(), style, markDefs: [], children: [{ _type: 'span', _key: key(), text, marks: [] }] })
  const article = (i: number, id: string, rev: string, when: string, draft: boolean) => {
    const mk = key()
    const authors = [...new Set(Array.from({ length: 1 + (rnd() < 0.25 ? 1 : 0) }, () => Math.floor(rnd() * rnd() * nAuthor)))]
    const topics = [...new Set(Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => Math.floor(rnd() * rnd() * nTopic)))]
    const body = [
      block(paragraph(45)), block(paragraph(55)),
      { _type: 'block', _key: key(), style: 'normal', markDefs: [{ _type: 'link', _key: mk, href: `https://example.com/${word()}` }],
        children: [{ _type: 'span', _key: key(), text: paragraph(20) + ' ', marks: [] }, { _type: 'span', _key: key(), text: words(4), marks: [mk] }, { _type: 'span', _key: key(), text: ' ' + paragraph(25), marks: [] }] },
      block(sentence(6), 'h2'), block(paragraph(60)), block(paragraph(50)),
      { _type: 'inlineImage', _key: key(), asset: img(i + 5), caption: sentence(10) },
      block(paragraph(25), 'blockquote'), block(sentence(5), 'h2'), block(paragraph(55)), block(paragraph(45)), block(paragraph(40)),
    ]
    const title = `${sentence(9).slice(0, -1)} ${i}`
    return JSON.stringify({
      _id: id, _type: 'article', _rev: rev, _createdAt: when, _updatedAt: when,
      title: draft ? `${title} (update)` : title, slug: { _type: 'slug', current: `a-${i}` }, kicker: words(2), publishedAt: when,
      section: { _type: 'reference', _ref: `section-${Math.floor(rnd() * rnd() * nSection)}` },
      authors: authors.map((a) => ({ _type: 'reference', _key: key(), _ref: `author-${a}` })),
      topics: topics.map((t) => ({ _type: 'reference', _key: key(), _ref: `topic-${t}` })),
      mainImage: { _type: 'image', asset: img(i), alt: words(6), caption: sentence(12), credit: `Photo ${word()}` },
      standfirst: sentence(30), body, wordCount: 495,
    })
  }
  const DOC_COLS = 13, REV_COLS = 9, TX_COLS = 7
  const insert = (table: string, cols: number, rows: unknown[][]) => {
    if (!rows.length) return
    db.prepare(`INSERT INTO ${table} VALUES ${rows.map(() => `(${Array(cols).fill('?').join(',')})`).join(',')}`).run(...(rows.flat() as never[]))
  }
  let sampleBytes = 0, sampled = 0
  const CHUNK = 1000
  const draftEvery = 100 // 1 % of the newest 10 % have a draft
  for (let start = 0; start < nArticle; start += CHUNK) {
    db.exec('BEGIN')
    const tx = newTxId()
    const ids: string[] = []
    let docs: unknown[][] = [], revs: unknown[][] = []
    const flush = () => { insert('documents', DOC_COLS, docs); insert('revisions', REV_COLS, revs); docs = []; revs = [] }
    for (let i = start; i < Math.min(nArticle, start + CHUNK); i++) {
      const when = new Date(END - Math.floor(i * 86_400_000 / 300) - Math.floor(rnd() * 3_600_000)).toISOString()
      const id = `article-${i}`
      const json = article(i, id, tx, when, false)
      if (sampled < 1000) { sampleBytes += Buffer.byteLength(json); sampled++ }
      docs.push([ds.id, id, id, 0, 'article', tx, when, when, json, schemaVersion, 0, 0, null])
      revs.push([ds.id, id, tx, tx, owner.id, 'import', json, when, null])
      ids.push(id)
      if (i < nArticle / 10 && i % draftEvery === 0) {
        const djson = article(i, `drafts.${id}`, tx, when, true)
        docs.push([ds.id, `drafts.${id}`, id, 1, 'article', tx, when, when, djson, schemaVersion, 0, 0, null])
        revs.push([ds.id, `drafts.${id}`, tx, tx, owner.id, 'import', djson, when, null])
        ids.push(`drafts.${id}`)
      }
      if (docs.length >= 200) flush()
    }
    flush()
    insert('transactions', TX_COLS, [[tx, ds.id, owner.id, JSON.stringify([{ system: 'import', label: 'archive bench' }]), JSON.stringify(ids), new Date(END).toISOString(), null]])
    db.exec('COMMIT')
    if (!values.json && (start / CHUNK) % 50 === 0) process.stdout.write(`\r  articles ${Math.min(nArticle, start + CHUNK)}/${nArticle}`)
  }
  if (!values.json) process.stdout.write('\n')
  db.exec('ANALYZE')
  const admin = app.admin.createToken({ projectId: project.id, label: 'archive-admin', permissions: ['admin'], createdBy: owner.id } as never).secret
  const pickIds = (from: number, to: number, n: number) => Array.from({ length: n }, (_, j) => Math.floor(from + (j + 0.5) * (to - from) / n))
  const old = pickIds(nArticle * 0.5, nArticle, 20), recent = pickIds(0, Math.min(nArticle, 3000), 20)
  // A rare word: one of the last in the vocabulary (Zipf); common: one of the first.
  const info: ArchiveInfo = {
    size: N, dir, projectId: project.id, dataset: ds.name, tokens: { admin },
    counts: { article: nArticle, drafts: Math.ceil(Math.ceil(nArticle / 10) / draftEvery), section: nSection, author: nAuthor, topic: nTopic, image: images.length },
    samples: { sections: ['section-0', 'section-3', 'section-17'], authors: ['author-0', `author-${Math.floor(nAuthor / 2)}`], topics: ['topic-1', `topic-${Math.floor(nTopic / 2)}`],
      oldSlugs: old.map((i) => `a-${i}`), newSlugs: recent.map((i) => `a-${i}`), oldIds: old.map((i) => `article-${i}`), newIds: recent.map((i) => `article-${i}`),
      rare: [VOCAB[VOCAB.length - 7], VOCAB[VOCAB.length - 1201]], common: [VOCAB[0], VOCAB[3]] },
    jsonBytes: { article: Math.round(sampleBytes / Math.max(1, sampled)) },
    generatedMs: Math.round(performance.now() - t0),
  }
  writeFileSync(join(dir, 'archive.json'), JSON.stringify(info, null, 2))
  console.log(JSON.stringify({ dir, counts: info.counts, articleJsonBytes: info.jsonBytes.article, generatedS: Math.round(info.generatedMs / 1000) }))
  db.close()
  process.exit(0)
}

// ---------------------------------------------------------------- measure
async function measure(): Promise<void> {
  const tProc = performance.now() // ms since the process started (module loading before this line)
  const info = JSON.parse(readFileSync(join(dir, 'archive.json'), 'utf8')) as ArchiveInfo
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {})
  const mb = (n: number) => Math.round(n / 1048576)
  const snap = () => { gc(); gc(); const m = process.memoryUsage(); return { rssMb: mb(m.rss), heapMb: mb(m.heapUsed), externalMb: mb(m.external + m.arrayBuffers) } }
  const runs = Number(values.runs)
  const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)] }
  const r2 = (n: number) => Math.round(n * 100) / 100

  const t0 = performance.now()
  const { loadConfig } = await import('../src/config.ts')
  const { App } = await import('../src/server/context.ts')
  const { createHttpApp } = await import('../src/server/http.ts')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
  const http = createHttpApp(app)
  const tApp = performance.now() - t0
  const start = snap()
  // TES-570 (0.137): the server's own heap estimate, before the mirror loads (src/setup/heap-estimate.ts), to compare
  // with the heap measured below.
  const { readDatasetSizes, estimateHeap, sizeDbOf } = await import('../src/setup/heap-estimate.ts')
  const te = performance.now()
  const sizes = readDatasetSizes(sizeDbOf(app.admin.db))
  const estimateMs = r2(performance.now() - te)
  const est = estimateHeap(sizes)
  const estimate = { ms: estimateMs, estimateMb: est.estimateMb, status: est.status, recommendMb: est.recommendMb, parts: est.parts, rows: est.rows, jsonMb: est.jsonMb, urls: est.urls }
  const project = app.project(info.projectId)
  const ds = app.dataset(project, info.dataset)
  const tl = performance.now()
  const docs = app.store.load(ds).size
  const loadMs = performance.now() - tl
  const peakAfterLoadMb = Math.round(process.resourceUsage().maxRSS / 1024)
  const loaded = snap()

  const base = `http://bench.test/p/${info.projectId}/v1/data`
  const auth = { authorization: `Bearer ${info.tokens.admin}`, 'content-type': 'application/json' }
  let nonce = 0
  async function query(q: string, params: Record<string, unknown>, opts: { cached?: boolean; perspective?: string } = {}) {
    const p = opts.cached ? params : { ...params, _n: ++nonce }
    const t = performance.now()
    const res = await http.request(`${base}/query/${info.dataset}`, { method: 'POST', headers: auth, body: JSON.stringify({ query: q, params: p, perspective: opts.perspective ?? 'published' }) })
    const text = await res.text()
    const wall = performance.now() - t
    if (res.status !== 200) throw new Error(`${res.status} ${text.slice(0, 300)}`)
    const body = JSON.parse(text)
    const r = body.result
    return { wall, server: body.ms as number, rows: Array.isArray(r) ? r.length : Array.isArray(r?.items) ? r.items.length : r == null ? 0 : 1, bytes: text.length }
  }
  async function action(actions: unknown[]) {
    const t = performance.now()
    const res = await http.request(`${base}/actions/${info.dataset}`, { method: 'POST', headers: auth, body: JSON.stringify({ actions }) })
    const text = await res.text()
    if (res.status !== 200) throw new Error(`actions ${res.status} ${text.slice(0, 300)}`)
    return performance.now() - t
  }
  async function mutate(mutations: unknown[]) {
    const t = performance.now()
    const res = await http.request(`${base}/mutate/${info.dataset}`, { method: 'POST', headers: auth, body: JSON.stringify({ mutations }) })
    const text = await res.text()
    if (res.status !== 200) throw new Error(`mutate ${res.status} ${text.slice(0, 300)}`)
    return performance.now() - t
  }

  // Cold start: the first query (the perspective views and the type list it needs are built here).
  const first = await query('count(*[_type == "article"])', {})
  const coldMs = tProc + tApp + loadMs + first.wall

  const s = info.samples
  // A day in the middle of the archive (300 articles a day back from 2026-12-01).
  const midDay = new Date(Date.UTC(2026, 11, 1) - Math.floor(info.counts.article / 2 / 300) * 86_400_000)
  const day = { from: midDay.toISOString(), to: new Date(midDay.getTime() + 86_400_000).toISOString() }
  const Q:{ name: string; q: string; p: (i: number) => Record<string, unknown>; perspective?: string }[] = [
    { name: 'article by slug (old)', q: '*[_type == "article" && slug.current == $slug][0]{_id, title, publishedAt, "authors": authors[]->name, "section": section->title}', p: (i) => ({ slug: s.oldSlugs[i % s.oldSlugs.length] }) },
    { name: 'section front: 20 newest', q: '*[_type == "article" && section._ref == $section] | order(publishedAt desc)[0...20]{_id, title, publishedAt, "image": mainImage.asset->url, "authors": authors[]->name}', p: (i) => ({ section: s.sections[i % s.sections.length] }) },
    { name: 'section page 50 (rows 1000-1020)', q: '*[_type == "article" && section._ref == $section] | order(publishedAt desc)[1000...1020]{_id, title, publishedAt}', p: (i) => ({ section: s.sections[i % s.sections.length] }) },
    { name: 'home: 20 newest of all', q: '*[_type == "article"] | order(publishedAt desc)[0...20]{_id, title, publishedAt, "section": section->title}', p: () => ({}) },
    { name: 'year archive: one day', q: '*[_type == "article" && publishedAt >= $from && publishedAt < $to] | order(publishedAt desc){_id, title}', p: () => day },
    { name: 'author archive: references()', q: '*[_type == "article" && references($id)] | order(publishedAt desc)[0...20]{_id, title, publishedAt}', p: (i) => ({ id: s.authors[i % s.authors.length] }) },
    { name: 'topic count: count(references())', q: 'count(*[references($id)])', p: (i) => ({ id: s.topics[i % s.topics.length] }) },
    { name: 'match rare word', q: '*[_type == "article" && [title, standfirst] match $q] | order(publishedAt desc)[0...20]{_id, title}', p: (i) => ({ q: s.rare[i % s.rare.length] }) },
    { name: 'match common word', q: '*[_type == "article" && [title, standfirst] match $q] | order(publishedAt desc)[0...20]{_id, title}', p: (i) => ({ q: s.common[i % s.common.length] }) },
    { name: 'sitemap: every slug', q: '*[_type == "article"]{"s": slug.current, "u": _updatedAt}', p: () => ({}) },
  ]
  const rows: { name: string; firstMs: number; medianMs: number; rows: number; kb?: number }[] = []
  rows.push({ name: 'first query: count(articles)', firstMs: r2(first.wall), medianMs: r2(first.wall), rows: first.rows })
  const failures: Record<string, string> = {}
  for (const c of Q) {
    try {
      const f = await query(c.q, c.p(0), { perspective: c.perspective })
      const ms: number[] = []
      let n = 0, bytes = 0
      for (let i = 0; i < runs; i++) { const r = await query(c.q, c.p(i + 1), { perspective: c.perspective }); ms.push(r.wall); n = r.rows; bytes = r.bytes }
      rows.push({ name: c.name, firstMs: r2(f.wall), medianMs: r2(med(ms)), rows: n, kb: Math.round(bytes / 1024) })
    } catch (e) { failures[c.name] = (e as Error).message.slice(0, 200) }
  }
  // Cached: one miss, then hits.
  const cq = Q[1]
  await query(cq.q, cq.p(0), { cached: true })
  const hits: number[] = []
  for (let i = 0; i < 50; i++) hits.push((await query(cq.q, cq.p(0), { cached: true })).wall)
  const cachedMs = r2(med(hits))

  // The Studio's document list, built with the Studio's own query builder (admin/src/lib/doclist.ts).
  let studio: { firstPage?: { firstMs: number; medianMs: number }; page101?: { firstMs: number; medianMs: number } } = {}
  let studioQuery: { query: string; params: Record<string, unknown> } | null = null
  let studioQuery101: { query: string; params: Record<string, unknown> } | null = null
  let vite: { close(): Promise<void> } | null = null
  const memAfterReads = snap()
  if (values.studio) {
    const ROOT = resolve(import.meta.dirname, '..')
    const v = await import(pathToFileURL(join(ROOT, 'admin/node_modules/vite/dist/node/index.js')).href)
    vite = await v.createServer({ root: join(ROOT, 'admin'), configFile: join(ROOT, 'admin/vite.config.ts'), logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom' })
    const doclist = await (vite as any).ssrLoadModule('/src/lib/doclist.ts')
    const schemaRes = await http.request(`http://bench.test/v1/projects/${info.projectId}/schema`, { headers: auth })
    const schema = (await schemaRes.json()) as any
    const typeDef = ((schema.resolved ?? schema.schema)?.types ?? []).find((t: any) => t.name === 'article')
    const spec = { types: [typeDef], filter: null, params: { site: null }, siteTypes: [] }
    const opts = { lang: 'en', defaultLocale: 'en', sort: 'updated', search: '', language: undefined }
    studioQuery = doclist.pageQuery(spec, opts, 0)
    studioQuery101 = doclist.pageQuery(spec, opts, 5000)
    const runStudio = async (q: { query: string; params: Record<string, unknown> }) => {
      const f = await query(q.query, q.params, { perspective: 'drafts' })
      const ms: number[] = []
      for (let i = 0; i < runs; i++) ms.push((await query(q.query, q.params, { perspective: 'drafts' })).wall)
      return { firstMs: r2(f.wall), medianMs: r2(med(ms)) }
    }
    studio = { firstPage: await runStudio(studioQuery!), page101: await runStudio(studioQuery101!) }
  }

  // TES-570 (--rebuild): what the first readers pay after a publish, when every index of the view is rebuilt. Three
  // publishes; after each, two `match` queries at once (the second waits for the first one's index build and reuses
  // it), then the first author archive and the first article by slug. A refused query is recorded with its error code.
  // After the first publish, the heap the word index and the reverse-reference index hold (after a GC, the type list
  // of the new version built first).
  let rebuild: { matchFirstMs: number[]; matchSecondMs: number[]; authorFirstMs: number[]; slugFirstMs: number[]; matchIndexHeapMb?: number; refIndexHeapMb?: number; errors: string[] } | undefined
  if (values.rebuild) {
    rebuild = { matchFirstMs: [], matchSecondMs: [], authorFirstMs: [], slugFirstMs: [], errors: [] }
    const timed = async (q: (typeof Q)[number], i: number) => { try { return r2((await query(q.q, q.p(i))).wall) } catch (e) { rebuild!.errors.push(`${q.name}: ${(e as Error).message.slice(0, 120)}`); return -1 } }
    for (let i = 0; i < 3; i++) {
      const id = s.oldIds[(i + 7) % s.oldIds.length]
      await action([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { kicker: `Rebuild ${i}` } } }, { actionType: 'sanity.action.document.publish', publishedId: id }])
      if (i === 0) await query('count(*[_type == "article"])', {})
      const h0 = i === 0 ? snap().heapMb : 0
      const [a, b] = await Promise.all([timed(Q[7], i), timed(Q[7], i + 1)])
      const h1 = i === 0 ? snap().heapMb : 0
      rebuild.matchFirstMs.push(a); rebuild.matchSecondMs.push(b)
      rebuild.authorFirstMs.push(await timed(Q[5], i))
      if (i === 0) { rebuild.matchIndexHeapMb = h1 - h0; rebuild.refIndexHeapMb = snap().heapMb - h1 }
      rebuild.slugFirstMs.push(await timed(Q[0], i))
    }
  }

  // Writes: edit + publish (old and recent articles), a new draft; after each write, the first read of the section
  // front and (with --studio) the Studio list: what the next reader pays for the write (views and indexes rebuilt).
  const W = Number(values.writes)
  const writes: { kind: string; ms: number; nextFrontMs: number; nextStudioMs?: number }[] = []
  for (let i = 0; i < W; i++) {
    const id = i % 2 ? s.oldIds[i % s.oldIds.length] : s.newIds[i % s.newIds.length]
    const ms = await action([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { kicker: `Edited ${i}` } } }, { actionType: 'sanity.action.document.publish', publishedId: id }])
    const nf = await query(Q[1].q, Q[1].p(i))
    const ns = studioQuery ? await query(studioQuery.query, studioQuery.params, { perspective: 'drafts' }) : null
    writes.push({ kind: i % 2 ? 'edit+publish old' : 'edit+publish recent', ms: r2(ms), nextFrontMs: r2(nf.wall), ...(ns ? { nextStudioMs: r2(ns.wall) } : {}) })
  }
  for (let i = 0; i < Math.min(5, W); i++) {
    const ms = await mutate([{ create: { _id: `drafts.bench-new-${process.pid}-${i}`, _type: 'article', title: `New article ${i}`, slug: { _type: 'slug', current: `bench-new-${process.pid}-${i}` }, publishedAt: new Date().toISOString(), section: { _type: 'reference', _ref: 'section-1' } } }])
    const nf = await query(Q[1].q, Q[1].p(i))
    writes.push({ kind: 'create draft', ms: r2(ms), nextFrontMs: r2(nf.wall) })
  }
  const queried = snap()
  const peakMb = Math.round(process.resourceUsage().maxRSS / 1024)

  // URLs: articles get a permalink (/news/{slug}); the first route index sync writes every path, and each publish
  // after it brings the index and the stored paths up to date inside its commit (src/i18n/routeIndex.ts). A slug
  // change moves the URL (the old path becomes a previous path); the resolve after each publish is the first read of
  // the route index after the write.
  let routes: { firstSyncMs: number; paths: number; publishMs: number[]; slugPublishMs: number[]; resolveAfterPublishMs: number[]; heapDeltaMb: number } | undefined
  if (values.routes) {
    app.admin.updateProject(project.id, { settings: { i18n: { languages: [{ id: 'en', title: 'English' }], defaultLanguage: 'en', permalinks: { article: { pattern: '/news/{slug}' } } }, sites: [{ id: 'main', name: 'News', url: 'https://news.example' }] } as never })
    ;(globalThis as { gc?: () => void }).gc?.()
    const heapBefore = process.memoryUsage().heapUsed
    const t = performance.now()
    app.routes.syncProject(app.project(project.id))
    const firstSyncMs = Math.round(performance.now() - t)
    ;(globalThis as { gc?: () => void }).gc?.()
    const heapDeltaMb = mb(process.memoryUsage().heapUsed - heapBefore)
    const paths = Number((app.admin.db.prepare('SELECT COUNT(*) AS n FROM route_paths').get() as { n: number }).n)
    const resolveUrl = (path: string) => `http://bench.test/p/${info.projectId}/v1/routes/${info.dataset}/resolve?site=main&path=${encodeURIComponent(path)}`
    const resolveMs = async (path: string) => {
      const t0 = performance.now()
      const res = await http.request(resolveUrl(path), { headers: auth })
      await res.text()
      if (res.status !== 200) throw new Error(`resolve ${res.status}`)
      return r2(performance.now() - t0)
    }
    const publishMs: number[] = []
    const slugPublishMs: number[] = []
    const resolveAfterPublishMs: number[] = []
    for (let i = 0; i < 5; i++) {
      const id = s.oldIds[(i + 3) % s.oldIds.length]
      publishMs.push(r2(await action([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { kicker: `Routed ${i}` } } }, { actionType: 'sanity.action.document.publish', publishedId: id }])))
      resolveAfterPublishMs.push(await resolveMs(`/news/${s.oldSlugs[(i + 3) % s.oldSlugs.length]}`))
    }
    for (let i = 0; i < 5; i++) {
      const id = s.newIds[(i + 5) % s.newIds.length]
      const slug = `moved-${process.pid}-${i}`
      slugPublishMs.push(r2(await action([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { slug: { _type: 'slug', current: slug } } } }, { actionType: 'sanity.action.document.publish', publishedId: id }])))
      resolveAfterPublishMs.push(await resolveMs(`/news/${slug}`))
    }
    routes = { firstSyncMs, paths, publishMs, slugPublishMs, resolveAfterPublishMs, heapDeltaMb }
  }

  // Project snapshot body: the dataset's NDJSON, line by line as a snapshot writes it (TES-570; dataops --step snapshot
  // measures a whole snapshot).
  let snapshot: { ms?: number; mb?: number; error?: string } | undefined
  if (values.snapshot) {
    const { ndjsonChunks, sortedDocs } = await import('../src/dataops/core.ts')
    const t = performance.now()
    try { let n = 0; for (const c of ndjsonChunks(sortedDocs(app.store.load(ds).values()))) n += c.length; snapshot = { ms: Math.round(performance.now() - t), mb: mb(n) } } catch (e) { snapshot = { ms: Math.round(performance.now() - t), error: (e as Error).message } }
  }
  // Server backup of the database file (node:sqlite online backup, off the main thread).
  const dbFile = join(dir, 'separe.db')
  const sizeMb = (f: string) => (existsSync(f) ? mb(statSync(f).size) : 0)
  const dbMb = sizeMb(dbFile) + sizeMb(`${dbFile}-wal`)
  let backup: { ms: number; mb: number } | undefined
  if (values.backup) {
    const { copySqlite } = await import('../src/backups/database.ts')
    const dest = join(dir, 'backup-copy.db')
    const t = performance.now()
    await copySqlite(dbFile, dest)
    backup = { ms: Math.round(performance.now() - t), mb: sizeMb(dest) }
    rmSync(dest, { force: true })
  }
  // The search engine (src/search): the first search starts the index build; time it until the index is complete.
  let search: { buildMs?: number; p50Ms?: number; error?: string } | undefined
  if (values.search) {
    try {
      const svc = (await import('../src/search/service.ts')).search(app)
      svc.start()
      const run = async (q: string) => { const t = performance.now(); const res = await http.request(`${base.replace('/data', '')}/search/${info.dataset}?q=${encodeURIComponent(q)}`, { headers: auth }); await res.text(); return { ms: performance.now() - t, status: res.status } }
      const t = performance.now()
      await run(s.rare[0])
      await svc.idle(ds)
      const buildMs = Math.round(performance.now() - t)
      const ms: number[] = []
      for (let i = 0; i < runs; i++) ms.push((await run(i % 2 ? s.rare[i % 2] : `${s.common[0]} ${s.rare[1]}`)).ms)
      search = { buildMs, p50Ms: r2(med(ms)) }
    } catch (e) { search = { error: (e as Error).message.slice(0, 200) } }
  }
  await vite?.close()

  const result = {
    size: info.size, docs, articleJsonBytes: info.jsonBytes.article, node: process.version, heapLimitMb: mb((await import('node:v8')).getHeapStatistics().heap_size_limit),
    cold: { processMs: Math.round(tProc), appMs: Math.round(tApp), mirrorLoadMs: Math.round(loadMs), firstQueryMs: Math.round(first.wall), totalMs: Math.round(coldMs) },
    memory: { start, loaded, afterReads: memAfterReads, end: queried, peakAfterLoadMb, peakMb }, estimate,
    reads: rows, cachedMs, studio, failures, writes,
    writeSummary: {
      editPublishFirstMs: writes[0]?.ms, editPublishMedianMs: r2(med(writes.filter((w) => w.kind.startsWith('edit')).slice(1).map((w) => w.ms))),
      createDraftMedianMs: r2(med(writes.filter((w) => w.kind === 'create draft').map((w) => w.ms))),
      nextFrontMedianMs: r2(med(writes.map((w) => w.nextFrontMs))), nextStudioMedianMs: studioQuery ? r2(med(writes.filter((w) => w.nextStudioMs !== undefined).map((w) => w.nextStudioMs!))) : undefined,
    },
    rebuild, dbMb, backup, snapshot, search, routes,
  }
  if (values.json) console.log(JSON.stringify(result, null, 2))
  else {
    console.log(`Archive bench: ${info.size} documents (${docs} rows), article ${info.jsonBytes.article} B of JSON, ${process.version}, heap limit ${result.heapLimitMb} MB`)
    console.log(`cold start ${result.cold.totalMs} ms (process ${result.cold.processMs}, app ${result.cold.appMs}, mirror ${result.cold.mirrorLoadMs}, first query ${result.cold.firstQueryMs})`)
    console.log(`memory: loaded ${JSON.stringify(loaded)} end ${JSON.stringify(queried)} peak ${peakMb} MB`)
    console.log(`heap estimate ${estimate.estimateMb} MB (${estimate.status}, ${JSON.stringify(estimate.parts)}) in ${estimate.ms} ms`)
    console.log('| Read | Rows | First ms | Median ms |\n|---|---:|---:|---:|')
    for (const r of rows) console.log(`| ${r.name} | ${r.rows} | ${r.firstMs} | ${r.medianMs} |`)
    console.log(`cached hit ${cachedMs} ms; studio ${JSON.stringify(studio)}; failures ${JSON.stringify(failures)}`)
    console.log(`writes ${JSON.stringify(result.writeSummary)}`)
    if (rebuild) console.log(`after a publish ${JSON.stringify(rebuild)}`)
    console.log(`db ${dbMb} MB; backup ${JSON.stringify(backup)}; snapshot ${JSON.stringify(snapshot)}; search ${JSON.stringify(search)}; routes ${JSON.stringify(routes)}`)
  }
  process.exit(0)
}

// ---------------------------------------------------------------- dataops
async function dataopsStep(): Promise<void> {
  const step = values.step!
  const info = JSON.parse(readFileSync(join(dir, 'archive.json'), 'utf8')) as ArchiveInfo
  const gc = (globalThis as { gc?: () => void }).gc ?? (() => {})
  const mb = (n: number) => Math.round(n / 1048576)
  const mem = () => { gc(); gc(); const m = process.memoryUsage(); return { rssMb: mb(m.rss), heapMb: mb(m.heapUsed) } }
  const peak = () => Math.round(process.resourceUsage().maxRSS / 1024)
  const { createWriteStream, createReadStream } = await import('node:fs')
  const { pipeline } = await import('node:stream/promises')
  const { loadConfig } = await import('../src/config.ts')
  const { App } = await import('../src/server/context.ts')
  const { dataops } = await import('../src/dataops/service.ts')
  const { streamExport, readArchive } = await import('../src/dataops/archive.ts')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://bench.test' }))
  const project = app.project(info.projectId)
  const ds = app.dataset(project, info.dataset)
  const ops = dataops(app)
  const tl = performance.now()
  const docs = app.store.load(ds).size
  const loadMs = Math.round(performance.now() - tl)
  const loaded = mem()
  const peakLoaded = peak()
  const exportFile = join(dir, 'export.tar.gz')
  const newest = async () => {
    const s = (await ops.snapshots.list(project.id)).filter((x) => x.kind !== 'safety').sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0]
    if (!s) throw new Error('No snapshot: run --step snapshot first')
    return s.id
  }
  const t = performance.now()
  let out: Record<string, unknown> = {}
  try {
    if (step === 'snapshot') {
      const s = await ops.snapshots.create(project.id, { datasets: [ds.name], label: 'archive bench' })
      const m = await ops.snapshots.manifest(project.id, s.id)
      out = { snapshot: s.id, documents: m.datasets[0].documents, ndjsonMb: mb(m.datasets[0].originalBytes ?? 0), storedMb: mb(m.datasets[0].bytes), compression: m.datasets[0].compression ?? 'gzip' }
    } else if (step === 'export') {
      const { stream, done } = ops.export(project.id, { datasets: [ds.name], kind: 'dataset' })
      await pipeline(stream, createWriteStream(exportFile))
      const m = await done
      out = { documents: m.datasets[0].documents, archiveMb: mb(statSync(exportFile).size) }
    } else if (step === 'read-export') {
      const a = await readArchive(createReadStream(exportFile))
      try { out = { documents: a.datasets.get('')?.length ?? 0 } } finally { a.cleanup() }
    } else if (step === 'download') {
      const id = await newest()
      const file = join(dir, 'snapshot-download.tar.gz')
      const { source, cleanup } = await ops.snapshots.exportSource(project.id, id)
      try { const { stream, done } = streamExport(source); await pipeline(stream, createWriteStream(file)); await done } finally { cleanup() }
      out = { snapshot: id, archiveMb: mb(statSync(file).size) }
      rmSync(file, { force: true })
    } else if (step === 'restore-in-place') {
      const id = await newest()
      const r = await ops.restore(project.id, id, { datasets: [ds.name], author: 'bench', notify: false })
      out = { snapshot: id, safetySnapshot: r.safetySnapshot, upserted: r.datasets[0].upserted, deleted: r.datasets[0].deleted, unchanged: r.datasets[0].unchanged }
    } else if (step === 'restore') {
      const id = await newest()
      const r = await ops.restore(project.id, id, { datasets: [ds.name], mapDatasets: { [ds.name]: 'restored' }, author: 'bench', notify: false })
      const restored = app.store.load(app.dataset(project, 'restored')).size
      out = { snapshot: id, safetySnapshot: r.safetySnapshot, upserted: r.datasets[0].upserted, unchanged: r.datasets[0].unchanged, restoredDocs: restored, sourceDocs: app.store.load(ds).size }
    }
  } catch (e) { out.error = (e as Error).message.slice(0, 300) }
  const ms = Math.round(performance.now() - t)
  const result = { step, size: info.size, docs, node: process.version, heapLimitMb: mb((await import('node:v8')).getHeapStatistics().heap_size_limit), loadMs, loaded, peakAfterLoadMb: peakLoaded, ms, peakMb: peak(), end: mem(), ...out }
  console.log(values.json ? JSON.stringify(result, null, 2) : JSON.stringify(result))
  process.exit(0)
}

if (mode === 'generate') await generate()
else if (mode === 'dataops') await dataopsStep()
else await measure()
