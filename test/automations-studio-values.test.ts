// TES-857: the Studio's pure helpers for plugin step forms (admin/src/components/automations/form-hints.ts) and for a
// run's values in words (admin/src/components/automations/value-rows.ts). No React, no network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keyLabel, pluginFormSchema, stepSummary, type HintSchema } from '../admin/src/components/automations/form-hints.ts'
import { changedFields, describeTop, describeValue, rowsOf, spanOf, LIST_LIMIT, type Row } from '../admin/src/components/automations/value-rows.ts'

const props = (s: HintSchema) => s.properties as Record<string, HintSchema>

test('form hints: labels from keys, with acronyms', () => {
  assert.equal(keyLabel('webhookUrl'), 'Webhook URL')
  assert.equal(keyLabel('apiKey'), 'API key')
  assert.equal(keyLabel('document_ids'), 'Document IDs')
  assert.equal(keyLabel('maxLength'), 'Max length')
})

test('form hints: an undescribed plugin schema gets controls by meaning; the plugin\'s own hints win', () => {
  const s = pluginFormSchema({
    type: 'object', required: ['documentId', 'message'],
    properties: {
      documentId: { type: 'string' },
      message: { type: 'string' },
      subject: { type: 'string', maxLength: 120 },
      notes: { type: 'string', maxLength: 80 },
      at: { type: 'string', format: 'date-time' },
      language: { type: 'string' },
      timezone: { type: 'string' },
      documentTypes: { type: 'array', items: { type: 'string' } },
      priority: { oneOf: [{ const: 'low', title: 'Low priority' }, { const: 'high', title: 'High priority' }] },
      kind: { type: 'string', const: 'fixed' },
      computed: { type: 'string', readOnly: true },
      body: { type: 'string', title: 'Mail body', 'x-ui': 'text' },
      url: { type: 'string', format: 'uri', 'x-secret': true },
    },
  })
  const p = props(s)
  assert.equal(p.documentId['x-ui'], 'document')
  assert.equal(p.documentId.title, 'Document ID')
  assert.equal(p.message['x-multiline'], true, 'long text by its key')
  assert.equal(p.subject['x-multiline'], undefined, 'a subject stays one line')
  assert.equal(p.notes['x-multiline'], undefined, 'a short maxLength stays one line')
  assert.equal(p.at['x-ui'], 'datetime')
  assert.equal(p.language['x-ui'], 'locale')
  assert.equal(p.timezone['x-ui'], 'timezone')
  assert.equal(p.documentTypes['x-ui'], 'types')
  assert.deepEqual(p.priority.enum, ['low', 'high'])
  assert.deepEqual(p.priority['x-labels'], { low: 'Low priority', high: 'High priority' })
  assert.equal(p.priority.type, 'string')
  assert.equal(p.kind['x-ui'], 'hidden', 'a const has nothing to fill in')
  assert.equal(p.computed['x-ui'], 'hidden')
  assert.deepEqual(p.body, { type: 'string', title: 'Mail body', 'x-ui': 'text' }, 'hints the plugin gave are kept as they are')
  assert.equal(p.url['x-ui'], undefined, 'a secret field keeps its secret control')
  assert.equal(p.url.title, 'URL')
})

test('form hints: nested objects and lists of objects get hints too; examples become placeholders', () => {
  const s = pluginFormSchema({
    type: 'object',
    properties: {
      target: { type: 'object', properties: { documentId: { type: 'string' } } },
      rows: { type: 'array', items: { type: 'object', properties: { linkUrl: { type: 'string' } } } },
      channel: { type: 'string' },
      count: { type: 'integer' },
    },
    examples: [{ channel: '#news', count: 3, target: { expr: '$trigger' } }],
  })
  const p = props(s)
  assert.equal(props(p.target).documentId['x-ui'], 'document')
  assert.equal(props(p.rows.items!).linkUrl.title, 'Link URL')
  assert.deepEqual(p.channel.examples, ['#news'])
  assert.deepEqual(p.count.examples, [3])
  assert.equal(p.target.examples, undefined, 'an expression is no placeholder')
})

