// TES-477: visibility inherited down a page tree. A page without its own `_visibility` takes the one of its nearest
// ancestor that has; the pipeline stores the result in `_inheritedVisibility`, so every read path asks one question.
// Part 1: the model (the switch, overrides both ways, moves, drafts, deep trees). Part 2: every read path with inherited
// privacy, as the principals that must not see it and the ones that may. Part 3: what does not pass through the write
// pipeline (imports, data from before the feature), tampering, and a large tree.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { inheritedVisibilities, staleInherited, staleInheritedBelow } from '../src/tree/visibility.ts'
import type { Doc } from '../src/query/index.ts'
import { replaceDataset, systemCtx } from '../src/dataops/core.ts'
import { releases } from '../src/releases/service.ts'

const h = await securityHarness({}, { plugins: ['builtin:geo'] })
test.after(async () => { await h.app.plugins.dispose(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const anon: Auth = { anonymous: true }
const query = async (q: string, auth: Auth = anon, perspective = 'published') => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const act = (actions: unknown[], auth: Auth = {}, dryRun = false) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions, ...(dryRun ? { dryRun } : {}) } })
const setVisibility = (id: string, visibility: unknown, auth: Auth = {}, dryRun = false) => act([{ actionType: 'separe.action.document.visibility', publishedId: id, visibility }], auth, dryRun)
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const move = (type: string, id: string, parent: string | null, auth: Auth = {}) => h.call('POST', `${P}/tree/production/${type}/move`, { ...auth, body: { id, parent } })
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}
/** `_visibility` / `_inheritedVisibility` of every stored version of these pages. */
const stored = async (ids: string[]) => Object.fromEntries((await query(`*[_id in $ids || _id in $drafts]{_id, _visibility, _inheritedVisibility}`.replace('$ids', JSON.stringify(ids)).replace('$drafts', JSON.stringify(ids.map((i) => `drafts.${i}`))), {}, 'raw') as Doc[])
  .map((d) => [d._id, `${d._visibility ?? '-'}/${d._inheritedVisibility ?? '-'}`]))
const visible = async (ids: string[], auth: Auth = anon, perspective = 'published') => (await query(`*[_id in ${JSON.stringify(ids)}]._id | order(@ asc)`, auth, perspective)) as string[]

const fields = [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'see', type: 'reference', to: [{ type: 'doc' }], weak: true }]
const SCHEMA = { types: [
  { name: 'doc', type: 'document', tree: {}, perDocumentVisibility: true, fields },
  { name: 'kb', type: 'document', tree: {}, visibility: 'private', perDocumentVisibility: true, fields: fields.slice(0, 2) },
  { name: 'post', type: 'document', perDocumentVisibility: true, fields: fields.slice(0, 2) },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'about', type: 'reference', to: [{ type: 'doc' }], weak: true }] },
] }

test('setup: a public and a private tree type with per-document visibility', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  assert.equal((await h.call('PUT', `/v1/projects/${h.pid}/sites`, { body: { sites: [{ id: 'main', name: 'Site', url: 'https://site.test' }] } })).status, 200)
  const lang = { id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }
  const r = await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [lang], defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { doc: { pattern: '/docs/{slug}' }, kb: { pattern: '/kb/{slug}' } } } } })
  assert.equal(r.status, 200, r.text)
  const w = await act([
    ...create('doc', 'guide', { title: 'Guide', slug: slug('guide') }),
    ...create('doc', 'team', { title: 'TEAM SECTION', slug: slug('team'), parent: ref('guide') }),
    ...create('doc', 'pay', { title: 'TEAM PAY', slug: slug('pay'), parent: ref('team') }),
    ...create('doc', 'bonus', { title: 'TEAM BONUS', slug: slug('bonus'), parent: ref('pay') }),
    ...create('doc', 'intro', { title: 'Intro', slug: slug('intro'), parent: ref('guide') }),
    ...create('doc', 'faq', { title: 'Faq', slug: slug('faq') }),
    ...create('kb', 'kb-root', { title: 'KB ROOT', slug: slug('kb-root') }),
    ...create('kb', 'kb-share', { title: 'Shared section', slug: slug('kb-share'), parent: ref('kb-root') }),
    ...create('kb', 'kb-how', { title: 'Shared how-to', slug: slug('kb-how'), parent: ref('kb-share') }),
    ...create('kb', 'kb-keys', { title: 'KB KEYS', slug: slug('kb-keys'), parent: ref('kb-share') }),
    ...create('note', 'n1', { title: 'Note', about: ref('pay') }),
  ])
  assert.equal(w.status, 200, w.text)
  assert.deepEqual(await visible(['guide', 'team', 'pay', 'bonus', 'intro', 'faq', 'kb-root', 'kb-share', 'kb-how', 'kb-keys']), ['bonus', 'faq', 'guide', 'intro', 'pay', 'team'])
})

// ------------------------------------------------------------------------------------------------ the model

