// TES-982: what may not give a private media file away: the bytes a deleted dataset leaves in the storage, a percent-encoded
// path in call_api, folder writes without the grant, copies at a CDN after a quiet write, names in the activity log, and
// the difference between "private" and "not there" in answers. The rule and the read paths are in
// test/media-visibility.test.ts and test/media-visibility-reads.test.ts, the approvals in test/media-visibility-agents.test.ts.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { PRIVATE_MEDIA } from '../src/auth/permissions.ts'
import { purger } from '../src/cache/index.ts'
import { assetCacheTag } from '../src/cache/http.ts'
import { routePath } from '../src/lib/route-path.ts'
import { parseCall } from '../src/mcp/api.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const P = `/p/${pid}/v1`
const A = `${P}/assets/production`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
let shade = 0
const png = async () => new Uint8Array(await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: (shade += 17) % 256, g: (shade * 3) % 256, b: 33 } } }).png().toBuffer())
const up = async (query = '', dataset = 'production', raw?: Uint8Array) => ok(await call('POST', `${P}/assets/images/${dataset}${query}`, { raw: (raw ?? await png()) as BodyInit }), 201).document as { _id: string; url: string; assetId: string }
const mkdir = async (name: string, extra: Record<string, unknown> = {}) => ok(await call('POST', `${A}/folders`, { body: { name, ...extra } }), 201).folder.id as string
const visibility = async (ids: string[], v: string) => ok(await call('POST', `${A}/bulk`, { body: { action: 'update', ids, visibility: v } }))
const seen = async (id: string) => (await call('GET', `${A}/${id}`)).json.asset.visibility as string
const path = (u: string) => new URL(u).pathname
const get = (u: string, o: Record<string, unknown> = { anonymous: true }) => call('GET', path(u), o)
const cover = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: id } })
const deploy = async (types: unknown[]) => ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } }))
const PAGE = { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }
await deploy([PAGE])
const ALL = ['content:read', 'content:write', 'content:publish', 'assets:write']
const GRANT = { types: { read: ['*', PRIVATE_MEDIA], write: null } }
const plain = await h.token(ALL), grant = await h.token(ALL, GRANT)
const member = await h.member('reader@denials.test', 'viewer')
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  assert.ok(r.json.result, r.text)
  return r.json.result.structuredContent ?? JSON.parse(r.json.result.content[0].text)
}

// ---------------------------------------------------------------- 1. deleted datasets
test('a deleted dataset opens none of its files, whatever dataset the address names', async () => {
  for (const [name, vis] of [['vault', 'private'], ['shop', 'public']] as const) {
    ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name, visibility: vis } }), 201)
    const f = await up(vis === 'public' ? '?visibility=private' : '', name)
    assert.equal((await get(f.url)).status, 403, name)
    const del = await call('DELETE', `/v1/projects/${pid}/datasets/${name}?confirm=${name}`, { body: { confirm: name } })
    assert.ok(del.status < 300, del.text)
    assert.ok(await app.blobs.exists(app.blobKey(pid, `images/${path(f.url).split('/').pop()}`)), 'the bytes stay in the storage')
    for (const ds of [name, 'production', 'never-was']) {
      const u = path(f.url).replace(`/${name}/`, `/${ds}/`)
      for (const o of [{ anonymous: true }, { token: grant }, {}]) for (const q of ['', '?w=10', '?original=1', '?dl=1']) assert.equal((await call('GET', u + q, o)).status, 404, `${name}: ${u}${q}`)
    }
  }
})

test('a picture only the schema names is for people who read the schema, and never public', async () => {
  // An import brings such a picture without a media file: only its bytes are here.
  const bytes = await png()
  const f = await up('', 'production', bytes)
  const file = path(f.url).split('/').pop()!
  ok(await call('DELETE', `${A}/${f._id}`))
  await app.blobs.put(app.blobKey(pid, `images/${file}`), bytes)
  assert.equal((await get(f.url, {})).status, 404, 'no schema names it')
  await deploy([PAGE, { name: 'hero', type: 'object', title: 'Hero', preview: { image: path(f.url) }, fields: [{ name: 'title', type: 'string' }] }])
  const shown = await get(f.url, { cookie: member.cookie })
  assert.equal(shown.status, 200)
  assert.match(shown.headers.get('cache-control') ?? '', /private, no-store/)
  assert.equal(shown.headers.get('cache-tag'), null)
  assert.equal((await get(f.url)).status, 404)
  assert.equal((await get(f.url, { token: await h.token(['analytics:read']) })).status, 404)
  await deploy([PAGE])
  assert.equal((await get(f.url, {})).status, 404)
})

