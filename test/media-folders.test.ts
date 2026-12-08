// TES-546: folders of the media library. Create, rename, move and delete folders (depth limit, sibling names,
// cycles, the non-empty refusal and moveTo), moving assets (dry run, unchanged, a folder that is gone), the list filter
// with and without subfolders, uploads into a folder, replace keeping the folder, a dataset copy, the MCP tools, and
// the denial paths: anonymous, read-only, another dataset's scope and private datasets.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { MAX_FOLDER_DEPTH } from '../src/media/folders.ts'

const h = await securityHarness()
after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const F = `${P}/assets/production/folders`
const png = (color: string, w = 30, hh = 20) => sharp({ create: { width: w, height: hh, channels: 3, background: color } }).png().toBuffer()
const upload = async (color: string, query = '', dataset = 'production') => {
  const r = await h.call('POST', `${P}/assets/images/${dataset}${query}`, { raw: new Uint8Array(await png(color)), headers: { 'content-type': 'image/png' } })
  assert.ok(r.status < 300, r.text)
  return r.json.document as { _id: string; folder?: string }
}
const mkdir = async (name: string, parent?: string, path = F) => {
  const r = await h.call('POST', path, { body: { name, ...(parent ? { parent } : {}) } })
  assert.equal(r.status, 201, r.text)
  return r.json.folder as { id: string; path: string; depth: number }
}
const listIds = async (query: string, dataset = 'production') => {
  const r = await h.call('GET', `${P}/assets/${dataset}?${query}`)
  assert.equal(r.status, 200, r.text)
  return (r.json.assets as { _id: string }[]).map((a) => a._id).sort()
}
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  const data = JSON.parse(res.content[0].text)
  return { isError: !!res.isError, data: res.isError ? data.error ?? data : data }
}

const a1 = await upload('#a00')
const a2 = await upload('#0a0')
const a3 = await upload('#00a')

test('create: top level and nested, sibling names unique (case-insensitive), names checked, depth limit', async () => {
  const brand = await mkdir('Brand A')
  assert.match(brand.id, /^fld_/)
  assert.equal(brand.depth, 1)
  const spring = await mkdir('Spring 2026', brand.id)
  assert.equal(spring.path, 'Brand A / Spring 2026')
  assert.equal(spring.depth, 2)
  // The same name elsewhere is fine; next to itself it is not.
  await mkdir('Spring 2026')
  const dup = await h.call('POST', F, { body: { name: 'spring 2026', parent: brand.id } })
  assert.equal(dup.status, 409)
  assert.equal(dup.json.error.code, 'asset_folder_exists')
  for (const name of ['', '  ', 'a/b', 'x'.repeat(121)]) {
    const r = await h.call('POST', F, { body: { name } })
    assert.equal(r.status, 400, name)
    assert.equal(r.json.error.code, 'invalid_folder_name')
  }
  // A parent by path, case-insensitive.
  const byPath = await mkdir('Social', 'brand a/SPRING 2026')
  assert.equal(byPath.path, 'Brand A / Spring 2026 / Social')
  const unknown = await h.call('POST', F, { body: { name: 'x', parent: 'fld_nope' } })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'asset_folder_not_found')
  // Depth: build down to the limit, then one more is refused.
  let parent = (await mkdir('Deep')).id
  for (let d = 2; d <= MAX_FOLDER_DEPTH; d++) parent = (await mkdir(`L${d}`, parent)).id
  const tooDeep = await h.call('POST', F, { body: { name: 'one more', parent } })
  assert.equal(tooDeep.status, 422)
  assert.equal(tooDeep.json.error.code, 'asset_folder_too_deep')
  // dryRun creates nothing.
  const dry = await h.call('POST', `${F}?dryRun=1`, { body: { name: 'Draft folder' } })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.dryRun, true)
  assert.ok(!(await h.call('GET', F)).json.folders.some((f: { name: string }) => f.name === 'Draft folder'))
})

