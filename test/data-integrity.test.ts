// TES-514: the data integrity check and its clean-up. The engine (every kind, nesting, Portable Text, localized values,
// fixes, timing on a large set), the HTTP routes with their denials (anonymous, read-only, type scopes, private types
// and documents), the clean-up through ContentService (history, webhooks, drafts and published versions, dry runs,
// idempotence, batches), the schema save review, the MCP tools, the CLI and the doctor check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join, resolve } from 'node:path'
import { writeFileSync } from 'node:fs'
import { securityHarness } from './security-helpers.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import type { ValidationContext } from '../src/schema/validate.ts'
import { checkIntegrity, applyFixes, moveValue, integritySchema, severitiesOf, INTEGRITY_KINDS, type IntegrityIssue } from '../src/schema/integrity.ts'
import { systemCommit } from '../src/content/service.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'
import { activityEvents } from './activity-helpers.ts'
import { apiCli } from '../sdk/cli/api.ts'
import '../src/cli/local-server.ts' // apiCli's local mode (the server CLI imports it)

// ------------------------------------------------------------------------------------------------ the engine

const SCHEMA: SchemaDefinition = { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string' }] },
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string', localized: true, validation: { required: true } },
    { name: 'views', type: 'number', validation: { min: 10 } },
    { name: 'live', type: 'boolean' },
    { name: 'day', type: 'date' },
    { name: 'status', type: 'string', options: { list: ['draft', 'done'] } },
    { name: 'tags', type: 'array', of: [{ type: 'string' }], options: { list: ['a', 'b'] } },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] },
    { name: 'related', type: 'reference', to: [{ type: 'post' }], weak: true },
    { name: 'seo', type: 'seo' },
    { name: 'meta', type: 'object', fields: [{ name: 'note', type: 'string' }, { name: 'deep', type: 'object', fields: [{ name: 'x', type: 'number' }] }] },
    { name: 'sections', type: 'array', of: [
      { type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string' }, { name: 'links', type: 'array', of: [{ type: 'object', name: 'cta', fields: [{ name: 'label', type: 'string' }] }] }] },
      { type: 'object', name: 'quote', fields: [{ name: 'text', type: 'string' }] },
    ] },
    { name: 'body', type: 'array', of: [{ type: 'block', options: { styles: ['normal', 'h2'] } }, { type: 'object', name: 'callout', fields: [{ name: 'text', type: 'string' }] }] },
  ] },
] }
const index = new SchemaIndex(SCHEMA, 1, { multiLocale: true })
const EXISTING = new Map<string, { _type: string }>([['ada', { _type: 'author' }], ['p0', { _type: 'post' }]])
const vctx = { locales: ['en', 'sk'], defaultLocale: 'en', lookup: (id: string) => EXISTING.get(id), isUnique: () => true } as unknown as ValidationContext
const check = (doc: Record<string, unknown>, opts: Parameters<typeof checkIntegrity>[3] = {}) => checkIntegrity({ _id: 'x', _type: 'post', ...doc }, index, vctx, opts).issues
const at = (issues: IntegrityIssue[], path: string) => issues.find((i) => i.path === path || i.keyedPath === path)
let n = 0
const key = () => `k${++n}`

