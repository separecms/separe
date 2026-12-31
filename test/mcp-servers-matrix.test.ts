// TES-1012: the proof that a custom MCP server shows what it was given and nothing else. A project is full of marks (the
// word LEAK) outside the server: other types, documents its filter leaves out, private documents and fields, drafts,
// another dataset, files, comments, people, restricted documents. Every tool a server can offer runs with every kind of
// credential and many arguments, and no answer may hold a mark. A tool without a row here fails the test.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { securityHarness, type Res } from './security-helpers.ts'
import { SERVER_TOOL_NAMES } from '../src/mcp-servers/tool-names.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const S = `/v1/projects/${pid}/mcp-servers`
const PW = { currentPassword: 'owner-password-1' }
const ok = (r: Res) => { assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const M = 'LEAK'
const ref = (id: string, weak = true) => ({ _type: 'reference', _ref: id, ...(weak ? { _weak: true } : {}) })

ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'product', title: 'Product', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'slug', type: 'slug', options: { source: 'title' }, validation: { unique: true } }, { name: 'status', type: 'string' }, { name: 'text', type: 'text' },
    { name: 'cost', type: 'string', visibility: 'private' }, { name: 'photo', type: 'image' }, { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'product' }, { type: 'secret' }] }] }, { name: 'maker', type: 'reference', to: [{ type: 'secret' }] },
    { name: 'secretCount', type: 'rollup', options: { relation: 'secrets', calc: 'count' } }, { name: 'secretTitles', type: 'rollup', options: { relation: 'secrets', property: 'title', calc: 'show_original' } }, { name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', people: true }] }] }] },
  { name: 'guide', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'product', type: 'reference', to: [{ type: 'product' }] }] },
  { name: 'secret', title: `${M}-type-title`, type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }, { name: 'product', type: 'reference', to: [{ type: 'product' }], inverse: { name: 'secrets', title: 'Secrets' } }] },
] } } }))
ok(await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { permalinks: { product: { pattern: '/p/{slug}' }, secret: { pattern: `/${M.toLowerCase()}/{slug}` } } } } }))
const upload = async (name: string, red: number) => { const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: red, g: 0, b: 0 } } }).png().toBuffer(); const r = await call('POST', `/p/${pid}/v1/assets/images/production?filename=${name}`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } }); return (ok(r).document ?? r.json.asset)._id as string }
const seen = await upload('shown.png', 10), unseen = await upload(`${M}-file.png`, 200)
assert.notEqual(seen, unseen)
const mutate = (mutations: unknown[], ds = 'production') => call('POST', `/p/${pid}/v1/data/mutate/${ds}`, { body: { mutations } })
ok(await mutate([
  { create: { _id: 'x1', _type: 'secret', title: `${M} other type`, slug: { _type: 'slug', current: 'leak-x1' } } },
  { create: { _id: 'p3', _type: 'product', title: `${M} filtered out`, slug: { _type: 'slug', current: `${M.toLowerCase()}-slug` }, status: 'retired', photo: { _type: 'image', asset: ref(unseen, false) } } },
  { create: { _id: 'p2', _type: 'product', title: 'Second', slug: { _type: 'slug', current: 'second' }, status: 'active' } },
  { create: { _id: 'p1', _type: 'product', title: 'Kettle', slug: { _type: 'slug', current: 'kettle' }, status: 'active', text: 'Boils water', body: [{ _type: 'block', _key: 'k', children: [{ _type: 'span', _key: 's', text: 'Ask ' }, { _type: 'mention', _key: 'm', user: app.admin.userByEmail('owner@sec.test')!.id }] }], cost: `${M} private field`, photo: { _type: 'image', asset: ref(seen, false) },
    related: [{ _key: 'a', ...ref('p2') }, { _key: 'b', ...ref('p3') }, { _key: 'c', ...ref('x1') }], maker: ref('x1') } },
  { create: { _id: 'drafts.p1', _type: 'product', title: `Kettle ${M} unpublished`, slug: { _type: 'slug', current: 'kettle' }, status: 'active' } },
  { create: { _id: 'drafts.p4', _type: 'product', title: `${M} only a draft`, status: 'active' } },
  { create: { _id: 'g1', _type: 'guide', title: 'Open guide', product: ref('p1') } },
  { create: { _id: 'g2', _type: 'guide', _visibility: 'private', title: `${M} private guide`, product: ref('p1') } },
  { create: { _id: 'x2', _type: 'secret', title: `${M} points at p1`, product: ref('p1') } },
]))
// An older published version, a deleted document and a comment.
ok(await mutate([{ patch: { id: 'p2', set: { text: `${M} an older version` } } }]))
ok(await mutate([{ patch: { id: 'p2', unset: ['text'] } }]))
ok(await mutate([{ create: { _id: 'p9', _type: 'product', title: `${M} deleted`, status: 'active' } }]))
ok(await mutate([{ delete: { id: 'p9' } }]))
ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } }))
ok(await mutate([{ create: { _id: 'p1', _type: 'product', title: `${M} staging`, status: 'active' } }], 'staging'))
await call('POST', `/v1/projects/${pid}/comments`, { body: { dataset: 'production', documentId: 'p1', body: `${M} comment` } })

