// 0.17: one schema owner per project. "code" (after the first deploy; TES-468: new projects start "live"): the schema and the Structure come from `separe schema
// deploy` (POST /schema/deploy) and every live write path answers 409 schema_managed_in_code. "live": an admin took the
// schema over; a deploy then needs `takeover`. Removing a field that still holds data is reported, never silent.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-0123456789abcdef-0123456789'
const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h

const POST = { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'subtitle', type: 'string' }] }
const schema = (types: unknown[] = [POST]) => ({ schema: { types } })
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? ''
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { isError: !!r.json.result?.isError, data }
}
const toolNames = async (token: string) => ((await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]).map((t) => t.name)

test('the owner is readable everywhere, set on the project view; a new project is "live" until its first deploy', async () => {
  // TES-468: the setup's project starts editable in the Studio; the first deploy from code makes it "code".
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/owner`)).json.owner, 'live')
  const first = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: schema([]) })
  assert.equal(first.status, 200, first.text)
  assert.equal(first.json.firstDeploy, true)
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/owner`)).json.owner, 'code')
  assert.equal((await call('GET', `/v1/projects/${pid}`)).json.project.settings.schemaOwner, 'code')
  assert.equal((await call('GET', `/v1/projects/${pid}/schema`)).json.owner, 'code')
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/owner`, { anonymous: true })).status, 401)
  // It changes only through its own route.
  const patch = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { schemaOwner: 'live' } } })
  assert.equal(patch.status, 400)
  assert.match(patch.json.error.hint, /schema\/owner/)
})

test('a deploy from code saves the schema and the Structure with one schema:write token', async () => {
  const ci = await h.token(['schema:write'])
  const dry = await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: ci, body: { ...schema(), dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.saved, false)
  assert.equal(dry.json.owner, 'code')
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: ci, body: { ...schema(), structure: { items: [{ kind: 'type', type: 'post', title: 'Posts' }] } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.saved, true)
  assert.equal(r.json.structure.saved, true)
  assert.equal((await call('GET', `/v1/projects/${pid}/structure`)).json.source, 'custom')
  // An invalid Structure is reported, not thrown (the schema part stands).
  const bad = await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: ci, body: { ...schema(), structure: { items: [{ kind: 'type', type: 'nope' }] } } })
  assert.equal(bad.status, 200)
  assert.match(bad.json.structure.error, /problem/)
  // null resets to the default Structure.
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: ci, body: { ...schema(), structure: null } })).json.structure.source, 'default')
  // Denials: read-only tokens and anonymous callers cannot deploy.
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: await h.token(['content:read']), body: schema() })).status, 403)
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { anonymous: true, body: schema() })).status, 401)
})

test('while the code owns the schema, every live write path answers 409 schema_managed_in_code', async () => {
  const writer = await h.token(['schema:write', 'admin'])
  const refused = [
    await call('PUT', `/v1/projects/${pid}/schema`, { body: schema() }),
    await call('PUT', `/v1/projects/${pid}/schema/types/page`, { body: { type: 'document', fields: [{ name: 'title', type: 'string' }] } }),
    await call('DELETE', `/v1/projects/${pid}/schema/types/post`),
    await call('POST', `/v1/projects/${pid}/forms`, { body: { title: 'Contact', fields: [{ name: 'email', type: 'email', required: true }] } }),
    await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: { items: [] } } }),
    await call('DELETE', `/v1/projects/${pid}/structure`),
    await call('POST', `/v1/projects/${pid}/migrate/rename-field`, { body: { type: 'post', from: 'subtitle', to: 'kicker', dryRun: true } }),
  ]
  for (const r of refused) {
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.code, 'schema_managed_in_code')
    assert.match(r.json.error.hint, /separe schema deploy/)
  }
  // TES-747: a dry run writes nothing: it answers the change with a schema_managed_in_code warning.
  const preview = await call('PUT', `/v1/projects/${pid}/schema?dryRun=true`, { body: schema() })
  assert.equal(preview.status, 200, preview.text)
  assert.equal(preview.json.saved, false)
  assert.equal(preview.json.warnings[0].code, 'schema_managed_in_code')
  for (const [name, args] of [['upsert_type', { definition: { name: 'page', type: 'document', fields: [{ name: 't', type: 'string' }] } }], ['call_api', { method: 'PUT', path: `/v1/projects/${pid}/schema`, body: schema(), confirm: true }],
    ['delete_type', { name: 'post', confirm: true }], ['update_structure', { structure: { items: [] } }]] as const) {
    const r = await mcp(writer, name, args as Record<string, unknown>)
    assert.equal(r.isError, true, name)
    assert.equal((r.data.error ?? r.data).code, 'schema_managed_in_code', `${name}: ${JSON.stringify(r.data)}`)
  }
  // get_schema tells agents who owns the schema.
  assert.match(String((await mcp(writer, 'get_schema')).data), /Schema owner: code/)
  assert.equal((await mcp(writer, 'get_schema', { format: 'full' })).data.owner, 'code')
})

test('taking the schema over: admins only, dry run first; then a deploy needs takeover', async () => {
  // Denials: schema:write is not enough, and set_schema_owner is not offered to non-admin tokens.
  const ci = await h.token(['schema:write'])
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { token: ci, body: { owner: 'live' } })).status, 403)
  assert.ok(!(await toolNames(ci)).includes('set_schema_owner'))
  const editor = await h.member('editor@owner.test', 'editor')
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { cookie: editor.cookie, csrf: editor.csrf, body: { owner: 'live' } })).status, 403)
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'nobody' } })).status, 400)

  const dry = await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live', dryRun: true } })
  assert.deepEqual([dry.json.from, dry.json.owner, dry.json.changed, dry.json.saved], ['code', 'live', true, false])
  assert.deepEqual(dry.json.types, ['post'])
  assert.equal(h.app.schemas.owner(pid), 'code')
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).json.saved, true)
  assert.equal(h.app.schemas.owner(pid), 'live')

  // Live: edits work over HTTP and MCP.
  const live = await call('PUT', `/v1/projects/${pid}/schema/types/page`, { body: { type: 'document', fields: [{ name: 'title', type: 'string' }] } })
  assert.equal(live.status, 200, live.text)
  assert.equal(live.json.owner, 'live')
  const admin = await h.token(['admin'])
  assert.ok((await toolNames(admin)).includes('set_schema_owner'))
  assert.equal((await mcp(admin, 'upsert_type', { definition: { name: 'note', type: 'document', fields: [{ name: 'text', type: 'text' }] } })).isError, false)

  // A deploy from code would drop the live types: its dry run shows that, the real one needs takeover.
  const plan = await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: ci, body: { ...schema(), dryRun: true } })
  assert.equal(plan.status, 200)
  assert.equal(plan.json.owner, 'live')
  assert.ok(plan.json.changes.some((c: any) => c.kind === 'type_removed' && c.path === 'page'))
  const blocked = await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: ci, body: schema() })
  assert.equal(blocked.status, 409)
  assert.equal(blocked.json.error.code, 'schema_managed_live')
  assert.match(blocked.json.error.hint, /schema pull/)
  const taken = await call('POST', `/v1/projects/${pid}/schema/deploy`, { token: ci, body: { ...schema(), takeover: true, force: true } })
  assert.equal(taken.status, 200, taken.text)
  assert.equal(taken.json.owner, 'code')
  assert.equal(h.app.schemas.owner(pid), 'code')
})

test('TES-468: a new project starts "live"; its first deploy takes it over without takeover, a modeled one needs takeover', async () => {
  const fresh = await call('POST', '/v1/projects', { body: { name: 'Owner default' } })
  assert.equal(fresh.status, 201, fresh.text)
  const np = fresh.json.project.id
  assert.equal((await call('GET', `/v1/projects/${np}/schema/owner`)).json.owner, 'live')
  // Editable in the Studio right away.
  assert.equal((await call('PUT', `/v1/projects/${np}/schema/types/post?dryRun=true`, { body: POST })).status, 200)
  // A website deploys its schema: no takeover needed, and the code owns it from then on.
  const dry = await call('POST', `/v1/projects/${np}/schema/deploy`, { body: { ...schema(), dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.firstDeploy, true)
  const first = await call('POST', `/v1/projects/${np}/schema/deploy`, { body: schema() })
  assert.equal(first.status, 200, first.text)
  assert.equal(first.json.saved, true)
  assert.equal(first.json.owner, 'code')
  assert.equal((await call('PUT', `/v1/projects/${np}/schema/types/post`, { body: POST })).json?.error?.code, 'schema_managed_in_code')
  // A new project someone modeled live is protected: the deploy needs takeover.
  const other = (await call('POST', '/v1/projects', { body: { name: 'Modeled live' } })).json.project.id
  assert.equal((await call('PUT', `/v1/projects/${other}/schema/types/post`, { body: POST })).status, 200)
  const refused = await call('POST', `/v1/projects/${other}/schema/deploy`, { body: schema([{ ...POST, fields: [POST.fields[0]] }]) })
  assert.equal(refused.status, 409)
  assert.equal(refused.json.error.code, 'schema_managed_live')
  assert.equal((await call('POST', `/v1/projects/${other}/schema/deploy`, { body: { ...schema(), dryRun: true } })).json.firstDeploy, undefined)
  // Denied: a member without schema:write cannot deploy into a fresh project either.
  const third = (await call('POST', '/v1/projects', { body: { name: 'Fresh, denied' } })).json.project.id
  const reader = await h.token(['content:read'], {}, third)
  assert.equal((await call('POST', `/v1/projects/${third}/schema/deploy`, { token: reader, body: schema() })).status, 403)
})

test('removing a field that still holds values is reported (fields_removed_with_data), not silent', async () => {
  const ctx = { project: h.app.project(pid), ds: h.app.dataset(h.app.project(pid)), access: (await import('../src/auth/permissions.ts')).resolveAccess({ kind: 'user', user: h.app.admin.userByEmail('owner@sec.test')! }, pid, () => 'owner') }
  await h.app.content.actions(ctx as never, [{ actionType: 'create', type: 'post', id: 'p1', attributes: { title: 'Hi', subtitle: 'Kept' } }, { actionType: 'publish', id: 'p1' }] as never)
  const plan = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { ...schema([{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }]), dryRun: true } })
  const w = plan.json.warnings.find((x: any) => x.code === 'fields_removed_with_data')
  assert.ok(w, JSON.stringify(plan.json))
  assert.deepEqual(w.paths, ['post.subtitle'])
  assert.match(w.message, /post\.subtitle \(1\)/)
  // An empty field goes without a note.
  const withEmpty = { name: 'post', type: 'document', fields: [...POST.fields, { name: 'empty', type: 'string' }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: schema([withEmpty]) })).json.saved, true)
  const quiet = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { ...schema([POST]), dryRun: true } })
  assert.ok(quiet.json.changes.some((c: any) => c.kind === 'field_removed' && c.path === 'post.empty'))
  assert.ok(!quiet.json.warnings.some((x: any) => x.code === 'fields_removed_with_data'))
})

test('the schema as code: GET /schema/code (content:read), one type with ?type', async () => {
  const all = await call('GET', `/v1/projects/${pid}/schema/code`)
  assert.equal(all.status, 200)
  assert.match(all.text, /export default defineSchema\(\[/)
  assert.match(all.text, /name: 'post'/)
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/code?type=nope`)).status, 404)
  assert.equal((await call('GET', `/v1/projects/${pid}/schema/code`, { anonymous: true })).status, 401)
})
