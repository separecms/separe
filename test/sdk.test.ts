import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { createClient, SepareClientError, Patch, Transaction } from '../sdk/index.js'
import { createImageUrlBuilder, separeImageLoader, hotspotToObjectPosition, getImageDimensions } from '../sdk/image.js'
import { toPlainText, toHTML } from '../sdk/portable-text.js'
import { createRevalidateHandler } from '../sdk/next/revalidate.js'
import { verifySepareSignature } from '../sdk/webhooks.js'
import { inferTypes, defineEnableDraftMode, defineDisableDraftMode } from '../sdk/next/index.js'
import { createFetchHelpers } from '../sdk/next/fetch.js' // defineLive() minus <SepareLive/>, which needs react
import { enableDraftMode } from '../sdk/preview.js'

type Call = { url: string; init: any }

/** Fake fetch that records calls and answers with a fixed status/body. */
function fakeFetch(status = 200, body: unknown = { query: '', result: [], ms: 1, cacheTags: [] }) {
  const calls: Call[] = []
  const fn = async (url: string, init: any) => {
    calls.push({ url, init })
    // TES-601: a current server echoes the public view it applied.
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...(url.includes('visibility=public') ? { 'Separe-Visibility': 'public' } : {}) } })
  }
  return { fn, calls }
}

const baseConfig = { apiHost: 'https://cms.example.com/', projectId: 'a1b2c3d4', dataset: 'production' }

