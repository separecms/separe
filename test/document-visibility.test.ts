// TES-455: visibility per document. Types with `perDocumentVisibility` let each document be public or private
// (`_visibility`); the type's `visibility` is the default. Part 1 checks the schema and the visibility action (permissions,
// dry runs, the "only the action changes it" rule); part 2 tries every read path as the principals that must not see a
// private document (anonymous, a read token without the grant, a write-only token, a scoped role, an agent token);
// part 3 the side channels (webhooks, live events, the public ETag, URLs, sitemaps, llms.txt).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { changesPublished } from '../src/mcp/policy.ts'
import { publicEvent } from '../src/webhooks/worker.ts'

const h = await securityHarness({}, { plugins: ['builtin:geo', 'builtin:seo'] })
test.after(async () => { await h.app.plugins.dispose(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const slug = (current: string) => ({ _type: 'slug', current })
const mcp = (token: string, name: string, args: Record<string, unknown>, toolsets = 'all') =>
  h.call('POST', `/mcp?toolsets=${toolsets}`, { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await mcp(token, name, args)
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const anon: Auth = { anonymous: true }
const query = async (q: string, auth: Auth = anon, perspective = 'published', params: Record<string, unknown> = {}) => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective, params } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const act = (actions: unknown[], auth: Auth = {}, dryRun = false) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions, ...(dryRun ? { dryRun } : {}) } })
const setVisibility = (id: string, visibility: unknown, auth: Auth = {}, dryRun = false) => act([{ actionType: 'separe.action.document.visibility', publishedId: id, visibility }], auth, dryRun)
const mutate = (mutations: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
const create = (type: string, id: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]

const SCHEMA = { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'post', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
  { name: 'kb', type: 'document', visibility: 'private', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'featured', type: 'reference', to: [{ type: 'post' }] }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] }

test('setup: a public type and a private type with per-document visibility, URLs and a site', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  assert.equal((await h.call('PUT', `/v1/projects/${h.pid}/sites`, { body: { sites: [{ id: 'main', name: 'Site', url: 'https://site.test' }] } })).status, 200)
  const lang = { id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }
  const r = await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [lang], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}' }, kb: { pattern: '/kb/{slug}' }, page: { pattern: '/{slug}' } } } } })
  assert.equal(r.status, 200, r.text)
  const w = await act([
    ...create('author', 'ann', { name: 'Ann' }),
    ...create('post', 'open', { title: 'Open post', slug: slug('open'), author: { _type: 'reference', _ref: 'ann' } }),
    ...create('post', 'secret', { title: 'SECRET POST', slug: slug('secret'), author: { _type: 'reference', _ref: 'ann' } }),
    ...create('kb', 'shared', { title: 'Shared answer', slug: slug('shared') }),
    ...create('kb', 'internal', { title: 'INTERNAL KB', slug: slug('internal') }),
    ...create('page', 'home', { title: 'Home', slug: slug('home'), featured: { _type: 'reference', _ref: 'secret' } }),
  ])
  assert.equal(w.status, 200, w.text)
  assert.equal((await setVisibility('secret', 'private')).status, 200)
  assert.equal((await setVisibility('shared', 'public')).status, 200)
})

// ------------------------------------------------------------------------------------------------ schema and action

test('meta-validation: document types only, never forms, a boolean', async () => {
  const bad = async (types: unknown[], match: RegExp) => {
    const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [...SCHEMA.types, ...types] }, dryRun: true } })
    assert.notEqual(r.status, 200, r.text)
    assert.match(r.text, match)
  }
  await bad([{ name: 'box', type: 'object', perDocumentVisibility: true, fields: [{ name: 'x', type: 'string' }] }], /Only document types can have per-document visibility/)
  await bad([{ name: 'contact', type: 'document', visibility: 'private', perDocumentVisibility: true, form: { enabled: true }, fields: [{ name: 'x', type: 'string' }] }], /Form types cannot have per-document visibility/)
  await bad([{ name: 'odd', type: 'document', perDocumentVisibility: 'yes', fields: [{ name: 'x', type: 'string' }] }], /perDocumentVisibility must be true or false/)
})