test('engine: a clean document has no issues; validation rules are not integrity issues', () => {
  // `views` breaks its min rule and a translation is missing: content rules, not a mismatch with the schema's shape.
  assert.deepEqual(check({ title: { en: 'Hello' }, views: 1, live: true, day: '2026-11-18', status: 'done', tags: ['a'], author: { _type: 'reference', _ref: 'ada' },
    seo: { _type: 'seo', metaTitle: 'T' }, meta: { note: 'n', deep: { x: 1 } }, sections: [{ _type: 'hero', _key: 'h', heading: 'H', links: [{ _type: 'cta', _key: 'c', label: 'Go' }] }],
    body: [{ _type: 'block', _key: 'b', style: 'h2', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Hi', marks: ['strong'] }] }] }), [])
  assert.deepEqual(check({}), [], 'a missing required field is validation')
  assert.equal(integritySchema(index), integritySchema(index), 'the rules-free schema is cached')
  assert.equal(integritySchema(index).get('post')!.fields.find((f) => f.name === 'title')!.validation, undefined)
})

test('engine: unknown_field at the top level, in objects, named object types, array items and built-in value shapes', () => {
  const issues = check({ title: { en: 'T' }, subtitle: 'gone', meta: { note: 'n', extra: 1, deep: { x: 1, y: 2 } }, seo: { _type: 'seo', metaTitle: 'T', ogTitle: 'old' },
    sections: [{ _type: 'hero', _key: 'h', heading: 'H', kicker: 'old', links: [{ _type: 'cta', _key: 'c', label: 'Go', icon: 'x' }] }] }, { values: true })
  assert.deepEqual(issues.map((i) => [i.kind, i.keyedPath]), [
    ['unknown_field', 'meta.deep.y'], ['unknown_field', 'meta.extra'], ['unknown_field', 'sections[_key=="h"].kicker'], ['unknown_field', 'sections[_key=="h"].links[_key=="c"].icon'],
    ['unknown_field', 'seo.ogTitle'], ['unknown_field', 'subtitle'],
  ])
  const sub = at(issues, 'subtitle')!
  assert.deepEqual([sub.severity, sub.fix, sub.value, sub.valueType, sub.code], ['warning', 'unset', 'gone', 'string', 'unknown_field'])
  assert.match(sub.hint, /move the value to another field, or remove it/)
  assert.equal(at(issues, 'sections[0].links[0].icon')!.path, 'sections[0].links[0].icon', 'index path and keyed path')
  // System fields are never unknown.
  assert.deepEqual(check({ title: { en: 'T' }, _rev: 'r', _createdAt: 'x', _updatedAt: 'y', _lang: 'en' }).filter((i) => i.kind === 'unknown_field'), [])
  // A large value is cut.
  const big = at(check({ blob: 'x'.repeat(5000) }, { values: true }), 'blob')!
  assert.equal(big.valueTruncated, true)
  assert.ok(String(big.value).length < 700)
})

test('engine: wrong_type, also per locale and for malformed dates; unknown locales', () => {
  const issues = check({ title: { en: 5, sk: 'Ahoj', de: 'Hallo' }, views: 'many', live: 'yes', day: 'tomorrow', meta: 'flat', seo: ['x'] }, { values: true })
  const kinds = Object.fromEntries(issues.map((i) => [i.keyedPath, [i.kind, i.severity, i.fix]]))
  assert.deepEqual(kinds, {
    day: ['wrong_type', 'error', 'unset'], live: ['wrong_type', 'error', 'unset'], meta: ['wrong_type', 'error', 'unset'], seo: ['wrong_type', 'error', 'unset'],
    'title.de': ['unknown_field', 'warning', 'unset'], 'title.en': ['wrong_type', 'error', 'unset'], views: ['wrong_type', 'error', 'unset'],
  })
  assert.equal(at(issues, 'views')!.message, 'Expected number, got string')
  assert.equal(at(issues, 'title.de')!.code, 'unknown_locale')
  assert.equal(at(issues, 'title.en')!.value, 5)
})

test('engine: unknown_member, missing_key and duplicate keys, invalid_option', () => {
  const issues = check({ status: 'archived', tags: ['a', 'z'],
    sections: [{ _type: 'hero', heading: 'no key' }, { _type: 'gallery', _key: 'g', images: [{ url: 'x' }] }, { _type: 'quote', _key: 'q', text: 'a' }, { _type: 'quote', _key: 'q', text: 'b' }, 'loose'] })
  assert.deepEqual(issues.map((i) => [i.kind, i.path, i.fix]), [
    ['missing_key', 'sections[0]', 'assign_key'],
    ['unknown_member', 'sections[1]', 'remove_item'],
    ['missing_key', 'sections[3]', 'assign_key'],
    ['unknown_member', 'sections[4]', 'remove_item'],
    ['invalid_option', 'status', 'unset'],
    ['invalid_option', 'tags[1]', 'remove_item'],
  ])
  assert.equal(at(issues, 'sections[3]')!.code, 'duplicate_key')
  assert.equal(at(issues, 'sections[0]')!.keyedPath, 'sections[0]', 'an item without a key is addressed by its index')
  assert.ok(!issues.some((i) => i.path.startsWith('sections[1].')), 'nothing is reported inside an item that goes as a whole')
})

test('engine: Portable Text blocks (styles, children, inline members, objects)', () => {
  const issues = check({ body: [
    { _type: 'block', _key: 'b1', style: 'h5', markDefs: [], children: [{ _type: 'span', _key: 's1', text: 'ok' }, 'loose', { _type: 'mention', _key: 'm1', _ref: 'p0', _weak: true }] },
    { _type: 'callout', _key: 'c1', text: 't', tone: 'old' },
    { _type: 'video', _key: 'v1', url: 'x' },
    { _type: 'block', _key: 'b2', children: 'none' },
  ] })
  assert.deepEqual(issues.map((i) => [i.kind, i.keyedPath]), [
    ['wrong_type', 'body[_key=="b1"].children[1]'],
    ['unknown_member', 'body[_key=="b1"].children[_key=="m1"]'],
    ['invalid_option', 'body[_key=="b1"].style'],
    ['unknown_field', 'body[_key=="c1"].tone'],
    ['unknown_member', 'body[_key=="v1"]'],
    ['wrong_type', 'body[_key=="b2"]'],
  ])
  assert.equal(at(issues, 'body[_key=="b1"].children[_key=="m1"]')!.path, 'body[0].children[2]', 'the index path of an inline child')
})

test('engine: missing references (strong: error with a fix, weak: info without), unknown_type, assets', () => {
  const issues = check({ author: { _type: 'reference', _ref: 'nobody' }, related: { _type: 'reference', _ref: 'gone', _weak: true } })
  assert.deepEqual(issues.map((i) => [i.kind, i.path, i.severity, i.fix]), [['missing_reference', 'author', 'error', 'unset'], ['missing_reference', 'related', 'info', null]])
  assert.deepEqual(check({ author: { _type: 'reference', _ref: 'nobody' } }, { references: false }), [], 'references: false skips them')
  const gone = checkIntegrity({ _id: 'o1', _type: 'offer', title: 'x', anything: 1 }, index, vctx, { values: true }).issues
  assert.deepEqual(gone.map((i) => [i.kind, i.path, i.severity, i.fix, i.value]), [['unknown_type', '_type', 'error', null, 'offer']])
  assert.match(gone[0].hint, /Add the document type back.*or delete the documents/)
  assert.equal(checkIntegrity({ _id: 's', _type: 'seo', metaTitle: 'x' }, index, vctx).issues[0].kind, 'unknown_type', 'an object type is not a document type')
  assert.deepEqual(checkIntegrity({ _id: 'image-1', _type: 'separe.imageAsset', whatever: 1 }, index, vctx).issues, [], 'asset documents are server-managed')
  assert.deepEqual(severitiesOf({ unknown_field: 2, wrong_type: 1, missing_reference: 3 }, 2), { error: 2, warning: 2, info: 2 })
  assert.equal(INTEGRITY_KINDS.length, 7)
})

test('engine: applyFixes removes, unsets and keys in one pass without shifting the other targets', () => {
  const doc = { _id: 'x', _type: 'post', title: { en: 'T', de: 'weg' }, subtitle: 'gone', views: 'many', status: 'archived', tags: ['z', 'a', 'y'],
    sections: [{ _type: 'gallery', _key: 'g' }, { _type: 'hero', heading: 'keep', kicker: 'old' }, { _type: 'gallery', _key: 'g2' }, 'loose', { _type: 'quote', _key: 'q', text: 'keep' }] }
  const before = structuredClone(doc)
  const { issues } = checkIntegrity(doc, index, vctx)
  const { doc: out, applied } = applyFixes(doc, issues, key)
  assert.deepEqual(doc, before, 'the input is not modified')
  assert.equal(applied.length, issues.length)
  assert.deepEqual(out.title, { en: 'T' })
  assert.deepEqual(out.tags, ['a'])
  assert.ok(!('subtitle' in out) && !('views' in out) && !('status' in out))
  const sections = out.sections as Record<string, unknown>[]
  assert.deepEqual(sections.map((s) => [s._type, s.heading ?? s.text]), [['hero', 'keep'], ['quote', 'keep']])
  assert.match(String(sections[0]._key), /^k\d+$/, 'the item without a key got one')
  assert.ok(!('kicker' in sections[0]))
  assert.deepEqual(checkIntegrity(out, index, vctx).issues, [], 'the result is clean: the fix is idempotent')
  // Only the picked issues are applied; issues without a fix are left out.
  const one = applyFixes(doc, issues.filter((i) => i.keyedPath === 'subtitle'), key)
  assert.deepEqual([one.applied.length, 'subtitle' in one.doc, one.doc.views], [1, false, 'many'])
  assert.equal(applyFixes({ _id: 'o', _type: 'offer' }, checkIntegrity({ _id: 'o', _type: 'offer' }, index, vctx).issues, key).applied.length, 0)
  // Duplicate keys: the later item gets a new one.
  const dup = { _id: 'd', _type: 'post', sections: [{ _type: 'quote', _key: 'q', text: 'a' }, { _type: 'quote', _key: 'q', text: 'b' }] }
  const fixed = applyFixes(dup, checkIntegrity(dup, index, vctx).issues, key).doc.sections as Record<string, unknown>[]
  assert.equal(fixed[0]._key, 'q')
  assert.notEqual(fixed[1]._key, 'q')
})

test('engine: moveValue moves a stray value to a field', () => {
  const doc = { _id: 'x', _type: 'post', subtitle: 'Moved', sections: [{ _type: 'hero', _key: 'h', kicker: 'Up' }] }
  const a = moveValue(doc, 'subtitle', 'meta.note')!
  assert.deepEqual([a.subtitle, a.meta], [undefined, { note: 'Moved' }])
  const b = moveValue(doc, 'sections[_key=="h"].kicker', 'sections[_key=="h"].heading')!
  assert.deepEqual(b.sections, [{ _type: 'hero', _key: 'h', heading: 'Up' }])
  assert.equal(moveValue(doc, 'nothing', 'meta.note'), null)
  assert.equal(doc.subtitle, 'Moved', 'the input is not modified')
})

test('engine: 20,000 documents are checked in a few seconds', () => {
  const docs = Array.from({ length: 20_000 }, (_, i) => ({ _id: `p${i}`, _type: 'post', title: { en: `Post ${i}`, sk: `Článok ${i}` }, views: i, live: i % 2 === 0, day: '2026-11-18', status: 'done',
    tags: ['a', 'b'], author: { _type: 'reference', _ref: 'ada' }, meta: { note: 'n', deep: { x: i } }, ...(i % 100 === 0 ? { subtitle: 'stray', views: 'many' } : {}),
    sections: [{ _type: 'hero', _key: 'h', heading: 'H', links: [{ _type: 'cta', _key: 'c', label: 'Go' }] }, { _type: 'quote', _key: 'q', text: 'Q' }],
    body: [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Some text that is long enough to look like a paragraph.', marks: [] }] }] }))
  const t0 = performance.now()
  let affected = 0, issues = 0
  for (const d of docs) { const r = checkIntegrity(d, index, vctx); if (r.issues.length) { affected++; issues += r.issues.length } }
  const ms = performance.now() - t0
  assert.deepEqual([affected, issues], [200, 400])
  assert.ok(ms < 8000, `20,000 documents took ${Math.round(ms)} ms`)
})

// ------------------------------------------------------------------------------------------------ HTTP, clean-up, MCP, CLI

import './all-modules.ts' // optional modules are off by default; this file runs with every module on
const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const I = `${P}/data/integrity/production`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
const mutate = (mutations: unknown[], opts: Record<string, unknown> = {}) => h.call('POST', `${P}/data/mutate/production`, { body: { mutations }, ...opts })
const stored = (id: string) => h.app.store.load(h.app.admin.dataset(h.pid, 'production')!).get(id) as Record<string, any> | undefined
const ds = () => h.app.admin.dataset(h.pid, 'production')!

/** The schema before (`1`) and after (`2`) the change that leaves stray data behind. */
const types = (v: 1 | 2) => [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'post', type: 'document', fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    ...(v === 1 ? [{ name: 'subtitle', type: 'string' }, { name: 'rating', type: 'string' }] : [{ name: 'rating', type: 'number' }, { name: 'tagline', type: 'string' }, { name: 'score', type: 'number' }]),
    { name: 'status', type: 'string', options: { list: v === 1 ? ['new', 'old', 'legacy'] : ['new', 'old'] } },
    { name: 'author', type: 'reference', to: [{ type: 'author' }] },
    { name: 'sections', type: 'array', of: [
      { type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string' }, ...(v === 1 ? [{ name: 'kicker', type: 'string' }] : [])] },
      ...(v === 1 ? [{ type: 'object', name: 'quote', fields: [{ name: 'text', type: 'string' }] }] : []),
    ] },
  ] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, ...(v === 1 ? [{ name: 'intro', type: 'string' }] : [])] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, ...(v === 1 ? [{ name: 'secret', type: 'string' }] : [])] },
  { name: 'task', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, ...(v === 1 ? [{ name: 'internal', type: 'string' }] : [])] },
  ...(v === 1 ? [{ name: 'offer', type: 'document', fields: [{ name: 'title', type: 'string' }] }] : []),
]

let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let contributor: Awaited<ReturnType<typeof h.member>>
let scoped: Awaited<ReturnType<typeof h.member>>

test('setup: content written under one schema, then the schema changes', async () => {
  ok(await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: types(1) } } }))
  ok(await mutate([
    { createOrReplace: { _id: 'ada', _type: 'author', name: 'Ada' } },
    { createOrReplace: { _id: 'p1', _type: 'post', title: 'One', subtitle: 'Sub one', rating: 'five', status: 'legacy', author: { _type: 'reference', _ref: 'ada' },
      sections: [{ _type: 'hero', _key: 'h1', heading: 'H', kicker: 'old' }, { _type: 'quote', _key: 'q1', text: 'Q' }] } },
    { createOrReplace: { _id: 'drafts.p1', _type: 'post', title: 'One, edited', subtitle: 'Sub draft', rating: '4', status: 'new' } },
    { createOrReplace: { _id: 'p2', _type: 'post', title: 'Two', subtitle: 'Sub two' } },
    { createOrReplace: { _id: 'p3', _type: 'post', title: 'Three' } },
    { createOrReplace: { _id: 'drafts.p4', _type: 'post', title: 'Four', subtitle: 'Draft only' } },
    { createOrReplace: { _id: 'pg1', _type: 'page', title: 'Page', intro: 'Intro' } },
    { createOrReplace: { _id: 'm1', _type: 'memo', title: 'Memo', secret: 'the-secret-value' } },
    { createOrReplace: { _id: 't1', _type: 'task', title: 'Open task', internal: 'open-value' } },
    { createOrReplace: { _id: 't2', _type: 'task', title: 'Hidden task', internal: 'hidden-value', _visibility: 'private' } },
    { createOrReplace: { _id: 'o1', _type: 'offer', title: 'Offer' } },
  ]))
  editor = await h.member('editor@sec.test', 'editor')
  viewer = await h.member('viewer@sec.test', 'viewer')
  contributor = await h.member('contributor@sec.test', 'contributor')
  const role = ok(await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Pages', permissions: ['content:read', 'content:write', 'content:publish'], types: { read: ['page'], write: ['page'] } } }), 201).role
  scoped = await h.member('scoped@sec.test', role.id)
  // The schema is edited live from here on (the type route is what upsert_type and the Studio's type builder call).
  ok(await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } }))
})