// ---------------------------------------------------------------- 2. one spelling of a path in call_api
test('call_api: a percent-encoded path is judged as the route it reaches', async () => {
  const dir = await mkdir('Encoded', { visibility: 'private' })
  await up(`?folder=${dir}`)
  const f = await up('?visibility=private')
  ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.enc', _type: 'page', title: 'Enc' } }] } }))
  const base = `/p/${pid}/v1`
  const open = { action: 'update', ids: [f._id], visibility: 'public' }
  const calls: [string, string, unknown][] = [
    ['POST', `${base}/assets/production/bul%6B`, open], ['POST', `${base}/%61ssets/production/bulk`, open], ['POST', `${base}/assets/production/bul%6b`, open],
    ['PATCH', `${base}/assets/production/%66olders/${dir}`, { visibility: 'public' }],
    ['POST', `${base}/data/mutat%65/production`, { mutations: [{ createOrReplace: { _id: 'enc', _type: 'page', title: 'Live' } }] }],
    ['POST', `${base}/data/%61ctions/production`, { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'enc', draftId: 'drafts.enc' }] }],
  ]
  const policy = await h.token(ALL, { ...GRANT, policy: { requireApproval: ['content.publish'] } })
  for (const [method, p, body] of calls) {
    const r = await tool(policy, 'call_api', { method, path: p, body, confirm: true })
    assert.equal(r.status, 'approval_required', `${p}: ${JSON.stringify(r).slice(0, 300)}`)
  }
  assert.equal(await seen(f._id), 'private')
  assert.equal(((await call('GET', `${A}/folders`)).json.folders as { id: string; visibility: string }[]).find((x) => x.id === dir)!.visibility, 'private')
  assert.equal(ok(await call('GET', `${P}/data/query/production?query=${encodeURIComponent('count(*[_id == "enc"])')}`, { anonymous: true })).result, 0)
})

test('call_api: what has two readings is refused with a hint; ids and names that need encoding still work', async () => {
  for (const p of ['bul%256B', '%2e%2e/x', 'a%2Fb', 'a%5Cb', 'a\\b', 'a%zz', 'a%', 'a%00', '%C3', '../x', './x', '/x', 'a?b=1', 'a#b']) {
    assert.throws(() => routePath(`/p/x/v1/${p}`), (e: any) => e.status === 400 && e.code === 'invalid_path' && !!e.hint, p)
  }
  for (const [given, want] of [
    ['/p/x/v1/assets/production/folders/Annual%20reports', '/p/x/v1/assets/production/folders/Annual%20reports'],
    ['/p/x/v1/a/100%25%20wool', '/p/x/v1/a/100%25%20wool'], ['/p/x/v1/a/what%3F%23', '/p/x/v1/a/what%3F%23'],
    ['/p/x/v1/a/%C5%BDlt%C3%BD', '/p/x/v1/a/%C5%BDlt%C3%BD'], ['/p/x/v1/a/a@b:c,d', '/p/x/v1/a/a@b:c,d'], ['/p/x/v1/a/a%40b%3Ac', '/p/x/v1/a/a@b:c'], ['/p/x/v1/a/drafts.x_1', '/p/x/v1/a/drafts.x_1'],
  ]) assert.equal(routePath(given), want)
  assert.equal(parseCall({ method: 'POST', path: '/p/x/v1/data/mutat%65/production', body: { mutations: [] } }).path, '/p/x/v1/data/mutate/production')
  const dir = await mkdir('Annual reports 100%')
  const r = await tool(grant, 'call_api', { method: 'PATCH', path: `${A}/folders/${encodeURIComponent('Annual reports 100%')}`, body: { name: 'Reports' }, confirm: true })
  assert.equal(JSON.stringify(r).includes(dir), true, JSON.stringify(r))
})