test('the visibility action: content:publish, opt-in types, valid values; every version at once; dry runs change nothing', async () => {
  const writer = await h.token(['content:read', 'content:write'])
  const denied = await setVisibility('open', 'private', { token: writer })
  assert.equal(denied.status, 403, denied.text)
  const viewer = await h.member('viewer@vis.test', 'viewer')
  assert.equal((await setVisibility('open', 'private', { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403)
  const notOptIn = await setVisibility('home', 'private')
  assert.equal(notOptIn.status, 422)
  assert.equal(notOptIn.json.error.code, 'visibility_not_per_document')
  assert.match(notOptIn.json.error.hint, /perDocumentVisibility/)
  const invalid = await setVisibility('open', 'secret')
  assert.equal(invalid.status, 400)
  assert.equal(invalid.json.error.code, 'invalid_visibility')
  assert.equal((await setVisibility('nope', 'private')).status, 404)
  // Dry run: the answer, no change.
  const dry = await setVisibility('open', 'private', {}, true)
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(await query('count(*[_id == "open"])'), 1)
  // A draft and the published version change together, without a publish.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'open', patch: { set: { title: 'Open post (edited)' } } }])).status, 200)
  assert.equal((await setVisibility('open', 'private')).status, 200)
  assert.deepEqual(await query('*[_id in ["open", "drafts.open"]]{_id, _visibility, title} | order(_id asc)', {}, 'raw'), [
    { _id: 'drafts.open', _visibility: 'private', title: 'Open post (edited)' }, { _id: 'open', _visibility: 'private', title: 'Open post' }])
  assert.equal(await query('count(*[_id == "open"])'), 0)
  const hist = await h.call('GET', `${P}/data/history/production/documents/open`)
  assert.equal(hist.json.revisions[0].kind, 'visibility')
  // null: back to the type default (public for posts).
  assert.equal((await setVisibility('open', null)).status, 200)
  assert.equal(await query('count(*[_id in ["open", "drafts.open"] && defined(_visibility)])', {}, 'raw'), 0)
  assert.equal(await query('count(*[_id == "open"])'), 1)
  assert.equal((await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.open' }])).status, 200)
  // The agent policy treats it as publishing.
  assert.equal(changesPublished({ actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'open', visibility: 'private' }] }), true)
})

test('TES-552: the visibility action as a session, a granted token and a token without the grant', async () => {
  const raw = (id: string) => query(`*[_id == "${id}"][0]._visibility`, {}, 'raw')
  // The owner's session: both ways, on the private document.
  assert.equal((await setVisibility('secret', 'public')).status, 200)
  assert.equal((await setVisibility('secret', 'private')).status, 200)
  // A full-permission token (the editor role) has the default scope types.read ["*"]: no private content. The private
  // document does not exist for it, with the same 404 and hint as an id that does not exist at all.
  const roleToken = async (extra: Record<string, unknown>) => (await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'tes-552', role: 'editor', ...extra } })).json.secret as string
  const editor = await roleToken({})
  const hidden = await setVisibility('secret', 'public', { token: editor })
  const missing = await setVisibility('nope', 'public', { token: editor })
  assert.equal(hidden.status, 404, hidden.text)
  assert.deepEqual(hidden.json.error, { ...missing.json.error, message: 'Document secret not found' })
  assert.match(hidden.json.error.hint, /Private documents .* whose type the credential was not granted/)
  assert.equal(await raw('secret'), 'private')
  // It may not make a document private either: it would lose it (and could not make it public again). Dry runs too.
  for (const dryRun of [true, false]) {
    const r = await setVisibility('open', 'private', { token: editor }, dryRun)
    assert.equal(r.status, 403, r.text)
    assert.equal(r.json.error.code, 'visibility_hides_document')
    assert.deepEqual(r.json.error.details, { id: 'open', type: 'post' })
    assert.match(r.json.error.hint, /types: \{ read: \["\*", "post"\] \}/)
  }
  // `null` on a public document of a private type is the same request (the type default is private).
  assert.equal((await setVisibility('shared', null, { token: editor })).json.error.code, 'visibility_hides_document')
  assert.equal(await raw('open'), null)
  assert.equal(await raw('shared'), 'public')
  // A change that keeps the document readable still works.
  assert.equal((await setVisibility('open', 'public', { token: editor })).status, 200)
  assert.equal((await setVisibility('open', null, { token: editor })).status, 200)
  // MCP answers the same.
  assert.match((await tool(editor, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'secret', visibility: 'public' }] })).text, /Document secret not found/)
  assert.match((await tool(editor, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'open', visibility: 'private' }] })).text, /visibility_hides_document/)
  // A token whose scope names the type reads its private documents and may write them: both ways, drafts included.
  const granted = await roleToken({ types: { read: ['*', 'post'] } })
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'secret', patch: { set: { title: 'SECRET POST, edited' } } }], { token: granted })).status, 200)
  const pub = await setVisibility('secret', 'public', { token: granted })
  assert.equal(pub.status, 200, pub.text)
  assert.deepEqual(pub.json.results.map((x: { id: string }) => x.id).sort(), ['drafts.secret', 'secret'])
  assert.equal(pub.json.visibility[0].effectiveVisibility, 'public')
  assert.equal((await setVisibility('secret', 'private', { token: granted })).status, 200)
  assert.deepEqual(await query('*[_id in ["secret", "drafts.secret"]]._visibility', {}, 'raw'), ['private', 'private'])
  // Its grant names posts only: private kb documents stay missing for it.
  assert.equal((await setVisibility('internal', 'public', { token: granted })).status, 404)
  assert.equal((await setVisibility('shared', 'private', { token: granted })).json.error.code, 'visibility_hides_document')
  assert.equal((await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.secret' }])).status, 200)
})

