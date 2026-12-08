// 0.121 (workstream D, round 2): answer sizes on the seeded demo, a real content model with plugins. SIZE-1: the server
// instructions fit the 4,096 characters Claude Code keeps; SIZE-4: answers are compact JSON; the plugin catalog and one
// plugin are short by default; CON-6: a write-only token is told what it is.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seededDemo } from './demo-seed.ts'
import { createHttpApp } from '../src/server/http.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-mcp-sizes-'))
const { app, seeded } = await seededDemo({ dataDir: dir, publicUrl: 'http://cms.test', secondOrganization: false })
const http = createHttpApp(app)
test.after(() => rmSync(dir, { recursive: true, force: true }))

let id = 0
const rpc = async (token: string, method: string, params?: unknown, toolsets = 'core') => {
  const res = await http.request(`http://cms.test/mcp?toolsets=${toolsets}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) }) })
  return { status: res.status, json: await res.json() as any }
}

test('SIZE-1: initialize on the demo is at most 4,096 characters, with the type names, the write rules and where the rest is', async () => {
  const r = await rpc(seeded.agentToken, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } })
  const text = r.json.result.instructions as string
  assert.ok(text.length <= 4_096, `${text.length} characters`)
  assert.match(text, /Call get_project_context first/)
  assert.match(text, /Content model \(dataset production; locales /)
  assert.match(text, /\bpost\b/)
  assert.match(text, /Rules: create\/edit write drafts/)
  assert.match(text, /get_schema \(compact\) has every type with its fields/)
  // The full digest is get_schema's.
  const schema = await rpc(seeded.agentToken, 'tools/call', { name: 'get_schema', arguments: {} })
  assert.ok(schema.json.result.content[0].text.length > text.length)
})

test('SIZE-4: tool answers are compact JSON (no pretty-printing)', async () => {
  const r = await rpc(seeded.agentToken, 'tools/call', { name: 'get_project_context', arguments: {} })
  const text = r.json.result.content[0].text as string
  assert.ok(!text.includes('\n '), 'no indentation')
  assert.deepEqual(JSON.parse(text), r.json.result.structuredContent)
})

test('the plugin catalog and one plugin are short by default, whole with name or detail', async () => {
  const owner = app.admin.userByEmail('demo@example.com')!
  const session = app.admin.createSession(owner.id)
  const pat = await http.request('http://cms.test/v1/auth/agent-tokens', { method: 'POST', headers: { cookie: `separe_session=${session.cookie}`, 'x-csrf-token': session.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ label: 'sizes', currentPassword: 'demo' }) })
  const secret = (await pat.json() as any).secret as string
  assert.ok(secret, 'a personal agent token of the instance admin')
  const call = async (name: string, args: Record<string, unknown>) => { const r = await rpc(secret, 'tools/call', { name, arguments: args }, 'all'); return { text: r.json.result.content[0].text as string, data: r.json.result.structuredContent } }
  const short = await call('list_plugin_catalog', {})
  const full = await call('list_plugin_catalog', { detail: true })
  assert.ok(short.text.length * 3 < full.text.length, `${short.text.length} vs ${full.text.length}`)
  assert.ok(short.data.plugins.every((p: any) => typeof p.tools === 'number' && !('extensionPoints' in p)))
  assert.ok((await call('list_plugin_catalog', { name: 'seo' })).data.plugins[0].extensionPoints)
  const seo = await call('get_plugin', { name: 'seo' })
  const seoFull = await call('get_plugin', { name: 'seo', detail: true })
  assert.ok(seo.text.length * 2 < seoFull.text.length, `${seo.text.length} vs ${seoFull.text.length}`)
  assert.equal(typeof seo.data.readme?.chars, 'number')
  assert.ok(seo.data.changelog.entries.length <= 1 && typeof seoFull.data.readme === 'string')
})

test('CON-6: a write-only token hears that it is one, on initialize and on any call', async () => {
  const init = await rpc(seeded.formsToken, 'initialize', { protocolVersion: '2025-11-25' })
  assert.equal(init.status, 200)
  assert.match(init.json.result.instructions, /write-only/)
  const call = await rpc(seeded.formsToken, 'tools/call', { name: 'get_project_context', arguments: {} })
  const err = JSON.parse(call.json.result.content[0].text).error
  assert.equal(err.code, 'write_only_token')
  assert.match(err.hint, /data\/mutate/)
})
