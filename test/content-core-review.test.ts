// TES-450: end-to-end review of the content core (the write pipeline, drafts and publishing, releases and schedules,
// i18n). Each test is a bug the review found, written before its fix:
//  - reports that judged readers by type only and so named private documents of types with per-document visibility
//    (the translation matrix, a translation group, the issues report) or whole types outside a role's read scope
//    (locale coverage);
//  - a revision of a document's history read by someone who may not read that revision;
//  - schedules of deleted documents listed to readers with a type scope;
//  - documents a write changed on its own (synced translations) returned to a writer who may not read them;
//  - `ifRevisionId` of the edit action ignored on drafts; a transactionId that is not a usable string.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
type Auth = { token?: string; cookie?: string; csrf?: string }
const act = (actions: unknown[], auth: Auth = {}, extra: Record<string, unknown> = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions, ...extra } })
const mutate = (mutations: unknown[], auth: Auth = {}, extra: Record<string, unknown> = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations, ...extra } })
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const setVisibility = (id: string, visibility: string) => act([{ actionType: 'separe.action.document.visibility', publishedId: id, visibility }])
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}

const SCHEMA = { types: [
  // Document-level i18n, visibility per document, `code` copied to every translation.
  { name: 'post', type: 'document', i18n: 'document', perDocumentVisibility: true, translationSync: true, fields: [
    { name: 'title', type: 'string', validation: { required: true } }, { name: 'code', type: 'string', options: { translate: 'copy' } }] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'body', type: 'string', localized: true }] },
  { name: 'memo', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] }

let site = ''      // content:read, no private grant
let granted = ''   // content:read + the private documents of post
let notes: Auth = {} // a member whose role reads and writes notes only

test('setup: two languages, a public and a private post with translations, a role that reads notes only', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  const l = await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } })
  assert.equal(l.status, 200, l.text)
  const w = await act([
    ...create('post', 'open', { title: 'Open post', _lang: 'en' }),
    ...create('post', 'secret', { title: 'SECRET POST', _lang: 'en' }),
    ...create('note', 'n1', { title: 'Note one', body: { en: 'Body', sk: 'Telo' } }),
    ...create('memo', 'm1', { title: 'MEMO HIDDEN' }),
    // A private draft that is invalid (no title): it is in the issues report.
    { actionType: 'sanity.action.document.create', publishedId: 'hush', attributes: { _type: 'post', _lang: 'en', _visibility: 'private', code: 'HUSH-CODE' } },
  ])
  assert.equal(w.status, 200, w.text)
  assert.equal((await setVisibility('secret', 'private')).status, 200)
  // secret has a (private) Slovak draft; open has a published Slovak translation that is private.
  const t = await act([
    { actionType: 'separe.action.document.translate', publishedId: 'secret', lang: 'sk', attributes: { title: 'TAJNE' } },
    { actionType: 'separe.action.document.translate', publishedId: 'open', lang: 'sk', attributes: { title: 'SUKROMNY PREKLAD' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'open--sk' },
  ])
  assert.equal(t.status, 200, t.text)
  assert.equal((await setVisibility('open--sk', 'private')).status, 200)
  site = await h.token(['content:read'])
  granted = await h.token(['content:read'], { types: { read: ['*', 'post'] } })
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Notes', permissions: ['content:read', 'content:write'], types: { read: ['note'], write: ['note'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('notes@core.test', role.json.role?.id ?? role.json.id)
  notes = { cookie: m.cookie, csrf: m.csrf }
})

// ------------------------------------------------------------------------------------------------ reports

test('the translation matrix and a translation group list only documents the caller may read', async () => {
  const matrix = await h.call('GET', `${P}/data/translations/production?type=post`, { token: site })
  assert.equal(matrix.status, 200, matrix.text)
  assert.doesNotMatch(matrix.text, /SECRET|TAJNE|SUKROMNY|"secret|"hush|open--sk/)
  assert.deepEqual(matrix.json.types[0].groups.map((g: any) => g.id), ['open'])
  // The public source is there; its private translation is a gap, not a name.
  const group = await h.call('GET', `${P}/data/translations/production/open`, { token: site })
  assert.equal(group.status, 200, group.text)
  assert.equal(group.json.group.translations.sk, null)
  assert.doesNotMatch(group.text, /SUKROMNY/)
  assert.equal((await h.call('GET', `${P}/data/translations/production/secret`, { token: site })).status, 404)
  // MCP reads the same reports.
  const tool = await mcp(site, 'get_translation_status', { type: 'post', coverage: true })
  assert.doesNotMatch(tool.text, /SECRET|TAJNE|SUKROMNY/)
  // With the grant (and for members) nothing is missing.
  const full = await h.call('GET', `${P}/data/translations/production?type=post`, { token: granted })
  assert.deepEqual(full.json.types[0].groups.map((g: any) => g.id).sort(), ['hush', 'open', 'secret'])
  assert.equal(full.json.types[0].groups.find((g: any) => g.id === 'open').translations.sk.title, 'SUKROMNY PREKLAD')
  const owner = await h.call('GET', `${P}/data/translations/production/open`)
  assert.equal(owner.json.group.translations.sk.id, 'open--sk')
})