test('move assets with the bulk update: dry run, updated and unchanged, counts, the list filter with and without subfolders', async () => {
  const tree = (await h.call('GET', F)).json
  const brand = tree.folders.find((f: any) => f.path === 'Brand A')
  const spring = tree.folders.find((f: any) => f.path === 'Brand A / Spring 2026')
  const dry = await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a1._id, a2._id], folder: brand.id, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.updated.sort(), [a1._id, a2._id].sort())
  assert.deepEqual(await listIds(`folder=${brand.id}`), [], 'a dry run moves nothing')
  assert.equal((await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a1._id, a2._id], folder: brand.id } })).status, 200)
  const again = await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a1._id, a3._id], folder: 'Brand A' } })
  assert.deepEqual(again.json.updated, [a3._id])
  assert.deepEqual(again.json.unchanged, [a1._id])
  assert.equal((await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a3._id], folder: spring.id } })).status, 200)
  // The folder is a field of the asset document (GROQ sees it), and it has history.
  const q = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(`*[_id == "${a3._id}"][0].folder`)}`)
  assert.equal(q.json.result, spring.id)
  assert.deepEqual(await listIds(`folder=${brand.id}`), [a1._id, a2._id].sort())
  assert.deepEqual(await listIds(`folder=${brand.id}&subfolders=true`), [a1._id, a2._id, a3._id].sort())
  assert.deepEqual(await listIds('folder=Brand%20A%2FSpring%202026'), [a3._id])
  assert.deepEqual(await listIds('folder=root'), [])
  assert.equal((await listIds('folder=root&subfolders=true')).length, 3)
  const counts = (await h.call('GET', F)).json
  const b = counts.folders.find((f: any) => f.id === brand.id)
  assert.equal(b.assetCount, 2)
  assert.equal(b.totalCount, 3)
  assert.equal(b.folderCount, 1)
  assert.deepEqual(counts.root, { assetCount: 0, totalCount: 3 })
  assert.equal(counts.maxDepth, MAX_FOLDER_DEPTH)
  // Unknown ids and folders; an update needs a field; update_asset does not take the folder.
  assert.equal((await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: ['image-nope'], folder: 'root' } })).status, 404)
  assert.equal((await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a1._id], folder: 'Nope' } })).json.error.code, 'asset_folder_not_found')
  assert.equal((await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a1._id] } })).status, 400)
  const patch = await h.call('PATCH', `${P}/assets/production/${a1._id}`, { body: { folder: spring.id } })
  assert.equal(patch.status, 400)
  assert.match(patch.json.error.hint, /update_assets/)
  // Back to the top level clears the field.
  await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a2._id], folder: 'root' } })
  assert.deepEqual(await listIds('folder=root'), [a2._id])
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get(a2._id)!.folder, undefined)
})

test('rename and move a folder: children come along, cycles and name clashes are refused', async () => {
  const tree = (await h.call('GET', F)).json
  const spring = tree.folders.find((f: any) => f.path === 'Brand A / Spring 2026')
  const r = await h.call('PATCH', `${F}/${spring.id}`, { body: { name: 'Spring campaign' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.folder.path, 'Brand A / Spring campaign')
  assert.equal(r.json.previous.path, 'Brand A / Spring 2026')
  const after = (await h.call('GET', F)).json.folders
  assert.ok(after.some((f: any) => f.path === 'Brand A / Spring campaign / Social'), 'the subfolder keeps its parent')
  assert.deepEqual(await listIds(`folder=${spring.id}`), [a3._id], 'the files stay inside')
  const brand = after.find((f: any) => f.path === 'Brand A')
  const cycle = await h.call('PATCH', `${F}/${brand.id}`, { body: { parent: spring.id } })
  assert.equal(cycle.status, 422)
  assert.equal(cycle.json.error.code, 'asset_folder_cycle')
  // A top-level "Spring 2026" exists: moving another "Spring 2026" there clashes.
  await h.call('PATCH', `${F}/${spring.id}`, { body: { name: 'Spring 2026' } })
  const clash = await h.call('PATCH', `${F}/${spring.id}`, { body: { parent: 'root' } })
  assert.equal(clash.status, 409)
  assert.equal(clash.json.error.code, 'asset_folder_exists')
  // Moving the deep chain under a folder would pass the limit.
  const deep = after.find((f: any) => f.path === 'Deep')
  const tooDeep = await h.call('PATCH', `${F}/${deep.id}`, { body: { parent: brand.id } })
  assert.equal(tooDeep.json.error.code, 'asset_folder_too_deep')
  assert.equal((await h.call('PATCH', `${F}/${brand.id}`, { body: {} })).status, 400)
})

test('delete: an empty folder goes, a full one answers 409 unless moveTo says where its contents go', async () => {
  const empty = await mkdir('Empty')
  assert.equal((await h.call('DELETE', `${F}/${empty.id}`)).status, 200)
  const tree = (await h.call('GET', F)).json.folders
  const brand = tree.find((f: any) => f.path === 'Brand A')
  const spring = tree.find((f: any) => f.path === 'Brand A / Spring 2026')
  const full = await h.call('DELETE', `${F}/${brand.id}`)
  assert.equal(full.status, 409)
  assert.equal(full.json.error.code, 'asset_folder_not_empty')
  assert.match(full.json.error.hint, /moveTo/)
  assert.deepEqual(full.json.error.details, { id: brand.id, assets: 1, folders: 1 })
  const into = await h.call('DELETE', `${F}/${brand.id}?moveTo=${spring.id}`)
  assert.equal(into.json.error.code, 'asset_folder_cycle', 'moveTo inside the deleted folder')
  const dry = await h.call('DELETE', `${F}/${brand.id}?moveTo=root&dryRun=1`)
  assert.equal(dry.status, 409, 'a top-level "Spring 2026" clashes with the moving subfolder')
  // Rename the clashing top-level folder, then move everything to the top level.
  const top = tree.find((f: any) => f.path === 'Spring 2026')
  await h.call('PATCH', `${F}/${top.id}`, { body: { name: 'Spring (old)' } })
  const plan = await h.call('DELETE', `${F}/${brand.id}?moveTo=root&dryRun=1`)
  assert.equal(plan.status, 200, plan.text)
  assert.deepEqual(plan.json.movedAssets, [a1._id])
  assert.deepEqual(plan.json.movedFolders, [spring.id])
  assert.equal((await h.call('GET', F)).json.folders.some((f: any) => f.id === brand.id), true, 'the dry run deletes nothing')
  const done = await h.call('DELETE', `${F}/${brand.id}?moveTo=root`)
  assert.equal(done.status, 200, done.text)
  const now = (await h.call('GET', F)).json.folders
  assert.ok(!now.some((f: any) => f.id === brand.id))
  assert.equal(now.find((f: any) => f.id === spring.id).path, 'Spring 2026')
  assert.deepEqual(await listIds('folder=root'), [a1._id, a2._id].sort())
  assert.deepEqual(await listIds(`folder=${spring.id}`), [a3._id])
  // An asset whose folder is gone is at the top level.
  const gone = await mkdir('Gone')
  await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a2._id], folder: gone.id } })
  h.app.admin.db.prepare('DELETE FROM asset_folders WHERE id = ?').run(gone.id)
  assert.deepEqual(await listIds('folder=root'), [a1._id, a2._id].sort())
})

test('uploads into a folder, replace keeps it, a re-upload of a sorted file does not move it, a dataset copy keeps them', async () => {
  const inbox = await mkdir('Inbox')
  const up = await upload('#abc', `?folder=${inbox.id}`)
  assert.equal(up.folder, inbox.id)
  const byPath = await upload('#cba', '?folder=Inbox')
  assert.equal(byPath.folder, inbox.id)
  const missing = await h.call('POST', `${P}/assets/images/production?folder=Nope`, { raw: new Uint8Array(await png('#123')), headers: { 'content-type': 'image/png' } })
  assert.equal(missing.status, 404)
  // The same bytes again, into another folder: the file stays where it was sorted.
  const other = await mkdir('Other')
  const again = await upload('#abc', `?folder=${other.id}`)
  assert.equal(again._id, up._id)
  assert.equal(again.folder, inbox.id)
  // Replace: the new asset is in the old one's folder.
  const rep = await h.call('POST', `${P}/assets/production/${up._id}/replace`, { raw: new Uint8Array(await png('#fed', 31)), headers: { 'content-type': 'image/png' } })
  assert.equal(rep.status, 201, rep.text)
  assert.equal(rep.json.asset.folder, inbox.id)
  // copy
  const copy = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/copy`, { body: { to: 'staging' } })
  assert.equal(copy.status, 201, copy.text)
  const staged = (await h.call('GET', `${P}/assets/staging/folders`)).json
  assert.equal(staged.folders.find((f: any) => f.id === inbox.id)?.assetCount, 2, 'the two uploads; the replaced file is an earlier version, not counted')
})

