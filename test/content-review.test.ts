// TES-450 (R1, review/content): end-to-end review of page trees, forms and Submissions, media, translations, Structure,
// the Query tool and search. Each test is a bug the review found, written before its fix.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import './all-modules.ts' // optional modules (forms, translation) are off by default
import { securityHarness } from './security-helpers.ts'
import { translation } from '../src/i18n/translation/index.ts'
import sharp from 'sharp'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const T = `/v1/projects/${h.pid}/translation`
const act = (actions: unknown[]) => h.call('POST', `${P}/data/actions/production`, { body: { actions } })
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}

const SCHEMA = { types: [
  { name: 'lead', type: 'document', title: 'Leads', visibility: 'private',
    form: { enabled: true },
    fields: [{ name: 'email', type: 'email' }] },
  { name: 'post', type: 'document', i18n: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
  { name: 'wiki', type: 'document', tree: { maxDepth: 2 }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'kb', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }] }, // TES-450: a second tree type (moves name their type)
] }

let site = '' // content:read, no private grant (a website token)
let writer = '' // content:read + content:write, no private grant

test('setup: a private form, two languages, a public and a private post', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  const l = await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }], defaultLanguage: 'en' } } })
  assert.equal(l.status, 200, l.text)
  const w = await act([
    { actionType: 'sanity.action.document.create', publishedId: 'open', attributes: { _type: 'post', _lang: 'en', title: 'Open post' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'open' },
    { actionType: 'sanity.action.document.create', publishedId: 'secret', attributes: { _type: 'post', _lang: 'en', title: 'SECRET MERGER PLAN' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'secret' },
    // wiki: a > a1 (depth 2) and b (depth 1)
    ...['a', 'b'].flatMap((id) => [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'wiki', title: id } }, { actionType: 'sanity.action.document.publish', publishedId: id }]),
    { actionType: 'sanity.action.document.create', publishedId: 'a1', attributes: { _type: 'wiki', title: 'a1', parent: { _type: 'reference', _ref: 'a' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'a1' },
  ])
  assert.equal(w.status, 200, w.text)
  const v = await act([{ actionType: 'separe.action.document.visibility', publishedId: 'secret', visibility: 'private' }])
  assert.equal(v.status, 200, v.text)
  const f = await h.call('PATCH', `/v1/projects/${h.pid}/forms/lead`, { body: { notify: ['sales-team@hidden-example.com'], origins: ['https://www.example.test'] } })
  assert.equal(f.status, 200, f.text)
  site = await h.token(['content:read'])
  writer = await h.token(['content:read', 'content:write'])
})

// ------------------------------------------------------------------------------------------------ forms

test('a form (fields, notification addresses, origins) is not shown to callers who may not read its private type', async () => {
  const owner = await h.call('GET', `/v1/projects/${h.pid}/forms/lead`)
  assert.equal(owner.status, 200, owner.text)
  assert.match(owner.text, /sales-team@hidden-example/)
  // The website token sees no Submissions screen, so it must not see the form's settings either.
  // TES-697: the token reads the schema, so the refusal names the missing grant (403) rather than "not found".
  assert.equal((await h.call('GET', `${P}/forms/production/lead/submissions`, { token: site })).status, 403)
  const r = await h.call('GET', `/v1/projects/${h.pid}/forms/lead`, { token: site })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'private_type_not_granted')
  assert.doesNotMatch(r.text, /hidden-example/)
  const tool = await mcp(site, 'get_form', { type: 'lead' })
  assert.equal(tool.error, true)
  assert.doesNotMatch(tool.text, /hidden-example/)
})

// ------------------------------------------------------------------------------------------------ translations

