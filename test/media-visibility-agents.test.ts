// TES-982: private media for agents: the MCP tools find a private file only with the grant, set the state with the numbers
// of a dry run, and a call that makes private files public waits for a person by default, judged by its effect, also
// through call_api and for a policy stored before the group existed. An admin turns it off with "!media.public".
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { PRIVATE_MEDIA } from '../src/auth/permissions.ts'
import { askedBy, addsApprovals, decide, describePolicy, normalizePolicy, unionAsks, withCreator } from '../src/mcp/policy.ts'
import { decideCall, trustOverride } from '../src/ai/autonomy.ts'
import { fewerApprovals } from '../src/auth/credential-power.ts'
import { mediaLibrary } from '../src/media/library.ts'
import { assetFolders } from '../src/media/folders.ts'
import type { Ctx } from '../src/content/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/p/${pid}/v1`
const A = `${P}/assets/production`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
let shade = 0
const png = async () => new Uint8Array(await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: (shade += 13) % 256, g: (shade * 3) % 256, b: 77 } } }).png().toBuffer())
const up = async (query = '') => ok(await call('POST', `${P}/assets/images/production${query}`, { raw: await png() as BodyInit }), 201).document._id as string
const mkdir = async (name: string, extra: Record<string, unknown> = {}) => ok(await call('POST', `${A}/folders`, { body: { name, ...extra } }), 201).folder.id as string
const seen = async (id: string) => (await call('GET', `${A}/${id}`)).json.asset.visibility as string
const ALL = ['content:read', 'content:write', 'content:publish', 'assets:write']
const GRANT = { types: { read: ['*', PRIVATE_MEDIA], write: null } }
const plain = await h.token(ALL), agent = await h.token(ALL, GRANT)
const free = await h.token(ALL, { ...GRANT, policy: { requireApproval: ['!media.public'] } })
const editor = await h.token(['content:read', 'content:write', 'assets:write'], GRANT)
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  assert.ok(res, r.text)
  return { isError: !!res.isError, data: res.structuredContent ?? JSON.parse(res.content[0].text) }
}

test('MCP reads: only a token with the grant finds a private file', async () => {
  const dir = await mkdir('Agents only', { visibility: 'private' })
  const id = await up(`?folder=${dir}&title=Hush`)
  const has = async (token: string, name: string, args: Record<string, unknown> = {}) => JSON.stringify((await tool(token, name, args)).data).includes(id)
  for (const [name, args] of [['list_assets', {}], ['get_asset', { id }], ['query', { query: '*[_type == "separe.imageAsset"]' }], ['get_media_stats', {}], ['list_similar_assets', { id }]] as const) {
    if (name !== 'list_similar_assets' && name !== 'get_asset') assert.equal(await has(plain, name, args), false, `${name} without the grant`)
    else assert.equal((await tool(plain, name, args)).data.error.code, 'not_found', name)
    if (name !== 'list_similar_assets') assert.equal(await has(agent, name, args), true, `${name} with the grant`)
  }
  assert.equal((await tool(agent, 'get_asset', { id })).data.asset.visibility, 'private')
  assert.equal(JSON.stringify((await tool(plain, 'list_asset_folders')).data).includes(dir), false)
  assert.equal(JSON.stringify((await tool(agent, 'list_asset_folders')).data).includes(dir), true)
  assert.equal((await tool(plain, 'get_document', { id })).isError, true)
})

