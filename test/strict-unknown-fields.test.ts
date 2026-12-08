// TES-709: a strict write by an agent (MCP) refuses a field the schema does not have, with the
// nearest field name in the hint (top level, nested objects, array items, localized fields). A value stored before
// (a field removed from the schema) stays editable and removable; HTTP writes and non-strict writes keep the warning.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { systemAccess } from '../src/dataops/core.ts'
import { runInAiCall } from '../src/ai/runtime/scope.ts'

const h = await securityHarness()
const { call, http, pid } = h
after(() => h.cleanup())
const P = `/p/${pid}/v1`

let rpcId = 0
let token = ''
const mcp = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) })
  const j = await r.json() as any
  if (j.error) return { ok: false, data: j.error }
  const data = JSON.parse(j.result.content[0].text)
  return { ok: !j.result.isError, data: j.result.isError ? data.error : data }
}
const stored = (id: string) => h.app.store.load(h.app.dataset(h.app.admin.project(pid)!, 'production')).get(id)

before(async () => {
  const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [
      { name: 'title', type: 'string' },
      { name: 'meta', type: 'object', fields: [{ name: 'title', type: 'string' }, { name: 'description', type: 'text' }] },
      { name: 'blocks', type: 'array', of: [{ type: 'object', name: 'quote', fields: [{ name: 'text', type: 'text' }, { name: 'author', type: 'string' }] }] },
      { name: 'card', type: 'object', localized: true, fields: [{ name: 'label', type: 'string' }] },
    ] },
    { name: 'episode', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'audio', type: 'audio' }, { name: 'clip', type: 'video' }] }, // TES-719
  ] } } })
  assert.equal(deployed.status, 200, deployed.text)
  token = await h.token(['content:read', 'content:write', 'content:publish'])
  // Stored over HTTP (not an agent's strict write): a value whose field the schema does not have, as after a field was removed.
  const mut = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } },
    { createOrReplace: { _id: 'legacy', _type: 'post', title: 'Legacy', subtitle: 'kept', meta: { title: 'M', oldKey: 1 } } },
  ] } })
  assert.equal(mut.status, 200, mut.text)
})

test('top level: edit_document refuses a mistyped field with the nearest name, and writes nothing', async () => {
  const r = await mcp('edit_document', { id: 'p1', set: { titel: 'Typo' } })
  assert.equal(r.ok, false)
  assert.equal(r.data.code, 'field_not_in_schema', JSON.stringify(r.data))
  assert.match(r.data.hint, /Did you mean "titel" → "title"\?/)
  assert.match(r.data.hint, /get_schema \{ type: "post" \}/)
  assert.deepEqual(r.data.details.map((d: any) => [d.documentId, d.path, d.didYouMean]), [['drafts.p1', 'titel', 'title']])
  assert.ok(r.data.details[0].fields.includes('meta'))
  assert.equal(stored('drafts.p1'), undefined, 'no draft was written')
})

test('a field nothing is near names the fields of its level', async () => {
  const r = await mcp('edit_document', { id: 'p1', set: { bogusField: 1 } })
  assert.equal(r.data.code, 'field_not_in_schema')
  assert.equal(r.data.details[0].didYouMean, undefined)
  assert.match(r.data.hint, /Fields here: title, meta, blocks, card/)
})

test('create_document refuses it too (nothing is created), and a dry run answers the same error', async () => {
  const r = await mcp('create_document', { type: 'post', id: 'p2', attributes: { title: 'Two', titel: 'x' } })
  assert.equal(r.data.code, 'field_not_in_schema')
  assert.equal(stored('drafts.p2'), undefined)
  const dry = await mcp('edit_document', { id: 'p1', set: { titel: 'Typo' }, dryRun: true })
  assert.equal(dry.ok, false)
  assert.equal(dry.data.code, 'field_not_in_schema')
  assert.equal(dry.data.details[0].didYouMean, 'title')
})