test('schema save: the dry run and the save report the data the change leaves behind; nothing is removed', async () => {
  const dry = ok(await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: { types: types(2) }, dryRun: true } }))
  const di = dry.dataIntegrity
  assert.equal(dry.saved, false)
  assert.deepEqual(di.added, { documents: 9, issues: 14 })
  assert.deepEqual(di.kinds, { unknown_field: 9, wrong_type: 2, unknown_member: 1, invalid_option: 1, unknown_type: 1 })
  assert.deepEqual(di.addedKinds, di.kinds)
  assert.deepEqual(di.types.post, { documents: 4, issues: 9, kinds: { unknown_field: 5, wrong_type: 2, unknown_member: 1, invalid_option: 1 } })
  assert.deepEqual(di.types.offer, { documents: 1, issues: 1, kinds: { unknown_type: 1 } })
  assert.match(di.hint, /check_data_integrity/)
  // One type through the type route (what upsert_type and the Studio's type builder call).
  const page = types(2).find((t) => t.name === 'page')!
  const one = ok(await h.call('PUT', `/v1/projects/${h.pid}/schema/types/page?dryRun=true`, { body: page }))
  assert.deepEqual([one.dataIntegrity.documents, one.dataIntegrity.kinds], [1, { unknown_field: 1 }])
  const saved = ok(await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: { types: types(2) }, force: true } }))
  assert.equal(saved.saved, true)
  assert.equal(saved.dataIntegrity.documents, 9)
  assert.equal(stored('p1')!.subtitle, 'Sub one', 'a schema change never touches content')
  // A save that changes nothing about stored data adds nothing.
  const again = ok(await h.call('PUT', `/v1/projects/${h.pid}/schema/types/author?dryRun=true`, { body: { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'bio', type: 'text' }] } }))
  assert.deepEqual([again.dataIntegrity.documents, again.dataIntegrity.added], [0, { documents: 0, issues: 0 }])
  assert.equal(again.dataIntegrity.hint, undefined)
})

