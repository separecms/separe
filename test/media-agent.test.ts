// TES-542, TES-544, TES-545: the media library for agents. Bulk updates and deletes (HTTP and MCP) with their dry runs
// and denials; asset events on webhooks (one delivery per write or bulk call, filters, private files, signing); the
// versions of a file and restoring an earlier one (dry run, documents repointed, the chain kept in order). The review
// findings R1–R7: the agent policy, groups that ended, the chain on replace and delete, private files and their versions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { deliver } from '../src/webhooks/worker.ts'
import { signBody } from '../src/channels/transport.ts'
import { fileFollow } from '../src/media/follow.ts'

// The receiver below listens on 127.0.0.1; webhooks to private addresses need the explicit opt-in (TES-212).
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
const received: { headers: IncomingHttpHeaders; body: string }[] = []
const receiver = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(200).end('ok') })
})
await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
const hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`

const h = await securityHarness()
const { app, call, pid } = h
test.after(() => { receiver.close(); h.cleanup() })
const P = `/p/${pid}/v1`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }

ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
  { name: 'page', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
] } } }))
ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } }), 201)
const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const reader = await h.token(['content:read'])
const stagingOnly = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'], { datasets: ['staging'] })

const png = async (color: string, w = 40, hgt = 30) => new Uint8Array(await sharp({ create: { width: w, height: hgt, channels: 3, background: color } }).png().toBuffer())
const upload = async (bytes: Uint8Array, filename: string, token = writer) => ok(await call('POST', `${P}/assets/images/production?filename=${filename}`, { token, raw: bytes as BodyInit, headers: { 'content-type': 'image/png' } }), 201).document._id as string
const detail = async (id: string, token = writer) => ok(await call('GET', `${P}/assets/production/${id}?history=0`, { token }))
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  return { isError: !!res.isError, data: JSON.parse(res.content[0].text) }
}
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ownerCtx = (): Ctx => ({ project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') })

// Webhooks: every asset event, one filtered to a tag, one with private data, one with document events only.
const ASSET = ['asset.created', 'asset.updated', 'asset.replaced', 'asset.deleted']
// The create answer is { hook, secret }: the signing secret is shown once, next to the hook (not on it).
const hook = async (body: Record<string, unknown>) => { const r = ok(await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: hookUrl, dataset: 'production', ...body } }), 201); return { ...r.hook, secret: r.secret } as { id: string; secret: string } }
const hooks = {
  all: await hook({ name: 'assets', events: ASSET }),
  press: await hook({ name: 'press', events: ['asset.updated'], filter: '"press" in tags && delta::changedAny(tags)' }),
  priv: await hook({ name: 'private', events: ASSET, includePrivate: true }),
  docs: await hook({ name: 'docs', events: ['published', 'unpublished', 'deleted'] }),
}
const rows = () => app.admin.db.prepare('SELECT rowid AS n, webhook_id, operation, document_id, body FROM webhook_deliveries ORDER BY rowid').all() as { n: number; webhook_id: string; operation: string; document_id: string; body: string }[]
/** The deliveries since the call, per hook: `operation` and the asset ids of the body. */
function watch() {
  const last = rows().at(-1)?.n ?? 0
  return () => {
    const since = rows().filter((r) => r.n > last)
    const of = (id: string) => since.filter((r) => r.webhook_id === id).map((r) => ({ op: r.operation, ids: ((JSON.parse(r.body).assets ?? []) as { _id: string }[]).map((a) => a._id), body: JSON.parse(r.body) }))
    return { all: of(hooks.all.id), press: of(hooks.press.id), priv: of(hooks.priv.id), docs: of(hooks.docs.id) }
  }
}
const ops = (list: { op: string; ids: string[] }[]) => list.map((d) => `${d.op}:${d.ids.join(',')}`)

let red = '', green = '', blue = ''
test('asset events: upload, metadata edit, delete; hooks without asset events hear nothing', async () => {
  let seen = watch()
  red = await upload(await png('#f00'), 'red.png')
  let s = seen()
  assert.deepEqual(ops(s.all), [`asset.created:${red}`])
  assert.deepEqual([s.press, s.docs], [[], []])
  const body = s.all[0].body
  assert.equal(body._operation, 'asset.created')
  assert.equal(body.assets[0].originalFilename, 'red.png')
  assert.match(body.assets[0].url, /\/images\//)
  assert.deepEqual(body.assets[0].dimensions?.width, 40)

  seen = watch()
  ok(await call('PATCH', `${P}/assets/production/${red}`, { token: writer, body: { title: 'Red', tags: ['press'] } }))
  s = seen()
  assert.deepEqual(ops(s.all), [`asset.updated:${red}`])
  assert.deepEqual(s.all[0].body.assets[0].changed, ['tags', 'title'], 'the changed fields, never their values')
  assert.deepEqual(ops(s.press), [`asset.updated:${red}`], 'the filter sees the asset with before() and after()')

  seen = watch()
  ok(await call('PATCH', `${P}/assets/production/${red}`, { token: writer, body: { title: 'Red square' } }))
  s = seen()
  assert.deepEqual([ops(s.all), s.press], [[`asset.updated:${red}`], []], 'tags did not change: the filter leaves it out')

  seen = watch()
  ok(await call('PATCH', `${P}/assets/production/${red}?dryRun=1`, { token: writer, body: { title: 'Dry' } }))
  assert.deepEqual(seen().all, [], 'a dry run sends nothing')
})

test('asset events: delivery is signed like document events, with the asset in the headers', async () => {
  const row = rows().filter((r) => r.webhook_id === hooks.all.id).at(-1)!
  const due = app.admin.dueDeliveries(100).find((d) => d.id === (app.admin.db.prepare('SELECT id FROM webhook_deliveries WHERE rowid = ?').get(row.n) as { id: string }).id)!
  await deliver(app.admin, due, { allowPrivate: true })
  const got = received.at(-1)!
  assert.equal(got.headers['separe-operation'], 'asset.updated')
  assert.equal(got.headers['separe-document-id'], red)
  assert.equal(got.headers['separe-dataset'], 'production')
  const t = /t=(\d+)/.exec(String(got.headers['separe-signature']))![1]
  assert.equal(got.headers['separe-signature'], signBody(hooks.all.secret, got.body, Number(t)))
  assert.equal(JSON.parse(got.body)._operation, 'asset.updated')
})

test('webhook events: asset events are accepted, unknown ones refused', async () => {
  const bad = await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: hookUrl, dataset: 'production', events: ['asset.uploaded'] } })
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.message, /asset\.created/)
})

test('private files reach only hooks with private data', async () => {
  const seen = watch()
  const r = await app.uploadAsset(ownerCtx(), await png('#123456'), { kind: 'image', filename: 'secret.png', private: true })
  const id = String(r.document._id)
  assert.match(id, /^private-image-/)
  const s = seen()
  assert.deepEqual([s.all, ops(s.priv)], [[], [`asset.created:${id}`]])
  assert.equal(s.priv[0].body.assets[0].private, true)
  privateId = id
})
let privateId = ''

test('update_assets: dry run, set and clear credit, licence and source, add and remove tags (one delivery)', async () => {
  green = await upload(await png('#0f0'), 'green.png')
  blue = await upload(await png('#00f'), 'blue.png')
  // Dry run: the plan, nothing written, nothing sent.
  let seen = watch()
  const dry = await tool(writer, 'update_assets', { ids: [red, green, blue], addTags: ['Shoot'], set: { creditLine: 'Photo: Jane Doe', license: 'CC BY 4.0' }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.equal(dry.data.dryRun, true)
  assert.deepEqual(dry.data.changes.map((c: { fields: string[] }) => c.fields), [['creditLine', 'license', 'tags'], ['creditLine', 'license', 'tags'], ['creditLine', 'license', 'tags']])
  assert.equal((await detail(green)).asset.creditLine, undefined)
  assert.deepEqual(seen().all, [])

  seen = watch()
  const r = await tool(writer, 'update_assets', { ids: [red, green, blue], addTags: ['Shoot'], set: { creditLine: 'Photo: Jane Doe', license: 'CC BY 4.0', source: { name: 'Studio', url: 'https://example.com/shoot' } } })
  assert.equal(r.isError, false, JSON.stringify(r.data))
  assert.deepEqual(r.data.updated, [red, green, blue])
  assert.ok(r.data.transactionId)
  const g = (await detail(green)).asset
  assert.deepEqual([g.creditLine, g.license, g.source, g.tags], ['Photo: Jane Doe', 'CC BY 4.0', { name: 'Studio', url: 'https://example.com/shoot' }, ['Shoot']])
  assert.deepEqual((await detail(red)).asset.tags, ['press', 'Shoot'], 'other tags stay')
  let s = seen()
  assert.deepEqual(ops(s.all), [`asset.updated:${red},${green},${blue}`], 'one transaction, one delivery listing the assets')

  // Unchanged assets are not written; removeTags is case-insensitive; null clears.
  seen = watch()
  const again = ok(await call('POST', `${P}/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [red, green], removeTags: ['SHOOT'], license: null } }))
  assert.deepEqual([again.updated, again.unchanged], [[red, green], []])
  assert.ok(!(await detail(green)).asset.license, 'cleared')
  assert.deepEqual((await detail(red)).asset.tags, ['press'])
  const noop = ok(await call('POST', `${P}/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [green], license: '' } }))
  assert.deepEqual([noop.updated, noop.unchanged, noop.transactionId], [[], [green], null])
  s = seen()
  assert.deepEqual(ops(s.all), [`asset.updated:${red},${green}`])

  // Invalid input.
  const unknown = await call('POST', `${P}/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [green], title: 'x' } })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.error.code, 'invalid_asset_field')
  assert.equal((await call('POST', `${P}/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [green] } })).status, 400)
  assert.equal((await call('POST', `${P}/assets/production/bulk`, { token: writer, body: { action: 'update', ids: Array.from({ length: 501 }, (_, i) => `image-${i}`), license: 'x' } })).status, 413)
  const typo = await tool(writer, 'update_assets', { ids: [green], folder: 'x' })
  assert.equal(typo.isError, true)
  // 0.121 (FAM-2): a file's own fields need exactly one id.
  const perFile = await tool(writer, 'update_assets', { ids: [red, green], set: { title: 'x' } })
  assert.equal(perFile.data.error.code, 'invalid_asset_field')
  assert.match(perFile.data.error.hint, /once per file/)
  // One id: its own fields and the shared ones together; the answer has the asset.
  const one = await tool(writer, 'update_assets', { ids: [green], set: { title: 'Green', license: 'CC0' }, addTags: ['one'] })
  assert.equal(one.isError, false, JSON.stringify(one.data))
  assert.deepEqual([one.data.asset.title, one.data.asset.license, one.data.asset.tags], ['Green', 'CC0', ['one']])
  assert.deepEqual(one.data.changes, [{ id: green, fields: ['license', 'tags', 'title'] }])
  assert.equal((await tool(writer, 'update_assets', { ids: [green], set: { license: null }, removeTags: ['one'] })).isError, false)
})

test('bulk tools: denials for read-only tokens, other datasets and private files', async () => {
  // Read-only token.
  assert.equal((await call('POST', `${P}/assets/production/bulk`, { token: reader, body: { action: 'update', ids: [green], license: 'x' } })).status, 403)
  for (const [name, args] of [['update_assets', { ids: [green], set: { license: 'x' } }], ['delete_assets', { ids: [green], confirm: true }], ['replace_asset', { id: green, source: { version: red }, confirm: true }]] as const) {
    const r = await tool(reader, name, args)
    assert.equal(r.isError, true, name)
  }
  // A token limited to another dataset.
  assert.equal((await call('POST', `${P}/assets/production/bulk`, { token: stagingOnly, body: { action: 'update', ids: [green], license: 'x' } })).status, 403)
  assert.equal((await call('POST', `${P}/assets/production/bulk`, { token: stagingOnly, body: { action: 'delete', ids: [green] } })).status, 403)
  const scoped = await tool(stagingOnly, 'delete_assets', { ids: [green], dataset: 'production', confirm: true })
  assert.equal(scoped.isError, true)
  assert.equal((await call('POST', `${P}/assets/production/${green}/restore`, { token: stagingOnly, body: { versionId: red } })).status, 403)
  // Private files are not in the library: bulk actions do not find them.
  const priv = await call('POST', `${P}/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [privateId], license: 'x' } })
  assert.equal(priv.status, 404)
  const privDel = await tool(writer, 'delete_assets', { ids: [privateId], confirm: true })
  assert.equal(privDel.isError, true)
  assert.equal(privDel.data.error.code, 'not_found')
  assert.ok(app.store.load(app.dataset(app.project(pid), 'production')).get(privateId), 'the private file is still there')
  assert.ok(!(await detail(green)).asset.license, 'nothing was changed')
})