test('update_assets: private at once, a dry run with the numbers, public waits for a person', async () => {
  const a = await up(), b = await up('?visibility=private')
  const dry = (await tool(agent, 'update_assets', { ids: [a, b], visibility: 'private', dryRun: true })).data
  assert.deepEqual([dry.dryRun, dry.effect.toPrivate, dry.effect.already, dry.effect.toPublic], [true, 1, 1, 0])
  assert.equal(await seen(a), 'public')
  assert.deepEqual((await tool(editor, 'update_assets', { ids: [a], visibility: 'private' })).data.updated, [a])
  assert.equal(await seen(a), 'private')
  // Opening: the numbers without waiting, then the call waits.
  assert.equal((await tool(agent, 'update_assets', { ids: [a, b], visibility: 'public', dryRun: true })).data.effect.toPublic, 2)
  const held = (await tool(agent, 'update_assets', { ids: [a, b], visibility: 'public' })).data
  assert.equal(held.status, 'approval_required')
  assert.equal(await seen(a), 'private')
  // The person sees what it does, and the approved call runs.
  const task = `call:${held.approval.id}`
  const shown = ok(await call('GET', `/v1/projects/${pid}/tasks/${encodeURIComponent(task)}`))
  assert.match(JSON.stringify(shown), /Make 2 private files public/)
  ok(await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [task], decision: 'approve' } }))
  assert.deepEqual([await seen(a), await seen(b)], ['public', 'public'])
  // Without content:publish it is refused, no person is asked.
  await tool(editor, 'update_assets', { ids: [a], visibility: 'private' })
  assert.equal((await tool(editor, 'update_assets', { ids: [a], visibility: 'public' })).data.error.code, 'media_publish_required')
  // Turned off by an admin: it runs.
  assert.deepEqual((await tool(free, 'update_assets', { ids: [a], visibility: 'public' })).data.updated, [a])
  assert.equal((await tool(agent, 'update_assets', { ids: [a], visibility: 'maybe' })).data.error.code, 'invalid_visibility')
})

test('the effect counts, not the argument: moves, folders, deletes and call_api', async () => {
  const dir = await mkdir('Effects', { visibility: 'private' })
  const ids = [await up(`?folder=${dir}`), await up(`?folder=${dir}`)]
  const held = async (name: string, args: Record<string, unknown>) => (await tool(agent, name, args)).data.status === 'approval_required'
  const api = (method: string, path: string, body?: unknown, query?: unknown) => held('call_api', { method, path: `${A}${path}`, ...(body ? { body } : {}), ...(query ? { query } : {}), confirm: true })
  assert.equal(await held('update_assets', { ids, folder: 'root' }), true, 'a move out of a private folder')
  assert.equal(await held('update_asset_folder', { action: 'visibility', folder: dir, visibility: 'public' }), true)
  assert.equal(await held('update_asset_folder', { action: 'delete', folder: dir, moveTo: 'root', confirm: true }), true)
  assert.equal(await api('POST', '/bulk', { action: 'update', ids, folder: 'root' }), true)
  assert.equal(await api('PATCH', `/folders/${dir}`, { visibility: 'public' }), true)
  assert.equal(await api('DELETE', `/folders/${dir}`, undefined, { moveTo: 'root' }), true)
  // What opens nothing runs.
  const inside = await mkdir('Below', { parent: dir })
  assert.equal(await held('update_assets', { ids, folder: inside }), false)
  assert.equal(await held('update_asset_folder', { action: 'rename', folder: inside, name: 'Under' }), false)
  assert.equal(await held('update_asset_folder', { action: 'move', folder: inside, parent: 'root' }), true, 'its files leave the private folder')
  assert.equal(await seen(ids[0]), 'private')
  const made = (await tool(agent, 'update_asset_folder', { action: 'create', name: 'Closed', visibility: 'private' })).data
  assert.equal(made.folder.visibility, 'private')
})

test('upload_asset: private from the first moment; the answer says when the bytes were already public', async () => {
  const b64 = async () => Buffer.from(await png()).toString('base64')
  const first = (await tool(agent, 'upload_asset', { base64: await b64(), filename: 'a.png', visibility: 'private' })).data
  assert.equal(first.asset.visibility, 'private')
  assert.equal((await h.http.request(String(first.asset.url).split('?')[0])).status, 403)
  const same = await b64()
  await tool(agent, 'upload_asset', { base64: same, filename: 'b.png' })
  const again = (await tool(agent, 'upload_asset', { base64: same, filename: 'b.png', visibility: 'private' })).data
  assert.deepEqual([again.deduplicated, again.asset.visibility], [true, undefined])
  assert.match(again.visibilityHint, /update_assets/)
})