test('check: the report of a dataset, a type and kinds; paging; one document; documents as given', async () => {
  const all = ok(await h.call('GET', I))
  assert.deepEqual([all.dataset, all.type, all.scanned, all.affected, all.issues, all.referencesChecked], ['production', null, 11, 9, 14, true])
  assert.deepEqual(all.severities, { error: 5, warning: 9, info: 0 })
  assert.deepEqual(all.types.map((t: any) => [t.type, t.known, t.scanned, t.affected, t.issues]), [['post', true, 5, 4, 9], ['task', true, 2, 2, 2], ['memo', true, 1, 1, 1], ['offer', false, 1, 1, 1], ['page', true, 1, 1, 1]])
  assert.deepEqual(all.documents.map((d: any) => d.id), ['m1', 'o1', 'drafts.p1', 'p1', 'p2', 'drafts.p4', 'pg1', 't1', 't2'], 'by document, the draft first')
  const p1 = all.documents.find((d: any) => d.id === 'p1')
  assert.deepEqual([p1.documentId, p1.version, p1.type, p1.title, p1.total], ['p1', 'published', 'post', 'One', 5])
  assert.deepEqual(p1.counts, { unknown_field: 2, wrong_type: 1, unknown_member: 1, invalid_option: 1 })
  assert.equal(p1.issues[0].value, undefined, 'values only on request')
  assert.equal(ok(await h.call('GET', `${I}?values=true`)).documents.find((d: any) => d.id === 'p2').issues[0].value, 'Sub two')

  const posts = ok(await h.call('GET', `${I}?type=post&kinds=unknown_field,wrong_type&details=false`))
  assert.deepEqual([posts.type, posts.scanned, posts.affected, posts.issues, posts.kinds], ['post', 5, 4, 7, { unknown_field: 5, wrong_type: 2 }])
  assert.ok(posts.documents.every((d: any) => d.issues === undefined && d.total > 0))
  assert.deepEqual(ok(await h.call('GET', `${I}?type=offer`)).documents[0].issues.map((i: any) => [i.kind, i.fix]), [['unknown_type', null]])
  assert.deepEqual(ok(await h.call('GET', `${I}?type=author`)).affected, 0)

  const first = ok(await h.call('GET', `${I}?limit=4`))
  assert.equal(first.documents.length, 4)
  const second = ok(await h.call('GET', `${I}?limit=4&cursor=${first.next}`))
  const third = ok(await h.call('GET', `${I}?limit=4&cursor=${second.next}`))
  assert.deepEqual([...first.documents, ...second.documents, ...third.documents].map((d: any) => d.id), all.documents.map((d: any) => d.id))
  assert.equal(third.next, null)
  assert.equal((await h.call('GET', `${I}?cursor=nonsense`)).status, 400)
  assert.equal((await h.call('GET', `${I}?kinds=typos`)).json.error.hint, `Use: ${INTEGRITY_KINDS.join(', ')}`)
  assert.equal((await h.call('GET', `${I}?limit=0`)).status, 400)

  const doc = ok(await h.call('GET', `${I}/p1`))
  assert.deepEqual([doc.id, doc.type, doc.clean, doc.versions.map((v: any) => [v.id, v.version, v.total])], ['p1', 'post', false, [['drafts.p1', 'draft', 2], ['p1', 'published', 5]]])
  assert.equal(doc.versions[0].issues.find((i: any) => i.keyedPath === 'subtitle').value, 'Sub draft', 'one document comes with its values')
  assert.equal(ok(await h.call('GET', `${I}/drafts.p1`)).id, 'p1')
  assert.equal(ok(await h.call('GET', `${I}/p3`)).clean, true)
  assert.equal((await h.call('GET', `${I}/nope`)).status, 404)

  // Documents as given: what the editor holds, not what is stored.
  const body = ok(await h.call('POST', `${I}/check`, { body: { documents: [{ _id: 'drafts.p1', _type: 'post', title: 'Unsaved', subtitle: 'Sub draft', rating: 4, sections: [{ _type: 'hero', heading: 'no key yet' }] }], moveTargets: true } }))
  assert.deepEqual(body.results[0].issues.map((i: any) => [i.kind, i.keyedPath, i.value]), [['missing_key', 'sections[0]', { _type: 'hero', heading: 'no key yet' }], ['unknown_field', 'subtitle', 'Sub draft']])
  assert.deepEqual(body.results[0].moveTargets, { subtitle: ['tagline'] }, 'the empty fields that accept the value: a string does not fit the number field')
  assert.equal((await h.call('POST', `${I}/check`, { body: { documents: [] } })).status, 400)
  assert.equal((await h.call('POST', `${I}/check`, { body: { documents: [{ title: 'no type' }] } })).status, 400)
})