test('a private page makes its whole subtree private at once; the answer says what applies and why', async () => {
  // A pending draft on a child: every version follows.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'pay', patch: { set: { title: 'TEAM PAY (draft)' } } }])).status, 200)
  const dry = await setVisibility('team', 'private', {}, true)
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual({ toPrivate: dry.json.visibilityChanges.toPrivate, toPublic: dry.json.visibilityChanges.toPublic }, { toPrivate: 3, toPublic: 0 })
  assert.deepEqual(dry.json.visibility, [{ id: 'team', visibility: 'private', effectiveVisibility: 'private', visibilitySource: 'explicit' }])
  assert.deepEqual(await visible(['team', 'pay', 'bonus']), ['bonus', 'pay', 'team'], 'a dry run changes nothing')
  const r = await setVisibility('team', 'private')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.visibilityChanges.ids.sort(), ['bonus', 'pay', 'team'])
  assert.deepEqual(await stored(['guide', 'team', 'pay', 'bonus', 'intro']), {
    guide: '-/-', team: 'private/-', pay: '-/private', 'drafts.pay': '-/private', bonus: '-/private', intro: '-/-' })
  assert.deepEqual(await visible(['guide', 'team', 'pay', 'bonus', 'intro', 'faq']), ['faq', 'guide', 'intro'])
  // History says what happened to the child; its content and date did not change.
  const hist = await h.call('GET', `${P}/data/history/production/documents/bonus`)
  assert.equal(hist.json.revisions[0].kind, 'visibility')
  // The info route and the tool name the source.
  const info = await h.call('GET', `${P}/data/info/production/bonus`)
  assert.deepEqual({ v: info.json.visibility, e: info.json.effectiveVisibility, s: info.json.visibilitySource, f: info.json.inheritedFrom }, { v: null, e: 'private', s: 'inherited', f: 'team' })
  const own = await h.call('GET', `${P}/data/info/production/team`)
  assert.deepEqual({ v: own.json.visibility, e: own.json.effectiveVisibility, s: own.json.visibilitySource }, { v: 'private', e: 'private', s: 'explicit' })
  const byType = await h.call('GET', `${P}/data/info/production/faq`)
  assert.deepEqual({ v: byType.json.visibility, e: byType.json.effectiveVisibility, s: byType.json.visibilitySource }, { v: null, e: 'public', s: 'type' })
  assert.equal((await h.call('GET', `${P}/data/info/production/n1`)).json.visibilitySource, undefined, 'types without per-document visibility carry none')
})

test('a page with its own visibility keeps it, and its children inherit from it (both ways)', async () => {
  // Public inside a private section: the page and what is below it.
  const r = await setVisibility('pay', 'public')
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.visibilityChanges.ids.sort(), ['bonus', 'pay'])
  assert.deepEqual(await stored(['team', 'pay', 'bonus']), { team: 'private/-', pay: 'public/-', 'drafts.pay': 'public/-', bonus: '-/public' })
  assert.deepEqual(await visible(['team', 'pay', 'bonus']), ['bonus', 'pay'])
  assert.equal((await h.call('GET', `${P}/data/info/production/bonus`)).json.inheritedFrom, 'pay')
  // Setting what it would inherit anyway is still "set on this page".
  assert.equal((await setVisibility('bonus', 'private')).status, 200)
  assert.deepEqual(await visible(['team', 'pay', 'bonus']), ['pay'])
  // Reset to inherited: null takes the switch off the page.
  const reset = await setVisibility('bonus', null)
  assert.deepEqual(reset.json.visibility, [{ id: 'bonus', visibility: null, effectiveVisibility: 'public', visibilitySource: 'inherited', inheritedFrom: 'pay' }])
  const back = await setVisibility('pay', null)
  assert.deepEqual(back.json.visibility, [{ id: 'pay', visibility: null, effectiveVisibility: 'private', visibilitySource: 'inherited', inheritedFrom: 'team' }])
  assert.deepEqual(await stored(['pay', 'bonus']), { pay: '-/private', 'drafts.pay': '-/private', bonus: '-/private' })
  assert.deepEqual(await visible(['team', 'pay', 'bonus']), [])
  // A private type: a shared section opens its pages, a page with its own switch stays closed.
  assert.equal((await setVisibility('kb-share', 'public')).status, 200)
  assert.equal((await setVisibility('kb-keys', 'private')).status, 200)
  assert.deepEqual(await visible(['kb-root', 'kb-share', 'kb-how', 'kb-keys']), ['kb-how', 'kb-share'])
  assert.deepEqual(await stored(['kb-root', 'kb-share', 'kb-how', 'kb-keys']), { 'kb-root': '-/-', 'kb-share': 'public/-', 'kb-how': '-/public', 'kb-keys': 'private/-' })
})

