// C14 and TES-522: the list and gallery layouts of saved views (validation, storage, rows with a cover image), the
// preview title, subtitle and image every view row carries now that the views are the document list of every type,
// and the rows route's `where`, `params` and `meta` (the desk list's search and filters) — including the permission
// paths: a reader cannot save a shared gallery, `where` cannot reach a private type, and the MCP tools take the new
// layouts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, documentViewsUrl } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const call: typeof h.call = (method, path, opts) => h.call(method, documentViewsUrl(path), opts)
const V = `/v1/projects/${h.pid}/datasets/production/views`
const P = `/p/${h.pid}/v1`
const img = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: `image-${id}-10x10-png` } })

const TYPES = [
  { name: 'person', type: 'document', preview: { select: { title: 'name', subtitle: 'role', media: 'photo' } },
    fields: [{ name: 'name', type: 'string' }, { name: 'role', type: 'string' }, { name: 'photo', type: 'image' }, { name: 'banner', type: 'image' }, { name: 'site', type: 'url' }] },
  { name: 'article', type: 'document', fields: [{ name: 'title', type: 'string', localized: true }, { name: 'rank', type: 'number' }] },
  { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
]

test('setup: types with images and preview selects', async () => {
  const r = await call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: TYPES } } })
  assert.equal(r.status, 200, r.text)
  const mutations = [
    { createOrReplace: { _id: 'drafts.ada', _type: 'person', name: 'Ada', role: 'Editor', photo: img('a'), banner: img('b'), site: 'https://ada.example' } },
    { createOrReplace: { _id: 'drafts.ben', _type: 'person', name: 'Ben', role: 'Writer', banner: img('c') } },
    { createOrReplace: { _id: 'drafts.cy', _type: 'person', name: 'Cy' } },
    { createOrReplace: { _id: 'a1', _type: 'article', title: { en: 'First' }, rank: 1 } },
    { createOrReplace: { _id: 's1', _type: 'secret', title: 'Hidden' } },
  ]
  const m = await call('POST', `${P}/data/mutate/production`, { body: { mutations } })
  assert.equal(m.status, 200, m.text)
})

test('list and gallery views: saved with their settings, listed, read back; dry runs store nothing', async () => {
  const list = await call('PUT', `${V}/people-list`, { body: { type: 'person', name: 'People', kind: 'list', columns: ['role', 'site'] } })
  assert.equal(list.status, 201, list.text)
  assert.equal(list.json.view.kind, 'list')
  assert.deepEqual(list.json.view.columns, ['role', 'site'])
  const gallery = await call('PUT', `${V}/people-cards`, { body: { type: 'person', name: 'Cards', kind: 'gallery', cover: 'banner', cardSize: 'large', columns: ['role'] } })
  assert.equal(gallery.status, 201, gallery.text)
  assert.equal(gallery.json.view.cover, 'banner')
  assert.equal(gallery.json.view.cardSize, 'large')
  const none = await call('PUT', `${V}/people-plain?dryRun=true`, { body: { type: 'person', name: 'Plain', kind: 'gallery', cover: 'none' } })
  assert.equal(none.status, 200, none.text)
  assert.equal(none.json.dryRun, true)
  assert.equal(none.json.view.cover, 'none')
  assert.equal(none.json.view.cardSize, undefined, 'medium is the default and not stored')
  const views = (await call('GET', `${V}?type=person`)).json.views
  assert.deepEqual(views.map((v: any) => [v.id, v.kind]), [['people-list', 'list'], ['people-cards', 'gallery']], 'the dry run stored nothing; the defaults step aside')
  assert.equal((await call('GET', `${V}/people-cards`)).json.view.cardSize, 'large')
})