describe('client', () => {
  test('query GET with params, perspective and default apiVersion', async () => {
    const f = fakeFetch(200, { query: 'q', result: [{ title: 'Hi' }], ms: 2, cacheTags: ['separe:a1b2c3d4:type:post'] })
    const client = createClient({ ...baseConfig, useCdn: true, fetch: f.fn })
    const result = await client.fetch('*[_type == "post" && slug.current == $slug]{title}', { slug: 'a b+c', n: 3 })
    assert.deepEqual(result, [{ title: 'Hi' }])
    const { url, init } = f.calls[0]
    assert.equal(init.method, 'GET')
    assert.equal(init.cache, undefined, 'useCdn + published + no token keeps HTTP caching')
    assert.ok(url.startsWith('https://cms.example.com/p/a1b2c3d4/v2026-11-01/data/query/production?query='))
    const u = new URL(url)
    assert.equal(u.searchParams.get('query'), '*[_type == "post" && slug.current == $slug]{title}')
    assert.equal(u.searchParams.get('$slug'), '"a b+c"')
    assert.equal(u.searchParams.get('$n'), '3')
    assert.equal(u.searchParams.get('perspective'), 'published')
    assert.equal(init.headers.Authorization, undefined)
  })

  test('filterResponse=false, token, no-store and drafts perspective', async () => {
    const body = { query: 'q', result: 1, ms: 5, cacheTags: ['x'] }
    const f = fakeFetch(200, body)
    const client = createClient({ ...baseConfig, useCdn: true, token: 'sk_1', apiVersion: '2026-12-24', fetch: f.fn })
    const full = await client.fetch('count(*)', {}, { filterResponse: false, perspective: 'drafts' })
    assert.deepEqual(full, body)
    const { url, init } = f.calls[0]
    assert.ok(url.includes('/v2026-12-24/'))
    assert.equal(new URL(url).searchParams.get('perspective'), 'drafts')
    assert.equal(init.headers.Authorization, 'Bearer sk_1')
    assert.equal(init.cache, 'no-store')
    // Caller-provided `next` wins over the implicit no-store.
    await client.fetch('count(*)', {}, { next: { tags: ['a'] } })
    assert.deepEqual(f.calls[1].init.next, { tags: ['a'] })
    assert.equal(f.calls[1].init.cache, undefined)
  })

  test('POST fallback for long queries', async () => {
    const f = fakeFetch()
    const client = createClient({ ...baseConfig, fetch: f.fn })
    const long = `*[_type == "post" && title == $t]{${'title,'.repeat(2000)}}`
    await client.fetch(long, { t: 'x' }, { perspective: 'raw' })
    const { url, init } = f.calls[0]
    assert.equal(init.method, 'POST')
    assert.equal(url, 'https://cms.example.com/p/a1b2c3d4/v2026-11-01/data/query/production')
    assert.equal(init.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(init.body), { query: long, params: { t: 'x' }, perspective: 'raw' })
  })

  test('TES-473: getDocuments: groups of 100 ids, POST when a group\'s URL is too long, results in the order asked', async () => {
    const calls: Call[] = []
    const fn = async (url: string, init: any) => {
      calls.push({ url, init })
      const ids: string[] = init.method === 'POST' ? JSON.parse(init.body).ids : decodeURIComponent(url.split('/data/doc/production/')[1]).split(',')
      return new Response(JSON.stringify({ documents: ids.filter((id) => !id.endsWith('-missing')).map((_id) => ({ _id })) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    const client = createClient({ ...baseConfig, fetch: fn })
    // Short list: one GET, as before.
    assert.deepEqual(await client.getDocuments(['a', 'b-missing']), [{ _id: 'a' }, null])
    assert.equal(calls[0].init.method, 'GET')
    // 250 long ids: three groups (100, 100, 50). The URLs of the first two pass 8 KB: POST with the ids in the body.
    calls.length = 0
    const ids = Array.from({ length: 250 }, (_, i) => `post-${String(i).padStart(3, '0')}-${'x'.repeat(90)}`)
    const docs = await client.getDocuments(ids)
    assert.deepEqual(docs.map((d: any) => d?._id), ids)
    assert.deepEqual(calls.map((c) => c.init.method), ['POST', 'POST', 'GET'])
    assert.equal(calls[0].url, 'https://cms.example.com/p/a1b2c3d4/v2026-11-01/data/doc/production')
    assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
    assert.deepEqual(calls.slice(0, 2).map((c) => JSON.parse(c.init.body).ids.length), [100, 100])
    // 150 short ids: two GETs (the server answers 100 per request; before, ids past 100 came back null).
    calls.length = 0
    const short = Array.from({ length: 150 }, (_, i) => `p${i}`)
    assert.deepEqual((await client.getDocuments(short)).map((d: any) => d?._id), short)
    assert.deepEqual(calls.map((c) => c.init.method), ['GET', 'GET'])
  })

  test('error envelope becomes SepareClientError', async () => {
    const f = fakeFetch(400, { error: { code: 'query_parse_error', message: 'Unexpected token', details: { start: 3 }, hint: 'check brackets' } })
    const client = createClient({ ...baseConfig, fetch: f.fn })
    await assert.rejects(client.fetch('*[', {}), (err: any) => {
      assert.ok(err instanceof SepareClientError)
      assert.equal(err.status, 400)
      assert.equal(err.code, 'query_parse_error')
      assert.equal(err.message, 'Unexpected token')
      assert.deepEqual(err.details, { start: 3 })
      assert.equal(err.hint, 'check brackets')
      return true
    })
  })

  test('getDocument, mutate, action, upload, withConfig', async () => {
    const f = fakeFetch(200, { documents: [{ _id: 'post-42', _type: 'post' }], document: { _id: 'image-abc-10x10-png' }, transactionId: 't1', results: [] })
    const client = createClient({ ...baseConfig, token: 'tok', fetch: f.fn })
    assert.deepEqual(await client.getDocument('post-42'), { _id: 'post-42', _type: 'post' })
    assert.equal(f.calls[0].url, 'https://cms.example.com/p/a1b2c3d4/v2026-11-01/data/doc/production/post-42')

    await client.mutate([{ create: { _type: 'x' } }], { dryRun: true, returnDocuments: true, transactionId: 'tx-1' })
    assert.equal(f.calls[1].url, 'https://cms.example.com/p/a1b2c3d4/v2026-11-01/data/mutate/production?dryRun=true&returnDocuments=true')
    assert.deepEqual(JSON.parse(f.calls[1].init.body), { mutations: [{ create: { _type: 'x' } }], transactionId: 'tx-1' })

    await client.action({ actionType: 'sanity.action.document.publish', publishedId: 'post-42' }, { dryRun: true })
    assert.ok(f.calls[2].url.endsWith('/data/actions/production'))
    assert.deepEqual(JSON.parse(f.calls[2].init.body), { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'post-42' }], dryRun: true })

    const doc = await client.assets.upload('image', new Uint8Array([1, 2, 3]), { filename: 'team photo.png', contentType: 'image/png', altText: 'Team' })
    assert.deepEqual(doc, { _id: 'image-abc-10x10-png' })
    assert.equal(f.calls[3].url, 'https://cms.example.com/p/a1b2c3d4/v2026-11-01/assets/images/production?filename=team%20photo.png&altText=Team')
    assert.equal(f.calls[3].init.headers['Content-Type'], 'image/png')
    assert.equal(f.calls[3].init.headers.Authorization, 'Bearer tok')

    const staging = client.withConfig({ dataset: 'staging' })
    assert.equal(staging.config().dataset, 'staging')
    assert.equal(client.config().dataset, 'production')
  })
})

/** Fake fetch that answers each call with `respond(url, init)` (JSON). */
function scriptedFetch(respond: (url: string, init: any) => unknown, status = 200) {
  const calls: Call[] = []
  const fn = async (url: string, init: any) => {
    calls.push({ url, init })
    return new Response(JSON.stringify(respond(url, init)), { status, headers: { 'Content-Type': 'application/json' } })
  }
  return { fn, calls }
}
/** The server's mutate answer: one result per mutated id, the written documents with returnDocuments. */
const mutateAnswer = (url: string, init: any) => {
  const { mutations } = JSON.parse(init.body)
  const docs: any[] = []
  const results: any[] = []
  for (const m of mutations) {
    const [op, v] = Object.entries(m)[0] as [string, any]
    const id = v._id ?? v.id ?? 'q-1'
    results.push({ id, operation: op === 'delete' ? 'delete' : op === 'patch' ? 'update' : 'create' })
    if (op !== 'delete') docs.push({ _id: id, _type: v._type ?? 'post', _rev: 'r1' })
  }
  return { transactionId: 'tx', dryRun: false, results, validation: [], ...(new URL(url).searchParams.get('returnDocuments') === 'true' ? { documents: docs } : {}) }
}
const body = (c: Call) => JSON.parse(c.init.body)

describe('write helpers (@sanity/client shapes)', () => {
  test('create, createOrReplace, createIfNotExists return the document; returnDocuments: false the ids', async () => {
    const f = scriptedFetch(mutateAnswer)
    const client = createClient({ ...baseConfig, token: 'w', fetch: f.fn })
    assert.deepEqual(await client.create({ _type: 'post', _id: 'a', title: 'A' }), { _id: 'a', _type: 'post', _rev: 'r1' })
    assert.ok(f.calls[0].url.endsWith('/data/mutate/production?returnDocuments=true'))
    assert.deepEqual(body(f.calls[0]).mutations, [{ create: { _type: 'post', _id: 'a', title: 'A' } }])
    assert.equal(f.calls[0].init.headers.Authorization, 'Bearer w')
    await client.createOrReplace({ _id: 'b', _type: 'post' }, { dryRun: true })
    assert.match(f.calls[1].url, /\?dryRun=true&returnDocuments=true$/)
    assert.deepEqual(body(f.calls[1]).mutations, [{ createOrReplace: { _id: 'b', _type: 'post' } }])
    const ids = await client.createIfNotExists({ _id: 'c', _type: 'post' }, { returnDocuments: false })
    assert.equal(ids.documentId, 'c')
    assert.equal(ids.transactionId, 'tx')
    assert.ok(!f.calls[2].url.includes('returnDocuments'))
    assert.throws(() => client.create({ title: 'no type' } as any), /_type/)
    assert.throws(() => client.createOrReplace({ _type: 'post' } as any), /_id/)
  })

  test('delete by id or query returns the ids result', async () => {
    const f = scriptedFetch(mutateAnswer)
    const client = createClient({ ...baseConfig, fetch: f.fn })
    const r = await client.delete('a')
    assert.deepEqual(r.documentIds, ['a'])
    assert.deepEqual(body(f.calls[0]).mutations, [{ delete: { id: 'a' } }])
    await client.delete({ query: '*[_type == $t]', params: { t: 'tmp' } })
    assert.deepEqual(body(f.calls[1]).mutations, [{ delete: { query: '*[_type == $t]', params: { t: 'tmp' } } }])
  })

  test('patch builder: every operation, ifRevisionId, selections, commit shapes', async () => {
    const f = scriptedFetch(mutateAnswer)
    const client = createClient({ ...baseConfig, fetch: f.fn })
    const p = client.patch('post-1')
      .set({ title: 'T' }).set({ 'seo.title': 'S' }).setIfMissing({ tags: [] }).unset(['old']).unset(['older'])
      .inc({ views: 1 }).dec({ stock: 2 }).append('tags', ['x']).ifRevisionId('rev-9')
    assert.ok(p instanceof Patch)
    assert.deepEqual(p.serialize(), { id: 'post-1', set: { title: 'T', 'seo.title': 'S' }, setIfMissing: { tags: [] }, unset: ['old', 'older'], inc: { views: 1 }, dec: { stock: 2 }, insert: { after: 'tags[-1]', items: ['x'] }, ifRevisionID: 'rev-9' })
    assert.deepEqual(await p.commit(), { _id: 'post-1', _type: 'post', _rev: 'r1' })
    assert.deepEqual(body(f.calls[0]).mutations, [{ patch: p.serialize() }])
    assert.deepEqual(client.patch('x').prepend('items', [1]).serialize().insert, { before: 'items[0]', items: [1] })
    assert.deepEqual(client.patch('x').insert('replace', 'items[_key=="k"]', [2]).serialize().insert, { replace: 'items[_key=="k"]', items: [2] })
    assert.throws(() => client.patch('x').insert('middle' as any, 'a[0]', []), /before, after, replace/)
    assert.deepEqual(client.patch(['a', 'b']).set({ n: 1 }).serialize(), { query: '*[_id in $ids]', params: { ids: ['a', 'b'] }, set: { n: 1 } })
    // A query patch returns every patched document by default (returnFirst is false).
    const all = await client.patch({ query: '*[_type == "post"]' }).set({ n: 1 }).commit()
    assert.ok(Array.isArray(all))
    const res = await client.patch('post-1', { set: { a: 1 } }).commit({ returnDocuments: false })
    assert.equal((res as any).documentId, 'post-1')
    // mutate() takes a Patch too.
    await client.mutate(client.patch('post-1').inc({ n: 1 }))
    assert.deepEqual(body(f.calls[f.calls.length - 1]).mutations, [{ patch: { id: 'post-1', inc: { n: 1 } } }])
  })

  test('transaction builder: create, patch by function or object, delete, transactionId, commit', async () => {
    const f = scriptedFetch(mutateAnswer)
    const client = createClient({ ...baseConfig, fetch: f.fn })
    const trx = client.transaction()
      .create({ _type: 'post', _id: 'n1' })
      .createOrReplace({ _id: 'n2', _type: 'post' })
      .createIfNotExists({ _id: 'n3', _type: 'post' })
      .patch('n1', (p) => p.set({ title: 'X' }))
      .patch('n2', { inc: { views: 1 } })
      .patch(client.patch('n3').unset(['a']))
      .delete('old')
      .transactionId('my-tx')
    assert.ok(trx instanceof Transaction)
    assert.equal(trx.transactionId(), 'my-tx')
    const r = await trx.commit()
    assert.deepEqual(r.documentIds, ['n1', 'n2', 'n3', 'n1', 'n2', 'n3', 'old'])
    const sent = body(f.calls[0])
    assert.equal(sent.transactionId, 'my-tx')
    assert.deepEqual(sent.mutations.slice(3), [{ patch: { id: 'n1', set: { title: 'X' } } }, { patch: { id: 'n2', inc: { views: 1 } } }, { patch: { id: 'n3', unset: ['a'] } }, { delete: { id: 'old' } }])
    assert.ok(!f.calls[0].url.includes('returnDocuments'), 'a transaction returns ids by default')
    const docs = await client.transaction().create({ _type: 'post', _id: 'd1' }).commit({ returnDocuments: true })
    assert.deepEqual(docs, [{ _id: 'd1', _type: 'post', _rev: 'r1' }])
    assert.throws(() => client.transaction().patch('x', () => 'nope' as any), /must return the patch/)
    assert.throws(() => new Transaction().commit(), /No client/)
  })
})

describe('actions, versions and releases (Sanity action names)', () => {
  const answer = (url: string) => (url.includes('/data/actions/') ? { transactionId: 'tx', dryRun: false, results: [], validation: [] }
    : url.includes('/releases/production/nope') ? { error: { code: 'release_not_found', message: 'nope' } }
    : url.match(/\/releases\/production\?/) || url.endsWith('/releases/production') ? { releases: [{ id: 'r1' }] }
    : url.includes('/releases/production/') ? { id: 'r1', state: 'active', documents: [{ id: 'p1' }] }
    : url.includes('/schedules/') ? { schedules: [{ id: 's1' }] } : {})
  const setup = () => {
    const calls: Call[] = []
    const fn = async (url: string, init: any) => {
      calls.push({ url, init })
      const status = url.includes('/releases/production/nope') ? 404 : 200
      return new Response(JSON.stringify(answer(url)), { status, headers: { 'Content-Type': 'application/json' } })
    }
    return { calls, client: createClient({ ...baseConfig, token: 'p', fetch: fn }) }
  }
  const actionsOf = (c: Call) => JSON.parse(c.init.body).actions

  test('client.action passes options; version helpers build Sanity version actions', async () => {
    const { calls, client } = setup()
    await client.action([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { a: 1 } } }], { strict: true, returnDocuments: true, transactionId: 't1', token: 'other' })
    assert.deepEqual(JSON.parse(calls[0].init.body), { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { a: 1 } } }], strict: true, returnDocuments: true, transactionId: 't1' })
    assert.equal(calls[0].init.headers.Authorization, 'Bearer other')
    await client.createVersion({ document: { _type: 'post', title: 'Spring' }, publishedId: 'p1', releaseId: 'rS' })
    assert.deepEqual(actionsOf(calls[1]), [{ actionType: 'sanity.action.document.version.create', publishedId: 'p1', versionId: 'versions.rS.p1', document: { _type: 'post', title: 'Spring', _id: 'versions.rS.p1' } }])
    await client.createVersion({ baseId: 'p1', publishedId: 'p1' })
    assert.deepEqual(actionsOf(calls[2]), [{ actionType: 'sanity.action.document.version.create', publishedId: 'p1', versionId: 'drafts.p1', baseId: 'p1' }])
    await client.createVersion({ document: { _id: 'versions.rS.p2', _type: 'post' }, releaseId: 'rS' })
    assert.equal(actionsOf(calls[3])[0].publishedId, 'p2')
    await client.discardVersion({ publishedId: 'p1', releaseId: 'rS' })
    assert.deepEqual(actionsOf(calls[4]), [{ actionType: 'sanity.action.document.version.discard', versionId: 'versions.rS.p1' }])
    await client.discardVersion({ publishedId: 'p1' }, true)
    assert.deepEqual(actionsOf(calls[5]), [{ actionType: 'sanity.action.document.version.discard', versionId: 'drafts.p1', purge: true }])
    await client.replaceVersion({ document: { _type: 'post', title: 'X' }, publishedId: 'p1', releaseId: 'rS' })
    assert.deepEqual(actionsOf(calls[6]), [{ actionType: 'sanity.action.document.version.replace', document: { _type: 'post', title: 'X', _id: 'versions.rS.p1' } }])
    await client.unpublishVersion({ publishedId: 'p1', releaseId: 'rS' })
    assert.deepEqual(actionsOf(calls[7]), [{ actionType: 'sanity.action.document.version.unpublish', publishedId: 'p1', versionId: 'versions.rS.p1' }])
    assert.throws(() => client.createVersion({ baseId: 'x' } as any), /publishedId/)
  })

  test('client.releases: reads over the release routes, writes as release actions', async () => {
    const { calls, client } = setup()
    const created = await client.releases.create({ metadata: { title: 'Spring' } })
    assert.match(created.releaseId, /^r[A-Za-z0-9]{8}$/)
    assert.deepEqual(created.metadata, { releaseType: 'undecided', title: 'Spring' })
    assert.deepEqual(actionsOf(calls[0]), [{ actionType: 'sanity.action.release.create', releaseId: created.releaseId, metadata: { releaseType: 'undecided', title: 'Spring' } }])
    assert.equal((await client.releases.create({ releaseId: 'mine', metadata: { title: 'M', releaseType: 'asap' } })).releaseId, 'mine')
    await client.releases.edit({ releaseId: 'r1', patch: { set: { metadata: { title: 'New' } } } })
    assert.deepEqual(actionsOf(calls[2]), [{ actionType: 'sanity.action.release.edit', releaseId: 'r1', patch: { set: { metadata: { title: 'New' } } } }])
    await client.releases.schedule({ releaseId: 'r1', publishAt: new Date('2026-12-01T09:00:00Z') })
    assert.deepEqual(actionsOf(calls[3]), [{ actionType: 'sanity.action.release.schedule', releaseId: 'r1', publishAt: '2026-12-01T09:00:00.000Z' }])
    const simple = ['publish', 'archive', 'unarchive', 'unschedule', 'delete'] as const
    for (const [i, m] of simple.entries()) {
      await client.releases[m]({ releaseId: 'r1' }, m === 'publish' ? { dryRun: true } : undefined)
      assert.deepEqual(JSON.parse(calls[4 + i].init.body), { actions: [{ actionType: `sanity.action.release.${m}`, releaseId: 'r1' }], ...(m === 'publish' ? { dryRun: true } : {}) })
    }
    await client.releases.revert({ releaseId: 'r1' })
    assert.deepEqual(actionsOf(calls[9]), [{ actionType: 'separe.action.release.revert', releaseId: 'r1' }])
    assert.ok(calls.slice(0, 10).every((c) => c.url.endsWith('/v2026-11-01/data/actions/production') && c.init.method === 'POST'))

    assert.deepEqual(await client.releases.getAll({ state: ['active', 'scheduled'] }), [{ id: 'r1' }])
    assert.match(calls[10].url, /\/releases\/production\?state=active%2Cscheduled$/)
    assert.equal((await client.releases.get({ releaseId: 'r1' }))?.state, 'active')
    assert.equal(await client.releases.get({ releaseId: 'nope' }), undefined)
    assert.deepEqual(await client.releases.getDocuments({ releaseId: 'r1' }), [{ id: 'p1' }])
    assert.ok(calls.slice(10).every((c) => c.init.method === 'GET'))
  })

  test('client.schedules: document schedules', async () => {
    const { calls, client } = setup()
    assert.deepEqual(await client.schedules.list({ documentId: 'p1', state: 'scheduled' }), [{ id: 's1' }])
    assert.match(calls[0].url, /\/schedules\/production\?documentId=p1&state=scheduled$/)
    await client.schedules.create({ documentId: 'p1', at: new Date('2026-12-01T09:00:00Z'), action: 'unpublish' })
    assert.deepEqual(JSON.parse(calls[1].init.body), { documentId: 'p1', at: '2026-12-01T09:00:00.000Z', action: 'unpublish' })
    await client.schedules.cancel({ scheduleId: 's 1' })
    assert.equal(calls[2].init.method, 'DELETE')
    assert.ok(calls[2].url.endsWith('/schedules/production/s%201'))
  })

  test('the website client has no management or duplicate methods', () => {
    const client = createClient(baseConfig) as any
    for (const gone of ['automations', 'email', 'submitForm']) assert.equal(client[gone], undefined, gone)
    for (const gone of ['list', 'update', 'putVersion', 'putVersions', 'getVersion', 'removeVersion', 'validate', 'scheduleDocument', 'schedules', 'cancelSchedule']) assert.equal(client.releases[gone], undefined, gone)
  })
})

