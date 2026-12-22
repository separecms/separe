// 2026-12-02: what a full pass over the MCP server of a real site found (create, edit, publish, restore, delete and
// media). Each test is one finding.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import './all-modules.ts'
import { createHttpApp } from '../src/server/http.ts'
import { agents } from '../src/agent/index.ts'
import { nearRoutes, apiCatalog } from '../src/mcp/api.ts'
import { seededDemo } from './demo-seed.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-mcp-live-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))
const { app, seeded: { project: { id: pid } } } = await seededDemo({ dataDir: dir, secondOrganization: false })
const http = createHttpApp(app)
const admin = app.admin.createToken({ projectId: pid, label: 'Agent', permissions: ['admin'] as never })

let rpcId = 0
const callAs = async (secret: string, name: string, args: Record<string, unknown>) => {
  const res = await http.request(`http://cms.test/mcp?toolsets=all&project=${pid}`, { method: 'POST', headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) })
  const r = (await res.json() as any).result
  const data = JSON.parse(r.content[0].text)
  return { ok: !r.isError, data: r.isError ? data.error : data }
}
const call = (name: string, args: Record<string, unknown>) => callAs(admin.secret, name, args)

test('a dry run leaves the documents out unless returnDocuments asks for them', async () => {
  const made = await call('create_document', { type: 'post', id: 'live-1', attributes: { title: 'Live one' }, strict: false })
  assert.equal(made.ok, true, JSON.stringify(made.data))
  const dry = await call('edit_document', { id: 'live-1', set: { title: 'Live two' }, dryRun: true, strict: false })
  assert.equal(dry.ok, true, JSON.stringify(dry.data))
  assert.equal(dry.data.dryRun, true)
  assert.equal(dry.data.documents, undefined)
  assert.equal(dry.data.documentsOmitted, 1)
  assert.match(dry.data.hint, /returnDocuments: true/)
  assert.equal(dry.data.validation.length, 1)
  const full = await call('edit_document', { id: 'live-1', set: { title: 'Live two' }, dryRun: true, returnDocuments: true, strict: false })
  assert.equal(full.data.documents[0].title, 'Live two')
  assert.equal(full.data.documentsOmitted, undefined)
  for (const [tool, args] of [['publish', { ids: ['live-1'] }], ['delete_document', { ids: ['live-1'] }], ['run_document_actions', { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: 'live-1' }] }],
    ['mutate', { mutations: [{ patch: { id: 'drafts.live-1', set: { title: 'x' } } }], strict: false }]] as const) {
    const r = await call(tool, { ...args, dryRun: true })
    assert.equal(r.data.documents, undefined, `${tool}: ${JSON.stringify(r.data).slice(0, 300)}`)
  }
  // A real write was never affected.
  assert.equal((await call('get_document', { id: 'live-1', version: 'draft' })).data.document.title, 'Live one')
})

test('history says which version each row is about', async () => {
  await call('create_document', { type: 'post', id: 'live-2', attributes: { title: 'History' }, strict: false })
  const pub = await call('publish', { ids: ['live-2'] })
  const { revisions } = (await call('get_history', { id: 'live-2' })).data
  if (pub.ok) {
    const rows = revisions.filter((r: any) => r.kind === 'publish')
    assert.deepEqual(rows.map((r: any) => [r.version, r.deleted]).sort(), [['draft', true], ['published', false]])
  }
  assert.ok(revisions.every((r: any) => r.version === 'draft' || r.version === 'published'), JSON.stringify(revisions))
  assert.ok(revisions.some((r: any) => r.version === 'draft' && r.kind !== 'publish'))
  // TES-715: page and pageSize, as every list.
  const one = (await call('get_history', { id: 'live-2', pageSize: 1, page: revisions.length })).data
  assert.deepEqual([one.revisions.length, one.page, one.pageSize, one.total, one.pages], [1, revisions.length, 1, revisions.length, revisions.length])
  assert.deepEqual(one.revisions[0], revisions.at(-1))
  assert.equal((await call('get_history', { id: 'live-2', limit: 1 })).ok, false, 'limit is gone')
})

test('a personal agent connection is named by its label, not by its id', async () => {
  const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin) ?? app.admin.listUsers()[0]
  const { token, secret } = agents(app).credentials.createPersonal({ userId: owner.id, kind: 'pat', scope: 'instance', label: 'Claude Code (OAuth)' })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNkYPhfz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC'
  const up = await callAs(secret, 'upload_asset', { base64: png, filename: 'live-pixel.png', altText: 'A pixel' })
  assert.equal(up.ok, true, JSON.stringify(up.data))
  const list = (await call('list_assets', { q: 'live-pixel' })).data
  const by = list.facets.uploaders.find((u: any) => u.id === token.id)
  assert.deepEqual({ kind: by?.kind, name: by?.name }, { kind: 'token', name: 'Claude Code (OAuth)' }, JSON.stringify(list.facets.uploaders))
  await callAs(secret, 'create_document', { type: 'post', id: 'live-3', attributes: { title: 'Trash me' }, strict: false })
  assert.equal((await callAs(secret, 'delete_document', { ids: ['live-3'], confirm: true })).ok, true)
  const trash = (await call('call_api', { path: `/p/${pid}/v1/trash/production` })).data
  assert.equal(trash.facets.deletedBy.find((d: any) => d.id === token.id)?.label, 'Claude Code (OAuth)', JSON.stringify(trash.facets))
})