test('translation jobs, review and agent work show only documents the caller may read', async () => {
  const start = await h.call('POST', `${T}/jobs`, { body: { type: 'post', targetLocales: ['de'], provider: 'agent' } })
  assert.equal(start.status, 201, start.text)
  const job = start.json.id
  assert.ok(job, start.text)
  await translation(h.app).idle()
  // The owner (a member reads private documents) sees both posts.
  const full = await h.call('GET', `${T}/jobs/${job}`)
  assert.match(full.text, /SECRET MERGER PLAN/)
  // A website token reads the job, but not the private post in it.
  const seen = await h.call('GET', `${T}/jobs/${job}`, { token: site })
  assert.equal(seen.status, 200, seen.text)
  assert.doesNotMatch(seen.text, /SECRET|"secret"/)
  assert.deepEqual(seen.json.items.map((i: any) => i.documentId), ['open'])
  // The person who started it is named to people, but a token without admin gets no email (as in the activity log).
  assert.equal(full.json.createdByLabel, 'owner@sec.test')
  assert.equal(seen.json.createdByLabel, null)
  assert.doesNotMatch((await h.call('GET', `${T}/jobs`, { token: site })).text, /owner@sec\.test/)
  // The agent provider's work queue hands out segments (the content) only of readable documents.
  const work = await h.call('GET', `${T}/work?limit=50`, { token: writer })
  assert.equal(work.status, 200, work.text)
  assert.doesNotMatch(work.text, /SECRET|"secret"/)
  assert.deepEqual(work.json.items.map((i: any) => i.documentId), ['open'])
  // A job of selected ids lists only the readable ones; a job of a type outside the caller's read scope is not listed.
  const byIds = await h.call('POST', `${T}/jobs`, { body: { ids: ['open', 'secret'], targetLocales: ['de'], provider: 'agent', scope: 'all' } })
  assert.equal(byIds.status, 201, byIds.text)
  const idsSeen = await h.call('GET', `${T}/jobs/${byIds.json.id}`, { token: site })
  assert.deepEqual(idsSeen.json.selection.ids, ['open'])
  assert.doesNotMatch((await h.call('GET', `${T}/jobs`, { token: site })).text, /"secret"/)
  const postsOnly = await h.token(['content:read'], { types: { read: ['post'] } })
  const scoped = await h.call('GET', `${T}/jobs/${job}`, { token: postsOnly })
  assert.equal(scoped.status, 200, scoped.text) // a post job
  const wikiOnly = await h.token(['content:read'], { types: { read: ['wiki'] } })
  const wikiJobs = await h.call('GET', `${T}/jobs`, { token: wikiOnly })
  assert.equal(wikiJobs.status, 200, wikiJobs.text)
  assert.deepEqual(wikiJobs.json.jobs.filter((j: any) => j.selection.type === 'post'), [])
  assert.equal((await h.call('GET', `${T}/jobs/${job}`, { token: wikiOnly })).status, 404)
  // Submitting into the private document is refused like a missing item.
  const sub = await h.call('POST', `${T}/jobs/${job}/submit`, { token: writer, body: { documentId: 'secret', locale: 'de', translations: { x: 'y' } } })
  assert.equal(sub.status, 404, sub.text)
})

// ------------------------------------------------------------------------------------------------ page trees

test('a tree move names its type: a page of another tree type is not found through it (TES-450)', async () => {
  const r = await h.call('POST', `${P}/tree/production/kb/move`, { body: { id: 'b', parent: null, dryRun: true } })
  assert.equal(r.status, 404, r.text)
  assert.equal((await h.call('POST', `${P}/tree/production/wiki/move`, { body: { id: 'b', parent: null, dryRun: true } })).status, 200)
})

test('a move that breaks maxDepth is refused for draft-only writers too, not saved as an invalid draft', async () => {
  const move = (body: Record<string, unknown>, token?: string) => h.call('POST', `${P}/tree/production/wiki/move`, { token, body })
  // A publisher is refused (the published tree must stay valid).
  const owner = await move({ id: 'b', parent: 'a1', dryRun: true })
  assert.equal(owner.status, 422, owner.text)
  assert.equal(owner.json.error.details[0].code, 'tree_max_depth')
  // b under a1 (depth 3), and a under b (its child a1 at depth 3): refused the same way, also as a dry run.
  for (const body of [{ id: 'b', parent: 'a1' }, { id: 'a', parent: 'b' }]) {
    for (const dryRun of [true, false]) {
      const r = await move({ ...body, dryRun }, writer)
      assert.equal(r.status, 422, r.text)
      assert.equal(r.json.error.code, 'validation_failed')
      assert.equal(r.json.error.details[0].code, 'tree_max_depth')
      assert.ok(r.json.error.hint, r.text)
    }
  }
  const raw = h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))
  assert.equal(raw.get('drafts.b'), undefined, 'no invalid draft was written')
  assert.equal(raw.get('drafts.a'), undefined, 'no invalid draft was written')
  // A move that fits still works for the draft-only writer.
  const ok = await move({ id: 'b', parent: 'a' }, writer)
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production')).get('drafts.b')?.parent, { _type: 'reference', _ref: 'a' })
})

// ------------------------------------------------------------------------------------------------ Structure