describe('forms.submit', () => {
  test('JSON with meta fields and headers; FormData drops $ACTION keys', async () => {
    const f = fakeFetch(200, { ok: true, id: 'lead-1' })
    const client = createClient({ ...baseConfig, token: 'wo', fetch: f.fn })
    assert.deepEqual(await client.forms.submit('lead', { email: 'a@b.c' }, { page: '/c', idempotencyKey: 'k1', clientIp: '1.2.3.4' }), { ok: true, id: 'lead-1' })
    assert.ok(f.calls[0].url.endsWith('/forms/production/lead'))
    assert.deepEqual(JSON.parse(f.calls[0].init.body), { email: 'a@b.c', _page: '/c' })
    assert.equal(f.calls[0].init.headers['Idempotency-Key'], 'k1')
    assert.equal(f.calls[0].init.headers['X-Separe-Client-IP'], '1.2.3.4')
    const fd = new FormData()
    fd.set('email', 'a@b.c'); fd.set('$ACTION_ID_x', '')
    await client.forms.submit('contact', fd)
    const sent = f.calls[1].init.body as FormData
    assert.equal(sent.get('email'), 'a@b.c')
    assert.equal(sent.has('$ACTION_ID_x'), false)
  })
})

describe('image', () => {
  const urlFor = createImageUrlBuilder({ apiHost: 'https://cms.example.com', projectId: 'a1b2c3d4', dataset: 'production' }).image
  const field = {
    _type: 'image',
    asset: { _type: 'reference', _ref: 'image-3f2ac9-2400x1600-jpg' },
    hotspot: { x: 0.5, y: 0.4, width: 0.3, height: 0.3 },
    crop: { top: 0, bottom: 0.1, left: 0, right: 0 },
  }
  const base = 'https://cms.example.com/images/a1b2c3d4/production/3f2ac9-2400x1600.jpg'

  test('crop + hotspot, taller crop than target: trims top/bottom around hotspot', () => {
    // Crop area 2400x1440; 1200:630 → 2400x1260 window centered on hotspot y=640 → top 10.
    assert.equal(urlFor(field).width(1200).height(630).fit('crop').url(), `${base}?rect=0,10,2400,1260&w=1200&h=630&fit=crop`)
  })

  test('crop + hotspot, wider crop than target: trims sides around hotspot', () => {
    // Square from 2400x1440 → 1440x1440, centered on x=1200 → left 480.
    assert.equal(urlFor(field).width(500).height(500).url(), `${base}?rect=480,0,1440,1440&w=500&h=500`)
  })

  test('window clamps to the crop area', () => {
    const f = { ...field, hotspot: { x: 0.95, y: 0.5, width: 0.1, height: 0.1 } }
    // Hotspot center x=2280 would put the 1440 window at 1560..3000; clamp to 960..2400.
    assert.equal(urlFor(f).width(300).height(300).url(), `${base}?rect=960,0,1440,1440&w=300&h=300`)
  })

  test('width only uses the crop area; no crop means no rect', () => {
    assert.equal(urlFor(field).width(800).format('webp').quality(80).url(), `${base}?rect=0,0,2400,1440&w=800&fm=webp&q=80`)
    assert.equal(urlFor('image-3f2ac9-2400x1600-jpg').width(600).height(400).auto('format').dpr(2).url(), `${base}?w=600&h=400&auto=format&dpr=2`)
    assert.equal(urlFor({ _id: 'image-3f2ac9-2400x1600-jpg', url: 'x' }).blur(20).toString(), `${base}?blur=20`)
    assert.equal(urlFor(field).rect(1, 2, 3, 4).url(), `${base}?rect=1,2,3,4`)
  })

  test('accepts a client and a baseUrl override', () => {
    const client = createClient({ ...baseConfig, fetch: fakeFetch().fn })
    assert.equal(createImageUrlBuilder(client).image(field.asset).url(), base)
    assert.equal(createImageUrlBuilder({ baseUrl: '/media', projectId: 'p1', dataset: 'production' }).image(field.asset).url(), '/media/images/p1/production/3f2ac9-2400x1600.jpg')
    assert.throws(() => urlFor({ asset: { _ref: 'file-abc-pdf' } }).url(), /Unable to resolve/)
  })

  test('loader, object-position, dimensions', () => {
    assert.equal(separeImageLoader({ src: `${base}?rect=0,10,2400,1260&w=1200&h=630&fit=crop`, width: 640, quality: 70 }),
      `${base}?rect=0,10,2400,1260&w=640&h=336&fit=crop&q=70&auto=format`)
    assert.equal(separeImageLoader({ src: `${base}?w=100&q=10`, width: 320 }), `${base}?w=384&q=10&auto=format&fit=max`) // TES-707: the ladder width
    // QQ: like next-sanity's loader; an explicit format or fit is kept.
    assert.equal(separeImageLoader({ src: base, width: 640 }), `${base}?w=640&auto=format&fit=max`)
    assert.equal(separeImageLoader({ src: `${base}?fm=png&fit=clip`, width: 640 }), `${base}?fm=png&fit=clip&w=640`)
    assert.equal(separeImageLoader({ src: '/media/images/3f2ac9-2400x1600.jpg', width: 320 }), '/media/images/3f2ac9-2400x1600.jpg')
    assert.equal(hotspotToObjectPosition(field), '50% 40%')
    assert.equal(hotspotToObjectPosition({}), '50% 50%')
    assert.deepEqual(getImageDimensions(field), { width: 2400, height: 1600, aspectRatio: 1.5 })
  })

  test('TES-230: a field without its own hotspot/crop uses the dereferenced asset\'s defaults; its own values win', () => {
    const asset = { _id: 'image-3f2ac9-2400x1600-jpg', url: base, hotspot: field.hotspot, crop: field.crop }
    const bare = { _type: 'image', asset }
    // Same rectangles as the field that carries these values itself.
    assert.equal(urlFor(bare).width(1200).height(630).fit('crop').url(), `${base}?rect=0,10,2400,1260&w=1200&h=630&fit=crop`)
    assert.equal(urlFor(bare).width(800).url(), `${base}?rect=0,0,2400,1440&w=800`)
    // The asset document itself as the source.
    assert.equal(urlFor(asset).width(500).height(500).url(), `${base}?rect=480,0,1440,1440&w=500&h=500`)
    // Own hotspot (no crop): the asset's crop is not mixed in.
    assert.equal(urlFor({ ...bare, hotspot: { x: 0.5, y: 0.5, width: 1, height: 1 } }).width(800).url(), `${base}?w=800`)
    // Not dereferenced: nothing to fall back to.
    assert.equal(urlFor({ _type: 'image', asset: { _ref: asset._id } }).width(800).url(), `${base}?w=800`)
    assert.equal(urlFor(bare).ignoreImageParams().width(800).url(), `${base}?w=800`)
    assert.equal(hotspotToObjectPosition(bare), '50% 40%')
    assert.equal(hotspotToObjectPosition({ ...bare, crop: { top: 0.1, bottom: 0, left: 0, right: 0 } }), '50% 50%')
  })
})