test('MCP: list, update_asset_folder (create, rename, move, delete with confirm), files moved with update_assets (dry run), list_assets { folder }', async () => {
  const writer = await h.token(['content:read', 'assets:write'])
  const made = await mcp(writer, 'update_asset_folder', { action: 'create', name: 'Agents' })
  assert.ok(!made.isError, JSON.stringify(made.data))
  const sub = await mcp(writer, 'update_asset_folder', { action: 'create', name: 'Drafts', parent: 'Agents' })
  assert.equal(sub.data.folder.path, 'Agents / Drafts')
  const dry = await mcp(writer, 'update_assets', { ids: [a1._id], folder: 'Agents/Drafts', dryRun: true })
  assert.deepEqual(dry.data.changes, [{ id: a1._id, fields: ['folder'] }])
  assert.equal(dry.data.dryRun, true)
  const moved = await mcp(writer, 'update_assets', { ids: [a1._id], folder: 'Agents/Drafts' })
  assert.ok(!moved.isError, JSON.stringify(moved.data))
  const listed = await mcp(writer, 'list_assets', { folder: 'Agents', subfolders: true })
  assert.deepEqual(listed.data.assets.map((a: any) => a._id), [a1._id])
  assert.equal(listed.data.assets[0].folder, sub.data.folder.id)
  assert.equal((await mcp(writer, 'list_assets', { folder: 'Agents' })).data.assets.length, 0)
  const renamed = await mcp(writer, 'update_asset_folder', { action: 'rename', folder: 'Agents/Drafts', name: 'Review' })
  assert.equal(renamed.data.folder.path, 'Agents / Review')
  const tree = await mcp(writer, 'list_asset_folders', {})
  assert.ok(tree.data.folders.some((f: any) => f.path === 'Agents / Review' && f.assetCount === 1))
  const noConfirm = await mcp(writer, 'update_asset_folder', { action: 'delete', folder: 'Agents', moveTo: 'root' })
  assert.equal(noConfirm.isError, true, 'delete needs confirm: true (or a dry run)')
  const notEmpty = await mcp(writer, 'update_asset_folder', { action: 'delete', folder: 'Agents', confirm: true })
  assert.equal(notEmpty.data.code, 'asset_folder_not_empty')
  const del = await mcp(writer, 'update_asset_folder', { action: 'delete', folder: 'Agents', moveTo: 'root', confirm: true })
  assert.ok(!del.isError, JSON.stringify(del.data))
  assert.equal(del.data.movedFolders.length, 1)
  // upload_asset { folder } (bytes go through the upload route)
  const b64 = (await png('#9a9')).toString('base64')
  const upl = await mcp(writer, 'upload_asset', { base64: b64, filename: 'agent.png', kind: 'image', folder: 'Review' })
  assert.ok(!upl.isError, JSON.stringify(upl.data))
  assert.equal(upl.data.asset.folder, renamed.data.folder.id)
  // Annotations.
  const listTools = await h.call('POST', '/mcp?toolsets=all', { token: writer, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tools = new Map((listTools.json.result.tools as any[]).map((t) => [t.name, t]))
  assert.ok(!tools.has('move_assets'), 'one tool moves assets: update_assets { folder }')
  for (const [name, ro, destructive] of [['list_asset_folders', true, false], ['update_asset_folder', false, true]] as const) {
    const t = tools.get(name)
    assert.ok(t, name)
    assert.equal(t.annotations.readOnlyHint, ro, name)
    assert.equal(t.annotations.destructiveHint, destructive, name)
  }
  // 0.121 (FAM-3): one write tool with an action; move and a missing argument.
  for (const old of ['create_asset_folder', 'rename_asset_folder', 'delete_asset_folder']) assert.ok(!tools.has(old), old)
  const box = await mcp(writer, 'update_asset_folder', { action: 'create', name: 'Box' })
  const moveDry = await mcp(writer, 'update_asset_folder', { action: 'move', folder: 'Box', parent: 'Review', dryRun: true })
  assert.equal(moveDry.data.folder.path, 'Review / Box', JSON.stringify(moveDry.data))
  const moved2 = await mcp(writer, 'update_asset_folder', { action: 'move', folder: box.data.folder.id, parent: 'Review' })
  assert.equal(moved2.data.folder.path, 'Review / Box')
  const missing = await mcp(writer, 'update_asset_folder', { action: 'rename', folder: 'Review' })
  assert.equal(missing.data.code, 'bad_request')
  assert.match(missing.data.hint, /rename: folder, name/)
})

test('denials: anonymous, read-only, another dataset scope, private datasets', async () => {
  const folder = await mkdir('Locked')
  const reader = await h.token(['content:read'])
  const other = await h.token(['content:read', 'assets:write'], { datasets: ['staging'] })
  // Anonymous: nothing, not even the list.
  for (const [m, path, body] of [['GET', F, undefined], ['POST', F, { name: 'x' }], ['PATCH', `${F}/${folder.id}`, { name: 'y' }], ['DELETE', `${F}/${folder.id}`, undefined], ['POST', `${P}/assets/production/bulk`, { action: 'update', ids: [a1._id], folder: 'root' }]] as const) {
    const r = await h.call(m, path, { anonymous: true, body })
    assert.equal(r.status, 401, `${m} ${path}`)
  }
  // A reader lists but cannot change.
  assert.equal((await h.call('GET', F, { token: reader })).status, 200)
  for (const [m, path, body] of [['POST', F, { name: 'x' }], ['PATCH', `${F}/${folder.id}`, { name: 'y' }], ['DELETE', `${F}/${folder.id}`, undefined], ['POST', `${P}/assets/production/bulk`, { action: 'update', ids: [a1._id], folder: 'root' }]] as const) {
    const r = await h.call(m, path, { token: reader, body })
    assert.equal(r.status, 403, `${m} ${path}`)
    assert.equal(r.json.error.code, 'forbidden')
  }
  assert.equal((await h.call('POST', `${P}/assets/images/production?folder=Locked`, { token: reader, raw: new Uint8Array(await png('#777')), headers: { 'content-type': 'image/png' } })).status, 403)
  // A token limited to staging cannot touch production's folders.
  assert.equal((await h.call('GET', F, { token: other })).status, 403)
  assert.equal((await h.call('POST', F, { token: other, body: { name: 'x' } })).status, 403)
  assert.equal((await h.call('GET', `${P}/assets/staging/folders`, { token: other })).status, 200)
  // MCP denials.
  for (const [name, args] of [['update_asset_folder', { action: 'create', name: 'x' }], ['update_asset_folder', { action: 'rename', folder: folder.id, name: 'y' }], ['update_asset_folder', { action: 'delete', folder: folder.id, confirm: true }], ['update_assets', { ids: [a1._id], folder: 'root' }]] as const) {
    const r = await mcp(reader, name, args)
    assert.equal(r.isError, true, name)
  }
  assert.equal((await mcp(other, 'list_asset_folders', { dataset: 'production' })).isError, true, 'outside the token\'s datasets')
  // Private datasets: folders work for members, anonymous callers get nothing.
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'vault', visibility: 'private' } })).status, 201)
  const vf = await mkdir('Secret', undefined, `${P}/assets/vault/folders`)
  assert.equal((await h.call('GET', `${P}/assets/vault/folders`, { anonymous: true })).status, 404) // TES-743
  assert.equal((await h.call('GET', `${P}/assets/vault?folder=${vf.id}`, { anonymous: true })).status, 404)
  // Folders are per dataset: production does not know vault's folder.
  assert.equal((await h.call('GET', `${P}/assets/production?folder=${vf.id}`)).status, 404)
})

