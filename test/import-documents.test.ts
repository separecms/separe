// TES-517 C13: one archive format. The dataset export with a selection (ids, a GROQ-lite query, types, direct
// references) and the import of an archive's documents into one dataset through the write pipeline (plan, conflicts,
// drafts or published, media through the upload path): HTTP, MCP and the CLI, between projects and instances.
import '../src/cli/local-server.ts' // TES-818: the data commands (sdk/cli/dataops.ts) run locally through it
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { createHttpApp } from '../src/server/http.ts'
import { handleMcp } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { readArchive } from '../src/dataops/archive.ts'
import { createTarGz } from '../src/dataops/tar.ts'
import { dataopsCli } from '../sdk/cli/dataops.ts'
import { SepareError } from '../src/lib/errors.ts'
import type { App } from '../src/server/context.ts'
import { hostedApp, png, tmp } from './dataops-helpers.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const SCHEMA = {
  types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true } }, { name: 'photo', type: 'image' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }] },
    {
      name: 'post', type: 'document', fields: [
        { name: 'title', type: 'string', validation: { required: true } },
        { name: 'section', type: 'string' },
        { name: 'author', type: 'reference', to: [{ type: 'author' }] },
        { name: 'lead', type: 'reference', weak: true, to: [{ type: 'lead' }] },
        { name: 'mainImage', type: 'image' },
        { name: 'gallery', type: 'array', of: [{ type: 'image' }] },
        { name: 'attachment', type: 'file' },
        { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] },
      ],
    },
  ],
}
const POST_ONLY = { types: [SCHEMA.types[2]].map((t) => ({ ...t, fields: t.fields.filter((f) => f.name !== 'author' && f.name !== 'lead') })) }
const img = (ref: string, extra: Record<string, unknown> = {}) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref }, ...extra })

async function source(app: App) {
  const project = app.admin.createProject({ name: 'Source', datasets: [{ name: 'production', visibility: 'public' }] })
  app.schemas.save(project.id, SCHEMA as never, { via: 'code', author: 'test', force: true })
  const ds = app.dataset(project, 'production')
  const ctx = systemCtx(app, project, ds, 'test')
  const red = String((await app.uploadAsset(ctx, await png('#cc3366'), { kind: 'image', filename: 'red.png' })).document._id)
  const green = String((await app.uploadAsset(ctx, await png('#33cc66', 10, 10), { kind: 'image', filename: 'green.png' })).document._id)
  const blue = String((await app.uploadAsset(ctx, await png('#3366cc', 12, 9), { kind: 'image', filename: 'blue.png' })).document._id)
  const pdf = String((await app.uploadAsset(ctx, new TextEncoder().encode('%PDF-1.4\n% import test\n'), { kind: 'file', filename: 'brief.pdf' })).document._id)
  const other = String((await app.uploadAsset(ctx, await png('#999999', 5, 5), { kind: 'image', filename: 'unused.png' })).document._id)
  app.content.mutate(ctx, [
    { patch: { id: red, set: { altText: 'A red square', title: 'Red', tags: ['colour', 'test'], creditLine: 'Jan', hotspot: { x: 0.25, y: 0.75, width: 0.5, height: 0.5 } } } },
    { createOrReplace: { _id: 'author-1', _type: 'author', name: 'Ada', photo: img(green) } },
    { createOrReplace: { _id: 'lead-1', _type: 'lead', name: 'Private lead' } },
    { createOrReplace: {
      _id: 'post-1', _type: 'post', title: 'First', section: 'news', author: { _type: 'reference', _ref: 'author-1' }, lead: { _type: 'reference', _ref: 'lead-1', _weak: true },
      mainImage: img(red, { hotspot: { x: 0.4, y: 0.4, width: 1, height: 1 } }), gallery: [{ ...img(green), _key: 'g1' }, { ...img(red), _key: 'g2' }],
      attachment: { _type: 'file', asset: { _type: 'reference', _ref: pdf } },
      body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'Hello', marks: [] }] }, { ...img(blue), _key: 'i1' }],
    } },
    { createOrReplace: { _id: 'drafts.post-1', _type: 'post', title: 'First (draft)', section: 'news', author: { _type: 'reference', _ref: 'author-1' }, mainImage: img(red), gallery: [{ ...img(green), _key: 'g1' }],
      body: [{ ...img(blue), _key: 'i1' }], attachment: { _type: 'file', asset: { _type: 'reference', _ref: pdf } } } },
    { createOrReplace: { _id: 'post-2', _type: 'post', title: 'Second', section: 'sport', mainImage: img(other) } },
  ])
  return { project, ds, ctx, red, green, blue, pdf, other }
}

