// TES-567: the corrections and updates log. `options.corrections` on a document type adds a built-in array field of
// `correction` items (meta-validation with codes and hints, the expanded schema, the diff, typegen, JSON Schema and the
// digest); the action separe.action.document.correction and the MCP tool add_correction add a note to the draft and
// optionally publish it (denials: no write permission, no publish permission, a type without the option, a locked type,
// a bad kind or text); the SEO plugin's Article carries CorrectionComment nodes and the GEO plugin's Markdown ends with
// the log.
import './all-modules.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { expandSchema } from '../src/schema/fields/index.ts'
import { newCorrection, correctionsOf, CORRECTION_TEXT_MAX } from '../src/schema/corrections.ts'
import { correctionsLogOf, correctionsLogPatch } from '../src/schema/type-editor.ts'

const seoMeta = (await import('../plugins/seo/studio/lib/meta.js' as string)) as any
const geoMd = (await import('../plugins/geo/server/markdown.js' as string)) as any

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const A = `/v1/projects/${h.pid}`

const POST = { name: 'post', type: 'document', groups: [{ name: 'content', title: 'Content', default: true }, { name: 'seo', title: 'SEO' }],
  options: { corrections: true, dates: { published: 'publishedAt' } },
  fields: [{ name: 'title', type: 'string', group: 'content' }, { name: 'publishedAt', type: 'datetime', group: 'content' }] }
const SCHEMA = { types: [
  POST,
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'policy', type: 'document', options: { corrections: { field: 'changes' } }, fields: [{ name: 'title', type: 'string' }] },
] }
const before = { types: SCHEMA.types.map((t) => ({ ...t, options: t.name === 'post' ? { dates: { published: 'publishedAt' } } : {} })) }
assert.equal((await h.call('POST', `${A}/schema/deploy`, { body: { schema: before } })).status, 200)
const seeded = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { createOrReplace: { _id: 'p1', _type: 'post', title: 'One', publishedAt: '2026-03-01T09:00:00Z' } },
  { createOrReplace: { _id: 'p2', _type: 'post', title: 'Two' } },
  { createOrReplace: { _id: 'pg1', _type: 'page', title: 'Home' } },
  { createOrReplace: { _id: 'pol1', _type: 'policy', title: 'Privacy' } },
] } })
assert.equal(seeded.status, 200, seeded.text)
const deployed = await h.call('POST', `${A}/schema/deploy`, { body: { schema: SCHEMA } })
assert.equal(deployed.status, 200, deployed.text)

const writer = await h.token(['content:read', 'content:write'])
const publisher = await h.token(['content:read', 'content:write', 'content:publish'])
const reader = await h.token(['content:read'])
const actions = (list: unknown[], token = publisher, q = '') => h.call('POST', `${P}/data/actions/production${q}`, { token, body: { actions: list } })
const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)
  return { error: !!r.json.result?.isError, json: (() => { try { return JSON.parse(text) } catch { return text } })() }
}
const raw = () => h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production'))

