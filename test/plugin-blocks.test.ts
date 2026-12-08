// 2026-11-22: custom blocks and sections from plugins, with the example plugin examples/plugins/blocks-kit.
// - Section picker metadata on a named object type (preview.image/description/category, presets) is inherited by every
//   member that lists it, on the server (meta-validation, page builder, llms.txt, typegen) and in the Studio model.
// - "Add to field": POST …/schema/types/:name/members and the MCP tool add_field_member, with a dry run, the schema
//   owner, idempotency and every denial (anonymous, read-only token, plugin type, unknown type/field, not an array).
// - Agents discover the types (digest marks plugin types and where they are used) and get exact validation paths.
// - The plugin is off (its types are absent) in a project where it is not enabled.
// - The Studio module registers the new extension point arrayItemPreviews; the website module renders with React.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { effectiveMember, isPageBuilderArray, pageBuilderLlms } from '../src/schema/pagebuilder.ts'
import { arrayFields, memberUsages, planAddMember } from '../src/schema/members.ts'
import { decideCall, floorReason } from '../src/ai/autonomy.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import * as model from '../admin/src/components/pagebuilder/inherit.ts'
import { arrayTargets } from '../admin/src/components/plugins/field-targets.ts'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'

const ROOT = resolve(import.meta.dirname, '..')
const kit = (await import('../examples/plugins/blocks-kit/index.js' as string)) as any
const blocksKit = kit.default