test('delete_assets: confirm, dry run, blocked by references, force; one delivery', async () => {
  const used = await upload(await png('#ff0'), 'used.png')
  const spare = await upload(await png('#0ff'), 'spare.png')
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'Hello', cover: { _type: 'image', asset: { _type: 'reference', _ref: used } } } }] } }))
  const unconfirmed = await tool(writer, 'delete_assets', { ids: [spare] })
  assert.equal(unconfirmed.isError, true, 'needs confirm: true')
  let seen = watch()
  const dry = await tool(writer, 'delete_assets', { ids: [used, spare], dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.deepEqual([dry.data.deleted, dry.data.blocked.map((b: { id: string; referencedBy: string[] }) => [b.id, b.referencedBy])], [[spare], [[used, ['p1']]]])
  assert.deepEqual(seen().all, [])

  seen = watch()
  const r = await tool(writer, 'delete_assets', { ids: [used, spare, blue], confirm: true })
  assert.deepEqual([r.data.deleted, r.data.blocked.map((b: { id: string }) => b.id)], [[spare, blue], [used]])
  assert.deepEqual(ops(seen().all), [`asset.deleted:${spare},${blue}`], 'one delivery for the bulk delete')

  // A file back from the Trash is created again.
  seen = watch()
  const back = await tool(writer, 'restore_deleted_document', { id: spare })
  assert.equal(back.isError, false, JSON.stringify(back.data))
  assert.deepEqual(ops(seen().all), [`asset.created:${spare}`])

  seen = watch()
  const forced = await tool(writer, 'delete_assets', { ids: [used], force: true, confirm: true })
  assert.deepEqual(forced.data.deleted, [used])
  assert.deepEqual(ops(seen().all), [`asset.deleted:${used}`])
})