// ---------------------------------------------------------------- review fixes (R1–R3, R5, R7–R9)
test('R1: deleting with moveTo is not refused by the deleted folder\'s own name', async () => {
  const same = await mkdir('Same')
  await mkdir('Same', same.id)
  const r = await h.call('DELETE', `${F}/${same.id}?moveTo=root`)
  assert.equal(r.status, 200, r.text)
  assert.ok((await h.call('GET', F)).json.folders.some((f: any) => f.path === 'Same' && f.id !== same.id), 'the child is now at the top level')
})

test('R2: a blank, empty or slashes-only folder argument is 404 with a hint, never the top level', async () => {
  const box = await mkdir('Box')
  const a = await upload('#111', `?folder=${box.id}`)
  for (const folder of ['  ', '', '/', ' // ']) {
    const r = await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a._id], folder } })
    assert.equal(r.status, 404, JSON.stringify(folder))
    assert.equal(r.json.error.code, 'asset_folder_not_found')
    assert.match(r.json.error.hint, /root/)
  }
  assert.equal((await h.call('POST', F, { body: { name: 'x', parent: '   ' } })).status, 404)
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get(a._id)!.folder, box.id, 'the file did not move')
  // "root" still means the top level.
  assert.equal((await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a._id], folder: 'root' } })).status, 200)
})