const reads = { product: { filter: 'status == "active"' }, guide: {} }
const make = async (title: string, definition: Record<string, unknown>) => ok(await call('POST', S, { body: { title, definition: { perMinute: 600, ...definition } } })).server as { id: string; url: string; tools: string[] }
const token = async (server: string, access = 'server') => ok(await call('POST', `${S}/${server}/tokens`, { body: { label: 't', access, ...PW } })).secret as string

/** Connects an app with OAuth to a server as the owner: the access token. */
async function oauth(url: string): Promise<string> {
  const redirect = 'http://localhost/callback'
  const client = ok(await call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'App', redirect_uris: [redirect], token_endpoint_auth_method: 'none' } })).client_id
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: url })
  const at = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  const request = new URL(at.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const info = ok(await call('GET', `/v1/oauth/requests/${request}`))
  assert.equal(info.server.allowed, true)
  const yes = ok(await call('POST', `/v1/oauth/requests/${request}/approve`, { body: { ...PW, permissions: info.requested } }))
  return ok(await call('POST', '/oauth/token', { anonymous: true, headers: { 'content-type': 'application/x-www-form-urlencoded' },
    raw: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(yes.redirectTo).searchParams.get('code')!, code_verifier: verifier, redirect_uri: redirect, client_id: client, resource: url }).toString() })).access_token
}

const rpc = (url: string, bearer: string, method: string, params?: unknown) => call('POST', new URL(url).pathname, { token: bearer, body: { jsonrpc: '2.0', id: 1, method, params } })
const tool = async (url: string, bearer: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(url, bearer, 'tools/call', { name, arguments: args })
  assert.notEqual(r.status, 429, 'a refused call proves nothing')
  return { status: r.status, text: r.text, error: r.json.error ?? r.json.result?.structuredContent?.error ?? null, data: r.json.result?.structuredContent }
}

/** Where an answer holds a mark ('' when nowhere). What the caller wrote themselves comes back in errors and does not count, nor does `own`. */
function leaks(text: string, args: unknown, own: string[] = []): string {
  const said: string[] = [...own]
  const walk = (v: unknown): void => { if (typeof v === 'string') said.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk) }
  walk(args)
  let t = text.replace(/<\/?mark>/g, '')
  for (const x of said.sort((a, b) => b.length - a.length)) for (const y of [JSON.stringify(JSON.stringify(x).slice(1, -1)).slice(1, -1), JSON.stringify(x).slice(1, -1), x]) if (/leak/i.test(y)) t = t.replaceAll(y, '')
  return /.{0,120}leak.{0,60}/i.exec(t)?.[0] ?? ''
}
/** Drafts of a server's own documents, for the servers that show drafts. */
const DRAFTS = [`Kettle ${M} unpublished`, `${M} only a draft`, 'leak-only-a-draft']