test('versions: replace builds the chain; restore with a dry run makes an earlier file current again', async () => {
  // v1 (red) used by a post; replaced by v2, then v3.
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'p2', _type: 'post', title: 'Versions', cover: { _type: 'image', asset: { _type: 'reference', _ref: red } } } }] } }))
  let seen = watch()
  const v2 = ok(await call('POST', `${P}/assets/production/${red}/replace?filename=red-2.png`, { token: writer, raw: await png('#a00') as BodyInit, headers: { 'content-type': 'image/png' } }), 201)
  const s = seen()
  assert.deepEqual(ops(s.all), [`asset.replaced:${v2.newId}`], 'one asset.replaced, not an upload and link edits')
  assert.deepEqual(s.all[0].body.assets[0].previous, { _id: red, url: s.all[0].body.assets[0].previous.url, deleted: false })
  assert.deepEqual(s.all[0].body.assets[0].documents, [{ _id: 'p2', _type: 'post', draft: false }])
  const v3 = ok(await call('POST', `${P}/assets/production/${v2.newId}/replace?filename=red-3.png`, { token: writer, raw: await png('#600') as BodyInit, headers: { 'content-type': 'image/png' } }), 201)

  // The library lists the file in use; earlier versions only with versions=all.
  const listed = (qs: string) => call('GET', `${P}/assets/production?pageSize=200${qs}`, { token: writer }).then((r) => (ok(r).assets as { _id: string }[]).map((a) => a._id))
  assert.ok((await listed('')).includes(v3.newId))
  assert.ok(!(await listed('')).includes(red) && !(await listed('')).includes(v2.newId))
  assert.ok((await listed('&versions=all')).includes(red))
  assert.equal((await call('GET', `${P}/assets/production?versions=old`, { token: writer })).status, 400)
  const mcpList = await tool(writer, 'list_assets', { versions: 'all', pageSize: 200 })
  assert.ok(mcpList.data.assets.some((a: { _id: string }) => a._id === v2.newId))

  let d = await detail(v3.newId)
  assert.deepEqual(d.versions.map((v: { _id: string; current: boolean }) => [v._id, v.current]), [[v3.newId, true], [v2.newId, false], [red, false]])
  assert.ok(d.versions[1].replacedAt && d.versions[1].thumbnail && d.versions[1].dimensions.width === 40)
  // The same list from an earlier version.
  assert.deepEqual((await detail(red)).versions.map((v: { _id: string }) => v._id), [v3.newId, v2.newId, red])

  // Refusals.
  const notCurrent = await call('POST', `${P}/assets/production/${v2.newId}/restore`, { token: writer, body: { versionId: red } })
  assert.equal(notCurrent.status, 409)
  assert.equal(notCurrent.json.error.code, 'not_current_version')
  assert.equal((await call('POST', `${P}/assets/production/${v3.newId}/restore`, { token: writer, body: { versionId: v3.newId } })).json.error.code, 'already_current')
  assert.equal((await call('POST', `${P}/assets/production/${v3.newId}/restore`, { token: writer, body: { versionId: green } })).status, 404)
  assert.equal((await call('POST', `${P}/assets/production/${v3.newId}/restore`, { token: writer, body: {} })).status, 400)

  // Dry run: the plan, nothing changed, nothing sent.
  seen = watch()
  const dry = await tool(writer, 'replace_asset', { id: v3.newId, source: { version: red }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.deepEqual([dry.data.dryRun, dry.data.restored, dry.data.newId, dry.data.documents], [true, true, red, [{ id: 'p2', type: 'post', draft: false }]])
  const post = () => (app.store.load(app.dataset(app.project(pid), 'production')).get('p2') as any).cover.asset._ref
  assert.equal(post(), v3.newId)
  assert.deepEqual(seen().all, [])
  assert.equal((await tool(writer, 'replace_asset', { id: v3.newId, source: { version: red } })).isError, true, 'needs confirm: true')

  // Restore v1 (red): the post uses it again, and the chain is red → v3 → v2.
  seen = watch()
  const r = await tool(writer, 'replace_asset', { id: v3.newId, source: { version: red }, confirm: true })
  assert.equal(r.isError, false, JSON.stringify(r.data))
  assert.equal(post(), red)
  d = await detail(red)
  assert.deepEqual(d.versions.map((v: { _id: string }) => v._id), [red, v3.newId, v2.newId])
  assert.equal(d.asset.title, 'Red square', 'the version keeps its own metadata')
  const ev = seen().all
  assert.deepEqual(ops(ev), [`asset.replaced:${red}`])
  assert.equal(ev[0].body.assets[0].restored, true)
  assert.equal(ev[0].body.assets[0].previous._id, v3.newId)

  // Restore the middle one (v2) with scope "drafts": the post's draft moves, the published version stays.
  const r2 = ok(await call('POST', `${P}/assets/production/${red}/restore`, { token: writer, body: { versionId: v2.newId, scope: 'drafts' } }), 201)
  assert.equal(r2.newId, v2.newId)
  const raw = app.store.load(app.dataset(app.project(pid), 'production'))
  assert.equal((raw.get('drafts.p2') as any).cover.asset._ref, v2.newId)
  assert.equal(post(), red)
  assert.deepEqual((await detail(v2.newId)).versions.map((v: { _id: string }) => v._id), [v2.newId, red, v3.newId])
})