test('the schema option: meta-validation with codes and hints, the built-in field, the diff, typegen and JSON Schema', async () => {
  const issues = (options: unknown, extra: Record<string, unknown> = {}, fields: unknown[] = [{ name: 'title', type: 'string' }]) =>
    checkSchema({ types: [{ name: 't', type: 'document', options, fields, ...extra }] } as never)
  assert.deepEqual(issues({ corrections: true }), [])
  assert.deepEqual(issues({ corrections: { field: 'log' } }), [])
  assert.deepEqual(issues({ corrections: false }), [])
  const shape = issues({ corrections: 'yes' })
  assert.equal(shape[0].code, 'invalid_type_option')
  assert.match(shape[0].hint ?? '', /corrections: true/)
  assert.match(issues({ corrections: { field: 'log', max: 3 } })[0].message, /Unknown corrections key "max"/)
  assert.equal(issues({ corrections: { field: '_x' } })[0].code, 'invalid_field_name')
  const clash = issues({ corrections: true }, {}, [{ name: 'corrections', type: 'string' }])
  assert.deepEqual([clash[0].code, clash[0].path], ['duplicate_field_name', 'types[0].fields[0].name'])
  assert.match(clash[0].hint ?? '', /field: "<another name>"/)
  assert.match(issues({ corrections: true }, { visibility: 'private', form: { enabled: true } }).map((i) => i.message).join(' '), /Form types cannot keep a corrections log/)
  const obj = checkSchema({ types: [{ name: 'o', type: 'object', options: { corrections: true }, fields: [{ name: 'a', type: 'string' }] }] } as never)
  assert.match(obj.map((i) => i.message).join(' '), /document types only/)

  // The expanded schema: the built-in field last, in the default tab; the option as { field }.
  const post = expandSchema(SCHEMA as never).types.find((t) => t.name === 'post')!
  assert.deepEqual(post.options?.corrections, { field: 'corrections' })
  const f = post.fields.at(-1)!
  assert.deepEqual([f.name, f.type, f.group, f.options?.translate], ['corrections', 'array', 'content', 'ignore'])
  assert.deepEqual(f.of![0].fields!.map((x) => x.name), ['date', 'kind', 'text'])
  assert.equal(expandSchema(SCHEMA as never).types.find((t) => t.name === 'policy')!.fields.at(-1)!.name, 'changes')

  // Turning it on adds a field (not breaking); turning it off removes it.
  const on = diffSchemas(before as never, SCHEMA as never)
  assert.ok(on.some((c) => c.kind === 'corrections_enabled' && c.path === 'post' && !c.breaking), JSON.stringify(on))
  assert.ok(on.some((c) => c.kind === 'field_added' && c.path === 'post.corrections' && !c.breaking), JSON.stringify(on))
  assert.ok(diffSchemas(SCHEMA as never, before as never).some((c) => c.kind === 'corrections_disabled'))
  assert.ok(deployed.json.changes.some((c: any) => c.kind === 'corrections_enabled'), JSON.stringify(deployed.json.changes))

  const ts = await h.call('GET', `${A}/schema/typescript`)
  assert.match(ts.text, /corrections\?: Array</, ts.text.slice(0, 2000))
  assert.match(ts.text, /"correction" \| "update" \| "clarification"/)
  const js = await rpc(publisher, 'get_schema', { format: 'json-schema', type: 'post' })
  assert.ok(JSON.stringify(js.json).includes('"corrections"'), JSON.stringify(js.json).slice(0, 300))
  const digest = await rpc(publisher, 'get_schema', {})
  assert.match(String(digest.json), /Corrections logs: post\.corrections, policy\.changes/)
  const one = await rpc(publisher, 'get_schema', { type: 'post' })
  assert.deepEqual(one.json.options.corrections, { field: 'corrections' })
})

test('the type builder switch: on stores options.corrections: true, off removes it, a named field stays', () => {
  assert.equal(correctionsLogOf({ options: {} }), null)
  assert.deepEqual(correctionsLogPatch({ options: { schedule: false } }, true), { options: { schedule: false, corrections: true } })
  assert.deepEqual(correctionsLogPatch({ options: { corrections: true } }, false), { options: undefined })
  assert.deepEqual(correctionsLogPatch({ options: { corrections: { field: 'log' } } }, true), { options: { corrections: { field: 'log' } } })
  assert.equal(correctionsLogOf({ options: { corrections: { field: 'log' } } }), 'log')
})