const dir = mkdtempSync(join(tmpdir(), 'separe-blocks-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-blocks'
await app.plugins.register([blocksKit])
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
async function call(method: string, path: string, opts: { body?: unknown; token?: string; noAuth?: boolean } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text }
}
const rpc = (token: string, name: string, args: Record<string, unknown> = {}) =>
  call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
const addMember = (type: string, body: Record<string, unknown>, opts: { token?: string; noAuth?: boolean } = {}) => call('POST', `/v1/projects/${pid}/schema/types/${type}/members`, { body, ...opts })

const SCHEMA = { types: [
  { name: 'page', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'sections', type: 'array', of: [{ type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string' }] }] },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] },
  ] },
] }

// ------------------------------------------------------------------------------------------------ pure helpers

test('a member that lists a named object type inherits its picker metadata; its own keys win', () => {
  const types = kit.schemaTypes as TypeDef[]
  const m = effectiveMember({ type: 'kitPricingTable' }, types)
  assert.equal(m.preview?.image, '/admin/plugins/blocks-kit/previews/pricing-cards.svg')
  assert.equal(m.preview?.category, 'Conversion')
  assert.deepEqual(m.presets?.map((p) => p.title), ['Three plans', 'One offer'])
  const own = effectiveMember({ type: 'kitPricingTable', preview: { category: 'Sales' }, presets: [] }, types)
  assert.equal(own.preview?.category, 'Sales', 'the member\'s own category wins')
  assert.equal(own.preview?.image, '/admin/plugins/blocks-kit/previews/pricing-cards.svg', 'the type fills the keys the member leaves out')
  assert.deepEqual(own.presets, [], 'presets as a whole: an empty list switches them off')
  const inline = { type: 'object', name: 'x', fields: [] }
  assert.equal(effectiveMember(inline, types), inline)
  assert.equal(isPageBuilderArray({ type: 'array', of: [{ type: 'kitPricingTable' }] }), false, 'without the types the member has no presentation')
  assert.equal(isPageBuilderArray({ type: 'array', of: [{ type: 'kitPricingTable' }] }, types), true)
  // The Studio mirrors it (components/pagebuilder/inherit.ts), and reads variants from the named type's fields.
  const schema = { types } as any
  const e = model.effectiveMember({ type: 'kitPricingTable' }, schema)
  assert.equal(e.preview?.category, 'Conversion')
  assert.equal(e.preview?.image, '/admin/plugins/blocks-kit/previews/pricing-cards.svg')
  assert.deepEqual(e.presets?.map((p: any) => p.title), ['Three plans', 'One offer'])
  assert.deepEqual(model.memberVariants({ type: 'kitPricingTable' }, schema).map((v: any) => v.value), ['cards', 'compact'])
  assert.deepEqual(model.memberVariants({ type: 'kitPricingTable' }), [], 'without the schema a named member has no fields')
  assert.equal(model.currentVariant({ type: 'kitPricingTable' }, {}, schema)?.value, 'cards', 'the field\'s initial value')
  assert.equal(model.currentVariant({ type: 'kitPricingTable' }, { variant: 'compact' }, schema)?.value, 'compact')
  assert.equal(model.usesPresentation({ type: 'kitPricingTable' }, schema), true)
  assert.equal(model.usesPresentation({ type: 'kitPricingTable' }, { types: [] }), false)
  assert.equal(model.memberFields({ type: 'kitPricingTable' }, schema).length, 5)
})

test('a member with only a layout variant makes a page builder on the server too (typegen adds the visibility keys)', () => {
  const variant = { name: 'variant', type: 'string', options: { list: [{ value: 'a' }, { value: 'b' }] } }
  const inline = { type: 'array', of: [{ type: 'object', name: 'band', fields: [variant, { name: 'text', type: 'string' }] }] }
  assert.equal(isPageBuilderArray(inline as any), true, 'inline member with variants')
  const types = [{ name: 'band', type: 'object', fields: [variant] }] as TypeDef[]
  assert.equal(isPageBuilderArray({ type: 'array', of: [{ type: 'band' }] }, types), true, 'named member with variants')
  assert.equal(isPageBuilderArray({ type: 'array', of: [{ type: 'object', name: 'plain', fields: [{ name: 'variant', type: 'string' }] }] }), false, 'a variant field without a list is not a layout switcher')
  assert.equal(model.usesPresentation({ type: 'band' }, { types } as any), true, 'the Studio agrees')
  const ts = generateTypes({ types: [...types, { name: 'page', type: 'document', fields: [{ name: 'bands', type: 'array', of: [{ type: 'band' }] }, { name: 'inline', ...inline }] }] } as SchemaDefinition, ['en'])
  assert.equal((ts.match(/_hidden\?: boolean/g) ?? []).length, 2, ts)
})

test('type-level picker metadata is meta-validated; presets belong to object types', () => {
  assert.deepEqual(checkSchema({ types: kit.schemaTypes }), [], 'the plugin\'s types are valid')
  const issues = checkSchema({ types: [
    { name: 'promo', type: 'object', fields: [{ name: 'heading', type: 'string' }], preview: { image: 'not a url', mood: 'x' } as any, presets: [{ title: 'A', value: { nope: 1, _type: 'promo' } }] },
    { name: 'landing', type: 'document', fields: [{ name: 'title', type: 'string' }], presets: [{ title: 'B', value: {} }] },
  ] } as SchemaDefinition)
  const paths = issues.map((i) => i.path)
  for (const p of ['types[0].preview.image', 'types[0].preview.mood', 'types[0].presets[0].value.nope', 'types[0].presets[0].value._type', 'types[1].presets']) assert.ok(paths.includes(p), `${p} in ${paths.join(', ')}`)
  assert.match(issues.find((i) => i.path === 'types[1].presets')!.message, /Only object types can have presets/)
})

test('add-member plan: candidates, idempotency and errors with hints', () => {
  const def = { types: [...SCHEMA.types, ...kit.schemaTypes.map((t: TypeDef) => ({ ...t, plugin: 'blocks-kit' }))] } as SchemaDefinition
  assert.deepEqual(arrayFields(def).map((a) => `${a.type}.${a.field}:${a.richText}`), ['page.sections:false', 'page.body:true'], 'string lists and plugin types are not candidates')
  assert.deepEqual(arrayTargets(def as any).map((a) => `${a.type}.${a.field}`), ['page.sections', 'page.body'], 'the Studio lists the same fields')
  const plan = planAddMember(def, { type: 'page', field: 'sections', member: 'kitPricingTable' })
  assert.equal(plan.already, false)
  assert.equal(plan.plugin, 'blocks-kit')
  assert.deepEqual(plan.definition.fields[1].of!.map((m) => m.type), ['object', 'kitPricingTable'])
  assert.equal((plan.definition as any).plugin, undefined)
  assert.equal(SCHEMA.types[0].fields[1].of!.length, 1, 'the input schema is not changed')
  const err = (input: Record<string, unknown>) => { try { planAddMember(def, input); return null } catch (e: any) { return e } }
  assert.equal(err({ type: 'page', field: 'sections', member: 'nope' }).code, 'not_found')
  assert.match(err({ type: 'page', field: 'sections', member: 'nope' }).hint, /kitCallToAction/)
  assert.equal(err({ type: 'page', field: 'title', member: 'kitPricingTable' }).code, 'field_not_array')
  assert.equal(err({ type: 'page', field: 'tags', member: 'kitPricingTable' }).code, 'field_not_array')
  assert.match(err({ type: 'page', field: 'tags', member: 'kitPricingTable' }).hint, /page\.sections, page\.body/)
  assert.equal(err({ type: 'page', field: 'nope', member: 'kitPricingTable' }).code, 'not_found')
  assert.equal(err({ type: 'kitPricingTable', field: 'plans', member: 'kitCallToAction' }).code, 'plugin_type')
  assert.equal(err({ type: 'page', field: 'sections' }).code, 'bad_request')
  const withIt = { types: def.types.map((t) => (t.name === 'page' ? plan.definition : t)) } as SchemaDefinition
  assert.deepEqual(memberUsages(withIt, 'kitPricingTable').map((u) => `${u.type}.${u.field}`), ['page.sections'])
  assert.equal(planAddMember(withIt, { type: 'page', field: 'sections', member: 'kitPricingTable' }).already, true)
  // An inline member that only shares the name is another type: a conflict, never a false "already".
  const inline = { types: [...def.types, { name: 'hero', type: 'object', fields: [{ name: 'x', type: 'string' }] }] } as SchemaDefinition
  try { planAddMember(inline, { type: 'page', field: 'sections', member: 'hero' }); assert.fail('expected a conflict') } catch (e: any) {
    assert.equal(e.code, 'member_name_conflict')
    assert.equal(e.status, 409)
    assert.match(e.hint, /Rename the inline member/)
  }
})

// ------------------------------------------------------------------------------------------------ the server

let adminToken = ''
let readToken = ''

test('setup: the plugin\'s types merge into the project with their picker metadata', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-blocks', email: 'owner@blocks.test', password: 'password1234', projectName: 'Blocks' } })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const list = await call('GET', `/v1/projects/${pid}/plugins`)
  const p = list.json.plugins.find((x: any) => x.name === 'blocks-kit')
  assert.equal(p.enabled, true)
  assert.deepEqual(p.provides.schemaTypes, ['kitCallToAction', 'kitPricingTable'])
  assert.equal(p.studio.entry, '/admin/plugins/blocks-kit/index.js')
  if ((await call('GET', `/v1/projects/${pid}/schema/owner`)).json.owner !== 'live') assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const put = await call('PUT', `/v1/projects/${pid}/schema`, { body: { schema: SCHEMA } })
  assert.equal(put.status, 200, JSON.stringify(put.json))
  const types = (await call('GET', `/v1/projects/${pid}/schema`)).json.schema.types
  const pricing = types.find((t: any) => t.name === 'kitPricingTable')
  assert.equal(pricing.plugin, 'blocks-kit')
  assert.equal(pricing.preview.category, 'Conversion')
  assert.equal(pricing.presets.length, 2)
  // Studio files: the module, its stylesheet and the picker thumbnails are served from the plugin's studio folder.
  for (const f of ['index.js', 'blocks-kit.css', 'previews/pricing-cards.svg', 'previews/pricing-compact.svg', 'previews/call-to-action.svg']) {
    const r = await call('GET', `/admin/plugins/blocks-kit/${f}`)
    assert.equal(r.status, 200, f)
  }
  assert.equal((await call('GET', '/admin/plugins/blocks-kit/../index.js')).status === 200, false, 'server code is not served')
  adminToken = app.admin.createToken({ projectId: pid, label: 'agent', permissions: ['admin'] }).secret
  readToken = app.admin.createToken({ projectId: pid, label: 'site', permissions: ['content:read'] }).secret
})

test('agents discover the types: the digest marks plugin types and says how to use them', async () => {
  const r = await rpc(adminToken, 'get_schema', {})
  const text = r.json.result.content[0].text as string
  assert.match(text, /kitPricingTable "Pricing table" \(object type\).*\[plugin blocks-kit; in no field yet: add_field_member\]/)
  assert.match(text, /variant: "cards"\|"compact"|variant:.*cards.*compact/)
  const tools = await call('POST', '/mcp?toolsets=all', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tool = (tools.json.result.tools as any[]).find((t) => t.name === 'add_field_member')
  assert.ok(tool, 'add_field_member is listed')
  // A live schema change like upsert_type: destructiveHint, so the autonomy floor holds it for a person at every level.
  assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.idempotentHint], [false, true, true])
  assert.ok(tool.title)
  const upsert = (tools.json.result.tools as any[]).find((t) => t.name === 'upsert_type')
  assert.equal(upsert.annotations.destructiveHint, tool.annotations.destructiveHint, 'the same as upsert_type')
  const facts = { name: tool.name, group: 'schema', annotations: tool.annotations }
  assert.equal(floorReason(facts, { tainted: false }), 'delete', 'the floor holds it')
  for (const level of ['suggest', 'approve', 'auto'] as const) assert.notEqual(decideCall(level, facts, { tainted: false }, ['schema']).kind, 'run', `waits for a person at ${level}`)
})

