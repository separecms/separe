// TES-234: an agent defines a schema with the 0.3 field types over MCP only, fills a document, gets machine-readable
// validation feedback (select choices, required conditions, repeater/flexible limits, hidden conditions) and publishes it.
// TES-235, TES-622: the archive import over MCP (import_archive): dry run by default, confirm, admin for the schema and settings, denial paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-mcp-fields-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-fields'
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))

let cookie = ''
let csrf = ''
let pid = ''
let admin = ''   // admin token (agent)
let editor = ''  // content:read/write/publish + assets:write
async function call(method: string, path: string, opts: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const bytes = new Uint8Array(await res.arrayBuffer())
  let json: any
  try { json = JSON.parse(new TextDecoder().decode(bytes)) } catch { json = undefined }
  return { status: res.status, json, bytes }
}
let rpcId = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
const ok = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await tool(token, name, args)
  assert.ok(r.ok, `${name} failed: ${JSON.stringify(r.data)}`)
  return r.data
}
const tools = async (token: string) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })).json.result.tools as any[]

test('setup: a project and two tokens (the only non-MCP step)', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-fields', email: 'owner@fields.test', password: 'password1234', projectName: 'Fields' } })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  app.schemas.setOwner(pid, 'live') // 0.17: these tests build the schema live, as an agent without a repository does
  const mk = async (permissions: string[]) => (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'password1234', label: permissions.join(' '), permissions } })).json.secret
  admin = await mk(['admin'])
  editor = await mk(['content:read', 'content:write', 'content:publish', 'assets:write'])
})

// ---------------------------------------------------------------- TES-234

const EVENT = {
  name: 'event', type: 'document', title: 'Event',
  fieldsets: [{ name: 'when', title: 'When', columns: 2 }],
  fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'intro', type: 'message', description: 'Fill the **basics** first.', options: { tone: 'info' } },
    { name: 'rating', type: 'range', options: { min: 0, max: 10, step: 1 } },
    { name: 'size', type: 'string', options: { list: [{ value: 'sm', title: 'Small' }, { value: 'lg', title: 'Large' }] } },
    { name: 'tags', type: 'array', of: [{ type: 'string' }], validation: { max: 2 }, options: { list: ['a', 'b', 'c'] } },
    { name: 'day', type: 'date', fieldset: 'when', options: { displayFormat: 'd. M. yyyy' } },
    { name: 'opens', type: 'time', fieldset: 'when' },
    { name: 'hasCta', type: 'boolean' },
    { name: 'ctaLabel', type: 'string', hidden: { field: 'hasCta', op: '!=', value: true }, validation: { required: { field: 'hasCta', op: '==', value: true } } },
    { name: 'cta', type: 'link', options: { kinds: ['external', 'email'] } },
    { name: 'speakers', type: 'array', validation: { max: 2 }, of: [{ type: 'object', name: 'speaker', fields: [{ name: 'name', type: 'string', validation: { required: true } }, { name: 'role', type: 'string' }] }] },
    { name: 'sections', type: 'array', validation: { max: 2 }, of: [
      { type: 'object', name: 'textBlock', title: 'Text', fields: [{ name: 'text', type: 'text' }] },
      { type: 'object', name: 'quoteBlock', title: 'Quote', fields: [{ name: 'quote', type: 'text' }] },
    ] },
    { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'event' }] }], validation: { max: 3 } },
    { name: 'details', type: 'object', options: { layout: 'table', columns: 2 }, fields: [{ name: 'room', type: 'string' }, { name: 'seats', type: 'number' }] },
    { name: 'seo', type: 'seoFields' },
    { name: 'photos', type: 'array', of: [{ type: 'image', options: { maxSize: 1048576 } }], options: { layout: 'grid' }, validation: { max: 3 } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'place', type: 'geopoint' },
  ],
}
const SEO = { name: 'seoFields', type: 'object', fields: [{ name: 'title', type: 'string' }, { name: 'description', type: 'text' }] }

