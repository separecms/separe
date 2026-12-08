// TES-517: Presentation (visual editing) is core, not a module. Draft-mode tokens, the preview config, the server-side
// preview check and the preview tools for agents work on every instance, whatever the module list says, with their
// normal permission checks. The Studio shows the Presentation tool when the project has a preview URL.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MODULES, onlyModules, setInstanceModules } from '../src/modules.ts'

const h = await securityHarness()
setInstanceModules(h.app, onlyModules([]), { replace: true }) // no module is on: nothing here may depend on one
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const toolNames = async (token: string) => (await rpc(token, 'tools/list')).tools.map((t: any) => t.name) as string[]

test('setup: a site with a draft preview route and a page', async () => {
  const s = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: { url: 'http://127.0.0.1:4474/api/draft-mode/enable?redirect={path}', secret: 'preview-secret-1' } } } })
  assert.equal(s.status, 200, s.text)
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] }] } } })
  assert.equal(d.status, 200, d.text)
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'Hello', slug: { current: 'hello' } } }] } })
  assert.equal(m.status, 200, m.text)
})

test('presentation is not a module: no row in the module list, no project switch', async () => {
  assert.ok(!(MODULES as readonly string[]).includes('presentation'))
  const view = await h.call('GET', '/v1/instance/modules')
  assert.equal(view.json.modules.find((m: any) => m.name === 'presentation'), undefined)
  const project = await h.call('GET', `/v1/projects/${h.pid}`)
  assert.equal(project.json.modules.find((m: any) => m.name === 'presentation'), undefined)
})

test('tokens, the config and draft-mode URLs work without any module; anonymous callers are refused', async () => {
  const tok = await h.call('POST', `${P}/preview/production/token`, { body: {} })
  assert.equal(tok.status, 200, tok.text)
  assert.equal(tok.json.field, 'secret')
  assert.equal((await h.call('GET', `${P}/preview/production/config`)).status, 200)
  const doc = await h.call('GET', `${P}/preview/production/doc/p1`)
  assert.equal(doc.status, 200, doc.text)
  assert.equal(doc.json.targets[0].pageUrl, 'http://127.0.0.1:4474/hello')
  assert.equal(doc.json.targets[0].previewUrl, 'http://127.0.0.1:4474/api/draft-mode/enable?redirect=%2Fhello')
  for (const [method, path] of [['POST', 'token'], ['GET', 'config'], ['POST', 'check'], ['GET', 'doc/p1']] as const) {
    const r = await h.call(method, `${P}/preview/production/${path}`, { anonymous: true, body: method === 'POST' ? {} : undefined })
    assert.equal(r.status, 401, `${path}: ${r.text}`)
  }
})

test('MCP: the preview tools are offered and get_document_urls { preview } returns a draft-mode token', async () => {
  const token = await h.token(['content:read'])
  const names = await toolNames(token)
  for (const name of ['get_document_urls', 'check_preview', 'decode_stega']) assert.ok(names.includes(name), name)
  const r = await rpc(token, 'tools/call', { name: 'get_document_urls', arguments: { id: 'p1', preview: true, includeToken: true } })
  assert.ok(!r.isError, JSON.stringify(r))
  const out = r.structuredContent ?? JSON.parse(r.content[0].text)
  assert.equal(out.targets[0].previewUrl, 'http://127.0.0.1:4474/api/draft-mode/enable?redirect=%2Fhello')
  assert.equal(out.draftMode.field, 'secret')
})