test('ordinary writes never change visibility; a new document may bring it; copies and translations keep it', async () => {
  // A patch that tries: kept, with a warning that names the action.
  const p = await mutate([{ patch: { id: 'secret', set: { _visibility: 'public', title: 'SECRET POST' } } }])
  assert.equal(p.status, 200, p.text)
  assert.equal(p.json.warnings[0].code, 'visibility_unchanged')
  assert.match(p.json.warnings[0].hint, /separe\.action\.document\.visibility|set_document_visibility/)
  // A full replace without the field: kept.
  assert.equal((await mutate([{ createOrReplace: { _id: 'secret', _type: 'post', title: 'SECRET POST', slug: slug('secret'), author: { _type: 'reference', _ref: 'ann' } } }])).status, 200)
  // Draft, edit, publish: kept.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'secret', patch: { set: { title: 'SECRET POST' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'secret' }])).status, 200)
  assert.equal(await query('*[_id == "secret"][0]._visibility', {}, 'raw'), 'private')
  // A new document may be created private in one step; invalid values are refused.
  assert.equal((await mutate([{ create: { _id: 'born-private', _type: 'post', title: 'BORN PRIVATE', _visibility: 'private' } }])).status, 200)
  assert.equal(await query('count(*[_id == "born-private"])'), 0)
  assert.equal((await mutate([{ create: { _id: 'bad-vis', _type: 'post', title: 'x', _visibility: 'hidden' } }])).json.error.code, 'invalid_visibility')
  // Types without per-document visibility drop the field.
  assert.equal((await mutate([{ create: { _id: 'pg2', _type: 'page', title: 'x', _visibility: 'private' } }])).status, 200)
  assert.equal(await query('*[_id == "pg2"][0]._visibility', {}, 'raw'), null)
  // A duplicate of a private document is private.
  const dup = await act([{ actionType: 'separe.action.document.duplicate', publishedId: 'secret', newId: 'secret-copy' }])
  assert.equal(dup.status, 200, dup.text)
  assert.equal(await query('*[_id == "drafts.secret-copy"][0]._visibility', {}, 'raw'), 'private')
  await mutate([{ delete: { id: 'drafts.secret-copy' } }, { delete: { id: 'born-private' } }, { delete: { id: 'pg2' } }])
})