test('moving a page changes what it inherits at once; a page with its own visibility takes it along', async () => {
  const etag = async () => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('count(*)')}`, anon)).headers.get('etag')
  const before = await etag()
  const into = await move('doc', 'intro', 'team')
  assert.equal(into.status, 200, into.text)
  assert.deepEqual(into.json.visibilityChanges.ids, ['intro'])
  assert.deepEqual(await visible(['intro']), [])
  assert.notEqual(await etag(), before, 'the public ETag follows')
  const out = await move('doc', 'intro', 'guide')
  assert.equal(out.status, 200, out.text)
  assert.deepEqual(await stored(['intro']), { intro: '-/-' })
  assert.deepEqual(await visible(['intro']), ['intro'])
  // A whole subtree moves out of the private section and back.
  assert.equal((await move('doc', 'pay', 'guide')).status, 200)
  assert.deepEqual(await visible(['pay', 'bonus']), ['bonus', 'pay'])
  assert.equal((await move('doc', 'pay', 'team')).status, 200)
  assert.deepEqual(await visible(['pay', 'bonus']), [])
  // An explicitly public page stays public wherever it goes; an explicitly private one stays private at the top.
  assert.equal((await setVisibility('faq', 'public')).status, 200)
  assert.equal((await move('doc', 'faq', 'team')).status, 200)
  assert.deepEqual(await visible(['faq']), ['faq'])
  assert.equal((await move('doc', 'faq', null)).status, 200)
  assert.equal((await setVisibility('faq', null)).status, 200)
  // The same through a plain patch of `parent` (the mutate route) and through deleting a page with its children moved up.
  const patch = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'intro', set: { parent: ref('pay') } } }] } })
  assert.equal(patch.status, 200, patch.text)
  assert.deepEqual(await stored(['intro']), { intro: '-/private' })
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'intro', set: { parent: ref('guide') } } }] } })).status, 200)
  assert.deepEqual(await visible(['intro']), ['intro'])
})

test('webhooks and URLs follow an inherited change like a switch', async () => {
  const hook = (name: string, includePrivate: boolean) => h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { name, url: 'https://hooks.example.test/x', dataset: 'production', events: ['published', 'unpublished', 'deleted'], includePrivate } })
  const pub = (await hook('public', false)).json
  const pubId = pub.hook?.id ?? pub.id
  const ops = () => h.app.admin.deliveries(pubId).map((d) => `${d.operation}:${d.documentId}`).reverse()
  const resolve = async (path: string) => (await h.call('GET', `${P}/routes/production/resolve?path=${encodeURIComponent(path)}`, anon)).json
  assert.equal((await resolve('/docs/intro')).id, 'intro')
  assert.equal((await move('doc', 'intro', 'team')).status, 200)
  assert.equal((await resolve('/docs/intro')).status, 404)
  assert.equal((await move('doc', 'intro', 'guide')).status, 200)
  assert.equal((await resolve('/docs/intro')).id, 'intro')
  assert.deepEqual(ops(), ['unpublished:intro', 'published:intro'])
})

test('drafts: a pending move is private as soon as either tree says so, and never changes the published page', async () => {
  const writer = await h.token(['content:read', 'content:write'], { types: { read: ['*', 'doc'] } })
  // A writer without content:publish moves the draft of a public page into the private section.
  const r = await move('doc', 'intro', 'team', { token: writer })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(await stored(['intro']), { intro: '-/-', 'drafts.intro': '-/private' })
  assert.deepEqual(await visible(['intro']), ['intro'], 'the published page is untouched')
  const site = await h.token(['content:read'])
  assert.deepEqual(await query('*[_id == "intro"]._id', { token: site }), ['intro'])
  assert.deepEqual(await query('*[_id == "drafts.intro"]._id', { token: site }, 'raw'), [], 'a reader without the grant does not get the private draft')
  assert.deepEqual(await query('*[_id == "intro"]._id', { token: site }, 'drafts'), [], 'nor the page with its draft applied')
  assert.equal((await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.intro' }])).status, 200)
  // The other way: a draft moved out of the private section stays private until the move is published.
  const out = await move('doc', 'pay', 'guide', { token: writer })
  assert.equal(out.status, 200, out.text)
  assert.deepEqual(await stored(['pay', 'bonus']), { pay: '-/private', 'drafts.pay': '-/private', bonus: '-/private' })
  assert.deepEqual(await query('*[_id in ["pay", "drafts.pay"]]._id', { token: site }, 'raw'), [])
  const published = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'pay' }])
  assert.equal(published.status, 200, published.text)
  assert.deepEqual(await visible(['pay', 'bonus']), ['bonus', 'pay'], 'publishing the move opens the subtree')
  assert.equal((await move('doc', 'pay', 'team')).status, 200)
  assert.deepEqual(await visible(['pay', 'bonus']), [])
  // A new page created under a private parent is private from its first draft.
  assert.equal((await act(create('doc', 'perks', { title: 'TEAM PERKS', slug: slug('perks'), parent: ref('team') }, false), { token: writer })).status, 200)
  assert.deepEqual(await stored(['perks']), { 'drafts.perks': '-/private' })
  assert.deepEqual(await query('*[_id == "drafts.perks"]._id', { token: site }, 'raw'), [])
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'perks' }])).status, 200)
  assert.deepEqual(await stored(['perks']), { perks: '-/private' })
})

test('only who may publish changes it: ordinary writes cannot set or forge what a page inherits', async () => {
  const forged = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { patch: { id: 'bonus', set: { _inheritedVisibility: 'public' } } },
    { createOrReplace: { _id: 'perks', _type: 'doc', title: 'TEAM PERKS', slug: slug('perks'), parent: ref('team'), _inheritedVisibility: 'public' } },
    { create: { _id: 'plain', _type: 'post', title: 'Plain', _inheritedVisibility: 'private' } },
  ] } })
  assert.equal(forged.status, 200, forged.text)
  assert.deepEqual(await stored(['bonus', 'perks', 'plain']), { bonus: '-/private', perks: '-/private', plain: '-/-' })
  assert.deepEqual(await visible(['bonus', 'perks', 'plain']), ['plain'])
  // Copies: a duplicate sits next to its source and inherits like it.
  const dup = await act([{ actionType: 'separe.action.document.duplicate', publishedId: 'bonus', newId: 'bonus-copy' }])
  assert.equal(dup.status, 200, dup.text)
  assert.deepEqual(await stored(['bonus-copy']), { 'drafts.bonus-copy': '-/private' })
})

// ------------------------------------------------------------------------------------------------ read paths

test('anonymous readers and read tokens without the grant: inherited privacy on every read path', async () => {
  const site = await h.token(['content:read'])
  for (const [who, auth] of [['anonymous', anon], ['read token', { token: site }]] as const) {
    assert.deepEqual(await visible(['team', 'pay', 'bonus', 'perks', 'kb-root']), [], who)
    assert.equal(await query('count(*[_type == "doc" && title match "TEAM*"])', auth), 0, who)
    assert.deepEqual(await query('*[_id == "n1"][0]{"about": about->title}', auth), { about: null }, `${who}: -> does not follow`)
    assert.equal(await query('count(*[references("pay")])', auth), 1, `${who}: the public note still points there`)
    assert.deepEqual(await query('*[_id == "guide"][0]{"kids": *[_type == "doc" && parent._ref == ^._id]._id}', auth), { kids: ['intro'] }, who)
    const docs = await h.call('GET', `${P}/data/doc/production/pay,bonus,intro`, auth)
    assert.deepEqual(docs.json.documents.map((d: Doc) => d._id), ['intro'], who)
    const tree = await h.call('GET', `${P}/tree/production/doc?perspective=published`, auth)
    if (tree.status === 200) assert.doesNotMatch(tree.text, /TEAM/, who)
    for (const path of ['/docs/pay', '/docs/bonus', '/docs/team']) {
      assert.equal((await h.call('GET', `${P}/routes/production/resolve?path=${encodeURIComponent(path)}`, auth)).json.status, 404, `${who} ${path}`)
    }
    const sitemap = await h.call('GET', `${P}/routes/production/sitemap`, auth)
    assert.doesNotMatch(JSON.stringify(sitemap.json), /pay|bonus|team|perks/, who)
    assert.match(JSON.stringify(sitemap.json), /docs\/intro/, who)
  }
  for (const p of ['raw', 'drafts']) assert.equal(await query('count(*[_id in ["pay", "drafts.pay", "bonus", "drafts.bonus-copy", "perks"]])', { token: site }, p), 0, p)
  assert.equal((await h.call('GET', `${P}/data/info/production/bonus`, { token: site })).status, 404)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/bonus`, { token: site })).status, 404)
  assert.ok((await tool(site, 'get_document', { id: 'bonus' })).error)
  assert.doesNotMatch((await tool(site, 'query', { query: '*[_type == "doc"]{title}', perspective: 'raw' })).text, /TEAM/)
  const llms = await h.call('GET', `/plugins/geo/${h.pid}/llms.txt`, anon)
  assert.equal(llms.status, 200, llms.text)
  assert.match(llms.text, /Intro/)
  assert.doesNotMatch(llms.text, /TEAM|KB ROOT|KB KEYS/)
  // Even members get no URL for a page that is private by inheritance.
  assert.deepEqual(await query('{"intro": separe::url("intro", "en"), "bonus": separe::url("bonus", "en"), "how": separe::url("kb-how", "en")}', {}, 'drafts'), { intro: '/docs/intro', bonus: null, how: '/kb/kb-how' })
})