test('TES-234: define a schema with Sanity\'s types over MCP, fill it, get typed feedback, publish', async () => {
  // Discover the catalogue first, as an agent would.
  const ft = await ok(admin, 'get_schema', { format: 'field-types' })
  const names = (ft.fieldTypes ?? ft.types ?? ft).map((t: any) => t.name)
  for (const t of ['string', 'array', 'object', 'reference', 'block', 'range', 'time', 'link', 'message']) assert.ok(names.includes(t), t)

  // Destructive schema replace: dry run, then confirm.
  // 0.121: the whole schema through call_api (replace_schema is gone); it needs confirm: true like the tool did.
  const put = { method: 'PUT', path: `/v1/projects/${pid}/schema`, body: { schema: { types: [SEO, EVENT] } } }
  const dry = await ok(admin, 'call_api', { ...put, dryRun: true })
  assert.equal(dry.saved, false)
  assert.equal((await tool(admin, 'call_api', put)).data.code, 'confirmation_required')
  await ok(admin, 'call_api', { ...put, confirm: true })
  // A broken definition is refused with paths an agent can act on.
  const bad = await tool(admin, 'upsert_type', { definition: { name: 'broken', type: 'document', fields: [{ name: 'x', type: 'select', options: { list: [] } }] } })
  assert.equal(bad.ok, false)
  assert.ok(bad.data.hint || bad.data.details, JSON.stringify(bad.data))
  // The schema reads back as written.
  const full = await ok(admin, 'get_schema', { format: 'full' })
  const ev = full.types.find((t: any) => t.name === 'event')
  assert.ok(ev, JSON.stringify(full).slice(0, 300))

  const png = await sharp({ create: { width: 6, height: 4, channels: 3, background: '#09c' } }).png().toBuffer()
  const up = await ok(editor, 'upload_asset', { dataUrl: `data:image/png;base64,${png.toString('base64')}`, filename: 'p.png', altText: 'Blue' })
  const attributes = {
    title: 'Agent summit', rating: 7, size: 'lg', tags: ['a', 'c'], day: '2026-12-03', opens: '9:30',
    hasCta: true, ctaLabel: 'Tickets', cta: { kind: 'external', href: 'https://tickets.example.com' },
    speakers: [{ name: 'Ada', role: 'Keynote' }, { name: 'Grace' }],
    sections: [{ _type: 'textBlock', text: 'Hello' }, { _type: 'quoteBlock', quote: 'Content is a product.' }],
    details: { room: 'Main hall', seats: 200 }, seo: { title: 'Agent summit 2026' },
    photos: [up.asset._id], body: 'Built by an **agent**.', place: { lat: 48.14, lng: 17.1 },
  }
  // Invalid inputs come back with codes and paths (strict mode rejects them).
  const wrong = await tool(editor, 'create_document', { type: 'event', id: 'e0', attributes: { ...attributes, size: 'xl', tags: ['a', 'b', 'c'], ctaLabel: undefined,
    speakers: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], sections: [...attributes.sections, { _type: 'quoteBlock', quote: 'Three' }] } })
  assert.equal(wrong.ok, false)
  const issues = JSON.stringify(wrong.data)
  for (const want of ['size', 'tags', 'speakers', 'sections', 'ctaLabel']) assert.match(issues, new RegExp(want), `expected an issue at ${want}: ${issues.slice(0, 600)}`)

  const created = await ok(editor, 'create_document', { type: 'event', id: 'e1', attributes })
  assert.ok(created)
  // Conditions: with hasCta false, ctaLabel is skipped by validation (its value is kept).
  await ok(editor, 'edit_document', { id: 'e1', set: { hasCta: false }, unset: ['ctaLabel'] })
  await ok(editor, 'edit_document', { id: 'e1', set: { hasCta: true, ctaLabel: 'Tickets' } })
  const v = await ok(editor, 'validate_documents', { ids: ['drafts.e1'] })
  assert.equal(v[0].valid, true, JSON.stringify(v[0].errors))
  await ok(editor, 'publish', { ids: ['e1'] })

  const live = await ok(editor, 'query', { query: '*[_id == "e1"][0]{title, opens, tags, "speakers": speakers[].name, "kinds": sections[]._type, "photo": photos[0].asset->_id, "seoTitle": seo.title, details, cta}', perspective: 'published' })
  assert.deepEqual(live.result.speakers, ['Ada', 'Grace'])
  assert.deepEqual(live.result.kinds, ['textBlock', 'quoteBlock'])
  assert.equal(live.result.opens, '09:30') // normalized
  assert.equal(live.result.photo, up.asset._id)
  assert.equal(live.result.seoTitle, 'Agent summit 2026') // a field of a named object type
  assert.deepEqual(live.result.details, { room: 'Main hall', seats: 200 })
  assert.equal(live.result.cta.href, 'https://tickets.example.com')
})

// ---------------------------------------------------------------- TES-235

let archive: Uint8Array
test('TES-622: import_archive is the one import: listed for writers, annotated, in the content.write policy group', async () => {
  const exp = await call('GET', `/v1/projects/${pid}/export?dataset=production`, { token: admin })
  assert.equal(exp.status, 200)
  archive = exp.bytes
  assert.equal(archive[0], 0x1f)
  const t = (await tools(admin)).find((x) => x.name === 'import_archive')
  assert.ok(t, 'import_archive listed')
  assert.equal(t.annotations.destructiveHint, true)
  assert.equal(t.annotations.readOnlyHint, false)
  assert.ok(t.inputSchema.properties.confirm && t.inputSchema.properties.dryRun && t.inputSchema.properties.schema && t.inputSchema.properties.settings)
  assert.ok((await tools(editor)).some((x) => x.name === 'import_archive'), 'content:write is enough for documents')
  assert.ok(!(await tools(admin)).some((x) => x.name === 'import_documents'), 'the second import tool is gone')
  const catalog = (await call('GET', `/v1/projects/${pid}/agent/tools`, { token: admin })).json.tools
  assert.equal(catalog.find((x: any) => x.name === 'import_archive').group, 'content.write')
  // The whole-archive route is gone: the one import route is POST /p/:pid/v1/import/:dataset.
  assert.equal((await call('POST', `/v1/projects/${pid}/import`, { token: admin })).status, 404)
})