test('validation: layouts, cover and cardSize name the path and have a hint', async () => {
  const bad = async (body: Record<string, unknown>, path: string, msg: RegExp) => {
    const r = await call('PUT', `${V}/x-bad`, { body: { type: 'person', name: 'X', ...body } })
    assert.equal(r.status, 422, `${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'view_invalid')
    assert.equal(r.json.error.details.path, path)
    assert.match(`${r.json.error.message} ${r.json.error.hint}`, msg)
  }
  await bad({ kind: 'feed' }, 'kind', /one of table, board, list, gallery, calendar, timeline, map, chart, record.*gallery: cards with a cover image/)
  await bad({ kind: 'table', cover: 'photo' }, 'cover', /cover applies to gallery views/)
  await bad({ kind: 'list', cardSize: 'small' }, 'cardSize', /cardSize applies to gallery views/)
  await bad({ kind: 'gallery', cover: 'role' }, 'cover', /"role" is not an image field.*Image fields of person: photo, banner/)
  await bad({ kind: 'gallery', cover: 'nope' }, 'cover', /has no field "nope"/)
  await bad({ kind: 'gallery', cardSize: 'huge' }, 'cardSize', /cardSize must be one of small, medium, large/)
})

test('rows: preview title, subtitle and image on every layout; a gallery shows its cover field, or none', async () => {
  const rows = async (id: string, body: Record<string, unknown> = {}) => {
    const r = await call('POST', `${V}/${id}/rows`, { body: { limit: 50, ...body } })
    assert.equal(r.status, 200, r.text)
    return Object.fromEntries(r.json.rows.map((x: any) => [x._id, x]))
  }
  // The default table of a type without a title field: the title is preview.select.title, the image preview.select.media.
  const t = await rows('default.person.table')
  assert.equal(t.ada.title, 'Ada')
  assert.equal(t.ada.subtitle, 'Editor')
  assert.equal(t.ada.media.asset._ref, 'image-a-10x10-png')
  assert.equal(t.cy.subtitle, undefined, 'no subtitle without a value')
  assert.equal(t.cy.media, undefined, 'no image without one')
  // A gallery with a cover field shows that field.
  const g = await rows('people-cards')
  assert.equal(g.ada.media.asset._ref, 'image-b-10x10-png')
  assert.equal(g.ben.media.asset._ref, 'image-c-10x10-png')
  assert.deepEqual(g.ada.values, { role: 'Editor' })
  // cover "none": no images; an unsaved gallery without cover: the preview image.
  const n = await rows('people-cards', { view: { name: 'N', kind: 'gallery', cover: 'none' } })
  assert.equal(n.ada.media, undefined)
  const d = await rows('people-cards', { view: { name: 'D', kind: 'gallery' } })
  assert.equal(d.ada.media.asset._ref, 'image-a-10x10-png')
  // A localized title field reads in the rows' language.
  assert.equal((await rows('default.article.table')).a1.title, 'First')
  // The "How to get" query names the subtitle and the image too.
  const r = await call('POST', `${V}/people-cards/rows`, { body: {} })
  assert.match(r.json.groq.query, /"subtitle": role, "media": banner/)
})

test('rows: where and params narrow any view; meta adds values; reserved and malformed options are 400', async () => {
  const ok = await call('POST', `${V}/people-list/rows`, { body: { where: 'name match $q', params: { q: 'b*' }, meta: { photo: 'defined(photo)', who: 'upper(name)' } } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.rows.map((x: any) => x._id), ['ben'])
  assert.equal(ok.json.total, 1)
  assert.deepEqual(ok.json.rows[0].meta, { photo: false, who: 'BEN' })
  assert.match(ok.json.groq.query, /\(name match \$q\)/)
  assert.equal(ok.json.groq.params.q, 'b*')
  const bad = async (body: Record<string, unknown>, msg: RegExp) => {
    const r = await call('POST', `${V}/people-list/rows`, { body })
    assert.equal(r.status, 400, r.text)
    assert.match(`${r.json.error.message} ${r.json.error.hint}`, msg)
    assert.ok(r.json.error.hint)
  }
  await bad({ where: 'name == $type', params: { type: 'x' } }, /\$type is the view's own/)
  await bad({ params: { v0: 1 } }, /\$v0 is the view's own/)
  await bad({ params: { 'bad name': 1 } }, /not valid/)
  await bad({ where: 'x'.repeat(5000) }, /at most 4000 characters/)
  await bad({ meta: { lang: '' } }, /meta\.lang must be a GROQ-lite expression/)
  await bad({ meta: { 'a-b': '_lang' } }, /meta key "a-b" is not valid/)
  // A malformed filter is the query's own 400.
  const parse = await call('POST', `${V}/people-list/rows`, { body: { where: 'name ==' } })
  assert.equal(parse.status, 400, parse.text)
})

test('access: where runs as the caller (no private documents); a reader saves only personal galleries', async () => {
  const reader = await h.token(['content:read'], { types: { read: ['*'], write: null } })
  // A filter that names a private type's documents finds nothing: the rows are the caller's query.
  const r = await h.call('POST', `${V}/default.person.table/rows`, { token: reader, body: { where: 'count(*[_type == "secret"]) > 0' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.total, 0)
  const owner = await h.call('POST', `${V}/default.person.table/rows`, { body: { where: 'count(*[_type == "secret"]) > 0' } })
  assert.equal(owner.json.total, 3, 'the owner reads the private type, so the same filter holds')
  // Shared views need content:write; a personal gallery needs only content:read.
  const shared = await call('PUT', `${V}/reader-cards`, { token: reader, body: { type: 'person', name: 'Mine', kind: 'gallery' } })
  assert.equal(shared.status, 403, shared.text)
  const mine = await call('PUT', `${V}/reader-cards`, { token: reader, body: { type: 'person', name: 'Mine', kind: 'gallery', personal: true, cardSize: 'small' } })
  assert.equal(mine.status, 201, mine.text)
  assert.equal(mine.json.view.personal, true)
  // The private type's views stay hidden from the reader, gallery or not.
  assert.equal((await call('PUT', `${V}/secret-cards`, { token: reader, body: { type: 'secret', name: 'S', kind: 'gallery', personal: true } })).status, 404)
})

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('MCP: upsert_view takes list and gallery (cover, cardSize); query_view takes where; denial for a reader', async () => {
  const admin = await h.token(['admin'])
  const tools = (await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/list' } })).json.result.tools as any[]
  const upsert = tools.find((t) => t.name === 'upsert_view')
  assert.deepEqual(upsert.inputSchema.properties.layout.enum, ['table', 'board', 'list', 'gallery', 'calendar', 'timeline', 'map', 'chart', 'record'])
  assert.deepEqual(upsert.inputSchema.properties.cardSize.enum, ['small', 'medium', 'large'])
  assert.ok(upsert.inputSchema.properties.cover)
  assert.match(upsert.description, /gallery \(cover, cardSize\)/)
  assert.ok(tools.find((t) => t.name === 'query_view').inputSchema.properties.where)

  const writer = await h.token(['content:read', 'content:write'])
  const dry = await mcp(writer, 'upsert_view', { id: 'agent-gallery', type: 'person', name: 'Agent cards', layout: 'gallery', cover: 'photo', cardSize: 'small', columns: ['role'], dryRun: true })
  assert.ok(!dry.isError, dry.text)
  assert.equal(dry.json.dryRun, true)
  const bad = await mcp(writer, 'upsert_view', { id: 'agent-gallery', type: 'person', name: 'Agent cards', layout: 'gallery', cover: 'role' })
  assert.ok(bad.isError)
  assert.match(bad.text, /view_invalid/)
  const saved = await mcp(writer, 'upsert_view', { id: 'agent-gallery', type: 'person', name: 'Agent cards', layout: 'gallery', cover: 'photo', cardSize: 'small', columns: ['role'] })
  assert.ok(!saved.isError, saved.text)
  assert.deepEqual([saved.json.view.kind, saved.json.view.cover, saved.json.view.cardSize], ['gallery', 'photo', 'small'])
  const list = await mcp(writer, 'upsert_view', { id: 'agent-list', type: 'person', name: 'Agent list', layout: 'list', columns: ['role'] })
  assert.equal(list.json.view.kind, 'list')
  const q = await mcp(writer, 'query_view', { id: 'agent-gallery', where: 'name match $q', params: { q: 'ada' } })
  assert.ok(!q.isError, q.text)
  assert.deepEqual(q.json.rows.map((x: any) => [x._id, x.title, x.subtitle, x.media.asset._ref]), [['ada', 'Ada', 'Editor', 'image-a-10x10-png']])
  const reader = await h.token(['content:read'])
  const denied = await mcp(reader, 'upsert_view', { id: 'r-gallery', type: 'person', name: 'R', layout: 'gallery' })
  assert.ok(denied.isError)
  assert.match(denied.text, /forbidden|content:write/)
})