describe('portable text', () => {
  const span = (text: string, marks: string[] = []) => ({ _type: 'span', text, marks })
  const blocks = [
    { _type: 'block', style: 'h2', markDefs: [], children: [span('Title <x>')] },
    { _type: 'block', style: 'normal', markDefs: [{ _key: 'l1', _type: 'link', href: 'https://a.example/?a=1&b=2' }, { _key: 'l2', _type: 'link', href: 'javascript:alert(1)' }],
      children: [span('Hi '), span('bold', ['strong', 'l1']), span(' and '), span('bad', ['l2', 'em'])] },
    { _type: 'block', listItem: 'bullet', level: 1, markDefs: [], children: [span('one')] },
    { _type: 'block', listItem: 'number', level: 2, markDefs: [], children: [span('one.a')] },
    { _type: 'block', listItem: 'number', level: 2, markDefs: [], children: [span('one.b')] },
    { _type: 'block', listItem: 'bullet', level: 1, markDefs: [], children: [span('two')] },
    { _type: 'callout', tone: 'info', text: 'Note' },
    { _type: 'block', style: 'blockquote', markDefs: [], children: [span('q', ['code', 'underline', 'strike-through'])] },
  ]

  test('toPlainText', () => {
    assert.equal(toPlainText(blocks.slice(0, 2)), 'Title <x>\n\nHi bold and bad')
    assert.equal(toPlainText(null), '')
  })

  test('toHTML: styles, marks, nested lists, escaping, custom types', () => {
    const html = toHTML(blocks, { components: { types: { callout: (v: any) => `<aside>${v.text}</aside>` } } })
    assert.equal(html,
      '<h2>Title &lt;x&gt;</h2>' +
      '<p>Hi <a href="https://a.example/?a=1&amp;b=2"><strong>bold</strong></a> and <a href="#"><em>bad</em></a></p>' +
      '<ul><li>one<ol><li>one.a</li><li>one.b</li></ol></li><li>two</li></ul>' +
      '<aside>Note</aside>' +
      '<blockquote><s><u><code>q</code></u></s></blockquote>')
  })
})

