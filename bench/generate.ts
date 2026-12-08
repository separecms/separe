#!/usr/bin/env node
// Generate a benchmark data directory with N documents (deterministic), through the normal write pipeline
// (ContentService.mutate: normalization, validation, history), so the data looks like a real site.
//
//   node --disable-warning=ExperimentalWarning bench/generate.ts --size 10000 [--out .bench/data/10000]
//
// Output: the data dir (separe.db + blobs) and
// bench.json next to it with the project id, tokens, a user login and sample ids/slugs for the scenarios.
// Generated dirs are reused by bench/run.ts (keyed by size and GENERATOR_VERSION).
import { parseArgs } from 'node:util'
import { mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import sharp from 'sharp'
import { BENCH_SCHEMA, BENCH_LOCALES } from './lib/schema.ts'

export const GENERATOR_VERSION = 4
export const BENCH_PASSWORD = 'bench-password-1234'

export interface BenchInfo {
  version: number
  size: number
  dir: string
  projectId: string
  dataset: string
  tokens: { admin: string; read: string; agent: string; scoped: string }
  user: { email: string; password: string }
  samples: { postSlugs: string[]; pageSlugs: string[]; postIds: string[]; productIds: string[]; images: string[]; words: string[] }
  counts: Record<string, number>
  generatedMs: number
  /** WS-X: set by bench/run.ts after start (a signed-in Studio session), not stored. */
  session?: { cookie: string; csrf: string }
}

// ---------------------------------------------------------------- deterministic content
function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const WORDS = ('alpha bright cloud delta engine forest garden harbor island jungle kernel lantern meadow nebula orbit pixel quartz river ' +
  'signal timber urban velvet window xenon yellow zephyr anchor beacon canyon dynamo ember falcon glacier horizon ion jasper kite lumen ' +
  'mosaic nova opal prism quill radar summit separe unity vector wander yarn zenith').split(' ')

export function makeContent(size: number, seed = 42) {
  const r = rng(seed)
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const words = (n: number) => Array.from({ length: n }, () => pick(WORDS)).join(' ')
  const sentence = (n: number) => { const w = words(n); return w[0].toUpperCase() + w.slice(1) + '.' }
  let k = 0
  const key = () => `k${(k++).toString(36)}`
  const block = (text: string, style = 'normal') => ({ _type: 'block', _key: key(), style, markDefs: [], children: [{ _type: 'span', _key: key(), text, marks: [] }] })
  const linkBlock = () => {
    const mk = key()
    return { _type: 'block', _key: key(), style: 'normal', markDefs: [{ _type: 'link', _key: mk, href: 'https://example.com/' + pick(WORDS) }],
      children: [{ _type: 'span', _key: key(), text: sentence(12) + ' ', marks: [] }, { _type: 'span', _key: key(), text: words(3), marks: [mk, 'strong'] }, { _type: 'span', _key: key(), text: ' ' + sentence(20), marks: [] }] }
  }
  const loc = (en: string) => ({ en, de: `${en} (de)` })
  // A list references each post once (duplicate_reference); the next post replaces a repeat, so the random sequence stays.
  const distinct = (ns: number[], n: number) => { const seen = new Set<number>(); return ns.map((x) => { while (seen.has(x)) x = (x + 1) % n; seen.add(x); return x }) }
  const img = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: id } })

  const nCat = 20
  const nAuthor = Math.max(5, Math.round(size * 0.01))
  const nPage = Math.max(10, Math.round(size * 0.08))
  const nPost = Math.max(20, Math.round(size * 0.55))
  const nProduct = Math.max(0, size - nCat - nAuthor - nPage - nPost - 1 - 24)
  return {
    counts: { category: nCat, author: nAuthor, page: nPage, post: nPost, product: nProduct, siteSettings: 1 },
    build(imageIds: string[]) {
      const docs: Record<string, unknown>[] = []
      const cats = Array.from({ length: nCat }, (_, i) => ({ _id: `category-${i}`, _type: 'category', title: loc(`Category ${WORDS[i]}`), slug: { _type: 'slug', current: `category-${WORDS[i]}` }, description: sentence(12) }))
      const authors = Array.from({ length: nAuthor }, (_, i) => ({ _id: `author-${i}`, _type: 'author', name: `Author ${i} ${pick(WORDS)}`, slug: { _type: 'slug', current: `author-${i}` },
        role: pick(['Editor', 'Writer', 'Guest']), avatar: img(imageIds[i % imageIds.length]), bio: loc(sentence(25)) }))
      const t0 = Date.parse('2022-01-01T00:00:00Z')
      const posts = Array.from({ length: nPost }, (_, i) => {
        const title = `${sentence(6).slice(0, -1)} ${i}`
        return {
          _id: `post-${i}`, _type: 'post', title: loc(title), slug: { _type: 'slug', current: `post-${i}` },
          publishedAt: new Date(t0 + Math.floor(r() * 3 * 365 * 86400e3)).toISOString(), featured: r() < 0.2,
          author: { _type: 'reference', _ref: `author-${Math.floor(r() * nAuthor)}` },
          // 0.44 (TES-423): each category once (arrays of references are unique by default)
          categories: [...new Set(Array.from({ length: 1 + Math.floor(r() * 3) }, () => Math.floor(r() * nCat)))].map((n) => ({ _type: 'reference', _key: key(), _ref: `category-${n}` })),
          tags: [...new Set(Array.from({ length: 2 + Math.floor(r() * 4) }, () => pick(WORDS)))],
          mainImage: { ...img(imageIds[i % imageIds.length]), alt: words(4) }, excerpt: sentence(30), readingTime: 2 + Math.floor(r() * 12),
          body: [block(sentence(8), 'h2'), block(sentence(60)), linkBlock(), block(sentence(70)), block(sentence(6), 'h3'), block(sentence(50)),
            { _type: 'inlineImage', _key: key(), asset: { _type: 'reference', _ref: imageIds[(i + 3) % imageIds.length] }, caption: words(5) }, block(sentence(40))],
        }
      })
      const pages = Array.from({ length: nPage }, (_, i) => {
        const sections: Record<string, unknown>[] = [
          { _type: 'hero', _key: key(), heading: loc(sentence(5)), subheading: loc(sentence(18)), image: img(imageIds[i % imageIds.length]), cta: { _type: 'cta', label: loc('Get started'), href: '/start' } },
          { _type: 'textBlock', _key: key(), heading: loc(sentence(4)), body: [block(sentence(50)), linkBlock(), block(sentence(40))] },
          { _type: 'featureGrid', _key: key(), heading: loc(sentence(3)), items: Array.from({ length: 3 }, () => ({ _type: 'feature', _key: key(), title: loc(words(2)), text: loc(sentence(15)) })) },
          { _type: 'postList', _key: key(), heading: loc('Latest'), posts: distinct(Array.from({ length: 3 }, () => Math.floor(r() * nPost)), nPost).map((n) => ({ _type: 'reference', _key: key(), _ref: `post-${n}` })) },
          { _type: 'ctaBand', _key: key(), text: loc(sentence(8)), cta: { _type: 'cta', label: loc('Contact us'), href: '/contact' }, ...(i % 4 === 0 ? { _hidden: true } : {}) },
        ]
        if (i % 5 === 0) sections.push({ _type: 'textBlock', _key: key(), heading: loc('Seasonal'), body: [block(sentence(20))], _visibleFrom: '2020-01-01T00:00:00Z', _visibleUntil: '2099-01-01T00:00:00Z' })
        return { _id: `page-${i}`, _type: 'page', title: loc(`Page ${i} ${pick(WORDS)}`), slug: { _type: 'slug', current: `page-${i}` }, sections }
      })
      const products = Array.from({ length: nProduct }, (_, i) => ({
        _id: `product-${i}`, _type: 'product', name: loc(`${words(2)} ${i}`), sku: `SKU-${100000 + i}`, price: Math.round(r() * 50000) / 100, stock: Math.floor(r() * 40) - 5,
        category: { _type: 'reference', _ref: `category-${Math.floor(r() * nCat)}` }, tags: [pick(WORDS), pick(WORDS)], image: img(imageIds[i % imageIds.length]),
      }))
      const settings = { _id: 'siteSettings', _type: 'siteSettings', siteName: loc('Bench site'),
        navigation: Array.from({ length: Math.min(6, nPage) }, (_, i) => ({ _type: 'navItem', _key: key(), label: loc(`Nav ${i}`), page: { _type: 'reference', _ref: `page-${i}` } })) }
      for (const list of [cats, authors, posts, pages, products, [settings]]) for (const d of list) docs.push(d) // a spread of 100k+ arguments overflows the stack
      // ~5 % of posts have an unpublished draft (the Studio and drafts perspective see them).
      const drafts = posts.filter((_, i) => i % 20 === 7).map((p) => ({ ...p, _id: `drafts.${p._id}`, excerpt: `${p.excerpt} (edited)` }))
      return { docs, drafts }
    },
  }
}