test('nested objects, array items and localized fields: the path and the fields of that level', async () => {
  const nested = await mcp('edit_document', { id: 'p1', set: { meta: { title: 'M', descripton: 'typo' } } })
  assert.deepEqual(nested.data.details.map((d: any) => [d.path, d.didYouMean]), [['meta.descripton', 'description']])
  assert.deepEqual(nested.data.details[0].fields, ['title', 'description'])

  const item = await mcp('edit_document', { id: 'p1', set: { blocks: [{ _type: 'quote', _key: 'q1', txt: 'Hi', author: 'Ada' }] } })
  assert.equal(item.data.code, 'field_not_in_schema')
  assert.deepEqual(item.data.details.map((d: any) => [d.keyedPath, d.didYouMean]), [['blocks[_key=="q1"].txt', 'text']])

  const localized = await mcp('edit_document', { id: 'p1', set: { card: { en: { labell: 'Go' } } } })
  assert.equal(localized.data.code, 'field_not_in_schema')
  assert.deepEqual(localized.data.details.map((d: any) => [d.path, d.didYouMean]), [['card.en.labell', 'label']])

  const both = await mcp('mutate', { mutations: [{ createOrReplace: { _id: 'drafts.p3', _type: 'post', titel: 'a', meta: { titl: 'b' } } }] })
  assert.equal(both.data.code, 'field_not_in_schema')
  assert.match(both.data.message, /2 values are not fields of the schema: meta.titl, titel/)
  assert.equal(stored('drafts.p3'), undefined)
})

test('a value stored before stays editable and can be removed; duplicate and publish carry it', async () => {
  const edit = await mcp('edit_document', { id: 'legacy', set: { title: 'Legacy 2' }, returnDocuments: true })
  assert.equal(edit.ok, true, JSON.stringify(edit.data))
  assert.equal(stored('drafts.legacy')?.subtitle, 'kept')
  // Changing the stored value is setting a field the schema lacks.
  const change = await mcp('edit_document', { id: 'legacy', set: { subtitle: 'new' } })
  assert.equal(change.data.code, 'field_not_in_schema')
  const dup = await mcp('run_document_actions', { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: 'legacy', newId: 'legacy-copy' }] })
  assert.equal(dup.ok, true, JSON.stringify(dup.data))
  const pub = await mcp('publish', { ids: ['legacy'] })
  assert.equal(pub.ok, true, JSON.stringify(pub.data))
  const clean = await mcp('edit_document', { id: 'legacy', unset: ['subtitle', 'meta.oldKey'] })
  assert.equal(clean.ok, true, JSON.stringify(clean.data))
  const d = stored('drafts.legacy')!
  assert.equal(d.subtitle, undefined)
  assert.deepEqual(d.meta, { title: 'M' })
})

test('TES-719: a stored key that is no field name (a space) keeps the document editable in strict writes, and unset removes it by its spelling', async () => {
  const mut = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'spaced', _type: 'post', title: 'Spaced', 'old field': 'x', meta: { title: 'M', 'old key': 1, 'a.b': 2 } } }] } })
  assert.equal(mut.status, 200, mut.text)
  const edit = await mcp('edit_document', { id: 'spaced', set: { title: 'Spaced 2' } })
  assert.equal(edit.ok, true, JSON.stringify(edit.data))
  assert.equal(stored('drafts.spaced')?.['old field'], 'x', 'kept as it was')
  // Changing it is setting a field the schema lacks; a new key with a space is no path at all.
  const change = await mcp('edit_document', { id: 'spaced', set: { 'old field': 'y' } })
  assert.equal(change.data.code, 'field_not_in_schema', JSON.stringify(change.data))
  const fresh = await mcp('edit_document', { id: 'spaced', set: { 'new field': 'y' } })
  assert.equal(fresh.data.code, 'invalid_path', JSON.stringify(fresh.data))
  assert.match(fresh.data.hint, /exact spelling/)
  const clean = await mcp('edit_document', { id: 'spaced', unset: ['old field', 'meta.old key'] })
  assert.equal(clean.ok, true, JSON.stringify(clean.data))
  const d = stored('drafts.spaced')!
  assert.equal(d['old field'], undefined)
  assert.deepEqual(d.meta, { title: 'M', 'a.b': 2 })
  // A key with a dot cannot be named in a path: the hint says to set its parent without it.
  const dotted = await mcp('edit_document', { id: 'spaced', unset: ['meta.a.b'] })
  assert.equal(dotted.ok, true, 'meta.a.b names nothing the document holds as a path: nothing to remove')
  const replaced = await mcp('edit_document', { id: 'spaced', set: { meta: { title: 'M' } } })
  assert.equal(replaced.ok, true, JSON.stringify(replaced.data))
  assert.deepEqual(stored('drafts.spaced')!.meta, { title: 'M' })
})