test('add to field: dry run, write, idempotent repeat, and the editor sees it', async () => {
  const dry = await addMember('page', { field: 'sections', member: 'kitPricingTable', dryRun: true })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.saved, false)
  assert.equal(dry.json.plugin, 'blocks-kit')
  assert.ok(dry.json.changes.some((c: any) => c.kind === 'member_type_added' && c.path === 'page.sections[kitPricingTable]'), JSON.stringify(dry.json.changes))
  assert.ok(!JSON.stringify(app.admin.schema(pid).definition).includes('kitPricingTable'), 'a dry run stores nothing')
  const w = await addMember('page', { field: 'sections', member: 'kitPricingTable' })
  assert.equal(w.status, 200, JSON.stringify(w.json))
  assert.equal(w.json.saved, true)
  const again = await addMember('page', { field: 'sections', member: 'kitPricingTable' })
  assert.equal(again.json.already, true)
  assert.equal(again.json.saved, false)
  // MCP: the same path, here for the rich-text block.
  const viaMcp = await rpc(adminToken, 'add_field_member', { type: 'page', field: 'body', member: 'kitCallToAction' })
  assert.equal(viaMcp.json.result.isError, false, JSON.stringify(viaMcp.json))
  assert.equal(viaMcp.json.result.structuredContent.richText, true)
  const stored = app.admin.schema(pid).definition.types.find((t) => t.name === 'page')!
  assert.deepEqual(stored.fields.find((f) => f.name === 'sections')!.of, [{ type: 'object', name: 'hero', fields: [{ name: 'heading', type: 'string' }] }, { type: 'kitPricingTable' }])
  assert.deepEqual(stored.fields.find((f) => f.name === 'body')!.of, [{ type: 'block' }, { type: 'kitCallToAction' }])
  assert.ok(!app.admin.schema(pid).definition.types.some((t) => t.name.startsWith('kit')), 'plugin types are never stored')
  const digest = (await rpc(adminToken, 'get_schema', {})).json.result.content[0].text as string
  assert.match(digest, /\[plugin blocks-kit; in page\.sections\]/)
  assert.match(digest, /\[plugin blocks-kit; in page\.body\]/)
})