// ------------------------------------------------------------------------------------------------ read paths

/** Everything an outsider may try; `n` is what a principal that cannot read private documents must get. */
async function outsider(auth: Auth, label: string) {
  const r = await query('{"posts": *[_type == "post"]._id, "kb": *[_type == "kb"]._id, "all": count(*[_type in ["post", "kb"]]), "byId": *[_id == "secret"], "deref": *[_id == "home"][0].featured->title, "refs": count(*[references("ann")]), "byVis": count(*[_visibility == "private"]), "text": *[title match "SECRET*"]._id}', auth)
  assert.deepEqual(r, { posts: ['open'], kb: ['shared'], all: 2, byId: [], deref: null, refs: 1, byVis: 0, text: [] }, label)
  const docs = await h.call('GET', `${P}/data/doc/production/secret,internal,open`, auth)
  assert.deepEqual(docs.json.documents.map((d: { _id: string }) => d._id), ['open'], label)
}

test('anonymous readers: private documents do not exist on any query path; public ones of a private type do', async () => {
  await outsider(anon, 'anonymous')
  assert.equal((await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: '*', perspective: 'raw' } })).status, 401)
  // The schema stays public for types with public documents.
  const schema = await query('*[_type == "post"][0]{_id}')
  assert.deepEqual(schema, { _id: 'open' })
})