test('TES-622: without admin, the schema and the settings are refused (before the archive is read)', async () => {
  const b64 = Buffer.from(archive).toString('base64')
  for (const extra of [{ schema: true }, { settings: true }, { schema: true, settings: true }]) {
    const denied = await tool(editor, 'import_archive', { base64: b64, dryRun: true, ...extra })
    assert.equal(denied.ok, false, JSON.stringify(extra))
    assert.equal(denied.data.code, 'forbidden', JSON.stringify(denied.data))
    assert.equal(denied.data.details?.required, 'admin')
  }
  const http = await call('POST', `/p/${pid}/v1/import/production?dryRun=1&schema=1`, { token: editor })
  assert.equal(http.status, 403)
  // call_api judges the import route like the tool: its policy group and its confirmation.
  const { parseCall, needsConfirm } = await import('../src/mcp/api.ts')
  const route = (query: Record<string, string>) => parseCall({ method: 'POST', path: `/p/${pid}/v1/import/production`, query })
  assert.deepEqual([route({}).group, route({ as: 'archive' }).group, route({ schema: '1', as: 'published' }).group, route({ settings: '1' }).group], ['content.write', 'content.publish', 'schema', 'settings'])
  assert.deepEqual(route({ schema: '1', as: 'published' }).also, ['content.publish'])
  assert.deepEqual([needsConfirm(route({})), needsConfirm(route({ conflict: 'overwrite' })), needsConfirm(route({ schema: '1' }))], [false, true, true])
})

test('TES-622 (0.121 CON-4): dryRun on request, confirmation for every real import, import into another dataset, skip vs overwrite, the schema for admins, bad input', async () => {
  const b64 = Buffer.from(archive).toString('base64')
  assert.ok((await call('POST', `/v1/projects/${pid}/datasets`, { token: admin, body: { name: 'copy' } })).status < 300)
  // No dryRun and no confirm: refused. A dry run writes nothing.
  assert.equal((await tool(editor, 'import_archive', { base64: b64, dataset: 'copy' })).data.code, 'confirmation_required')
  const dry = await ok(editor, 'import_archive', { base64: b64, dataset: 'copy', dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.equal(dry.format, 'separe')
  assert.ok(dry.counts.create >= 2, JSON.stringify(dry.counts))
  assert.equal((await ok(admin, 'query', { dataset: 'copy', query: 'count(*[_id == "e1"])', perspective: 'published' })).result, 0)
  const done = await ok(editor, 'import_archive', { base64: b64, dataset: 'copy', as: 'published', confirm: true })
  assert.equal(done.dryRun, false)
  const copied = await ok(admin, 'query', { dataset: 'copy', query: '*[_id == "e1"][0]{title, "photo": photos[0].asset->_id}', perspective: 'published' })
  assert.equal(copied.result.title, 'Agent summit')
  assert.ok(copied.result.photo, 'assets travel with the archive')
  // conflict skip (default) leaves what is there; overwrite needs confirm: true and takes a safety snapshot.
  const again = await ok(editor, 'import_archive', { base64: b64, dataset: 'copy', as: 'published', confirm: true })
  assert.equal(again.counts.create, 0)
  assert.equal(again.counts.unchanged + again.counts.skip >= 2, true, JSON.stringify(again.counts))
  assert.equal((await tool(editor, 'import_archive', { base64: b64, dataset: 'copy', conflict: 'overwrite', dryRun: false })).data.code, 'confirmation_required')
  assert.equal((await tool(admin, 'import_archive', { base64: b64, dataset: 'copy', schema: true, dryRun: false })).data.code, 'confirmation_required')
  // An admin may bring the archive's schema (dry run: it is the same schema here).
  const withSchema = await ok(admin, 'import_archive', { base64: b64, dataset: 'copy', schema: true, dryRun: true })
  assert.equal(withSchema.schema.applied, 'unchanged')
  // Not an archive / nothing passed / private URL.
  assert.equal((await tool(admin, 'import_archive', { base64: Buffer.from('{"_id":"x"}').toString('base64'), dryRun: true })).data.code, 'invalid_archive')
  assert.equal((await tool(admin, 'import_archive', { dryRun: true })).data.code, 'bad_request')
  const priv = await tool(admin, 'import_archive', { url: 'http://127.0.0.1:9/x.tar.gz', dryRun: true })
  assert.equal(priv.ok, false)
  assert.ok(['invalid_url', 'fetch_failed', 'forbidden_url', 'ssrf_blocked'].includes(priv.data.code) || /private|not allowed|refused/i.test(priv.data.message), JSON.stringify(priv.data))
})