test('the grant, members and agents with the grant read inherited-private pages; the tool says where it comes from', async () => {
  const granted = await h.token(['content:read'], { types: { read: ['*', 'doc'] } })
  assert.deepEqual(await visible(['team', 'pay', 'bonus', 'kb-root'], { token: granted }), ['bonus', 'pay', 'team'])
  assert.deepEqual(await visible(['team', 'pay', 'bonus', 'kb-root']), [])
  const member = await h.member('viewer@inherit.test', 'viewer')
  assert.deepEqual(await visible(['team', 'pay', 'bonus', 'kb-root'], { cookie: member.cookie, csrf: member.csrf }), ['bonus', 'kb-root', 'pay', 'team'])
  const agent = await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'agent', projects: [h.pid], permissions: ['content:read', 'content:write'], types: { read: ['*', 'doc'] } } })
  assert.equal(agent.status, 201, agent.text)
  const got = await tool(agent.json.secret, 'get_document', { id: 'bonus', project: h.pid })
  assert.equal(got.error, false, got.text)
  const info = JSON.parse(got.text)
  assert.deepEqual({ e: info.effectiveVisibility, s: info.visibilitySource, f: info.inheritedFrom }, { e: 'private', s: 'inherited', f: 'pay' === info.inheritedFrom ? 'pay' : 'team' })
  // An agent without the grant: nothing, and it cannot switch (no content:publish).
  const plain = await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'plain', projects: [h.pid], permissions: ['content:read', 'content:write'] } })
  assert.doesNotMatch((await tool(plain.json.secret, 'query', { query: '*[_type == "doc"]{title}', project: h.pid })).text, /TEAM/)
  const admin = await h.token(['admin'])
  const set = await tool(admin, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.visibility', publishedId: 'kb-how', visibility: null }], dryRun: true })
  assert.equal(set.error, false, set.text)
  assert.match(set.text, /"visibilitySource":\s?"inherited"/)
  assert.match(set.text, /"inheritedFrom":\s?"kb-share"/)
})