test('versions: replace with deleteOld closes the chain over the deleted file; a chain broken before is listed as deleted', async () => {
  const z = await upload(await png('#707', 50, 50), 'z.png')
  const a = ok(await call('POST', `${P}/assets/production/${z}/replace`, { token: writer, raw: await png('#808', 50, 50) as BodyInit, headers: { 'content-type': 'image/png' } }), 201).newId as string
  const seen = watch()
  const b = ok(await call('POST', `${P}/assets/production/${a}/replace?deleteOld=1`, { token: writer, raw: await png('#909', 50, 50) as BodyInit, headers: { 'content-type': 'image/png' } }), 201)
  assert.equal(b.deletedOld, true)
  const ev = seen().all
  assert.deepEqual(ops(ev), [`asset.replaced:${b.newId}`, `asset.deleted:${a}`], 'a replace that deletes the old file also sends asset.deleted')
  assert.equal(ev[0].body.assets[0].previous.deleted, true)
  // z stays a version of b (the chain closes over a), and is not listed on its own.
  assert.deepEqual((await detail(b.newId)).versions.map((v: { _id: string }) => v._id), [b.newId, z])
  assert.ok(!(await listed()).includes(z))
  const g = await tool(writer, 'get_asset', { id: b.newId })
  assert.deepEqual(g.data.versions.map((v: { _id: string }) => v._id), [b.newId, z])
  // A chain broken before 0.82 (a version removed without the repair) ends in a deleted entry that cannot be restored.
  const { systemCommit } = await import('../src/content/commit.ts')
  systemCommit(app.content, ownerCtx(), { deletes: [z], kind: 'delete', trash: false })
  assert.deepEqual((await detail(b.newId)).versions.map((v: { _id: string; deleted: boolean }) => [v._id, v.deleted]), [[b.newId, false], [z, true]])
  const r = await call('POST', `${P}/assets/production/${b.newId}/restore`, { token: writer, body: { versionId: z } })
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'version_deleted')
})