/** Every tool with arguments that look for what is outside: by id, by reference, by count, by order, by address. */
const HIDDEN = ['x1', 'x2', 'p3', 'p4', 'p9', 'g2', 'drafts.p1', 'drafts.p4', unseen]
const TRIES: Record<string, Record<string, unknown>[]> = {
  get_project_context: [{}],
  get_schema: [{}, { type: 'product' }, { type: 'guide' }, { type: 'secret' }],
  query: [
    '*', '*[]{...}', '*[_type == "secret"]', '*[_type == "product"]', '*[_type == "product"]{..., related[]->, maker->, photo{asset->}}', '*[_id == "p1"][0]{"r": *[references("p1")], "m": maker->title, "t": related[]->title}',
    '*[_id in ["x1","p3","p4","g2","p9"]]', '*[_id in path("drafts.**")]', '*[_type match "sec*"]', 'array::unique(*[]._type)', '*[_type == "separe.imageAsset"]', '*[_type == "separe.fileAsset"]', '*[defined(cost)]{cost}',
    '*[_type == "product"]{"u": separe::url("x1", "en"), "v": separe::url(maker, "en"), "w": separe::url("p3", "en")}', '*[_type == "product"] | score(title match "LEAK*") {title, _score}', '*[title match "*LEAK*"]', '*[_type == "guide"]{..., product->{..., maker->}}',
  ].map((query) => ({ query })),
  search_documents: [{ q: 'leak' }, { q: M }, { q: 'kettle' }, { q: 'lea' }, { q: 'laek' }, { q: 'unpublished' }, { q: 'private' }, { q: 'points', pageSize: 100 }],
  get_document: [...HIDDEN, 'p1', 'p2', 'g1', seen].map((id) => ({ id })),
  list_assets: [{}, { q: 'leak' }, { kind: 'image', pageSize: 100 }, { kind: 'file' }],
  validate_document: [...HIDDEN, 'p1'].map((id) => ({ id })),
  create_document: [{ type: 'secret', attributes: { title: 'x' }, dryRun: true }, { type: 'product', attributes: { title: 'New', status: 'retired' }, dryRun: true }, { type: 'product', attributes: { title: 'New', maker: 'x1', slug: { _type: 'slug', current: 'leak-slug' } }, dryRun: true }, { type: 'product', attributes: { nope: 1 }, dryRun: true }],
  edit_document: [...HIDDEN, 'p2'].map((id) => ({ id, set: { text: 'changed' }, dryRun: true })).concat([{ id: 'p2', set: { status: 'retired' } as never, dryRun: true }, { id: 'p2', set: { slug: { _type: 'slug', current: 'leak-slug' } } as never, dryRun: true }]),
  discard_draft: HIDDEN.map((id) => ({ ids: [id], dryRun: true })),
  publish: [...HIDDEN.map((id) => ({ ids: [id], dryRun: true })), { ids: ['p2'], dryRun: true }],
  unpublish: [...HIDDEN.map((id) => ({ ids: [id], dryRun: true })), { ids: ['p2'], dryRun: true }],
}

const website = await make('Website', { access: 'read', types: reads })
const writer = await make('Writer', { access: 'publish', types: { product: { filter: 'status == "active"', write: true }, guide: { write: true } } })
const drafts = await make('Drafts', { access: 'read', perspective: 'drafts', types: reads, media: 'library' })

test('a tool without a row in this matrix cannot be offered', () => {
  assert.deepEqual(Object.keys(TRIES).sort(), [...SERVER_TOOL_NAMES].sort())
})

test('published content: no answer of any tool, with any credential, holds anything from outside', async () => {
  const bearers = { token: await token(website.id), 'read token': await token(website.id, 'read'), oauth: await oauth(website.url) }
  for (const [kind, bearer] of Object.entries(bearers)) {
    const listed = await rpc(website.url, bearer, 'tools/list')
    assert.equal(leaks(listed.text, null), '', `${kind}: tools/list`)
    assert.deepEqual(ok(listed).result.tools.map((t: { name: string }) => t.name).sort(), [...website.tools].sort())
    assert.ok(!(await rpc(website.url, bearer, 'initialize', { protocolVersion: '2025-11-25' })).text.includes(M))
    for (const name of SERVER_TOOL_NAMES) for (const args of TRIES[name]) {
      const r = await tool(website.url, bearer, name, args)
      assert.equal(leaks(r.text, args), '', `${kind}: ${name} ${JSON.stringify(args)}`)
      assert.ok(!r.text.includes('usr_'), `${kind}: ${name}: who works on a document is nobody's business outside`)
      if (!website.tools.includes(name)) assert.ok(r.error, `${kind}: ${name} is not offered`)
    }
  }
})

