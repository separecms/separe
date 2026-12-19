// TES-876: an agent sets up a whole model in one step. upsert_type { types } (and PATCH /v1/projects/:pid/schema)
// checks several types together with the rest of the schema, so references among them resolve in any order; a dry run
// returns the changes and saves nothing; one invalid type rejects the whole call; schema:write is needed and a schema
// managed in code refuses the write. The hints say what to do: create the referenced type in the same call, write a
// rule as an object.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { checkSchema } from '../src/schema/meta.ts'
import { securityHarness } from './security-helpers.ts'

process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-0123456789abcdef-0123456789'
const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h

const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? ''
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { isError: !!r.json.result?.isError, data, text }
}
const err = (data: any) => data?.error ?? data
const typeNames = () => h.app.schemas.get(pid).def.types.filter((t) => !t.plugin && !t.module).map((t) => t.name).sort()

// The post comes first and points at the author and the category that follow it.
const POST = { name: 'post', type: 'document', fields: [
  { name: 'title', type: 'string', validation: { required: true } },
  { name: 'author', type: 'reference', to: [{ type: 'author' }] },
  { name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] },
] }
const AUTHOR = { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] }
const CATEGORY = { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string' }] }

test('hints: an unknown reference target says to create it in the same call; a rule that is not an object shows the object', () => {
  const ref = checkSchema({ types: [POST, AUTHOR] }).find((i) => i.code === 'unknown_reference_target')!
  assert.equal(ref.path, 'types[0].fields[2].of[0].to[0].type')
  assert.match(ref.hint!, /create the document type "category" in the same call \(upsert_type \{ types: \[\.\.\.\] \}/)
  assert.match(ref.hint!, /or create it first/)
  // A near miss keeps its "Did you mean" first.
  const near = checkSchema({ types: [AUTHOR, { name: 'post', type: 'document', fields: [{ name: 'by', type: 'reference', to: [{ type: 'athor' }] }] }] }).find((i) => i.code === 'unknown_reference_target')!
  assert.match(near.hint!, /^Did you mean "author"\?/)
  for (const validation of ['Rule => Rule.required()', true, ['required']]) {
    const rule = checkSchema({ types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation }] }] }).find((i) => i.code === 'invalid_rule')!
    assert.equal(rule.message, 'Rule must be an object')
    assert.match(rule.hint!, /\{ "required": true \}/)
    assert.match(rule.hint!, /Sanity rule functions .* are not supported/)
  }
  const unknown = checkSchema({ types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { requird: true } }] }] }).find((i) => i.code === 'unknown_rule')!
  assert.equal(unknown.path, 'types[0].fields[0].validation.requird')
  assert.match(unknown.hint!, /required, min, max/)
})

test('upsert_type { types }: forward references resolve, a dry run saves nothing, the save is one schema version', async () => {
  const writer = await h.token(['schema:write', 'content:read'])
  // One type at a time, in this order, fails: the post points at types that do not exist yet.
  const alone = await mcp(writer, 'upsert_type', { definition: POST, dryRun: true })
  assert.equal(alone.isError, true)
  assert.equal(err(alone.data).code, 'invalid_schema')
  assert.ok(err(alone.data).details.some((d: { code?: string; hint?: string }) => d.code === 'unknown_reference_target' && /in the same call/.test(d.hint ?? '')), alone.text)

  const before = h.app.schemas.get(pid).version
  const dry = await mcp(writer, 'upsert_type', { types: [POST, AUTHOR, CATEGORY], dryRun: true })
  assert.equal(dry.isError, false, dry.text)
  assert.equal(dry.data.saved, false)
  assert.deepEqual(dry.data.changes.filter((c: { kind: string }) => c.kind === 'type_added').map((c: { path: string }) => c.path).sort(), ['author', 'category', 'post'])
  assert.equal(h.app.schemas.get(pid).version, before, 'a dry run saves nothing')
  assert.deepEqual(typeNames(), [])

  const saved = await mcp(writer, 'upsert_type', { types: [POST, AUTHOR, CATEGORY] })
  assert.equal(saved.isError, false, saved.text)
  assert.equal(saved.data.saved, true)
  assert.equal(h.app.schemas.get(pid).version, before + 1, 'one save for all of them')
  assert.deepEqual(typeNames(), ['author', 'category', 'post'])

  // A later call replaces the listed types and keeps the others.
  const more = await mcp(writer, 'upsert_type', { types: [{ ...AUTHOR, fields: [...AUTHOR.fields, { name: 'bio', type: 'text' }] }, { name: 'tag', type: 'document', fields: [{ name: 'title', type: 'string' }] }] })
  assert.equal(more.isError, false, more.text)
  assert.deepEqual(typeNames(), ['author', 'category', 'post', 'tag'])
  assert.deepEqual(h.app.schemas.get(pid).get('author')!.fields.map((f) => f.name), ['name', 'bio'])

  // definition and types together, or neither, is a bad request.
  assert.equal(err((await mcp(writer, 'upsert_type', { definition: AUTHOR, types: [CATEGORY], dryRun: true })).data).code, 'bad_request')
  assert.equal(err((await mcp(writer, 'upsert_type', { dryRun: true })).data).code, 'bad_request')
  assert.equal(err((await mcp(writer, 'upsert_type', { types: [AUTHOR, AUTHOR], dryRun: true })).data).code, 'bad_request')
})