test('R3: names are NFC without zero-width characters; siblings and paths compare on that form', async () => {
  const nfc = await h.call('POST', F, { body: { name: 'Café' } })
  assert.equal(nfc.status, 201)
  const nfd = await h.call('POST', F, { body: { name: 'Café' } })
  assert.equal(nfd.status, 409, 'the same name in NFD')
  assert.equal(nfd.json.error.code, 'asset_folder_exists')
  assert.equal((await h.call('POST', F, { body: { name: 'CAFÉ​' } })).status, 409, 'case and a zero-width space do not make it different')
  const zw = await h.call('POST', F, { body: { name: 'Pre​ss­ kit﻿' } })
  assert.equal(zw.json.folder.name, 'Press kit')
  const sub = await mkdir('Inside', nfc.json.folder.id)
  const byPath = await h.call('GET', `${F}/${encodeURIComponent('café/INSIDE')}`)
  assert.equal(byPath.json.folder?.id, sub.id)
  const renamed = await h.call('PATCH', `${F}/${zw.json.folder.id}`, { body: { name: 'Café' } })
  assert.equal(renamed.status, 409, 'a rename is checked the same way')
})

test('R5: a createOrReplace keeps the folder; an unset or a null moves the file to the top level', async () => {
  const keep = await mkdir('Keep')
  const a = await upload('#444', `?folder=${keep.id}`)
  const doc = () => h.app.store.load(h.app.dataset(h.app.project(h.pid))).get(a._id)!
  const mutate = (m: unknown) => h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [m] } })
  const replace = await mutate({ createOrReplace: { _id: a._id, _type: 'separe.imageAsset', altText: 'new alt' } })
  assert.ok(replace.status < 300, replace.text)
  assert.equal(doc().folder, keep.id)
  assert.equal(doc().altText, 'new alt')
  await mutate({ patch: { id: a._id, unset: ['folder'] } })
  assert.equal(doc().folder, undefined)
  await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a._id], folder: keep.id } })
  await mutate({ patch: { id: a._id, set: { folder: null } } })
  assert.equal(doc().folder, undefined)
  await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [a._id], folder: keep.id } })
  await mutate({ createOrReplace: { _id: a._id, _type: 'separe.imageAsset', folder: null } })
  assert.equal(doc().folder, undefined, 'an explicit null in a replace clears it too')
})

