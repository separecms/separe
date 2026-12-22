// 0.121 (workstream B): the schema and site-structure surface as agents and developers use it: the compact digest of
// a large schema keeps every type with its fields, get_schema reads the saved versions, json-schema of one type carries
// only what it reaches, add_field_member answers without the whole type, PATCH …/i18n takes the keys alone and says
// what to send, and set_type_locked asks for confirmation only when it unlocks.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { schemaDigest, instructionsDigest, INSTRUCTIONS_DIGEST_MAX } from '../src/schema/digest.ts'
import { DEMO_SCHEMA } from '../src/cli/seed.ts'
import { setInstanceModules } from '../src/modules.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { expandSchema } from '../src/schema/fields/expand.ts'
import { needsConfirm, parseCall } from '../src/mcp/api.ts'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { call, pid } = h
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result.content[0].text as string
  let data: any = text
  try { data = JSON.parse(text) } catch { /* a text answer (the compact digest) */ }
  return { isError: r.json.result.isError === true, data }
}

/** A schema far over the instructions' budget: 30 document types with long descriptions, and plugin types. */
function bigSchema(): SchemaDefinition {
  const types: TypeDef[] = []
  for (let i = 0; i < 30; i++) {
    types.push({ name: `type${i}`, type: 'document', title: `Type ${i}`, description: 'A long description of what this type holds and how editors use it. '.repeat(2),
      fields: [{ name: 'title', type: 'string', validation: { required: true }, description: 'The title as readers see it in lists and on the page' },
        { name: 'slug', type: 'slug', options: { source: 'title' } }, { name: 'author', type: 'reference', to: [{ type: 'type0' }] },
        { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'tags', type: 'array', of: [{ type: 'string' }] }] } as TypeDef)
  }
  types.push({ name: 'seoBox', type: 'object', plugin: 'seo', fields: [{ name: 'metaTitle', type: 'string' }] } as TypeDef)
  return { types }
}

test('the compact digest of a schema over its budget lists every type with its fields; a larger budget has more detail', () => {
  const idx = new SchemaIndex(expandSchema(bigSchema()))
  const ctx = { dataset: 'production', locales: ['en'], defaultLocale: 'en' }
  const short = schemaDigest(idx, ctx)
  assert.doesNotMatch(short, /schema too large/)
  for (let i = 0; i < 30; i++) assert.match(short, new RegExp(`^- type${i}\\b.*: title`, 'm'), `type${i} is listed with its fields`)
  assert.match(short, /Plugin types \(get_schema \{ type \} for their fields\): seo: seoBox/)
  assert.doesNotMatch(short, /A long description/, 'descriptions are the first thing to go')
  const full = schemaDigest(idx, ctx, 20000)
  assert.match(full, /A long description/)
  assert.match(full, /author:ref→type0|author:→type0|author:reference/)
  // A tiny budget still names every type.
  const names = schemaDigest(idx, ctx, 10)
  for (let i = 0; i < 30; i++) assert.match(names, new RegExp(`\\btype${i}\\b`))
})

test('json-schema of one type carries only the definitions it reaches', () => {
  const def: SchemaDefinition = { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }, { name: 'cta', type: 'cta' }] },
    { name: 'cta', type: 'object', fields: [{ name: 'label', type: 'string' }] },
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'bio', type: 'array', of: [{ type: 'block' }] }] },
  ] } as SchemaDefinition
  const one = schemaJsonSchema(def, { locales: ['en'], type: 'post' }) as { $defs: Record<string, unknown> }
  assert.deepEqual(Object.keys(one.$defs).sort(), ['cta', 'post', 'separe.image', 'separe.reference'])
  const all = schemaJsonSchema(def, { locales: ['en'] }) as { $defs: Record<string, unknown> }
  assert.ok(all.$defs.author && all.$defs['separe.block'], 'the whole schema keeps every definition')
})