// ---------------------------------------------------------------- 3. folder writes
test('folder writes: a private folder is unknown without the grant, and no answer names it or its files', async () => {
  const secret = await mkdir('Merger Acme', { visibility: 'private' }), inner = await mkdir('Contracts', { parent: secret }), open = await mkdir('Shared')
  const hiddenInside = await mkdir('Codename Falcon', { parent: open, visibility: 'private' })
  const f = await up(`?folder=${open}&visibility=private`), g = await up(`?folder=${open}`)
  const NAMES = [secret, inner, hiddenInside, f._id, 'Contracts', 'Falcon']
  const quiet = (r: { text: string }, sent = '') => { for (const x of NAMES) if (!sent.includes(x)) assert.equal(r.text.includes(x), false, `${x} in ${r.text}`) }
  const patch = (id: string, body: unknown, token = plain) => call('PATCH', `${A}/folders/${encodeURIComponent(id)}`, { body, token })
  for (const id of [secret, inner, 'Merger Acme', hiddenInside]) for (const body of [{ name: 'X' }, { parent: 'root' }, { visibility: 'public' }, { visibility: 'private', dryRun: true }]) {
    const r = await patch(id, body)
    assert.deepEqual([r.status, r.json.error.code], [404, 'asset_folder_not_found'], id)
    quiet(r, id)
  }
  // As a parent, a target of a move, of a delete and of an upload.
  for (const r of [
    await call('POST', `${A}/folders`, { body: { name: 'New', parent: secret }, token: plain }), await patch(open, { parent: secret }), await call('DELETE', `${A}/folders/${open}?moveTo=${secret}`, { token: plain }),
    await call('POST', `${A}/bulk`, { body: { action: 'update', ids: [g._id], folder: secret }, token: plain }), await call('POST', `${P}/assets/images/production?folder=${secret}`, { raw: await png() as BodyInit, token: plain }),
  ]) { assert.deepEqual([r.status, r.json.error.code], [404, 'asset_folder_not_found'], r.text); quiet(r, secret) }
  // A name taken by a private folder is said to be taken, without its id or its spelling.
  for (const r of [await call('POST', `${A}/folders`, { body: { name: 'merger acme' }, token: plain }), await patch(open, { name: 'merger acme' })]) {
    assert.equal(r.json.error.code, 'asset_folder_exists')
    assert.equal(r.text.includes('Merger Acme') || r.text.includes(secret), false, r.text)
  }
  // What is inside and private is only said to be there.
  const full = await call('DELETE', `${A}/folders/${open}`, { token: plain })
  assert.deepEqual([full.json.error.code, full.json.error.details], ['asset_folder_not_empty', { id: open, assets: 1, folders: 0, hidden: true }])
  const dry = await call('DELETE', `${A}/folders/${open}?moveTo=root&dryRun=true`, { token: plain })
  assert.deepEqual([dry.status, dry.json.movedAssets, dry.json.movedFolders, dry.json.hidden], [200, [g._id], [], true])
  quiet(dry)
  // With content:publish missing, the refusal counts the files; it names them only to who may see them.
  const noPublish = await h.token(['content:read', 'assets:write'])
  const closed = await mkdir('Closed'), inClosed = await up(`?folder=${closed}`)
  ok(await call('PATCH', `${A}/folders/${closed}`, { body: { visibility: 'private' } }))
  const refused = await patch(closed, { visibility: 'public' }, noPublish)
  assert.equal(refused.status, 404)
  assert.equal(refused.text.includes(inClosed._id), false)
  // MCP: the same.
  for (const args of [{ action: 'visibility', folder: secret, visibility: 'public' }, { action: 'rename', folder: 'Merger Acme', name: 'Y' }, { action: 'move', folder: open, parent: secret }, { action: 'create', name: 'Z', parent: secret }, { action: 'delete', folder: secret, moveTo: 'root', dryRun: true }]) {
    const r = await tool(plain, 'update_asset_folder', args)
    assert.equal(r.error?.code, 'asset_folder_not_found', JSON.stringify(r))
    assert.equal(JSON.stringify(r).includes('Contracts'), false)
  }
  assert.equal((await tool(grant, 'update_asset_folder', { action: 'rename', folder: secret, name: 'Merger Acme 2' })).folder.id, secret)
})

