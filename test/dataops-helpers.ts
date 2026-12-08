// Shared fixtures for the data-ops tests: hosted/file apps with a small schema, documents and real image assets.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { systemCtx } from '../src/dataops/core.ts'
import type { Doc } from '../src/query/index.ts'

export const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), `separe-${prefix}-`))

export const SCHEMA = {
  types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true } }, { name: 'photo', type: 'image' }] },
    { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    {
      name: 'post', type: 'document', siteScoped: true, i18n: 'document', preview: { select: { title: 'title' } },
      fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'subtitle', type: 'string' },
        { name: 'slug', type: 'slug' },
        { name: 'author', type: 'reference', to: [{ type: 'author' }] },
        { name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] },
        { name: 'mainImage', type: 'image' },
        { name: 'attachment', type: 'file' },
        { name: 'body', type: 'array', of: [{ type: 'block' }] },
        { name: 'views', type: 'number' },
      ],
    },
  ],
}

export function hostedApp(dir = tmp('dataops'), publicUrl = 'http://cms.test') {
  return new App(loadConfig({ dataDir: dir, publicUrl }))
}

export async function png(color: string, w = 8, h = 6): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer())
}

/** Creates a project with schema, two datasets, an image, an author, two posts (one with a draft) and WS-C/G style system fields. */
export async function seedProject(app: App, opts: { id?: string; name?: string } = {}) {
  const project = app.admin.createProject({
    id: opts.id, name: opts.name ?? 'Data ops test',
    settings: {
      i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en', fallbacks: { sk: ['en'] } }, preview: { url: 'https://site.test/preview?p={path}', secret: 'super-secret' },
      sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }, { id: 'blog', name: 'Blog', url: 'https://blog.test' }],
    } as never,
    datasets: [{ name: 'production', visibility: 'public' }, { name: 'staging', visibility: 'private' }],
  })
  app.schemas.save(project.id, SCHEMA as never, { via: 'code', author: 'test', force: true })
  const ds = app.dataset(project, 'production')
  const ctx = systemCtx(app, project, ds, 'test')
  const img = await app.uploadAsset(ctx, await png('#cc3366'), { kind: 'image', filename: 'red.png', altText: 'Red' })
  const img2 = await app.uploadAsset(ctx, await png('#33cc66', 10, 10), { kind: 'image', filename: 'green.png' })
  const imageId = String(img.document._id)
  app.content.mutate(ctx, [
    { createOrReplace: { _id: 'author-1', _type: 'author', name: 'Ada', photo: { _type: 'image', asset: { _type: 'reference', _ref: String(img2.document._id) } } } },
    { createOrReplace: { _id: 'cat-1', _type: 'category', title: 'News' } },
    {
      createOrReplace: {
        _id: 'post-1', _type: 'post', title: 'First', slug: { _type: 'slug', current: 'first' }, author: { _type: 'reference', _ref: 'author-1' },
        categories: [{ _type: 'reference', _ref: 'cat-1', _key: 'k1' }], mainImage: { _type: 'image', asset: { _type: 'reference', _ref: imageId }, hotspot: { x: 0.5, y: 0.5, width: 1, height: 1 } },
        body: 'Hello **world**', views: 3,
        // Fields owned by other workstreams (WS-C sites/i18n, WS-G visibility, unknown fields) must survive untouched.
        _sites: ['main', 'blog'], _lang: 'en', extra: { nested: [{ _key: 'x1', _type: 'thing', _hidden: true, _visibleFrom: '2026-01-01T00:00:00.000Z', note: 'unknown field' }] },
      },
    },
    { createOrReplace: { _id: 'post-1-sk', _type: 'post', title: 'Prvý', _sites: ['main'], _lang: 'sk', _translationOf: 'post-1' } },
    { createOrReplace: { _id: 'post-2', _type: 'post', title: 'Second', author: { _type: 'reference', _ref: 'author-1' }, views: 1, _sites: ['main'], _lang: 'en' } },
    { createOrReplace: { _id: 'drafts.post-2', _type: 'post', title: 'Second (draft)', author: { _type: 'reference', _ref: 'author-1' }, _sites: ['main'], _lang: 'en' } },
    { createOrReplace: { _id: 'drafts.post-3', _type: 'post', title: 'Only a draft', _sites: ['blog'], _lang: 'en' } },
  ])
  const staging = app.dataset(project, 'staging')
  app.content.mutate(systemCtx(app, project, staging, 'test'), [{ createOrReplace: { _id: 'post-s', _type: 'post', title: 'Staging post', _sites: ['main'], _lang: 'en' } }])
  return { project: app.project(project.id), ds, ctx, imageId }
}

export const docsOf = (app: App, pid: string, ds: string): Doc[] =>
  [...app.store.load(app.dataset(app.project(pid), ds)).values()].sort((a, b) => (a._id < b._id ? -1 : 1))

export const withoutRev = (docs: Doc[]) => docs.map(({ _rev, ...d }) => d)

export async function* chunks(buf: Uint8Array, size = 7000): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < buf.byteLength; i += size) yield buf.subarray(i, i + size)
}

export async function collect(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const c of stream) parts.push(Buffer.from(c))
  return Buffer.concat(parts)
}