test('check: denials. Anonymous, no content:read, type scopes, private types and private documents', async () => {
  for (const path of [I, `${I}/p1`]) assert.equal((await h.call('GET', path, { anonymous: true })).status, 401)
  assert.equal((await h.call('POST', `${I}/check`, { anonymous: true, body: { documents: [{ _type: 'post' }] } })).status, 401)
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['memo'] } })
  for (const path of [I, `${I}/m1`]) assert.equal((await h.call('GET', path, { token: writeOnly })).status, 403)
  // A viewer reads the report (and cannot clean up: see the clean-up denials).
  assert.equal(ok(await h.call('GET', I, viewer)).affected, 9)

  // A role scoped to pages sees pages only: no counts, titles or values of anything else, and no reference checks.
  const s = ok(await h.call('GET', `${I}?values=true`, scoped))
  assert.deepEqual([s.scanned, s.affected, s.referencesChecked, s.types.map((t: any) => t.type), s.documents.map((d: any) => d.id)], [1, 1, false, ['page'], ['pg1']])
  assert.ok(!JSON.stringify(s).includes('secret'))
  assert.equal((await h.call('GET', `${I}?type=post`, scoped)).status, 404, 'a type outside the scope does not exist')
  assert.equal((await h.call('GET', `${I}/p1`, scoped)).status, 404)
  assert.equal((await h.call('GET', `${I}/m1`, scoped)).status, 404)
  assert.equal(ok(await h.call('GET', `${I}/pg1`, scoped)).versions[0].issues[0].value, 'Intro')
  const refused = await h.call('POST', `${I}/check`, { ...scoped, body: { documents: [{ _type: 'post', title: 'x' }] } })
  assert.deepEqual([refused.status, refused.json.error.code], [422, 'type_not_readable'])

  // A token without the private grant never sees private types or private documents, nor their values.
  const reader = await h.token(['content:read'], { types: { read: ['*'] } })
  const r = ok(await h.call('GET', `${I}?values=true`, { token: reader }))
  // TES-914: o1's type left the schema, so its documents are private: the reader without the grant does not see it.
  assert.deepEqual(r.documents.map((d: any) => d.id), ['drafts.p1', 'p1', 'p2', 'drafts.p4', 'pg1', 't1'])
  const text = JSON.stringify(r)
  assert.ok(!text.includes('the-secret-value') && !text.includes('hidden-value') && text.includes('open-value'))
  assert.equal(r.referencesChecked, false)
  assert.equal((await h.call('GET', `${I}/m1`, { token: reader })).status, 404)
  assert.equal((await h.call('GET', `${I}/t2`, { token: reader })).status, 404)
  assert.equal((await h.call('GET', `${I}?type=memo`, { token: reader })).status, 404)
  // With the grant it does.
  const granted = await h.token(['content:read'], { types: { read: ['*', 'memo'] } })
  assert.equal(ok(await h.call('GET', `${I}/m1`, { token: granted })).versions[0].issues[0].value, 'the-secret-value')
  // A dataset the token is not scoped to.
  ok(await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } }), 201)
  const other = await h.token(['content:read'], { datasets: ['staging'] })
  assert.equal((await h.call('GET', I, { token: other })).status, 403)

  // The project-wide counts need schema rights: they count types a scoped role cannot read.
  const sum = ok(await h.call('GET', `/v1/projects/${h.pid}/schema/integrity`))
  assert.deepEqual([sum.datasets[0].dataset, sum.datasets[0].affected, sum.datasets[0].issues, sum.datasets[0].severities], ['production', 9, 14, { error: 5, warning: 9, info: 0 }])
  assert.deepEqual(sum.datasets[0].types.find((t: any) => t.type === 'post'), { type: 'post', affected: 4, issues: 9, kinds: { unknown_field: 5, wrong_type: 2, unknown_member: 1, invalid_option: 1 } })
  for (const who of [editor, viewer, scoped]) assert.equal((await h.call('GET', `/v1/projects/${h.pid}/schema/integrity`, who)).status, 403)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/schema/integrity`, { anonymous: true })).status, 401)
})

test('issues: the desk list gets the documents whose only problems are stray data, apart from the invalid ones', async () => {
  const commit = (w: object) => systemCommit(h.app.content, systemCtx(h.app, h.app.project(h.pid), ds()), w as never)
  // An unknown field on a page is a warning, not an error: only `integrity` lists it, with its count.
  commit({ upserts: [{ _id: 'si1', _type: 'page', title: 'Stray', intro: 'old', legacy: 1 }, { _id: 'si2', _type: 'page', title: 'Clean' }] })
  h.app.content.revalidateProject(h.pid)
  const r = ok(await h.call('GET', `${P}/data/issues/production`))
  assert.deepEqual(r.integrity.filter((d: any) => d.id.startsWith('si')), [{ id: 'si1', type: 'page', count: 2 }])
  assert.ok(!r.documents.some((d: any) => d.id === 'si1'), 'documents stays the invalid ones')
  assert.ok(r.documents.every((d: any) => d.errors > 0))
  // A role scoped to pages sees the pages only (type scopes apply as for documents).
  assert.ok(r.integrity.some((d: any) => d.type !== 'page'), 'other types hold stray data too')
  const pagesOnly = ok(await h.call('GET', `${P}/data/issues/production`, scoped))
  assert.deepEqual([...new Set(pagesOnly.integrity.map((d: any) => d.type))], ['page'])
  commit({ upserts: [{ _id: 'si1', _type: 'page', title: 'Stray' }] })
})

const clean = (body: Record<string, unknown>, opts: Record<string, unknown> = {}) => h.call('POST', `${I}/clean`, { body, ...opts })

test('clean-up: denials and bad requests', async () => {
  assert.equal((await clean({ type: 'post', kinds: ['unknown_field'] }, { anonymous: true })).status, 401)
  assert.equal((await clean({ type: 'post', kinds: ['unknown_field'], dryRun: true }, viewer)).status, 403, 'read-only: not even a dry run')
  assert.equal((await clean({ type: 'post', kinds: ['unknown_field'] }, { token: await h.token(['content:read']) })).status, 403)
  // A scoped role cleans its own type only; another type does not exist for it, and a document of one answers 404.
  assert.equal((await clean({ type: 'post', kinds: ['unknown_field'] }, scoped)).status, 404)
  assert.equal((await clean({ ids: ['p2'], kinds: ['unknown_field'] }, scoped)).status, 404)
  assert.equal(stored('p2')!.subtitle, 'Sub two')
  // Removing references needs a caller that sees every document.
  const refs = await clean({ type: 'page', kinds: ['missing_reference'], dryRun: true }, scoped)
  assert.deepEqual([refs.status, refs.json.error.code], [403, 'forbidden'])
  // A token whose write scope leaves the type out is refused per document by the write pipeline.
  const pagesOnly = await h.token(['content:read', 'content:write', 'content:publish'], { types: { read: ['*'], write: ['page'] } })
  const denied = ok(await clean({ ids: ['p2'], kinds: ['unknown_field'] }, { token: pagesOnly }))
  assert.deepEqual([denied.cleaned, denied.skipped, denied.documents[0].status, denied.documents[0].reason.code], [0, 1, 'skipped', 'type_not_allowed'])
  assert.equal(stored('p2')!.subtitle, 'Sub two')

  for (const [body, re] of [
    [{ kinds: ['unknown_field'] }, /either ids .* or type/], [{ ids: ['p1'], type: 'post', kinds: ['unknown_field'] }, /either ids/], [{ type: 'post' }, /kinds is required/],
    [{ type: 'post', kinds: ['unknown_type'] }, /Unknown kinds: unknown_type/], [{ type: 'post', kinds: ['unknown_field'], versions: 'both' }, /versions must be/],
    [{ type: 'post', paths: ['subtitle'] }, /exactly one id/], [{ ids: ['p1', 'p2'], move: [{ from: 'subtitle', to: 'tagline' }] }, /exactly one id/],
    [{ ids: ['p1'], move: [{ from: 'subtitle' }] }, /move must be an array/], [{ ids: [], kinds: ['unknown_field'] }, /non-empty array/],
  ] as const) {
    const r = await clean(body as Record<string, unknown>)
    assert.equal(r.status, 400, JSON.stringify(body))
    assert.match(r.json.error.message, re)
    assert.ok(r.json.error.hint, 'every refusal says what to send')
  }
  assert.equal((await clean({ ids: ['../x'], kinds: ['unknown_field'] })).json.error.code, 'invalid_id')
})

test('clean-up: a dry run writes nothing; the run patches each stored version in place, with history, webhooks and Activity', async () => {
  const hook = ok(await h.call('POST', `/v1/projects/${h.pid}/hooks`, { body: { url: 'https://hooks.example.test/x', dataset: 'production', name: 'all', events: ['published'] } }), 201).hook.id
  const lastDelivery = () => Number((h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE webhook_id = ?').get(hook) as { n: number }).n)
  const before = lastDelivery()
  const revs = { draft: stored('drafts.p1')!._rev, published: stored('p1')!._rev }

  const dry = ok(await clean({ ids: ['p1'], kinds: ['unknown_field', 'wrong_type', 'unknown_member', 'invalid_option'], dryRun: true }))
  assert.deepEqual([dry.dryRun, dry.cleaned, dry.skipped, dry.fixes, dry.fixesByKind], [true, 2, 0, 7, { unknown_field: 3, wrong_type: 2, unknown_member: 1, invalid_option: 1 }])
  assert.deepEqual(dry.documents.map((d: any) => [d.id, d.version, d.status, d.fixed.map((f: any) => `${f.kind}:${f.keyedPath}:${f.fix}`)]), [
    ['drafts.p1', 'draft', 'would_clean', ['wrong_type:rating:unset', 'unknown_field:subtitle:unset']],
    ['p1', 'published', 'would_clean', ['wrong_type:rating:unset', 'unknown_field:sections[_key=="h1"].kicker:unset', 'unknown_member:sections[_key=="q1"]:remove_item', 'invalid_option:status:unset', 'unknown_field:subtitle:unset']],
  ])
  assert.deepEqual([stored('drafts.p1')!._rev, stored('p1')!._rev, stored('p1')!.subtitle], [revs.draft, revs.published, 'Sub one'], 'nothing was written')
  assert.equal(lastDelivery(), before)

  const run = ok(await clean({ ids: ['p1'], kinds: ['unknown_field', 'wrong_type', 'unknown_member', 'invalid_option'] }))
  assert.deepEqual([run.dryRun, run.cleaned, run.skipped, run.fixes], [false, 2, 0, 7])
  assert.ok(run.documents.every((d: any) => d.status === 'cleaned' && d.transactionId))
  // The draft is still a draft with its own content; the published version is still published with its own.
  assert.deepEqual(stored('drafts.p1'), { ...stored('drafts.p1'), title: 'One, edited', status: 'new' })
  assert.ok(!('subtitle' in stored('drafts.p1')!) && !('rating' in stored('drafts.p1')!))
  const pub = stored('p1')!
  assert.deepEqual([pub.title, pub.author, pub.sections, 'subtitle' in pub, 'rating' in pub, 'status' in pub], ['One', { _type: 'reference', _ref: 'ada' }, [{ _type: 'hero', _key: 'h1', heading: 'H' }], false, false, false])
  assert.equal(ok(await h.call('GET', `${I}/p1`)).clean, true)

  // History: one revision per stored version, restorable.
  const hist = h.app.store.history(ds(), 'p1', 5)
  assert.equal(hist[0].transactionId, run.documents[1].transactionId)
  // (The history of a document lists its draft and its published version together.) A clean-up is a revision of its
  // own kind: it is never merged into the same author's edit of the minute before, which holds the removed values.
  assert.deepEqual(hist.slice(0, 2).map((r) => r.kind), ['cleanup', 'cleanup'])
  const earlier = h.app.admin.db.prepare('SELECT snapshot FROM revisions WHERE dataset_id = ? AND document_id = ? AND kind = ?').all(ds().id, 'p1', 'edit') as { snapshot: string }[]
  assert.deepEqual(earlier.map((r) => JSON.parse(r.snapshot).subtitle), ['Sub one'], 'the revision before still holds the value')
  // Webhooks: the published version fired `published`; the draft fired nothing.
  const deliveries = h.app.admin.db.prepare('SELECT webhook_id, operation, document_id FROM webhook_deliveries WHERE webhook_id = ?').all(hook) as any[]
  assert.deepEqual(deliveries.map((d) => [d.webhook_id, d.operation, d.document_id]), [[hook, 'published', 'p1']])
  // Activity: the documents as content events, and one summary of the clean-up.
  const actions = activityEvents(h.app, { projectId: h.pid })
  const summary = actions.find((e) => e.action === 'data_integrity.cleaned')!
  assert.deepEqual([(summary.details as any).cleaned, (summary.details as any).fixes, (summary.details as any).kinds.length], [2, 7, 4])
  assert.ok(actions.some((e) => e.action === 'document.edited' && e.target?.id === 'p1'))

  // Idempotent.
  const again = ok(await clean({ ids: ['p1'], kinds: ['unknown_field', 'wrong_type', 'unknown_member', 'invalid_option'] }))
  assert.deepEqual([again.cleaned, again.skipped, again.fixes, again.documents], [0, 0, 0, []])
})

test('clean-up: versions, paths, move, and versions that cannot be written are skipped with the reason', async () => {
  // A contributor writes drafts but cannot publish: the published version is skipped, the draft is cleaned.
  ok(await mutate([{ createOrReplace: { _id: 'drafts.p2', _type: 'post', title: 'Two, edited', subtitle: 'Sub two draft' } }]))
  ok(await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: { types: types(2) }, force: true } }))
  const c = ok(await clean({ ids: ['p2'], kinds: ['unknown_field'] }, contributor))
  assert.deepEqual(c.documents.map((d: any) => [d.id, d.status, d.reason?.code ?? null]), [['drafts.p2', 'cleaned', null], ['p2', 'skipped', 'forbidden']])
  assert.match(c.documents[1].reason.hint, /cannot publish/)
  assert.deepEqual([stored('drafts.p2')!.subtitle, stored('p2')!.subtitle], [undefined, 'Sub two'])
  // versions narrows it.
  const none = ok(await clean({ ids: ['p2'], kinds: ['unknown_field'], versions: 'drafts' }))
  assert.deepEqual([none.versions, none.cleaned, none.skipped], ['drafts', 0, 0])
  // move: the stray value goes to a field that accepts it; a field that does not refuses it.
  const refused = ok(await clean({ ids: ['p2'], move: [{ from: 'subtitle', to: 'score' }], dryRun: true }))
  assert.deepEqual([refused.cleaned, refused.skipped, refused.documents[0].reason.code], [0, 1, 'integrity_move_refused'])
  const moved = ok(await clean({ ids: ['p2'], move: [{ from: 'subtitle', to: 'tagline' }] }))
  assert.deepEqual([moved.cleaned, moved.fixes, moved.documents[0].moved], [1, 1, [{ from: 'subtitle', to: 'tagline' }]])
  assert.deepEqual([stored('p2')!.tagline, stored('p2')!.subtitle, stored('drafts.p2')!.tagline], ['Sub two', undefined, undefined], 'only the version that held the value changed')

  // paths: single issues of one document.
  ok(await mutate([{ createOrReplace: { _id: 'drafts.p5', _type: 'post', title: 'Five', rating: 'bad', legacyA: 1, legacyB: 2 } }]))
  const one = ok(await clean({ ids: ['p5'], paths: ['legacyA'] }))
  assert.deepEqual([one.fixes, Object.keys(stored('drafts.p5')!).filter((k) => !k.startsWith('_')).sort()], [1, ['legacyB', 'rating', 'title']])

  // A published version that was already invalid (no title, which is required) is still cleaned: the clean-up adds no
  // error, the old one stays.
  const commit = (docs: object[]) => systemCommit(h.app.content, systemCtx(h.app, h.app.project(h.pid), ds()), { upserts: docs as never })
  commit([{ _id: 'p6', _type: 'post', subtitle: 'no title' }])
  const invalid = ok(await clean({ ids: ['p6'], kinds: ['unknown_field'] }))
  assert.deepEqual([invalid.cleaned, invalid.skipped, invalid.documents[0].status], [1, 0, 'cleaned'])
  assert.deepEqual([stored('p6')!.subtitle, stored('p6')!.title], [undefined, undefined])
  // Resetting a wrong-type value of a required field turns one error into another at the same path: cleaned.
  commit([{ _id: 'p7', _type: 'post', title: 7 }])
  const reset = ok(await clean({ ids: ['p7'], kinds: ['wrong_type'] }))
  assert.deepEqual([reset.cleaned, reset.skipped, 'title' in stored('p7')!], [1, 0, false])
  // A clean-up that adds an error at a new path is skipped: removing the only item of a required list.
  ok(await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: { types: types(2).map((t) => (t.name !== 'post' ? t : { ...t, fields: t.fields.map((f) => (f.name === 'sections' ? { ...f, validation: { required: true } } : f)) })) }, force: true } }))
  commit([{ _id: 'p8', _type: 'post', title: 'Eight', sections: [{ _type: 'quote', _key: 'q', text: 'Gone' }] }])
  const worse = ok(await clean({ ids: ['p8'], kinds: ['unknown_member'] }))
  assert.deepEqual([worse.cleaned, worse.skipped, worse.documents[0].reason.code], [0, 1, 'validation_failed'])
  assert.match(worse.documents[0].reason.message, /would add an error to the published version/)
  assert.equal((stored('p8')!.sections as unknown[]).length, 1)
  ok(await h.call('PUT', `/v1/projects/${h.pid}/schema`, { body: { schema: { types: types(2) }, force: true } }))
  commit([{ _id: 'p8', _type: 'post', title: 'Eight' }])

  // Missing keys (data stored outside the write pipeline) and missing references (only when named).
  systemCommit(h.app.content, systemCtx(h.app, h.app.project(h.pid), ds()), { upserts: [{ _id: 'drafts.p7', _type: 'post', title: 'Seven', author: { _type: 'reference', _ref: 'nobody' }, sections: [{ _type: 'hero', heading: 'a' }, { _type: 'hero', heading: 'b' }] } as never] })
  const p7 = ok(await h.call('GET', `${I}/p7`)).versions[0]
  assert.deepEqual(p7.counts, { missing_reference: 1, missing_key: 2 })
  const keys = ok(await clean({ ids: ['p7'], kinds: ['unknown_field', 'missing_key'] }))
  assert.deepEqual([keys.fixes, keys.fixesByKind], [2, { missing_key: 2 }])
  assert.ok(stored('drafts.p7')!.sections.every((s: any) => typeof s._key === 'string' && s._key))
  assert.deepEqual(stored('drafts.p7')!.author, { _type: 'reference', _ref: 'nobody' }, 'a reference is removed only when asked by name')
  const refs = ok(await clean({ ids: ['p7'], kinds: ['missing_reference'] }))
  assert.deepEqual([refs.fixes, stored('drafts.p7')!.author], [1, undefined])

  // Documents of a removed type are never touched.
  const offer = ok(await clean({ ids: ['o1'], kinds: ['unknown_field', 'wrong_type', 'unknown_member', 'missing_key', 'invalid_option', 'missing_reference'] }))
  assert.deepEqual([offer.cleaned, offer.skipped, stored('o1')!.title], [0, 0, 'Offer'])
})

test('clean-up by type: batches with a cursor, skipped versions do not stall it', async () => {
  const docs = Array.from({ length: 7 }, (_, i) => ({ _id: `b${i}`, _type: 'page', title: `Batch ${i}`, intro: 'stray' }))
  systemCommit(h.app.content, systemCtx(h.app, h.app.project(h.pid), ds()), { upserts: docs as never })
  const dry = ok(await clean({ type: 'page', kinds: ['unknown_field'], dryRun: true, limit: 3 }))
  assert.deepEqual([dry.cleaned, dry.remaining, !!dry.next], [3, 5, true])
  let cursor: string | undefined
  let cleaned = 0, calls = 0
  do {
    const r = ok(await clean({ type: 'page', kinds: ['unknown_field'], limit: 3, cursor }))
    cleaned += r.cleaned; cursor = r.next ?? undefined; calls++
  } while (cursor && calls < 10)
  assert.deepEqual([cleaned, calls], [8, 3], 'seven batch pages and pg1')
  assert.equal(ok(await h.call('GET', `${I}?type=page`)).affected, 0)
  assert.equal((await clean({ type: 'page', kinds: ['unknown_field'], limit: 5000 })).status, 200, 'a limit above the maximum is capped')
  // The editor (content:write and content:publish) may clean a type too.
  assert.equal(ok(await clean({ type: 'task', kinds: ['unknown_field'] }, editor)).cleaned, 2)
})

// ------------------------------------------------------------------------------------------------ MCP

let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text ?? JSON.stringify(r.error)
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { isError: !!(r.error || r.result?.isError), json, text }
}

test('MCP: check_data_integrity and clean_up_document_data are listed, annotated and scoped', async () => {
  const admin = await h.token(['admin'])
  const list = (await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/list', params: {} } })).json.result.tools as any[]
  const checkTool = list.find((t) => t.name === 'check_data_integrity'), cleanTool = list.find((t) => t.name === 'clean_up_document_data')
  assert.deepEqual([checkTool.title, checkTool.annotations.readOnlyHint, checkTool.annotations.destructiveHint, checkTool.annotations.idempotentHint], ['Check stored data against the schema', true, false, true])
  assert.deepEqual([cleanTool.title, cleanTool.annotations.readOnlyHint, cleanTool.annotations.destructiveHint], ['Clean up data the schema does not describe', false, true])
  assert.deepEqual(checkTool.inputSchema.properties.kinds.items.enum, [...INTEGRITY_KINDS])
  assert.ok(!cleanTool.inputSchema.properties.kinds.items.enum.includes('unknown_type'))

  const report = await mcp(admin, 'check_data_integrity', { type: 'post', kinds: ['unknown_field'] })
  assert.equal(report.isError, false, report.text)
  assert.deepEqual(report.json.documents.map((d: any) => d.id), ['drafts.p4', 'drafts.p5'])
  const one = await mcp(admin, 'check_data_integrity', { id: 'p4' })
  assert.deepEqual(one.json.versions[0].issues.map((i: any) => [i.kind, i.keyedPath, i.value, typeof i.hint]), [['unknown_field', 'subtitle', 'Draft only', 'string']])
  const given = await mcp(admin, 'check_data_integrity', { documents: [{ _type: 'post', title: 'x', nope: 1 }], moveTargets: true })
  assert.deepEqual([given.json.results[0].issues[0].keyedPath, given.json.results[0].moveTargets], ['nope', { nope: ['rating', 'score'] }])

  const dry = await mcp(admin, 'clean_up_document_data', { ids: ['p4'], kinds: ['unknown_field'], dryRun: true })
  assert.deepEqual([dry.json.dryRun, dry.json.cleaned, stored('drafts.p4')!.subtitle], [true, 1, 'Draft only'])
  const run = await mcp(admin, 'clean_up_document_data', { ids: ['p4'], kinds: ['unknown_field'] })
  assert.deepEqual([run.json.cleaned, stored('drafts.p4')!.subtitle], [1, undefined])

  // Denials: a reader checks but cannot clean; a token without content:read gets neither; private types stay hidden.
  const reader = await h.token(['content:read'], { types: { read: ['*'] } })
  assert.equal((await mcp(reader, 'check_data_integrity', {})).isError, false)
  assert.ok((await mcp(reader, 'check_data_integrity', { id: 'm1' })).isError)
  assert.ok(!(await mcp(reader, 'check_data_integrity', { values: true })).text.includes('the-secret-value'))
  const denied = await mcp(reader, 'clean_up_document_data', { ids: ['p5'], kinds: ['unknown_field'], dryRun: true })
  assert.ok(denied.isError, denied.text)
  assert.equal(stored('drafts.p5')!.legacyB, 2)
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['memo'] } })
  assert.ok((await mcp(writeOnly, 'check_data_integrity', {})).isError)
})

// ------------------------------------------------------------------------------------------------ doctor and CLI

test('doctor: data_integrity warns with counts per project; ok when everything matches', async () => {
  const report = await runDoctor({ app: h.app, only: ['data_integrity'], offline: true })
  const c = report.checks[0]
  assert.deepEqual([c.id, c.title, c.status], ['data_integrity', 'Data integrity', 'warn'])
  assert.match(c.message, /stored document versions? holds? data their schema does not describe: Security \(production\)/)
  assert.match(c.hint!, /Schema › Data check[\s\S]*separe-server api GET \/p\//)
  const p = (c.details as any).projects[0]
  assert.deepEqual([p.id, p.dataset, p.affected > 0, typeof p.kinds], [h.pid, 'production', true, 'object'])
  const before = stored('m1')!._rev
  await runDoctor({ app: h.app, only: ['data_integrity'], offline: true })
  assert.equal(stored('m1')!._rev, before, 'the check never writes')
})

test('CLI: separe-server api runs the check and the clean-up on the local data directory (TES-517: was separe data)', async () => {
  const CLI = resolve(import.meta.dirname, '../src/cli.ts')
  const run = (args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>((done) => execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'api', ...args, '--project', h.pid],
    { env: { ...process.env, SEPARE_DATA_DIR: h.dir, SEPARE_URL: '', NO_COLOR: '1' } }, (err, stdout, stderr) => done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  // One spawned run proves the wiring (the data directory, --project); the rest calls apiCli on this server's App, the
  // same code without a process start each (about a second).
  const local = async (args: string[]) => {
    const out: string[] = [], err: string[] = []
    const code = await apiCli([...args, '--project', h.pid], (l) => { out.push(l) }, { app: h.app, cwd: h.dir, error: (l) => { err.push(l) } })
    return { code, stdout: out.join('\n'), stderr: err.join('\n') }
  }
  const I = '/p/{project}/v1/data/integrity/production'
  const check = await run(['GET', I, '--query', 'type=memo'])
  assert.equal(check.code, 0, check.stderr + check.stdout)
  const report = JSON.parse(check.stdout)
  assert.deepEqual([report.type, report.affected, report.documents[0].id, report.documents[0].issues[0].kind], ['memo', 1, 'm1', 'unknown_field'])
  assert.equal(JSON.parse((await local(['GET', `${I}?type=author`])).stdout).affected, 0)
  const badKind = await local(['GET', I, '--query', 'kinds=typo'])
  assert.equal(badKind.code, 1)
  assert.match(badKind.stdout + badKind.stderr, /✖ [\s\S]*HTTP 400/)
  // clean: a dry run changes nothing; the route's own rules apply (kinds are required).
  const dry = await local(['POST', `${I}/clean`, '--data', '{"type":"memo","kinds":["unknown_field"],"dryRun":true}'])
  assert.equal(dry.code, 0, dry.stderr + dry.stdout)
  assert.deepEqual([JSON.parse(dry.stdout).dryRun, JSON.parse(dry.stdout).cleaned], [true, 1])
  assert.equal((await local(['POST', `${I}/clean`, '--data', '{"type":"memo"}'])).code, 1, 'kinds is required')
  const done = await local(['POST', `${I}/clean`, '--data', '{"type":"memo","kinds":["unknown_field"]}'])
  assert.equal(done.code, 0, done.stderr + done.stdout)
  assert.deepEqual([JSON.parse(done.stdout).dryRun, JSON.parse(done.stdout).cleaned], [false, 1])
  assert.equal(JSON.parse((await local(['GET', I, '--query', 'type=memo'])).stdout).affected, 0)
})

test('CLI: separe schema diff says what a change would leave in stored documents', async () => {
  const CLI = resolve(import.meta.dirname, '../src/cli.ts')
  const file = join(h.dir, 'next-schema.json')
  // The author type loses its only field with data (ada has a name).
  writeFileSync(file, JSON.stringify({ types: types(2).map((t) => (t.name === 'author' ? { ...t, fields: [{ name: 'bio', type: 'text' }] } : t)) }))
  const r = await new Promise<{ code: number; stdout: string; stderr: string }>((done) => execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'schema', 'diff', '--project', h.pid, '--schema', file],
    { env: { ...process.env, SEPARE_DATA_DIR: h.dir, SEPARE_TOKEN: '', NO_COLOR: '1' } }, (err, stdout, stderr) => done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })))
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /leaves data the schema does not describe in stored documents \(unknown_field 1\)/)
  assert.match(r.stderr, /Next: Nothing is removed by a schema change/)
  assert.equal(stored('ada')!.name, 'Ada')
})