test('newCorrection checks kind, text and date; correctionsOf orders newest first', () => {
  const c = newCorrection({ kind: 'update', text: '  Added the prices.  ' }, '2026-03-03T09:00:00.000Z')
  assert.deepEqual([c._type, c.kind, c.text, c.date], ['correction', 'update', 'Added the prices.', '2026-03-03T09:00:00.000Z'])
  assert.equal(typeof c._key, 'string')
  assert.equal(newCorrection({ text: 'x', date: '2026-03-01' }).date, '2026-03-01T00:00:00.000Z')
  for (const bad of [{ kind: 'typo', text: 'x' }, { text: '' }, { text: 'x'.repeat(CORRECTION_TEXT_MAX + 1) }, { text: 'x', date: 'soon' }]) {
    assert.throws(() => newCorrection(bad), (e: any) => e.code === 'invalid_correction' && !!e.hint, JSON.stringify(bad).slice(0, 40))
  }
  assert.deepEqual(correctionsOf([{ date: '2026-01-01T00:00:00Z', text: 'a' }, { date: '2026-02-01T00:00:00Z', text: 'b' }, { text: 'no date' }]).map((x) => x.text), ['b', 'a'])
})

test('the correction action adds a note to the draft (newest first), and with a publish in one transaction', async () => {
  const r1 = await actions([{ actionType: 'separe.action.document.correction', publishedId: 'p1', kind: 'correction', text: 'The launch is on 3 March, not 3 May.', date: '2026-03-02T10:00:00Z' }])
  assert.equal(r1.status, 200, r1.text)
  assert.equal((raw().get('drafts.p1') as any).corrections[0].text, 'The launch is on 3 March, not 3 May.', 'a draft from the published version')
  assert.equal((raw().get('p1') as any).corrections, undefined, 'the published version is unchanged')
  const r2 = await actions([
    { actionType: 'separe.action.document.correction', publishedId: 'p1', kind: 'update', text: 'Added the speakers.' },
    { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
  ])
  assert.equal(r2.status, 200, r2.text)
  const pub = raw().get('p1') as any
  assert.deepEqual(pub.corrections.map((c: any) => c.kind), ['update', 'correction'], 'the new note first')
  assert.equal(raw().get('drafts.p1'), undefined)
  // A dry run reports the result and saves nothing.
  const dry = await actions([{ actionType: 'separe.action.document.correction', publishedId: 'p1', text: 'Dry.' }], publisher, '?dryRun=true')
  assert.equal(dry.status, 200, dry.text)
  assert.equal(raw().get('drafts.p1'), undefined)
  // The API does not ask for a note: a publish without one is fine.
  assert.equal((await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'p1', patch: { set: { title: 'One!' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }])).status, 200)
  // Websites read it with GROQ, as the Next.js example does (newest first, whatever order editors left it in).
  const q = encodeURIComponent('*[_id == "p1"][0]{ "log": corrections[]{ date, kind } | order(date asc) }')
  const read = await h.call('GET', `${P}/data/query/production?query=${q}`, { token: reader })
  assert.deepEqual(read.json.result.log.map((c: any) => c.kind), ['correction', 'update'], read.text)
  // Two notes in one request both stay.
  const two = await actions([
    { actionType: 'separe.action.document.correction', publishedId: 'p1', kind: 'update', text: 'First.' },
    { actionType: 'separe.action.document.correction', publishedId: 'p1', kind: 'update', text: 'Second.' },
  ])
  assert.equal(two.status, 200, two.text)
  assert.deepEqual((raw().get('drafts.p1') as any).corrections.map((c: any) => c.text).slice(0, 2), ['Second.', 'First.'])
  assert.equal((raw().get('drafts.p1') as any).corrections.length, 4)
  assert.equal((await actions([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.p1' }])).status, 200)
})

test('denials: no write permission, a type without the option, bad input, a locked type', async () => {
  const ro = await actions([{ actionType: 'separe.action.document.correction', publishedId: 'p1', text: 'x' }], reader)
  assert.equal(ro.status, 403, ro.text)
  const off = await actions([{ actionType: 'separe.action.document.correction', publishedId: 'pg1', text: 'x' }])
  assert.equal(off.status, 422, off.text)
  assert.equal(off.json.error.code, 'corrections_not_enabled')
  assert.match(off.json.error.hint, /options: \{ corrections: true \}/)
  const kind = await actions([{ actionType: 'separe.action.document.correction', publishedId: 'p1', kind: 'typo', text: 'x' }])
  assert.deepEqual([kind.status, kind.json.error.code], [400, 'invalid_correction'])
  assert.equal((await actions([{ actionType: 'separe.action.document.correction', publishedId: 'nope', text: 'x' }])).status, 404)
  // A locked type refuses the note like any write.
  const lock = await h.call('PUT', `${A}/type-locks/policy`, { body: { locked: true } })
  assert.equal(lock.status, 200, lock.text)
  try {
    const locked = await actions([{ actionType: 'separe.action.document.correction', publishedId: 'pol1', text: 'New cookie list.' }])
    assert.deepEqual([locked.status, locked.json.error.code], [409, 'document_type_locked'], locked.text)
  } finally {
    await h.call('DELETE', `${A}/type-locks/policy`, { body: {} })
  }
})

test('MCP add_correction: annotations, publish, dry run and its denials', async () => {
  const listed = (await h.call('POST', '/mcp?toolsets=all', { token: publisher, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as any[]
  const tool = listed.find((t) => t.name === 'add_correction')
  assert.ok(tool, 'listed')
  assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.idempotentHint], [false, false, false])
  assert.equal(tool.title ?? tool.annotations.title, 'Add correction')

  const dry = await rpc(publisher, 'add_correction', { id: 'p2', kind: 'clarification', text: 'Reworded the intro.', dryRun: true })
  assert.equal(dry.error, false, JSON.stringify(dry.json))
  assert.equal(raw().get('drafts.p2'), undefined, 'a dry run saves nothing')
  const done = await rpc(publisher, 'add_correction', { id: 'p2', kind: 'update', text: 'Added a photo.', publish: true })
  assert.equal(done.error, false, JSON.stringify(done.json))
  assert.equal((raw().get('p2') as any).corrections[0].text, 'Added a photo.')
  assert.equal(raw().get('drafts.p2'), undefined, 'published with the note')

  const noPublish = await rpc(writer, 'add_correction', { id: 'p2', kind: 'update', text: 'More.', publish: true })
  assert.equal(noPublish.error, true)
  assert.match(JSON.stringify(noPublish.json), /content:publish|forbidden/)
  const draftOnly = await rpc(writer, 'add_correction', { id: 'p2', kind: 'update', text: 'More.' })
  assert.equal(draftOnly.error, false, JSON.stringify(draftOnly.json))
  assert.equal((raw().get('drafts.p2') as any).corrections.length, 2)
  const off = await rpc(publisher, 'add_correction', { id: 'pg1', kind: 'correction', text: 'x' })
  assert.equal(off.error, true)
  assert.equal(off.json.error?.code ?? off.json.code, 'corrections_not_enabled', JSON.stringify(off.json))
  const ro = await rpc(reader, 'add_correction', { id: 'p2', kind: 'correction', text: 'x' })
  assert.equal(ro.error, true)
})

test('SEO: the Article carries CorrectionComment nodes; dateModified follows the log unless the type keeps an updated date', () => {
  const typeDef = { name: 'post', type: 'document', options: { corrections: { field: 'corrections' } }, fields: [{ name: 'corrections', type: 'array' }] }
  const doc = { _type: 'post', corrections: [
    { _key: 'a', _type: 'correction', date: '2026-03-02T10:00:00Z', kind: 'correction', text: 'The launch is on 3 March.' },
    { _key: 'b', _type: 'correction', date: '2026-03-05T10:00:00Z', kind: 'update', text: 'Added the speakers.' },
    { _key: 'c', _type: 'correction', date: '2026-03-06T10:00:00Z', kind: 'clarification', text: 'Reworded.' },
  ] }
  const ARTICLE = new Set(['Article', 'BlogPosting', 'NewsArticle'])
  const nodes = [{ '@type': 'Article', headline: 'x', dateModified: '2026-03-07T00:00:00Z' }, { '@type': 'FAQPage' }]
  const [article, faq] = seoMeta.withCorrections(nodes, typeDef, doc, ARTICLE)
  assert.deepEqual(article.correction, [{ '@type': 'CorrectionComment', text: 'The launch is on 3 March.', datePublished: '2026-03-02T10:00:00Z' }])
  assert.equal(article.dateModified, '2026-03-05T10:00:00Z', 'the latest correction or update (not the clarification)')
  assert.deepEqual(faq, { '@type': 'FAQPage' })
  const dated = { ...typeDef, options: { ...typeDef.options, dates: { updated: 'updatedAt' } } }
  assert.equal(seoMeta.withCorrections(nodes, dated, doc, ARTICLE)[0].dateModified, '2026-03-07T00:00:00Z', 'options.dates.updated stays the source')
  assert.equal(seoMeta.withCorrections(nodes, { ...typeDef, options: {} }, doc, ARTICLE), nodes, 'no log: unchanged')
  assert.equal(seoMeta.correctionsField(typeDef), 'corrections')
})

test('GEO: the Markdown page ends with the log, newest first', () => {
  const md = geoMd.correctionsMarkdown([
    { date: '2026-03-02T10:00:00Z', kind: 'correction', text: 'The launch is on 3 March.' },
    { date: '2026-03-05T10:00:00Z', kind: 'update', text: 'Added *the* speakers.' },
  ])
  assert.equal(md, '\n## Corrections and updates\n\n- **Update** (2026-03-05): Added \\*the\\* speakers.\n- **Correction** (2026-03-02): The launch is on 3 March.\n')
  assert.equal(geoMd.correctionsMarkdown([]), '')
})

// ---------------------------------------------------------------- TES-688: a note with a schedule and with a bulk publish

const mutate = (mutations: unknown[]) => h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })
const draftNotes = (id: string, field = 'corrections') => ((raw().get(`drafts.${id}`) as any)?.[field] ?? []).map((c: any) => c.text)
const FAR = '2030-06-01T09:00:00.000Z'
const NOTICE = { name: 'notice', type: 'document', options: { corrections: true, embargo: 'embargoUntil' }, fields: [{ name: 'title', type: 'string' }, { name: 'embargoUntil', type: 'datetime' }] }

test('TES-688 schedule with a note: added to the draft dated the scheduled time, in one request; refused schedules add none', async () => {
  const withNotice = await h.call('POST', `${A}/schema/deploy`, { body: { schema: { types: [...SCHEMA.types, NOTICE] } } })
  assert.equal(withNotice.status, 200, withNotice.text)
  const sched = (body: Record<string, unknown>, token = publisher) => h.call('POST', `${P}/schedules/production`, { token, body })
  const note = { kind: 'update', text: 'Prices for 2030 added.' }
  assert.equal((await mutate([{ createOrReplace: { _id: 's1', _type: 'post', title: 'Live' } }, { createOrReplace: { _id: 'drafts.s1', _type: 'post', title: 'Live, new prices' } }])).status, 200)
  const ok = await sched({ documentId: 's1', action: 'publish', at: FAR, timezone: 'Europe/Bratislava', correction: note })
  assert.equal(ok.status, 201, ok.text)
  assert.deepEqual([ok.json.correction.kind, ok.json.correction.text, ok.json.correction.date], ['update', note.text, FAR], 'dated the time the change goes live')
  assert.deepEqual(draftNotes('s1'), [note.text])
  assert.equal((raw().get('s1') as any).corrections, undefined, 'the published version waits for the schedule')
  // Never required: a schedule without a note adds none.
  const plain = await sched({ documentId: 's1', action: 'publish', at: '2030-06-02T09:00:00Z' })
  assert.equal(plain.status, 201, plain.text)
  assert.equal(plain.json.correction, undefined)
  assert.equal(draftNotes('s1').length, 1)
  // Refused: an unpublish, a bad note, no publish permission, a type without a log. Nothing is written or scheduled.
  const count = async (id: string) => (await h.call('GET', `${P}/schedules/production?documentId=${id}&state=scheduled`, { token: publisher })).json.schedules.length
  const before = await count('s1')
  const unpublish = await sched({ documentId: 's1', action: 'unpublish', at: FAR, correction: note })
  assert.deepEqual([unpublish.status, unpublish.json.error.code], [400, 'invalid_correction'], unpublish.text)
  const bad = await sched({ documentId: 's1', action: 'publish', at: FAR, correction: { kind: 'typo', text: 'x' } })
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'invalid_correction'])
  const writerOnly = await sched({ documentId: 's1', action: 'publish', at: FAR, correction: note }, writer)
  assert.equal(writerOnly.status, 403, writerOnly.text)
  assert.equal(await count('s1'), before)
  assert.equal(draftNotes('s1').length, 1)
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.pg1', _type: 'page', title: 'Home!' } }])).status, 200)
  const off = await sched({ documentId: 'pg1', action: 'publish', at: FAR, correction: note })
  assert.deepEqual([off.status, off.json.error.code], [422, 'corrections_not_enabled'], off.text)
  assert.equal(await count('pg1'), 0)
  // A locked type keeps refusing the schedule, and its note with it.
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.pol1', _type: 'policy', title: 'Privacy, v2' } }])).status, 200)
  assert.equal((await h.call('PUT', `${A}/type-locks/policy`, { body: { locked: true } })).status, 200)
  try {
    const locked = await sched({ documentId: 'pol1', action: 'publish', at: FAR, correction: note })
    assert.deepEqual([locked.status, locked.json.error.code], [409, 'document_type_locked'], locked.text)
    assert.deepEqual(draftNotes('pol1', 'changes'), [])
  } finally { await h.call('DELETE', `${A}/type-locks/policy`, { body: {} }) }
  // An embargo keeps refusing a schedule before its time, and the note is not added.
  assert.equal((await mutate([{ createOrReplace: { _id: 'n1', _type: 'notice', title: 'Live' } }, { createOrReplace: { _id: 'drafts.n1', _type: 'notice', title: 'Results', embargoUntil: '2031-01-01T00:00:00Z' } }])).status, 200)
  const early = await sched({ documentId: 'n1', action: 'publish', at: FAR, correction: note })
  assert.deepEqual([early.status, early.json.error.code], [409, 'embargoed'], early.text)
  assert.deepEqual(draftNotes('n1'), [])
  // Agents: schedule_document takes the same note.
  const tool = await rpc(publisher, 'schedule_document', { documentId: 'n1', at: '2031-01-02T09:00:00Z', correction: { kind: 'correction', text: 'The date of the results was wrong.' } })
  assert.equal(tool.error, false, JSON.stringify(tool.json))
  assert.equal(tool.json.correction.date, '2031-01-02T09:00:00.000Z')
  assert.deepEqual(draftNotes('n1'), ['The date of the results was wrong.'])
  for (const s of (await h.call('GET', `${P}/schedules/production?state=scheduled`, { token: publisher })).json.schedules) await h.call('DELETE', `${P}/schedules/production/${s.id}`, { token: publisher })
})

test('TES-688 bulk publish with a note: only already published documents of types with a log get it, in the publish\'s write', async () => {
  const bulk = (body: Record<string, unknown>, token = publisher) => h.call('POST', `${P}/data/bulk/production`, { token, body })
  assert.equal((await mutate([
    { createOrReplace: { _id: 'b1', _type: 'post', title: 'Republished' } }, { createOrReplace: { _id: 'drafts.b1', _type: 'post', title: 'Republished, fixed' } },
    { createOrReplace: { _id: 'drafts.b2', _type: 'post', title: 'First publish' } },
    { createOrReplace: { _id: 'b3', _type: 'page', title: 'About' } }, { createOrReplace: { _id: 'drafts.b3', _type: 'page', title: 'About us' } },
    { createOrReplace: { _id: 'b4', _type: 'policy', title: 'Terms' } }, { createOrReplace: { _id: 'drafts.b4', _type: 'policy', title: 'Terms v2' } },
    { createOrReplace: { _id: 'b5', _type: 'notice', title: 'Notice' } }, { createOrReplace: { _id: 'drafts.b5', _type: 'notice', title: 'Notice v2', embargoUntil: '2031-01-01T00:00:00Z' } },
  ])).status, 200)
  const ids = ['b1', 'b2', 'b3', 'b4', 'b5']
  const by = (r: any) => Object.fromEntries(r.json.results.map((x: any) => [x.id, x]))
  // The dry run says which documents can take a note (correctionLog), without one.
  const check = await bulk({ ids, action: 'publish', dryRun: true })
  assert.equal(check.status, 200, check.text)
  assert.deepEqual(ids.map((id) => by(check)[id].correctionLog ?? false), [true, false, false, true, true])
  assert.equal(by(check).b5.code, 'embargoed')
  // With the note: which would get it, and how many.
  const note = { kind: 'correction', text: 'An earlier version named the wrong venue.' }
  const dry = await bulk({ ids, action: 'publish', params: { correction: note }, dryRun: true })
  assert.deepEqual(ids.map((id) => by(dry)[id].correction ?? false), [true, false, false, true, false], 'the embargoed one is skipped: no note')
  assert.deepEqual(dry.json.correction, { ...note, documents: 2 })
  assert.deepEqual(draftNotes('b1'), [], 'a dry run writes nothing')
  // Refused requests: a bad note, a note with another action.
  assert.equal((await bulk({ ids, action: 'publish', params: { correction: { kind: 'correction', text: '' } } })).json.error.code, 'invalid_correction')
  assert.equal((await bulk({ ids, action: 'unpublish', params: { correction: note } })).json.error.code, 'invalid_correction')
  // A locked type refuses the publish and its note.
  assert.equal((await h.call('PUT', `${A}/type-locks/policy`, { body: { locked: true } })).status, 200)
  let run: Awaited<ReturnType<typeof bulk>>
  try { run = await bulk({ ids, action: 'publish', params: { correction: note } }) } finally { await h.call('DELETE', `${A}/type-locks/policy`, { body: {} }) }
  assert.equal(run.status, 200, run.text)
  assert.deepEqual(ids.map((id) => [by(run)[id].status, by(run)[id].correction ?? false]), [['ok', true], ['ok', false], ['ok', false], ['skipped', false], ['skipped', false]], run.text)
  assert.deepEqual(run.json.correction, { ...note, documents: 1 })
  assert.deepEqual(((raw().get('b1') as any).corrections ?? []).map((c: any) => c.text), [note.text], 'published with the note')
  assert.equal((raw().get('b2') as any).corrections, undefined, 'a first publish gets none')
  assert.equal((raw().get('b3') as any).corrections, undefined, 'a type without a log gets none')
  assert.deepEqual(draftNotes('b4', 'changes'), [], 'locked: no note')
  assert.deepEqual(draftNotes('b5'), [], 'embargoed: no note')
  // Agents: run_bulk_action takes the same note; its dry run reports which documents would get it.
  const tool = await rpc(publisher, 'run_bulk_action', { ids: ['b4'], action: 'publish', params: { correction: note }, dryRun: true })
  assert.equal(tool.error, false, JSON.stringify(tool.json))
  assert.equal(tool.json.results[0].correction, true)
})