// ---------------------------------------------------------------- 5. copies at a CDN
test('the CDN forgets a file that a restore or a quiet promotion closes, and again a moment later', async () => {
  const settings = app.admin.project(pid)!.settings
  const sent: string[][] = []
  const p = purger(app), was = [p.send, p.againMs] as const
  p.send = async (_u, init) => { sent.push(JSON.parse(init.body).tags); return { status: 200, text: '{}' } }
  p.againMs = 20
  const purges = (id: string) => sent.filter((t) => t.includes(assetCacheTag(pid, id))).length
  const wait = () => new Promise((r) => setTimeout(r, 80))
  try {
    ok(await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { cache: { purge: { provider: 'generic', url: 'https://purge.example.com/x' } } } } }))
    const f = await up('?visibility=private')
    const snap = ok(await call('POST', `/v1/projects/${pid}/snapshots`, { body: { datasets: ['production'] } }), 201).snapshot.id
    await visibility([f._id], 'public')
    assert.equal((await get(f.url)).status, 200)
    await wait(); sent.length = 0
    ok(await call('POST', `/v1/projects/${pid}/snapshots/${snap}/restore`, { body: { schema: false } }))
    await wait()
    assert.equal((await get(f.url)).status, 403)
    assert.equal(purges(f.assetId), 2, JSON.stringify(sent))
    // A promotion that tells nobody (notify is off by default).
    ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'public' } }), 201)
    const raw = await png()
    const here = await up('', 'production', raw)
    await up('?visibility=private', 'staging', raw)
    sent.length = 0
    ok(await call('POST', `/v1/projects/${pid}/datasets/staging/promote`, { body: { to: 'production', mode: 'overwrite' } }))
    await wait()
    assert.equal(await seen(here._id), 'private')
    assert.ok(purges(here.assetId) >= 1, JSON.stringify(sent))
  } finally { [p.send, p.againMs] = was; app.admin.updateProject(pid, { settings }); await call('DELETE', `/v1/projects/${pid}/datasets/staging?confirm=staging`, { body: { confirm: 'staging' } }) }
})

test('a file that turns private while a size of it is made does not leave with public caching', async () => {
  const f = await up()
  const asked = [get(`${f.url}`), h.http.request(`http://cms.test${path(f.url)}?w=33&fm=png`), h.http.request(`http://cms.test${path(f.url)}?w=34&fm=png`, { headers: { authorization: `Bearer ${grant}` } })] as const
  await visibility([f._id], 'private')
  const [plainUrl, anonymous, granted] = await Promise.all(asked)
  // The write above commits before the transforms are done; nobody without the right gets the file, nothing is public.
  for (const r of [plainUrl, anonymous]) {
    assert.equal(r.status, 403)
    assert.equal(/public/.test(r.headers.get('cache-control') ?? ''), false)
  }
  assert.equal(granted.status, 200)
  assert.match(granted.headers.get('cache-control') ?? '', /private/)
  assert.equal(granted.headers.get('cache-tag'), null)
})