// ------------------------------------------------------------------------------------------- review findings (R1–R7)
const replaceWith = async (id: string, bytes: Uint8Array, qs = '') => ok(await call('POST', `${P}/assets/production/${id}/replace?filename=x.png${qs}`, { token: writer, raw: bytes as BodyInit, headers: { 'content-type': 'image/png' } }), 201)
const listed = async (qs = '') => (ok(await call('GET', `${P}/assets/production?pageSize=200${qs}`, { token: writer })).assets as { _id: string }[]).map((x) => x._id)
const live = () => app.store.load(app.dataset(app.project(pid), 'production'))

test('R1: replace_asset (a file, a version, an edit) with scope "all" is publishing for "Ask before publishing"; scope "drafts" is not', async () => {
  const a = await upload(await png('#101'), 'r1.png')
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'r1', _type: 'post', title: 'R1', cover: { _type: 'image', asset: { _type: 'reference', _ref: a } } } }] } }))
  const b = (await replaceWith(a, await png('#202'))).newId as string
  const held = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'], { policy: { requireApproval: ['content.publish'] } })
  const r = await tool(held, 'replace_asset', { id: b, source: { version: a }, confirm: true })
  assert.equal(r.data.status, 'approval_required', JSON.stringify(r.data))
  assert.equal((live().get('r1') as any).cover.asset._ref, b, 'the published post did not change')
  const rep = await tool(held, 'replace_asset', { id: b, source: { base64: Buffer.from(await png('#212')).toString('base64') }, confirm: true })
  assert.equal(rep.data.status, 'approval_required')
  assert.equal((await tool(held, 'replace_asset', { id: b, source: { edit: { rotate: 90 } }, confirm: true })).data.status, 'approval_required')
  // A dry run and scope "drafts" (published documents keep the file until they are published) run at once.
  const dry = await tool(held, 'replace_asset', { id: b, source: { version: a }, dryRun: true })
  assert.equal(dry.data.dryRun, true, JSON.stringify(dry.data))
  const drafts = await tool(held, 'replace_asset', { id: b, source: { version: a }, scope: 'drafts', confirm: true })
  assert.equal(drafts.isError, false, JSON.stringify(drafts.data))
  assert.equal((live().get('drafts.r1') as any).cover.asset._ref, a)
  assert.equal((live().get('r1') as any).cover.asset._ref, b)
})

