// WS-S TES-217 R-01 (closes audit R-01): API tokens and user-level agent credentials read private document types (form
// submissions, personal data) only when their type scope names them (C15 `types.read`); admin tokens and session users are unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { readTarToMap } from '../src/dataops/tar.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const mcp = (token: string, method: string, params?: unknown) => h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await mcp(token, 'tools/call', { name, arguments: args })
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }, { name: 'cv', type: 'image' }] },
  { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'text', type: 'string' }] },
] } } })
const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#123456' } }).png().toBuffer()
const cvId: string = (await h.call('POST', `${P}/assets/images/production?private=1`, { raw: png })).json.document._id
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'lead1', _type: 'lead', email: 'jane@example.com', cv: { _type: 'image', asset: { _type: 'reference', _ref: cvId } } } },
  { create: { _id: 'note1', _type: 'note', text: 'internal note' } },
  { create: { _id: 'home', _type: 'page', title: 'Home' } },
] } })).status, 200)

const readToken = await h.token(['content:read'])

test('a content:read token without a grant reads no private type, on any path', async () => {
  const q = await h.call('POST', `${P}/data/query/production`, { token: readToken, body: { query: '{"leads": count(*[_type == "lead"]), "notes": count(*[_type == "note"]), "pages": count(*[_type == "page"])}', perspective: 'raw' } })
  assert.deepEqual(q.json.result, { leads: 0, notes: 0, pages: 1 })
  assert.deepEqual((await h.call('GET', `${P}/data/doc/production/lead1,note1`, { token: readToken })).json.documents, [])
  assert.equal((await h.call('GET', `${P}/data/info/production/lead1`, { token: readToken })).status, 404)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/lead1`, { token: readToken })).status, 404)
  // TES-697: the reader sees the type in the schema, so the refusal names the missing grant instead of "not found".
  const sub = await h.call('GET', `${P}/forms/production/lead/submissions`, { token: readToken })
  assert.equal(sub.status, 403, sub.text)
  assert.equal(sub.json.error.code, 'private_type_not_granted')
  assert.doesNotMatch(sub.text, /jane@example/)
  assert.deepEqual((await h.call('GET', `${P}/forms/production`, { token: readToken })).json.forms, [])
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${cvId}`, { token: readToken })).status, 404)
  // MCP: query, document, resources, inbox.
  assert.doesNotMatch((await tool(readToken, 'query', { query: '*[_type in ["lead", "note"]]', perspective: 'raw' })).text, /jane@example|internal note/)
  assert.ok((await tool(readToken, 'get_document', { id: 'lead1' })).error)
  assert.doesNotMatch(JSON.stringify((await mcp(readToken, 'resources/list')).json), /lead1|note1/)
  // TES-531: list_submissions names only the form types the caller can read; with none, the tool is not offered at all.
  const listed = (await mcp(readToken, 'tools/list')).json.result.tools as { name: string; description: string }[]
  assert.ok(!listed.some((t) => t.name === 'list_submissions' || /\blead: /.test(t.description)), 'no form type is named to this caller')
  assert.doesNotMatch(JSON.stringify((await mcp(readToken, 'tools/call', { name: 'list_submissions', arguments: { type: 'lead' } })).json), /jane@example/)
  // TES-531 (4): the schema is not personal data. A project reader sees private types' field definitions (as on GET
  // /schema and get_schema); anonymous readers of an exposed schema never do.
  assert.ok(((await h.call('GET', `${P}/schema.json`, { token: readToken })).json.types as { name: string }[]).some((t) => t.name === 'lead'))
  assert.match((await h.call('GET', `${P}/llms.txt`, { token: readToken })).text, /\blead\b/)
  // Export of the dataset.
  const res = await h.http.request(`http://cms.test/v1/projects/${h.pid}/export?dataset=production`, { headers: { authorization: `Bearer ${readToken}` } })
  const files = await readTarToMap((async function* () { yield new Uint8Array(await res.arrayBuffer()) })())
  assert.doesNotMatch(files.get('data.ndjson')!.toString(), /jane@example|internal note|private-image/)
})

test('TES-697: a developer token reads the form definition; its submissions answer 403 with the fix, anonymous callers still 404', async () => {
  const dev = await h.token(['content:read', 'schema:write'])
  const form = await h.call('GET', `/v1/projects/${h.pid}/forms/lead`, { token: dev })
  assert.equal(form.status, 200, form.text)
  assert.deepEqual(form.json.fields.map((f: { name: string }) => f.name), ['email', 'cv'])
  const sub = await h.call('GET', `${P}/forms/production/lead/submissions`, { token: dev })
  assert.equal(sub.status, 403, sub.text)
  assert.equal(sub.json.error.code, 'private_type_not_granted')
  assert.match(sub.json.error.hint, /"read": \["\*", "lead"\]/)
  assert.match(sub.json.error.hint, /tokens\/<id>/)
  assert.doesNotMatch(sub.text, /jane@example/)
  // MCP: get_form answers, the submissions stay closed.
  assert.equal((await tool(dev, 'get_form', { type: 'lead' })).error, false)
  assert.doesNotMatch(JSON.stringify((await mcp(dev, 'tools/call', { name: 'list_submissions', arguments: { type: 'lead' } })).json), /jane@example/)
  // With the grant: 200.
  const granted = await h.token(['content:read', 'content:private-fields', 'schema:write'], { types: { read: ['*', 'lead'] } }) // TES-865: submissions need content:private-fields
  assert.equal((await h.call('GET', `${P}/forms/production/lead/submissions`, { token: granted })).status, 200)
  assert.match((await tool(granted, 'list_submissions', { type: 'lead' })).text, /jane@example/)
  // Anonymous and write-only callers learn nothing new: the same answers as before.
  const anon = await h.call('GET', `${P}/forms/production/lead/submissions`, { anonymous: true })
  assert.notEqual(anon.status, 200)
  assert.notEqual(anon.json.error?.code, 'private_type_not_granted')
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/forms/lead`, { anonymous: true })).json.error?.code === 'private_type_not_granted', false)
  const writeOnly = await h.token(['content:create'], { types: { write: ['lead'] } })
  const w = await h.call('GET', `${P}/forms/production/lead/submissions`, { token: writeOnly })
  assert.notEqual(w.status, 200)
  assert.notEqual(w.json.error?.code, 'private_type_not_granted')
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/forms/lead`, { token: writeOnly })).status, 403)
})