test('locale coverage counts what the caller may read: no types outside a read scope, no private documents', async () => {
  const scoped = await h.call('GET', `${P}/i18n/coverage/production`, notes)
  assert.equal(scoped.status, 200, scoped.text)
  assert.deepEqual(Object.keys(scoped.json.types), ['note'])
  for (const l of scoped.json.locales) assert.deepEqual(l.documents, {}, 'post is outside the role')
  const en = (r: any) => r.json.locales.find((l: any) => l.id === 'en')
  // The token without the grant counts the one public group; the owner counts all three.
  assert.deepEqual(en(await h.call('GET', `${P}/i18n/coverage/production`, { token: site })).documents.post, { available: 1, expected: 1 })
  assert.deepEqual(en(await h.call('GET', `${P}/i18n/coverage/production`)).documents.post, { available: 3, expected: 3 })
})

test('the issues report leaves out private documents of types with per-document visibility', async () => {
  const owner = await h.call('GET', `${P}/data/issues/production`)
  assert.deepEqual(owner.json.documents.map((d: any) => d.id), ['drafts.hush'])
  const r = await h.call('GET', `${P}/data/issues/production`, { token: site })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.documents, [])
  assert.deepEqual((await h.call('GET', `${P}/data/issues/production`, { token: granted })).json.documents.map((d: any) => d.id), ['drafts.hush'])
  assert.doesNotMatch((await mcp(site, 'validate_documents', {})).text, /hush/)
})

// ------------------------------------------------------------------------------------------------ history

test('a revision is returned only to callers who may read that revision', async () => {
  // The id m1 is used again by a type the role reads; the revision of the memo it once was stays out of reach.
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/m1`, notes)).status, 404)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: 'm1' }])).status, 200)
  assert.equal((await act(create('note', 'm1', { title: 'A note now' }))).status, 200)
  const list = await h.call('GET', `${P}/data/history/production/documents/m1`, notes)
  assert.equal(list.status, 200, list.text)
  const seen: string[] = []
  for (const rev of list.json.revisions.filter((x: any) => !x.deleted)) {
    const one = await h.call('GET', `${P}/data/history/production/documents/m1?revision=${rev.rev}`, notes)
    assert.doesNotMatch(one.text, /MEMO HIDDEN/)
    seen.push(one.status === 200 ? one.json.document._type : String(one.status))
  }
  assert.deepEqual(seen, ['note', '404'])
  // The same for a revision from the time a document was private.
  assert.equal((await setVisibility('secret', 'public')).status, 200)
  const hist = await h.call('GET', `${P}/data/history/production/documents/secret`, { token: site })
  assert.equal(hist.status, 200, hist.text)
  const then = hist.json.revisions.find((x: any) => x.kind === 'visibility' && !x.deleted)
  const priv = (await h.call('GET', `${P}/data/history/production/documents/secret?revision=${hist.json.revisions.at(-1).rev}`, { token: site }))
  assert.equal(priv.status, 200, 'the first revision was public')
  const all = await Promise.all(hist.json.revisions.map((x: any) => h.call('GET', `${P}/data/history/production/documents/secret?revision=${x.rev}`, { token: site })))
  for (const r of all) if (r.status === 200) assert.notEqual(r.json.document._visibility, 'private')
  assert.ok(all.some((r) => r.status === 404), 'the private revisions answer 404')
  assert.ok(then)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/secret?revision=${hist.json.revisions.find((x: any) => !x.deleted).rev}`, { token: granted })).status, 200)
  assert.equal((await setVisibility('secret', 'private')).status, 200)
})