// ---------------------------------------------------------------- 7. names in the activity log
test('the activity log: no name of a private folder is written, and older names are hidden from who may not see them', async () => {
  const reader = await h.token(['content:read', 'activity:read', 'assets:write'])
  const trusted = await h.token(['content:read', 'activity:read', 'assets:write'], GRANT)
  const log = async (o: Record<string, unknown>) => { await new Promise((r) => setTimeout(r, 40)); return ok(await call('GET', `/v1/projects/${pid}/activity?pageSize=100`, o)) && (await call('GET', `/v1/projects/${pid}/activity?pageSize=100`, o)).text }
  const dir = await mkdir('Project Heron', { visibility: 'private' })
  ok(await call('PATCH', `${A}/folders/${dir}`, { body: { name: 'Project Osprey' } }))
  await tool(grant, 'update_asset_folder', { action: 'rename', folder: 'Project Osprey', name: 'Project Kestrel' })
  await tool(grant, 'call_api', { method: 'PATCH', path: `${A}/folders/${encodeURIComponent('Project Kestrel')}`, body: { name: 'Project Merlin' }, confirm: true })
  await tool(grant, 'update_asset_folder', { action: 'move', folder: 'Project Merlin', parent: 'Project Nowhere' })
  await mkdir('Project Condor', { visibility: 'private' })
  assert.equal((await tool(grant, 'update_asset_folder', { action: 'rename', folder: 'Project Merlin', name: 'Project Condor' })).error.code, 'asset_folder_exists')
  await tool(grant, 'call_api', { method: 'PATCH', path: `${A}/%66olders/${encodeURIComponent('Project Merlin')}`, body: { visibility: 'private' }, confirm: true })
  const everybody = await log({})
  for (const name of ['Heron', 'Osprey', 'Kestrel', 'Merlin', 'Condor', 'Nowhere']) assert.equal(everybody.includes(name), false, `${name} was written to the log`)
  assert.ok(everybody.includes(dir), 'the event itself is there')
  // Public when it was logged, private now.
  const later = await mkdir('Plan Tundra')
  const f = await up(`?folder=${later}&filename=tundra-budget.png`), own = await up('?filename=taiga-budget.png')
  for (const o of [{ token: reader }, { token: trusted }]) assert.match(await log(o), /Plan Tundra/)
  ok(await call('PATCH', `${A}/folders/${later}`, { body: { visibility: 'private' } }))
  await visibility([own._id], 'private')
  const hidden = await log({ token: reader })
  for (const x of ['Tundra', 'tundra-budget', 'taiga-budget', f._id, own._id, later]) assert.equal(hidden.includes(x), false, x)
  for (const o of [{ token: trusted }, { cookie: h.owner.cookie }]) { const t = await log(o); assert.match(t, /Plan Tundra/); assert.match(t, /tundra-budget/) }
  await visibility([own._id], 'public')
  assert.match(await log({ token: reader }), /taiga-budget/)
})

// ---------------------------------------------------------------- 8. private or not there
test('warm, validation and writes answer a private file like an unknown one without the grant', async () => {
  const f = await up('?visibility=private')
  const none = f._id.replace(/[a-f0-9]{8}/, 'deadbeef')
  const warm = async (token: string, id: string) => JSON.stringify(ok(await call('POST', `${A}/warm`, { body: { assetIds: [id], dryRun: true }, token }))).replaceAll(id, 'ID')
  assert.equal(await warm(plain, f._id), await warm(plain, none))
  assert.notEqual(await warm(grant, f._id), await warm(grant, none))
  const check = async (token: string, id: string) => JSON.stringify(ok(await call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'leak', _type: 'page', title: 'L', cover: cover(id) }] }, token }))).replaceAll(id, 'ID')
  assert.match(await check(plain, f._id), /asset_missing/)
  assert.equal(await check(plain, f._id), await check(plain, none))
  assert.match(await check(grant, f._id), /asset_private/)
  const write = async (token: string, _id: string, id: string) => { const r = await call('POST', `${P}/data/mutate/production?dryRun=true`, { body: { mutations: [{ createOrReplace: { _id, _type: 'page', title: 'L', cover: cover(id) } }] }, token }); return [r.status, r.text.replaceAll(id, 'ID').replace(/"(transactionId|_rev|_createdAt|_updatedAt)":"[^"]*"/g, '')] }
  for (const id of ['leak', 'drafts.leak']) assert.deepEqual(await write(plain, id, f._id), await write(plain, id, none), id)
  assert.equal((await write(plain, 'leak', f._id))[0], 422)
  assert.equal((await write(grant, 'leak', f._id))[0], 200)
})