test('releases: a version inherits in the tree as its release leaves it (0.63 review)', async () => {
  const sys = systemCtx(h.app, h.app.admin.project(h.pid)!, h.app.admin.dataset(h.pid, 'production')!)
  const svc = releases(h.app)
  const rel = svc.create(sys, { title: 'Spring' })
  // A page that only exists in the release, under a private page; a public page the release moves there; a new
  // private section with a new page below it; and a version that claims to inherit "public".
  svc.putVersion(sys, rel.id, 'rel-new', { document: { _type: 'doc', title: 'TEAM NEW IN RELEASE', slug: slug('rel-new'), parent: ref('pay') } })
  svc.putVersion(sys, rel.id, 'faq', { document: { _type: 'doc', title: 'TEAM FAQ MOVED', slug: slug('faq'), parent: ref('team') } })
  svc.putVersion(sys, rel.id, 'rel-sec', { document: { _type: 'doc', title: 'TEAM NEW SECTION', slug: slug('rel-sec'), _visibility: 'private' } })
  svc.putVersion(sys, rel.id, 'rel-kid', { document: { _type: 'doc', title: 'TEAM NEW KID', slug: slug('rel-kid'), parent: ref('rel-sec') } })
  svc.putVersion(sys, rel.id, 'rel-forged', { document: { _type: 'doc', title: 'TEAM FORGED', slug: slug('rel-forged'), parent: ref('team'), _inheritedVisibility: 'public' } })
  svc.putVersion(sys, rel.id, 'intro', { document: { _type: 'doc', title: 'Intro in spring', slug: slug('intro'), parent: ref('guide') } })
  const perspective = `release:${rel.id}`
  const site = await h.token(['content:read'])
  const granted = await h.token(['content:read'], { types: { read: ['*', 'doc'] } })
  const ids = ['rel-new', 'faq', 'rel-sec', 'rel-kid', 'rel-forged', 'intro']
  assert.deepEqual(await visible(ids, { token: site }, perspective), ['intro'], 'without the grant: only what stays public')
  assert.equal(await query('count(*[_type == "doc" && title match "TEAM*"])', { token: site }, perspective), 0)
  assert.deepEqual(await visible(ids, { token: granted }, perspective), [...ids].sort())
  assert.deepEqual(await query('*[_id in ["rel-new", "faq", "rel-kid", "rel-forged"]]{_id, _inheritedVisibility} | order(_id asc)', {}, perspective),
    [{ _id: 'faq', _inheritedVisibility: 'private' }, { _id: 'rel-forged', _inheritedVisibility: 'private' }, { _id: 'rel-kid', _inheritedVisibility: 'private' }, { _id: 'rel-new', _inheritedVisibility: 'private' }])
  // The published page is untouched until the release is published.
  assert.deepEqual(await visible(['faq']), ['faq'])
  // The release's own routes: the list of versions, one version, and the badges of document lists.
  const listed = await h.call('GET', `${P}/releases/production/${rel.id}`, { token: site })
  assert.equal(listed.status, 200, listed.text)
  assert.doesNotMatch(listed.text, /TEAM|rel-new|rel-kid|rel-sec|rel-forged/)
  assert.match(listed.text, /Intro in spring/)
  for (const id of ['rel-new', 'rel-kid', 'rel-forged', 'faq']) assert.equal((await h.call('GET', `${P}/releases/production/${rel.id}/documents/${id}`, { token: site })).status, 404, id)
  const badges = await h.call('GET', `${P}/releases/production/membership`, { token: site })
  assert.equal(badges.status, 200, badges.text)
  assert.doesNotMatch(badges.text, /rel-new|rel-kid|rel-sec|rel-forged/)
  assert.match((await h.call('GET', `${P}/releases/production/${rel.id}`, { token: granted })).text, /TEAM NEW KID/)
  // Published: the pipeline stores what each page inherits.
  const pub = await svc.publish(sys, rel.id)
  assert.equal(pub.release.state, 'published')
  assert.deepEqual(await stored(['rel-new', 'faq', 'rel-kid', 'rel-forged']), { 'rel-new': '-/private', faq: '-/private', 'rel-kid': '-/private', 'rel-forged': '-/private' })
  assert.deepEqual(await visible(ids), ['intro'])
  // Back as it was for the tests below.
  assert.equal((await move('doc', 'faq', null)).status, 200)
  assert.equal((await act(['rel-new', 'rel-kid', 'rel-forged', 'rel-sec'].map((id) => ({ actionType: 'sanity.action.document.delete', publishedId: id })))).status, 200)
  assert.deepEqual(await visible(['faq']), ['faq'])
})

