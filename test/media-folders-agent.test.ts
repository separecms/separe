// TES-546 with the 0.82 media work of TES-542, TES-544 and TES-545: folders in the bulk update (`folder` on the bulk
// action "update" and update_assets, through the checked move), asset webhooks for moves (one asset.updated with
// changed: ["folder"]; a folder delete with moveTo is one delivery too), and the versions of a file staying in one
// folder (a replace and a restore land where the file in use is; a move takes the earlier versions along; the folder
// counts leave them out, as the library list does).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'

// The receiver listens on 127.0.0.1; webhooks to private addresses need the explicit opt-in (TES-212).
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
const receiver = createServer((req, res) => { req.resume(); req.on('end', () => res.writeHead(200).end('ok')) })
await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
const hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`

const h = await securityHarness()
const { app, call, pid } = h
test.after(() => { receiver.close(); h.cleanup() })
const P = `/p/${pid}/v1`
const F = `${P}/assets/production/folders`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
const png = (color: string, w = 30) => sharp({ create: { width: w, height: 20, channels: 3, background: color } }).png().toBuffer()
const upload = async (color: string, w = 30) => ok(await call('POST', `${P}/assets/images/production`, { raw: new Uint8Array(await png(color, w)), headers: { 'content-type': 'image/png' } }), 201).document._id as string
const mkdir = async (name: string, parent?: string) => ok(await call('POST', F, { body: { name, ...(parent ? { parent } : {}) } }), 201).folder as { id: string; path: string }
const doc = (id: string) => app.store.load(app.dataset(app.project(pid))).get(id)
const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const mcp = async (name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token: writer, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  const data = JSON.parse(res.content[0].text)
  return { isError: !!res.isError, data: res.isError ? data.error ?? data : data }
}

const hook = ok(await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: hookUrl, dataset: 'production', name: 'assets', events: ['asset.created', 'asset.updated', 'asset.replaced', 'asset.deleted'] } }), 201).hook as { id: string }
const rows = () => app.admin.db.prepare('SELECT rowid AS n, webhook_id, operation, body FROM webhook_deliveries ORDER BY rowid').all() as { n: number; webhook_id: string; operation: string; body: string }[]
/** The deliveries of the hook since the call: operation and each asset's id and changed fields. */
function watch() {
  const last = rows().at(-1)?.n ?? 0
  return () => rows().filter((r) => r.n > last && r.webhook_id === hook.id).map((r) => ({ op: r.operation, assets: (JSON.parse(r.body).assets as { _id: string; changed?: string[] }[]).map((a) => ({ id: a._id, changed: a.changed })) }))
}

test('a move is one asset.updated with changed: ["folder"]; a folder delete with moveTo is one delivery', async () => {
  const a = await upload('#a11'), b = await upload('#b22'), c = await upload('#c33')
  const box = await mkdir('Hooks')
  let seen = watch()
  ok(await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a, b, c], folder: box.id } }))
  let d = seen()
  assert.equal(d.length, 1, JSON.stringify(d))
  assert.equal(d[0].op, 'asset.updated')
  assert.deepEqual(d[0].assets.map((x) => x.id).sort(), [a, b, c].sort())
  assert.ok(d[0].assets.every((x) => JSON.stringify(x.changed) === '["folder"]'))
  // A dry run sends nothing.
  seen = watch()
  ok(await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a], folder: 'root', dryRun: true } }))
  assert.deepEqual(seen(), [])
  seen = watch()
  ok(await call('DELETE', `${F}/${box.id}?moveTo=root`))
  d = seen()
  assert.equal(d.length, 1)
  assert.deepEqual(d[0].assets.map((x) => x.id).sort(), [a, b, c].sort())
})

test('bulk update takes folder: an id, a path or "root", with a dry run, the 500 limit and one transaction with the other fields', async () => {
  const a = await upload('#d44'), b = await upload('#e55')
  const brand = await mkdir('Brand')
  const spring = await mkdir('Spring', brand.id)
  const dry = ok(await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a, b], folder: 'Brand/Spring', dryRun: true } }))
  assert.deepEqual(dry.updated.sort(), [a, b].sort())
  assert.equal(doc(a)!.folder, undefined, 'a dry run moves nothing')
  const seen = watch()
  const r = ok(await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a, b], folder: spring.id, addTags: ['spring'] } }))
  assert.deepEqual(r.changes.find((x: { id: string }) => x.id === a).fields, ['folder', 'tags'])
  assert.equal(doc(a)!.folder, spring.id)
  assert.equal(seen().length, 1, 'one transaction, one delivery')
  // MCP update_assets: to the top level; an unknown folder is 404 and changes nothing.
  const missing = await mcp('update_assets', { ids: [a], folder: 'Nope' })
  assert.equal(missing.data.code, 'asset_folder_not_found')
  assert.equal(doc(a)!.folder, spring.id)
  const top = await mcp('update_assets', { ids: [a, b], folder: 'root' })
  assert.ok(!top.isError, JSON.stringify(top.data))
  assert.equal(doc(a)!.folder, undefined)
  const again = await mcp('update_assets', { ids: [a], folder: 'root' })
  assert.deepEqual(again.data.unchanged, [a])
  const blank = await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a], folder: '  ' } })
  assert.equal(blank.status, 404)
  const many = await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: Array.from({ length: 501 }, (_, i) => `image-${i}`), folder: 'root' } })
  assert.equal(many.status, 413)
})

test('versions stay in one folder: replace, move and restore; counts leave earlier versions out', async () => {
  const v1 = await upload('#123', 40)
  const logos = await mkdir('Logos')
  const other = await mkdir('Other')
  await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [v1], folder: logos.id } })
  // A replace: the new file lands in the folder of the file in use.
  const rep = ok(await call('POST', `${P}/assets/production/${v1}/replace`, { raw: new Uint8Array(await png('#456', 41)), headers: { 'content-type': 'image/png' } }), 201)
  const v2 = rep.newId as string
  assert.equal(doc(v2)!.folder, logos.id)
  const count = async (id: string) => (ok(await call('GET', F)).folders as { id: string; assetCount: number }[]).find((f) => f.id === id)!.assetCount
  assert.equal(await count(logos.id), 1, 'the earlier version is not counted, as the library does not list it')
  // Moving the file in use takes its earlier version along.
  const moved = ok(await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [v2], folder: other.id } }))
  assert.deepEqual(moved.versions, [v1])
  assert.equal(doc(v1)!.folder, other.id)
  ok(await call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [v2], folder: logos.id } }))
  assert.equal(doc(v1)!.folder, logos.id)
  // An earlier version sorted elsewhere by hand: a restore puts it where the file in use is.
  await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: v1, set: { folder: other.id } } }] } })
  const restored = ok(await call('POST', `${P}/assets/production/${v2}/restore`, { body: { versionId: v1 } }), 201)
  assert.equal(restored.newId, v1)
  assert.equal(doc(v1)!.folder, logos.id)
  // A replace of a file at the top level leaves the new one at the top level.
  const top = await upload('#789', 42)
  const rep2 = ok(await call('POST', `${P}/assets/production/${top}/replace`, { raw: new Uint8Array(await png('#987', 43)), headers: { 'content-type': 'image/png' } }), 201)
  assert.equal(doc(rep2.newId)!.folder, undefined)
})