test('TES-719: video tracks, audio chapters and transcript segments name the nearest key too', async () => {
  const r = await mcp('create_document', { type: 'episode', id: 'ep1', attributes: {
    title: 'Ep',
    audio: { chapters: [{ _key: 'c1', start: 0, titel: 'Intro' }], transcript: { text: 'Hi', segments: [{ _key: 's1', start: 0, end: 1, txt: 'Hi' }], lnag: 'en' } },
    clip: { tracks: [{ _key: 't1', kind: 'subtitles', lang: 'en', lable: 'English', asset: { _type: 'reference', _ref: 'file-x-vtt' } }] },
  } })
  assert.equal(r.data.code, 'field_not_in_schema', JSON.stringify(r.data))
  const near = Object.fromEntries(r.data.details.map((d: any) => [d.path, d.didYouMean]))
  assert.equal(near['audio.chapters[0].titel'], 'title', JSON.stringify(r.data.details))
  assert.equal(near['audio.transcript.segments[0].txt'], 'text')
  assert.equal(near['audio.transcript.lnag'], 'lang')
  assert.equal(near['clip.tracks[0].lable'], 'label')
})

test('upsert_documents reports the field per row in its dry run', async () => {
  const r = await mcp('upsert_documents', { type: 'post', documents: [{ title: 'Ok' }, { titel: 'Typo' }], dryRun: true })
  assert.equal(r.ok, true, JSON.stringify(r.data))
  assert.equal(r.data.failed, 1)
  assert.deepEqual(r.data.rows[1].errors.map((e: any) => [e.code, e.path]), [['field_not_in_schema', 'titel']])
  assert.match(r.data.rows[1].errors[0].hint, /Did you mean "title"/)
})

test('unchanged: strict: false over MCP and every HTTP write keep the value with an unknown_field warning; system keys stay warnings', async () => {
  const loose = await mcp('edit_document', { id: 'p1', set: { looseField: 1 }, strict: false })
  assert.equal(loose.ok, true, JSON.stringify(loose.data))
  assert.equal(stored('drafts.p1')?.looseField, 1)
  const strictHttp = await call('POST', `${P}/data/mutate/production?strict=true`, { body: { mutations: [{ patch: { id: 'drafts.p1', set: { httpField: 1 } } }] } })
  assert.equal(strictHttp.status, 200, strictHttp.text)
  assert.ok(strictHttp.json.validation[0].warnings.some((w: any) => w.code === 'unknown_field' && w.path === 'httpField' && !('expected' in w)))
  const actions = await call('POST', `${P}/data/actions/production`, { body: { strict: true, actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { studioField: 1 } } }] } })
  assert.equal(actions.status, 200, actions.text)
  const system = await mcp('edit_document', { id: 'p1', set: { _custom: 1 } })
  assert.equal(system.ok, true, JSON.stringify(system.data))
})

test('a tool call of an AI run is an agent write too; the same call outside it keeps the warning', () => {
  const ctx = { project: h.app.admin.project(pid)!, ds: h.app.dataset(h.app.admin.project(pid)!, 'production'), access: systemAccess(pid, 'system:test') } as never
  const edit = [{ actionType: 'edit' as const, id: 'p1', patch: { set: { aiTypo: 1 } } }]
  assert.throws(() => runInAiCall({ runId: 'run_x', projectId: pid, agentId: 'agt_x', floorApproved: false, writes: 0 }, () => h.app.content.actions(ctx, edit, { strict: true, dryRun: true })),
    (e: any) => e.code === 'field_not_in_schema' && e.details[0].path === 'aiTypo')
  const r = h.app.content.actions(ctx, edit, { strict: true, dryRun: true })
  assert.ok(r.validation[0].warnings.some((w: any) => w.code === 'unknown_field' && w.path === 'aiTypo'))
})