// ------------------------------------------------------------------------------------------------ schedules

test('schedules of a deleted document are listed only to callers who read every type', async () => {
  assert.equal((await act(create('memo', 'm2', { title: 'Memo two' }, false))).status, 200)
  const s = await h.call('POST', `${P}/schedules/production`, { body: { documentId: 'm2', action: 'publish', at: new Date(Date.now() + 3_600_000).toISOString() } })
  assert.equal(s.status, 201, s.text)
  const ids = async (auth: Auth) => (await h.call('GET', `${P}/schedules/production`, auth)).json.schedules.map((x: any) => x.documentId)
  assert.deepEqual(await ids(notes), [], 'a memo: outside the role')
  assert.equal((await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.m2' }])).status, 200)
  assert.deepEqual(await ids(notes), [], 'still hidden when its type can no longer be told')
  assert.deepEqual(await ids({ token: site }), [])
  assert.deepEqual(await ids({}), ['m2'])
  // TES-519: the discard deleted the document, which cancelled its schedule.
  assert.equal((await h.call('GET', `${P}/schedules/production`)).json.schedules[0].state, 'cancelled')
})

// ------------------------------------------------------------------------------------------------ writes

test('documents a write changes on its own come back only when the writer may read them', async () => {
  const writer = await h.token(['content:read', 'content:write', 'content:publish'])
  const edit = [{ actionType: 'sanity.action.document.edit', publishedId: 'open', patch: { set: { code: 'C-1' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'open' }]
  // The private translation open--sk follows its source's `code`; the writer has no grant for private posts.
  const dry = await act(edit, { token: writer }, { dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.doesNotMatch(dry.text, /SUKROMNY/)
  const r = await act(edit, { token: writer }, { returnDocuments: true })
  assert.equal(r.status, 200, r.text)
  assert.doesNotMatch(r.text, /SUKROMNY/)
  assert.deepEqual(r.json.documents.map((d: any) => d._id), ['open'])
  // It was synced all the same, and a writer who may read it gets it back.
  const stored = await h.call('GET', `${P}/data/doc/production/open--sk`)
  assert.equal(stored.json.documents[0].code, 'C-1')
  const again = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'open', patch: { set: { code: 'C-2' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'open' }], {}, { returnDocuments: true })
  assert.deepEqual(again.json.documents.map((d: any) => d._id).sort(), ['open', 'open--sk'])
})

test('the edit action honours ifRevisionId on a draft, like on a release version', async () => {
  const first = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'n1', patch: { set: { title: 'Mine' } } }], {}, { returnDocuments: true })
  assert.equal(first.status, 200, first.text)
  const rev = first.json.documents[0]._rev
  const stale = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'n1', ifRevisionId: 'not-the-rev', patch: { set: { title: 'Lost update' } } }])
  assert.equal(stale.status, 409, stale.text)
  assert.equal(stale.json.error.code, 'revision_mismatch')
  assert.equal(stale.json.error.details.current, rev)
  assert.match(stale.json.error.hint, /read the document again/)
  const ok = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'n1', ifRevisionId: rev, patch: { set: { title: 'Theirs, on top of mine' } } }])
  assert.equal(ok.status, 200, ok.text)
  // Without a draft the guard is the published revision the draft starts from.
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'n1' }])).status, 200)
  const pub = (await h.call('GET', `${P}/data/doc/production/n1`)).json.documents[0]
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'n1', ifRevisionId: 'old', patch: { set: { title: 'x' } } }])).status, 409)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'n1', ifRevisionId: pub._rev, patch: { set: { title: 'From published' } } }])).status, 200)
})

test('a transactionId is a short string: anything else is 400, never a 500 or an empty revision', async () => {
  const patch = [{ patch: { id: 'drafts.n1', set: { title: 'T' } } }]
  for (const bad of [{ evil: 1 }, 7, '', 'has space', 'x'.repeat(129)]) {
    const r = await mutate(patch, {}, { transactionId: bad })
    assert.equal(r.status, 400, `${JSON.stringify(bad).slice(0, 20)}: ${r.text}`)
    assert.equal(r.json.error.code, 'invalid_transaction_id')
    assert.ok(r.json.error.hint)
  }
  const ok = await mutate(patch, {}, { transactionId: 'import-2026-11-06:01' })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.transactionId, 'import-2026-11-06:01')
  const twice = await mutate(patch, {}, { transactionId: 'import-2026-11-06:01' })
  assert.equal(twice.status, 409)
  assert.equal(twice.json.error.code, 'transaction_exists')
  assert.match(twice.json.error.hint, /new transactionId/)
  // null means "none", as before.
  assert.equal((await mutate(patch, {}, { transactionId: null })).status, 200)
})