test('form hints: with many fields, optional ones with a default wait under More options (unless the plugin decided)', () => {
  const many = { type: 'object', required: ['a'], properties: { a: { type: 'string' }, b: { type: 'string' }, c: { type: 'string' }, d: { type: 'integer', default: 3 }, e: { type: 'boolean', default: false } } }
  const p = props(pluginFormSchema(many))
  assert.equal(p.d['x-advanced'], true)
  assert.equal(p.e['x-advanced'], true)
  assert.equal(p.a['x-advanced'], undefined)
  assert.equal(p.b['x-advanced'], undefined)
  const few = props(pluginFormSchema({ type: 'object', properties: { a: { type: 'string' }, d: { type: 'integer', default: 3 } } }))
  assert.equal(few.d['x-advanced'], undefined, 'a short form shows everything')
  const decided = props(pluginFormSchema({ ...many, properties: { ...many.properties, b: { type: 'string', 'x-advanced': false } } }))
  assert.equal(decided.d['x-advanced'], undefined, 'the plugin chose what is advanced')
})

test('form hints: a step in one sentence for people', () => {
  assert.equal(stepSummary({ summary: 'Post a message.', description: 'Long text for agents.' }), 'Post a message.')
  assert.equal(stepSummary({ description: 'Fetches the latest data. Use it with a schedule. Returns { syncedAt }. (plugin: seo-insights)' }), 'Fetches the latest data.')
  assert.equal(stepSummary({ description: 'Returns { slug } for the text. More.' }), undefined, 'JSON is not for people')
  assert.equal(stepSummary(undefined), undefined)
})

const find = (rows: Row[], key: string) => rows.find((r) => r.key === key)!

test('values: labels from the schema or the key; scalars in words', () => {
  const top = describeTop(
    { publishedAt: '2026-12-18T09:30:00.000Z', ok: true, count: 1234, url: 'https://example.com/a', note: '', status: 'resolved', secret: '[secret:SLACK_URL]', list: [] },
    { properties: { ok: { title: 'Posted' }, status: { 'x-labels': { resolved: 'Resolved' } } } },
  )
  assert.ok('rows' in top)
  const rows = top.rows
  assert.equal(find(rows, 'publishedAt').label, 'Published at')
  assert.equal(find(rows, 'publishedAt').shown.kind, 'date')
  assert.deepEqual(find(rows, 'ok'), { key: 'ok', label: 'Posted', shown: { kind: 'bool', value: true } })
  assert.deepEqual(find(rows, 'count').shown, { kind: 'number', value: 1234 })
  assert.equal(find(rows, 'url').shown.kind, 'url')
  assert.equal(find(rows, 'note').shown.kind, 'empty')
  assert.deepEqual(find(rows, 'status').shown, { kind: 'text', value: 'Resolved', long: false, raw: 'resolved' })
  assert.deepEqual(find(rows, 'secret').shown, { kind: 'secret', name: 'SLACK_URL' })
  assert.equal(find(rows, 'list').shown.kind, 'empty')
})

test('values: documents, references and document ids become documents; restricted ones say so', () => {
  const doc = describeValue({ _id: 'drafts.post-1', _type: 'post', _rev: 'r1', title: { en: 'Hello' }, body: [{ _type: 'block', children: [{ text: 'One' }] }, { _type: 'block', children: [{ text: 'Two' }] }] })
  assert.equal(doc.kind, 'document')
  if (doc.kind !== 'document') return
  assert.equal(doc.id, 'post-1')
  assert.equal(doc.type, 'post')
  assert.equal(doc.title, 'Hello')
  assert.deepEqual(doc.fields!.map((r) => r.key), ['title', 'body'], 'system fields are left out')
  assert.deepEqual(find(doc.fields!, 'body').shown, { kind: 'text', value: 'One\n\nTwo', long: true })
  assert.deepEqual(describeValue({ _type: 'reference', _ref: 'author-1' }), { kind: 'document', id: 'author-1' })
  assert.deepEqual(describeValue('post-1', undefined, 'documentId'), { kind: 'document', id: 'post-1' })
  assert.deepEqual(describeValue('post-1', { description: 'Document id (without drafts.).' }, 'id'), { kind: 'document', id: 'post-1' })
  assert.equal(describeValue('post-1', undefined, 'id').kind, 'text', 'an id without a schema is just text')
  const hidden = describeValue({ _id: 'sub-1', _type: 'contact', _redacted: true })
  assert.equal(hidden.kind === 'document' && hidden.restricted, true)
})