test('R7, R8: an upload into a folder is one commit, also for a private file', async () => {
  const box = await mkdir('Uploads')
  const a = await upload('#666', `?folder=${box.id}`)
  const hist = await h.call('GET', `${P}/data/history/production/documents/${a._id}`)
  assert.equal(hist.json.revisions.length, 1, JSON.stringify(hist.json.revisions))
  const text = (s: string) => ({ raw: new TextEncoder().encode(s), headers: { 'content-type': 'text/plain' } })
  const priv = await h.call('POST', `${P}/assets/files/production?folder=${box.id}&private=true&filename=a.txt`, text('secret notes'))
  assert.equal(priv.status, 201, priv.text)
  assert.equal(priv.json.document.private, true)
  assert.equal(priv.json.document.folder, box.id)
  // The same private file again, into another folder: it stays where it is.
  const other = await mkdir('Elsewhere')
  const again = await h.call('POST', `${P}/assets/files/production?folder=${other.id}&private=true&filename=a.txt`, text('secret notes'))
  assert.equal(again.json.document.folder, box.id)
})

test('R9: "root" and id-like names are refused with a hint', async () => {
  for (const name of ['root', 'ROOT', 'fld_abc', 'fld_0123456789']) {
    const r = await h.call('POST', F, { body: { name } })
    assert.equal(r.status, 400, name)
    assert.equal(r.json.error.code, 'invalid_folder_name')
    assert.match(r.json.error.hint, /reserved|top level/)
  }
  assert.equal((await h.call('POST', F, { body: { name: 'Root files' } })).status, 201)
})
