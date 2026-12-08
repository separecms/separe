// TES-686: schema check issues an agent hits most when it creates a type carry a stable `code` and a `hint` next to
// `path` and `message`: an invalid or reserved name, a duplicate, an unknown field type (with the closest one for a near
// miss), a bad singleton value, a reference without `to` or with an unknown type, an array without `of`. Over HTTP and
// MCP they arrive in the 422 invalid_schema details unchanged.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema } from '../src/schema/meta.ts'
import { closestName } from '../src/schema/fields/check.ts'
import { securityHarness } from './security-helpers.ts'

process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-0123456789abcdef-0123456789'
const h = await securityHarness()
after(() => h.cleanup())

const AUTHOR = { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] }
const issuesOf = (type: unknown, others: unknown[] = [AUTHOR]) => checkSchema({ types: [...others, type] })
const one = (type: unknown, code: string) => {
  const found = issuesOf(type).filter((i) => i.code === code)
  assert.equal(found.length, 1, `${code}: ${JSON.stringify(issuesOf(type))}`)
  assert.ok(found[0].hint, `${code} has a hint`)
  return found[0]
}

test('names: invalid, reserved and duplicate names have a code and a hint with a name that fits', () => {
  assert.match(one({ name: 'Blog-Post', type: 'document', fields: [] }, 'invalid_type_name').hint!, /"blogPost"/)
  assert.equal(one({ name: 'separeThing', type: 'document', fields: [] }, 'reserved_type_name').path, 'types[1].name')
  assert.equal(one({ name: 'constructor', type: 'document', fields: [] }, 'reserved_type_name').path, 'types[1].name')
  assert.match(one({ name: 'post', type: 'document', fields: [{ name: 'published-at', type: 'datetime' }] }, 'invalid_field_name').hint!, /"publishedAt"/)
  one({ name: 'post', type: 'document', fields: [{ name: 'toString', type: 'string' }] }, 'reserved_field_name')
  const dup = one({ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'title', type: 'text' }] }, 'duplicate_field_name')
  assert.equal(dup.path, 'types[1].fields[1].name')
  assert.equal(checkSchema({ types: [AUTHOR, AUTHOR] }).find((i) => i.code === 'duplicate_type_name')?.path, 'types[1].name')
})

test('an unknown field type: the closest type for a near miss, the field types tool otherwise, a reference for a document type', () => {
  const near = one({ name: 'post', type: 'document', fields: [{ name: 'title', type: 'strng' }] }, 'unknown_field_type')
  assert.equal(near.path, 'types[1].fields[0].type')
  assert.match(near.hint!, /Did you mean "string"\?/)
  assert.match(near.hint!, /get_schema \{ format: "field-types" \}/)
  assert.match(near.message, /Unknown field type "strng"/, 'the message stays as it was')
  assert.doesNotMatch(one({ name: 'post', type: 'document', fields: [{ name: 'x', type: 'wibblewobble' }] }, 'unknown_field_type').hint!, /Did you mean/)
  assert.match(one({ name: 'post', type: 'document', fields: [{ name: 'by', type: 'author' }] }, 'unknown_field_type').hint!, /"type": "reference", "to": \[\{ "type": "author" \}\]/)
  assert.equal(closestName('Datetime', ['date', 'datetime']), 'datetime')
  assert.equal(closestName('bolean', ['boolean', 'block']), 'boolean')
  assert.equal(closestName('xyz', ['url', 'date']), undefined)
})

test('singletons, references and arrays', () => {
  assert.match(one({ name: 'settings', type: 'document', singleton: 'yes', fields: [] }, 'invalid_singleton').hint!, /"perSite"/)
  const noTo = one({ name: 'post', type: 'document', fields: [{ name: 'by', type: 'reference' }] }, 'reference_missing_to')
  assert.equal(noTo.path, 'types[1].fields[0].to')
  assert.match(noTo.hint!, /author/)
  const unknown = one({ name: 'post', type: 'document', fields: [{ name: 'by', type: 'reference', to: [{ type: 'athor' }] }] }, 'unknown_reference_target')
  assert.equal(unknown.path, 'types[1].fields[0].to[0].type')
  assert.match(unknown.hint!, /Did you mean "author"\?/)
  // In an array of references too.
  one({ name: 'post', type: 'document', fields: [{ name: 'by', type: 'array', of: [{ type: 'reference', to: [{ type: 'athor' }] }] }] }, 'unknown_reference_target')
  assert.match(one({ name: 'post', type: 'document', fields: [{ name: 'tags', type: 'array' }] }, 'array_missing_of').hint!, /"of": \[\{ "type": "string" \}\]/)
  // Issues without a code yet keep path and message only.
  const plain = issuesOf({ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', width: 'huge' }] })
  assert.equal(plain.length, 1)
  assert.equal(plain[0].code, undefined)
})

test('over HTTP and MCP the 422 invalid_schema details carry the code and the hint', async () => {
  const { call, pid } = h
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const bad = { name: 'post', type: 'document', fields: [{ name: 'title', type: 'strng' }] }
  const r = await call('PUT', `/v1/projects/${pid}/schema/types/post?dryRun=true`, { body: bad })
  assert.equal(r.status, 422, r.text)
  assert.equal(r.json.error.code, 'invalid_schema')
  const issue = r.json.error.details.find((d: { code?: string }) => d.code === 'unknown_field_type')
  assert.equal(issue.path, 'types[0].fields[0].type')
  assert.match(issue.hint, /Did you mean "string"/)
  const writer = await h.token(['schema:write', 'content:read'])
  const m = await call('POST', '/mcp?toolsets=all', { token: writer, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upsert_type', arguments: { definition: bad, dryRun: true } } } })
  assert.equal(m.json.result.isError, true)
  assert.match(m.json.result.content[0].text, /unknown_field_type/)
  assert.match(m.json.result.content[0].text, /Did you mean \\?"string\\?"/)
})

test('TES-686: removing singleton is a change (singleton_disabled), so a kind change back to a collection saves', async () => {
  const { diffSchemas } = await import('../src/schema/diff.ts')
  const type = (singleton?: true) => ({ types: [{ name: 'footer', type: 'document' as const, ...(singleton ? { singleton } : {}), fields: [{ name: 'title', type: 'string' as const }] }] })
  const kinds = (a: unknown, b: unknown) => (diffSchemas as (x: unknown, y: unknown) => { kind: string; breaking: boolean }[])(a, b).map((c) => `${c.kind}:${c.breaking}`)
  assert.deepEqual(kinds(type(true), type()), ['singleton_disabled:false'])
  assert.deepEqual(kinds(type(), type(true)), ['singleton_enabled:true'])
})

test('TES-720: a change of only ai, translationSync or profile on a type is a change (type_metadata_changed), so it saves', async () => {
  const { diffSchemas } = await import('../src/schema/diff.ts')
  const type = (extra: Record<string, unknown> = {}) => ({ types: [{ name: 'post', type: 'document' as const, ...extra, fields: [{ name: 'title', type: 'string' as const }] }] })
  const kinds = (a: unknown, b: unknown) => (diffSchemas as (x: unknown, y: unknown) => { kind: string; breaking: boolean }[])(a, b).map((c) => `${c.kind}:${c.breaking}`)
  for (const extra of [{ ai: { requireHumanReview: true } }, { translationSync: true }, { profile: true }]) {
    assert.deepEqual(kinds(type(), type(extra)), ['type_metadata_changed:false'], JSON.stringify(extra))
    assert.deepEqual(kinds(type(extra), type(extra)), [])
  }
})