test('add to field: denials and errors are machine-readable with hints', async () => {
  assert.equal((await addMember('page', { field: 'sections', member: 'kitCallToAction', dryRun: true }, { noAuth: true })).status, 401)
  const ro = await addMember('page', { field: 'sections', member: 'kitCallToAction', dryRun: true }, { token: readToken })
  assert.equal(ro.status, 403, JSON.stringify(ro.json))
  const viaMcp = await rpc(readToken, 'add_field_member', { type: 'page', field: 'sections', member: 'kitCallToAction', dryRun: true })
  assert.ok(viaMcp.json.error || viaMcp.json.result?.isError, 'a read-only token cannot call it over MCP')
  const notArray = await addMember('page', { field: 'title', member: 'kitCallToAction' })
  assert.equal(notArray.status, 400)
  assert.equal(notArray.json.error.code, 'field_not_array')
  assert.match(notArray.json.error.hint, /page\.sections/)
  const plugin = await addMember('kitPricingTable', { field: 'plans', member: 'kitCallToAction' })
  assert.equal(plugin.status, 409)
  assert.equal(plugin.json.error.code, 'plugin_type')
  // ifVersion (TES-480), as on PUT …/schema/types/:name: a stale version is refused, the current one passes.
  const version = (await call('GET', `/v1/projects/${pid}/schema`)).json.version as number
  const stale = await addMember('page', { field: 'sections', member: 'kitCallToAction', dryRun: true, ifVersion: version - 2 })
  assert.equal(stale.status, 409, JSON.stringify(stale.json))
  assert.equal(stale.json.error.code, 'schema_type_changed')
  assert.equal((await addMember('page', { field: 'sections', member: 'kitCallToAction', dryRun: true, ifVersion: version })).status, 200)
  assert.equal((await addMember('page', { field: 'sections', member: 'kitCallToAction', dryRun: true, ifVersion: 'x' })).status, 400)
  const unknown = await addMember('page', { field: 'sections', member: 'kitNope' })
  assert.equal(unknown.status, 404)
  assert.match(unknown.json.error.hint, /kitPricingTable/)
})