async function makeImage(i: number): Promise<Uint8Array> {
  // Noise + gradient so encoders do real work (a flat colour compresses unrealistically well).
  const w = 1600, h = 1000
  const px = Buffer.alloc(w * h * 3)
  const r = rng(1000 + i)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3
    px[o] = (x * 255 / w + i * 37) & 255; px[o + 1] = (y * 255 / h + i * 11) & 255; px[o + 2] = Math.floor(r() * 64) + ((x + y + i * 7) & 127)
  }
  return new Uint8Array(await sharp(px, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 82 }).toBuffer())
}

// ---------------------------------------------------------------- generation through the app
export async function generate(opts: { size: number; out: string; quiet?: boolean }): Promise<BenchInfo> {
  const t0 = performance.now()
  const dir = resolve(opts.out)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const prevEnv = { ...process.env }
  const { loadConfig } = await import('../src/config.ts')
  const { App } = await import('../src/server/context.ts')
  const { resolveAccess } = await import('../src/auth/permissions.ts')
  const { hashPassword } = await import('../src/auth/password.ts')
  const { AGENT_DEFAULT_PERMISSIONS } = await import('../src/auth/permissions.ts')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://127.0.0.1' }))
  const email = 'bench@example.com'
  const owner = app.admin.userByEmail(email) ?? app.admin.createUser({ email, name: 'Bench', passwordHash: await hashPassword(BENCH_PASSWORD), isInstanceAdmin: true, status: 'active' })
  // Version 2: posts have URLs (`/blog/{slug}`, `/de/blog/{slug}`, the archive `/blog`) on one site, for the sitemap scenarios.
  // Version 3 (0.99, TES-557): the feeds module is on and posts have a feed, for the feed scenarios.
  // Version 4 (0.100, TES-656): a custom feed of every post (up to 10,000) as XML, JSON and CSV, for feed.custom.
  const created = app.admin.createProject({ name: 'Bench', ownerId: owner.id, settings: {
    i18n: { languages: BENCH_LOCALES, defaultLanguage: 'en', permalinks: { post: { pattern: '/blog/{slug}', archive: true } } },
    sites: [{ id: 'main', name: 'Bench', url: 'https://bench.example' }],
    feeds: { types: { post: { enabled: true } }, custom: { 'posts-export': { type: 'post', limit: 10_000, fields: [
      { name: 'id', path: '_id' }, { name: 'title', path: 'title' }, { name: 'url', path: '_url' }, { name: 'published', path: '_published' }, { name: 'author', path: 'author->name' },
      { name: 'categories', path: 'categories[]->title' }, { name: 'tags', path: 'tags[]' }, { name: 'image', path: 'mainImage' }, { name: 'excerpt', path: 'excerpt' },
    ] } } },
  } as any })
  const { setInstanceModules } = await import('../src/modules.ts')
  setInstanceModules(app, { feeds: true })
  const project = app.project(created.id)
  const ds = app.dataset(project)
  const ctx = { project, ds, access: resolveAccess({ kind: 'user', user: owner }, project.id, () => 'owner') }
  app.schemas.save(project.id, BENCH_SCHEMA, { author: owner.id, force: true, via: 'code' })

  const images: string[] = []
  for (let i = 0; i < 24; i++) {
    const up = await app.uploadAsset(ctx as any, await makeImage(i), { kind: 'image', filename: `bench-${i}.jpg`, altText: `Bench image ${i}` })
    images.push(String(up.document._id))
  }
  const files = images.map((id) => String((app.store.load(ds).get(id) as any).url).split('/').pop()!)

  const content = makeContent(opts.size)
  const { docs, drafts } = content.build(images)
  const BATCH = 500
  const all = [...docs, ...drafts]
  for (let i = 0; i < all.length; i += BATCH) {
    const mutations = all.slice(i, i + BATCH).map((d) => ({ createOrReplace: d }))
    app.content.mutate(ctx as any, mutations as any, { strict: false })
    if (!opts.quiet && (i / BATCH) % 10 === 0) process.stdout.write(`\r  generating ${opts.size}: ${Math.min(i + BATCH, all.length)}/${all.length}`)
  }
  if (!opts.quiet) process.stdout.write('\n')

  const mk = (label: string, permissions: any[], extra: Record<string, unknown> = {}) => app.admin.createToken({ projectId: project.id, label, permissions, createdBy: owner.id, ...extra }).secret
  const tokens = {
    admin: mk('bench-admin', ['admin']),
    read: mk('bench-read', ['content:read']),
    agent: mk('bench-agent', AGENT_DEFAULT_PERMISSIONS as any),
    scoped: mk('bench-scoped', ['content:read', 'content:write']),
  }
  const n = content.counts
  const info: BenchInfo = {
    version: GENERATOR_VERSION, size: opts.size, dir, projectId: project.id, dataset: ds.name, tokens,
    user: { email, password: BENCH_PASSWORD },
    samples: {
      postSlugs: Array.from({ length: Math.min(n.post, 200) }, (_, i) => `post-${Math.floor(i * n.post / Math.min(n.post, 200))}`),
      pageSlugs: Array.from({ length: Math.min(n.page, 50) }, (_, i) => `page-${i}`),
      postIds: Array.from({ length: Math.min(n.post, 500) }, (_, i) => `post-${Math.floor(i * n.post / Math.min(n.post, 500))}`),
      productIds: Array.from({ length: Math.min(n.product, 200) }, (_, i) => `product-${i}`),
      images: files, words: WORDS,
    },
    counts: { ...n, image: images.length, drafts: drafts.length, total: all.length + images.length },
    generatedMs: Math.round(performance.now() - t0),
  }
  writeFileSync(join(dir, 'bench.json'), JSON.stringify(info, null, 2))
  void app.plugins.dispose?.()
  process.env = prevEnv
  return info
}

export function infoPath(dir: string) { return join(dir, 'bench.json') }

/** Reuse a generated dir when it exists and matches the generator version; otherwise generate it. */
export async function ensureGenerated(size: number, root: string): Promise<BenchInfo> {
  const dir = resolve(root, `sqlite-${size}`)
  const p = infoPath(dir)
  if (existsSync(p)) {
    const info = JSON.parse(readFileSync(p, 'utf8')) as BenchInfo
    if (info.version === GENERATOR_VERSION) return info
  }
  return generate({ size, out: dir })
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { size: { type: 'string', default: '1000' }, out: { type: 'string' } } })
  const size = Number(values.size)
  const info = await generate({ size, out: values.out ?? `.bench/data/sqlite-${size}` })
  console.log(JSON.stringify({ dir: info.dir, counts: info.counts, generatedMs: info.generatedMs }, null, 2))
  process.exit(0)
}