describe('webhooks + next', () => {
  const secret = 'whsec_test'
  const sign = (body: string, t: number) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`

  test('verifySepareSignature roundtrip, tamper, expiry', async () => {
    const body = JSON.stringify({ _id: 'post-1', _type: 'post', slug: 'hello' })
    const now = Math.floor(Date.now() / 1000)
    assert.equal(await verifySepareSignature(body, sign(body, now), secret), true)
    assert.equal(await verifySepareSignature(new TextEncoder().encode(body), sign(body, now - 299), secret), true)
    assert.equal(await verifySepareSignature(body + ' ', sign(body, now), secret), false)
    assert.equal(await verifySepareSignature(body, sign(body, now), 'other'), false)
    assert.equal(await verifySepareSignature(body, sign(body, now - 301), secret), false)
    assert.equal(await verifySepareSignature(body, 'garbage', secret), false)
    assert.equal(await verifySepareSignature(body, null, secret), false)
  })

  test('revalidate handler with injected revalidateTag', async () => {
    const seen: string[][] = []
    const POST = createRevalidateHandler({ secret, tags: (b) => [`post:${b.slug}`], revalidateTag: (t, p) => { seen.push([t, p]) } })
    const body = JSON.stringify({ _id: 'post-1', _type: 'post', slug: 'hello' })
    const req = (sig: string) => new Request('https://site/api/revalidate', { method: 'POST', body, headers: { 'separe-signature': sig, 'separe-project-id': 'a1b2c3d4' } })
    const ok = await POST(req(sign(body, Math.floor(Date.now() / 1000))))
    assert.equal(ok.status, 200)
    const p = 'separe:a1b2c3d4'
    assert.deepEqual(await ok.json(), { revalidated: [`${p}:untyped`, `${p}:type:post`, `${p}:doc:post-1`, 'post:hello'] })
    assert.deepEqual(seen, [[`${p}:untyped`, 'max'], [`${p}:type:post`, 'max'], [`${p}:doc:post-1`, 'max'], ['post:hello', 'max']])
    const bad = await POST(req('t=1,v1=00'))
    assert.equal(bad.status, 401)
  })

  test('inferTypes and separeFetch (published + draft mode)', async () => {
    assert.deepEqual(inferTypes(`*[_type == "post" && "x" in tags]{ "a": *[_type in ['author', "category"]] , "s": *["page" == _type] }`), ['post', 'author', 'category', 'page'])
    const f = fakeFetch(200, { result: { ok: 1 }, ms: 1, cacheTags: [] })
    const client = createClient({ ...baseConfig, useCdn: true, fetch: f.fn })
    let enabled = false
    const dm = async () => ({ isEnabled: enabled, enable() { enabled = true }, disable() { enabled = false } })
    const { separeFetch } = createFetchHelpers({ client, serverToken: 'read', draftMode: dm })
    assert.deepEqual(await separeFetch({ query: '*[_type == "post"][0]', tags: ['post:x'] }), { ok: 1 })
    assert.deepEqual(f.calls[0].init.next, { tags: ['separe:a1b2c3d4', 'separe:a1b2c3d4:type:post', 'post:x'] })
    assert.equal(f.calls[0].init.cache, 'force-cache')
    await separeFetch({ query: '*[_type == "post"]', revalidate: 60 })
    assert.deepEqual(f.calls[1].init.next, { tags: ['separe:a1b2c3d4', 'separe:a1b2c3d4:type:post'], revalidate: 60 })
    assert.equal(f.calls[1].init.cache, undefined)

    const enable = defineEnableDraftMode({ client, secret: 's3', draftMode: dm })
    const denied = await enable.GET(new Request('https://site/api/draft?secret=nope'))
    assert.equal(denied.status, 401)
    // TES-315 S3: the Next handler and separe/preview answer a wrong secret the same way.
    const web = await enableDraftMode(new Request('https://site/api/draft?secret=nope'), { secret: 's3' })
    assert.deepEqual(await denied.json(), await web.json())
    assert.equal(denied.status, web.status)
    const evil = await enable.GET(new Request('https://site/api/draft?secret=s3&redirect=//evil.com'))
    assert.equal(evil.headers.get('location'), '/')
    const res = await enable.GET(new Request('https://site/api/draft?secret=s3&redirect=/blog/x'))
    assert.equal(res.status, 307)
    assert.equal(res.headers.get('location'), '/blog/x')
    assert.equal(enabled, true)
    // A bare release id becomes release:<id>, as in separe/preview.
    const rel = await enable.GET(new Request('https://site/api/draft?secret=s3&perspective=rSpring'))
    assert.match(rel.headers.get('set-cookie') ?? '', /separe-preview-perspective=release%3ArSpring;/)
    const off = await defineDisableDraftMode({ draftMode: dm }).POST(new Request('https://site/api/draft-mode/disable?redirect=%2Fx', { method: 'POST' }))
    assert.equal(off.status, 303)
    assert.equal(off.headers.get('location'), '/x')
    assert.equal(enabled, false)
    enabled = true

    await separeFetch({ query: '*[_type == "post"]' })
    const { url, init } = f.calls[2]
    assert.equal(new URL(url).searchParams.get('perspective'), 'drafts')
    assert.equal(init.headers.Authorization, 'Bearer read')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.next, undefined)
  })
})