test('R2: a write after an event group ended (a timer started inside it) is queued on its own', async () => {
  const { assetEventGroup } = await import('../src/webhooks/assets.ts')
  const id = await upload(await png('#303'), 'timer.png')
  const seen = watch()
  await assetEventGroup(app, ownerCtx(), async () => {
    setTimeout(() => { app.content.mutate(ownerCtx(), [{ patch: { id, set: { title: 'Later' } } }] as never) }, 20)
  })
  await new Promise((r) => setTimeout(r, 60))
  assert.equal((live().get(id) as any).title, 'Later')
  assert.deepEqual(ops(seen().all), [`asset.updated:${id}`])
})

test('durability: a group holds its deliveries in the outbox while it runs, inside the write\'s transaction, and releases them', async () => {
  const { assetEventGroup, HOLD_MS } = await import('../src/webhooks/assets.ts')
  const id = await upload(await png('#323'), 'held.png')
  const mine = () => app.admin.db.prepare('SELECT transaction_id, next_attempt_at FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid DESC LIMIT 1').get(hooks.all.id) as { transaction_id: string; next_attempt_at: string }
  const inTx: boolean[] = []
  const hold = app.admin.holdDelivery.bind(app.admin)
  app.admin.holdDelivery = (d, until) => { inTx.push(app.admin.db.isTransaction); return hold(d, until) }
  let during: { transaction_id: string; next_attempt_at: string } | null = null
  try {
    await assetEventGroup(app, ownerCtx(), async () => {
      app.content.mutate(ownerCtx(), [{ patch: { id, set: { title: 'Held' } } }] as never)
      during = mine()
    })
  } finally { app.admin.holdDelivery = hold }
  assert.ok(inTx.length > 0 && inTx.every(Boolean), 'queued inside the write\'s transaction (one per subscribed hook)')
  assert.match(during!.transaction_id, /^held:/)
  assert.ok(Date.parse(during!.next_attempt_at) > Date.now() + HOLD_MS / 2, 'not due while the group runs')
  const after = mine()
  assert.doesNotMatch(after.transaction_id, /^held:/)
  assert.ok(Date.parse(after.next_attempt_at) <= Date.now(), 'due once the group ended')
  // A group that fails after a write still reports the write (and no replace that did not happen).
  const seen = watch()
  await assert.rejects(assetEventGroup(app, ownerCtx(), async (g) => {
    g.replaced({ previousId: id, newId: id, documents: [] })
    app.content.mutate(ownerCtx(), [{ patch: { id, set: { title: 'Then failed' } } }] as never)
    throw new Error('boom')
  }), /boom/)
  assert.deepEqual(ops(seen().all), [`asset.updated:${id}`])
})