// ------------------------------------------------------------------------------------------------ outside the pipeline

test('imports and data from before the feature are brought in line (the first read repairs them)', async () => {
  const ds = h.app.admin.dataset(h.pid, 'production')!
  const raw = h.app.store.load(ds)
  // A page stored without what it inherits (as 0.62 wrote it), bypassing the pipeline.
  const old = { ...raw.get('bonus')! }
  delete old._inheritedVisibility
  h.app.store.commit(ds, { transactionId: 'legacy-1', author: 'test', upserts: [{ ...old, _rev: 'legacy-1' }], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0 })
  assert.deepEqual(await stored(['bonus']), { bonus: '-/-' })
  h.app.content.recheckInherited(h.pid)
  assert.deepEqual(await stored(['bonus']), { bonus: '-/private' })
  assert.deepEqual(await visible(['bonus']), [])
  // Imports, restores and promotions replace the dataset without the pipeline: what the file says about inherited
  // values is not trusted, and pages that lack them get them.
  const docs = [...h.app.store.load(ds).values()].map((d) => {
    const next = { ...d }
    if (d._id === 'pay') delete next._inheritedVisibility
    if (d._id === 'bonus') next._inheritedVisibility = 'public'
    if (d._id === 'intro') next._inheritedVisibility = 'private'
    return next
  })
  replaceDataset(h.app, h.app.admin.project(h.pid)!, ds, docs, { author: 'test', kind: 'import' })
  assert.deepEqual(await stored(['pay', 'bonus', 'intro']), { pay: '-/private', bonus: '-/private', intro: '-/-' })
})

test('pure resolution: nearest explicit ancestor, cycles, missing parents, the draft rule', () => {
  const d = (id: string, parent?: string, v?: string): Doc => ({ _id: id, _type: 'doc', ...(parent ? { parent: ref(parent) } : {}), ...(v ? { _visibility: v } : {}) })
  const got = inheritedVisibilities([
    d('a', undefined, 'private'), d('b', 'a'), d('c', 'b', 'public'), d('e', 'c'), d('f', 'e'),
    d('x', 'y'), d('y', 'x'), d('orphan', 'gone'), d('self', 'self'),
    d('p', 'a'), d('drafts.p'), // the draft moved to the top: still private
    d('drafts.q', 'a'), // a draft-only page under a private parent
    d('r'), d('drafts.r', 'a'), // a draft moved into the private section: the published page is unchanged
  ], 'public')
  assert.deepEqual(Object.fromEntries(got), { a: undefined, b: 'private', c: undefined, e: 'public', f: 'public', x: undefined, y: undefined, orphan: undefined, self: undefined,
    p: 'private', 'drafts.p': 'private', 'drafts.q': 'private', r: undefined, 'drafts.r': 'private' })
  assert.equal(staleInherited([d('a', undefined, 'private'), { ...d('b', 'a'), _inheritedVisibility: 'private' }], 'public').length, 0)
})