test('call_api on a path no route has names the routes that are close', async () => {
  const r = await call('call_api', { path: `/v1/projects/${pid}/webhooks` })
  assert.equal(r.ok, false)
  assert.equal(r.data.code, 'not_found')
  assert.match(r.data.hint, new RegExp(`GET /v1/projects/${pid}/hooks`))
  assert.match(r.data.hint, /describe_api/)
  assert.ok(r.data.details.similar.length <= 5)
  assert.deepEqual(nearRoutes(apiCatalog(app, pid), 'GET', `/v1/projects/${pid}/zzzz`), [])
  // A project id without a digit is not a word to match on (the catalog's paths carry the same id).
  const lettersOnly = apiCatalog(app, pid).map((r) => ({ ...r, path: r.path.replaceAll(pid, 'aisxmyze') }))
  assert.deepEqual(nearRoutes(lettersOnly, 'GET', '/v1/projects/aisxmyze/zzzz'), [])
  assert.match(nearRoutes(lettersOnly, 'GET', '/v1/projects/aisxmyze/webhooks').join(' '), /GET \/v1\/projects\/aisxmyze\/hooks/)
  // A missing document keeps its own answer.
  const doc = await call('call_api', { path: `/p/${pid}/v1/data/doc/production/nope-nope` })
  assert.notEqual(doc.data.hint?.includes('Did you mean'), true)
})

test('a path to an array item that is not there lists the keys the array has', async () => {
  await call('create_document', { type: 'post', id: 'live-4', attributes: { title: 'Paths', tags: ['a', 'b'] }, strict: false })
  const r = await call('edit_document', { id: 'live-4', set: { 'tags[7]': 'x' }, strict: false })
  assert.equal(r.data.code, 'invalid_path', JSON.stringify(r.data))
  assert.match(r.data.hint, /2 item\(s\) without keys.*\[0\] to \[1\]/)
})

test('upload_asset from a URL stores an image the library does not handle (an icon) as a file, and passes kind on', async () => {
  const { createServer } = await import('node:http')
  const ico = Buffer.concat([Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 40, 0, 0, 0, 22, 0, 0, 0]), Buffer.alloc(40)])
  const server = createServer((_q, s) => { s.writeHead(200, { 'content-type': 'image/x-icon' }); s.end(ico) })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as { port: number }).port
  const prev = process.env.SEPARE_ALLOW_PRIVATE_NETWORK
  process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
  try {
    const auto = await call('upload_asset', { url: `http://127.0.0.1:${port}/favicon.ico`, filename: 'live.ico' })
    assert.equal(auto.ok, true, JSON.stringify(auto.data))
    assert.match(auto.data.asset._id, /^file-/)
    const asFile = await call('upload_asset', { url: `http://127.0.0.1:${port}/favicon.ico`, filename: 'live-2.ico', kind: 'file' })
    assert.equal(asFile.ok, true, JSON.stringify(asFile.data))
    const asImage = await call('upload_asset', { url: `http://127.0.0.1:${port}/favicon.ico`, filename: 'live-3.ico', kind: 'image' })
    assert.equal(asImage.data.code, 'unsupported_media_type')
    assert.match(asImage.data.hint, /kind: "file"/)
  } finally {
    server.close()
    if (prev === undefined) delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK; else process.env.SEPARE_ALLOW_PRIVATE_NETWORK = prev
  }
})

test('publish and discard of an id nothing has say what to do next', async () => {
  // The demo's organization holds agents' publishes of a policy; a call whose documents nobody knows counts as one (TES-890).
  const org = app.admin.project(pid)!.organizationId
  app.identity.orgs.update(org, { settings: { ...app.identity.orgs.get(org)!.settings, approvals: { rules: [] } } })
  const pub = await call('publish', { ids: ['no-such-doc'] })
  assert.equal(pub.data.code, 'not_found')
  assert.match(pub.data.hint, /No draft and no published document has this id/)
  await call('create_document', { type: 'post', id: 'live-5', attributes: { title: 'Published' }, strict: false })
  if ((await call('publish', { ids: ['live-5'] })).ok) assert.match((await call('discard_draft', { ids: ['live-5'] })).data.hint, /no unpublished changes to discard/)
  assert.match((await call('discard_draft', { ids: ['no-such-doc'] })).data.hint, /No draft and no published document/)
})