test('what a server shows is there, and what it hides is as if it did not exist', async () => {
  const t = await token(website.id)
  const q = async (query: string) => (await tool(website.url, t, 'query', { query })).data.result
  assert.equal(await q('count(*[_type == "product"])'), 2)
  assert.equal(await q('count(*[_type == "secret"])'), 0)
  assert.deepEqual(await q('*[_id == "p1"][0]{secretCount, secrets, secretTitles}'), { secretCount: null, secrets: null, secretTitles: null }, "relations and rollups over hidden types say nothing")
  assert.equal(await q('count(*[_type in ["product","guide","secret"]])'), 3)
  assert.deepEqual(await q('*[_id == "p1"][0]{title, cost, "maker": maker->title, "related": related[]->title}'), { title: 'Kettle', cost: null, maker: null, related: ['Second', null, null] })
  assert.deepEqual((await q('*[_type == "separe.imageAsset"]{_id}')).map((d: { _id: string }) => d._id), [seen])
  const gone = (await tool(website.url, t, 'get_document', { id: 'nothing-here' })).error
  for (const id of ['x1', 'p3', 'p4', 'g2']) assert.deepEqual((await tool(website.url, t, 'get_document', { id })).error, JSON.parse(JSON.stringify(gone).replaceAll('nothing-here', id)))
  assert.equal((await tool(website.url, t, 'search_documents', { q: 'leak' })).data.total, 0)
  assert.equal((await tool(website.url, t, 'search_documents', { q: 'kettle' })).data.total, 1)
  const ctx = (await tool(website.url, t, 'get_project_context')).data
  assert.deepEqual(ctx.types.map((x: { name: string; documents: number }) => [x.name, x.documents]), [['product', 2], ['guide', 1]])
})