test('TES-509: resolving the subtrees a write changes gives what resolving the whole type gives (random trees)', () => {
  let seed = 509
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32 }
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]
  const vis = () => { const x = rnd(); return x < 0.2 ? 'private' : x < 0.35 ? 'public' : undefined }
  const page = (id: string, parent: string | undefined, v: string | undefined): Doc => ({ _id: id, _type: 'doc', ...(parent ? { parent: ref(parent) } : {}), ...(v ? { _visibility: v } : {}) })
  const sorted = (docs: Doc[]) => docs.map((d) => [d._id, d._inheritedVisibility ?? '-']).sort()
  let changedSome = 0
  for (let round = 0; round < 300; round++) {
    const def = rnd() < 0.5 ? 'public' : 'private'
    const n = 5 + Math.floor(rnd() * 40)
    const bases = Array.from({ length: n }, (_, i) => `p${i}`)
    const parentFor = (i: number) => { const x = rnd(); return x < 0.15 ? undefined : x < 0.2 ? 'gone' : x < 0.25 ? pick(bases) : i ? bases[Math.floor(rnd() * i)] : undefined }
    const state = new Map<string, Doc>()
    bases.forEach((b, i) => {
      const x = rnd()
      if (x < 0.85) state.set(b, page(b, parentFor(i), vis()))
      if (x > 0.6) state.set(`drafts.${b}`, page(`drafts.${b}`, rnd() < 0.5 ? (state.get(b)?.parent as { _ref: string } | undefined)?._ref : parentFor(i), vis()))
    })
    // A consistent stored state, as the pipeline leaves it.
    for (const d of staleInherited([...state.values()], def)) state.set(d._id, d)
    // One write: creates, deletes, moves and switches.
    const roots = new Set<string>()
    for (let k = 1 + Math.floor(rnd() * 4); k > 0; k--) {
      const x = rnd()
      const id = rnd() < 0.7 ? pick(bases) : `drafts.${pick(bases)}`
      const b = id.replace(/^drafts\./, '')
      const cur = state.get(id)
      if (x < 0.2) { const nb = `new${round}-${k}`; state.set(nb, page(nb, pick(bases), vis())); roots.add(nb) }
      else if (x < 0.4) { if (cur) { state.delete(id); roots.add(b) } }
      else if (x < 0.7) { if (cur) { state.set(id, { ...cur, parent: ref(pick([...bases, 'gone'])) }); roots.add(b) } }
      else if (cur) { const c: Doc = { ...cur }; const v = vis(); if (v) c._visibility = v; else delete c._visibility; state.set(id, c); roots.add(b) }
    }
    const children = new Map<string, string[]>()
    for (const d of state.values()) {
      const p = (d.parent as { _ref?: string } | undefined)?._ref
      if (p) children.set(p, [...(children.get(p) ?? []), d._id])
    }
    const full = staleInherited([...state.values()], def)
    const below = staleInheritedBelow(roots, (id) => state.get(id), (b) => children.get(b) ?? [], def)
    assert.deepEqual(sorted(below), sorted(full), `round ${round}`)
    if (full.length) changedSome++
  }
  assert.ok(changedSome > 50, `the random writes changed what pages inherit (${changedSome} of 300)`)
})

test('TES-509: random creates, moves, switches and deletes through the pipeline leave every page as a full resolve says', async () => {
  let seed = 1509
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32 }
  const ids: string[] = []
  const mutate = (mutations: unknown[]) => h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  for (let i = 0; i < 25; i++) {
    const id = `rnd-${i}`
    const parent = i && rnd() < 0.8 ? ids[Math.floor(rnd() * ids.length)] : undefined
    const r = await mutate([{ create: { _id: id, _type: 'doc', title: `Random ${i}`, slug: slug(id), ...(parent ? { parent: ref(parent) } : {}), ...(rnd() < 0.2 ? { _visibility: 'private' } : {}) } }])
    assert.equal(r.status, 200, r.text)
    ids.push(id)
  }
  let applied = 0
  for (let step = 0; step < 60; step++) {
    const id = ids[Math.floor(rnd() * ids.length)]
    const x = rnd()
    const m = x < 0.4 ? { patch: { id, set: { parent: ref(ids[Math.floor(rnd() * ids.length)]) } } }
      : x < 0.5 ? { patch: { id, unset: ['parent'] } }
      : x < 0.75 ? { patch: { id, ...(rnd() < 0.5 ? { set: { _visibility: rnd() < 0.5 ? 'private' : 'public' } } : { unset: ['_visibility'] }) } }
      : x < 0.9 ? { createOrReplace: { _id: `drafts.${id}`, _type: 'doc', title: 'Draft', slug: slug(id), parent: ref(ids[Math.floor(rnd() * ids.length)]) } }
      : { delete: { id: `drafts.${id}` } }
    const r = await mutate([m])
    if (r.status === 200) applied++ // a move into its own subtree is refused (a cycle)
    const docs = [...h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).values()].filter((d) => d._type === 'doc')
    assert.deepEqual(staleInherited(docs, 'public').map((d) => d._id), [], `after step ${step}: ${JSON.stringify(m)}`)
  }
  assert.ok(applied > 30, `${applied} of 60 writes applied`)
})

test('security (0.80 review): a page deleted and created again as another type in one write leaves its children nothing to inherit', async () => {
  const mutate = (mutations: unknown[]) => h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  // A section set public in the private type, with a child that inherits public from it.
  assert.equal((await mutate([
    { create: { _id: 'sw-sec', _type: 'kb', title: 'Section', slug: slug('sw-sec'), _visibility: 'public' } },
    { create: { _id: 'sw-kid', _type: 'kb', title: 'SWAP CHILD', slug: slug('sw-kid'), parent: ref('sw-sec') } },
  ])).status, 200)
  const ds = h.app.admin.dataset(h.pid, 'production')!
  assert.equal(h.app.store.load(ds).get('sw-kid')!._inheritedVisibility, 'public')
  assert.deepEqual(await visible(['sw-kid']), ['sw-kid'])
  // The section's id becomes a note in the same write (force: the child would block a plain delete).
  const r = await h.call('POST', `${P}/data/mutate/production?force=1`, { body: { mutations: [{ delete: { id: 'sw-sec' } }, { create: { _id: 'sw-sec', _type: 'note', title: 'Now a note' } }] } })
  assert.equal(r.status, 200, r.text)
  assert.equal(h.app.store.load(ds).get('sw-kid')!._inheritedVisibility, undefined, 'nothing to inherit: the type default (private) applies')
  assert.deepEqual(await visible(['sw-kid']), [], 'the child is private again')
  const kb = [...h.app.store.load(ds).values()].filter((d) => d._type === 'kb')
  assert.deepEqual(staleInherited(kb, 'private').map((d) => d._id), [])
})