test('a read token without the grant reads like anonymous; the grant names the type', async () => {
  const site = await h.token(['content:read'])
  await outsider({ token: site }, 'read token')
  for (const p of ['raw', 'drafts']) assert.equal(await query('count(*[_id in ["secret", "internal", "drafts.secret"]])', { token: site }, p), 0, p)
  assert.equal((await h.call('GET', `${P}/data/info/production/secret`, { token: site })).status, 404)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/secret`, { token: site })).status, 404)
  assert.ok((await tool(site, 'get_document', { id: 'secret' })).error)
  assert.doesNotMatch((await tool(site, 'query', { query: '*[_type in ["post", "kb"]]{title}', perspective: 'raw' })).text, /SECRET|INTERNAL/)
  // Granted: the type's private documents (only that type).
  const granted = await h.token(['content:read'], { types: { read: ['*', 'post'] } })
  assert.deepEqual(await query('*[_id in ["secret", "internal"]]._id', { token: granted }), ['secret'])
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:read'], types: { read: ['*', 'nope'] } } })).status, 400)
  // Members and admin tokens read everything.
  const admin = await h.token(['admin'])
  assert.equal(await query('count(*[_id in ["secret", "internal"]])', { token: admin }), 2)
  const viewer = await h.login('viewer@vis.test', 'member-password-1')
  assert.equal(await query('count(*[_id in ["secret", "internal"]])', { cookie: viewer.cookie, csrf: viewer.csrf }), 2)
})

test('write-only tokens: no reads, no documents of types with per-document visibility, no choosing visibility', async () => {
  const forms = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  assert.equal((await h.call('POST', `${P}/data/query/production`, { token: forms, body: { query: '*[_id == "secret"]' } })).status, 403)
  const r = await mutate([{ create: { _type: 'post', title: 'x', _visibility: 'public' } }], { token: forms })
  assert.equal(r.status, 403, r.text)
  // Tokens that only create are limited to fully private types.
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:create'], types: { read: ['*'], write: ['kb'] } } })).status, 400)
})

test('scoped roles: the read scope applies; members inside it read private documents', async () => {
  const noPosts = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Pages', permissions: ['content:read', 'content:write'], types: { read: ['page', 'author'], write: ['page'] } } })
  assert.equal(noPosts.status, 201, noPosts.text)
  const m = await h.member('pages@vis.test', noPosts.json.role.id)
  const auth = { cookie: m.cookie, csrf: m.csrf }
  assert.equal(await query('count(*[_type == "post"])', auth, 'raw'), 0)
  assert.equal((await h.call('GET', `${P}/data/info/production/secret`, auth)).status, 404)
  assert.equal((await setVisibility('secret', 'public', auth)).status, 403)
  const editors = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Blog', permissions: ['content:read', 'content:write', 'content:publish'], types: { read: ['post'], write: ['post'] } } })
  const e = await h.member('blog@vis.test', editors.json.role.id)
  assert.equal(await query('count(*[_id == "secret"])', { cookie: e.cookie, csrf: e.csrf }, 'raw'), 1)
  // A scoped writer cannot change visibility outside its write scope.
  assert.equal((await setVisibility('internal', 'public', { cookie: e.cookie, csrf: e.csrf })).status, 404)
})

test('agent tokens: no private documents without the grant; the visibility action is publishing (run_document_actions)', async () => {
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'agent', projects: [h.pid], permissions: ['content:read', 'content:write'] } })
  assert.equal(pat.status, 201, pat.text)
  assert.doesNotMatch((await tool(pat.json.secret, 'query', { query: '*[_type in ["post", "kb"]]{title}', project: h.pid })).text, /SECRET|INTERNAL/)
  const r = await mcp(pat.json.secret, 'run_document_actions', { ...{ actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'open', visibility: 'private' }] }, project: h.pid })
  assert.ok(r.json.error || r.json.result?.isError, r.text) // content:publish is missing
  // An admin agent: dry run first, then for real. The action has no tool of its own (0.121, DUP-5).
  const admin = await h.token(['admin'])
  const all = await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!all.json.result.tools.some((x: { name: string }) => x.name === 'set_document_visibility'), 'one home: run_document_actions')
  assert.match((await tool(admin, 'get_schema', { format: 'guide' })).text, /separe\.action\.document\.visibility/)
  const dry = await tool(admin, 'run_document_actions', { ...{ actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'open', visibility: 'private' }] }, dryRun: true })
  assert.equal(dry.error, false, dry.text)
  assert.match(dry.text, /"effectiveVisibility": ?"private"/)
  assert.equal(await query('count(*[_id == "open"])'), 1)
  const done = await tool(admin, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'open', visibility: 'private' }] })
  assert.equal(done.error, false, done.text)
  assert.equal(await query('count(*[_id == "open"])'), 0)
  const reset = await tool(admin, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'open', visibility: null }] })
  assert.equal(reset.error, false, reset.text)
  // The content model tells agents which types choose per document.
  assert.match((await tool(admin, 'get_schema', { type: 'post' })).text, /"perDocumentVisibility":\s?true/)
})

// ------------------------------------------------------------------------------------------------ side channels

test('URLs: a private document has none (resolve 404, sitemap, separe::url, llms.txt); a shared page of a private type has one', async () => {
  const resolve = async (path: string) => (await h.call('GET', `${P}/routes/production/resolve?path=${encodeURIComponent(path)}`, anon)).json
  assert.equal((await resolve('/blog/open')).id, 'open')
  assert.equal((await resolve('/blog/secret')).status, 404)
  assert.equal((await resolve('/kb/internal')).status, 404)
  assert.equal((await resolve('/kb/shared')).id, 'shared')
  const sitemap = await h.call('GET', `${P}/routes/production/sitemap`, anon)
  const urls = JSON.stringify(sitemap.json)
  assert.match(urls, /\/blog\/open/)
  assert.match(urls, /\/kb\/shared/)
  assert.doesNotMatch(urls, /secret|internal/)
  // Even members get no URL for a private document (the website could not render it).
  assert.deepEqual(await query('{"open": separe::url("open", "en"), "secret": separe::url("secret", "en")}', {}, 'drafts'), { open: '/blog/open', secret: null })
  const llms = await h.call('GET', `/plugins/geo/${h.pid}/llms.txt`, anon)
  assert.equal(llms.status, 200, llms.text)
  assert.match(llms.text, /Open post/)
  assert.match(llms.text, /Shared answer/)
  assert.doesNotMatch(llms.text, /SECRET|INTERNAL/)
  // Making it public gives it its URL back.
  assert.equal((await setVisibility('secret', 'public')).status, 200)
  assert.equal((await resolve('/blog/secret')).id, 'secret')
  assert.equal((await setVisibility('secret', 'private')).status, 200)
  assert.equal((await resolve('/blog/secret')).status, 404)
})

test('webhooks: a document that becomes private is unpublished for public hooks; hooks with private data see the change', async () => {
  const hook = (name: string, includePrivate: boolean) => h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { name, url: 'https://hooks.example.test/x', dataset: 'production', events: ['published', 'unpublished', 'deleted'], includePrivate } })
  const pub = (await hook('public', false)).json
  const priv = (await hook('private', true)).json
  const pubId = pub.hook?.id ?? pub.id
  const privId = priv.hook?.id ?? priv.id
  assert.ok(pubId && privId, JSON.stringify(pub))
  const ops = (id: string) => h.app.admin.deliveries(id).map((d) => `${d.operation}:${d.documentId}`).reverse()
  assert.equal((await setVisibility('open', 'private')).status, 200)
  assert.equal((await mutate([{ patch: { id: 'open', set: { title: 'Open post, quietly edited' } } }])).status, 200)
  assert.equal((await setVisibility('open', 'public')).status, 200)
  assert.deepEqual(ops(pubId), ['unpublished:open', 'published:open'])
  assert.deepEqual(ops(privId), ['published:open', 'published:open', 'published:open'])
  // The public hook's "published" after the change is a create: the private version is never its "before".
  const e = publicEvent({ op: 'published', doc: { _id: 'x', _type: 'post' }, before: { _id: 'x', _type: 'post', _visibility: 'private' }, transactionId: 't' }, (d) => d._visibility === 'private')
  assert.equal(e?.before, null)
})

test('the public ETag changes when a published document changes visibility (in both directions)', async () => {
  const etag = async () => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_type == "post"]._id')}`, anon)).headers.get('etag')
  const before = await etag()
  assert.equal((await setVisibility('open', 'private')).status, 200)
  const hidden = await etag()
  assert.notEqual(hidden, before)
  // Edits of a private document do not change what the public sees.
  assert.equal((await mutate([{ patch: { id: 'open', set: { title: 'Still private' } } }])).status, 200)
  assert.equal(await etag(), hidden)
  assert.equal((await setVisibility('open', 'public')).status, 200)
  assert.notEqual(await etag(), hidden)
  assert.equal((await mutate([{ patch: { id: 'open', set: { title: 'Open post' } } }])).status, 200)
})

