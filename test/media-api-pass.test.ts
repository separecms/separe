// 0.121 (workstream C): the media area as an agent and a website use it. upload_asset decides the kind from the bytes
// and answers with the asset summary; update_assets' dry run shows the result; the single DELETE honours dryRun for
// private files; a replace that an agent may not save (a type with ai.requireHumanReview) is refused in the dry run
// and before the upload; get_project_context lists every tool once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { routeTable } from '../src/mcp/dispatch.ts'
import { MEDIA_DRY_RUN_ROUTES } from '../src/media/dry-run-routes.ts'

const h = await securityHarness()
const { app, call, pid } = h
test.after(() => h.cleanup())
const P = `/p/${pid}/v1`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }

ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
  { name: 'story', type: 'document', ai: { requireHumanReview: true }, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
] } } }))
const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const reader = await h.token(['content:read'])
const png = async (color: string, w = 40, hgt = 30) => await sharp({ create: { width: w, height: hgt, channels: 3, background: color } }).png().toBuffer()
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  return { isError: !!res.isError, data: JSON.parse(res.content[0].text) }
}
const live = () => app.store.load(app.dataset(app.project(pid), 'production'))
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ownerCtx = (): Ctx => ({ project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') })

test('upload_asset: the bytes decide the kind; the answer is the asset summary with a ready value', async () => {
  // base64 of a PNG without a file name was stored as a file asset.
  const r = await tool(writer, 'upload_asset', { base64: (await png('#a1b2c3')).toString('base64'), altText: 'A swatch' })
  assert.equal(r.isError, false, JSON.stringify(r.data))
  assert.match(r.data.asset._id, /^image-.*-40x30-png$/)
  assert.deepEqual(r.data.imageValue, { _type: 'image', asset: { _type: 'reference', _ref: r.data.asset._id } })
  assert.equal(r.data.asset.kind, 'image')
  assert.equal(r.data.asset.altText, 'A swatch')
  assert.deepEqual(r.data.asset.dimensions, { width: 40, height: 30, aspectRatio: 1.3333 })
  for (const k of ['metadata', 'sha1hash', 'assetId', 'path', '_rev', 'lqip']) assert.ok(!(k in r.data.asset), `no ${k} in the answer`)
  assert.ok(!JSON.stringify(r.data).includes('data:image/webp'), 'no LQIP data URL')
  // A percent-encoded data URL (no ;base64) is text: an SVG.
  const svg = await tool(writer, 'upload_asset', { dataUrl: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>')}`, filename: 'dot.svg' })
  assert.equal(svg.isError, false, JSON.stringify(svg.data))
  assert.match(svg.data.asset._id, /^image-.*-svg$/)
  // Text stays a file; an explicit kind still wins (and its refusal names no route only).
  const txt = await tool(writer, 'upload_asset', { base64: Buffer.from('hello').toString('base64'), filename: 'note.png' })
  assert.match(txt.data.asset._id, /^file-/)
  const forced = await tool(writer, 'upload_asset', { base64: Buffer.from('hello').toString('base64'), kind: 'image' })
  assert.equal(forced.data.error.code, 'unsupported_media_type')
  assert.match(forced.data.error.hint, /kind: "file"/)
  const none = await tool(writer, 'upload_asset', {})
  assert.equal(none.data.error.code, 'bad_request')
  assert.ok(none.data.error.hint)
})

test('update_assets with one id: a dry run answers with the asset as it would be, and no transaction', async () => {
  const id = ok(await call('POST', `${P}/assets/images/production?filename=u.png`, { token: writer, raw: await png('#0c0c0c') as BodyInit, headers: { 'content-type': 'image/png' } }), 201).document._id
  const dry = await tool(writer, 'update_assets', { ids: [id], set: { title: 'Planned', tags: ['a'] }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.equal(dry.data.asset.title, 'Planned')
  assert.deepEqual(dry.data.changes, [{ id, fields: ['tags', 'title'] }])
  assert.equal(dry.data.transactionId, null)
  assert.equal(live().get(id)!.title, '', 'nothing was written')
  const real = await tool(writer, 'update_assets', { ids: [id], set: { title: 'Done' } })
  assert.equal(real.data.asset.title, 'Done')
  assert.ok(real.data.transactionId)
  // One id: the file's own fields and addTags are one write, so the dry run's asset shows both.
  const both = await tool(writer, 'update_assets', { ids: [id], set: { title: 'Both' }, addTags: ['new'], dryRun: true })
  assert.deepEqual([both.data.asset.title, both.data.asset.tags], ['Both', ['new']], JSON.stringify(both.data))
  // The bulk update's dry run has no transaction either.
  const bulk = ok(await call('POST', `${P}/assets/production/bulk`, { token: writer, body: { action: 'update', ids: [id], addTags: ['x'], dryRun: true } }))
  assert.equal(bulk.transactionId, null)
  // A read-only token may not.
  assert.equal((await tool(reader, 'update_assets', { ids: [id], set: { title: 'x' }, dryRun: true })).isError, true)
})

test('DELETE of a private file: dryRun deletes nothing; delete_assets names the tool for private files', async () => {
  const r = await app.uploadAsset(ownerCtx(), await png('#654321'), { kind: 'image', filename: 'secret.png', private: true })
  const id = String(r.document._id)
  const dry = ok(await call('DELETE', `${P}/assets/production/${id}?dryRun=1`))
  assert.equal(dry.dryRun, true)
  assert.ok(live().get(id), 'a dry run keeps the private file')
  const tooled = await tool(writer, 'delete_assets', { ids: [id], dryRun: true })
  assert.equal(tooled.data.error.code, 'not_found')
  assert.match(tooled.data.error.hint, /list_other_files.*Media › Other files/) // TES-856: deleting other files is Studio only
  assert.equal((await call('DELETE', `${P}/assets/production/${id}`, { token: reader })).status, 403)
  ok(await call('DELETE', `${P}/assets/production/${id}`))
  assert.ok(!live().get(id), 'deleted')
})

test('replace by an agent: published documents of a type that needs a person\'s review are refused in the dry run and before the upload', async () => {
  const id = ok(await call('POST', `${P}/assets/images/production?filename=r.png`, { token: writer, raw: await png('#112233') as BodyInit, headers: { 'content-type': 'image/png' } }), 201).document._id
  const cover = { _type: 'image', asset: { _type: 'reference', _ref: id } }
  ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 's1', _type: 'story', title: 'S', cover } }, { create: { _id: 'p1', _type: 'post', title: 'P', cover } }] } }))
  const base64 = (await png('#445566')).toString('base64')
  const dry = await tool(writer, 'replace_asset', { id, source: { base64, filename: 'n.png' }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.equal(dry.data.allowed, false)
  assert.equal(dry.data.required, 'human_review')
  assert.deepEqual(dry.data.denied, ['s1'])
  assert.match(dry.data.hint, /scope "drafts"/)
  const before = live().size
  const real = await tool(writer, 'replace_asset', { id, source: { base64, filename: 'n.png' }, confirm: true })
  assert.equal(real.data.error.code, 'human_review_required')
  assert.equal(live().size, before, 'nothing was uploaded or changed')
  // scope "drafts" leaves the published story to a person; the HTTP route (a script, not an agent) may save it.
  const drafts = await tool(writer, 'replace_asset', { id, source: { base64, filename: 'n.png' }, scope: 'drafts', dryRun: true })
  assert.equal(drafts.data.allowed, true)
  // FAM-1: source names exactly one source.
  for (const source of [{}, { base64, version: id }]) {
    const bad = await tool(writer, 'replace_asset', { id, source, dryRun: true })
    assert.equal(bad.data.error.code, 'bad_request', JSON.stringify(source))
    assert.match(bad.data.error.hint, /source: \{ url \}/)
  }
  const http = await call('POST', `${P}/assets/production/${id}/replace?filename=n.png&dryRun=1`, { token: writer, raw: await png('#445566') as BodyInit, headers: { 'content-type': 'image/png' } })
  assert.equal(ok(http).allowed, true)
})

test('get_project_context lists every tool once; a named toolset is not called a plugin', async () => {
  const r = await call('POST', '/mcp', { token: writer, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_project_context', arguments: { setup: false, tools: true } } } })
  const ctx = JSON.parse(r.json.result.content[0].text)
  const groups = ctx.toolsets.available as { name: string; title: string; tools: string[] }[]
  const names = groups.flatMap((g) => g.tools)
  assert.equal(names.length, new Set(names).size, `a tool listed twice: ${names.filter((n, i) => names.indexOf(n) !== i).join(', ')}`)
  assert.equal(groups.filter((g) => g.name === 'media').length, 1)
  assert.ok(groups.find((g) => g.name === 'media')!.tools.includes('get_asset'))
  assert.ok(!groups.some((g) => g.title === 'Plugin media' || g.title === 'Plugin releases'))
})

test('DEAD-2: the media routes with a dry run are declared; call_api dry-runs the bulk update', async () => {
  const table = routeTable(app)
  const key = (r: { method: string; path: string }) => `${r.method} ${r.path}`
  for (const k of MEDIA_DRY_RUN_ROUTES) assert.ok(table.some((r) => key(r) === k && r.dryRun), `${k} is a route and marked`)
  // Every media, file and embed write route whose own handler reads dryRun is declared too (the list is complete).
  const media = /\/assets\/|\/files\/|file-moves|\/media\/|embed|geocode/
  for (const r of table) if (r.method !== 'GET' && media.test(r.path) && String(r.handler).includes('dryRun')) assert.ok(MEDIA_DRY_RUN_ROUTES.has(key(r)), `${key(r)} takes dryRun: declare it`)
  const id = ok(await call('POST', `${P}/assets/images/production?filename=d.png`, { token: writer, raw: await png('#0a0b0c') as BodyInit, headers: { 'content-type': 'image/png' } }), 201).document._id
  const r = await tool(writer, 'call_api', { method: 'POST', path: `${P}/assets/production/bulk`, body: { action: 'update', ids: [id], addTags: ['dry'] }, dryRun: true })
  assert.equal(r.isError, false, JSON.stringify(r.data))
  assert.equal(r.data.dryRun, true)
  assert.deepEqual(live().get(id)!.tags, [], 'nothing written')
})

test('SIZE-5: list_assets and list_other_files answer 20 rows by default', async () => {
  for (let i = 0; i < 22; i++) ok(await call('POST', `${P}/assets/images/production?filename=p${i}.png`, { token: writer, raw: await png('#5a5a5a', 11 + i, 10) as BodyInit, headers: { 'content-type': 'image/png' } }), 201)
  const l = await tool(writer, 'list_assets', {})
  assert.deepEqual([l.data.pageSize, l.data.assets.length], [20, 20])
  assert.equal(ok(await call('GET', `${P}/assets/production`, { token: writer })).pageSize, 20)
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/files`)).pageSize, 20)
})