test('a deep and a large tree: one switch at the root, resolved in one pass', async () => {
  // 3000 pages: a chain 60 deep with 49 leaves on every level.
  const N = 60, LEAVES = 49
  const mutations: unknown[] = []
  for (let i = 0; i < N; i++) {
    mutations.push({ create: { _id: `big-${i}`, _type: 'doc', title: `Level ${i}`, ...(i ? { parent: ref(`big-${i - 1}`) } : {}) } })
    for (let j = 0; j < LEAVES; j++) mutations.push({ create: { _id: `big-${i}-${j}`, _type: 'doc', title: `Leaf ${i}.${j}`, parent: ref(`big-${i}`) } })
  }
  for (let i = 0; i < mutations.length; i += 1000) {
    const r = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: mutations.slice(i, i + 1000) } })
    assert.equal(r.status, 200, r.text)
  }
  assert.equal(await query('count(*[_type == "doc" && _id match "big-*"])'), N * (LEAVES + 1))
  let t = performance.now()
  const r = await setVisibility('big-0', 'private')
  const switched = performance.now() - t
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.visibilityChanges.toPrivate, N * (LEAVES + 1))
  assert.equal(await query('count(*[_type == "doc" && _id match "big-*"])'), 0)
  assert.ok(switched < 15_000, `switching 3000 pages took ${Math.round(switched)} ms`)
  // A read after it costs what it did before: nothing walks the tree.
  t = performance.now()
  for (let i = 0; i < 20; i++) await query('count(*[_type == "doc"])')
  assert.ok(performance.now() - t < 3000)
  // An edit of one page deep in the tree does not rewrite the others.
  const edit = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'big-59-3', set: { title: 'Edited' } } }] } })
  assert.equal(edit.json.results.length, 1)
  // An override halfway down opens only what is below it.
  const open = await setVisibility('big-30', 'public')
  assert.equal(open.json.visibilityChanges.toPublic, 30 * (LEAVES + 1))
  assert.equal(await query('count(*[_type == "doc" && _id match "big-*"])'), 30 * (LEAVES + 1))
  // The pure resolver on 50 000 pages.
  const docs: Doc[] = [{ _id: 'r', _type: 'doc', _visibility: 'private' }]
  for (let i = 1; i < 50_000; i++) docs.push({ _id: `n${i}`, _type: 'doc', parent: ref(i < 10 ? 'r' : `n${Math.floor(i / 10)}`) })
  t = performance.now()
  assert.equal(staleInherited(docs, 'public').length, 49_999)
  assert.ok(performance.now() - t < 2000, 'resolving 50 000 pages')
})

test('a read-only project: the repair is tried once a minute, not on every read (0.63 review)', async (t) => {
  const ds = h.app.admin.dataset(h.pid, 'production')!
  assert.equal((await act([...create('doc', 'ro-sec', { title: 'RO SECTION', slug: slug('ro-sec') }), ...create('doc', 'ro-kid', { title: 'RO KID', slug: slug('ro-kid'), parent: ref('ro-sec') })])).status, 200)
  assert.equal((await setVisibility('ro-sec', 'private')).status, 200)
  const old: Doc = { ...h.app.store.load(ds).get('ro-kid')!, _rev: 'legacy-ro' }
  delete old._inheritedVisibility
  h.app.store.commit(ds, { transactionId: 'legacy-ro', author: 'test', upserts: [old], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0 })
  h.app.admin.setArchived(h.pid, true)
  let attempts = 0
  const commit = h.app.store.commit.bind(h.app.store)
  h.app.store.commit = (d, w) => { if ((w.mutations[0] as { system?: string } | undefined)?.system === 'visibility') attempts++; return commit(d, w) }
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  try {
    h.app.content.recheckInherited(h.pid)
    for (let i = 0; i < 5; i++) h.app.store.load(ds)
    assert.equal(attempts, 1, 'one attempt, then quiet')
    assert.equal(h.app.store.load(ds).get('ro-kid')!._inheritedVisibility, undefined)
    h.app.admin.setArchived(h.pid, false)
    h.app.store.load(ds)
    assert.equal(attempts, 1, 'not before the minute is over')
    t.mock.timers.tick(61_000)
    assert.equal(h.app.store.load(ds).get('ro-kid')!._inheritedVisibility, 'private')
    assert.equal(attempts, 2)
  } finally { h.app.store.commit = commit; h.app.admin.setArchived(h.pid, false); t.mock.timers.reset() }
  assert.deepEqual(await visible(['ro-kid']), [])
})