test('get_schema: the compact digest, the saved versions; add_field_member answers without the type definition', async () => {
  const admin = await h.token(['content:read', 'content:write', 'schema:write', 'admin'])
  h.app.schemas.setOwner(pid, 'live')
  const page = { name: 'landing', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'sections', type: 'array', of: [{ type: 'hero' }] }] }
  const hero = { name: 'hero', type: 'object', fields: [{ name: 'heading', type: 'string' }] }
  const banner = { name: 'banner', type: 'object', fields: [{ name: 'text', type: 'string' }] }
  for (const definition of [hero, banner, page]) assert.equal((await mcp(admin, 'upsert_type', { definition })).isError, false)
  const compact = await mcp(admin, 'get_schema')
  assert.match(compact.data, /Schema owner: live/)
  assert.match(compact.data, /- landing\b.*sections/)
  const versions = await mcp(admin, 'get_schema', { format: 'versions' })
  assert.ok(Array.isArray(versions.data) && versions.data[0].version >= 3, JSON.stringify(versions.data).slice(0, 200))
  assert.ok(versions.data[0].changes.some((c: { path: string }) => c.path === 'landing'))
  const dry = await mcp(admin, 'add_field_member', { type: 'landing', field: 'sections', member: 'banner', dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.equal(dry.data.definition, undefined)
  assert.deepEqual(dry.data.changes.map((c: { path: string }) => c.path), ['landing.sections[banner]'])
  // The tools that only forwarded to one route are gone: the whole schema is call_api PUT …/schema (with confirm).
  const names = ((await call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]).map((t) => t.name)
  for (const gone of ['replace_schema', 'propose_type', 'list_schema_versions', 'move_term', 'delete_dictionary_entries', 'preview_computed_field', 'generate_query_types']) assert.ok(!names.includes(gone), gone)
  // Their routes through call_api: the previews are reads for the agent policy, the whole schema needs confirm.
  assert.equal(parseCall({ method: 'POST', path: `/v1/projects/${pid}/schema/types/landing/computed-preview` }).readOnly, true)
  assert.equal(parseCall({ method: 'POST', path: `/v1/projects/${pid}/schema/typescript/queries` }).readOnly, true)
  assert.equal(needsConfirm(parseCall({ method: 'PUT', path: `/v1/projects/${pid}/schema` })), true)
  // Reading the schema needs no schema:write; changing it does.
  const reader = await h.token(['content:read'])
  assert.equal((await mcp(reader, 'get_schema', { format: 'versions' })).isError, false)
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/types/landing`, { token: reader, body: page })).status, 403)
})

test('PATCH …/i18n takes { i18n } or the keys alone; an empty body and a partial object say what to send; admins only', async () => {
  const p = `/v1/projects/${pid}/i18n`
  const bare = await call('PATCH', p, { body: { fallbacks: { en: [] }, dryRun: true } })
  assert.equal(bare.status, 200, bare.text)
  assert.equal(bare.json.dryRun, true)
  const wrapped = await call('PATCH', p, { body: { i18n: { frontPage: null }, dryRun: true } })
  assert.equal(wrapped.status, 200, wrapped.text)
  const empty = await call('PATCH', p, { body: { dryRun: true } })
  assert.equal(empty.status, 400)
  assert.match(empty.json.error.hint, /Keys you leave out stay/)
  const partial = await call('PATCH', p, { body: { routing: { trailingSlash: 'always' }, dryRun: true } })
  assert.equal(partial.status, 422)
  assert.match(partial.json.error.hint, /^routing replaces the stored value: send it whole/)
  const editor = await h.token(['content:read', 'content:write', 'content:publish'])
  assert.equal((await call('PATCH', p, { token: editor, body: { fallbacks: {}, dryRun: true } })).status, 403)
  // The same through update_settings, as the section's value.
  const admin = await h.token(['content:read', 'admin'])
  const r = await mcp(admin, 'update_settings', { section: 'i18n', value: { fallbacks: { en: [] } }, dryRun: true })
  assert.equal(r.isError, false, JSON.stringify(r.data))
})

test('set_type_locked asks for confirmation when it unlocks, not for a call without locked or reset; update_structure without input has a hint', async () => {
  const admin = await h.token(['content:read', 'content:write', 'schema:write', 'admin'])
  h.app.schemas.setOwner(pid, 'live')
  await mcp(admin, 'upsert_type', { definition: { name: 'rule', type: 'document', fields: [{ name: 'title', type: 'string' }] } })
  const none = await mcp(admin, 'set_type_locked', { type: 'rule' })
  assert.equal(none.data.error.code, 'bad_request', JSON.stringify(none.data))
  assert.equal((await mcp(admin, 'set_type_locked', { type: 'rule', locked: true })).isError, false)
  assert.equal((await mcp(admin, 'set_type_locked', { type: 'rule', locked: false })).data.error.code, 'confirmation_required')
  assert.equal((await mcp(admin, 'set_type_locked', { type: 'rule', reset: true })).data.error.code, 'confirmation_required')
  assert.equal((await mcp(admin, 'set_type_locked', { type: 'rule', reset: true, confirm: true })).isError, false)
  const st = await mcp(admin, 'update_structure', {})
  assert.equal(st.data.error.code, 'bad_request')
  assert.match(st.data.error.hint, /get_structure/)
})

// ---------------------------------------------------------------- round 2 (the surface audit's work orders for B)

test('SIZE-1: the instructions carry a short digest (the demo, and a schema far over the budget); get_schema the full one', () => {
  for (const def of [DEMO_SCHEMA, bigSchema()]) {
    const idx = new SchemaIndex(expandSchema(def))
    const short = instructionsDigest(idx, { dataset: 'production', locales: ['en', 'de'], defaultLocale: 'en' })
    assert.ok(short.length <= INSTRUCTIONS_DIGEST_MAX, `${short.length} characters`)
    assert.match(short, /get_schema \(compact\) has every type/)
    assert.match(short, /drafts/)
  }
  const demo = instructionsDigest(new SchemaIndex(expandSchema(DEMO_SCHEMA)), { dataset: 'production', locales: ['en'], defaultLocale: 'en' })
  assert.match(demo, /\bpost \[doc-i18n\]/)
  assert.match(demo, /\bpage \[tree\]/)
})

test('get_translation_status: the overview without arguments, a paged matrix with type', async () => {
  const admin = await h.token(['content:read', 'content:write', 'schema:write', 'admin'])
  h.app.schemas.setOwner(pid, 'live')
  await mcp(admin, 'upsert_type', { definition: { name: 'story', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }] } })
  const docs = Array.from({ length: 3 }, (_, i) => ({ actionType: 'sanity.action.document.create', publishedId: `story-${i}`, attributes: { _type: 'story', title: `Story ${i}` } }))
  assert.equal((await mcp(admin, 'run_document_actions', { actions: docs })).isError, false)
  const off = await mcp(admin, 'get_translation_status')
  assert.deepEqual(off.data.documentI18nTypes, ['story'])
  assert.equal(off.data.workflow, undefined, 'the translation module is off by default here')
  setInstanceModules(h.app, { translation: true })
  try { assert.ok((await mcp(admin, 'get_translation_status')).data.workflow?.settings, 'with the module: the workflow overview') } finally { setInstanceModules(h.app, { translation: null }) }
  const page = await mcp(admin, 'get_translation_status', { type: 'story', pageSize: 2 })
  assert.equal(page.data.groups.length, 2)
  assert.deepEqual([page.data.total, page.data.pages], [3, 2])
  const tools = ((await call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as { name: string }[]).map((t) => t.name)
  for (const gone of ['get_translation_overview', 'list_sites', 'create_translation', 'upsert_redirect', 'delete_redirects', 'import_redirects']) assert.ok(!tools.includes(gone), gone)
})

test('merge_terms under ai.requireHumanReview: the dry run reports the plan and the review; the call answers 409 with the way to a person', async () => {
  h.app.schemas.setOwner(pid, 'live')
  const owner = (p: string, body: unknown) => call('POST', p, { body })
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/types/label`, { body: { type: 'document', taxonomy: {}, fields: [] } })).status, 200)
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/types/note`, { body: { type: 'document', ai: { requireHumanReview: true }, fields: [{ name: 'title', type: 'string' }, { name: 'label', type: 'reference', to: [{ type: 'label' }] }] } })).status, 200)
  const A = `/p/${pid}/v1/data/actions/production`
  const ok = await owner(A, { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'label-a', attributes: { _type: 'label', title: 'A' } }, { actionType: 'sanity.action.document.publish', publishedId: 'label-a' },
    { actionType: 'sanity.action.document.create', publishedId: 'label-b', attributes: { _type: 'label', title: 'B' } }, { actionType: 'sanity.action.document.publish', publishedId: 'label-b' },
    { actionType: 'sanity.action.document.create', publishedId: 'note-1', attributes: { _type: 'note', title: 'One', label: { _type: 'reference', _ref: 'label-a' } } }, { actionType: 'sanity.action.document.publish', publishedId: 'note-1' },
  ] })
  assert.equal(ok.status, 200, ok.text)
  const agent = await h.token(['content:read', 'content:write', 'content:publish'])
  const dry = await mcp(agent, 'merge_terms', { source: 'label-a', target: 'label-b', dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.deepEqual(dry.data.humanReview.documents, ['note-1'])
  assert.ok(dry.data.rewritten.includes('note-1') && dry.data.deleted.includes('label-a'))
  const real = await mcp(agent, 'merge_terms', { source: 'label-a', target: 'label-b' })
  assert.equal(real.data.error.code, 'human_review_required')
  assert.match(real.data.error.hint, /waits in the Inbox/)
  assert.ok(h.app.store.load(h.app.dataset(h.app.project(pid))).get('label-a'), 'nothing written')
  // A person merges (the rule is about AI-written content).
  assert.equal((await owner(`/p/${pid}/v1/taxonomies/production/label/merge`, { source: 'label-a', target: 'label-b' })).status, 200)
})

test('HTTP-2: one translation review route with the decision; call_api counts an accept as publishing', async () => {
  setInstanceModules(h.app, { translation: true })
  after(() => setInstanceModules(h.app, { translation: null }))
  const r = await call('POST', `/v1/projects/${pid}/translation/review`, { body: { decision: 'maybe', items: [{ jobId: 'x' }] } })
  assert.equal(r.status, 400)
  assert.match(r.json.error.hint, /"decision": "accept"/)
  assert.equal((await call('POST', `/v1/projects/${pid}/translation/review/accept`, { body: { items: [{ jobId: 'x' }] } })).status, 404)
  assert.equal(parseCall({ method: 'POST', path: `/v1/projects/${pid}/translation/review`, body: { decision: 'publish', items: [] } }).group, 'content.publish')
  assert.equal(parseCall({ method: 'POST', path: `/v1/projects/${pid}/translation/review`, body: { decision: 'accept', items: [] } }).group, 'content.write')
  assert.equal(parseCall({ method: 'POST', path: `/v1/projects/${pid}/translation/review`, body: { decision: 'reject', items: [] } }).group, 'content.write')
  const writer = await h.token(['content:read', 'content:write'])
  assert.equal((await call('POST', `/v1/projects/${pid}/translation/review`, { token: writer, body: { decision: 'accept', items: [{ jobId: 'x' }] } })).status, 403)
})