test('write sections and blocks: valid data saves, mistakes come back with exact paths', async () => {
  const preset = kit.pricingTable.presets[0].value
  const create = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'pricing', attributes: { _type: 'page', title: 'Pricing',
    sections: [{ _type: 'kitPricingTable', _key: 'pt', ...preset, _hidden: 'true' }],
    body: [{ _type: 'block', _key: 'b1', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Intro', marks: [] }] }, { _type: 'kitCallToAction', _key: 'cta', heading: 'See it', buttonLabel: 'Book a demo', link: '/contact' }],
  } }] } })
  assert.equal(create.status, 200, JSON.stringify(create.json))
  const qs = new URLSearchParams({ query: '*[_id == "drafts.pricing"][0]{ "hidden": sections[0]._hidden, "plans": count(sections[0].plans), "cta": body[1]._type }', perspective: 'raw' })
  const q = await call('GET', `/p/${pid}/v1/data/query/production?${qs}`)
  assert.deepEqual(q.json.result, { hidden: true, plans: 3, cta: 'kitCallToAction' }, 'visibility keys are normalized on a plugin section (a page builder by inheritance)')
  const v = await rpc(adminToken, 'validate_documents', { documents: [{ _id: 'x', _type: 'page', sections: [{ _type: 'kitPricingTable', _key: 'a1', variant: 'grid', currency: 'euro', plans: [] }], body: [{ _type: 'kitCallToAction', _key: 'c1', heading: 'Hi' }] }] })
  const text = JSON.stringify(v.json.result.structuredContent ?? v.json.result)
  for (const s of ['not_in_list', 'regex', 'required']) assert.ok(text.includes(s), `${s} in ${text.slice(0, 600)}`)
  for (const p of ['sections[0].variant', 'sections[0].currency', 'sections[0].plans', 'body[0].buttonLabel', 'body[0].link']) assert.ok(text.includes(`\\"path\\":\\"${p}\\"`) || text.includes(`\\"path\\": \\"${p}\\"`), p)
  assert.ok(text.includes('keyedPath') && text.includes('Allowed: cards, compact'), 'keyed paths and the allowed variants')
})