test('live events: anonymous listeners hear a document go private, then nothing about it', async () => {
  const res = await h.http.request(`http://cms.test${P}/data/live/production`)
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null
  const changes = async (ms: number): Promise<string[][]> => {
    const out: string[][] = []
    const until = Date.now() + ms
    for (;;) {
      const left = until - Date.now()
      if (left <= 0) return out
      pending ??= reader.read()
      const r = await Promise.race([pending, new Promise<'t'>((ok) => setTimeout(() => ok('t'), left).unref())])
      if (r === 't') return out
      pending = null
      if (r.done) return out
      buf += dec.decode(r.value, { stream: true })
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i)
        buf = buf.slice(i + 2)
        const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n')
        if (data) { const j = JSON.parse(data); if (Array.isArray(j.documentIds)) out.push(j.documentIds) }
      }
    }
  }
  await changes(150) // welcome
  assert.equal((await setVisibility('open', 'private')).status, 200)
  assert.deepEqual(await changes(400), [['open']])
  assert.equal((await mutate([{ patch: { id: 'open', set: { title: 'Private edit' } } }])).status, 200)
  assert.deepEqual(await changes(300), [])
  assert.equal((await setVisibility('open', 'public')).status, 200)
  assert.deepEqual(await changes(400), [['open']])
  await reader.cancel()
  assert.equal((await mutate([{ patch: { id: 'open', set: { title: 'Open post' } } }])).status, 200)
})