test('the Structure names who saved it, without an email for tokens that are not admins', async () => {
  const own = await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } })
  assert.equal(own.status, 200, own.text)
  const put = await h.call('PUT', `/v1/projects/${h.pid}/structure`, { body: { structure: { items: [{ kind: 'type', type: 'post' }] } } })
  assert.equal(put.status, 200, put.text)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/structure`)).json.updatedByLabel, 'owner@sec.test')
  const r = await h.call('GET', `/v1/projects/${h.pid}/structure`, { token: site })
  assert.equal(r.status, 200, r.text)
  assert.doesNotMatch(r.text, /owner@sec\.test/)
  assert.doesNotMatch((await mcp(site, 'get_structure', {})).text, /owner@sec\.test/)
})

// ------------------------------------------------------------------------------------------------ media

test('deleting an asset never names, breaks or reaches documents and files the caller may not read', async () => {
  const media = await h.token(['content:read', 'content:write', 'assets:write']) // no private grant
  const upload = async (color: string, priv = false) => {
    const raw = await sharp({ create: { width: 64, height: 48, channels: 3, background: color } }).png().toBuffer()
    const r = await h.call('POST', `${P}/assets/images/production${priv ? '?private=1' : ''}`, { raw: new Uint8Array(raw) })
    assert.ok(r.status < 300, r.text)
    return r.json.document._id as string
  }
  const shared = await upload('#112233') // used by the open and the secret post
  const hidden = await upload('#445566') // used by the secret post only
  const img = (ref: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref } })
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { patch: { id: 'open', set: { cover: img(shared) } } },
    { patch: { id: 'secret', set: { cover: img(hidden) } } },
    { create: { _id: 'shared-user', _type: 'post', _lang: 'en', title: 'Second public post', cover: img(shared) } },
    { create: { _id: 'secret2', _type: 'post', _lang: 'en', title: 'Second secret post', cover: img(shared) } },
  ] } })
  assert.equal(m.status, 200, m.text)
  assert.equal((await act([{ actionType: 'separe.action.document.visibility', publishedId: 'secret2', visibility: 'private' }])).status, 200)
  const ds = () => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))
  const hiddenNow = (ds().get('secret')?.cover as { asset: { _ref: string } }).asset._ref
  assert.ok(ds().get(hiddenNow), 'the private post keeps its image')

  // One asset that a private document uses too: refused without naming it (as replace), also with force.
  for (const q of ['', '?force=true']) {
    const one = await h.call('DELETE', `${P}/assets/production/${shared}${q}`, { token: media })
    assert.equal(one.status, 403, one.text)
    assert.doesNotMatch(one.text, /secret2/)
    assert.ok(one.json.error.hint, one.text)
  }
  // The owner reads every document: the usual 409 names them all.
  const owner = await h.call('DELETE', `${P}/assets/production/${shared}`)
  assert.equal(owner.status, 409, owner.text)
  assert.deepEqual(owner.json.error.details.referencedBy.sort(), ['open', 'secret2', 'shared-user'])
  const blockedShared = await h.call('POST', `${P}/assets/production/bulk`, { token: media, body: { action: 'delete', ids: [shared], force: true } })
  assert.deepEqual(blockedShared.json.blocked, [{ id: shared, referencedBy: ['open', 'shared-user'], outsideScope: 1 }])

  // In bulk: an asset only private documents use is blocked, also with force, and kept.
  for (const force of [false, true]) {
    const bulk = await h.call('POST', `${P}/assets/production/bulk`, { token: media, body: { action: 'delete', ids: [hiddenNow], force } })
    if (bulk.status === 404) break // the image followed the private post into private storage: the library does not know it
    assert.equal(bulk.status, 200, bulk.text)
    assert.deepEqual(bulk.json.deleted, [], bulk.text)
    assert.doesNotMatch(bulk.text, /"secret2?"/)
  }
  const single = await h.call('DELETE', `${P}/assets/production/${encodeURIComponent(hiddenNow)}?force=true`, { token: media })
  assert.ok(single.status === 403 || single.status === 404, single.text)
  assert.doesNotMatch(single.text, /"secret2?"/)
  assert.ok(ds().get(hiddenNow), 'the image of the private post is still there')

  // A private file (a form upload, a private page's image) is not the library's: 404 to callers who may not read it.
  const priv = await upload('#778899', true)
  assert.match(priv, /^private-image-/)
  const del = await h.call('DELETE', `${P}/assets/production/${encodeURIComponent(priv)}?force=true`, { token: media })
  assert.equal(del.status, 404, del.text)
  assert.ok(ds().get(priv), 'the private file is still there')
})

// ------------------------------------------------------------------------------------------------ the Query tool and the delivery API

test('reads refused for lack of a token say how to authenticate (the delivery API: 401s and write-only tokens)', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'vault', visibility: 'private' } })).status, 201)
  const writeOnly = await h.token(['content:create'], { types: { write: ['lead'] } })
  const q = (ds: string, extra = '') => `${P}/data/query/${ds}?query=${encodeURIComponent('*[_type == "post"]{_id}')}${extra}`
  const cases: [string, string, Record<string, unknown>][] = [
    ['anonymous drafts', q('production', '&perspective=drafts'), { anonymous: true }],
    ['anonymous private dataset', q('vault'), { anonymous: true }],
    ['write-only token', q('production'), { token: writeOnly }],
    ['write-only token, document', `${P}/data/doc/production/open`, { token: writeOnly }],
    ['anonymous, private dataset document', `${P}/data/doc/vault/open`, { anonymous: true }],
  ]
  for (const [name, path, auth] of cases) {
    const r = await h.call('GET', path, auth)
    // TES-743: a private dataset answers like a missing one (404); the hint still says how to send a token.
    assert.ok(r.status === 401 || r.status === 403 || (name.includes('private dataset') && r.status === 404), `${name}: ${r.status} ${r.text}`)
    assert.match(r.json.error.hint ?? '', /token/i, `${name}: ${r.text}`)
  }
})