test('one invalid type rejects the whole call: nothing is saved', async () => {
  const writer = await h.token(['schema:write', 'content:read'])
  const before = h.app.schemas.get(pid).version
  const bad = { name: 'event', type: 'document', fields: [{ name: 'title', type: 'string', validation: 'Rule => Rule.required()' }] }
  const r = await mcp(writer, 'upsert_type', { types: [{ name: 'venue', type: 'document', fields: [{ name: 'name', type: 'string' }] }, bad] })
  assert.equal(r.isError, true)
  assert.equal(err(r.data).code, 'invalid_schema')
  const issue = err(r.data).details.find((d: { code?: string }) => d.code === 'invalid_rule')
  assert.match(issue.path, /fields\[0\]\.validation$/)
  assert.equal(h.app.schemas.get(pid).version, before)
  assert.ok(!typeNames().includes('venue'), 'the valid type of the call is not saved either')
})

test('PATCH /v1/projects/:pid/schema does the same over HTTP; schema:write is needed', async () => {
  const before = h.app.schemas.get(pid).version
  const types = [{ name: 'review', type: 'document', fields: [{ name: 'product', type: 'reference', to: [{ type: 'product' }] }] }, { name: 'product', type: 'document', fields: [{ name: 'title', type: 'string' }] }]
  const dry = await call('PATCH', `/v1/projects/${pid}/schema`, { body: { types, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.saved, false)
  assert.equal(h.app.schemas.get(pid).version, before)
  const ok = await call('PATCH', `/v1/projects/${pid}/schema`, { body: { types } })
  assert.equal(ok.status, 200, ok.text)
  assert.ok(typeNames().includes('review') && typeNames().includes('product') && typeNames().includes('post'), 'the other types are kept')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/schema`, { body: { definition: types[0] } })).status, 400)

  // Denials: a token without schema:write, and the tool is not even offered to it.
  const reader = await h.token(['content:read', 'content:write'])
  const denied = await call('PATCH', `/v1/projects/${pid}/schema`, { token: reader, body: { types, dryRun: true } })
  assert.equal(denied.status, 403, denied.text)
  const m = await mcp(reader, 'upsert_type', { types, dryRun: true })
  assert.equal(m.isError, true)
  assert.doesNotMatch(m.text, /"saved"/)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/schema`, { anonymous: true, body: { types } })).status, 401)
})

test('a schema managed in code refuses the write (409 schema_managed_in_code); a dry run previews it', async () => {
  const writer = await h.token(['schema:write', 'content:read'])
  // A deploy from code with takeover makes the code the owner.
  const current = h.app.schemas.get(pid).def.types.filter((t) => !t.plugin && !t.module)
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: current }, takeover: true } })).status, 200)
  assert.equal(h.app.schemas.owner(pid), 'code')
  const types = [{ name: 'speaker', type: 'document', fields: [{ name: 'talk', type: 'reference', to: [{ type: 'talk' }] }] }, { name: 'talk', type: 'document', fields: [{ name: 'title', type: 'string' }] }]
  const refused = await mcp(writer, 'upsert_type', { types })
  assert.equal(refused.isError, true)
  assert.equal(err(refused.data).code, 'schema_managed_in_code')
  assert.match(err(refused.data).hint, /separe schema deploy/)
  const http = await call('PATCH', `/v1/projects/${pid}/schema`, { token: writer, body: { types } })
  assert.equal(http.status, 409)
  assert.equal(http.json.error.code, 'schema_managed_in_code')
  const preview = await mcp(writer, 'upsert_type', { types, dryRun: true })
  assert.equal(preview.isError, false, preview.text)
  assert.equal(preview.data.saved, false)
  assert.equal(preview.data.warnings[0].code, 'schema_managed_in_code')
  assert.ok(!typeNames().includes('speaker'))
})