function target(app: App, name: string, schema: unknown = SCHEMA) {
  const project = app.admin.createProject({ name, datasets: [{ name: 'production', visibility: 'public' }] })
  app.schemas.save(project.id, schema as never, { via: 'code', author: 'test', force: true })
  return { project, ds: app.dataset(project, 'production') }
}

function client(app: App) {
  const http = createHttpApp(app)
  return (method: string, path: string, token: string | null, body?: unknown, raw?: Uint8Array) => http.request(`http://cms.test${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(raw ? { 'content-type': 'application/gzip' } : body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: raw ? raw as BodyInit : body !== undefined ? JSON.stringify(body) : undefined,
  })
}
const tokenOf = (app: App, pid: string, permissions: string[], extra: Record<string, unknown> = {}) => app.admin.createToken({ projectId: pid, label: permissions.join(','), permissions: permissions as never, ...extra }).secret
const bytesOf = async (res: Response) => new Uint8Array(await res.arrayBuffer())
/** The document ids of an archive (data.ndjson). */
async function idsIn(bytes: Uint8Array): Promise<string[]> {
  const a = await readArchive(Readable.from([Buffer.from(bytes)]))
  try { return [...a.datasets.values()][0].map((d) => d._id).sort() } finally { a.cleanup() }
}
/** A hand-made Separe dataset archive (to test damaged or odd archives). */
async function archiveOf(entries: Record<string, string | Buffer>): Promise<Uint8Array> {
  const { tar, stream, close } = createTarGz()
  const parts: Buffer[] = []
  stream.on('data', (c: Buffer) => parts.push(c))
  const ended = new Promise((r) => stream.on('end', r))
  for (const [name, data] of Object.entries(entries)) await tar.addBuffer(name, data)
  await close()
  await ended
  return new Uint8Array(Buffer.concat(parts))
}

describe('the dataset export with a selection, and its import into a dataset', () => {
  test('round trip between two instances: images, PT inline image, gallery, file, metadata, references, dedupe, conflicts', async () => {
    const a = hostedApp(mk('imp-a'))
    const src = await source(a)
    const call = client(a)
    const reader = tokenOf(a, src.project.id, ['content:read'])
    const res = await call('GET', `/v1/projects/${src.project.id}/export?dataset=production&ids=post-1&references=direct`, reader)
    assert.equal(res.status, 200, await res.clone().text())
    assert.match(res.headers.get('content-disposition')!, /attachment; filename=".*-production-.*\.tar\.gz"/)
    const archive = await bytesOf(res)
    // Both versions of post-1, author-1 (references: direct), the four files they use; not the private lead, not post-2's image.
    assert.deepEqual(await idsIn(archive), ['author-1', 'drafts.post-1', 'post-1', src.blue, src.green, src.pdf, src.red].sort())
    const pub = await bytesOf(await call('GET', `/v1/projects/${src.project.id}/export?dataset=production&ids=post-1&drafts=0`, reader))
    assert.deepEqual(await idsIn(pub), ['post-1', src.blue, src.green, src.pdf, src.red].sort())

    // ---- another instance
    const b = hostedApp(mk('imp-b'))
    const dst = target(b, 'Target')
    const bcall = client(b)
    const writer = tokenOf(b, dst.project.id, ['content:read', 'content:write', 'assets:write'])
    const imp = (q: string, token = writer, raw = archive) => bcall('POST', `/p/${dst.project.id}/v1/import/production${q}`, token, undefined, raw)
    const dry = await (await imp('?dryRun=1')).json() as any
    assert.equal(dry.dryRun, true)
    assert.deepEqual(dry.source, { projectId: src.project.id, dataset: 'production' })
    assert.equal(b.store.load(dst.ds).size, 0, 'a dry run writes nothing')
    assert.deepEqual(dry.counts, { create: 6, update: 0, unchanged: 0, skip: 0, error: 0 }, JSON.stringify(dry.items))
    assert.ok(dry.items.filter((i: any) => i.kind === 'asset').every((i: any) => i.existing === false))
    assert.deepEqual(dry.missingReferences, [], 'the weak reference to the private lead is not a missing reference')
    assert.ok(!dry.items.some((i: any) => i.issues?.some((x: any) => x.code === 'asset_missing')), 'assets the import uploads count as present')
    assert.ok(!dry.items.find((i: any) => i.id === 'post-1').issues?.some((x: any) => x.code === 'alt_text_missing' && x.path === 'mainImage'), 'the alt text comes with the file')

    const done = await imp('')
    assert.equal(done.status, 201, await done.clone().text())
    assert.equal(((await done.json()) as any).counts.create, 6)
    const raw = () => b.store.load(dst.ds)
    const post = raw().get('drafts.post-1')!
    assert.equal(post.title, 'First (draft)', 'the draft wins over the published version')
    assert.equal((post.author as any)._ref, 'author-1')
    assert.equal(raw().get('drafts.author-1')!.name, 'Ada')
    assert.ok(!raw().has('post-1'), 'imported as drafts by default')
    for (const id of [src.red, src.green, src.blue, src.pdf]) assert.ok(raw().has(id), id)
    const redHere = raw().get(src.red)!
    assert.equal(redHere.altText, 'A red square')
    assert.deepEqual(redHere.tags, ['colour', 'test'])
    assert.equal(redHere.creditLine, 'Jan')
    assert.deepEqual(redHere.hotspot, { x: 0.25, y: 0.75, width: 0.5, height: 0.5 })
    assert.ok(b.blobs.exists(b.blobKey(dst.project.id, String(redHere.path))), 'the file is stored')
    assert.equal(((post.body as any[])[0]).asset._ref, src.blue, 'PT inline image')
    assert.equal(((post.gallery as any[])[0]).asset._ref, src.green, 'gallery')
    assert.equal(b.store.history(dst.ds, 'drafts.post-1', 10).length, 1, 'one history entry per document')

    // ---- re-import: everything is unchanged, files deduplicate
    const again = await (await imp('?dryRun=1')).json() as any
    assert.deepEqual(again.counts, { create: 0, update: 0, unchanged: 6, skip: 0, error: 0 }, JSON.stringify(again.items))

    // ---- conflicts: the target changed
    b.content.mutate({ project: dst.project, ds: dst.ds, access: resolveAccess({ kind: 'token', token: b.admin.createToken({ projectId: dst.project.id, label: 'x', permissions: ['admin'] }).token }, dst.project.id, () => undefined) },
      [{ patch: { id: 'drafts.post-1', set: { title: 'Edited here' } } }, { patch: { id: src.red, set: { altText: 'Kept alt' } } }])
    const skip = await (await imp('?conflict=skip')).json() as any
    assert.equal(skip.items.find((i: any) => i.id === 'post-1').status, 'skip')
    assert.equal(raw().get('drafts.post-1')!.title, 'Edited here')
    assert.equal(raw().get(src.red)!.altText, 'Kept alt', 'skip keeps the metadata of existing assets')
    const over = await (await imp('?conflict=overwrite')).json() as any
    assert.equal(over.items.find((i: any) => i.id === 'post-1').status, 'update')
    assert.equal(raw().get('drafts.post-1')!.title, 'First (draft)')
    assert.equal(raw().get(src.red)!.altText, 'A red square', 'overwrite restores the metadata from the archive')
    const fresh = await (await imp('?conflict=newIds')).json() as any
    const newPost = fresh.items.find((i: any) => i.id === 'post-1').targetId
    const newAuthor = fresh.items.find((i: any) => i.id === 'author-1').targetId
    assert.notEqual(newPost, 'post-1')
    assert.equal((raw().get(`drafts.${newPost}`)!.author as any)._ref, newAuthor, 'references between imported items follow the new ids')
    assert.equal(((raw().get(`drafts.${newPost}`)!.mainImage as any).asset._ref), src.red, 'assets keep their content ids')
  })

  test('selections: query, types, POST with a body, assets by id, errors; access rules of every export', async () => {
    const a = hostedApp(mk('imp-sel'))
    const src = await source(a)
    const call = client(a)
    const pid = src.project.id
    const reader = tokenOf(a, pid, ['content:read'])
    const exp = (q: string, token: string | null = reader) => call('GET', `/v1/projects/${pid}/export?dataset=production&${q}`, token)
    const q = encodeURIComponent('*[_type == "post" && section == "sport"]')
    assert.deepEqual(await idsIn(await bytesOf(await exp(`query=${q}`))), ['post-2', src.other].sort(), 'a query selects; only the media its documents use')
    assert.deepEqual(await idsIn(await bytesOf(await exp(`query=${encodeURIComponent('*[_type == "post"]._id')}&types=post`))), ['drafts.post-1', 'post-1', 'post-2', src.blue, src.green, src.other, src.pdf, src.red].sort(), 'a query of ids')
    assert.deepEqual(await idsIn(await bytesOf(await exp(`ids=${src.pdf}`))), [src.pdf], 'an asset by id')
    // POST takes the same options as a JSON body (for long id lists).
    const posted = await call('POST', `/v1/projects/${pid}/export`, reader, { dataset: 'production', ids: ['author-1'], drafts: false })
    assert.equal(posted.status, 200, await posted.clone().text())
    assert.deepEqual(await idsIn(await bytesOf(posted)), ['author-1', src.green].sort())
    // Errors.
    assert.equal((await exp('ids=nope')).status, 404)
    assert.equal(((await (await exp('ids=nope')).json()) as any).error.code, 'not_found')
    assert.equal((await exp('references=direct')).status, 400, 'references needs a selection')
    assert.equal((await exp('ids=post-1&references=all')).status, 400)
    assert.equal(((await (await exp(`query=${encodeURIComponent('*[')}`)).json()) as any).error.code, 'query_parse_error')
    const admin = tokenOf(a, pid, ['admin'])
    assert.equal((await call('GET', `/v1/projects/${pid}/export?ids=post-1`, admin)).status, 400, 'a selection needs one dataset')
    // Access: a private type never leaves for a token without the grant; a type scope narrows a query.
    assert.equal((await exp('ids=lead-1')).status, 404)
    assert.deepEqual(await idsIn(await bytesOf(await exp('ids=lead-1', tokenOf(a, pid, ['content:read'], { types: { read: ['*', 'lead'] } })))), ['lead-1'])
    assert.ok(!(await idsIn(await bytesOf(await exp('ids=post-1&references=direct')))).includes('lead-1'))
    assert.equal((await exp('ids=post-1', null)).status, 401)
    assert.equal((await exp('ids=post-1', tokenOf(a, pid, ['content:create']))).status, 403, 'a write-only token cannot export')
    // Exported without files: an asset the target already has is used; a missing one is an error item.
    const noFiles = await bytesOf(await exp('ids=author-1&assets=0'))
    const dst = target(a, 'No files')
    const tok = tokenOf(a, dst.project.id, ['content:read', 'content:write', 'assets:write'])
    const plan = await (await call('POST', `/p/${dst.project.id}/v1/import/production?dryRun=1`, tok, undefined, noFiles)).json() as any
    assert.equal(plan.items.find((i: any) => i.id === src.green).status, 'error')
    assert.match(plan.items.find((i: any) => i.id === src.green).message, /not in the archive/)
    await a.uploadAsset(systemCtx(a, dst.project, dst.ds, 'test'), await png('#33cc66', 10, 10), { kind: 'image', filename: 'green.png' })
    const plan2 = await (await call('POST', `/p/${dst.project.id}/v1/import/production?dryRun=1`, tok, undefined, noFiles)).json() as any
    assert.equal(plan2.items.find((i: any) => i.id === src.green).existing, true, JSON.stringify(plan2.items))
    assert.equal(plan2.counts.error, 0)
  })

  test('published imports, schema mismatch, missing references, resize settings change asset ids', async () => {
    const a = hostedApp(mk('imp-c'))
    const src = await source(a)
    const call = client(a)
    const admin = tokenOf(a, src.project.id, ['admin'])
    const exp = async (q: string) => bytesOf(await call('GET', `/v1/projects/${src.project.id}/export?dataset=production&${q}`, admin))
    const file = await exp('ids=post-1&drafts=0')
    const dst = target(a, 'Published target')
    const pub = tokenOf(a, dst.project.id, ['content:read', 'content:write', 'content:publish', 'assets:write'])
    const imp = (pid: string, q: string, token: string, raw: Uint8Array) => call('POST', `/p/${pid}/v1/import/production${q}`, token, undefined, raw)
    const r1 = await (await imp(dst.project.id, '?as=published&dryRun=1', pub, file)).json() as any
    assert.deepEqual(r1.missingReferences, [{ from: 'post-1', to: 'author-1', asset: false }])
    const item = r1.items.find((i: any) => i.id === 'post-1')
    assert.equal(item.status, 'error')
    assert.equal(item.reason, 'validation_failed')
    const r2 = await (await imp(dst.project.id, '', pub, file)).json() as any
    assert.equal(r2.items.find((i: any) => i.id === 'post-1').status, 'create', 'a draft may be incomplete')
    const authorFile = await exp('ids=author-1')
    const r3 = await imp(dst.project.id, '?as=published', pub, authorFile)
    assert.equal(r3.status, 201, await r3.clone().text())
    assert.equal(a.store.load(dst.ds).get('author-1')!.name, 'Ada')
    const denied = await imp(dst.project.id, '?as=published', tokenOf(a, dst.project.id, ['content:read', 'content:write', 'assets:write']), authorFile)
    assert.equal(denied.status, 403)

    const other = target(a, 'Posts only', POST_ONLY)
    const tok = tokenOf(a, other.project.id, ['content:read', 'content:write', 'assets:write'])
    const r4 = await (await imp(other.project.id, '?dryRun=1', tok, await exp('ids=post-1&references=direct'))).json() as any
    const author = r4.items.find((i: any) => i.id === 'author-1')
    assert.equal(author.reason, 'unknown_type')
    assert.ok(r4.warnings.some((w: string) => w.includes('"author"')))

    // The target's media settings apply: resize on upload re-encodes the big image, so its id changes.
    const big = target(a, 'Resizing target')
    a.admin.updateProject(big.project.id, { settings: { ...a.project(big.project.id).settings, media: { upload: { resize: true, maxDimension: 64 } } } as never })
    const huge = String((await a.uploadAsset(src.ctx, await png('#123456', 300, 200), { kind: 'image', filename: 'huge.png' })).document._id)
    a.content.mutate(src.ctx, [{ createOrReplace: { _id: 'post-big', _type: 'post', title: 'Big', mainImage: img(huge) } }])
    const r5 = await (await imp(big.project.id, '', tokenOf(a, big.project.id, ['content:read', 'content:write', 'assets:write']), await exp('ids=post-big'))).json() as any
    const asset = r5.items.find((i: any) => i.kind === 'asset')
    assert.match(asset.targetId, /-64x43-png$/)
    assert.equal((a.store.load(big.ds).get('drafts.post-big')!.mainImage as any).asset._ref, asset.targetId)
  })

  test('import denials, bad and damaged archives, type scopes', async () => {
    const a = hostedApp(mk('imp-d'))
    const src = await source(a)
    const call = client(a)
    const pid = src.project.id
    const reader = tokenOf(a, pid, ['content:read'])
    const file = await bytesOf(await call('GET', `/v1/projects/${pid}/export?dataset=production&ids=post-1`, reader))
    const imp = (token: string | null, q = '', raw: Uint8Array = file) => call('POST', `/p/${pid}/v1/import/production${q}`, token, undefined, raw)
    assert.equal((await imp(null)).status, 401)
    assert.equal((await imp(reader)).status, 403, 'content:write needed')
    const noAssets = await imp(tokenOf(a, pid, ['content:read', 'content:write']))
    assert.equal(noAssets.status, 403)
    assert.match(await noAssets.text(), /assets:write/)
    const writer = tokenOf(a, pid, ['content:read', 'content:write', 'assets:write'])
    assert.equal((await imp(writer, '?conflict=everything')).status, 400)
    const notArchive = await imp(writer, '', new TextEncoder().encode('{not json'))
    assert.equal(notArchive.status, 400)
    // A file that does not match its content hash.
    const damaged = await archiveOf({
      'manifest.json': JSON.stringify({ format: 'separe-export', version: 1, kind: 'dataset', projectId: 'elsewhere', projectName: 'X', createdAt: new Date().toISOString(), mode: 'sqlite', schemaVersion: 1, datasets: [{ name: 'production', visibility: 'public', documents: 0, drafts: 0, path: 'data.ndjson' }], assets: [], missingAssets: [] }),
      'data.ndjson': JSON.stringify({ _id: 'x-1', _type: 'author', name: 'X' }) + '\n',
      [`assets/images/${'a'.repeat(40)}-8x6-png.png`]: Buffer.from('not the same bytes'),
    })
    const bad = await imp(writer, '?dryRun=1', damaged)
    assert.equal(bad.status, 422)
    assert.equal(((await bad.json()) as any).error.code, 'corrupt_asset')
    // A writer limited to authors cannot write posts.
    const authorsOnly = tokenOf(a, pid, ['content:read', 'content:write', 'assets:write'], { types: { read: ['*'], write: ['author'] } })
    const scoped = await (await imp(authorsOnly, '?dryRun=1')).json() as any
    assert.equal(scoped.items.find((i: any) => i.id === 'post-1').reason, 'type_not_allowed')
  })

  test('TES-349: a failed import deletes the assets it uploaded, not the ones that were already there', async () => {
    const a = hostedApp(mk('imp-g'))
    const src = await source(a)
    const call = client(a)
    const archive = await bytesOf(await call('GET', `/v1/projects/${src.project.id}/export?dataset=production&ids=post-1&references=direct`, tokenOf(a, src.project.id, ['content:read'])))
    const dst = target(a, 'Failing target')
    const kept = String((await a.uploadAsset(systemCtx(a, dst.project, dst.ds, 'test'), await png('#3366cc', 12, 9), { kind: 'image', filename: 'blue.png' })).document._id)
    assert.equal(kept, src.blue)
    const tok = tokenOf(a, dst.project.id, ['content:read', 'content:write', 'assets:write'])
    const mutate = a.content.mutate
    a.content.mutate = function (this: typeof a.content, c, m, o) {
      if (!o?.dryRun) throw new SepareError(409, 'conflict', 'Simulated write failure')
      return mutate.call(this, c, m, o)
    }
    try {
      const res = await call('POST', `/p/${dst.project.id}/v1/import/production`, tok, undefined, archive)
      assert.equal(res.status, 409, await res.clone().text())
    } finally { a.content.mutate = mutate }
    assert.deepEqual([...a.store.load(dst.ds).values()].map((d) => d._id), [kept], 'only the asset that was there before')
  })

  test('MCP: export_dataset with a selection and archive: true, import_archive (dry run, confirm); the CLI', async () => {
    const a = hostedApp(mk('imp-f'))
    const http = createHttpApp(a)
    const src = await source(a)
    const dst = target(a, 'MCP target')
    const acc = (pid: string, permissions: string[]) => resolveAccess({ kind: 'token', token: a.admin.createToken({ projectId: pid, label: 't', permissions: permissions as never }).token }, pid, () => undefined)
    const tool = async (access: ReturnType<typeof acc>, name: string, args: unknown) => {
      const r = await handleMcp(a, access, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { toolsets: 'all' }) as any
      return { error: !!r.json.result.isError, data: JSON.parse(r.json.result.content[0].text) }
    }
    const names = async (access: ReturnType<typeof acc>) => ((await handleMcp(a, access, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolsets: 'all' })) as any).json.result.tools.map((t: any) => t.name)
    const readerNames = await names(acc(src.project.id, ['content:read']))
    assert.ok(readerNames.includes('export_dataset'))
    assert.ok(!readerNames.includes('import_archive'), 'importing needs content:write')
    for (const gone of ['export_items', 'import_items', 'import_documents']) assert.ok(!readerNames.includes(gone), gone)
    const ex = await tool(acc(src.project.id, ['content:read']), 'export_dataset', { ids: ['post-1'], references: 'direct', archive: true })
    assert.equal(ex.error, false, JSON.stringify(ex.data).slice(0, 300))
    assert.deepEqual([ex.data.documents, ex.data.drafts, ex.data.assets], [3, 1, 4])
    assert.match(ex.data.downloadUrl, /ids=post-1&references=direct/)
    const writer = acc(dst.project.id, ['content:read', 'content:write', 'assets:write'])
    // 0.121 (CON-4): no dryRun is a real import, and a real import needs confirm: true.
    assert.equal((await tool(writer, 'import_archive', { base64: ex.data.base64 })).data.error.code, 'confirmation_required')
    const dry = await tool(writer, 'import_archive', { base64: ex.data.base64, dryRun: true })
    assert.equal(dry.data.dryRun, true)
    assert.equal(a.store.load(dst.ds).size, 0)
    const real = await tool(writer, 'import_archive', { base64: ex.data.base64, confirm: true })
    assert.equal(real.data.counts.create, 6, JSON.stringify(real.data.items))
    const over = await tool(writer, 'import_archive', { base64: ex.data.base64, conflict: 'overwrite' })
    assert.equal(over.error, true)
    assert.equal(over.data.error.code, 'confirmation_required')
    assert.equal((await tool(writer, 'import_archive', { base64: ex.data.base64, conflict: 'overwrite', confirm: true })).error, false)
    assert.equal((await tool(writer, 'import_archive', { base64: Buffer.from('nope').toString('base64'), dryRun: true })).data.error.code, 'invalid_archive')

    // CLI over HTTP: export a selection to a file, import it into another project through the write pipeline.
    const prev = globalThis.fetch
    globalThis.fetch = ((url: string, init?: RequestInit) => http.request(url, init)) as typeof fetch
    const lines: string[] = []
    const log = console.log, err = console.error
    console.log = (...x: unknown[]) => { lines.push(x.join(' ')) }
    console.error = (...x: unknown[]) => { lines.push(x.join(' ')) }
    try {
      const out = `${mk('imp-cli')}/authors.tar.gz`
      const srcTok = tokenOf(a, src.project.id, ['content:read'])
      assert.equal(await dataopsCli('dataset', ['export', 'production', '--ids', 'author-1', '--out', out, '--url', 'http://cms.test', '--project', src.project.id, '--token', srcTok]), 0, lines.join('\n'))
      const cliTarget = target(a, 'CLI target')
      const tok = tokenOf(a, cliTarget.project.id, ['content:read', 'content:write', 'content:publish', 'assets:write'])
      const remote = ['--url', 'http://cms.test', '--project', cliTarget.project.id, '--token', tok, '--dataset', 'production']
      assert.equal(await dataopsCli('dataset', ['import', out, '--conflict', 'skip', '--dry-run', ...remote]), 0, lines.join('\n'))
      assert.match(lines.at(-1)!, /Dry run/)
      assert.equal(a.store.load(cliTarget.ds).size, 0)
      assert.equal(await dataopsCli('dataset', ['import', out, '--conflict', 'skip', '--as', 'published', ...remote]), 0, lines.join('\n'))
      assert.equal(a.store.load(cliTarget.ds).get('author-1')!.name, 'Ada')
      assert.equal(await dataopsCli('dataset', ['export', '--ids', 'author-1', '--url', 'http://cms.test', '--project', src.project.id, '--token', srcTok]), 1, 'a selection names its dataset')
    } finally { globalThis.fetch = prev; console.log = log; console.error = err }
  })
})