test('the policy: the default asks everywhere, and only an explicit entry of every list turns it off', () => {
  const t = { name: 'update_assets', group: 'media', readOnly: false, also: ['content.publish', 'media.public'] }
  const asks = (p: { requireApproval: string[] } | null | undefined) => decide(p, t).approval
  assert.deepEqual([asks(null), asks({ requireApproval: [] }), asks({ requireApproval: ['admin'] }), asks({ requireApproval: ['!media.public'] })], [true, true, true, false])
  assert.equal(asks({ requireApproval: ['!media.public', 'content.publish'] }), true, 'another entry still covers it')
  assert.equal(decide(null, { ...t, also: ['content.publish'] }).approval, false)
  assert.equal(decide(null, { ...t, readOnly: true }).approval, false)
  assert.deepEqual(unionAsks(['!media.public'], ['admin']), ['admin'])
  assert.deepEqual(unionAsks(['!media.public'], ['!media.public', 'admin']), ['!media.public', 'admin'])
  assert.deepEqual(withCreator({ requireApproval: ['!media.public'] }, { requireApproval: [] }), { requireApproval: [] }, 'an agent cannot give away what it asks for itself')
  assert.deepEqual(normalizePolicy({ requireApproval: ['media.public', '!media.public'] }), { requireApproval: ['media.public'] })
  assert.throws(() => normalizePolicy({ requireApproval: ['!content.publish'] }))
  assert.deepEqual([addsApprovals({ requireApproval: ['!media.public'] }), addsApprovals({ requireApproval: ['admin'] })], [false, true])
  assert.deepEqual([fewerApprovals(null, { requireApproval: ['!media.public'] }), fewerApprovals({ requireApproval: ['!media.public'] }, null)], [true, false])
  assert.equal(describePolicy({ requireApproval: ['!media.public'] }), 'Runs every tool its role allows, and makes private media public')
  assert.equal(askedBy([], t), 'media.public')
  // Custom agents, at every autonomy; a trust entry cannot lift it.
  const facts = { ...t, annotations: { destructiveHint: false } } as never
  assert.deepEqual(decideCall('auto', facts, { tainted: false } as never, []), { kind: 'approval', floor: null })
  assert.deepEqual(decideCall('auto', facts, { tainted: false } as never, ['!media.public']), { kind: 'run' })
  assert.equal(trustOverride('auto', [], { 'media.public': 'silent' })?.by, 'media.public')
  assert.equal(trustOverride('auto', ['!media.public'], { 'media.public': 'silent' }), null)
})

test('a move during a bulk change: a file ends as private as its folder, and each file has one state', async () => {
  const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
  const ctx = (): Ctx => ({ project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') })
  const dir = await mkdir('Race', { visibility: 'private' })
  const ids = await Promise.all(Array.from({ length: 6 }, () => up('?visibility=private')))
  const lib = mediaLibrary(app)
  await Promise.all([
    lib.bulk(ctx(), { action: 'update', ids, visibility: 'public' }),
    lib.bulk(ctx(), { action: 'update', ids: ids.slice(0, 3), folder: dir }),
    call('POST', `${P}/assets/images/production?folder=${dir}`, { raw: await png() as BodyInit }).then((r) => assert.equal(r.json.visibility, 'private')),
  ])
  assert.deepEqual(await Promise.all(ids.map(seen)), ['private', 'private', 'private', 'public', 'public', 'public'])
  // The folder opens while files move in: what is in it follows, whichever came first.
  await Promise.all([lib.bulk(ctx(), { action: 'update', ids: ids.slice(3), folder: dir }), (async () => assetFolders(app).update(ctx(), dir, { visibility: 'public' }))()])
  assert.deepEqual(await Promise.all(ids.map(seen)), ids.map(() => 'public'))
})