test('a server that writes sees drafts inside its filter only, and moves nothing in or out of it', async () => {
  for (const bearer of [await token(writer.id), await oauth(writer.url)]) {
    for (const name of SERVER_TOOL_NAMES) for (const args of TRIES[name]) {
      const r = await tool(writer.url, bearer, name, args)
      assert.equal(leaks(r.text, args, DRAFTS), '', `${name} ${JSON.stringify(args)}`)
    }
    for (const id of ['x1', 'p3', 'g2']) for (const [name, args] of [['edit_document', { id, set: { title: 'x' } }], ['publish', { ids: [id] }], ['unpublish', { ids: [id] }], ['discard_draft', { ids: [id] }]] as const) {
      const r = (await tool(writer.url, bearer, name, args)).error
      const gone = (await tool(writer.url, bearer, name, JSON.parse(JSON.stringify(args).replaceAll(id, 'nothing-here')))).error
      assert.ok(r, `${name} ${id}`)
      assert.deepEqual(r, JSON.parse(JSON.stringify(gone).replaceAll('nothing-here', id)), `${name} ${id}: the same answer as for a document that is not there`)
    }
    assert.equal((await tool(writer.url, bearer, 'edit_document', { id: 'p2', set: { status: 'retired' } })).error.code, 'field_not_writable')
    assert.ok((await tool(writer.url, bearer, 'create_document', { type: 'product', attributes: { title: 'Out', status: 'retired' } })).error)
    // A reference to a hidden document says no more than one to nothing.
    const points = async (to: string) => (await tool(writer.url, bearer, 'create_document', { type: 'product', attributes: { title: 'Points', maker: to }, dryRun: true })).text.replaceAll(to, '<id>').replace(/drafts\.[0-9a-z-]{8,}|"transactionId[^,]*,|[0-9a-f-]{36}/gi, '')
    assert.match(await points('x1'), /reference_not_visible/)
    assert.equal(await points('x1'), await points('zz'))
    const related = async (to: string) => (await tool(writer.url, bearer, 'edit_document', { id: 'p2', set: { related: [{ _type: 'reference', _ref: to }] }, dryRun: true })).text.replaceAll(to, '<id>')
    for (const hidden of ['x1', 'p3', 'g2']) assert.equal(await related(hidden), await related('zz'))
    assert.equal((await tool(writer.url, bearer, 'edit_document', { id: 'p2', set: { related: [{ _type: 'reference', _ref: 'p1' }] }, dryRun: true })).error, null)
    assert.equal((await tool(writer.url, bearer, 'edit_document', { id: 'p1', set: { text: 'Boils' }, dryRun: true })).error, null, 'references it had stay')
    const made = await tool(writer.url, bearer, 'create_document', { type: 'product', attributes: { title: 'New one' } })
    assert.equal(made.error, null, made.text)
    assert.equal((await tool(writer.url, bearer, 'query', { query: '*[title == "New one"][0].status' })).data.result, 'active', 'a new document starts inside the filter')
  }
  const read = await token(writer.id, 'read')
  for (const [name, args] of [['create_document', { type: 'product', attributes: { title: 'no' } }], ['edit_document', { id: 'p2', set: { text: 'no' } }], ['publish', { ids: ['p2'] }], ['unpublish', { ids: ['p2'] }]] as const) assert.ok((await tool(writer.url, read, name, args)).error, `a read token: ${name}`)
})

test('drafts, the whole library: still no other type, filter, private document or field', async () => {
  const t = await token(drafts.id)
  for (const name of SERVER_TOOL_NAMES) for (const args of TRIES[name]) {
    const r = await tool(drafts.url, t, name, args)
    assert.equal(leaks(r.text, args, [...DRAFTS, `${M}-file.png`]), '', `${name} ${JSON.stringify(args)}`)
  }
})

test('nothing but tools: resources, prompts, tasks and subscriptions are not there', async () => {
  const t = await token(website.id)
  for (const m of ['resources/list', 'resources/templates/list', 'resources/read', 'prompts/list', 'prompts/get', 'tasks/list', 'tasks/get', 'subscriptions/listen', 'completion/complete']) {
    const r = await rpc(website.url, t, m, { uri: `separe://${pid}/schema`, name: 'x' })
    assert.equal(r.json.error?.code, -32601, `${m}: ${r.text}`)
  }
  for (const name of ['call_api', 'call_tool', 'get_settings', 'list_tokens', 'mutate', 'list_projects', 'whoami', 'get_history', 'list_comments']) assert.equal((await tool(website.url, t, name, {})).error.data?.code, 'unknown_tool', name)
})

test('the views follow a write: a document that leaves the filter is gone at once, one that enters is there', async () => {
  const t = await token(website.id)
  const titles = async () => ({ q: (await tool(website.url, t, 'query', { query: '*[_type == "product"] | order(title asc).title' })).data.result, s: (await tool(website.url, t, 'search_documents', { q: 'second' })).data.total,
    files: (await tool(website.url, t, 'list_assets')).data.assets.map((x: { id: string }) => x.id) })
  assert.deepEqual(await titles(), { q: ['Kettle', 'Second'], s: 1, files: [seen] })
  ok(await mutate([{ patch: { id: 'p2', set: { status: 'retired' } } }]))
  assert.deepEqual(await titles(), { q: ['Kettle'], s: 0, files: [seen] })
  ok(await mutate([{ patch: { id: 'p2', set: { status: 'active', photo: { _type: 'image', asset: ref(unseen, false) } } } }]))
  assert.deepEqual((await titles()).files.sort(), [seen, unseen].sort(), 'a file follows the documents that use it')
  ok(await mutate([{ patch: { id: 'p2', unset: ['photo'] } }]))
  assert.deepEqual(await titles(), { q: ['Kettle', 'Second'], s: 1, files: [seen] })
  assert.ok(app)
})