test('an edit action changes its one draft: a query in its patch never reaches other documents', async () => {
  const before = (await h.call('POST', `${P}/data/query/production`, { body: { query: '*[!(_id in ["drafts.open"])]{_id, _rev}', perspective: 'raw' } })).json.result
  const r = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'open', patch: { id: 'n1', query: '*', params: {}, set: { title: 'HIJACKED' } } }])
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.results.map((x: any) => x.id), ['drafts.open'])
  const after = (await h.call('POST', `${P}/data/query/production`, { body: { query: '*[!(_id in ["drafts.open"])]{_id, _rev}', perspective: 'raw' } })).json.result
  assert.deepEqual(after, before, 'no other document was written')
  assert.equal((await h.call('GET', `${P}/data/doc/production/drafts.open`)).json.documents[0].title, 'HIJACKED')
  // The MCP tool passes its arguments through as the patch: the same there, also for a writer who cannot publish.
  const writer = await h.token(['content:read', 'content:write'])
  // TES-526: edit_document has no query argument: it is refused before anything runs
  const stray = await mcp(writer, 'edit_document', { id: 'n1', query: '*[_type == "note"]', set: { title: 'Not this' } })
  assert.equal(stray.error, true, stray.text)
  assert.equal(JSON.parse(stray.text).error.code, 'invalid_arguments')
  const tool = await mcp(writer, 'edit_document', { id: 'n1', set: { title: 'One draft' } })
  assert.equal(tool.error, false, tool.text)
  assert.deepEqual(JSON.parse(tool.text).results.map((x: any) => x.id), ['drafts.n1'])
  assert.equal((await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.open' }])).status, 200)
})

test('malformed queries, params and ids in writes are 400 with a hint, not 500', async () => {
  const cases: [string, unknown[]][] = [
    ['query_parse_error', [{ patch: { query: '*[', set: { title: 'x' } } }]],
    ['bad_request', [{ patch: { query: 5, set: { title: 'x' } } }]],
    ['bad_request', [{ patch: { query: '*[_id == $id]', params: 'n1', set: { title: 'x' } } }]],
    ['bad_request', [{ delete: { query: {} } }]],
    ['query_parse_error', [{ delete: { query: '*[_type ==' } }]],
  ]
  for (const [code, mutations] of cases) {
    const r = await mutate(mutations)
    assert.equal(r.status, 400, `${JSON.stringify(mutations)}: ${r.text}`)
    assert.equal(r.json.error.code, code)
    assert.ok(r.json.error.hint, code)
  }
  // params: null is "no params".
  assert.equal((await mutate([{ patch: { query: '*[_id == "drafts.n1"]', params: null, set: { title: 'By query' } } }])).status, 200)
  const t = await act([{ actionType: 'separe.action.document.translate', publishedId: 'hush', lang: 'sk', translationId: 5 }])
  assert.equal(t.status, 400, t.text)
  assert.equal(t.json.error.code, 'bad_request')
})

test('a release version cannot start from the published content of a document that is not published', async () => {
  assert.equal((await act(create('note', 'fresh', { title: 'Only a draft', body: { en: 'Text' } }, false))).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.release.create', releaseId: 'spring', metadata: { title: 'Spring' } }])).status, 200)
  // It used to make an empty version, which would publish over the draft's content.
  const bad = await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'fresh', versionId: 'versions.spring.fresh', baseId: 'fresh' }])
  assert.equal(bad.status, 422, bad.text)
  assert.equal(bad.json.error.code, 'not_published')
  assert.match(bad.json.error.hint, /start the version from the draft/)
  assert.equal((await h.call('GET', `${P}/releases/production/spring`)).json.documents.length, 0)
  const ok = await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'fresh', versionId: 'versions.spring.fresh' }])
  assert.equal(ok.status, 200, ok.text)
  assert.equal((await h.call('GET', `${P}/releases/production/spring/documents/fresh`)).json.document.title, 'Only a draft')
  // A published document still starts from either.
  const pub = await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'n1', versionId: 'versions.spring.n1', baseId: 'n1' }])
  assert.equal(pub.status, 200, pub.text)
})