test('values: long text, lists, nested objects and depth', () => {
  assert.equal(describeValue('a'.repeat(200)).kind === 'text' && (describeValue('a'.repeat(200)) as { long: boolean }).long, true)
  assert.equal((describeValue('two\nlines') as { long: boolean }).long, true)
  const tags = describeValue(['news', 'events'])
  assert.equal(tags.kind, 'list')
  const people = describeValue([{ name: 'Ada', email: 'ada@example.com' }, { name: 'Linus' }])
  assert.equal(people.kind, 'items')
  if (people.kind === 'items') assert.equal(people.items[0].kind, 'group')
  const long = describeValue(Array.from({ length: LIST_LIMIT + 7 }, (_, i) => i))
  assert.equal(long.kind === 'list' && long.more, 7)
  const nested = rowsOf({ to: { roles: ['editor'], emails: ['a@example.com'] } }, { properties: { to: { title: 'Recipients', properties: { roles: { title: 'Roles' } } } } })
  assert.equal(nested[0].label, 'Recipients')
  assert.equal(nested[0].shown.kind, 'group')
  if (nested[0].shown.kind === 'group') assert.deepEqual(nested[0].shown.rows.map((r) => r.label), ['Roles', 'Emails'])
  let deep: unknown = { leaf: 1 }
  for (let i = 0; i < 8; i++) deep = { x: deep }
  let s = describeValue(deep)
  let levels = 0
  while (s.kind === 'group') { s = s.rows[0].shown; levels++ }
  assert.equal(s.kind, 'json', 'very deep values end in compact JSON')
  assert.ok(levels >= 4)
  assert.deepEqual(describeTop('plain'), { shown: { kind: 'text', value: 'plain', long: false } })
  assert.deepEqual(describeTop(null), { shown: { kind: 'empty' } })
})

test('a run page: what a content change changed, and where a step sits in the run (TES-857)', () => {
  const before = { _id: 'a', _type: 'post', _rev: '1', _updatedAt: 'x', title: 'Old', tags: ['a'], body: 'same' }
  const after = { _id: 'a', _type: 'post', _rev: '2', _updatedAt: 'y', title: 'New', tags: ['a'], body: 'same', excerpt: 'Added' }
  assert.deepEqual(changedFields(before, after), [{ key: 'title', before: 'Old', after: 'New' }, { key: 'excerpt', before: undefined, after: 'Added' }])
  assert.deepEqual(changedFields(after, after), [], 'nothing changed (a test run)')
  assert.deepEqual(changedFields(null, { _id: 'a', title: 'T' }), [{ key: 'title', before: undefined, after: 'T' }], 'created')
  assert.equal(changedFields(null, undefined), null, 'not a content change')
  const start = Date.parse('2026-12-19T09:00:00.000Z')
  assert.deepEqual(spanOf({ startedAt: '2026-12-19T09:00:00.050Z', durationMs: 25 }, start, 100), { left: 50, width: 25 })
  assert.equal(spanOf({ startedAt: '2026-12-19T09:00:00.000Z', durationMs: 0 }, start, 100)!.width, 1.5, 'a sliver for 0 ms')
  assert.equal(spanOf({ durationMs: 5 }, start, 100), null, 'no start, no bar')
  assert.equal(spanOf({ startedAt: '2026-12-19T09:00:00.000Z' }, start, 0), null, 'a run of no length')
})

test('values: who did it is a person by name, not rows of ids; other objects with an id stay rows', () => {
  assert.deepEqual(describeValue({ id: 'usr_kh413vrr198vc8' }), { kind: 'person', id: 'usr_kh413vrr198vc8' })
  assert.deepEqual(describeValue({ id: 'usr_abc', kind: 'user', agent: 'Claude' }), { kind: 'person', id: 'usr_abc', agent: 'Claude' })
  assert.deepEqual(describeValue({ id: 'usr_abc', label: 'Ada Lovelace' }), { kind: 'person', id: 'usr_abc', label: 'Ada Lovelace' })
  assert.equal(describeValue({ id: 'tok_1', kind: 'token' }).kind, 'group')
  assert.equal(describeValue({ id: 'usr_abc', email: 'a@b.c' }).kind, 'group')
})