test('typegen types the plugin\'s sections for website code; llms.txt lists them', async () => {
  const ts = (await call('GET', `/v1/projects/${pid}/schema/typescript`)).text
  assert.match(ts, /KitPricingTable/)
  assert.match(ts, /variant\?: "cards" \| "compact"/)
  assert.match(ts, /KitCallToAction/)
  assert.match(ts, /_hidden\?: boolean/, 'the page builder\'s visibility keys on its items')
  const llms = (await call('GET', `/p/${pid}/v1/llms.txt`, { token: readToken })).text
  assert.match(llms, /## Page builder/)
  assert.match(llms, /- kitPricingTable "Pricing table" \[Conversion\] \(plugin blocks-kit\)/)
  assert.match(llms, /preset "Three plans"/)
  const def = app.schemas.get(pid).def
  assert.match(pageBuilderLlms(def), /kitPricingTable/)
})

test('owner "code": the dry run returns the line to add, the write is refused', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'code' } })).status, 200)
  const dry = await addMember('page', { field: 'sections', member: 'kitCallToAction', dryRun: true })
  assert.equal(dry.status, 200, JSON.stringify(dry.json))
  assert.equal(dry.json.owner, 'code')
  assert.match(dry.json.code, /defineArrayMember\(\{ type: 'kitCallToAction' \}\)/)
  const w = await addMember('page', { field: 'sections', member: 'kitCallToAction' })
  assert.equal(w.status, 409)
  assert.equal(w.json.error.code, 'schema_managed_in_code')
  assert.match(w.json.error.hint, /defineArrayMember/)
  assert.equal((await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
})

test('the plugin is off in a project that does not enable it: no types, a hint that says why', async () => {
  const p2 = await call('POST', '/v1/projects', { body: { name: 'Plain' } })
  assert.equal(p2.status, 201, JSON.stringify(p2.json))
  const other = p2.json.project.id
  assert.equal((await call('PATCH', `/v1/projects/${other}/plugins`, { body: { plugins: { 'blocks-kit': false } } })).status, 200)
  const types = (await call('GET', `/v1/projects/${other}/schema`)).json.schema.types
  assert.ok(!types.some((t: any) => t.name.startsWith('kit')), 'no plugin types while it is off')
  const list = (await call('GET', `/v1/projects/${other}/plugins`)).json.plugins
  assert.equal(list.find((x: any) => x.name === 'blocks-kit').enabled, false)
  if ((await call('GET', `/v1/projects/${other}/schema/owner`)).json.owner !== 'live') await call('PUT', `/v1/projects/${other}/schema/owner`, { body: { owner: 'live' } })
  assert.equal((await call('PUT', `/v1/projects/${other}/schema`, { body: { schema: SCHEMA } })).status, 200)
  const r = await call('POST', `/v1/projects/${other}/schema/types/page/members`, { body: { field: 'sections', member: 'kitPricingTable', dryRun: true } })
  assert.equal(r.status, 404)
  assert.match(r.json.error.hint, /only while the plugin is on/)
})

// ------------------------------------------------------------------------------------------------ Studio and website modules

test('the Studio module registers a block preview and section card previews for the plugin\'s own types', async () => {
  const react = 'data:text/javascript,' + encodeURIComponent('export const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })')
  const studio = 'data:text/javascript,' + encodeURIComponent('export const defineStudioPlugin = (d) => d')
  const hooks = registerHooks({ resolve: (s, ctx, next) => (s === 'react' ? { url: react, shortCircuit: true } : s === '@separecms/studio' ? { url: studio, shortCircuit: true } : next(s, ctx)) })
  try {
    const mod = await import(pathToFileURL(join(ROOT, 'examples/plugins/blocks-kit/studio/index.js')).href)
    const def = mod.default
    assert.equal(def.name, 'blocks-kit')
    const types = new Set(kit.schemaTypes.map((t: TypeDef) => t.name))
    for (const r of [...def.portableTextBlocks, ...def.arrayItemPreviews]) assert.ok(types.has(r.type), `${r.type} is one of the plugin's types`)
    assert.deepEqual(def.arrayItemPreviews.map((r: any) => r.type), ['kitPricingTable', 'kitCallToAction'])
    // The previews fall back to the built-in card when there is nothing to show, and draw the layout otherwise.
    const Pricing = def.arrayItemPreviews[0].preview
    assert.equal(Pricing({ value: {}, variant: null, renderDefault: () => 'DEFAULT' }), 'DEFAULT')
    const el = Pricing({ value: { plans: [{ name: 'A', price: 0 }, { name: 'B', featured: true }] }, variant: { value: 'compact', title: 'Compact' }, renderDefault: () => null })
    assert.equal(el.props['data-layout'], 'compact')
    assert.equal(mod.priceLabel(0), 'Free')
    assert.equal(mod.priceLabel(undefined), 'Contact us')
  } finally { hooks.deregister() }
})