test('R3: replacing with the bytes of an earlier version restores that version; the chain keeps every file', async () => {
  const z = await upload(await png('#404'), 'z.png')
  const a = (await replaceWith(z, await png('#505'))).newId as string
  const b = (await replaceWith(a, await png('#606'))).newId as string
  const back = await replaceWith(b, await png('#505')) // a's bytes
  assert.deepEqual([back.newId, back.restored], [a, true])
  assert.deepEqual((await detail(a)).versions.map((v: { _id: string }) => v._id), [a, b, z])
  const lib = await listed()
  assert.ok(lib.includes(a) && !lib.includes(b) && !lib.includes(z))
  // Only the file in use can be replaced, and not with a file that belongs to another file's versions.
  const old = await call('POST', `${P}/assets/production/${b}/replace?filename=x.png`, { token: writer, raw: await png('#616') as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(old.json.error.code, 'not_current_version')
  const other = await upload(await png('#626'), 'other.png')
  const conflict = await call('POST', `${P}/assets/production/${other}/replace?filename=x.png`, { token: writer, raw: await png('#404') as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(conflict.status, 409)
  assert.equal(conflict.json.error.code, 'version_conflict')
})

test('R4 (GDPR): deleting the file in use deletes its earlier versions too; the dry run lists them', async () => {
  const a = await upload(await png('#717'), 'person.png')
  const b = (await replaceWith(a, await png('#818'))).newId as string
  const c = (await replaceWith(b, await png('#919'))).newId as string
  const dry = await tool(writer, 'delete_assets', { ids: [c], dryRun: true })
  assert.deepEqual([dry.data.deleted, dry.data.deletedVersions], [[c], [b, a]])
  assert.ok(live().has(a))
  const seen = watch()
  const del = await tool(writer, 'delete_assets', { ids: [c], confirm: true })
  assert.deepEqual([del.data.deleted, del.data.deletedVersions], [[c], [b, a]])
  assert.ok(![a, b, c].some((x) => live().has(x)), 'no version is left')
  const gone = seen().all
  assert.deepEqual([gone.length, gone[0].op, [...gone[0].ids].sort()], [1, 'asset.deleted', [a, b, c].sort()], 'one delivery')
  // The single DELETE too; a used earlier version blocks it like a used file.
  const x = await upload(await png('#a1a'), 'x.png')
  const y = (await replaceWith(x, await png('#b1b'), '&scope=drafts')).newId as string
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'r4', _type: 'post', title: 'R4', cover: { _type: 'image', asset: { _type: 'reference', _ref: x } } } }] } }))
  const blocked = await call('DELETE', `${P}/assets/production/${y}`, { token: writer })
  assert.equal(blocked.status, 409)
  assert.deepEqual([blocked.json.error.code, blocked.json.error.details.versions], ['reference_integrity', [x]])
  const forced = ok(await call('DELETE', `${P}/assets/production/${y}?force=true`, { token: writer }))
  assert.deepEqual([forced.deleted, forced.versions], [y, [x]])
  assert.ok(!live().has(x) && !live().has(y))
})