test('activity keeps no title of a private document; SEO metadata and the Studio preview refuse it', async () => {
  assert.equal((await mutate([{ create: { _id: 'diary', _type: 'post', title: 'DIARY ENTRY', slug: slug('diary'), _visibility: 'private' } }])).status, 200)
  assert.equal((await mutate([{ patch: { id: 'diary', set: { title: 'DIARY ENTRY 2' } } }])).status, 200)
  const events = await h.call('GET', `/v1/projects/${h.pid}/activity?limit=50`)
  assert.equal(events.status, 200, events.text)
  assert.match(events.text, /"id":"diary"/)
  assert.doesNotMatch(events.text, /DIARY ENTRY/)
  const prev = await h.call('GET', `${P}/preview/production/doc/secret`)
  assert.equal(prev.status, 400, prev.text)
  assert.equal(prev.json.error.code, 'preview_unavailable')
  const meta = await h.call('GET', `/plugins/seo/${h.pid}/meta?id=secret`, anon)
  assert.equal(meta.status, 404, meta.text)
  assert.doesNotMatch(meta.text, /SECRET/)
  assert.equal((await h.call('GET', `/plugins/seo/${h.pid}/meta?id=open`, anon)).status, 200)
  const card = await h.call('GET', `/plugins/og/${h.pid}/card/production/secret.jpg`, anon)
  assert.equal(card.status, 404)
})

test('releases: a version made before the document went private stays hidden; publishing the release keeps it private', async () => {
  assert.equal((await act(create('post', 'relpost', { title: 'RELEASED LATER', slug: slug('relpost') }))).status, 200)
  const rel = await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring', releaseType: 'asap' } }])
  assert.equal(rel.status, 200, rel.text)
  const rid = rel.json.releases[0].id
  assert.equal((await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'relpost', versionId: `versions.${rid}.relpost`, baseId: 'relpost' }])).status, 200)
  assert.equal((await setVisibility('relpost', 'private')).status, 200)
  const site = await h.token(['content:read'])
  assert.equal(await query('count(*[_id == "relpost"])', { token: site }, `release:${rid}`), 0)
  const membership = await h.call('GET', `${P}/releases/production/membership`, { token: site })
  assert.doesNotMatch(membership.text, /relpost/)
  assert.equal(await query('count(*[_id == "relpost"])', {}, `release:${rid}`), 1)
  // Publishing the release keeps the document private (the version cannot change who reads it).
  assert.equal((await act([{ actionType: 'sanity.action.release.publish', releaseId: rid }])).status, 200)
  assert.equal(await query('*[_id == "relpost"][0]._visibility', {}, 'raw'), 'private')
  assert.equal(await query('count(*[_id == "relpost"])'), 0)
})

test('the Trash: a deleted private document is listed for members and granted tokens only', async () => {
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: 'diary' }])).status, 200)
  const site = await h.token(['content:read'])
  const ids = async (auth: Auth) => (await h.call('GET', `${P}/trash/production`, auth)).json.items.map((i: { id: string }) => i.id)
  assert.ok((await ids({})).includes('diary'))
  assert.ok(!(await ids({ token: site })).includes('diary'))
  assert.equal((await h.call('GET', `${P}/trash/production/diary`, { token: site })).status, 404)
  const granted = await h.token(['content:read'], { types: { read: ['*', 'post'] } })
  assert.ok((await ids({ token: granted })).includes('diary'))
})