test('website: blockComponents and <Sections> render the plugin\'s components with React (fallback, hidden items)', async () => {
  const reactUrl = pathToFileURL(join(ROOT, 'admin/node_modules/react/index.js')).href
  const hooks = registerHooks({ resolve: (s, ctx, next) => (s === 'react' ? { url: reactUrl, shortCircuit: true } : next(s, ctx)) })
  try {
    const { renderToStaticMarkup } = await import(pathToFileURL(join(ROOT, 'admin/node_modules/react-dom/server.node.js')).href) as any
    const { createElement: h } = await import(reactUrl) as any
    const { Sections, blockComponents, isVisibleItem } = await import('../sdk/react.js')
    const site = await import('../examples/plugins/blocks-kit/next.js' as string) as any
    const Hero = ({ value }: any) => h('section', { className: 'hero' }, value.heading)
    const components = blockComponents(site.components, { hero: Hero })
    assert.deepEqual(Object.keys(components).sort(), ['hero', 'kitCallToAction', 'kitPricingTable'])
    assert.deepEqual(Object.keys(blockComponents(site, { kitCallToAction: null })), ['kitPricingTable'], 'a kit with `components`; null removes a type')
    const html = renderToStaticMarkup(h(Sections, { value: [
      { _type: 'hero', _key: 'h', heading: 'Welcome' },
      { _type: 'kitPricingTable', _key: 'p', ...kit.pricingTable.presets[0].value },
      { _type: 'kitCallToAction', _key: 'c', heading: 'Talk to us', buttonLabel: 'Contact', link: 'javascript:alert(1)', tone: 'dark' },
      { _type: 'kitCallToAction', _key: 'gone', heading: 'Hidden', buttonLabel: 'x', link: '/x', _hidden: true },
      { _type: 'unknownThing', _key: 'u' },
    ], components, fallback: ({ value }: any) => h('div', { 'data-missing': value._type }), locale: 'en-US' }))
    assert.match(html, /<section class="hero">Welcome<\/section>/)
    assert.match(html, /<section class="bk-pricing bk-pricing--cards" data-layout="cards">/)
    assert.match(html, /<li class="bk-plan bk-plan--featured" data-featured="">/)
    assert.match(html, /€49/)
    assert.match(html, /Free/)
    assert.match(html, /Contact us/)
    assert.match(html, /<aside class="bk-cta bk-cta--dark" data-tone="dark">/)
    assert.ok(!html.includes('javascript:'), 'unsafe links never reach an href')
    assert.ok(!html.includes('Hidden'), 'hidden sections are skipped')
    assert.match(html, /<div data-missing="unknownThing"><\/div>/)
    assert.equal(renderToStaticMarkup(h(Sections, { value: null })), '')
    assert.equal(isVisibleItem({ _visibleFrom: '2999-01-01T00:00:00Z' }), false)
    assert.equal(isVisibleItem({ _visibleUntil: '2000-01-01T00:00:00Z' }), false)
    assert.equal(isVisibleItem({ _visibleFrom: '2000-01-01T00:00:00Z' }), true)
    // Rich text: the same map plugs into a Portable Text renderer's `types` (here: called like @portabletext/react does).
    const cta = renderToStaticMarkup(h(components.kitCallToAction, { value: { heading: 'Hi', buttonLabel: 'Go', link: '/go' }, index: 0, isInline: false }))
    assert.equal(cta, '<aside class="bk-cta bk-cta--brand" data-tone="brand"><div class="bk-cta__body"><h2 class="bk-cta__heading">Hi</h2></div><a class="bk-cta__button" href="/go">Go</a></aside>')
  } finally { hooks.deregister() }
})