test('a page that uses a private file stays editable for a token without the grant, and its stored state stays true', async () => {
  const f = await up('?visibility=private')
  const mutate = (mutations: unknown[], token?: string) => call('POST', `${P}/data/mutate/production`, { body: { mutations }, ...(token ? { token } : {}) })
  ok(await mutate([{ createOrReplace: { _id: 'held', _type: 'page', title: 'Held', cover: cover(f._id) } }]))
  ok(await mutate([{ patch: { id: 'held', set: { title: 'Edited' } } }], plain))
  const [checked] = ok(await call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'held', _type: 'page', title: 'Edited', cover: cover(f._id) }] }, token: plain })).results
  assert.equal(checked.valid, true, JSON.stringify(checked))
  // A member's draft with a private file: the token's edit is told it is missing; the stored result stays the member's.
  ok(await mutate([{ createOrReplace: { _id: 'drafts.mine', _type: 'page', title: 'Mine', cover: cover(f._id) } }]))
  const r = ok(await mutate([{ patch: { id: 'drafts.mine', set: { title: 'Touched' } } }], plain))
  assert.match(JSON.stringify(r.validation ?? r), /asset_missing/)
  assert.equal((await call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'mine', draftId: 'drafts.mine' }] }, token: plain })).status, 422)
  ok(await call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'mine', draftId: 'drafts.mine' }] } }))
})

test('versions: a file replaced by a private one is private too, so no query names the new one', async () => {
  const raw = await png()
  const priv = await up('?visibility=private', 'production', raw), pub = await up()
  const r = ok(await call('POST', `${A}/${pub._id}/replace`, { raw: raw as BodyInit }), 201)
  assert.deepEqual([r.newId, r.visibility], [priv._id, 'private'])
  const q = `${P}/data/query/production?query=${encodeURIComponent('*[_type == "separe.imageAsset"]')}`
  for (const o of [{ anonymous: true }, { token: plain }]) assert.equal((await call('GET', q, o)).text.includes(priv._id), false)
  assert.deepEqual([await seen(pub._id), await seen(priv._id)], ['private', 'private'])
  assert.equal((await get(pub.url)).status, 403)
  // Opened again as one file.
  await visibility([priv._id], 'public')
  assert.deepEqual([await seen(pub._id), await seen(priv._id)], ['public', 'public'])
  // A newer version from another dataset for a file that is private here is private.
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'next', visibility: 'public' } }), 201)
  const old = await png()
  const here = await up('?visibility=private', 'production', old), there = await up('', 'next', old)
  const newer = ok(await call('POST', `${P}/assets/next/${there._id}/replace`, { raw: await png() as BodyInit }), 201).newId as string
  ok(await call('POST', `/v1/projects/${pid}/datasets/next/promote`, { body: { to: 'production', mode: 'overwrite' } }))
  assert.deepEqual([await seen(here._id), await seen(newer)], ['private', 'private'])
  assert.equal((await call('GET', q, { anonymous: true })).text.includes(here._id), false)
})

// ---------------------------------------------------------------- the paths around it
test('comments, the agent guide and "see as" follow the right to the file', async () => {
  const f = await up('?visibility=private&title=Quokka&filename=quokka.png')
  ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'talk', _type: 'page', title: 'Talk' } }] } }))
  // A comment: a token without the grant can neither attach the file nor start a thread on it.
  const say = (body: Record<string, unknown>, token: string) => call('POST', `${P}/comments/production`, { body: { body: 'Look', ...body }, token })
  const commenter = await h.token(ALL), blind = await say({ documentId: 'talk', attachments: [{ assetId: f._id }] }, commenter)
  assert.equal(blind.status, 404, blind.text)
  assert.equal(blind.text.includes('quokka'), false)
  assert.ok((await say({ documentId: f._id }, commenter)).status >= 400)
  // The guide for agents describes the model: no file and no folder is in it.
  ok(await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { exposeSchema: true } } }))
  for (const o of [{ anonymous: true }, { token: plain }]) { const t = (await call('GET', `${P}/llms.txt`, o)).text; assert.equal(t.includes(f._id) || t.includes('Quokka'), false) }
  // "See as": what the other person may open, no more.
  const outsider = await h.member('outsider@denials.test', 'viewer')
  assert.equal(ok(await call('POST', '/v1/see-as', { body: { userId: outsider.user.id, projectId: pid } }), 201).seeAs.user.id, outsider.user.id)
  try { assert.equal((await get(f.url, {})).status, 200, 'a member who reads content sees private files') } finally { await call('DELETE', '/v1/see-as') }
})