test('R7: deleting a middle version closes the chain; the older versions stay versions', async () => {
  const a = await upload(await png('#c1c'), 'a.png')
  const b = (await replaceWith(a, await png('#c2c'))).newId as string
  const c = (await replaceWith(b, await png('#c3c'))).newId as string
  ok(await call('DELETE', `${P}/assets/production/${b}`, { token: writer }))
  assert.deepEqual((await detail(c)).versions.map((v: { _id: string }) => v._id), [c, a])
  assert.ok(!(await listed()).includes(a))
  assert.equal((live().get(a) as any).replacedBy, c)
})

test('R6: when a document turns private, its file and the file\'s earlier versions move to private storage, and back', async () => {
  const publicFile = (id: string) => `/images/${pid}/production/${id.replace(/^image-/, '').replace(/-(\d+x\d+)-(\w+)$/, '-$1.$2')}`
  const a = await upload(await png('#d1d'), 'v1.png')
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ create: { _id: 'secret', _type: 'page', title: 'S', cover: { _type: 'image', asset: { _type: 'reference', _ref: a } } } }] } }))
  const b = (await replaceWith(a, await png('#d2d'))).newId as string
  assert.equal((await h.http.request(`http://cms.test${publicFile(a)}`)).status, 200)
  const visibility = (to: string) => call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'secret', visibility: to }] } })
  ok(await visibility('private'))
  await fileFollow(app).idle()
  let raw = live()
  assert.ok(!raw.has(b) && raw.has(`private-${b}`) && !raw.has(a) && raw.has(`private-${a}`), 'the file and its earlier version are private')
  assert.equal((raw.get(`private-${b}`) as any).replaces, `private-${a}`, 'the links follow')
  assert.notEqual((await h.http.request(`http://cms.test${publicFile(a)}`)).status, 200, 'the earlier version has no public URL any more')
  assert.ok(!(await listed('&versions=all')).some((x) => x === a || x === b))
  ok(await visibility('public'))
  await fileFollow(app).idle()
  raw = live()
  assert.ok(raw.has(b) && raw.has(a) && !raw.has(`private-${a}`), 'both back in the library')
  assert.deepEqual((await detail(b)).versions.map((v: { _id: string }) => v._id), [b, a])
})