test('types.read grants exactly the named private types (read: null = all)', async () => {
  const leads = await h.token(['content:read', 'content:private-fields'], { types: { read: ['*', 'lead'] } }) // TES-865: a form type also needs content:private-fields
  const q = await h.call('POST', `${P}/data/query/production`, { token: leads, body: { query: '{"leads": count(*[_type == "lead"]), "notes": count(*[_type == "note"])}' } })
  assert.deepEqual(q.json.result, { leads: 1, notes: 0 })
  assert.equal((await h.call('GET', `${P}/forms/production/lead/submissions`, { token: leads })).status, 200)
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${cvId}`, { token: leads })).status, 200)
  assert.match((await tool(leads, 'get_document', { id: 'lead1' })).text, /jane@example/)
  const leadTools = (await mcp(leads, 'tools/list')).json.result.tools as { name: string; description: string }[]
  assert.match(leadTools.find((t) => t.name === 'list_submissions')!.description, /lead: /, 'a granted form type is named')
  assert.match((await tool(leads, 'list_submissions', { type: 'lead' })).text, /jane@example/)
  const all = await h.token(['content:read', 'content:private-fields'], { types: { read: null } })
  assert.deepEqual((await h.call('POST', `${P}/data/query/production`, { token: all, body: { query: '{"leads": count(*[_type == "lead"]), "notes": count(*[_type == "note"])}' } })).json.result, { leads: 1, notes: 1 })
  // Grants are validated: only types of the schema, in the { read, write } shape.
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:read'], types: { read: ['*', 'nope'] } } })).status, 400)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:read'], types: { read: 'lead' } } })).status, 400)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', permissions: ['content:read'], types: ['lead'] } })).status, 400)
})

test('grants can be changed later in the Studio (not by agents); revoking takes effect at once', async () => {
  const created = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'later', permissions: ['content:read', 'content:private-fields'] } })
  const { secret, token } = created.json
  const count = async () => (await h.call('POST', `${P}/data/query/production`, { token: secret, body: { query: 'count(*[_type == "lead"])' } })).json.result
  assert.equal(await count(), 0)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/tokens/${token.id}`, { body: { types: { read: ['*', 'lead'] } } })).status, 200)
  assert.equal(await count(), 1)
  assert.deepEqual(h.app.admin.tokens(h.pid).find((t) => t.id === token.id)!.types, { read: ['*', 'lead'], write: null })
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/tokens/${token.id}`, { body: { types: { read: ['*'] } } })).status, 200)
  assert.equal(await count(), 0)
  // Tokens are Studio only: an admin agent has no update_token tool, and the route refuses its token.
  const admin = await h.token(['admin'])
  const viaMcp = await mcp(admin, 'tools/call', { name: 'update_token', arguments: { id: token.id, types: { read: ['*', 'note'] } } })
  assert.equal(viaMcp.json.error?.data?.code, 'unknown_tool', viaMcp.text)
  const viaHttp = await h.call('PATCH', `/v1/projects/${h.pid}/tokens/${token.id}`, { token: admin, body: { types: { read: ['*', 'note'] } } })
  assert.equal(viaHttp.status, 403, viaHttp.text)
  assert.equal(viaHttp.json.error.code, 'studio_only')
  assert.match(viaHttp.json.error.details.url, /\/settings\/api\/tokens$/)
  const notes = async () => (await h.call('POST', `${P}/data/query/production`, { token: secret, body: { query: 'count(*[_type == "note"])' } })).json.result
  assert.equal(await notes(), 0)
  // The person in the Studio grants it.
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/tokens/${token.id}`, { body: { types: { read: ['*', 'note'] } } })).status, 200)
  assert.equal(await notes(), 1)
})

test('admin tokens and session users keep their access', async () => {
  const admin = await h.token(['admin'])
  assert.equal((await h.call('POST', `${P}/data/query/production`, { token: admin, body: { query: 'count(*[_type in ["lead", "note"]])' } })).json.result, 2)
  // TES-865: a viewer reads the private note but not the form's submissions (they need content:private-fields).
  const viewer = await h.member('viewer@sec.test', 'viewer')
  assert.equal((await h.call('POST', `${P}/data/query/production`, { cookie: viewer.cookie, csrf: viewer.csrf, body: { query: 'count(*[_type in ["lead", "note"]])' } })).json.result, 1)
})

test('user-level agent tokens read private types only when granted', async () => {
  // Without admin in its permissions (an unlimited credential of an admin user carries admin, which reads everything).
  const pat = await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'my agent', projects: [h.pid], permissions: ['content:read', 'content:write'] } })
  assert.equal(pat.status, 201, pat.text)
  assert.doesNotMatch((await tool(pat.json.secret, 'query', { query: '*[_type == "lead"]', project: h.pid })).text, /jane@example/)
  const granted = await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'inbox agent', projects: [h.pid], permissions: ['content:read', 'content:private-fields'], types: { read: ['*', 'lead'] } } })
  assert.match((await tool(granted.json.secret, 'query', { query: '*[_type == "lead"]{email}', project: h.pid })).text, /jane@example/)
})
